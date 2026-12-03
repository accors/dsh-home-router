/** Maps ZTE web console pages to the brand-neutral shapes. Pure functions: no I/O. */
import type { Device, Json, MeshNode, Port, RouterInfo, RouterStatus, Topology, Wan, Wifi } from '../../types.ts'
import { firstRow, rows } from './client.ts'

type Row = Record<string, Json>
type Page = Record<string, Json>

const str = (v: Json | undefined): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)
const int = (v: Json | undefined): number | undefined => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : typeof v === 'number' ? v : NaN
  return Number.isFinite(n) ? n : undefined
}
const flag = (v: Json | undefined): boolean | undefined => (v === '1' ? true : v === '0' ? false : undefined)

/** Drops undefined fields so results only carry what the router reported. */
function clean<T extends object>(o: T): T {
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k]
  return o
}

/** "22.1Mbps" / "800 Kbps" / "1.2Gbps" → Kbps. */
export function rateKbps(v: Json | undefined): number | undefined {
  const m = typeof v === 'string' ? /^\s*([\d.]+)\s*([KMG]?)bps\s*$/i.exec(v) : null
  if (!m) return undefined
  const scale = { '': 1 / 1000, K: 1, M: 1000, G: 1_000_000 }[m[2].toUpperCase() as '' | 'K' | 'M' | 'G']
  return Math.round(Number(m[1]) * scale * 10) / 10
}

/** Port rates come as "1Mbps" etc., or a bare "0" on an idle port. */
const portRate = (v: Json | undefined) => rateKbps(v) ?? (typeof v === 'string' && /^\s*0+(\.0+)?\s*$/.test(v) ? 0 : undefined)

const connectedWord = (v: string | undefined) => (v === undefined ? null : /^connected$/i.test(v))

export const normMac = (s: string) => s.trim().toLowerCase().replace(/-/g, ':')

export function info(p: Page): RouterInfo {
  const r = firstRow(p, 'OBJ_DEVINFO_ID')
  return clean({
    brand: 'ZTE',
    model: str(r.ModelName),
    name: str(r.AliasName),
    manufacturer: str(r.ManuFacturer),
    serial: str(r.SerialNumber),
    firmware: str(r.SoftwareVer),
    hardware: str(r.HardwareVer),
    uptime_sec: int(r.UpTime),
  })
}

export function status(p: Page): RouterStatus {
  const r = firstRow(p, 'OBJ_HOME_BASICINFO_ID')
  const wan = str(r.WANStatus)
  return clean({
    wan_connected: connectedWord(wan),
    wan_status: wan,
    wan_down_kbps: rateKbps(r.WANDownRate),
    wan_up_kbps: rateKbps(r.WANUpRate),
    online_devices: int(r.AccessDevNum),
    mesh_nodes: int(r.TopoAPNum),
  })
}

// Wireless interface names differ between models; Band is often empty, so infer it from the name.
const IFACE_BAND: Record<string, string> = {
  wl0: '2.4G', wlan0: '2.4G', wlan1: '2.4G', wl1: '2.4G',
  wl3: '5G', wl4: '5G', wlan3: '5G', wlan4: '5G', wlan5: '5G',
}
export const bandOf = (iface: string) => IFACE_BAND[iface.toLowerCase()] ?? (/^(eth|lan)/i.test(iface) ? 'wired' : undefined)

/**
 * The router web UI's own rule. A device behind a Mesh child node (DevMeshType 3) reports the main router's
 * port towards that node as its Interface, so its real link is DirectBand (1 = 2.4G, 2 = 5G, else wired).
 * Models without these fields fall back to Band and the interface name.
 */
function linkOf(r: Row): { band?: string; rssi?: number } {
  if (r.MLOEnable === '1') return { band: 'MLO', rssi: int(r.Rssi) || undefined }
  if (r.DevMeshType === '3') {
    const band = r.DirectBand === '1' ? '2.4G' : r.DirectBand === '2' ? '5G' : 'wired'
    return { band, rssi: band === 'wired' ? undefined : int(r.DirectRssi) || undefined }
  }
  if (r.InterfaceType === '1') return { band: 'wired' }
  return { band: str(r.Band) ?? bandOf(String(r.Interface ?? '')), rssi: int(r.Rssi) || undefined }
}

/** DevMeshType 2 and 4 rows are the Mesh nodes themselves (see router_topology); the router UI leaves them out. */
const isMeshNode = (r: Row) => r.DevMeshType === '2' || r.DevMeshType === '4'

export function device(r: Row): Device {
  return clean({
    mac: normMac(String(r.MACAddress ?? '')),
    name: str(r.DevName),
    hostname: str(r.HostName),
    ip: str(r.IPAddress),
    online: r.Active === '1',
    vendor: str(r.DisplayedVendor),
    type: str(r.DisplayedType),
    ...linkOf(r),
    ap: str(r.ParentDeviceName),
    ap_mac: str(r.ParentDeviceMac) && normMac(String(r.ParentDeviceMac)),
    // The web UI renders these speeds as Kbps and the byte counters as bytes.
    down_kbps: int(r.DownloadSpeed),
    up_kbps: int(r.UploadSpeed),
    bytes_rx: int(r.BytesReceived),
    bytes_tx: int(r.BytesSend),
    online_time_sec: int(r.OnlineTime ?? r.OnlineTimes),
    guest: flag(r.isGuestAcessDev),
  })
}

