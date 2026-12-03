/**
 * Masks identifiers in tool results before they reach the model: serial numbers and public IP addresses.
 * Masks keep the head and tail so the owner can recognise their own device, with a fixed-length middle
 * so the length of the original cannot be read off. LAN addresses, MACs and names stay as they are.
 */
import type { Json } from './json.ts'
import { expandV6, isPublicV4, KEEP_KEY } from './scrub.ts'

/** Serial-like identifiers, as the sample scrubber names them (device ids and UUIDs are not serials). */
export const SERIAL_KEY = /serial|^sn$|imei|imsi|iccid/i
/** DNS servers are shared by many households (often public resolvers) and help with troubleshooting. */
const DNS_KEY = /dns/i
const STARS = '********'

export function maskSerial(value: string): string {
  const v = value.trim()
  if (v.length >= 12) return `${v.slice(0, 4)}${STARS}${v.slice(-4)}`
  if (v.length >= 8) return `${v.slice(0, 2)}${STARS}${v.slice(-2)}`
  return STARS
}

/** Public IPv4 → first two octets; public IPv6 → first two groups (a prefix length stays). Other text is unchanged. */
export function maskPublicIps(text: string): string {
  return text
    .replace(/(?<![\w.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\w.])/g, (m, ...g: string[]) => {
      const o = g.slice(0, 4).map(Number)
      return o.some((x) => x > 255) || !isPublicV4(o) ? m : `${o[0]}.${o[1]}.**.**`
    })
    // Global unicast only (2000::/3); link-local fe80:: and ULA fd00:: are LAN addresses.
    .replace(/(?<![\w:])([23][0-9a-f]{3}:[0-9a-f:]*[0-9a-f:])(\/\d{1,3})?(?![\w:])/gi, (m, addr: string, len?: string) => {
      const h = expandV6(addr)
      return h ? `${h[0]}:${h[1]}:****:****:****${len ?? ''}` : m
    })
}

export function maskIdentifiers<T extends Json>(v: T, key = ''): T {
  if (Array.isArray(v)) return v.map((x) => maskIdentifiers(x, key)) as T
  if (v && typeof v === 'object') {
    const out: Record<string, Json> = {}
    // A public address can be a key too (a table keyed by peer address).
    for (const [k, x] of Object.entries(v)) out[maskPublicIps(k)] = maskIdentifiers(x, k)
    return out as T
  }
  if (SERIAL_KEY.test(key) && (typeof v === 'string' || typeof v === 'number') && String(v).trim() !== '') return maskSerial(String(v)) as T
  if (typeof v === 'string' && !KEEP_KEY.test(key) && !DNS_KEY.test(key)) return maskPublicIps(v) as T
  return v
}
