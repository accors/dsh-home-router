/**
 * Background (service worker in Chrome/Edge, event page in Firefox). Holds the session, redacts every
 * captured request before storing it, and registers the recording scripts for the one granted origin.
 * It also reads the admin page's own scripts into a static catalog and drives auto-browse.
 * State lives in storage.session because the worker can be stopped at any time.
 */
import { buildCatalog, CATEGORIES, coverageOf, planRoutes, Redactor, scanRoutes, type ScriptFile } from '@dsh-home-router/sample-kit'
import { ext } from './api.ts'
import { CHANNEL } from './channel.ts'
import type { Message, Status } from './messages.ts'
import { addRecord, newSession, originPattern, type AutoBrowse, type Session } from './session.ts'

const SESSION = 'session'
const PENDING = 'pending'
const SCRIPT_IDS = ['dsh-router-relay', 'dsh-router-hook']
/** Per page: wait at least MIN, then until the page has been quiet for QUIET, at most MAX. */
const DWELL = { min: 2000, quiet: 1000, max: 6000 }

const load = async (): Promise<Session | undefined> => (await ext.storage.session.get(SESSION))[SESSION] as Session | undefined
const save = (s: Session) => ext.storage.session.set({ [SESSION]: s })

// Messages arrive concurrently; every read-modify-write of the session goes through this queue.
let queue: Promise<unknown> = Promise.resolve()
const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  const run = queue.then(fn, fn)
  queue = run.catch(() => {})
  return run
}

async function unregister() {
  await ext.scripting.unregisterContentScripts({ ids: SCRIPT_IDS }).catch(() => {})
}

// ---- injected functions: they run in the tab, so they must not use anything from this module ----

function setGate(on: boolean) {
  ;(window as unknown as { __dshRouterGate?: boolean }).__dshRouterGate = on
}

function requestAutoStop() {
  ;(globalThis as { __dshRouterAutoStop?: boolean }).__dshRouterAutoStop = true
}

function readScripts() {
  const scripts = [...document.scripts]
  return {
    href: location.href,
    srcs: scripts.map((s) => s.src).filter(Boolean),
    inline: scripts.filter((s) => !s.src).map((s) => s.textContent ?? '').join('\n;\n').slice(0, 4_000_000),
  }
}

/** Runs in the tab's isolated world: changes the route only (never clicks), page by page. */
async function autoBrowse(paths: string[], channel: string, dwell: { min: number; quiet: number; max: number }) {
  const g = globalThis as { __dshRouterAutoStop?: boolean; browser?: typeof chrome; chrome?: typeof chrome }
  const api = (g.browser ?? g.chrome)!
  g.__dshRouterAutoStop = false
  let last = Date.now()
  const onMessage = (e: MessageEvent) => {
    if (e.source === window && e.data?.channel === channel) last = Date.now()
  }
  window.addEventListener('message', onMessage)
  const hashMode = location.hash.startsWith('#/')
  const original = location.href
  const go = (path: string) => {
    if (hashMode) location.hash = `#${path}`
    else {
      history.pushState(null, '', path)
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
    }
  }
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  try {
    for (let i = 0; i < paths.length && !g.__dshRouterAutoStop; i++) {
      await api.runtime.sendMessage({ type: 'auto-progress', index: i }).catch(() => {})
      go(paths[i])
      const start = Date.now()
      last = start
      while (!g.__dshRouterAutoStop) {
        await sleep(250)
        const now = Date.now()
        if (now - start >= dwell.max || (now - start >= dwell.min && now - last >= dwell.quiet)) break
      }
    }
  } finally {
    window.removeEventListener('message', onMessage)
    if (location.href !== original) {
      if (hashMode) location.hash = new URL(original).hash
      else {
        history.pushState(null, '', original)
        window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
      }
    }
    await api.runtime.sendMessage({ type: 'auto-done' }).catch(() => {})
  }
}

// ---- recording ----

async function start(tabId: number, origin: string) {
  const current = await load()
  if (current?.recording && current.origin === origin) return
  if (current?.recording) await stop()
  await ext.storage.session.remove(PENDING)
  const pattern = originPattern(origin)
  await unregister()
  await ext.scripting.registerContentScripts([
    { id: SCRIPT_IDS[0], js: ['relay.js'], matches: [pattern], runAt: 'document_start', allFrames: true, persistAcrossSessions: false },
    { id: SCRIPT_IDS[1], js: ['hook.js'], matches: [pattern], runAt: 'document_start', allFrames: true, persistAcrossSessions: false, world: 'MAIN' },
  ])
  const s = newSession(origin, new Redactor().state(), Date.now(), tabId)
  await save(s)
  // The open page: hook it now so the user need not reload. Requests made before this point are missed.
  await ext.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['relay.js'] }).catch(() => {})
  await ext.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['hook.js'], world: 'MAIN' }).catch(() => {})
  void collectCatalog(tabId, origin, s.startedAt)
}