export function devices(p: Page, includeOffline: boolean): Device[] {
  return rows(p, 'OBJ_LAN_INFO_ID').filter((r) => !isMeshNode(r)).map(device).filter((d) => includeOffline || d.online)
}

export function findDevice(p: Page, mac: string): Row | undefined {
  const want = normMac(mac)
  return rows(p, 'OBJ_LAN_INFO_ID').find((r) => normMac(String(r.MACAddress ?? '')) === want)
}

export function wan(p: Page): Wan {
  const r = firstRow(p, 'OBJ_ETHWANCPPP_ID')
  const s = firstRow(p, 'OBJ_TOTALSPEED_ID')
  const status = str(r.ConnStatus)
  const prefix = str(r.Pd)
  const dns = [r.OverridedDNS1, r.OverridedDNS2, r.DNS1, r.DNS2].map(str).filter((x): x is string => !!x && x !== '0.0.0.0')
  return clean({
    connected: connectedWord(status),
    status,
    status_v6: str(r.ConnStatus6),
    error: str(r.ConnError),
    type: str(r.TransType),
    ip: str(r.IPAddress),
    gateway: str(r.GateWay),
    dns: [...new Set(dns)],
    ipv6: str(r.Gua1),
    ipv6_prefix: prefix && (str(r.PdLen) ? `${prefix}/${r.PdLen}` : prefix),
    mtu: int(r.MTU),
    uptime_sec: int(r.UpTime),
    mac: str(r.WorkIFMac) && normMac(String(r.WorkIFMac)),
    down_kbps: rateKbps(s.TotalDownRate),
    up_kbps: rateKbps(s.TotalUpRate),
  })
}

// Port speed codes as the web UI decodes them: 0 = auto, 1..6 index this list (Mbps), anything else = no link speed.
const PORT_SPEED_MBPS = [10, 100, 1000, 2500, 5000, 10000]
export function portSpeed(code: Json | undefined): number | 'auto' | null {
  const n = Number(code)
  if (code === '' || code == null || !Number.isInteger(n)) return null
  if (n === 0) return 'auto'
  return PORT_SPEED_MBPS[n - 1] ?? null
}

export function ports(p: Page): Port[] {
  const state = new Map(rows(p, 'OBJ_ETHPORT_STATE_ID').map((r) => [String(r._InstID), r]))
  return rows(p, 'OBJ_ETHPORT_INFO_ID').map((r) => {
    const name = String(r.EthPortAliasName ?? '')
    const out: Port = {
      name: name === 'ETH_WAN' ? 'WAN' : name,
      id: str(r._InstID) ?? null,
      upstream: r.EthPortUpStream === '1',
      speed_mbps: portSpeed(r.EthPortSpeed),
      max_speed_mbps: portSpeed(r.EthPortMaxSpeed),
    }
    const s = state.get(String(r._InstID))
    if (s) {
      // EthPortStatus 1 means unplugged; the web UI shows every other value as connected.
      out.connected = s.EthPortStatus !== '1'
      const rx = portRate(s.EthPortRecvRate)
      const tx = portRate(s.EthPortSendRate)
      if (rx !== undefined) out.rx_kbps = rx
      if (tx !== undefined) out.tx_kbps = tx
    }
    return out
  })
}

export function wifi(p: Page): Wifi {
  return clean({
    ssids: rows(p, 'OBJ_WLANAP_ID').map((r) =>
      clean({ ssid: String(r.ESSID ?? ''), enabled: r.Enable === '1', security: str(r.BeaconType), encryption: str(r['11iEncryptType']), id: str(r._InstID) }),
    ),
    mlo_enabled: flag(firstRow(p, 'OBJ_MLO_ID').MLOEnable) ?? null,
  })
}

function meshNode(r: Row): MeshNode {
  return clean({
    name: str(r.DeviceName),
    model: str(r.ModelName),
    ip: str(r.IpAddr),
    mac: str(r.MacAddr) && normMac(String(r.MacAddr)),
    firmware: str(r.SoftwareVer),
    backhaul: str(r.AccessType),
    link_speed_mbps: int(r.LinkSpeed),
    backhaul_rssi: int(r.BhStaRssi) || undefined,
    clients: int(r.accdevCount),
    id: str(r.instID),
    parent: str(r.instID_Parent),
  })
}

export function topology(p: Page): Topology {
  const nodes: MeshNode[] = []
  const ctrl = p.controllerData
  if (ctrl && typeof ctrl === 'object' && !Array.isArray(ctrl)) nodes.push(meshNode(ctrl))
  for (const layer of Object.keys(p).filter((k) => /^agentlay\d+$/.test(k)).sort()) {
    for (const r of rows(p, layer)) nodes.push(meshNode(r))
  }
  return { count: nodes.length, nodes }
}
