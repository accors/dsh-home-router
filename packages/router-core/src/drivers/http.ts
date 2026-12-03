/** Small HTTP helpers shared by the JSON-speaking drivers (TP-Link, Xiaomi, Huawei, OpenWrt). */
import * as http from 'node:http'
import * as https from 'node:https'
import { RouterError } from '../errors.ts'
import type { DriverOptions, Json } from '../types.ts'

export interface HttpResponse {
  status: number
  body: string
  /** Set-Cookie headers, for drivers whose session is a cookie. */
  cookies: string[]
  /** Redirect target, when the router answered with one (older LuCI puts the session token in it). */
  location?: string
}

/** A router page is a few hundred KiB at most; anything far larger is not a page worth keeping in memory. */
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024

/**
 * Bounds one request: the socket timeout only measures silence, so a router that keeps trickling data gets
 * a deadline for the whole exchange (twice the timeout), and the body is cut off past MAX_RESPONSE_BYTES.
 * `done` gets the body once it has ended within both limits.
 */
export function bounded(req: http.ClientRequest, res: http.IncomingMessage, label: string, timeoutMs: number, done: (body: Buffer) => void): void {
  const deadline = setTimeout(() => req.destroy(new RouterError(`请求超时: ${label}`, 'ROUTER_NETWORK')), timeoutMs * 2)
  req.once('close', () => clearTimeout(deadline))
  const chunks: Buffer[] = []
  let size = 0
  res.on('data', (c: Buffer) => {
    size += c.length
    if (size > MAX_RESPONSE_BYTES) req.destroy(new RouterError(`响应超过 ${MAX_RESPONSE_BYTES >> 20} MiB，已中止: ${label}`, 'ROUTER_HTTP'))
    else chunks.push(c)
  })
  res.on('end', () => done(Buffer.concat(chunks)))
}

export function request(
  opts: DriverOptions,
  method: 'GET' | 'POST',
  url: URL,
  body?: { type: string; text: string },
  signal?: AbortSignal,
  extraHeaders: Record<string, string> = {},
): Promise<HttpResponse> {
  const headers: http.OutgoingHttpHeaders = { ...extraHeaders }
  if (body) {
    headers['content-type'] = body.type
    headers['content-length'] = Buffer.byteLength(body.text)
  }
  const isHttps = url.protocol === 'https:'
  const mod = isHttps ? https : http
  return new Promise((resolve, reject) => {
    const req = mod.request(
      url,
      {
        method,
        headers,
        signal,
        timeout: opts.timeoutMs ?? 15000,
        ...(isHttps && opts.insecure ? { rejectUnauthorized: false } : {}),
      },
      (res) => {
        bounded(req, res, url.pathname.replace(/stok=[^/]*/, 'stok=…'), opts.timeoutMs ?? 15000, (b) => resolve({
          status: res.statusCode ?? 0,
          body: b.toString('utf8'),
          cookies: res.headers['set-cookie'] ?? [],
          ...(res.headers.location ? { location: res.headers.location } : {}),
        }))
        res.on('error', reject)
      },
    )
    // The path only: it may carry a session token.
    req.on('timeout', () => req.destroy(new RouterError(`请求超时: ${url.pathname.replace(/stok=[^/]*/, 'stok=…')}`, 'ROUTER_NETWORK')))
    req.on('error', (err) => {
      if (err.name === 'AbortError' || err instanceof RouterError) reject(err)
      else reject(new RouterError(`连接路由器失败: ${err.message}`, 'ROUTER_NETWORK', { cause: err }))
    })
    req.end(body?.text)
  })
}

export function parseJson(r: HttpResponse, what: string): Record<string, Json> {
  try {
    const v = JSON.parse(r.body) as Json
    if (v && typeof v === 'object' && !Array.isArray(v)) return v
  } catch {
    // fall through
  }
  throw new RouterError(`${what} 返回了非 JSON 数据 (HTTP ${r.status})，可能不是这个品牌的管理界面`, 'ROUTER_HTTP')
}

/**
 * One request at a time, so concurrent tool calls never race a login; logs out after a quiet spell. The
 * quiet spell starts only when nothing is running or waiting, and the logout itself takes its turn in the
 * same queue, so it never lands in the middle of a read.
 */
export class Session {
  private queue: Promise<unknown> = Promise.resolve()
  private idleTimer: NodeJS.Timeout | undefined
  private pending = 0
  private readonly idleMs: number
  private readonly onIdle: () => Promise<void>

  constructor(idleMs: number | undefined, onIdle: () => Promise<void>) {
    this.idleMs = idleMs ?? 60000
    this.onIdle = onIdle
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn)
    this.queue = next.catch(() => undefined)
    return next
  }

  run<T>(fn: () => Promise<T>): Promise<T> {
    clearTimeout(this.idleTimer)
    this.pending++
    return this.enqueue(fn).finally(() => {
      if (--this.pending > 0 || this.idleMs <= 0) return
      this.idleTimer = setTimeout(() => {
        if (this.pending === 0) void this.onIdle()
      }, this.idleMs)
      this.idleTimer.unref()
    })
  }

  /** Runs the logout in turn after whatever is queued, and cancels the idle timer. */
  end(fn: () => Promise<void>): Promise<void> {
    this.stop()
    return this.enqueue(fn)
  }

  stop(): void {
    clearTimeout(this.idleTimer)
  }
}

export const isObj = (v: Json | undefined): v is Record<string, Json> => !!v && typeof v === 'object' && !Array.isArray(v)
export const str = (v: Json | undefined): string | undefined =>
  typeof v === 'string' ? (v.trim() || undefined) : typeof v === 'number' ? String(v) : undefined
export const num = (v: Json | undefined): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  return Number.isFinite(n) ? n : undefined
}
export const normMac = (s: string) => s.trim().toLowerCase().replace(/-/g, ':')
