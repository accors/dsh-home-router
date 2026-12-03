/**
 * Background (service worker in Chrome/Edge, event page in Firefox). Holds the session, redacts every
 * captured request before storing it, and registers the recording scripts for the one granted origin.
 * State lives in storage.session because the worker can be stopped at any time.
 */
import { Redactor } from '@dsh-home-router/sample-kit'
import { ext } from './api.ts'
import type { Message, Status } from './messages.ts'
import { addRecord, newSession, originPattern, type Session } from './session.ts'

const SESSION = 'session'
const PENDING = 'pending'
const SCRIPT_IDS = ['dsh-router-relay', 'dsh-router-hook']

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
  await save(newSession(origin, new Redactor().state()))
  // The open page: hook it now so the user need not reload. Requests made before this point are missed.
  await ext.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['relay.js'] }).catch(() => {})
  await ext.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['hook.js'], world: 'MAIN' }).catch(() => {})
}

async function stop() {
  await unregister()
  const s = await load()
  if (!s?.recording) return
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
  addRecord(s, rec)
  await save(s)
}

async function status(): Promise<Status> {
  const s = await load()
  return s
    ? { origin: s.origin, recording: s.recording, startedAt: s.startedAt, stoppedAt: s.stoppedAt, requests: s.records.length, bytes: s.bytes, dropped: s.dropped }
    : { recording: false, requests: 0, bytes: 0, dropped: 0 }
}

async function handle(msg: Message, sender: chrome.runtime.MessageSender): Promise<unknown> {
  // Only the extension's own pages may control recording; content scripts may only report captures.
  const fromExtension = sender.id === ext.runtime.id && !sender.tab
  switch (msg.type) {
    case 'capture':
      return serial(() => capture(msg, sender))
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
