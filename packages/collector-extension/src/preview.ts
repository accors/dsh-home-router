/** The preview page: shows exactly what will be exported, lets the user add replacements, downloads the ZIP. */
import { createZip, type FinalizeOptions } from '@dsh-home-router/sample-kit'
import { ext } from './api.ts'
import { confirmButton, h } from './dom.ts'
import { catLabel, lang, t } from './i18n.ts'
import type { Message } from './messages.ts'
import { buildPack, type Pack } from './pack.ts'
import type { Session } from './session.ts'

document.documentElement.lang = lang
document.title = t('pvTitle')
const app = document.getElementById('app')!
const SHOW_LIMIT = 20000

const opts: Required<FinalizeOptions> = { extra: [], forceBackscan: [], structureOnly: false }
let filter = ''

const loadSession = async () => (await ext.storage.session.get('session')).session as Session | undefined
const manifestInfo = () => {
  const m = ext.runtime.getManifest()
  return { name: m.name, version: m.version }
}

/** Which records' content the user has opened; kept across redraws. */
const opened = new Set<string>()

function recordRow(r: Pack['finalized']['records'][number]) {
  const query = new URLSearchParams(r.query).toString()
  const key = `${r.t} ${r.method} ${r.path}?${query}`
  const content = [r.form && `form: ${JSON.stringify(r.form, null, 1)}`, r.body].filter(Boolean).join('\n\n')
  return h('tr', {},
    h('td', {}, h('code', { textContent: r.method })),
    h('td', {},
      h('code', { textContent: `${r.path}${query ? `?${query}` : ''}` }),
      r.login && h('span', { class: 'tag', textContent: t('pvLogin') }),
      r.truncated && h('span', { class: 'tag', textContent: t('pvTruncated') }),
      content && h('details', { open: opened.has(key), ontoggle: (e: Event) => { if ((e.target as HTMLDetailsElement).open) opened.add(key); else opened.delete(key) } }, h('summary', { class: 'muted', textContent: `${t('pvShow')} (${content.length})` }),
        h('pre', { textContent: content.length > SHOW_LIMIT ? `${content.slice(0, SHOW_LIMIT)}\n…` : content }))),
    h('td', { textContent: String(r.status) }),
    h('td', { class: 'muted', textContent: r.page }))
}

async function render() {
  const s = await loadSession()
  if (!s || !s.records.length) {
    app.replaceChildren(h('h1', { textContent: t('pvTitle') }), h('p', { textContent: t('pvEmpty') }))
    return
  }
  const pack = buildPack(s, opts, manifestInfo())
  const { manifest: m, finalized } = pack
  const st = m.redaction
  const pseudonyms = Object.values(st.pseudonyms).reduce((a, b) => a + b, 0)
  const parts: (Node | string | false)[] = [
    h('h1', { textContent: t('pvTitle') }),
    s.recording && h('p', { class: 'muted', textContent: t('pvRecording') }),
    h('p', { textContent: t('pvIntro') }),
    h('div', { class: 'box' },
      h('div', { textContent: t('pvSummary', { n: m.counts.requests, b: m.brandGuess, m: m.model ?? t('unknown'), f: m.firmware ?? t('unknown') }) }),
      h('div', { class: 'muted', textContent: t('pvStats', { s: st.secrets, p: pseudonyms, mac: st.macs, v4: st.ipv4, v6: st.ipv6, bs: st.backscan, ex: st.extra }) }),
      h('div', { class: 'muted', textContent: t('pvCoverage', { c: s.coverage.map(catLabel).join('、') || '—' }) })),
  ]
  if (s.blocked.length) {
    parts.push(h('div', { class: 'box' }, h('strong', { textContent: t('pvBlockedTitle') }),
      ...s.blocked.map((b) => h('div', {}, h('code', { textContent: `${b.method} ${b.path}?${new URLSearchParams(b.query)}` }), h('span', { class: 'muted', textContent: ` ${b.reason}` })))))
  }

  if (finalized.warnings.length) {
    const list = h('div', { class: 'row' })
    for (const w of finalized.warnings) {
      const box = h('input', { type: 'checkbox', checked: opts.forceBackscan.includes(w.original) })
      box.onchange = () => {
        opts.forceBackscan = box.checked ? [...opts.forceBackscan, w.original] : opts.forceBackscan.filter((x) => x !== w.original)
        render()
      }
      list.append(h('label', {}, box, ' ', h('code', { textContent: w.original }), ' → ', h('code', { textContent: w.pseudonym })))
    }
    parts.push(h('div', { class: 'box warn' }, h('strong', { textContent: t('pvWarnTitle') }), h('div', { class: 'muted', textContent: t('pvWarnBody') }), list))
  }

  const extra = h('textarea', { rows: 3, value: opts.extra.join('\n') })
  const structure = h('input', { type: 'checkbox', checked: opts.structureOnly })
  const apply = h('button', { textContent: t('pvApply') })
  apply.onclick = () => {
    opts.extra = extra.value.split('\n').map((x) => x.trim()).filter(Boolean)
    opts.structureOnly = structure.checked
    render()
  }
  structure.onchange = () => apply.click()
  const download = h('button', { class: 'primary', textContent: t('pvDownload') })
  download.onclick = async () => {
    apply.click()
    const fresh = buildPack((await loadSession())!, opts, manifestInfo())
    const zip = await createZip(fresh.entries)
    const url = URL.createObjectURL(new Blob([zip as BlobPart], { type: 'application/zip' }))
    h('a', { href: url, download: fresh.fileName }).click()
    setTimeout(() => URL.revokeObjectURL(url), 60000)
  }
  const clear = confirmButton(t('pvClear'), t('pvClearConfirm'), async () => {
    await ext.runtime.sendMessage({ type: 'clear' } satisfies Message)
    render()
  })
  clear.disabled = s.recording
  parts.push(h('div', { class: 'box' },
    h('label', {}, t('pvExtra'), extra),
    h('label', {}, structure, ' ', t('pvStructure')),
    h('div', { class: 'row' }, apply, download, clear)))

  const filterBox = h('input', { type: 'text', placeholder: t('pvFilter'), value: filter })
  const tbody = h('tbody')
  const fill = () => {
    const f = filter.toLowerCase()
    tbody.replaceChildren(...finalized.records
      .filter((r) => !f || `${r.path}?${new URLSearchParams(r.query)}`.toLowerCase().includes(f))
      .map(recordRow))
  }
  filterBox.oninput = () => { filter = filterBox.value; fill() }
  fill()
  parts.push(filterBox, h('table', {}, tbody))
  const y = window.scrollY
  app.replaceChildren(...parts.filter((p): p is Node | string => p !== false))
  window.scrollTo(0, y)
}

render()

// Follow new captures while recording: at most once a second, and never while the user is typing.
let pending: ReturnType<typeof setTimeout> | undefined
const typing = () => {
  const el = document.activeElement
  return el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type === 'text')
}
const refresh = () => {
  if (pending) return
  pending = setTimeout(() => {
    pending = undefined
    if (typing()) refresh()
    else render()
  }, 1000)
}
// storage.onChanged works the same in Chrome, Edge and Firefox; the per-area event does not everywhere.
ext.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && 'session' in changes) refresh()
})
