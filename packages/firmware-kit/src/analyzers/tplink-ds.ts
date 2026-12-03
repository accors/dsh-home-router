/**
 * TP-Link "dynaform" web UI (most TP-Link China home routers): every request is a JSON POST to
 * /stok=<token>/ds. The front end's helpers fix the method: $.query → get, $.modify → set, $.add → add,
 * $.del → delete, $.action → do. web-static/dynaform/uci.js names every module (fileName) and its
 * sections (secName, secType, dynData, listName) and actions (actionName); pages combine them.
 */
import { categoriesOf, readLiteral, type Category } from '@dsh-home-router/sample-kit'
import type { Rootfs } from '../fs.ts'
import type { Access, Endpoint, Finding, Page } from '../types.ts'

const HELPERS: Record<string, string> = { query: 'get', modify: 'set', add: 'add', del: 'delete', action: 'do' }
const SECTION_KINDS = ['secName', 'secType', 'dynData', 'listName'] as const

interface Module {
  file: string
  /** key → section name, per kind */
  refs: Record<string, Record<string, string>>
}

/** var uciX={fileName:"…",secName:{…},…},uciY={…} → module definitions by variable name. */
export function parseUciModules(js: string): Map<string, Module> {
  const out = new Map<string, Module>()
  for (const m of js.matchAll(/(?:var\s+|,)\s*(uci\w+)\s*=\s*\{/g)) {
    const { value } = readLiteral(js, m.index! + m[0].length - 1)
    if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.fileName !== 'string') continue
    const refs: Module['refs'] = {}
    for (const kind of [...SECTION_KINDS, 'actionName']) {
      const v = value[kind]
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        refs[kind] = Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string'))
      }
    }
    out.set(m[1], { file: value.fileName, refs })
  }
  return out
}

/** Module-specific hints; section names alone are often too short to tell. */
const MODULE_CATEGORIES: [RegExp, Category[]][] = [
  [/^hosts_info$/, ['devices']],
  [/^(wireless|custom_wireless|guest_network|custom_multi_ssid|multi_wifi)$/, ['wifi']],
  [/^port_manage$/, ['ports']],
  [/^(mesh|hyfi)$/, ['topology']],
  [/^device_info$/, ['system']],
]

/** Modules about features the plugin does not report on (SD-WAN VPN, cloud account, parental control…). */
const UNRELATED = /^(sdwan|cloud_config|behave_manage|docker|plugin_config|game_app_accel|time_statistics|speedtest|lte_manager|authentication|custom_elink|time_switch|wake_on_lan|ddns|upnpd|usb|access_ctrl_info|online_check|function)$/

export function categoriesOfDs(module: string, section: string): Category[] {
  if (UNRELATED.test(module)) return []
  const byModule = MODULE_CATEGORIES.find(([re]) => re.test(module))?.[1] ?? []
  const byName = categoriesOf(`${module}_${section}`).filter((c) => {
    // "device_info" is the router itself; the devices tool wants its clients.
    if (c === 'devices') return /hosts_info/.test(module) || /host|client|sta_|lease|arp/i.test(section)
    if (c === 'system') return module === 'system' || module === 'device_info'
    return true
  })
  return [...new Set([...byModule, ...byName])]
}

/**
 * For each module.section a page refers to, the method of the request it ends up in: the first helper call
 * after the reference. A page builds a request object and sends it right away, so this holds for the
 * minified pages of this UI; a reference with no call after it is left without a method.
 */
export function pageUses(html: string, modules: Map<string, Module>): Map<string, Set<string>> {
  const calls = [...html.matchAll(/\$\.(query|modify|add|del|action)\(/g)].map((m) => ({ at: m.index!, method: HELPERS[m[1]] }))
  const out = new Map<string, Set<string>>()
  for (const m of html.matchAll(/\b(uci\w+)\.(secName|secType|dynData|listName|actionName)\.(\w+)/g)) {
    const mod = modules.get(m[1])
    const section = mod?.refs[m[2]]?.[m[3]]
    if (!mod || !section) continue
    const next = calls.find((c) => c.at > m.index! && c.at - m.index! < 1500)
    const key = `${m[2] === 'actionName' ? 'do' : 'data'}:${mod.file}.${section}`
    if (!out.has(key)) out.set(key, new Set())
    if (next) out.get(key)!.add(m[2] === 'actionName' ? 'do' : next.method)
  }
  return out
}

function accessOf(kind: 'data' | 'do', name: string, methods: Set<string>): Access {
  if (kind === 'do') return /\.(get|query)_?/i.test(name) ? 'read' : 'write'
  const reads = methods.has('get')
  const writes = [...methods].some((m) => m !== 'get')
  if (reads && writes) return 'both'
  if (reads) return 'read'
  if (writes) return 'write'
  return 'unknown'
}

export function analyzeTplinkDs(fs: Rootfs): Finding | undefined {
  const base = ['web', 'www'].find((d) => fs.exists(`${d}/web-static/dynaform/uci.js`))
  if (!base) return undefined
  const modules = parseUciModules(fs.read(`${base}/web-static/dynaform/uci.js`) ?? '')
  const pages: Page[] = []
  const methods = new Map<string, Set<string>>()
  const usedBy = new Map<string, Set<string>>()
  for (const f of fs.files(base, /\.html?$/)) {
    const uses = pageUses(fs.read(f) ?? '', modules)
    if (!uses.size) continue
    const page = f.slice(base.length + 1)
    pages.push({ path: page })
    for (const [key, ms] of uses) {
      if (!methods.has(key)) methods.set(key, new Set())
      if (!usedBy.has(key)) usedBy.set(key, new Set())
      ms.forEach((m) => methods.get(key)!.add(m))
      usedBy.get(key)!.add(page)
    }
  }
  // Sections and actions uci.js defines but no page uses still exist.
  for (const mod of modules.values()) {
    for (const [kind, refs] of Object.entries(mod.refs)) {
      for (const section of Object.values(refs)) {
        const key = `${kind === 'actionName' ? 'do' : 'data'}:${mod.file}.${section}`
        if (!methods.has(key)) methods.set(key, new Set())
      }
    }
  }
  const endpoints: Endpoint[] = [...methods.keys()].sort().map((key) => {
    const [kind, name] = key.split(/:(.*)/s) as ['data' | 'do', string]
    const dot = name.indexOf('.')
    const module = name.slice(0, dot)
    const section = name.slice(dot + 1)
    const access = accessOf(kind, name, methods.get(key)!)
    return {
      kind: 'http',
      name: `ds:${kind === 'do' ? 'do ' : ''}${name}`,
      access,
      // An action that changes state tells nothing to read.
      categories: kind === 'do' && access !== 'read' ? [] : categoriesOfDs(module, section),
      usedBy: [...(usedBy.get(key) ?? [])].sort(),
    }
  })
  return { stack: 'tplink-ds', firmware: { vendor: 'TP-Link' }, pages: pages.sort((a, b) => a.path.localeCompare(b.path)), endpoints }
}
