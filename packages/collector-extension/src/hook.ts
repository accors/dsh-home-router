/**
 * Runs in the page's own JavaScript world. Wraps XMLHttpRequest and fetch, and posts every same-origin
 * API exchange to the relay content script. It changes nothing the page sees.
 */
import type { RawRequest } from '@dsh-home-router/sample-kit'
import { CHANNEL } from './channel.ts'

const w = window as typeof window & { __dshRouterHook?: boolean }
if (!w.__dshRouterHook) {
  w.__dshRouterHook = true
  const LIMIT = 512 * 1024
  const STATIC = /\.(m?js|css|png|jpe?g|gif|svg|ico|webp|woff2?|ttf|eot|map)$/i
  const textual = (ct: string) => !ct || /json|xml|text\//i.test(ct)
  const page = () => location.hash || location.pathname

  const target = (url: string): string | undefined => {
    try {
      const u = new URL(url, location.href)
      return u.origin === location.origin && !STATIC.test(u.pathname) ? u.href : undefined
    } catch {
      return undefined
    }
  }

  const bodyText = (b: unknown): string | undefined => {
    if (b == null) return undefined
    if (typeof b === 'string') return b
    if (b instanceof URLSearchParams) return b.toString()
    if (b instanceof FormData) {
      const p = new URLSearchParams()
      for (const [k, v] of b) p.append(k, typeof v === 'string' ? v : '<file>')
      return p.toString()
    }
    return '<binary>'
  }

  const post = (req: RawRequest, text: string | undefined) => {
    if (text !== undefined) {
      if (text.length > LIMIT) {
        req.response = text.slice(0, LIMIT)
        req.truncated = true
      } else req.response = text
    }
    window.postMessage({ channel: CHANNEL, req }, location.origin)
  }

  const proto = XMLHttpRequest.prototype
  const open = proto.open
  const send = proto.send
  type Tagged = XMLHttpRequest & { __dshRouter?: { method: string; url: string } }
  proto.open = function (this: Tagged, method: string, url: string | URL, ...rest: unknown[]) {
    this.__dshRouter = { method, url: String(url) }
    return (open as (...a: unknown[]) => void).call(this, method, url, ...rest)
  } as typeof proto.open
  proto.send = function (this: Tagged, body?: Document | XMLHttpRequestBodyInit | null) {
    const info = this.__dshRouter
    const href = info && target(info.url)
    if (info && href) {
      const t = Date.now()
      const pg = page()
      const reqBody = bodyText(body)
      this.addEventListener('loadend', () => {
        const ct = this.getResponseHeader('content-type') ?? ''
        let text: string | undefined
        if (textual(ct)) {
          if (this.responseType === '' || this.responseType === 'text') text = this.responseText
          else if (this.responseType === 'json') text = JSON.stringify(this.response)
        }
        post({ t, method: info.method, url: href, body: reqBody, status: this.status, contentType: ct, page: pg }, text)
      })
    }
    return send.call(this, body)
  }

  const nativeFetch = window.fetch
  window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
    const result = Reflect.apply(nativeFetch, window, [input, init]) as Promise<Response>
    try {
      const href = target(input instanceof Request ? input.url : String(input))
      if (href) {
        const t = Date.now()
        const pg = page()
        const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
        const reqBody = bodyText(init?.body)
        result.then(async (res) => {
          const ct = res.headers.get('content-type') ?? ''
          let text: string | undefined
          if (textual(ct)) text = await res.clone().text().catch(() => undefined)
          post({ t, method, url: href, body: reqBody, status: res.status, contentType: ct, page: pg }, text)
        }, () => {})
      }
    } catch {
      // never break the page
    }
    return result
  }
}
