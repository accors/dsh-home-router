/**
 * OpenWrt with the JavaScript LuCI (19.07+): rpcd ACLs say which ubus methods are reads and which are writes,
 * menu.d lists the pages, and each page's view declares the ubus methods and UCI configs it uses.
 */
import { categoriesOf, type Category } from '@dsh-home-router/sample-kit'
import { parseShellVars, type Rootfs } from '../fs.ts'
import type { Access, Endpoint, Finding, Page } from '../types.ts'

interface AclGroup {
  read?: { ubus?: Record<string, string[]>; uci?: string[] }
  write?: { ubus?: Record<string, string[]>; uci?: string[] }
}

interface MenuEntry {
  title?: string
  action?: { type?: string; path?: string }
  depends?: { acl?: string[] }
}

/** Well-known OpenWrt methods and what they tell; names alone are too vague for these. */
const KNOWN: Record<string, Category[]> = {
  'luci-rpc.getDHCPLeases': ['devices'],
  'luci-rpc.getHostHints': ['devices'],
  'iwinfo.assoclist': ['devices', 'wifi'],
  'luci-rpc.getWirelessDevices': ['wifi'],
  'iwinfo.info': ['wifi'],
  'network.wireless.status': ['wifi'],
  'network.interface.dump': ['wan'],
  'network.interface.status': ['wan'],
  'luci-rpc.getNetworkDevices': ['ports'],
  'network.device.status': ['ports'],
  'luci.getBuiltinEthernetPorts': ['ports'],
  'luci.getSwconfigPortState': ['ports'],
  'system.board': ['system'],
  'system.info': ['system'],
  'luci.getVersion': ['system'],
}

export function categoriesOfUbus(name: string): Category[] {
  if (KNOWN[name]) return KNOWN[name]
  const cats = categoriesOf(name.replace(/\./g, '_'))
  // getBlockDevices, getUSBDevices, getLEDs: hardware, not the LAN clients the devices tool lists.
  return /block|usb|mount|disk|led|partition/i.test(name) ? cats.filter((c) => c !== 'devices') : cats
}

