/**
 * Static catalog: reads a router admin page's own front-end scripts (no API calls) to find its page routes
 * and which API endpoints each page uses. The collector uses it to pick the few pages worth visiting.
 */

export type Category = 'devices' | 'wan' | 'wifi' | 'ports' | 'topology' | 'system'
export const CATEGORIES: readonly Category[] = ['devices', 'wan', 'wifi', 'ports', 'topology', 'system']

const CATEGORY_RULES: [Category, RegExp][] = [
  ['topology', /topo|mesh/i],
  // DHCP leases list devices; DHCP server settings do not.
  ['devices', /lan_?(detail)?info|devices?(?!info)|hosts?(?![a-z])|clients?|station|sta_?list|lease|arp/i],
  ['wan', /wan|internet|pppoe?|dial/i],
  ['wifi', /wlan|wifi|ssid|wireless|radio/i],
  // Physical ports; port forwarding and the like are not.
  ['ports', /eth_?port|lan_?port|wan_?port|port_?(info|status|state|list|speed)|switch_?(port|status)|phy_?(info|status)/i],
  ['system', /devinfo|device_?info|sysinfo|system|version|firmware|status|basic_?info/i],
]

export function categoriesOf(endpoint: string): Category[] {
  return CATEGORY_RULES.filter(([, re]) => re.test(endpoint)).map(([c]) => c)
}

export interface ScriptFile {
  url: string
  text: string
}

/** A page route as found in a route table; refs are absolute URLs of the script chunks that implement it. */
export interface RawRoute {
  path: string
  name?: string
  hidden: boolean
  refs: string[]
}

export interface CatalogRoute {
  path: string
  name?: string
  hidden: boolean
  endpoints: string[]
  categories: Category[]
}

export interface Catalog {
  routes: CatalogRoute[]
  /** Every endpoint name found in any script. */
  endpoints: string[]
  /** Action verbs the front end sends (IF_ACTION, action, cmd…): tells reads from writes for this model. */
  actions: string[]
  scripts: number
  chunks: number
}

export interface PlannedRoute {
  path: string
  name?: string
  categories: Category[]
  /** Picked by default. */
  selected: boolean
}

// ---- a tolerant reader for minified JS object literals (no eval) ----

/** An expression the reader does not interpret (function, identifier, call…); only its text is kept. */
class Raw {
  readonly text: string
  constructor(text: string) {
    this.text = text
  }
}

type Obj = { [k: string]: Val }
type Val = string | boolean | Val[] | Obj | Raw

class Reader {
  readonly s: string
  i: number

  constructor(s: string, i = 0) {
    this.s = s
    this.i = i
  }

  ws() {
    while (this.i < this.s.length && /\s/.test(this.s[this.i])) this.i++
  }

  string(): string {
    const q = this.s[this.i++]
    let out = ''
    while (this.i < this.s.length && this.s[this.i] !== q) {
      if (this.s[this.i] === '\\') {
        out += this.s[this.i + 1] ?? ''
        this.i += 2
      } else out += this.s[this.i++]
    }
    this.i++
    return out
  }

  /** Skips one expression up to a top-level , } or ]; returns its text. */
  raw(): string {
    const start = this.i
    let depth = 0
    while (this.i < this.s.length) {
      const c = this.s[this.i]
      if (c === '"' || c === "'" || c === '`') {
        this.string()
        continue
      }
      if (c === '{' || c === '[' || c === '(') depth++
      else if (c === '}' || c === ']' || c === ')') {
        if (depth === 0) break
        depth--
      } else if (c === ',' && depth === 0) break
      this.i++
    }
    return this.s.slice(start, this.i)
  }

  value(): Val {
    this.ws()
    const c = this.s[this.i]
    if (c === '{') return this.object()
    if (c === '[') return this.array()
    if (c === '"' || c === "'") {
      const start = this.i
      const str = this.string()
      this.ws()
      // "a"+b is an expression, not a plain string
      if (/[+?.]/.test(this.s[this.i] ?? '')) {
        this.i = start
        return new Raw(this.raw())
      }
      return str
    }
    const raw = this.raw().trim()
    if (raw === '!0' || raw === 'true') return true
    if (raw === '!1' || raw === 'false') return false
    return new Raw(raw)
  }

