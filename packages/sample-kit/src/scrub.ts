/**
 * Four-layer redaction of recorded router traffic.
 *
 * 1. Credential fields (by name) become "***".
 * 2. Identifying fields (by name: device names, SSIDs, accounts, serials) become stable pseudonyms.
 * 3. Identifying values (by shape: MACs, public IPv4/IPv6, e-mail) are replaced wherever they appear.
 * 4. At export, every original found by layer 2 is searched for and replaced across the whole sample.
 *
 * The originals live only in the Redactor's state, which callers keep in memory and never export.
 */
import { SECRET_KEY } from './redact.ts'
import { isLoginRequest, isNoiseParam, type CapturedRequest, type RawRequest, type RedactionStats } from './sample.ts'

type Category = 'device' | 'ssid' | 'account' | 'serial' | 'phone' | 'extra'

const PREFIX: Record<Category, string> = {
  device: 'DEVICE-', ssid: 'SSID-', account: 'ACCOUNT-', serial: 'SERIAL-', phone: 'PHONE-', extra: 'EXTRA-',
}

/** Version and model fields the maintainer needs; never rewritten, not even by the IP pattern. */
export const KEEP_KEY = /model|softwarever|hardwarever|firmware|version|^ver$|manufacturer|productclass/i
const MODEL_KEY = /^(modelname|productmodel|productclass)$/i
const FIRMWARE_KEY = /^(softwarever|softwareversion|firmware|firmwareversion|fwver|swver)$/i

function categoryOf(key: string): Category | undefined {
  if (/ssid/i.test(key)) return 'ssid'
  if (/serial|^sn$|imei|imsi|iccid|^deviceid$|uuid|guid/i.test(key)) return 'serial'
  if (/phone|mobile|^tel$|telephone/i.test(key)) return 'phone'
  if (/(^|_)(user(name)?|account|login(name)?)$/i.test(key) || /ppp.*user|user.*ppp|^username$/i.test(key)) return 'account'
  if (/(dev|device|host|client|node|nick|alias|parentdevice)_?name$|^(name|alias|hostname|hostalias|nickname|location)$/i.test(key)) return 'device'
  return undefined
}

/** Interface and port tokens such as LAN1, ETH_WAN, wlan0 are structure, not identity. */
const INTERFACE_TOKEN = /^(lan|wan|eth|wl|wlan|ra|rai|br|ppp|usb|ath|apcli|mld)[\w.-]*$/i

/** Too short or too common to search for across the whole sample without wrecking it. */
const COMMON = new Set(['admin', 'root', 'user', 'home', 'guest', 'test', 'default', 'router', 'wifi', 'lan', 'wan', 'null', 'none', 'unknown', 'true', 'false'])
export function unsafeToBackscan(original: string): boolean {
  const v = original.trim()
  return v.length < 4 || COMMON.has(v.toLowerCase()) || (/^\d+$/.test(v) && v.length < 8)
}

export interface RedactorState {
  maps: Record<string, Record<string, string>>
  counters: Record<string, number>
  stats: RedactionStats
  meta: { model?: string; firmware?: string }
}

export interface Warning {
  category: string
  original: string
  pseudonym: string
}

export interface FinalizeOptions {
  /** Extra strings the user marked; replaced everywhere as EXTRA-n. */
  extra?: string[]
  /** Pseudonymised originals the user chose to back-scan although they look unsafe. */
  forceBackscan?: string[]
  /** Replace every string value with a type placeholder; keeps keys and numbers only. */
  structureOnly?: boolean
}

export interface Finalized {
  records: CapturedRequest[]
  /** Originals not back-scanned automatically; local display only, never exported. */
  warnings: Warning[]
  stats: RedactionStats
}

const emptyStats = (): RedactionStats => ({ secrets: 0, pseudonyms: {}, macs: 0, ipv4: 0, ipv6: 0, backscan: 0, extra: 0 })

export class Redactor {
  private s: RedactorState

  constructor(state?: RedactorState) {
    this.s = state ? structuredClone(state) : { maps: {}, counters: {}, stats: emptyStats(), meta: {} }
  }

  state(): RedactorState {
    return structuredClone(this.s)
  }

  get meta() {
    return { ...this.s.meta }
  }

