/**
 * The write gate used while the collector browses automatically: requests that look like they change
 * settings are not sent. It is the last safety layer, so it fails closed: a request other than GET or HEAD
 * goes through only when it carries a marker this gate knows to mean a read. A blocked read only means a
 * little less data; a write that slipped through could change the router.
 */

const ACTION_KEY = /^(if_action|action|cmd|command|op|operation|act|todo|func|method)$/i
/** Words that make a request a write wherever they appear in its path or query. */
export const WRITE_WORDS = ['reboot', 'restart', 'reset', 'restore', 'factory', 'upgrade', 'firmware', 'backup', 'logout', 'reconnect'] as const
const WRITE_WORD = new RegExp(`${WRITE_WORDS.join('|')}|^do_`, 'i')
const UBUS_READ = /^(get|status|info|list|board|read|query|dump|devices|clients|state)/i
/**
 * Words that make a URL an action, as whole words of the path or of a query value: set_wifi, delDevice,
 * pppoe_stop, xqsystem/shutdown (Xiaomi and many goform consoles change settings with plain GETs). Whole
 * words only, so settings, offset or address do not count. "update" is left out: ZTE's status poll is
 * vue_home_device_data_no_update_sess.
 */
export const ACTION_WORDS: ReadonlySet<string> = new Set(['set', 'del', 'delete', 'add', 'remove', 'save', 'apply', 'commit', 'change', 'modify', 'edit', 'clear',
  'enable', 'disable', 'start', 'stop', 'shutdown', 'kick', 'block', 'unblock', 'ban', 'bind', 'unbind', 'reboot', 'restart', 'reset',
  'restore', 'upgrade', 'flash', 'format', 'logout', 'reconnect', 'disconnect', 'connect', 'pair', 'wps'])

/** Lower-case words of a path or value: delDevice → del, device; pppoe_stop → pppoe, stop. */
const words = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
const READ_WORDS = new Set(['get', 'query', 'list', 'read', 'show', 'status', 'info', 'fetch', 'load', 'poll', 'refresh', 'dump'])
/** Words that make an action value a write even after a read verb: load_default is a factory reset. */
const DANGER_WORDS = new Set(['default', 'defaults', 'factory', 'init', 'initialize', 'wipe', 'erase', 'login', 'logon', 'upload'])
/**
 * An action value is a read only when its first word is a read verb and no other word names an action:
 * GET, getStaGameAcc and POLL are reads; load_default, initialize and get_and_set are not.
 */
const isReadValue = (v: string) => {
  const ws = words(v)
  return ws.length > 0 && READ_WORDS.has(ws[0]!) && !ws.some((x) => ACTION_WORDS.has(x) || DANGER_WORDS.has(x)) && !WRITE_WORD.test(v)
}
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

type Entries = [string, unknown][]
/** Every key and value of a parsed body, duplicates kept: action=set&action=get has two actions. */
const entriesOf = (o: Record<string, unknown>): Entries => Object.entries(o)
const formEntries = (s: string): Entries => [...new URLSearchParams(s)]

function parseBody(body: string | undefined): Entries[] | undefined {
  if (!body) return []
  if (body === '<binary>') return undefined
  const s = body.trim()
  if (!s) return []
  if (s.startsWith('{') || s.startsWith('[')) {
    try {
      const v = JSON.parse(s)
      const list: unknown[] = Array.isArray(v) ? v : [v]
      // A batch of anything other than objects is not something this gate can vouch for.
      if (!list.length || !list.every((x) => x && typeof x === 'object' && !Array.isArray(x))) return undefined
      return list.map((x) => entriesOf(x as Record<string, unknown>))
    } catch {
      return undefined
    }
  }
  if (/^[^=&\s]+=/.test(s)) return [formEntries(s)]
  return undefined
}

/** Returns why the request may be a write, or undefined when it is known to be a read. */
/**
 * Looks for action markers below the top level ({"data":{"action":"set"}}). Returns why the nested part may be
 * a write, or undefined. A nested marker never makes a request a read.
 */
function nestedWrite(v: unknown, depth = 0): string | undefined {
  if (!v || typeof v !== 'object') return undefined
  if (depth > 8) return 'body nested too deeply'
  for (const [k, x] of Array.isArray(v) ? v.map((y, i) => [String(i), y] as const) : Object.entries(v)) {
    if (ACTION_KEY.test(k) && !(typeof x === 'string' && (!x || isReadValue(x)))) return `${k}=${typeof x === 'string' ? x : JSON.stringify(x)}`
    const deeper = nestedWrite(x, depth + 1)
    if (deeper) return deeper
  }
  return undefined
}

/**
 * Judges one object (the query, or one object of the body). `read` is true when it carries a read marker;
 * `why` is set when it carries anything else that may be a write.
 */
function judge(entries: Entries): { read: boolean; why?: string } {
  const obj = Object.fromEntries(entries)
  // OpenWrt ubus JSON-RPC: {"method":"call","params":[session, object, method, args]}
  if (entries.length && obj.method === 'call' && Array.isArray(obj.params) && entries.filter(([k]) => k === 'method').length === 1) {
    const m = String(obj.params[2] ?? '')
    if (!UBUS_READ.test(m) || words(m).some((x) => ACTION_WORDS.has(x) || DANGER_WORDS.has(x))) return { read: false, why: `ubus ${obj.params[1]}.${m}` }
    const deeper = nestedWrite(obj.params[3])
    return deeper ? { read: false, why: deeper } : { read: true }
  }
  let read = false
  for (const [k, v] of entries) {
    if (ACTION_KEY.test(k)) {
      if (typeof v === 'string' && isReadValue(v)) {
        read = true
        continue
      }
      if (typeof v === 'string' && !v) continue
      return { read: false, why: `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}` }
    }
    const deeper = nestedWrite(v)
    if (deeper) return { read: false, why: deeper }
  }
  return { read }
}

/** Returns why the request may be a write, or undefined when it is known to be a read. */
export function isWriteRequest(method: string, url: string, body?: string): string | undefined {
  const u = new URL(url, 'http://router.invalid/')
  const query = [...u.searchParams]
  const values = query.map(([, v]) => v)
  if (WRITE_WORD.test(u.pathname.split('/').pop() ?? '') || /reboot|restart|reset|restore|factory|upgrade|logout/i.test(u.pathname)) return `path ${u.pathname}`
  for (const v of values) if (WRITE_WORD.test(v)) return `query ${v}`
  const inPath = actionWord(u.pathname)
  if (inPath) return `path ${u.pathname} (${inPath})`
  for (const v of values) {
    const w = actionWord(v)
    if (w) return `query ${v} (${w})`
  }
  const safeMethod = /^(GET|HEAD)$/i.test(method)
  const q = judge(query)
  if (q.why) return q.why
  const parsed = parseBody(body)
  if (!parsed && !safeMethod) return 'unreadable body'
  if (safeMethod) return undefined
  // Every object of the body must say it is a read; a read marker in the query vouches only for an empty
  // body, because POST /api?action=get with enable=0 would still send the settings.
  if (!parsed!.length) return q.read ? undefined : `${method.toUpperCase()} without a known read marker`
  for (const entries of parsed!) {
    const b = judge(entries)
    if (b.why) return b.why
    if (!b.read) return `${method.toUpperCase()} without a known read marker`
  }
  return undefined
}
