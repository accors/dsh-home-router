/** Masks secrets in router data. Shared by the dsh plugin (before results reach the model) and the collector extension. */
import type { Json } from './json.ts'

/** Field names whose values are credentials. */
export const SECRET_KEY = /pwd|passw|passphrase|presharedkey|psk|(wep|wpa|wifi|wlan|ssid|encrypt(ion)?|pre_?shared|auth)_?key\d*$|^key\d?$|logintoken|token|secret|(^|_)key$|(^|_)(wps_?)?pin$/i

/** Account names (PPPoE accounts are often phone numbers): replaced by a label that says what was there. */
export const ACCOUNT_KEY = /(^|_)(user(name)?|account|login(name)?)$|ppp.*(user|name|account)|user.*ppp/i
const WAN_CONTEXT = /wan|ppp|protocol|dial|isp/i

/**
 * Masks credential-like fields at any depth so Wi-Fi and PPPoE passwords never reach the model, and
 * swaps account names for "wan_username" (under a WAN/PPPoE section or field) or "username".
 */
export function redact<T extends Json>(v: T, wan = false): T {
  if (Array.isArray(v)) return v.map((x) => redact(x, wan)) as T
  if (v && typeof v === 'object') {
    const out: Record<string, Json> = {}
    // A setting written as {name: "wpa_psk", value: "…"}: the name says what the value is.
    const label = ['name', 'Name', 'key', 'Key', 'param', 'ParaName'].map((k) => (v as Record<string, Json>)[k]).find((x) => typeof x === 'string') as string | undefined
    const secretPair = label !== undefined && SECRET_KEY.test(label)
    for (const [k, x] of Object.entries(v)) {
      if (secretPair && /^(value|val|ParaValue)$/i.test(k) && x !== null && x !== '' && typeof x !== 'boolean') {
        out[k] = '***'
        continue
      }
      const inWan = wan || WAN_CONTEXT.test(k)
      // A secret may come back as a number (an all-digit password) or wrapped in a list; mask the whole value.
      if (SECRET_KEY.test(k) && x !== null && x !== '' && typeof x !== 'boolean') out[k] = '***'
      else if (ACCOUNT_KEY.test(k) && (typeof x === 'string' || typeof x === 'number') && x !== '') out[k] = inWan ? 'wan_username' : 'username'
      else out[k] = redact(x, inWan)
    }
    return out as T
  }
  return v
}
