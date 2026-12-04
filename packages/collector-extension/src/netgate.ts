/**
 * The network-layer half of the write gate. While auto-browse runs, session rules of declarativeNetRequest
 * block, for the recorded tab and the router's host only, what the page hook cannot see: form posts and
 * beacons, WebSockets, navigations and image or script loads whose URL names an action, and requests from
 * frames the hook never ran in. XHR and fetch bodies are judged by the hook; a rule cannot read a body.
 */
import { ACTION_WORDS, WRITE_WORDS } from '@dsh-home-router/sample-kit'

type Rule = chrome.declarativeNetRequest.Rule
type ResourceType = chrome.declarativeNetRequest.ResourceType
type Method = chrome.declarativeNetRequest.RequestMethod

/** The ids of the rules below; nothing else in the extension uses session rules. */
export const NET_GATE_FIRST_ID = 9001
const CHUNK = 6

const capital = (w: string) => w[0]!.toUpperCase() + w.slice(1)
const chunks = <T>(a: readonly T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n))

/**
 * RE2 has no lookbehind, so the word boundaries of the hook's tokenizer (set_wifi, delDevice, SET_WIFI,
 * wifiSet) are spelled out: a lower-case word must not touch other lower-case letters or digits, a
 * capitalised one may follow a lower-case letter (camelCase), an upper-case one must stand alone.
 */
export function actionWordPatterns(words: readonly string[] = [...ACTION_WORDS].sort()): string[] {
  const out: string[] = []
  for (const group of chunks(words, CHUNK)) {
    out.push(`(^|[^A-Za-z0-9])(${group.join('|')})([^a-z0-9]|$)`)
    out.push(`(^|[^A-Z])(${group.map(capital).join('|')})([^a-z0-9]|$)`)
    out.push(`(^|[^A-Z])(${group.map((w) => w.toUpperCase()).join('|')})([^A-Za-z0-9]|$)`)
  }
  return out
}

/** Anywhere after the host, in any case: the words the hook blocks in every path and query. */
export const WRITE_PATTERN = `^[a-z]+://[^/]+/.*(${WRITE_WORDS.join('|')})`
/** Static files without a query cannot change anything; let them load even when their name is a word above. */
export const STATIC_PATTERN = '^[^?#]*\\.(m?js|css|png|jpe?g|gif|svg|ico|webp|woff2?|ttf|eot|map)$'

const NOT_XHR: ResourceType[] = ['xmlhttprequest' as ResourceType]
const WRITE_METHODS = ['post', 'put', 'delete', 'patch'] as Method[]

export function netGateRules(tabId: number, host: string): Rule[] {
  const scope = { tabIds: [tabId], requestDomains: [host] }
  const block = { type: 'block' } as Rule['action']
  let id = NET_GATE_FIRST_ID
  const rules: Rule[] = [
    // Form posts, beacons and pings: anything but XHR and fetch that sends a body.
    { id: id++, priority: 1, action: block, condition: { ...scope, excludedResourceTypes: NOT_XHR, requestMethods: WRITE_METHODS } },
    { id: id++, priority: 1, action: block, condition: { ...scope, resourceTypes: ['websocket' as ResourceType] } },
    { id: id++, priority: 1, action: block, condition: { ...scope, regexFilter: WRITE_PATTERN, isUrlFilterCaseSensitive: false } },
  ]
  // The hook judges XHR and fetch with its read exemptions (get_ch_adj_enable); everything else is blocked here.
  for (const regexFilter of actionWordPatterns()) {
    rules.push({ id: id++, priority: 1, action: block, condition: { ...scope, excludedResourceTypes: NOT_XHR, regexFilter, isUrlFilterCaseSensitive: true } })
  }
  rules.push({
    id: id++, priority: 2, action: { type: 'allow' } as Rule['action'],
    condition: { ...scope, regexFilter: STATIC_PATTERN, isUrlFilterCaseSensitive: false, requestMethods: ['get', 'head'] as Method[] },
  })
  return rules
}

/** The ids netGateRules uses, for removing them; generous so a longer word list is still covered. */
export const NET_GATE_IDS = Array.from({ length: 100 }, (_, i) => NET_GATE_FIRST_ID + i)