async function stop() {
  await unregister()
  const s = await load()
  if (!s?.recording) return
  if (s.auto?.running) await endAuto(s, 'user')
  s.recording = false
  s.stoppedAt = Date.now()
  await save(s)
  // Give the site permission back; the next recording asks again.
  await ext.permissions.remove({ origins: [originPattern(s.origin)] }).catch(() => {})
}

async function capture(req: Message & { type: 'capture' }, sender: chrome.runtime.MessageSender) {
  const s = await load()
  if (!s?.recording || !sender.url) return
  if (new URL(sender.url).origin !== s.origin) return
  const r = new Redactor(s.redactor)
  const rec = r.record(req.req, s.startedAt, s.origin)
  s.redactor = r.state()
  if (addRecord(s, rec)) for (const c of coverageOf(rec)) if (!s.coverage.includes(c)) s.coverage.push(c)
  // Everything needed is there: no reason to keep opening pages.
  if (s.auto?.running && CATEGORIES.every((c) => s.coverage.includes(c))) {
    s.auto.stoppedBy = 'covered'
    await ext.scripting.executeScript({ target: { tabId: s.tabId }, func: requestAutoStop }).catch(() => {})
  }
  await save(s)
}

async function blocked(msg: Message & { type: 'blocked' }, sender: chrome.runtime.MessageSender) {
  const s = await load()
  if (!s?.recording || !sender.url || new URL(sender.url).origin !== s.origin) return
  const r = new Redactor(s.redactor)
  const u = new URL(msg.req.url, s.origin)
  const query = Object.fromEntries([...u.searchParams].map(([k, v]) => [k, r.scrubValue(k, v)]))
  s.redactor = r.state()
  if (s.blocked.length < 200) s.blocked.push({ method: msg.req.method.toUpperCase(), path: r.scrubText(u.pathname), query, reason: r.scrubText(msg.req.reason) })
  await save(s)
}

// ---- static catalog ----

async function collectCatalog(tabId: number, origin: string, startedAt: number) {
  let result: Pick<Session, 'catalogStatus' | 'catalog' | 'plan'> = { catalogStatus: 'none' }
  try {
    const [res] = await ext.scripting.executeScript({ target: { tabId }, func: readScripts })
    const page = res?.result as ReturnType<typeof readScripts> | undefined
    const sameOrigin = (u: string) => {
      try {
        return new URL(u).origin === origin
      } catch {
        return false
      }
    }
    const fetchText = async (url: string): Promise<ScriptFile | undefined> => {
      try {
        const r = await fetch(url)
        if (!r.ok) return undefined
        const text = await r.text()
        return text.length <= 12_000_000 ? { url, text } : undefined
      } catch {
        return undefined
      }
    }
    if (page) {
      const fetched = await Promise.all(page.srcs.filter(sameOrigin).slice(0, 20).map(fetchText))
      const main = [{ url: page.href, text: page.inline }, ...fetched.filter((f): f is ScriptFile => !!f)]
      const routes = scanRoutes(main)
      if (routes.length) {
        const urls = [...new Set(routes.flatMap((r) => r.refs))].filter(sameOrigin).slice(0, 100)
        const chunks = (await Promise.all(urls.map(fetchText))).filter((f): f is ScriptFile => !!f)
        const catalog = buildCatalog(routes, main, chunks)
        const plan = planRoutes(catalog)
        if (plan.length) result = { catalogStatus: 'ready', catalog, plan }
      }
    }
  } catch {
    // no catalog: manual recording still works
  }
  await serial(async () => {
    const s = await load()
    if (s?.origin !== origin || s.startedAt !== startedAt) return
    Object.assign(s, result)
    await save(s)
  })
}

// ---- auto-browse ----

