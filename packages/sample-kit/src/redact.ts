/** Masks secrets in router data. Shared by the dsh plugin (before results reach the model) and the collector extension. */
import type { Json } from './json.ts'

/** Field names whose values are credentials. */
export const SECRET_KEY = /pwd|password|passphrase|presharedkey|psk|wepkey\d*$|logintoken|token|secret/i

/** Masks credential-like fields at any depth so Wi-Fi and PPPoE passwords never reach the model. */
export function redact<T extends Json>(v: T): T {
  if (Array.isArray(v)) return v.map((x) => redact(x)) as T
  if (v && typeof v === 'object') {
    const out: Record<string, Json> = {}
    for (const [k, x] of Object.entries(v)) out[k] = typeof x === 'string' && x && SECRET_KEY.test(k) ? '***' : redact(x)
    return out as T
  }
  return v
}
