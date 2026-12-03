/**
 * Maps Huawei API responses to the unified shapes. Field names are the ones the huawei_mesh_router
 * project reads; anything whose unit or meaning is unclear (rates, link speeds) is left out.
 */
import type { Device, Json, MeshNode, RouterInfo, RouterStatus, Topology, Wan } from '../../types.ts'
import { isObj, normMac, num, str } from '../http.ts'

type Row = Record<string, Json>
const rows = (v: Json | undefined): Row[] => (Array.isArray(v) ? v.filter(isObj) : [])
const obj = (v: Json | undefined): Row => (isObj(v) ? v : {})

/** system/deviceinfo. EmuiVersion "-" means the session is gone. */
export const deviceinfoUnauthed = (v: Json) => !isObj(v) || str(v.EmuiVersion) === '-'
/** ntwk/wandetect. ExternalIPAddress "-" means the session is gone. */
export const wandetectUnauthed = (v: Json) => !isObj(v) || str(v.ExternalIPAddress) === '-'

export function info(v: Json): RouterInfo {
  const d = obj(v)
  return {
    brand: 'Huawei',
    ...pick({
      model: str(obj(d.custinfo).CustDeviceName),
      name: str(d.FriendlyName),
      serial: str(d.SerialNumber),
      firmware: str(d.SoftwareVersion),
      hardware: str(d.HardwareVersion),
      uptime_sec: num(d.UpTime),
    }),
  }
}

/** ntwk/wandetect: Status "Connected", ExternalIPAddress, Uptime. */
export function wan(v: Json): Wan {
  const d = obj(v)
  const status = str(d.Status)
  return {
    connected: status === undefined ? null : status === 'Connected',
    dns: [],
    ...pick({ status, ip: str(d.ExternalIPAddress), uptime_sec: num(d.Uptime) }),
  }
}

/** A HiLink router in the host list (a mesh node), not a client. */
const isRouter = (h: Row) => h.HiLinkDevice === true && str(h.VendorClassID) === 'router'

const BAND: Record<string, string> = { '2.4GHz': '2.4G', '5GHz': '5G', '6GHz': '6G', LAN: 'wired' }

/** system/HostInfo: [{ MACAddress, Active, IPAddress, HostName, ActualName, InterfaceType, IsGuest, rssi, ... }]. */
export function device(h: Row, apOf: Map<string, MeshNode> = new Map()): Device {
  const mac = normMac(str(h.MACAddress) ?? '')
  const ap = apOf.get(mac)
  return {
    mac,
    online: h.Active === true,
    ...pick({
      name: str(h.ActualName),
      hostname: str(h.HostName),
      ip: str(h.IPAddress),
      band: BAND[str(h.InterfaceType) ?? ''],
      rssi: typeof h.rssi === 'number' && h.rssi !== 0 ? h.rssi : undefined,
      ap: ap?.name,
      ap_mac: ap?.mac,
    }),
    ...(h.IsGuest === true ? { guest: true } : {}),
  }
}

export function devices(hosts: Json, includeOffline: boolean, topo?: Json): Device[] {
  const apOf = new Map<string, MeshNode>()
  if (topo !== undefined) {
    const t = topology(topo, hosts)
    for (const n of t.nodes) for (const c of n.children ?? []) apOf.set(c, n)
  }
  return rows(hosts)
    .filter((h) => !isRouter(h))
    .map((h) => device(h, apOf))
    .filter((d) => d.mac && (includeOffline || d.online))
}

export function status(wandetect: Json | undefined, hosts: Json | undefined): RouterStatus {
  const w = wandetect === undefined ? undefined : wan(wandetect)
  return {
    wan_connected: w ? w.connected : null,
    ...pick({
      wan_status: w?.status,
      online_devices: hosts === undefined ? undefined : rows(hosts).filter((h) => !isRouter(h) && h.Active === true).length,
    }),
  }
}

type Node = MeshNode & { children?: string[] }

/**
 * device/topology: [{ MACAddress, HiLinkType, ConnectedDevices: [...] }], the devices hanging off the main
 * router; entries with HiLinkType "Device" are mesh nodes, recursively. Names come from the host list.
 */
export function topology(v: Json, hosts?: Json): { count: number; nodes: Node[] } {
  const names = new Map(rows(hosts).map((h) => [normMac(str(h.MACAddress) ?? ''), h]))
  const main: Node = { id: 'main', name: '主路由', children: [] }
  const nodes: Node[] = [main]
  const walk = (list: Row[], parent: Node) => {
    for (const n of list) {
      const mac = normMac(str(n.MACAddress) ?? '')
      if (!mac) continue
      parent.children!.push(mac)
      if (str(n.HiLinkType) !== 'Device') continue
      const h = names.get(mac) ?? {}
      const node: Node = { id: mac, mac, parent: parent.id, children: [], ...pick({ name: str(h.ActualName) ?? str(h.HostName), ip: str(h.IPAddress) }) }
      nodes.push(node)
      walk(rows(n.ConnectedDevices), node)
    }
  }
  walk(rows(v), main)
  for (const n of nodes) n.clients = n.children!.filter((c) => !nodes.some((m) => m.mac === c)).length
  return { count: nodes.length, nodes }
}

/** Topology without the internal child lists. */
export const publicTopology = (t: { count: number; nodes: Node[] }): Topology => ({
  count: t.count,
  nodes: t.nodes.map(({ children: _c, ...n }) => n),
})

function pick<T extends Record<string, unknown>>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>
}
