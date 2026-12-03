/** Experimental driver for Xiaomi / Redmi routers (MiWiFi web console, AX and BE series). */
import { RouterError } from '../../errors.ts'
import type { DriverDefinition, DriverOptions, RouterDriver } from '../../types.ts'
import { DRIVER_LABELS } from '../catalog.ts'
import { normMac } from '../http.ts'
import { XiaomiClient } from './client.ts'
import { XIAOMI_READ_APIS } from './read-apis.ts'
import * as map from './map.ts'

type Api = readonly [module: string, method: string]

/** Which API backs each query (see catalogs/xiaomi; these are common to every model checked). */
export const APIS = {
  init: ['xqsystem', 'init_info'],
  status: ['misystem', 'status'],
  devices: ['misystem', 'devicelist'],
  wan: ['xqnetwork', 'wan_info'],
  wifi: ['xqnetwork', 'wifi_detail_all'],
  topology: ['misystem', 'topo_graph'],
} as const satisfies Record<string, Api>

/** Method names that read; anything that sets, runs or switches something is refused. */
const READ = /^(get_\w+|\w+_(info|status|list|detail_all|detail_all_two)|status|newstatus|devicelist|topo_graph|wifi_list)$/
const WRITE = /(^|_)(set|del|delete|add|edit|reboot|reset|shutdown|upgrade|flash|upload|switch|start|stop|scan|bind|unbind|apply|login|logout|cancel|clear|init|test|check|diag|clone|active|umount|opt)(_|$)/
const UNSAFE_PARAM = /action|^op$|cmd|set|enable|switch|value|password|^on$|^off$/i

/**
 * `module/method` for a read API. Xiaomi writes through GET as well, so a method must be one the official
 * firmware only reads with (catalogs/xiaomi) and must also look like a read by name; parameters that could
 * change something are refused.
 */
export function parseRawPage(page: string, params: Record<string, string>): Api {
  const m = /^([a-z]+)\/([a-z0-9_]+)$/.exec(page)
  if (!m) throw new RouterError(`非法页面名: ${page}（格式为 module/method，如 misystem/devicelist）`, 'ROUTER_CONFIG')
  if (!XIAOMI_READ_APIS.has(page)) {
    throw new RouterError(`${page} 不在已分析固件的只读接口清单里，已拒绝`, 'ROUTER_CONFIG')
  }
  if (m[2] !== 'init_info' && (!READ.test(m[2]) || WRITE.test(m[2]))) {
    throw new RouterError(`${page} 不是只读接口，已拒绝`, 'ROUTER_CONFIG')
  }
  for (const k of Object.keys(params)) if (UNSAFE_PARAM.test(k)) throw new RouterError(`不允许的参数: ${k}（只读）`, 'ROUTER_CONFIG')
  return [m[1], m[2]]
}

function createXiaomiDriver(options: DriverOptions): RouterDriver {
  const client = new XiaomiClient(options)
  const get = ([mod, method]: Api, signal?: AbortSignal, params?: Record<string, string>) => client.get(mod, method, params, signal)
  const optional = (api: Api, signal?: AbortSignal) =>
    get(api, signal).catch((err: Error) => (err.name === 'AbortError' ? Promise.reject(err) : undefined))

  return {
    info: async (signal) => map.info(await get(APIS.init, signal), await optional(APIS.status, signal)),
    status: async (signal) => map.status(await get(APIS.status, signal), await optional(APIS.wan, signal)),
    devices: async (_includeOffline, signal) => map.devices(await get(APIS.devices, signal)),
    async device(mac, signal) {
      const res = await get(APIS.devices, signal)
      const want = normMac(mac)
      const row = (Array.isArray(res.list) ? res.list : []).find(
        (r) => r && typeof r === 'object' && !Array.isArray(r) && normMac(String(r.mac ?? '')) === want,
      )
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new RouterError(`未找到设备 ${mac}`, 'ROUTER_NOT_FOUND')
      return { ...map.device(row), raw: row }
    },
    wan: async (signal) => map.wan(await get(APIS.wan, signal)),
    async ports() {
      // xqnetwork/get_wan_lan_port exists on every model checked, but its fields are not known yet.
      throw new RouterError('小米驱动尚未适配网口状态，可用 router_raw 读取 xqnetwork/get_wan_lan_port', 'ROUTER_NOT_SUPPORTED')
    },
    wifi: async (signal) => map.wifi(await get(APIS.wifi, signal)),
    topology: async (signal) => map.topology(await get(APIS.topology, signal)),
    raw: (page, params, signal) => get(parseRawPage(page, params), signal, params),
    close: () => client.logout(),
  }
}

export const xiaomi: DriverDefinition = {
  id: 'xiaomi',
  label: DRIVER_LABELS.xiaomi,
  rawHint:
    '小米（实验性）：page 填 module/method，只允许读取类接口。常用：misystem/devicelist、misystem/status、' +
    'xqnetwork/wan_info、xqnetwork/wifi_detail_all、misystem/topo_graph、xqnetwork/get_wan_lan_port。',
  capabilities: ['info', 'status', 'devices', 'wan', 'wifi', 'topology'],
  experimental: true,
  // init_info answers without a login (the web UI reads it to pick the password hash).
  async detect(probe) {
    const r = await probe('/cgi-bin/luci/api/xqsystem/init_info')
    try {
      const v = JSON.parse(r.body) as Record<string, unknown>
      return v.code === 0 && ('romversion' in v || 'hardware' in v)
    } catch {
      return false
    }
  },
  create: createXiaomiDriver,
}
