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