  object(): Obj {
    const out: Obj = {}
    this.i++
    for (;;) {
      this.ws()
      const c = this.s[this.i]
      if (c === undefined) return out
      if (c === '}') {
        this.i++
        return out
      }
      let key = ''
      if (c === '"' || c === "'") key = this.string()
      else key = /^[\w$]*/.exec(this.s.slice(this.i, this.i + 200))![0]
      this.i += c === '"' || c === "'" ? 0 : key.length
      this.ws()
      if (key && this.s[this.i] === ':') {
        this.i++
        out[key] = this.value()
      } else {
        // method, getter, shorthand or spread: keep its text only
        out[`__raw${this.i}`] = new Raw(key + this.raw())
      }
      this.ws()
      if (this.s[this.i] === ',') this.i++
    }
  }

  array(): Val[] {
    const out: Val[] = []
    this.i++
    for (;;) {
      this.ws()
      const c = this.s[this.i]
      if (c === undefined) return out
      if (c === ']') {
        this.i++
        return out
      }
      out.push(this.value())
      this.ws()
      if (this.s[this.i] === ',') this.i++
    }
  }
}

const isObj = (v: Val | undefined): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Raw)
const rawText = (v: Val | undefined): string => {
  if (v === undefined || typeof v === 'boolean') return ''
  if (typeof v === 'string') return ''
  if (Array.isArray(v)) return v.map(rawText).join(' ')
  if (v instanceof Raw) return v.text
  return Object.entries(v).filter(([k]) => k !== 'children').map(([, x]) => rawText(x)).join(' ')
}

/** Plain-data view of a parsed literal: expressions the reader does not interpret become null. */
export type Literal = string | boolean | null | Literal[] | { [k: string]: Literal }

const plain = (v: Val): Literal => {
  if (v instanceof Raw) return null
  if (Array.isArray(v)) return v.map(plain)
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith('__raw')).map(([k, x]) => [k, plain(x)]))
  }
  return v
}

/** Reads the object or array literal starting at `start` (a "{" or "["), without evaluating anything. */
export function readLiteral(text: string, start: number): { value: Literal; end: number } {
  const r = new Reader(text, start)
  const v = r.value()
  return { value: plain(v), end: r.i }
}

/** webpack 3/4 runtime: e+"."+{0:"3f2a1b0",1:"9c8d7e6"}[e]+".js" → id → file URL (next to the runtime script). */
export function webpackChunkMap(files: ScriptFile[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const f of files) {
    const m = /([\w$]+)\+"\."\+\{((?:\d+:"\w+",?)+)\}\[\1\]\+"\.js"/.exec(f.text)
    if (!m) continue
    for (const [, id, hash] of m[2].matchAll(/(\d+):"(\w+)"/g)) map.set(id, new URL(`${id}.${hash}.js`, f.url).href)
  }
  return map
}

function joinPath(parent: string, path: string): string {
  if (path.startsWith('/')) return path
  if (!path) return parent || '/'
  return `${parent.replace(/\/$/, '')}/${path}`
}

