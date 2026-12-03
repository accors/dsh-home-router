/**
 * Maps Xiaomi API responses to the unified shapes. Field names are the ones the admin pages read
 * (index.htm, topograph.htm, the www bundles); anything whose unit or meaning they leave unclear
 * (speeds, device type codes) is left out.
 */
import type { Device, Json, MeshNode, RouterInfo, RouterStatus, Ssid, Topology, Wan, Wifi } from '../../types.ts'
import { isObj, normMac, num, str } from '../http.ts'

type Row = Record<string, Json>
const rows = (v: Json | undefined): Row[] => (Array.isArray(v) ? v.filter(isObj) : [])

/** xqsystem/init_info. */
export function info(init: Row, status: Row = {}): RouterInfo {
  const hw = isObj(status.hardware) ? status.hardware : {}
  return {
    brand: 'Xiaomi',
    ...pick({
      model: str(init.hardware) ?? str(hw.platform),
      name: str(init.routername),
      firmware: str(init.romversion) ?? str(hw.version),
      uptime_sec: num(status.upTime),
    }),
  }
}

/** misystem/status: count.all / count.online; the WAN state itself is in wan_info. */
export function status(s: Row, wanInfo?: Row): RouterStatus {
  const count = isObj(s.count) ? s.count : {}
  return {
    wan_connected: wanInfo ? wan(wanInfo).connected : null,
    ...pick({ online_devices: num(count.online) }),
  }
}

/** misystem/devicelist: list[] of { mac, name, oname, ip: [{ ip }], isap, ... }. */
export function device(r: Row): Device {
  const ips = rows(r.ip).map((x) => str(x.ip)).filter((x): x is string => !!x)
  return {
    mac: normMac(str(r.mac) ?? ''),
    // devicelist lists the devices attached now.
    online: true,
    ...pick({ name: str(r.name), hostname: str(r.oname), ip: ips[0] }),
  }
}

export function devices(list: Row): Device[] {
  return rows(list.list).map(device).filter((d) => d.mac)
}

/**
 * xqnetwork/wan_info: info { mac, mtu, ipv4: [{ ip, mask }], gateway, details: { wanType }, status, uptime }.
 * DNS servers are collected from any dns* field, since models name them differently.
 */
export function wan(res: Row): Wan {
  const i = isObj(res.info) ? res.info : {}
  const v4 = rows(i.ipv4)[0] ?? {}
  const details = isObj(i.details) ? i.details : {}
  const dns = Object.entries({ ...i, ...details })
    .filter(([k]) => /^dns/i.test(k))
    .flatMap(([, v]) => (Array.isArray(v) ? v : [v]))
    .map((v) => str(v))
    .filter((v): v is string => !!v && v !== '0.0.0.0')
  const ip = str(v4.ip)
  return {
    // The pages show "connected" once the WAN has an address; the status codes are not documented.
    connected: ip ? true : null,
    dns: [...new Set(dns)],
    ...pick({
      status: str(i.status),
      type: str(details.wanType),
      ip,
      gateway: str(i.gateway),
      mtu: num(i.mtu),
      uptime_sec: num(i.uptime),
      mac: str(i.mac) ? normMac(str(i.mac)!) : undefined,
    }),
  }
}

/** xqnetwork/wifi_detail_all: info[] of { ssid, status ("1" on), encryption, ... }. */
export function wifi(res: Row): Wifi {
  const ssids: Ssid[] = rows(res.info)
    .filter((w) => str(w.ssid))
    .map((w, i) => ({ ssid: str(w.ssid)!, enabled: str(w.status) === '1', id: str(w.ifname) ?? String(i), ...pick({ encryption: str(w.encryption) }) }))
  return { ssids }
}

/** misystem/topo_graph: graph is the router, its `leafs` the nodes below it, recursively. */
export function topology(res: Row): Topology {
  const nodes: MeshNode[] = []
  const walk = (n: Row, parent?: string) => {
    const id = str(n.ip) ?? str(n.name)
    nodes.push(pick({ name: str(n.name), ip: str(n.ip), mac: str(n.mac) ? normMac(str(n.mac)!) : undefined, backhaul: str(n.link_type), parent }))
    for (const leaf of rows(n.leafs)) walk(leaf, id)
  }
  if (isObj(res.graph)) walk(res.graph)
  return { count: nodes.length, nodes }
}

function pick<T extends Record<string, unknown>>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>
}
