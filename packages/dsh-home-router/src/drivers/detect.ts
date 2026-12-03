/** Picks the driver by looking at the router's web console without logging in. */
import { RouterError } from '../errors.ts'
import type { DriverDefinition, DriverOptions, Probe } from '../types.ts'
import { request } from './http.ts'
import { DRIVERS } from './index.ts'

/** Most specific fingerprints first. */
const ORDER = ['xiaomi', 'huawei', 'tplink', 'zte']

export async function detectDriver(
  options: Pick<DriverOptions, 'url' | 'insecure' | 'timeoutMs'>,
  signal?: AbortSignal,
): Promise<DriverDefinition> {
  const base = new URL(options.url)
  const probe: Probe = (path) => request({ ...options, password: '', timeoutMs: Math.min(options.timeoutMs ?? 5000, 5000) }, 'GET', new URL(path, base), undefined, signal)
  let reachable = false
  for (const id of ORDER) {
    const def = DRIVERS[id]!
    try {
      if (await def.detect(async (p) => {
        const r = await probe(p)
        reachable = true
        return r
      })) return def
    } catch (err) {
      if ((err as Error).name === 'AbortError') throw err
    }
  }
  if (!reachable) throw new RouterError(`连接不上 ${base.origin}，无法自动识别路由器品牌，请检查路由器地址`, 'ROUTER_NETWORK')
  throw new RouterError(
    `无法自动识别 ${base.origin} 的路由器品牌，请在设置中手动选择（可选: ${Object.keys(DRIVERS).join(', ')}）`,
    'ROUTER_NOT_SUPPORTED',
  )
}
