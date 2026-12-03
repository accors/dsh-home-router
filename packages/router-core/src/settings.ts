/** Resolves the driver, router address and credentials from plugin settings, the credential store, environment and a .env file. */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { AUTO_DRIVER } from './drivers/catalog.ts'
import { DRIVERS } from './drivers/index.ts'
import { DEFAULT_PROBE, parseProbe, type Probe } from './diagnose.ts'
import { RouterError } from './errors.ts'
import type { DriverDefinition, DriverOptions, RouterSettings } from './types.ts'

export type { RouterSettings }

export const DEFAULT_ENV_FILE = join(homedir(), '.config', 'home-router', '.env')
export const DEFAULT_PASSWORD_REF = 'ROUTER_PASSWORD'

/** Parses a docker-compose style .env: KEY=VALUE, optional `export `, quotes and # comments. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).replace(/^export\s+/, '').trim()
    let v = line.slice(eq + 1).trim()
    const q = v[0]
    if ((q === '"' || q === "'") && v.length >= 2 && v.endsWith(q)) v = v.slice(1, -1)
    else {
      const hash = v.indexOf(' #')
      if (hash >= 0) v = v.slice(0, hash).trim()
    }
    out[key] = v
  }
  return out
}

function readEnvFile(path: string, explicit: boolean, passwordKey: string): Record<string, string> {
  try {
    return parseEnv(readFileSync(path, 'utf8'))
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException).code === 'ENOENT'
    if (!explicit && missing) return {}
    // A named file that does not exist yet may be a typo, or simply not written yet: the setup page can write it.
    throw new RouterError(`读取 ${path} 失败: ${(err as Error).message}`, 'ROUTER_CONFIG', { cause: err, ...(missing ? { setup: { envFile: path, passwordKey } } : {}) })
  }
}

/** The .env file the settings read: the configured one, ROUTER_ENV_FILE, or the default. */
export const envFilePath = (cfg: Pick<RouterSettings, 'envFile'>, env: NodeJS.ProcessEnv = process.env) =>
  cfg.envFile || env.ROUTER_ENV_FILE || DEFAULT_ENV_FILE

const truthy = (v: string | undefined) => /^(1|true|yes|on)$/i.test(v ?? '')

/** Looks up a stored secret by reference; undefined means "not stored". */
export type SecretLookup = (ref: string) => Promise<string | undefined>

export interface Resolved {
  /** Undefined when the driver is "auto": the plugin detects it from the router's web console. */
  driver: DriverDefinition | undefined
  options: DriverOptions
  /** Set when no password is stored: logging in fails with it, router_diagnose still runs. */
  missingPassword?: RouterError
  /** The public host router_diagnose measures (ROUTER_PROBE_HOST). */
  probe: Probe
}

/**
 * Settings win for non-secret fields, then ROUTER_* environment variables, then the .env file.
 * The password never comes from settings: the credential store (by reference, default ROUTER_PASSWORD)
 * first, then the environment variable of that name, then the .env file. A missing password is reported
 * in `missingPassword` rather than thrown, so the checks that need no login still work.
 */
export async function resolveSettings(
  cfg: RouterSettings,
  lookupSecret?: SecretLookup,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Resolved> {
  const fileExplicit = Boolean(cfg.envFile || env.ROUTER_ENV_FILE)
  const path = envFilePath(cfg, env)
  const file = readEnvFile(path, fileExplicit, cfg.passwordRef || DEFAULT_PASSWORD_REF)
  const get = (k: string) => env[k] || file[k] || undefined

  const driverId = cfg.driver || get('ROUTER_DRIVER') || AUTO_DRIVER
  const driver = driverId === AUTO_DRIVER ? undefined : DRIVERS[driverId]
  if (!driver && driverId !== AUTO_DRIVER) throw new RouterError(`不支持的路由器类型: ${driverId}（可选: ${[AUTO_DRIVER, ...Object.keys(DRIVERS)].join(', ')}）`, 'ROUTER_CONFIG')

  const url = (cfg.url || get('ROUTER_URL') || '').replace(/\/+$/, '')
  if (!url) throw new RouterError(`未设置路由器地址：在插件设置中填写，或设置 ROUTER_URL（环境变量或 ${path}），如 http://192.168.5.1`, 'ROUTER_CONFIG', { setup: { envFile: path, passwordKey: cfg.passwordRef || DEFAULT_PASSWORD_REF } })
  if (!/^https?:\/\/[^/]+/i.test(url)) throw new RouterError(`路由器地址格式不对: ${url}（应以 http:// 或 https:// 开头）`, 'ROUTER_CONFIG')

  const ref = cfg.passwordRef || DEFAULT_PASSWORD_REF
  const password = (await lookupSecret?.(ref)) || get(ref) || ''
  const missingPassword = password ? undefined : new RouterError(`未设置管理密码：在插件设置中填写，或设置 ${ref}（环境变量或 ${path}）`, 'ROUTER_CONFIG', { setup: { envFile: path, passwordKey: cfg.passwordRef || DEFAULT_PASSWORD_REF } })

  const probeText = get('ROUTER_PROBE_HOST') || DEFAULT_PROBE
  const probe = parseProbe(probeText, 443)
  if (!probe) throw new RouterError(`ROUTER_PROBE_HOST 格式不对: ${probeText}（应为 主机 或 主机:端口）`, 'ROUTER_CONFIG')

  return {
    driver,
    options: {
      url,
      password,
      username: cfg.username || get('ROUTER_USERNAME'),
      insecure: cfg.insecure || truthy(get('ROUTER_INSECURE')),
      timeoutMs: cfg.timeoutMs,
      idleLogoutMs: cfg.idleLogoutMs,
    },
    ...(missingPassword ? { missingPassword } : {}),
    probe,
  }
}
