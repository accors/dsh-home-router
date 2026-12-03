/**
 * The Lua LuCI (OpenWrt 18.06 and older, and many vendor builds based on it). Controllers under
 * usr/lib/lua/luci/controller declare every page and data URL with entry({...}, target, title):
 *   template("view")  a page; its view may answer ?status=1 with JSON (the 18.06 overview does)
 *   call("fn")        a URL served by fn in the same file: a read unless fn changes something
 *   post("fn")        POST with the CSRF token: always a change
 *   cbi/form("model") a configuration form; the model names the UCI configs it edits
 * Controllers shipped as Lua bytecode cannot be read; they are listed in `opaque` instead of being ignored.
 */
import { categoriesOf, type Category } from '@dsh-home-router/sample-kit'
import type { Rootfs } from '../fs.ts'
import type { Access, Endpoint, Finding, Page } from '../types.ts'

const LUCI = 'usr/lib/lua/luci'

/** Data URLs whose names say too little. */
const KNOWN: Record<string, Category[]> = {
  'admin/status/overview?status=1': ['devices', 'wan', 'wifi', 'system'],
  'admin/network/iface_status': ['wan', 'ports'],
  'admin/network/dhcplease_status': ['devices'],
  'admin/network/wireless_status': ['wifi'],
  'admin/network/wireless_assoclist': ['devices', 'wifi'],
  'admin/network/switch_status': ['ports'],
  'admin/status/realtime/bandwidth_status': ['ports'],
  'admin/status/realtime/wireless_status': ['wifi'],
  'admin/system/clock_status': ['system'],
}

