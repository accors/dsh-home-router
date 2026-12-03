/** Picks the driver by looking at the router's web console without logging in. */
import { RouterError } from '../errors.ts'
import type { DriverDefinition, DriverOptions, Probe } from '../types.ts'
import { request } from './http.ts'
import { DRIVERS } from './index.ts'

/** Most specific fingerprints first. */
// OpenWrt last: its LuCI login form is generic, and Xiaomi's LuCI is a separate driver.
const ORDER = ['xiaomi', 'huawei', 'tplink', 'zte', 'openwrt']

export async function detectDriver(
  options: Pick<DriverOptions, 'url' | 'insecure' | 'timeoutMs'>,
  signal?: AbortSignal,
): Promise<DriverDefinition> {
  const base = new URL(options.url)
  const probe: Probe = (path) => request({ ...options, password: '', timeoutMs: Math.min(options.timeoutMs ?? 5000, 5000) }, 'GET', new URL(path, base), undefined, signal)
  for (const id of ORDER) {
    const def = DRIVERS[id]!
    try {
      if (await def.detect(probe)) return def
    } catch (err) {
      if ((err as Error).name === 'AbortError') throw err
      // Unreachable or timing out: every other probe would wait just as long, so stop here.
      if (err instanceof RouterError && err.code === 'ROUTER_NETWORK') {
        throw new RouterError(`连接不上 ${base.origin}，无法自动识别路由器品牌，请检查路由器地址（${err.message}）`, 'ROUTER_NETWORK', { cause: err })
      }
    }
  }
  throw new RouterError(
    `无法自动识别 ${base.origin} 的路由器品牌，请在设置中手动选择（可选: ${Object.keys(DRIVERS).join(', ')}）`,
    'ROUTER_NOT_SUPPORTED',
  )
}
