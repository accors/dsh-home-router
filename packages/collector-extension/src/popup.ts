import { ext } from './api.ts'
import { confirmButton, h } from './dom.ts'
import { lang, t } from './i18n.ts'
import type { Message, Status } from './messages.ts'
import { originPattern } from './session.ts'

document.documentElement.lang = lang
const app = document.getElementById('app')!
const send = (m: Message) => ext.runtime.sendMessage(m) as Promise<Status>
const openPreview = () => ext.tabs.create({ url: ext.runtime.getURL('preview.html') }).then(() => window.close())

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
    const stop = h('button', { class: 'primary', textContent: t('stop') })
    stop.onclick = async () => { await send({ type: 'stop' }); await openPreview() }
    parts.push(h('div', { class: 'row' }, stop, h('button', { textContent: t('preview'), onclick: openPreview })))
    parts.push(h('div', { class: 'muted', textContent: t('hint') }))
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
      const granted = await ext.permissions.request({ origins: [originPattern(origin)] }).catch(() => false)
      if (!granted) return render(t('denied'))
      await send({ type: 'start', tabId, origin })
      await render()
// Keep the request count current while recording; idle states are left alone so buttons keep their state.
setInterval(async () => {
  if ((await send({ type: 'status' })).recording) render()
}, 1500)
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
// Keep the request count current while recording; idle states are left alone so buttons keep their state.
setInterval(async () => {
  if ((await send({ type: 'status' })).recording) render()
}, 1500)