/** Code that changes the router: UCI edits, commands, files, passwords, network objects. */
const MUTATES = new RegExp([
  String.raw`uci:(set|delete|section|add|commit|apply|revert|rename|reorder|tset)\b`, String.raw`:commit\(`, String.raw`:save\(`,
  String.raw`os\.execute`, String.raw`sys\.call\(`, String.raw`util\.exec\(`, String.raw`nixio\.exec`, String.raw`fork_exec`,
  String.raw`setpasswd`, String.raw`fs\.(unlink|writefile|remove|rename|mkdir|rmdir)`, String.raw`io\.open\([^)]*["'][wa]`,
  String.raw`sysupgrade`, String.raw`reboot`, String.raw`init\.d/[\w.-]+\s+(start|stop|restart|reload|enable|disable)`, String.raw`process\.signal`, String.raw`:(add|del)_(network|wifinet|interface)`,
].join('|'))
const ANSWERS = /write_json|prepare_content\(\s*["']application\/json|template\.render|http\.write\(/

export function categoriesOfLua(path: string): Category[] {
  if (KNOWN[path]) return KNOWN[path]
  return categoriesOf(path.split('/').pop()!.replace(/\?.*/, '')).filter((c) => c !== 'system')
}

/** The text between the parenthesis at `open` and its match, or undefined when unbalanced. */
function balanced(text: string, open: number): string | undefined {
  let depth = 0
  let quote = ''
  for (let i = open; i < text.length; i++) {
    const ch = text[i]!
    if (quote) {
      if (ch === '\\') i++
      else if (ch === quote) quote = ''
    } else if (ch === '"' || ch === "'") quote = ch
    else if (ch === '(') depth++
    else if (ch === ')' && --depth === 0) return text.slice(open + 1, i)
  }
  return undefined
}

const strings = (s: string) => [...s.matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2]!)

export interface LuaEntry {
  path: string
  /** Target function and its first string argument: template/call/post/cbi/form/alias/arcombine… */
  target: string
  arg?: string
  /** cbi/form models inside the target, arcombine(cbi(a), cbi(b)) included. */
  models: string[]
  title?: string
}

const literalPath = (list: string) => {
  const parts = list.split(',').map((p) => p.trim()).filter(Boolean)
  return parts.length && parts.every((p) => /^("[^"]*"|'[^']*')$/.test(p)) ? parts.map((p) => p.slice(1, -1)).join('/') : undefined
}

/** A target expression at the start of `text`: name(args…), and the rest after it. */
function targetAt(text: string): { target: string; inner: string; after: string } | undefined {
  const t = /^\s*(\w+)\s*\(/.exec(text)
  if (!t) return undefined
  const inner = balanced(text, t[0].length - 1) ?? ''
  return { target: t[1]!, inner, after: text.slice(t[0].length + inner.length + 1) }
}

function makeEntry(path: string, target: string, inner: string, title: string | undefined): LuaEntry {
  const first = strings(inner)[0]
  return {
    path,
    target,
    // post_on({ params }, "fn"): the function name is the first string after the table.
    ...(first !== undefined ? { arg: first } : {}),
    models: [...(target === 'cbi' || target === 'form' ? [first] : []),
      ...[...inner.matchAll(/\b(?:cbi|form)\(\s*["']([^"']+)["']/g)].map((x) => x[1])].filter((x): x is string => !!x),
    ...(title ? { title } : {}),
  }
}

/**
 * Every page a controller declares with an all-literal path: entry({...}, target(...), _("Title")), and
 * the older form page = node("a", "b"); page.target = cbi("x"); page.title = _("Title").
 */
export function luaEntries(code: string): LuaEntry[] {
  const out: LuaEntry[] = []
  for (const m of code.matchAll(/\bentry\s*\(/g)) {
    const args = balanced(code, m.index! + m[0].length - 1)
    const head = args && /^\s*\{([^}]*)\}\s*,/.exec(args)
    const path = head && literalPath(head[1]!)
    const t = path && targetAt(args.slice(head[0].length))
    if (!t) continue
    out.push(makeEntry(path, t.target, t.inner, /^\s*,\s*_\(\s*["']([^"']+)["']/.exec(t.after)?.[1]))
  }
  for (const m of code.matchAll(/(\w+)\s*=\s*node\s*\(/g)) {
    const args = balanced(code, m.index! + m[0].length - 1)
    const path = args && literalPath(args)
    if (!path) continue
    // Assignments to this variable until it is reassigned.
    const rest = code.slice(m.index! + m[0].length + args.length + 1)
    const scope = rest.slice(0, new RegExp(String.raw`\b${m[1]}\s*=\s*(node|entry)\s*\(`).exec(rest)?.index ?? rest.length)
    const at = new RegExp(String.raw`\b${m[1]}\.target\s*=`).exec(scope)
    const t = at && targetAt(scope.slice(at.index + at[0].length))
    if (!t) continue
    out.push(makeEntry(path, t.target, t.inner, new RegExp(String.raw`\b${m[1]}\.title\s*=\s*_\(\s*["']([^"']+)["']`).exec(scope)?.[1]))
  }
  return out
}

/** The body of a module-level function, up to the next one. */
export function luaFunction(code: string, name: string): string | undefined {
  const start = new RegExp(String.raw`^(?:local\s+)?function\s+${name}\s*\(`, 'm').exec(code)
  if (!start) return undefined
  const next = /^(?:local\s+)?function\s+\w/m.exec(code.slice(start.index + start[0].length))
  return code.slice(start.index, next ? start.index + start[0].length + next.index : undefined)
}

export function accessOfLua(body: string | undefined): Access {
  if (body === undefined) return 'unknown'
  if (MUTATES.test(body)) return 'write'
  return ANSWERS.test(body) ? 'read' : 'unknown'
}

/** URLs a view names: url('admin/x'), build_url("admin", "x"), '<%=url("admin/x")%>'. */
export function viewUrls(text: string): string[] {
  const out = new Set<string>()
  // Literal leading arguments only: build_url("admin/x", ifname) still names admin/x.
  for (const m of text.matchAll(/url\(\s*((?:["'][\w/.-]*["']\s*,?\s*)+)/g)) {
    const path = strings(m[1]!).join('/').replace(/^\/+|\/+$/g, '')
    if (path.startsWith('admin')) out.add(path)
  }
  return [...out]
}

export function analyzeLuciLua(fs: Rootfs): Finding | undefined {
  if (fs.exists('usr/share/xiaoqiang')) return undefined // Xiaomi's own analyzer reads its templates
  const controllers = fs.files(`${LUCI}/controller`, /\.lua$/)
  if (!controllers.length) return undefined
  const opaque: string[] = []
  const entries: { e: LuaEntry; code: string }[] = []
  for (const f of controllers) {
    const code = fs.read(f) ?? ''
    if (code.startsWith('\x1bLua')) opaque.push(f)
    else for (const e of luaEntries(code)) entries.push({ e, code })
  }

  const view = (name: string) => fs.read(`${LUCI}/view/${name}.htm`)
  // A view's URLs, with the views it includes (<%+name%>), as far as they go.
  const urlsOf = (name: string, seen = new Set<string>()): string[] => {
    if (seen.has(name)) return []
    seen.add(name)
    const text = view(name) ?? ''
    return [...viewUrls(text), ...[...text.matchAll(/<%\+\s*([\w/.-]+)\s*%>/g)].flatMap((m) => urlsOf(m[1]!, seen))]
  }
  const uciRead = new Set<string>()
  const uciWrite = new Set<string>()
  // A form model's UCI configs (Map("network", …)) and the templates it renders with (template = "x").
  const model = (name: string) => {
    const code = fs.read(`${LUCI}/model/cbi/${name}.lua`) ?? ''
    for (const m of code.matchAll(/\bMap\(\s*["']([\w-]+)["']/g)) {
      uciRead.add(m[1]!)
      uciWrite.add(m[1]!)
    }
    return [...code.matchAll(/template\s*=\s*["']([\w/.-]+)["']/g)].map((m) => m[1]!)
  }

  const pages: Page[] = []
  const endpoints = new Map<string, Omit<Endpoint, 'usedBy'>>()
  const used = new Map<string, Set<string>>()
  const add = (name: string, access: Access) => {
    if (endpoints.has(name)) return
    endpoints.set(name, { kind: 'lua', name, access, categories: access === 'write' ? [] : categoriesOfLua(name) })
  }
  for (const { e, code } of entries) {
    const views: string[] = []
    if (e.target === 'template' && e.arg) {
      views.push(e.arg)
      const text = view(e.arg) ?? ''
      const flag = /formvalue\(\s*["'](\w+)["']\s*\)\s*==\s*["']1["']/.exec(text)?.[1]
      if (flag && /write_json/.test(text)) add(`${e.path}?${flag}=1`, MUTATES.test(text) ? 'write' : 'read')
    } else if (/(^|\/)(login|logout)$/.test(e.path)) add(e.path, 'write') // ends or opens a session
    else if (e.target === 'call' && e.arg) add(e.path, accessOfLua(luaFunction(code, e.arg)))
    else if (e.target === 'post' || e.target === 'post_on') add(e.path, 'write')
    for (const m of e.models) views.push(...model(m))
    if (e.title || views.length) {
      pages.push({ path: e.path, ...(e.title ? { title: e.title } : {}), ...(e.arg && e.target !== 'call' ? { view: e.models.length ? `cbi:${e.models.join('+')}` : e.arg } : {}) })
      for (const url of views.flatMap((v) => urlsOf(v))) {
        if (!used.has(url)) used.set(url, new Set())
        used.get(url)!.add(e.path)
      }
    }
  }
  // A view calls "admin/network/iface_status" + "/wan,lan": the prefix is the endpoint.
  const usedBy = (name: string) => {
    const base = name.replace(/\?.*/, '')
    const pagesUsing = [...used].filter(([url]) => url === base || url.startsWith(`${base}/`)).flatMap(([, p]) => [...p])
    // A ?status=1 endpoint is the page itself polling.
    if (name.includes('?') && pages.some((p) => p.path === base)) pagesUsing.push(base)
    return [...new Set(pagesUsing)].sort()
  }
  const uniquePages = [...new Map(pages.map((p) => [p.path, p])).values()].sort((a, b) => a.path.localeCompare(b.path))
  return {
    stack: 'luci-lua',
    pages: uniquePages,
    endpoints: [...endpoints.values()].sort((a, b) => a.name.localeCompare(b.name)).map((e) => ({ ...e, usedBy: usedBy(e.name) })),
    ...(uciRead.size ? { uci: { read: [...uciRead].sort(), write: [...uciWrite].sort() } } : {}),
    ...(opaque.length ? { opaque: opaque.sort() } : {}),
  }
}
