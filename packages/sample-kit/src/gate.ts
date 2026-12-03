/**
 * The write gate used while the collector browses automatically: requests that look like they change
 * settings are not sent. It is the last safety layer (auto-browse only changes the route and never clicks),
 * so it errs towards blocking: a blocked read only means a little less data.
 */

const ACTION_KEY = /^(if_action|action|cmd|command|op|operation|act|todo|func)$/i
const READ_VERB = /^(get|poll|refresh|query|read|list|show|load|init|fetch|status|info)/i
const WRITE_WORD = /reboot|restart|reset|restore|factory|upgrade|firmware|backup|logout|reconnect|^do_/i
const UBUS_READ = /^(get|status|info|list|board|read|query|dump|devices|clients|state)/i

function parseBody(body: string | undefined): Record<string, unknown>[] {
  if (!body || body === '<binary>') return []
  const s = body.trim()
  if (s.startsWith('{') || s.startsWith('[')) {
    try {
      const v = JSON.parse(s)
      return (Array.isArray(v) ? v : [v]).filter((x) => x && typeof x === 'object')
    } catch {
      return []
    }
  }
  if (/^[^=&\s]+=/.test(s)) return [Object.fromEntries(new URLSearchParams(s))]
  return []
}

/** Returns why the request looks like a write, or undefined when it looks like a read. */
export function isWriteRequest(method: string, url: string, body?: string): string | undefined {
  const u = new URL(url, 'http://router.invalid/')
  const query = Object.fromEntries(u.searchParams)
  if (WRITE_WORD.test(u.pathname.split('/').pop() ?? '') || /reboot|restart|reset|restore|factory|upgrade|logout/i.test(u.pathname)) return `path ${u.pathname}`
  for (const v of Object.values(query)) if (WRITE_WORD.test(v)) return `query ${v}`
  for (const obj of [query, ...parseBody(body)]) {
    // OpenWrt ubus JSON-RPC: {"method":"call","params":[session, object, method, args]}
    if (obj.method === 'call' && Array.isArray(obj.params)) {
      const m = String(obj.params[2] ?? '')
      if (!UBUS_READ.test(m)) return `ubus ${obj.params[1]}.${m}`
      continue
    }
    for (const [k, v] of Object.entries(obj)) {
      if (!ACTION_KEY.test(k) || typeof v !== 'string' || !v) continue
      if (READ_VERB.test(v) && !WRITE_WORD.test(v)) continue
      return `${k}=${v}`
    }
  }
  return undefined
}
