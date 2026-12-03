/** The sample format the collector extension exports and the maintainer tools read. */

export const SCHEMA_VERSION = 1

/** What the page's own request looked like, before any redaction. Never stored. */
export interface RawRequest {
  /** Epoch milliseconds. */
  t: number
  method: string
  /** Absolute or page-relative URL as the page requested it. */
  url: string
  /** Request body: urlencoded/JSON text, or undefined. */
  body?: string
  status: number
  contentType: string
  /** Response text, possibly cut at the capture limit. */
  response?: string
  truncated?: boolean
  /** Front-end route when the request was made (hash or path). */
  page: string
}

/** One request after redaction: what the sample pack carries. */
export interface CapturedRequest {
  /** Milliseconds since recording started. */
  t: number
  method: string
  path: string
  query: Record<string, string>
  /** Request form fields; values redacted, or "<omitted>" for login requests. */
  form?: Record<string, string>
  status: number
  contentType: string
  body?: string
  truncated?: boolean
  /** True for login/session requests: only URL and field names are kept. */
  login?: boolean
  page: string
}

export interface SampleManifest {
  schemaVersion: number
  kind: 'router-sample'
  createdAt: string
  extension: { name: string; version: string }
  origin: string
  brandGuess: string
  model?: string
  firmware?: string
  uiLanguage?: string
  durationMs: number
  structureOnly: boolean
  counts: { requests: number; login: number; truncated: number }
  redaction: RedactionStats
  /** Which kinds of data the recording contains (devices, wan, wifi, topology, system). */
  coverage?: string[]
  /** Present when the collector browsed by itself. */
  autoBrowse?: { pages: number; visited: number; stoppedBy?: string; blocked: number }
}

export interface RedactionStats {
  secrets: number
  pseudonyms: Record<string, number>
  macs: number
  ipv4: number
  ipv6: number
  backscan: number
  extra: number
}

/** Query parameters that only bust caches. */
const NOISE_PARAMS = new Set(['_', 't', 'timestamp', 'rand', 'random'])
export const isNoiseParam = (k: string) => NOISE_PARAMS.has(k)

/** Login, logout and session-token requests: their bodies carry passwords or tokens, so only names are kept. */
export function isLoginRequest(path: string, query: Record<string, string>, formKeys: string[]): boolean {
  const text = [path, ...Object.values(query), ...Object.keys(query)].join(' ')
  if (/log_?in|log_?out|logoff|auth|passw|captcha|token_json|preempt|chgpwd|changepwd/i.test(text)) return true
  return formKeys.some((k) => /^(password|passwd|pwd|newpassword|oldpassword)$/i.test(k))
}

/** A guess from URL shapes only; "unknown" is fine. */
export function guessBrand(paths: string[]): string {
  const all = paths.join('\n')
  if (/[?&]_type=(vueData|hiddenData|loginData)/.test(all)) return 'zte'
  if (/\/cgi-bin\/luci\/;stok=/.test(all) && /miwifi|xqsystem|xqnetwork/i.test(all)) return 'xiaomi'
  if (/\/ubus\b/.test(all) || /\/cgi-bin\/luci\//.test(all)) return 'openwrt'
  if (/\/cgi-bin\/luci\/;stok=/.test(all)) return 'tplink'
  return 'unknown'
}
