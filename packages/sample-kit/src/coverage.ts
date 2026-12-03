/** What a recording already contains, judged from redacted records only (brand-independent). */
import { categoriesOf, type Category } from './catalog.ts'
import type { CapturedRequest } from './sample.ts'

const MAC = /\b[0-9a-f]{2}([:-])(?:[0-9a-f]{2}\1){4}[0-9a-f]{2}\b/gi

export function coverageOf(rec: CapturedRequest): Category[] {
  const text = rec.body ?? ''
  if (!text || rec.status >= 400) return []
  const key = `${rec.path} ${Object.values(rec.query).join(' ')}`
  const keyCats = categoriesOf(key)
  const out = new Set<Category>()
  if ((text.match(MAC) ?? []).length >= 3) out.add('devices')
  // Public IPv6 addresses are no sign of WAN data: LAN clients have them too.
  if (/\b203\.0\.113\.\d|\b198\.51\.100\.\d|ACCOUNT-\d/.test(text) || (keyCats.includes('wan') && text.length > 100)) out.add('wan')
  if (/SSID-\d/.test(text) || (keyCats.includes('wifi') && /ssid/i.test(text))) out.add('wifi')
  if ((keyCats.includes('ports') && text.length > 50) || /(eth|lan)_?port\w*(status|speed|alias)|port_?speed/i.test(text)) out.add('ports')
  if (keyCats.includes('topology') && text.length > 50) out.add('topology')
  if (/softwarever|firmware_?ver|modelname|hardwarever|sw_?version|fw_?version/i.test(text)) out.add('system')
  return [...out]
}