/** ubus.method for every rpc.declare({object:'x',method:'y'}) in a view. */
export function declaredCalls(js: string): string[] {
  const out = new Set<string>()
  // Declarations nest braces (expect: { '': {} }), so look at a window after each one instead of matching it whole.
  const starts = [...js.matchAll(/rpc\.declare\(\s*\{/g)].map((m) => m.index!)
  for (const [i, start] of starts.entries()) {
    const decl = js.slice(start, Math.min(start + 600, starts[i + 1] ?? Infinity))
    const obj = /object\s*:\s*['"]([\w.-]+)['"]/.exec(decl)?.[1]
    const method = /method\s*:\s*['"]([\w.-]+)['"]/.exec(decl)?.[1]
    if (obj && method) out.add(`${obj}.${method}`)
  }
  return [...out]
}

/** LuCI modules a file pulls in: 'require network' → network, 'require tools.widgets as widgets' → tools.widgets. */
export function requires(js: string): string[] {
  return [...new Set([...js.matchAll(/['"]require\s+([\w.]+)/g)].map((m) => m[1]))]
}

export function uciLoads(js: string): string[] {
  const out = new Set<string>()
  for (const [, arg] of js.matchAll(/uci\.load\(\s*(\[[^\]]*\]|['"][\w-]+['"])/g)) {
    for (const [, name] of arg.matchAll(/['"]([\w-]+)['"]/g)) out.add(name)
  }
  return [...out]
}

/** Method names of rpcd ucode plugins: `const methods = { name: {...} }; return { object: methods };`. */
export function ucodeMethods(src: string): string[] {
  const out: string[] = []
  const ret = /return\s*\{([^{}]*)\}\s*;?\s*$/.exec(src.trim())
  if (!ret) return out
  for (const [, obj, v] of ret[1].matchAll(/['"]?([\w.-]+)['"]?\s*:\s*(\w+)/g)) {
    const start = src.search(new RegExp(`(?:const|let|var)\\s+${v}\\s*=\\s*\\{`))
    if (start < 0) continue
    const end = src.indexOf('\n};', start)
    for (const [, m] of src.slice(start, end < 0 ? undefined : end).matchAll(/^\t([A-Za-z_]\w*)\s*:\s*\{/gm)) out.push(`${obj}.${m}`)
  }
  return out
}

export function analyzeOpenwrt(fs: Rootfs): Finding | undefined {
  const aclFiles = fs.files('usr/share/rpcd/acl.d', /\.json$/)
  const menuFiles = fs.files('usr/share/luci/menu.d', /\.json$/)
  if (!aclFiles.length && !menuFiles.length) return undefined

  // Access per method from every ACL group; an object-level "*" applies to all methods of the object.
  const access = new Map<string, Set<'read' | 'write'>>()
  const wildcard = new Map<string, Set<'read' | 'write'>>()
  const uciRead = new Set<string>()
  const uciWrite = new Set<string>()
  const grant = (map: Map<string, Set<'read' | 'write'>>, key: string, kind: 'read' | 'write') => {
    if (!map.has(key)) map.set(key, new Set())
    map.get(key)!.add(kind)
  }
  for (const f of aclFiles) {
    for (const group of Object.values(fs.json<Record<string, AclGroup>>(f) ?? {})) {
      for (const kind of ['read', 'write'] as const) {
        for (const [obj, methods] of Object.entries(group?.[kind]?.ubus ?? {})) {
          for (const m of Array.isArray(methods) ? methods : []) {
            if (m === '*') grant(wildcard, obj, kind)
            else grant(access, `${obj}.${m}`, kind)
          }
        }
        for (const c of group?.[kind]?.uci ?? []) (kind === 'read' ? uciRead : uciWrite).add(c)
      }
    }
  }
  const accessOf = (name: string): Access => {
    const obj = name.slice(0, name.lastIndexOf('.'))
    const kinds = new Set([...(access.get(name) ?? []), ...(wildcard.get(obj) ?? [])])
    if (kinds.has('read') && kinds.has('write')) return 'both'
    if (kinds.has('read')) return 'read'
    if (kinds.has('write')) return 'write'
    return 'unknown'
  }

  // Pages, and which view renders each.
  const pages: Page[] = []
  for (const f of menuFiles) {
    for (const [path, e] of Object.entries(fs.json<Record<string, MenuEntry>>(f) ?? {})) {
      if (!e?.action?.path || (e.action.type !== 'view' && e.action.type !== 'template')) continue
      pages.push({ path, ...(e.title ? { title: e.title } : {}), view: `${e.action.type}:${e.action.path}`, ...(e.depends?.acl ? { acl: e.depends.acl } : {}) })
    }
  }
  const pagesByView = new Map<string, string[]>()
  for (const p of pages) pagesByView.set(p.view!, [...(pagesByView.get(p.view!) ?? []), p.path])

  // What each view calls, itself or through the library modules it requires (network.js, tools/widgets.js…).
  // The status overview is a template that loads view/status/include/*.js.
  const resRoot = 'www/luci-static/resources/'
  const viewRoot = `${resRoot}view/`
  const modules = new Map<string, { calls: string[]; requires: string[] }>()
  for (const f of fs.files(resRoot, /\.js$/)) {
    const js = fs.read(f) ?? ''
    modules.set(f.slice(resRoot.length, -3).replace(/\//g, '.'), { calls: declaredCalls(js), requires: requires(js) })
  }
  const callsOf = (name: string, seen = new Set<string>()): string[] => {
    if (seen.has(name)) return []
    seen.add(name)
    const m = modules.get(name)
    return m ? [...m.calls, ...m.requires.flatMap((r) => callsOf(r, seen))] : []
  }
  const used = new Map<string, Set<string>>()
  for (const name of modules.keys()) {
    if (!name.startsWith('view.')) continue
    const view = name.slice(5).replace(/\./g, '/')
    let owners = pagesByView.get(`view:${view}`) ?? []
    if (!owners.length && view.startsWith('status/include/')) owners = pagesByView.get('template:admin_status/index') ?? []
    for (const c of callsOf(name)) {
      if (!used.has(c)) used.set(c, new Set())
      owners.forEach((o) => used.get(c)!.add(o))
    }
  }
  // Methods declared only in libraries no page uses still exist; list them without owners.
  for (const m of modules.values()) for (const c of m.calls) if (!used.has(c)) used.set(c, new Set())

  // Everything the ACLs grant or the views call, plus the methods readable ucode plugins offer.
  const names = new Set<string>([...access.keys(), ...used.keys()])
  for (const f of fs.files('usr/share/rpcd/ucode')) for (const m of ucodeMethods(fs.read(f) ?? '')) names.add(m)
  const endpoints: Endpoint[] = [...names].sort().map((name) => ({
    kind: 'ubus',
    name,
    access: accessOf(name),
    categories: categoriesOfUbus(name),
    usedBy: [...(used.get(name) ?? [])].sort(),
  }))

  const rel = parseShellVars(fs.read('etc/openwrt_release'))
  return {
    stack: 'openwrt-ubus',
    firmware: {
      vendor: rel.DISTRIB_ID || 'OpenWrt',
      ...(rel.DISTRIB_RELEASE ? { version: rel.DISTRIB_RELEASE } : {}),
      ...(rel.DISTRIB_TARGET ? { target: rel.DISTRIB_TARGET } : {}),
    },
    pages: pages.sort((a, b) => a.path.localeCompare(b.path)),
    endpoints,
    uci: { read: [...uciRead].sort(), write: [...uciWrite].sort() },
  }
}