  private map(kind: string, original: string, make: (n: number) => string): string {
    const table = (this.s.maps[kind] ??= {})
    const hit = table[original]
    if (hit !== undefined) return hit
    const n = (this.s.counters[kind] = (this.s.counters[kind] ?? 0) + 1)
    const fake = make(n)
    ;(this.s.maps.fake ??= {})[fake.toLowerCase()] = kind
    return (table[original] = fake)
  }

  /** Whether a value is one this Redactor produced; rescanning must leave it alone. */
  private isFake(v: string): boolean {
    return this.s.maps.fake?.[v.toLowerCase()] !== undefined
  }

  private pseudo(cat: Category, original: string): string {
    const out = this.map(cat, original, (n) =>
      cat === 'phone' ? `1380000${String(n).padStart(4, '0')}` : `${PREFIX[cat]}${n}`,
    )
    this.s.stats.pseudonyms[cat] = (this.s.stats.pseudonyms[cat] ?? 0) + 1
    return out
  }

  /** Layer 3 on free text: MACs, public IPs, e-mail addresses. */
  scrubText(text: string): string {
    if (!text) return text
    let out = text.replace(/\b([0-9a-f]{2})([:-])([0-9a-f]{2})\2([0-9a-f]{2})\2([0-9a-f]{2})\2([0-9a-f]{2})\2([0-9a-f]{2})\b/gi,
      (m, a: string, sep: string, b: string, c: string) => {
        const norm = m.toLowerCase().replace(/-/g, ':')
        if (norm === 'ff:ff:ff:ff:ff:ff' || norm === '00:00:00:00:00:00' || this.isFake(norm)) return m
        // The vendor prefix (OUI) stays: it tells device types apart without identifying the device.
        const fakeNorm = this.map('mac', norm, (n) => [a, b, c].map((x) => x.toLowerCase()).join(':') + ':' +
          [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((x) => x.toString(16).padStart(2, '0')).join(':'))
        this.s.stats.macs++
        const fake = fakeNorm.split(':').join(sep)
        return m === m.toUpperCase() ? fake.toUpperCase() : fake
      })
    out = out.replace(/(?<![\w.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\w.])/g, (m, ...g: string[]) => {
      const o = g.slice(0, 4).map(Number)
      if (o.some((x) => x > 255) || !isPublicV4(o) || this.isFake(m)) return m
      this.s.stats.ipv4++
      return this.map('ipv4', m, (n) => (n <= 254 ? `203.0.113.${n}` : `198.51.100.${Math.min(n - 254, 254)}`))
    })
    out = out.replace(/(?<![\w:])[23][0-9a-f]{3}:[0-9a-f:]*[0-9a-f:](?![\w:])/gi, (m) => {
      const h = expandV6(m)
      if (!h || (h[0] === '2001' && h[1] === 'db8')) return m
      this.s.stats.ipv6++
      // Same /64 → same fake prefix, so addresses and their delegated prefix still line up.
      const prefix = this.map('ipv6prefix', h.slice(0, 4).join(':'), (n) => `2001:db8:${n.toString(16)}:0`)
      const iid = h.slice(4).every((x) => x === '0') ? '' : this.map('ipv6iid', h.slice(4).join(':'), (n) => n.toString(16))
      return `${prefix}::${iid}`
    })
    out = out.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, (m) => (this.isFake(m) ? m : this.map('email', m.toLowerCase(), (n) => `user${n}@example.com`)))
    return out
  }

  /** Layers 1–3 for one keyed value. */
  scrubValue(key: string, value: string): string {
    if (!value) return value
    if (SECRET_KEY.test(key)) {
      this.s.stats.secrets++
      return '***'
    }
    if (KEEP_KEY.test(key)) {
      if (MODEL_KEY.test(key) && !this.s.meta.model) this.s.meta.model = value
      if (FIRMWARE_KEY.test(key) && !this.s.meta.firmware) this.s.meta.firmware = value
      return value
    }
    const cat = categoryOf(key)
    // Short digit strings are flags and counters; long ones (PPPoE accounts are often phone numbers) are identities.
    if (cat && !INTERFACE_TOKEN.test(value.trim()) && !(/^[\d\s.:-]*$/.test(value) && value.replace(/\D/g, '').length < 6)) return this.pseudo(cat, value)
    return this.scrubText(value)
  }

