import { CATEGORIES } from '@dsh-home-router/sample-kit'
import { ext } from './api.ts'
import { confirmButton, h } from './dom.ts'
import { catLabel, lang, t } from './i18n.ts'
import type { Message, Status } from './messages.ts'
import { originPattern } from './session.ts'

document.documentElement.lang = lang
const app = document.getElementById('app')!
const send = (m: Message) => ext.runtime.sendMessage(m) as Promise<Status>
const openPreview = () => ext.tabs.create({ url: ext.runtime.getURL('preview.html') }).then(() => window.close())

/** The user's choices in the auto-browse section; kept across the periodic redraws. */
const picked = new Map<string, boolean>()
let expand = false

function checklist(st: Status): Node[] {
  const items = CATEGORIES.map((c) => h('span', { class: st.coverage.includes(c) ? '' : 'muted' }, st.coverage.includes(c) ? '✓ ' : '○ ', catLabel(c)))
  const out: Node[] = [h('div', { class: 'row' }, h('strong', { textContent: `${t('progress')}:` }), ...items)]
  if (CATEGORIES.every((c) => st.coverage.includes(c))) out.push(h('div', { textContent: t('enough') }))
  return out
}

function autoSection(st: Status): Node[] {
  const out: Node[] = [h('strong', { textContent: t('autoTitle') })]
  const a = st.auto
  if (a?.running) {
    out.push(h('div', { textContent: t('autoRunning', { i: a.index + 1, n: a.paths.length, p: a.paths[a.index] ?? '' }) }))
    out.push(h('button', { textContent: t('autoStop'), onclick: () => send({ type: 'auto-stop' }).then(() => render()) }))
    return out
  }
  if (a?.stoppedBy) {
    const why = { done: t('whyDone'), covered: t('whyCovered'), user: t('whyUser'), timeout: t('whyTimeout'), noGate: t('whyNoGate') }[a.stoppedBy]
    out.push(h('div', { class: 'muted', textContent: t('autoEnded', { why }) }))
    if (st.blocked) out.push(h('div', { class: 'muted', textContent: t('autoBlocked', { n: st.blocked }) }))
    if (!st.requests) out.push(h('div', { textContent: t('autoNoData') }))
    const missing = CATEGORIES.filter((c) => !st.coverage.includes(c))
    if (st.requests && missing.length && a.stoppedBy !== 'user') out.push(h('div', { textContent: t('autoMissing', { c: missing.map(catLabel).join('、') }) }))
  }
  if (st.catalogStatus === 'pending') return [...out, h('div', { class: 'muted', textContent: t('autoPending') })]
  if (st.catalogStatus !== 'ready' || !st.plan?.length) return [...out, h('div', { class: 'muted', textContent: t('autoNone') })]
  for (const p of st.plan) if (!picked.has(p.path)) picked.set(p.path, p.selected)
  const list = h('div', { class: 'pages' })
  for (const p of st.plan) {
    const box = h('input', { type: 'checkbox', checked: picked.get(p.path) })
    box.onchange = () => picked.set(p.path, box.checked)
    list.append(h('label', {}, box, ' ', h('code', { textContent: p.path }), p.categories.length ? h('span', { class: 'muted', textContent: ` ${p.categories.map(catLabel).join('、')}` }) : ''))
  }
  const expandBox = h('input', { type: 'checkbox', checked: expand })
  expandBox.onchange = () => { expand = expandBox.checked }
  const go = h('button', { class: 'primary', textContent: t('autoStart') })
  go.onclick = async () => {
    const paths = st.plan!.filter((p) => picked.get(p.path)).map((p) => p.path)
    if (paths.length) await send({ type: 'auto-start', paths, expand })
    await render()
  }
  out.push(list, h('label', { class: 'muted' }, expandBox, ' ', t('autoExpand')), go, h('div', { class: 'muted', textContent: t('autoHint') }))
  return out
}

async function render(note?: string) {
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true })
  const st = await send({ type: 'status' })
  const origin = tab?.url && /^https?:/.test(tab.url) ? new URL(tab.url).origin : undefined
  const parts: (Node | string)[] = [h('h1', { textContent: t('title') })]

  if (st.recording) {
    parts.push(h('div', {}, h('span', { class: 'dot' }), t('recording'), ' · ', h('code', { textContent: st.origin! })))
    if (origin !== st.origin) parts.push(h('div', { class: 'muted', textContent: t('otherSite', { o: st.origin! }) }))
    parts.push(h('div', { textContent: t('requests', { n: st.requests }) }))
    if (st.dropped) parts.push(h('div', { class: 'muted', textContent: t('full', { n: st.dropped }) }))
    parts.push(...checklist(st))
    const stop = h('button', { class: 'primary', textContent: t('stop') })
    stop.onclick = async () => { await send({ type: 'stop' }); await openPreview() }
    parts.push(h('div', { class: 'row' }, stop, h('button', { textContent: t('preview'), onclick: openPreview })))
    parts.push(h('div', { class: 'box' }, ...autoSection(st)))
  } else if (!origin || tab.id === undefined) {
    parts.push(h('div', { textContent: t('notWeb') }))
    if (st.requests) parts.push(h('button', { textContent: t('preview'), onclick: openPreview }))
  } else {
    const tabId = tab.id
    parts.push(h('div', {}, t('site'), ': ', h('code', { textContent: origin })))
    const begin = async () => {
      startBtn.disabled = true
      startBtn.textContent = t('starting')
      await send({ type: 'arm', tabId, origin })
      // Firefox asks for this one origin; Chromium already has it from the activeTab grant of this click.
      if (ext.runtime.getManifest().optional_host_permissions?.length) {
        const granted = await ext.permissions.request({ origins: [originPattern(origin)] }).catch(() => false)
        if (!granted) return render(t('denied'))
      }
      await send({ type: 'start', tabId, origin })
      await render()
    }
    const startBtn = st.requests
      ? confirmButton(t('newRec'), t('discardConfirm'), begin, 'primary')
      : h('button', { class: 'primary', textContent: t('start'), onclick: begin })
    const row = h('div', { class: 'row' }, startBtn)
    if (st.requests) {
      parts.push(h('div', { class: 'muted', textContent: `${t('stopped')} · ${t('requests', { n: st.requests })}` }))
      row.append(h('button', { textContent: t('preview'), onclick: openPreview }))
    }
    parts.push(row, h('div', { class: 'muted', textContent: t('hint') }))
  }
  if (note) parts.push(h('div', { class: 'muted', textContent: note }))
  app.replaceChildren(...parts)
}

render()
// Keep counts and progress current while recording; idle states are left alone so buttons keep their state.
setInterval(async () => {
  if ((await send({ type: 'status' })).recording) render()
}, 1500)
