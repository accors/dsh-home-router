/** Experimental driver for OpenWrt and LuCI-based firmware: ubus on 19.07+, the Lua LuCI pages on 18.06 and older. */
import { RouterError } from '../../errors.ts'
import type { DriverDefinition, DriverOptions, Json, RouterDriver } from '../../types.ts'
import { DRIVER_LABELS } from '../catalog.ts'
import { normMac } from '../http.ts'
import { OpenwrtClient } from './client.ts'
import * as map from './map.ts'
import { OPENWRT_READ_LUA, OPENWRT_READ_UBUS } from './read-apis.ts'

/**
 * Refused even when a catalog lists them as reads: file.* reads any file (password hashes included),
 * session.* is the login itself, and names like these can act on the router.
 */
const NEVER = /^(file|session)\.|upgrade|reboot|reset|restore|exec|write|set|apply|commit|delete|remove|add|login|logout/i

/** Path arguments: interface names and lists (lan,wan), never a segment starting with a dot (no ".."). */
const ARG_PATH = /^[\w,:-][\w.,:-]*(\/[\w,:-][\w.,:-]*)*$/

/**
 * ubus: page "object.method", params passed as its arguments. Lua: page is a catalogued URL, optionally with
 * path arguments (admin/network/iface_status/wan,lan). Returns what the client should fetch.
 */
export function parseRawPage(page: string, params: Record<string, string>, mode: 'ubus' | 'lua'): { ubus: [string, string]; args: Record<string, Json> } | { lua: string } {
  if (NEVER.test(page)) throw new RouterError(`${page} 可能不是只读接口，已拒绝`, 'ROUTER_CONFIG')
  if (mode === 'ubus') {
    const m = /^([\w.-]+)\.(\w+)$/.exec(page)
    if (!m) throw new RouterError(`非法接口名: ${page}（新版 OpenWrt 填 ubus 的 object.method，如 luci-rpc.getDHCPLeases）`, 'ROUTER_CONFIG')
    if (!OPENWRT_READ_UBUS.has(page)) throw new RouterError(`${page} 不在已分析固件的只读接口清单里`, 'ROUTER_CONFIG')
    return { ubus: [m[1]!, m[2]!], args: params }
  }
  if (Object.keys(params).length) throw new RouterError('旧版 OpenWrt 的页面不接受附加参数，路径参数请直接写在 page 里', 'ROUTER_CONFIG')
  const [path, query] = page.split('?') as [string, string | undefined]
  const base = [...OPENWRT_READ_LUA].find((n) => {
    const [p, q] = n.split('?')
    return q === query && (path === p || (path.startsWith(`${p}/`) && ARG_PATH.test(path.slice(p!.length + 1))))
  })
  if (!base) throw new RouterError(`${page} 不在已分析固件的只读页面清单里`, 'ROUTER_CONFIG')
  return { lua: page }
}

function createOpenwrtDriver(options: DriverOptions): RouterDriver {
  const client = new OpenwrtClient(options)
  const mode = (signal?: AbortSignal) => client.detectMode(signal)
  const ubus = (o: string, m: string, signal?: AbortSignal, args: Record<string, Json> = {}) => client.ubus(o, m, args, signal)
  const overview = (signal?: AbortSignal) => client.lua('admin/status/overview?status=1', true, signal)

  async function devices(signal?: AbortSignal) {
    if ((await mode(signal)) === 'lua') return map.devicesLua(await client.lua('admin/network/dhcplease_status', true, signal))
    const hints = await ubus('luci-rpc', 'getHostHints', signal)
    const leases = await ubus('luci-rpc', 'getDHCPLeases', signal)
    return map.devicesUbus(hints, leases, await ubus('luci-rpc', 'getNetworkDevices', signal), await ubus('network.interface', 'dump', signal))
  }
  async function wan(signal?: AbortSignal) {
    if ((await mode(signal)) === 'lua') return map.wanLua(await overview(signal))
    return map.wanUbus(await ubus('network.interface', 'dump', signal), await ubus('luci-rpc', 'getNetworkDevices', signal))
  }
  const strip = (list: (Awaited<ReturnType<typeof devices>>)) => list.map(({ raw: _raw, ...d }) => d)

  return {
    async info(signal) {
      if ((await mode(signal)) === 'lua') return map.infoLua(String(await client.lua('admin/status/overview', false, signal)), await overview(signal))
      return map.infoUbus(await ubus('system', 'board', signal), await ubus('system', 'info', signal))
    },
    async status(signal) {
      const w = await wan(signal)
      return { wan_connected: w.connected, ...(w.status ? { wan_status: w.status } : {}), online_devices: (await devices(signal)).length }
    },
    devices: async (_includeOffline, signal) => strip(await devices(signal)),
    async device(mac, signal) {
      const want = normMac(mac)
      const d = (await devices(signal)).find((x) => x.mac === want)
      if (!d) throw new RouterError(`未找到设备 ${mac}`, 'ROUTER_NOT_FOUND')
      return d
    },
    wan,
    async ports(signal) {
      if ((await mode(signal)) === 'lua') return map.portsLua(await client.lua('admin/network/iface_status/lan,wan', true, signal))
      const builtin = await ubus('luci', 'getBuiltinEthernetPorts', signal).catch((err: unknown) => {
        if (err instanceof RouterError && err.code === 'ROUTER_NOT_SUPPORTED') return undefined // before 21.02
        throw err
      })
      const wanDevice = map.wanDevice(await ubus('network.interface', 'dump', signal))
      return map.portsUbus(builtin, await ubus('luci-rpc', 'getNetworkDevices', signal), wanDevice)
    },
    async wifi() {
      throw new RouterError(
        'OpenWrt 驱动尚未适配 Wi-Fi 列表（测试环境没有无线网卡，字段未经验证），可用 router_raw 读取 luci-rpc.getWirelessDevices（新版）或 admin/network/wireless_status（旧版）',
        'ROUTER_NOT_SUPPORTED',
      )
    },
    async topology() {
      throw new RouterError('OpenWrt 没有 Mesh 拓扑接口', 'ROUTER_NOT_SUPPORTED')
    },
    async raw(page, params, signal) {
      const target = parseRawPage(page, params, await mode(signal))
      return 'lua' in target ? client.lua(target.lua, true, signal) : client.ubus(target.ubus[0], target.ubus[1], target.args, signal)
    },
    close: () => client.logout(),
  }
}

export const openwrt: DriverDefinition = {
  id: 'openwrt',
  label: DRIVER_LABELS.openwrt!,
  rawHint:
    'OpenWrt（实验性）：新版（19.07+）page 填 ubus 的 object.method，如 luci-rpc.getDHCPLeases、network.interface.dump、system.board、' +
    'luci-rpc.getWirelessDevices，params 作为调用参数；旧版（18.06 及以前）page 填 LuCI 路径，如 admin/status/overview?status=1、' +
    'admin/network/iface_status/lan,wan、admin/network/dhcplease_status。只放行已分析固件里的只读接口。',
  capabilities: ['info', 'status', 'devices', 'wan', 'ports'],
  experimental: true,
  // Both LuCI generations serve the same login form; Xiaomi's LuCI is detected earlier and has its own.
  detect: async (probe) => /name="luci_password"/.test((await probe('/cgi-bin/luci/')).body),
  create: createOpenwrtDriver,
}
