/** Fetches the router tab's data from the host half's owner-only route. */
import type { Json } from '@dsh-home-router/core/types'
import { OVERVIEW_PATH } from './ids.ts'

/** What the tab shows: the status and the online devices, or why they could not be read. */
export type Overview =
  | { ok: true; status: Json; devices: Json; at: number }
  | { ok: false; code: string; message: string }

/** The desktop shell runs the host elsewhere and hands the page its own fetch; the served web app has none. */
interface PageTransport {
  __DSH_TRANSPORT__?: { fetch?: (input: string | URL, init: RequestInit) => Promise<Response> }
}

export async function fetchOverview(signal: AbortSignal): Promise<Overview> {
  // Relative to the document, so a path-prefixing proxy keeps working.
  const url = new URL(OVERVIEW_PATH.slice(1), document.baseURI).href
  const init: RequestInit = { headers: { accept: 'application/json' }, signal }
  const carrier = (globalThis as PageTransport).__DSH_TRANSPORT__?.fetch
  const res = carrier ? await carrier(url, init) : await fetch(url, init)
  if (!res.ok) return { ok: false, code: `HTTP_${res.status}`, message: res.status === 404 ? 'plugin host half is not running' : await res.text() }
  return (await res.json()) as Overview
}