  /** Applies scrubValue to every value of a body: JSON, ZTE ParaName/ParaValue XML, leaf XML, or plain text. */
  scrubBody(body: string, fn: (key: string, value: string) => string = (k, v) => this.scrubValue(k, v)): string {
    const s = body.trimStart()
    if (s.startsWith('{') || s.startsWith('[')) {
      try {
        return JSON.stringify(walkJson(JSON.parse(s), '', fn))
      } catch {
        // not JSON after all
      }
    }
    if (s.startsWith('<') && !/^<!doctype html|^<html/i.test(s)) {
      let out = body.replace(/<ParaName>([^<]*)<\/ParaName>(\s*)<ParaValue>([^<]*)<\/ParaValue>/g,
        (_m, k: string, ws: string, v: string) => `<ParaName>${k}</ParaName>${ws}<ParaValue>${xmlEscape(fn(xmlUnescape(k), xmlUnescape(v)))}</ParaValue>`)
      out = out.replace(/<([A-Za-z_][\w.-]*)>([^<]*)<\/\1>/g, (m, tag: string, v: string) =>
        tag === 'ParaName' || tag === 'ParaValue' ? m : `<${tag}>${xmlEscape(fn(tag, xmlUnescape(v)))}</${tag}>`)
      // Attribute values go through the same keyed rules. No whole-text rescan: it would undo the keep rules.
      return out.replace(/(\s)([\w:.-]+)="([^"]*)"/g, (_m, sp: string, name: string, v: string) => `${sp}${name}="${xmlEscape(fn(name, xmlUnescape(v)))}"`)
    }
    return fn('', body)
  }

  /** Turns one raw request into a redacted record (layers 1–3). */
  record(raw: RawRequest, startedAt: number, base: string): CapturedRequest {
    const url = new URL(raw.url, base)
    const query: Record<string, string> = {}
    for (const [k, v] of url.searchParams) if (!isNoiseParam(k)) query[k] = v
    const formEntries = parseForm(raw.body)
    const login = isLoginRequest(url.pathname, query, formEntries ? Object.keys(formEntries) : [])
    const rec: CapturedRequest = {
      t: Math.max(0, raw.t - startedAt),
      method: raw.method.toUpperCase(),
      path: this.scrubText(url.pathname),
      query: Object.fromEntries(Object.entries(query).map(([k, v]) => [k, this.scrubValue(k, v)])),
      status: raw.status,
      contentType: raw.contentType.split(';')[0].trim(),
      page: this.scrubText(raw.page),
    }
    if (login) {
      rec.login = true
      if (formEntries) rec.form = Object.fromEntries(Object.keys(formEntries).map((k) => [k, '<omitted>']))
      return rec
    }
    if (formEntries) rec.form = Object.fromEntries(Object.entries(formEntries).map(([k, v]) => [k, this.scrubValue(k, v)]))
    else if (raw.body) rec.form = { '<body>': this.scrubBody(raw.body) }
    if (raw.response !== undefined) rec.body = this.scrubBody(raw.response)
    if (raw.truncated) rec.truncated = true
    return rec
  }

  /** Layer 4 plus the user's extra strings, and the optional structure-only view. Does not change this Redactor. */
  finalize(records: CapturedRequest[], opts: FinalizeOptions = {}): Finalized {
    const stats: RedactionStats = structuredClone(this.s.stats)
    const warnings: Warning[] = []
    const pairs: [string, string][] = []
    for (const cat of ['device', 'ssid', 'account', 'serial', 'phone'] as const) {
      for (const [original, pseudonym] of Object.entries(this.s.maps[cat] ?? {})) {
        if (unsafeToBackscan(original) && !opts.forceBackscan?.includes(original)) warnings.push({ category: cat, original, pseudonym })
        else pairs.push([original, pseudonym])
      }
    }
    for (const [i, x] of (opts.extra ?? []).map((v) => v.trim()).filter(Boolean).entries()) pairs.push([x, `EXTRA-${i + 1}`])
    // Longest first so "Tom's iPad" is replaced before "Tom".
    pairs.sort((a, b) => b[0].length - a[0].length)
    const extras = new Set(opts.extra?.map((v) => v.trim()))
    const replaceAll = (text: string): string => {
      let out = text
      for (const [original, pseudonym] of pairs) {
        for (const form of variants(original)) {
          if (!out.includes(form)) continue
          const n = out.split(form).length - 1
          out = out.split(form).join(pseudonym)
          if (extras.has(original)) stats.extra += n
          else stats.backscan += n
        }
      }
      return out
    }
    const shape = (_k: string, v: string) => (/^-?\d+(\.\d+)?$/.test(v) ? v : `<string len=${v.length}>`)
    const finalRecords = records.map((r) => {
      const out: CapturedRequest = structuredClone(r)
      out.path = replaceAll(out.path)
      out.page = replaceAll(out.page)
      out.query = Object.fromEntries(Object.entries(out.query).map(([k, v]) => [k, replaceAll(v)]))
      if (out.form) out.form = Object.fromEntries(Object.entries(out.form).map(([k, v]) => [k, replaceAll(v)]))
      if (out.body !== undefined) out.body = replaceAll(out.body)
      if (opts.structureOnly) {
        if (out.form) out.form = Object.fromEntries(Object.entries(out.form).map(([k, v]) => [k, v === '<omitted>' ? v : shape(k, v)]))
        if (out.body !== undefined) {
          const shaped = this.shapeBody(out.body, shape)
          if (shaped === undefined) delete out.body
          else out.body = shaped
        }
      }
      return out
    })
    return { records: finalRecords, warnings, stats }
  }

  private shapeBody(body: string, shape: (k: string, v: string) => string): string | undefined {
    const s = body.trimStart()
    if (s.startsWith('{') || s.startsWith('[') || (s.startsWith('<') && !/^<!doctype html|^<html/i.test(s))) {
      return new Redactor().scrubBody(body, shape)
    }
    return undefined
  }
}

