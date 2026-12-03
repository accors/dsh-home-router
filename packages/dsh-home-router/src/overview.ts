/**
 * Read-only data route for the router tab in dsh's right sidebar. dsh lets only the owner reach exact
 * routes (403 for anyone else). It shares the tools' session, so the panel and the agent use one login.
 */
import { RouterError, TOOLS, type Json, type RouterSession } from '@dsh-home-router/core'
import { OVERVIEW_PATH } from './client/ids.ts'
import type { Overview } from './client/overview.ts'


const tool = (name: string) => TOOLS.find((t) => t.name === name)!

export async function readOverview(session: RouterSession, signal?: AbortSignal): Promise<Overview> {
  try {
    // One after the other: routers often keep a single admin session, and the session queues anyway.
    const status = await tool('router_status').execute(session, {}, signal)
    const devices = await tool('router_devices').execute(session, {}, signal)
    return { ok: true, status, devices, at: Date.now() }
  } catch (err) {
    if (err instanceof RouterError) return { ok: false, code: err.code, message: err.message }
    throw err
  }
}

/** The part of dsh's Connection service this route needs. */
export interface ConnectionFetch {
  fetch: {
    register(route: {
      path: string
      methods: readonly ('GET' | 'HEAD' | 'POST')[]
      requestBody: 'buffered' | 'streaming'
      fetch: (request: Request) => Promise<Response>
    }): () => Promise<void>
  }
}

export function overviewRoute(session: RouterSession) {
  return {
    path: OVERVIEW_PATH,
    methods: ['GET'] as const,
    requestBody: 'buffered' as const,
    async fetch(request: Request): Promise<Response> {
      const body = await readOverview(session, request.signal)
      return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })
    },
  }
}
