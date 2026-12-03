/**
 * OpenWrt data → the unified shapes. Field names come from live 18.06.9 (Lua LuCI) and 25.12.6 (ubus) test
 * machines. OpenWrt keeps no "online" flag: the device list is what DHCP leases and the neighbour table
 * know, so every listed device counts as online.
 */
import type { Device, Json, Port, RouterInfo, Wan } from '../../types.ts'
import { isObj, normMac, num, str } from '../http.ts'

type Obj = Record<string, Json>
const obj = (v: Json | undefined): Obj => (isObj(v) ? v : {})
const list = (v: Json | undefined): Json[] => (Array.isArray(v) ? v : [])
const clean = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T

// ---------- ubus (JavaScript LuCI, 19.07+) ----------

export function infoUbus(board: Json, sysinfo: Json): RouterInfo {
  const b = obj(board)
  const rel = obj(b.release)
  return clean({
    brand: str(rel.distribution) ?? 'OpenWrt',
    model: str(b.model),
    name: str(b.hostname),
    firmware: [str(rel.version), str(rel.revision)].filter(Boolean).join(' ') || undefined,
    hardware: str(b.board_name),
    uptime_sec: num(obj(sysinfo).uptime),
  })
}

const ifaces = (dump: Json) => list(obj(dump).interface).map(obj)
/** The interface holding the IPv4 default route, else the one named wan. */
const wanIface = (dump: Json) =>
  ifaces(dump).find((i) => list(i.route).some((r) => obj(r).target === '0.0.0.0' && obj(r).mask === 0)) ??
  ifaces(dump).find((i) => i.interface === 'wan')

/** The WAN's network device (eth1, pppoe-wan, …). */
export const wanDevice = (dump: Json) => str(wanIface(dump)?.l3_device)

export function wanUbus(dump: Json, netdevs: Json): Wan {
  const w = wanIface(dump)
  if (!w) return { connected: null, dns: [] }
  const w6 = ifaces(dump).find((i) => i.interface === 'wan6' || (i.interface !== w.interface && i.l3_device === w.l3_device && list(i['ipv6-address']).length))
  const v4 = obj(list(w['ipv4-address'])[0])
  const gw = list(w.route).map(obj).find((r) => r.target === '0.0.0.0' && r.mask === 0)
  const dev = obj(obj(netdevs)[str(w.l3_device) ?? ''])
  const v6 = obj(list(w6?.['ipv6-address'] ?? w['ipv6-address'])[0])
  const p6 = obj(list(w6?.['ipv6-prefix'] ?? w['ipv6-prefix'])[0])
  return clean({
    connected: w.up === true && !!str(v4.address),
    status: w.up === true ? 'up' : 'down',
    type: str(w.proto),
    ip: str(v4.address),
    gateway: str(gw?.nexthop),
    dns: [...list(w['dns-server']), ...list(w6?.['dns-server'])].map((d) => str(d)).filter((d): d is string => !!d),
    ipv6: str(v6.address),
    ipv6_prefix: str(p6.address) ? `${str(p6.address)}/${num(p6.mask) ?? ''}` : undefined,
    mtu: num(dev.mtu),
    uptime_sec: num(w.uptime),
    mac: str(dev.mac) && normMac(str(dev.mac)!),
  })
}

/** IPv4 networks the router serves (every interface but the WAN and loopback). */
function lanNets(dump: Json): [number, number][] {
  const wan = wanIface(dump)?.interface
  return ifaces(dump)
    .filter((i) => i.interface !== wan && i.interface !== 'loopback')
    .flatMap((i) => list(i['ipv4-address']).map(obj))
    .flatMap((a) => {
      const ip = ipv4(str(a.address))
      const mask = num(a.mask)
      if (ip === undefined || mask === undefined) return []
      const m = mask === 0 ? 0 : (~0 << (32 - mask)) >>> 0
      return [[(ip & m) >>> 0, m] as [number, number]]
    })
}
function ipv4(s: string | undefined): number | undefined {
  const p = s?.split('.').map(Number)
  return p && p.length === 4 && p.every((x) => x >= 0 && x <= 255) ? ((p[0]! << 24) | (p[1]! << 16) | (p[2]! << 8) | p[3]!) >>> 0 : undefined
}

/** LAN clients from the host hints (neighbours and leases), without the router's own interfaces. */
export function devicesUbus(hints: Json, leases: Json, netdevs: Json, dump: Json): (Device & { raw: Json })[] {
  const own = new Set(Object.values(obj(netdevs)).map((d) => normMac(str(obj(d).mac) ?? '')))
  const nets = lanNets(dump)
  const inLan = (ip: string) => {
    const n = ipv4(ip)
    return n !== undefined && nets.some(([net, m]) => ((n & m) >>> 0) === net)
  }
  const leaseOf = new Map(list(obj(leases).dhcp_leases).map(obj).map((l) => [normMac(str(l.macaddr) ?? ''), l]))
  const out: (Device & { raw: Json })[] = []
  for (const [mac, h] of Object.entries(obj(hints))) {
    const m = normMac(mac)
    if (own.has(m)) continue
    const hint = obj(h)
    const lease = leaseOf.get(m)
    const ip = list(hint.ipaddrs).map((x) => str(x)).find((x): x is string => !!x && inLan(x)) ?? str(lease?.ipaddr)
    if (!ip && !lease) continue // a WAN-side neighbour (the ISP's gateway), not a LAN client
    out.push({ ...clean({ mac: m, name: str(hint.name) ?? str(lease?.hostname), ip, online: true }), raw: { hint, ...(lease ? { lease } : {}) } })
  }
  return out.sort((a, b) => (a.ip ?? '').localeCompare(b.ip ?? '', undefined, { numeric: true }))
}