/** Finds route tables ([{path:"…",…},…]) in the given scripts. */
export function scanRoutes(files: ScriptFile[]): RawRoute[] {
  const chunks = webpackChunkMap(files)
  const out: RawRoute[] = []
  const seen = new Set<string>()
  for (const f of files) {
    let consumedTo = 0
    for (const m of f.text.matchAll(/\[\s*\{\s*path\s*:\s*["'`]/g)) {
      if (m.index! < consumedTo) continue
      const r = new Reader(f.text, m.index!)
      const table = r.array()
      consumedTo = r.i
      const routes = table.filter((x) => isObj(x) && typeof x.path === 'string')
      if (routes.length < 2) continue
      const walk = (nodes: Val[], parent: string, hiddenParent: boolean) => {
        for (const node of nodes) {
          if (!isObj(node) || typeof node.path !== 'string') continue
          const path = joinPath(parent, node.path).replace(/\/{2,}/g, '/')
          const meta = isObj(node.meta) ? node.meta : {}
          const hidden = hiddenParent || node.hidden === true || meta.hidden === true
          if (Array.isArray(node.children) && node.children.length) {
            walk(node.children, path, hidden)
            continue
          }
          if (node.redirect !== undefined || /[:*]/.test(path)) continue
          const text = rawText(node)
          const refs = new Set<string>()
          for (const [, id] of text.matchAll(/\.e\((\d+)\)/g)) {
            const url = chunks.get(id)
            if (url) refs.add(url)
          }
          for (const [, rel] of text.matchAll(/import\(\s*["']([^"']+\.js)["']\s*\)/g)) refs.add(new URL(rel, f.url).href)
          if (seen.has(path)) continue
          seen.add(path)
          out.push({ path, ...(typeof node.name === 'string' ? { name: node.name } : {}), hidden, refs: [...refs] })
        }
      }
      walk(routes, '', false)
    }
  }
  return out
}

export function extractEndpoints(text: string): string[] {
  const found = new Set<string>()
  for (const [, x] of text.matchAll(/_tag=([A-Za-z]\w+)/g)) found.add(x)
  for (const [, x] of text.matchAll(/["']([a-z][a-z0-9]*(?:_[a-z0-9]+)*_(?:lua|data|json))["']/g)) found.add(x)
  for (const [, x] of text.matchAll(/["'`](\/(?:api|cgi-bin|ubus|goform|boaform|rpc|ajax)\b[^"'`\s?]*)/g)) found.add(x)
  return [...found].sort()
}

export function extractActions(text: string): string[] {
  const found = new Set<string>()
  for (const [, x] of text.matchAll(/(?:IF_ACTION|action|cmd)\s*:\s*["'](\w+)["']/g)) found.add(x)
  return [...found].sort()
}

export function buildCatalog(routes: RawRoute[], main: ScriptFile[], chunks: ScriptFile[]): Catalog {
  const byUrl = new Map(chunks.map((c) => [c.url, extractEndpoints(c.text)]))
  // A chunk most pages load is shared code (UI kit, helpers): it says nothing about any one page.
  const uses = new Map<string, number>()
  for (const r of routes) for (const u of r.refs) uses.set(u, (uses.get(u) ?? 0) + 1)
  const shared = (u: string) => routes.length >= 4 && (uses.get(u) ?? 0) > routes.length / 2
  const all = new Set<string>()
  const actions = new Set<string>()
  for (const f of [...main, ...chunks]) {
    for (const e of extractEndpoints(f.text)) all.add(e)
    for (const a of extractActions(f.text)) actions.add(a)
  }
  return {
    routes: routes.map((r) => {
      const endpoints = [...new Set(r.refs.filter((u) => !shared(u)).flatMap((u) => byUrl.get(u) ?? []))].sort()
      const categories = CATEGORIES.filter((c) => endpoints.some((e) => categoriesOf(e).includes(c)))
      return { path: r.path, ...(r.name ? { name: r.name } : {}), hidden: r.hidden, endpoints, categories }
    }),
    endpoints: [...all].sort(),
    actions: [...actions].sort(),
    scripts: main.length,
    chunks: chunks.length,
  }
}

/** Pages never opened automatically, whatever they contain. */
export const DENY_ROUTE = /login|logout|wizard|guide|reboot|restart|reset|restore|factory|upgrade|backup|password|passwd|pwd|diag|ping|trace|debug|test|404|error/i

/**
 * Every page that can tell something is picked, pages that tell more first. Categories come from endpoint
 * names and are only a hint; the collector stops early once the recording itself covers every category.
 */
/**
 * Panel and tab titles never clicked during auto-browse. Opening such a tab only shows it, but the page
 * behind it is one nobody wants touched by a robot.
 */
export const DENY_LABEL = /重启|重新启动|恢复|出厂|升级|更新|复位|重置|备份|还原|诊断|退出|注销|密码|删除|清除|格式化|reboot|restart|reset|restore|factory|upgrade|update|firmware|backup|diag|ping|trace|logout|log out|sign out|password|delete|clear|format/i

/** Clickable panel and tab titles of common UI kits (Element, Ant Design, layui, ARIA tabs, <details>). */
export const EXPANDABLE = [
  '.el-collapse-item__header:not(.is-active)',
  '.el-tabs__item:not(.is-active)',
  '.ant-collapse-header[aria-expanded="false"]',
  '.ant-tabs-tab:not(.ant-tabs-tab-active)',
  '.layui-tab-title li:not(.layui-this)',
  '[role="tab"][aria-selected="false"]',
  'details:not([open]) > summary',
].join(',')

export function planRoutes(c: Catalog): PlannedRoute[] {
  const cands = c.routes.filter((r) => !r.hidden && !DENY_ROUTE.test(`${r.path} ${r.name ?? ''}`))
  const informed = cands.some((r) => r.categories.length)
  return cands
    .map((r, i) => ({ r, i }))
    .sort((a, b) => b.r.categories.length - a.r.categories.length || a.i - b.i)
    .map(({ r, i }) => ({
      path: r.path,
      ...(r.name ? { name: r.name } : {}),
      categories: r.categories,
      selected: informed ? r.categories.length > 0 : i < 12,
    }))
}