async function startAuto(paths: string[]) {
  const s = await load()
  if (!s?.recording || s.auto?.running || s.catalogStatus !== 'ready') return
  // Only pages the catalog proposed may be opened.
  const allowed = new Set(s.plan?.map((p) => p.path))
  const chosen = paths.filter((p) => allowed.has(p))
  if (!chosen.length) return
  await ext.scripting.executeScript({ target: { tabId: s.tabId, allFrames: true }, func: setGate, args: [true], world: 'MAIN' })
  s.auto = { running: true, paths: chosen, index: 0, startedAt: Date.now() }
  await save(s)
  // Not awaited: the tab reports progress and completion by message.
  ext.scripting.executeScript({ target: { tabId: s.tabId }, func: autoBrowse, args: [chosen, CHANNEL, DWELL] }).catch(() => {
    void serial(async () => {
      const cur = await load()
      if (cur?.auto?.running) {
        await endAuto(cur, 'done')
        await save(cur)
      }
    })
  })
}

/** Turns the gate off and marks auto-browse finished; the caller saves. */
async function endAuto(s: Session, why: NonNullable<AutoBrowse['stoppedBy']>) {
  if (!s.auto) return
  await ext.scripting.executeScript({ target: { tabId: s.tabId }, func: requestAutoStop }).catch(() => {})
  await ext.scripting.executeScript({ target: { tabId: s.tabId, allFrames: true }, func: setGate, args: [false], world: 'MAIN' }).catch(() => {})
  s.auto.running = false
  s.auto.stoppedBy ??= why
}

async function status(): Promise<Status> {
  const s = await load()
  if (!s) return { recording: false, requests: 0, bytes: 0, dropped: 0, coverage: [], blocked: 0 }
  const a = s.auto
  // The tab may have been closed or navigated away mid-run: never leave the gate on forever.
  if (a?.running && Date.now() - a.startedAt > a.paths.length * (DWELL.max + 2000) + 15000) {
    await serial(async () => {
      const cur = await load()
      if (cur?.auto?.running) {
        await endAuto(cur, 'timeout')
        await save(cur)
      }
    })
    return status()
  }
  return {
    origin: s.origin, recording: s.recording, startedAt: s.startedAt, stoppedAt: s.stoppedAt,
    requests: s.records.length, bytes: s.bytes, dropped: s.dropped, coverage: s.coverage,
    catalogStatus: s.catalogStatus, plan: s.plan, auto: s.auto, blocked: s.blocked.length,
  }
}

async function handle(msg: Message, sender: chrome.runtime.MessageSender): Promise<unknown> {
  // Only the extension's own pages may control recording; content scripts may only report.
  const fromExtension = sender.id === ext.runtime.id && !sender.tab
  const fromRecordedTab = async () => {
    const s = await load()
    return s && sender.tab?.id === s.tabId ? s : undefined
  }
  switch (msg.type) {
    case 'capture':
      return serial(() => capture(msg, sender))
    case 'blocked':
      return serial(() => blocked(msg, sender))
    case 'status':
      return status()
    case 'arm':
      if (fromExtension) await ext.storage.session.set({ [PENDING]: { tabId: msg.tabId, origin: msg.origin } })
      return
    case 'start':
      if (fromExtension) await serial(() => start(msg.tabId, msg.origin))
      return status()
    case 'stop':
      if (fromExtension) await serial(stop)
      return status()
    case 'clear':
      if (fromExtension) await serial(async () => {
        const s = await load()
        if (!s?.recording) await ext.storage.session.remove(SESSION)
      })
      return status()
    case 'auto-start':
      if (fromExtension) await serial(() => startAuto(msg.paths))
      return status()
    case 'auto-stop':
      if (fromExtension) await serial(async () => {
        const s = await load()
        if (s?.auto?.running) {
          await endAuto(s, 'user')
          await save(s)
        }
      })
      return status()
    case 'auto-progress':
      return serial(async () => {
        const s = await fromRecordedTab()
        if (s?.auto?.running) {
          s.auto.index = msg.index
          await save(s)
        }
      })
    case 'auto-done':
      return serial(async () => {
        const s = await fromRecordedTab()
        if (s?.auto?.running) {
          await endAuto(s, 'done')
          await save(s)
        }
      })
  }
}

ext.runtime.onMessage.addListener((msg: Message, sender, sendResponse) => {
  handle(msg, sender).then(sendResponse, (e: unknown) => sendResponse({ error: String(e) }))
  return true
})

// Firefox may close the popup while the permission prompt is open; finish what the popup started.
ext.permissions.onAdded.addListener(async (p) => {
  const pending = (await ext.storage.session.get(PENDING))[PENDING] as { tabId: number; origin: string } | undefined
  if (pending && p.origins?.includes(originPattern(pending.origin))) await serial(() => start(pending.tabId, pending.origin))
})
