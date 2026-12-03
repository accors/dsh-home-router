/** Experimental driver for Huawei home and mesh routers (AX / BE series, Mesh). */
import { RouterError } from '../../errors.ts'
import type { DriverDefinition, DriverOptions, Json, RouterDriver } from '../../types.ts'
import { DRIVER_LABELS } from '../catalog.ts'
import { isObj, normMac } from '../http.ts'
import { HuaweiClient } from './client.ts'
import * as map from './map.ts'

export const PATHS = {
  info: 'system/deviceinfo',
  hosts: 'system/HostInfo',
  topology: 'device/topology',
  wan: 'ntwk/wandetect',
} as const

/** Reads are GETs; still refuse names that sound like an action, in case a firmware does one on GET. */
const ACTION = /reboot|reset|restore|factory|upgrade|update|logout|login|backup|apply|delete|remove|set|start|stop|scan|pair|nfc/i

/** `area/name` for one GET page; only `type` may be passed (e.g. type=notshowpassall, which hides passwords). */
export function parseRawPage(page: string, params: Record<string, string>): string {
  const m = /^([a-z]+)\/([A-Za-z0-9_]+)$/.exec(page)
  if (!m) throw new RouterError(`非法页面名: ${page}（格式为 area/name，如 system/HostInfo）`, 'ROUTER_CONFIG')
  if (ACTION.test(m[2]!)) throw new RouterError(`${page} 可能不是只读接口，已拒绝`, 'ROUTER_CONFIG')
  for (const [k, v] of Object.entries(params)) {
    if (k !== 'type' || !/^[a-z]+$/.test(v)) throw new RouterError(`不允许的参数: ${k}（只接受 type）`, 'ROUTER_CONFIG')
  }
  return params.type ? `${page}?type=${params.type}` : page
}

function createHuaweiDriver(options: DriverOptions): RouterDriver {
  const client = new HuaweiClient(options)
  const optional = (p: Promise<Json>) => p.catch((err: Error) => (err.name === 'AbortError' ? Promise.reject(err) : undefined))
  const hosts = (signal?: AbortSignal) => client.get(PATHS.hosts, signal)

  return {
    info: async (signal) => map.info(await client.get(PATHS.info, signal, map.deviceinfoUnauthed)),
    status: async (signal) =>
      map.status(await optional(client.get(PATHS.wan, signal, map.wandetectUnauthed)), await optional(hosts(signal))),
    devices: async (includeOffline, signal) =>
      map.devices(await hosts(signal), includeOffline, await optional(client.get(PATHS.topology, signal))),
    async device(mac, signal) {
      const res = await hosts(signal)
      const want = normMac(mac)
      const row = (Array.isArray(res) ? res : []).find((h) => isObj(h) && normMac(String(h.MACAddress ?? '')) === want)
      if (!isObj(row)) throw new RouterError(`未找到设备 ${mac}`, 'ROUTER_NOT_FOUND')
      return { ...map.device(row), raw: row }
    },
    wan: async (signal) => map.wan(await client.get(PATHS.wan, signal, map.wandetectUnauthed)),
    async ports() {
      throw new RouterError('华为驱动尚未适配网口状态', 'ROUTER_NOT_SUPPORTED')
    },
    async wifi() {
      // The Wi-Fi settings page (ntwk/WlanGuideBasic) is known, but not which of its fields hold the SSID list.
      throw new RouterError('华为驱动尚未适配 Wi-Fi 列表，可用 router_raw 读取 ntwk/WlanGuideBasic（type=notshowpassall）', 'ROUTER_NOT_SUPPORTED')
    },
    topology: async (signal) =>
      map.publicTopology(map.topology(await client.get(PATHS.topology, signal), await optional(hosts(signal)))),
    raw: (page, params, signal) => client.get(parseRawPage(page, params), signal),
    close: () => client.logout(),
  }
}

export const huawei: DriverDefinition = {
  id: 'huawei',
  label: DRIVER_LABELS.huawei,
  rawHint:
    '华为（实验性）：page 填 area/name，只读 GET，参数只接受 type。常用：system/HostInfo、system/deviceinfo、' +
    'device/topology、ntwk/wandetect、ntwk/wan（type=active）、ntwk/WlanGuideBasic（type=notshowpassall）。',
  capabilities: ['info', 'status', 'devices', 'wan', 'topology'],
  experimental: true,
  // The index page carries the CSRF pair the web UI logs in with.
  detect: async (probe) => /<meta name="csrf_param"/.test((await probe('/html/index.html')).body),
  create: createHuaweiDriver,
}