/** Numbers go through the same rules as strings (a PIN or phone number may be sent as a JSON number); one left as it was stays a number. */
function walkJson(v: unknown, key: string, fn: (k: string, v: string) => string): unknown {
  if (typeof v === 'string') return fn(key, v)
  if (typeof v === 'number') {
    const s = String(v)
    const out = fn(key, s)
    return out === s ? v : out
  }
  if (Array.isArray(v)) return v.map((x) => walkJson(x, key, fn))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walkJson(x, k, fn)]))
  return v
}

function parseForm(body: string | undefined): Record<string, string> | undefined {
  if (!body) return undefined
  const s = body.trim()
  if (!s || s.startsWith('{') || s.startsWith('[') || s.startsWith('<') || !/^[^=&\s]+=/.test(s)) return undefined
  return Object.fromEntries(new URLSearchParams(s))
}

/** The plain, XML-escaped and URL-encoded spellings of a value, as it may appear in raw text. */
function variants(v: string): string[] {
  return [...new Set([v, xmlEscape(v), encodeURIComponent(v), JSON.stringify(v).slice(1, -1)])]
}

const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const xmlUnescape = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d))).replace(/&amp;/g, '&')

export function isPublicV4([a, b]: number[]): boolean {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false
  // Carrier-grade NAT (100.64.0.0/10) is masked too: it is the WAN side and says which ISP network you sit in.
  if (a === 169 && b === 254) return false
  if (a === 172 && b >= 16 && b <= 31) return false
  if (a === 192 && b === 168) return false
  if (a === 255) return false // netmasks
  return true
}

/** Expands an IPv6 address or prefix ("2001:db8::", "2408:8207:1:2::1") to 8 hextets; null if it isn't one. */
export function expandV6(text: string): string[] | null {
  const t = text.toLowerCase()
  if ((t.match(/::/g) ?? []).length > 1) return null
  const [head, tail] = t.includes('::') ? t.split('::') : [t, undefined]
  const h = head ? head.split(':') : []
  const tl = tail ? tail.split(':') : []
  if (tail === undefined && h.length !== 8) return null
  const missing = 8 - h.length - tl.length
  if (missing < 0 || (tail !== undefined && missing < 1)) return null
  const all = [...h, ...Array(tail === undefined ? 0 : missing).fill('0'), ...tl]
  if (all.length !== 8 || !all.every((x) => /^[0-9a-f]{1,4}$/.test(x))) return null
  return all.map((x) => x.replace(/^0+(?=.)/, ''))
}
