/**
 * Maps TP-Link "ds" responses to the unified shapes. Field names and values are the ones the web UI's
 * uci.js names (hosts_info, network, wireless, port_manage, hyfi); fields whose unit or meaning the
 * front end does not make clear (speeds) are left out.
 */
import type { Device, Json, MeshNode, Port, RouterInfo, RouterStatus, Ssid, Topology, Wan, Wifi } from '../../types.ts'
import { isObj, normMac, num, str } from '../http.ts'

type Row = Record<string, Json>

/** Tables come back as [{ section_1: {...} }, { section_2: {...} }]; plain sections as objects. */
export function table(v: Json | undefined): Row[] {
  if (Array.isArray(v)) {
    return v.flatMap((x) => {
      if (!isObj(x)) return []
      const vals = Object.values(x)
      return vals.length === 1 && isObj(vals[0]) ? [vals[0]] : [x]
    })
  }
  return isObj(v) ? [v] : []
}

export const section = (res: Row, module: string, name: string): Row => {
  const m = res[module]
  return isObj(m) && isObj(m[name]) ? m[name] : {}
}

/** Names the web UI stores URI-encoded. */
export const text = (v: Json | undefined): string | undefined => {
  const s = str(v)
  if (!s) return undefined
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

export function info(res: Row): RouterInfo {
  const d = section(res, 'device_info', 'info')
  return {
    brand: 'TP-Link',
    ...pick({ model: text(d.device_model), name: text(d.device_name), firmware: text(d.sw_version), hardware: text(d.hw_version) }),
  }
}

// network.wan_status.link_status: 0 down, 1 up, 2 coming up, 3 going down, 4 down (exception).
const LINK: Record<string, boolean | null> = { '0': false, '1': true, '2': null, '3': null, '4': false }

export function status(res: Row): RouterStatus {
  const w = section(res, 'network', 'wan_status')
  const hosts = res.hosts_info
  const nodes = isObj(res.hyfi) ? table(res.hyfi.connected_ext) : []
  return {
    wan_connected: LINK[str(w.link_status) ?? ''] ?? null,
    ...pick({ wan_status: str(w.link_status) }),
    ...(isObj(hosts) ? { online_devices: table(hosts.online_host).filter(client).length } : {}),
    ...(nodes.length ? { mesh_nodes: nodes.length + 1 } : {}),
  }
}

// hosts_info: type "0" wired, "1" wireless, "2" guest wireless; wifi_mode "0" 2.4G, "1"–"3" 5G radios, "4" 6G.
const BAND: Record<string, string> = { '0': '2.4G', '1': '5G', '2': '5G', '3': '5G', '4': '6G' }

export function device(r: Row, online: boolean): Device {
  const type = str(r.type)
  const wired = type === '0'
  return {
    mac: normMac(str(r.mac) ?? ''),
    online,
    ...pick({
      name: text(r.name) ?? text(r.hostname),
      hostname: text(r.hostname),
      ip: str(r.ip),
      band: wired ? 'wired' : BAND[str(r.wifi_mode) ?? ''],
      ap_mac: str(r.parent_mac) ? normMac(str(r.parent_mac)!) : undefined,
    }),
    ...(type === '2' ? { guest: true } : {}),
  }
}

/** Mesh satellites show up in the host tables too (is_mesh "1"); they belong to the topology. */
const client = (r: Row) => str(r.is_mesh) !== '1'

export function devices(res: Row, includeOffline: boolean): Device[] {
  const h = isObj(res.hosts_info) ? res.hosts_info : {}
  const out = table(h.online_host).filter(client).map((r) => device(r, true))
  if (includeOffline) out.push(...table(h.offline_host).filter(client).map((r) => device(r, false)))
  return out.filter((d) => d.mac)
}

export function wan(res: Row): Wan {
  const w = section(res, 'network', 'wan_status')
  const p = section(res, 'protocol', 'wan')
  // An unconnected WAN reports 0.0.0.0 for every address.
  const addr = (v: Json | undefined) => (str(v) && str(v) !== '0.0.0.0' ? str(v) : undefined)
  const dns = [addr(w.pri_dns), addr(w.snd_dns)].filter((x): x is string => !!x)
  return {
    connected: LINK[str(w.link_status) ?? ''] ?? null,
    dns,
    ...pick({
      status: str(w.link_status),
      error: str(w.error_code) && str(w.error_code) !== '0' ? str(w.error_code) : undefined,
      type: str(p.wan_type) ?? str(w.proto),
      ip: addr(w.ipaddr),
      gateway: addr(w.gateway),
      mtu: num(w.mtu),
      uptime_sec: num(w.up_time),
      mac: str(w.macaddr) ? normMac(str(w.macaddr)!) : undefined,
    }),
  }
}

/** port_manage.dev_info: one entry per device (the router, mesh nodes), each with phy_info rows. */
export function ports(res: Row): Port[] {
  const devs = table(isObj(res.port_manage) ? res.port_manage.dev_info : undefined)
  const own = devs.find((d) => str(d.cap) === '1') ?? devs[0]
  const phys = own && Array.isArray(own.phy_info) ? own.phy_info.filter(isObj) : []
  return phys.map((p, i) => {
    const role = str(p.role) ?? ''
    const rate = num(p.nego_rate)
    const st = str(p.status)
    return {
      name: role ? `${role.toUpperCase()}${phys.filter((x, j) => j < i && str(x.role) === role).length + 1}` : `PORT${i + 1}`,
      id: str(p.phy) ?? null,
      upstream: /^wan/i.test(role),
      speed_mbps: rate && rate > 0 ? rate : null,
      max_speed_mbps: null,
      ...(st === '1' || st === '0' ? { connected: st === '1' } : {}),
    }
  })
}

export function wifi(res: Row): Wifi {
  const w = isObj(res.wireless) ? res.wireless : {}
  const ssids: Ssid[] = []
  for (const [id, v] of Object.entries(w)) {
    if (!/^wlan_host_/.test(id) || !isObj(v)) continue
    const ssid = text(v.ssid)
    if (!ssid) continue
    // auth and encryption are numeric codes the front end does not spell out; left to router_raw.
    ssids.push({ ssid, enabled: str(v.enable) === '1' || v.enable === true, id })
  }
  return { ssids }
}

/** hyfi.connected_ext lists the mesh satellites; the router itself is the root. */
export function topology(res: Row): Topology {
  const ext = isObj(res.hyfi) ? table(res.hyfi.connected_ext) : []
  const nodes: MeshNode[] = ext.map((e) => pick({ name: text(e.name), ip: str(e.ip), mac: str(e.mac) ? normMac(str(e.mac)!) : undefined }))
  return { count: nodes.length + 1, nodes }
}

function pick<T extends Record<string, unknown>>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>
}
