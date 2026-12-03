/**
 * Xiaomi routers (MiWiFi / "xiaoqiang"): the admin API is /cgi-bin/luci/;stok=<token>/api/<module>/<method>.
 * Its LuCI controllers ship as obfuscated bytecode, which is not read here; the admin pages are plain
 * templates (usr/lib/lua/luci/view) and front-end bundles (www), and they name every API they call.
 * Whether a call is a GET or a POST says nothing reliable (upgrade_rom is fetched with getJSON),
 * so read or write is judged from the method name, and left unknown when the name does not tell.
 */
import { categoriesOf, type Category } from '@dsh-home-router/sample-kit'
import type { Rootfs } from '../fs.ts'
import type { Access, Endpoint, Finding, Page } from '../types.ts'

const VIEW_ROOT = 'usr/lib/lua/luci/view'
const API_PATTERNS = [
  /\/api\/([a-z_]+)\/([a-z_0-9]+)/g,
  /build_url\(\s*["']api["']\s*,\s*["']([a-z_]+)["']\s*,\s*["']([a-z_0-9]+)["']/g,
]

/** module.method for every API a page or script names. */
export function apiCalls(text: string): string[] {
  const out = new Set<string>()
  for (const re of API_PATTERNS) for (const [, mod, method] of text.matchAll(re)) out.add(`${mod}.${method}`)
  return [...out]
}

const WRITE = /^(set|del|delete|add|edit|clear|reset|reboot|shutdown|upgrade|flash|upload|cancel|umount|active|login|logout|disable|enable|start|stop|apply|manually|scan|c)_|_(add|del|edit|switch|start|stop|apply|reload|off|bind|unbind|clone|test|opt|init)$|^(reboot|reset|shutdown|login|active|cancel|request|request_smartcontroller|mac_bind|mac_unbind|mac_clone|set_log|bandwidth_test|diag_set_paras)$/
const READ = /^(get|check|query)_|_(info|info_v2|status|list|detail|detail_all|detail_all_two|log|result|record|paras|map|graph|time|name|mode|limits|config|signal|server|v2)$|^(status|newstatus|devicelist|diagdevicelist|diagdiskstatus|diagudiskstatus|messages|sys_log|lan_dhcp|wan_link|nettb2|netupspeed|disk_smartctl|country_code|init_info)$/

export function accessOfMethod(method: string): Access {
  if (WRITE.test(method)) return 'write'
  if (READ.test(method)) return 'read'
  return 'unknown'
}

/** Well-known Xiaomi APIs; names alone are too vague for these. */
const KNOWN: Record<string, Category[]> = {
  'misystem.devicelist': ['devices'],
  'xqnetwork.macbind_info': ['devices'],
  'misystem.status': ['system', 'wan'],
  'misystem.newstatus': ['system', 'wan'],
  'misystem.router_info': ['system'],
  'misystem.sys_time': ['system'],
  'xqsystem.init_info': ['system'],
  'xqnetwork.wan_info': ['wan'],
  'xqnetwork.get_wan_status': ['wan'],
  'xqnetwork.pppoe_status': ['wan'],
  'misystem.pppoe_status': ['wan'],
  'xqnetwork.get_wan6_info_v2': ['wan'],
  'xqnetwork.ipv6_status': ['wan'],
  'xqnetwork.wifi_detail_all': ['wifi'],
  'xqnetwork.wifi_detail_all_two': ['wifi'],
  'xqnetwork.wifi_macfilter_info': ['wifi'],
  'xqnetwork.get_wan_lan_port': ['ports'],
  'xqnetwork.get_sfp': ['ports'],
  'misystem.topo_graph': ['topology'],
  'misystem.get_mesh_bh_mode': ['topology'],
}

/** Features the plugin does not report on. */
const UNRELATED = /^(xqmobile|xqsmarthome|xqdatacenter|misns|url_fw)\.|\.(diag|ddns|vpn|smartvpn|mi_vpn|docker|portainer|samba|swap|storage|usb|disk|qos|redirect|portforward|dmz|upnp|nfc|miotrelay|sim|pt_|vs_|alg_|privacy|language|ps_)/

export function categoriesOfApi(name: string): Category[] {
  if (KNOWN[name]) return KNOWN[name]
  if (UNRELATED.test(name)) return []
  return categoriesOf(name.replace(/\./g, '_')).filter((c) => {
    if (c === 'devices') return /device|host|client|sta/.test(name) && !/storage|usb|disk/.test(name)
    // The module names misystem and xqsystem would put everything here; only KNOWN ones count.
    return c !== 'system'
  })
}

export function analyzeXiaomi(fs: Rootfs): Finding | undefined {
  if (!fs.exists('usr/share/xiaoqiang')) return undefined
  const sources = [...fs.files(`${VIEW_ROOT}/web`, /\.htm$/), ...fs.files('www', /\.(html?|js)$/)]
  const pages: Page[] = []
  const used = new Map<string, Set<string>>()
  for (const f of sources) {
    const calls = apiCalls(fs.read(f) ?? '')
    if (!calls.length) continue
    // Templates are named as LuCI names them (web/inc/sysinfo); web files by their path under www.
    const page = f.startsWith(VIEW_ROOT) ? f.slice(VIEW_ROOT.length + 1).replace(/\.htm$/, '') : f
    pages.push({ path: page })
    for (const c of calls) {
      if (!used.has(c)) used.set(c, new Set())
      used.get(c)!.add(page)
    }
  }
  const endpoints: Endpoint[] = [...used.keys()].sort().map((name) => {
    const access = accessOfMethod(name.slice(name.indexOf('.') + 1))
    return {
      kind: 'http',
      name: `api:${name}`,
      access,
      categories: access === 'write' ? [] : categoriesOfApi(name),
      usedBy: [...used.get(name)!].sort(),
    }
  })

  // /usr/share/xiaoqiang/xiaoqiang_version is UCI: option ROM '1.1.7', option HARDWARE 'RP04'.
  const ver = fs.read('usr/share/xiaoqiang/xiaoqiang_version') ?? ''
  const opt = (k: string) => new RegExp(`option\\s+${k}\\s+'([^']*)'`).exec(ver)?.[1]
  return {
    stack: 'xiaomi-api',
    firmware: {
      vendor: 'Xiaomi',
      ...(opt('HARDWARE') ? { model: opt('HARDWARE') } : {}),
      ...(opt('ROM') ? { version: opt('ROM') } : {}),
    },
    pages: pages.sort((a, b) => a.path.localeCompare(b.path)),
    endpoints,
  }
}
