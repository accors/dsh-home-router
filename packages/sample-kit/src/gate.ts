/**
 * The write gate used while the collector browses automatically: requests that look like they change
 * settings are not sent. It is the last safety layer, so it fails closed: a request other than GET or HEAD
 * goes through only when it carries a marker this gate knows to mean a read. A blocked read only means a
 * little less data; a write that slipped through could change the router.
 */

const ACTION_KEY = /^(if_action|action|cmd|command|op|operation|act|todo|func|method)$/i
const READ_VERB = /^(get|poll|refresh|query|read|list|show|load|init|fetch|status|info)/i
const WRITE_WORD = /reboot|restart|reset|restore|factory|upgrade|firmware|backup|logout|reconnect|^do_/i
const UBUS_READ = /^(get|status|info|list|board|read|query|dump|devices|clients|state)/i
/**
 * Words that make a URL an action, as whole words of the path or of a query value: set_wifi, delDevice,
 * pppoe_stop, xqsystem/shutdown (Xiaomi and many goform consoles change settings with plain GETs). Whole
 * words only, so settings, offset or address do not count. "update" is left out: ZTE's status poll is
 * vue_home_device_data_no_update_sess.
 */
const ACTION_WORDS = new Set(['set', 'del', 'delete', 'add', 'remove', 'save', 'apply', 'commit', 'change', 'modify', 'edit', 'clear',
  'enable', 'disable', 'start', 'stop', 'shutdown', 'kick', 'block', 'unblock', 'ban', 'bind', 'unbind', 'reboot', 'restart', 'reset',
  'restore', 'upgrade', 'flash', 'format', 'logout', 'reconnect', 'disconnect', 'connect', 'pair', 'wps'])

/** Lower-case words of a path or value: delDevice → del, device; pppoe_stop → pppoe, stop. */
const words = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
const READ_WORDS = new Set(['get', 'query', 'list', 'read', 'show', 'status', 'info', 'fetch', 'load', 'poll', 'refresh', 'dump'])
/** The action word of a path or value; a segment that starts with a read verb (get_ch_adj_enable) is a read. */
const actionWord = (s: string) => {
  for (const part of s.split(/[/;?&=]+/)) {
    const ws = words(part)
    if (ws.length && READ_WORDS.has(ws[0]!)) continue
    const w = ws.find((x) => ACTION_WORDS.has(x))
    if (w) return w
  }
  return undefined
}

function parseBody(body: string | undefined): Record<string, unknown>[] | undefined {
  if (!body) return []
  if (body === '<binary>') return undefined
  const s = body.trim()
  if (!s) return []
  if (s.startsWith('{') || s.startsWith('[')) {
    try {
      const v = JSON.parse(s)
      return (Array.isArray(v) ? v : [v]).filter((x) => x && typeof x === 'object')
    } catch {
      return undefined
    }
  }
  if (/^[^=&\s]+=/.test(s)) return [Object.fromEntries(new URLSearchParams(s))]
  return undefined
}

/** Returns why the request may be a write, or undefined when it is known to be a read. */
export function isWriteRequest(method: string, url: string, body?: string): string | undefined {
  const u = new URL(url, 'http://router.invalid/')
  const query = Object.fromEntries(u.searchParams)
  if (WRITE_WORD.test(u.pathname.split('/').pop() ?? '') || /reboot|restart|reset|restore|factory|upgrade|logout/i.test(u.pathname)) return `path ${u.pathname}`
  for (const v of Object.values(query)) if (WRITE_WORD.test(v)) return `query ${v}`
  const inPath = actionWord(u.pathname)
  if (inPath) return `path ${u.pathname} (${inPath})`
  for (const v of Object.values(query)) {
    const w = actionWord(v)
    if (w) return `query ${v} (${w})`
  }
  const safeMethod = /^(GET|HEAD)$/i.test(method)
  const parsed = parseBody(body)
  if (!parsed && !safeMethod) return 'unreadable body'
  let read = false
  for (const obj of [query, ...(parsed ?? [])]) {
    // OpenWrt ubus JSON-RPC: {"method":"call","params":[session, object, method, args]}
    if (obj.method === 'call' && Array.isArray(obj.params)) {
      const m = String(obj.params[2] ?? '')
      if (!UBUS_READ.test(m)) return `ubus ${obj.params[1]}.${m}`
      read = true
      continue
    }
    for (const [k, v] of Object.entries(obj)) {
      if (!ACTION_KEY.test(k)) continue
      if (typeof v === 'string' && READ_VERB.test(v) && !WRITE_WORD.test(v)) {
        read = true
        continue
      }
      if (typeof v === 'string' && !v) continue
      return `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`
    }
  }
  if (!safeMethod && !read) return `${method.toUpperCase()} without a known read marker`
  return undefined
}
