/**
 * Experimental driver for TP-Link China home routers with the "dynaform" web UI (易展 XDR / 7DR series),
 * and Mercury (水星) models built on the same firmware (X30G: same login, same ds API, melogin.cn).
 */
import { RouterError } from '../../errors.ts'
import type { DriverDefinition, DriverOptions, RouterDriver } from '../../types.ts'
import { DRIVER_LABELS } from '../catalog.ts'
import { isObj, normMac, str } from '../http.ts'
import { TplinkClient, type Query } from './client.ts'
import * as map from './map.ts'

/** Which modules and sections back each query (see catalogs/tplink). */
export const QUERIES = {
  info: { device_info: { name: 'info' } },
  status: { network: { name: 'wan_status' }, hosts_info: { table: 'online_host' } },
  mesh: { hyfi: { table: 'connected_ext' } },
  devices: { hosts_info: { table: ['online_host'] } },
  devicesAll: { hosts_info: { table: ['online_host', 'offline_host'] } },
  wan: { network: { name: 'wan_status' }, protocol: { name: 'wan' } },
  ports: { port_manage: { table: 'dev_info' } },
  wifi: { wireless: { name: ['wlan_host_2g', 'wlan_host_5g'] } },
} as const satisfies Record<string, Query>

/**
 * `module.section` reads a section, `table:module.section` a table. Only "get" requests are ever sent,
 * so a raw read cannot change a setting; extra parameters are refused.
 */
export function parseRawPage(page: string, params: Record<string, string>): Query {
  const m = /^(table:)?([a-z][a-z0-9_]*)\.([a-z0-9_]+)$/i.exec(page)
  if (!m) throw new RouterError(`非法页面名: ${page}（格式为 module.section 或 table:module.section）`, 'ROUTER_CONFIG')
  if (Object.keys(params).length) throw new RouterError('TP-Link 的原始读取不接受额外参数', 'ROUTER_CONFIG')
  return { [m[2]]: m[1] ? { table: m[3] } : { name: m[3] } }
}

function createTplinkDriver(options: DriverOptions): RouterDriver {
  const client = new TplinkClient(options)
  const q = (query: Query, signal?: AbortSignal) => client.query(query, signal)
  // Older firmware (XDR6060 V1) has no port_manage; a router without mesh answers hyfi with an error.
  const optional = (query: Query, signal?: AbortSignal) =>
    q(query, signal).catch((err: Error) => (err.name === 'AbortError' ? Promise.reject(err) : {}))

  // Some firmware (Mercury X30G) keeps no offline host table; then only online hosts are known.
  const hosts = async (includeOffline: boolean, signal?: AbortSignal) => {
    if (!includeOffline) return q(QUERIES.devices, signal)
    return q(QUERIES.devicesAll, signal).catch((err: Error & { code?: string }) =>
      err.code === 'ROUTER_PAGE_ERROR' ? q(QUERIES.devices, signal) : Promise.reject(err))
  }

  return {
    info: async (signal) => map.info(await q(QUERIES.info, signal)),
    status: async (signal) => map.status({ ...(await q(QUERIES.status, signal)), ...(await optional(QUERIES.mesh, signal)) }),
    devices: async (includeOffline, signal) => map.devices(await hosts(includeOffline, signal), includeOffline),
    async device(mac, signal) {
      const res = await hosts(true, signal)
      const want = normMac(mac)
      const h = isObj(res.hosts_info) ? res.hosts_info : {}
      for (const [online, key] of [[true, 'online_host'], [false, 'offline_host']] as const) {
        const row = map.table(h[key]).find((r) => normMac(str(r.mac) ?? '') === want)
        if (row) return { ...map.device(row, online), raw: row }
      }
      throw new RouterError(`未找到设备 ${mac}`, 'ROUTER_NOT_FOUND')
    },
    wan: async (signal) => map.wan(await q(QUERIES.wan, signal)),
    async ports(signal) {
      const res = await optional(QUERIES.ports, signal)
      if (!Object.keys(res).length) throw new RouterError('该型号或固件版本没有网口状态数据（port_manage）', 'ROUTER_NOT_SUPPORTED')
      return map.ports(res)
    },
    wifi: async (signal) => map.wifi(await q(QUERIES.wifi, signal)),
    topology: async (signal) => map.topology(await optional(QUERIES.mesh, signal)),
    raw: (page, params, signal) => q(parseRawPage(page, params), signal),
    close: () => client.logout(),
  }
}

export const tplink: DriverDefinition = {
  id: 'tplink',
  label: DRIVER_LABELS.tplink,
  rawHint:
    'TP-Link / 水星（实验性）：page 填 module.section，表格类写成 table:module.section。常用：table:hosts_info.online_host、' +
    'network.wan_status、protocol.wan、device_info.info、table:port_manage.dev_info、table:hyfi.connected_ext、wireless.wlan_host_2g。',
  capabilities: ['info', 'status', 'devices', 'wan', 'ports', 'wifi', 'topology'],
  experimental: true,
  // The dynaform front end, with the password encoding the web UI logs in with (TP-Link and Mercury alike).
  async detect(probe) {
    const r = await probe('/web-static/dynaform/class.js')
    return r.status === 200 && r.body.includes('securityEncode')
  },
  create: createTplinkDriver,
}
