/** The one recording session the extension keeps, in storage.session (memory only). Browser-independent. */
import type { CapturedRequest, Catalog, Category, PlannedRoute, RedactorState } from '@dsh-home-router/sample-kit'

export interface AutoBrowse {
  running: boolean
  paths: string[]
  /** Index of the page being shown. */
  index: number
  startedAt: number
  /** Panels and tabs are opened too. */
  expand: boolean
  /** noGate: the network-layer write gate could not be set up, so nothing was opened. */
  stoppedBy?: 'done' | 'covered' | 'user' | 'timeout' | 'noGate'
}

/** A request the write gate kept from being sent, already redacted. */
export interface Blocked {
  method: string
  path: string
  query: Record<string, string>
  reason: string
}

export interface Session {
  origin: string
  /** The tab recording started in; auto-browse runs there. */
  tabId: number
  startedAt: number
  stoppedAt?: number
  recording: boolean
  /** Holds the originals behind the pseudonyms: never leaves the browser. */
  redactor: RedactorState
  records: CapturedRequest[]
  /** Serialised size of records. */
  bytes: number
  /** Requests dropped because the session was full. */
  dropped: number
  coverage: Category[]
  catalogStatus: 'pending' | 'ready' | 'none'
  catalog?: Catalog
  plan?: PlannedRoute[]
  auto?: AutoBrowse
  blocked: Blocked[]
}

/** storage.session holds 10 MB in Chrome; leave room for the redactor maps. */
export const MAX_BYTES = 7 * 1024 * 1024
/** Polling endpoints repeat; keep the latest few of each. */
export const KEEP_PER_ENDPOINT = 3

export const newSession = (origin: string, redactor: RedactorState, now = Date.now(), tabId = -1): Session => ({
  origin, tabId, startedAt: now, recording: true, redactor, records: [], bytes: 0, dropped: 0,
  coverage: [], catalogStatus: 'pending', blocked: [],
})

const endpointKey = (r: CapturedRequest) =>
  `${r.method} ${r.path}?${Object.keys(r.query).sort().map((k) => `${k}=${r.query[k]}`).join('&')}`

const sizeOf = (r: CapturedRequest) => JSON.stringify(r).length

/** Adds a record in place; returns false when it was dropped because the session is full. */
export function addRecord(s: Session, rec: CapturedRequest): boolean {
  const key = endpointKey(rec)
  const same = s.records.filter((r) => endpointKey(r) === key)
  if (same.length >= KEEP_PER_ENDPOINT) {
    const oldest = same[0]
    s.records.splice(s.records.indexOf(oldest), 1)
    s.bytes -= sizeOf(oldest)
  }
  const size = sizeOf(rec)
  if (s.bytes + size > MAX_BYTES) {
    s.dropped++
    return false
  }
  s.records.push(rec)
  s.bytes += size
  return true
}

/**
 * The match pattern for an origin. Match patterns cannot carry a port in Firefox,
 * and a pattern without one matches every port, so the port is left out.
 */
export function originPattern(origin: string): string {
  const u = new URL(origin)
  return `${u.protocol}//${u.hostname}/*`
}