/** Built-in ports with their roles (newer LuCI); older builds list every physical Ethernet device instead. */
export function portsUbus(builtin: Json | undefined, netdevs: Json, wanDevice: string | undefined): Port[] {
  const devs = obj(netdevs)
  const roles = list(obj(builtin).result).map(obj)
  const named = roles.length
    ? roles.map((r) => ({ device: str(r.device) ?? '', upstream: r.role === 'wan' }))
    : Object.values(devs).map(obj).filter((d) => d.devtype === 'ethernet' && d.wireless !== true && !/^(br-|lo$)/.test(str(d.name) ?? ''))
      .map((d) => ({ device: str(d.name) ?? '', upstream: d.name === wanDevice }))
  return named.filter((p) => p.device).map(({ device, upstream }) => {
    const link = obj(obj(devs[device]).link)
    const carrier = link.carrier === true
    const speed = num(link.speed)
    // Virtual NICs report -1: the link is up but has no speed.
    const rate = carrier ? (speed !== undefined && speed > 0 ? speed : 'auto') : null
    return clean({ name: device, id: device, upstream, speed_mbps: rate, max_speed_mbps: rate, connected: carrier })
  })
}

// ---------- Lua LuCI (18.06 and older) ----------

/** The overview's system table, by row label (English, or Chinese with the zh-cn language pack). */
const INFO_ROWS: Record<string, keyof RouterInfo> = {
  Hostname: 'name', 主机名: 'name', Model: 'model', 型号: 'model', 主机型号: 'model',
  'Firmware Version': 'firmware', 固件版本: 'firmware', Architecture: 'hardware', 架构: 'hardware',
}

export function infoLua(html: string, overview: Json): RouterInfo {
  const info: Record<string, string> = {}
  // <div class="td left" width="33%">Model</div><div class="td left">…</div>, or the same with <td>.
  for (const m of html.matchAll(/<(div|td)[^>]*width="33%"[^>]*>\s*([^<]+?)\s*<\/\1>\s*<(div|td)[^>]*>([\s\S]*?)<\/\3>/g)) {
    const key = INFO_ROWS[m[2]!]
    const value = m[4]!.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').replace(/\s*\/\s*$/, '').trim()
    if (key && value && value !== '?' && !info[key]) info[key] = value
  }
  return clean({
    brand: /openwrt/i.test(info.firmware ?? '') ? 'OpenWrt' : (info.firmware?.split(' ')[0] ?? 'OpenWrt'),
    model: info.model,
    name: info.name,
    firmware: info.firmware,
    hardware: info.hardware,
    uptime_sec: num(obj(overview).uptime),
  })
}

export function wanLua(overview: Json): Wan {
  const o = obj(overview)
  const w = isObj(o.wan) ? o.wan : undefined
  const w6 = obj(o.wan6)
  if (!w && !isObj(o.wan6)) return { connected: null, dns: [] }
  const ip6 = str(w6.ip6addr)
  return clean({
    connected: !!str(w?.ipaddr),
    type: str(w?.proto) ?? str(w6.proto),
    ip: str(w?.ipaddr),
    gateway: str(w?.gwaddr),
    dns: [...list(w?.dns), ...list(w6.dns)].map((d) => str(d)).filter((d): d is string => !!d),
    ipv6: ip6?.replace(/\/\d+$/, ''),
    ipv6_prefix: str(w6.ip6prefix),
    uptime_sec: num(w?.uptime ?? w6.uptime),
    mac: str(w?.mac) && normMac(str(w?.mac)!),
  })
}

/** dhcplease_status answers [IPv4 leases, IPv6 leases]. */
export function devicesLua(leases: Json): (Device & { raw: Json })[] {
  const [v4, v6] = [list(list(leases)[0]).map(obj), list(list(leases)[1]).map(obj)]
  const out = new Map<string, Device & { raw: Json }>()
  for (const l of v4) {
    const mac = normMac(str(l.macaddr) ?? '')
    if (mac) out.set(mac, { ...clean({ mac, name: str(l.hostname), ip: str(l.ipaddr), online: true }), raw: l })
  }
  // An IPv6-only lease still names a device; its MAC is only known when the DUID carries one.
  for (const l of v6) {
    const mac = normMac(str(l.macaddr) ?? '')
    if (mac && !out.has(mac)) out.set(mac, { ...clean({ mac, name: str(l.hostname), online: true }), raw: l })
  }
  return [...out.values()]
}

/** iface_status/lan,wan: the WAN device and the Ethernet members of the LAN bridges. No link speed in 18.06. */
export function portsLua(ifaceStatus: Json): Port[] {
  const out = new Map<string, Port>()
  for (const i of list(ifaceStatus).map(obj)) {
    const upstream = i.id === 'wan' || i.id === 'wan6'
    const members = list(i.subdevices).map(obj)
    const devs = members.length ? members : [i]
    for (const d of devs) {
      const name = str(d.ifname) ?? str(d.name)
      if (!name || d.type !== 'ethernet' || out.has(name)) continue
      const up = d.is_up === true
      out.set(name, { name, id: name, upstream, speed_mbps: up ? 'auto' : null, max_speed_mbps: up ? 'auto' : null, connected: up })
    }
  }
  return [...out.values()]
}
