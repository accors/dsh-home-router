/** Driver for ZTE home routers with the Vue web console (`/?_type=vueData&_tag=...`). */
import { RouterError } from '../../errors.ts'
import type { DriverDefinition, DriverOptions, RouterDriver } from '../../types.ts'
import { DRIVER_LABELS } from '../catalog.ts'
import { ZteClient } from './client.ts'
import * as map from './map.ts'

type PageRef = readonly [type: 'vueData' | 'hiddenData', tag: string, params?: Record<string, string>]

/** Which console page backs each query. A model that differs overrides entries here. */
export const PAGES = {
  info: ['hiddenData', 'vue_dev_info_data'],
  status: ['vueData', 'vue_home_device_data_no_update_sess', { IF_OP: 'refresh' }],
  devices: ['vueData', 'localnet_lan_info_lua'],
  deviceDetail: ['vueData', 'localnet_lan_detailinfo_lua'],
  wan: ['vueData', 'vue_internet_data'],
  ports: ['vueData', 'vue_internet_ethport_data'],
  wifi: ['vueData', 'wlanConfig_data'],
  topology: ['vueData', 'vue_topo_data'],
} as const satisfies Record<string, PageRef>

/**
 * The only parameters a raw read may pass: the ones this driver's own reads use. Some pages change settings
 * through GET parameters (e.g. Action=SET_ALIAS), so anything else is refused.
 */
const RAW_PARAMS: Record<string, RegExp> = {
  IF_OP: /^refresh$/,
  MACAddress: /^[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5}$/,
}

/** `tag` or `hiddenData/tag`, with only the parameters in RAW_PARAMS. */
export function parseRawPage(page: string, params: Record<string, string>): PageRef {
  const m = /^(?:(vueData|hiddenData)\/)?([A-Za-z0-9_]+)$/.exec(page)
  if (!m) throw new RouterError(`非法页面名: ${page}（格式为 tag 或 hiddenData/tag）`, 'ROUTER_CONFIG')
  for (const [k, v] of Object.entries(params)) {
    if (!RAW_PARAMS[k]?.test(v)) throw new RouterError(`不允许的参数: ${k}（只读，只接受 IF_OP=refresh、MACAddress）`, 'ROUTER_CONFIG')
  }
  return [(m[1] as 'vueData' | 'hiddenData' | undefined) ?? 'vueData', m[2], params]
}

function createZteDriver(options: DriverOptions): RouterDriver {
  const client = new ZteClient(options)
  const read = ([type, tag, params]: PageRef, signal?: AbortSignal, extra?: Record<string, string>) =>
    client.page(type, tag, { ...params, ...extra }, signal)

  return {
    info: async (signal) => map.info(await read(PAGES.info, signal)),
    status: async (signal) => map.status(await read(PAGES.status, signal)),
    devices: async (includeOffline, signal) => map.devices(await read(PAGES.devices, signal), includeOffline),
    async device(mac, signal) {
      const row = map.findDevice(await read(PAGES.devices, signal), mac)
      if (!row) throw new RouterError(`未找到设备 ${mac}`, 'ROUTER_NOT_FOUND')
      const detail = await read(PAGES.deviceDetail, signal, { MACAddress: map.normMac(mac) })
        .catch((err: Error) => (err.name === 'AbortError' ? Promise.reject(err) : undefined))
      return { ...map.device(row), raw: detail ? { ...row, detail } : row }
    },
    wan: async (signal) => map.wan(await read(PAGES.wan, signal)),
    ports: async (signal) => map.ports(await read(PAGES.ports, signal)),
    wifi: async (signal) => map.wifi(await read(PAGES.wifi, signal)),
    topology: async (signal) => map.topology(await read(PAGES.topology, signal)),
    raw: (page, params, signal) => read(parseRawPage(page, params), signal),
    close: () => client.logout(),
  }
}

export const zte: DriverDefinition = {
  id: 'zte',
  label: DRIVER_LABELS.zte,
  rawHint:
    '中兴：page 填数据页 tag，hiddenData 类页面写成 hiddenData/tag。常用：vue_client_data（终端实时速率）、' +
    'localnet_lan_info_lua、vue_topo_data、vue_mainwan_data、wlanConfig_data、vue_internet_ethport_data。',
  capabilities: ['info', 'status', 'devices', 'wan', 'ports', 'wifi', 'topology'],
  experimental: false,
  // The login token the Vue web console hands out before login.
  async detect(probe) {
    const r = await probe('/?_type=loginsceneData&_tag=login_token_json')
    try {
      return typeof (JSON.parse(r.body) as { logintoken?: unknown }).logintoken === 'string'
    } catch {
      return false
    }
  },
  create: createZteDriver,
}
