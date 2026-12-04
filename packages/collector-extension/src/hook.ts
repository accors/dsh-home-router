/**
 * Runs in the page's own JavaScript world. Wraps XMLHttpRequest and fetch, and posts every same-origin
 * API exchange to the relay content script. It changes nothing the page sees, except while auto-browse runs:
 * then requests that may change settings are not sent, whether by XHR, fetch, a form, sendBeacon or a
 * WebSocket. The background also blocks them at the network layer, which catches what this hook cannot see.
 */
import { isWriteRequest, type RawRequest } from '@dsh-home-router/sample-kit'
import { CHANNEL } from './channel.ts'

/** __dshRouterGate is switched on by the extension only while it browses automatically. */
const w = window as typeof window & { __dshRouterHook?: boolean; __dshRouterGate?: boolean }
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

  /**
   * The gate is switched on in the frames that exist when auto-browse starts. A frame the page creates or
   * reloads later starts without the flag, so it follows its same-origin parents: one of them gated means
   * this frame is gated too.
   */
  const gateOn = (): boolean => {
    let f: Window = window
    for (let i = 0; i < 16; i++) {
      try {
        if ((f as typeof w).__dshRouterGate) return true
      } catch {
        return false // a cross-origin parent: not the router's page
      }
      if (!f.parent || f.parent === f) return false
      f = f.parent
    }
    return false
  }
  /** While the gate is on, returns why a request must not be sent. */
  const gateReason = (method: string, url: string, body: string | undefined): string | undefined => {
    if (!gateOn()) return undefined
    try {
      return isWriteRequest(method, new URL(url, location.href).href, body)
    } catch {
      return 'could not inspect the request' // fail closed
    }
  }
  const reportBlocked = (method: string, url: string, reason: string) =>
    window.postMessage({ channel: CHANNEL, blocked: { method, url: new URL(url, location.href).href, reason } }, location.origin)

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
    const blockedFor = info && gateReason(info.method, info.url, bodyText(body))
    if (info && blockedFor) {
      reportBlocked(info.method, info.url, blockedFor)
      // Fail the request the way a network error would, so the page's own error handling runs.
      queueMicrotask(() => {
        this.dispatchEvent(new ProgressEvent('error'))
        this.dispatchEvent(new ProgressEvent('loadend'))
      })
      return
    }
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

  // Forms: a submit event (a button, requestSubmit) and form.submit(), which fires no event.
  const formReason = (form: HTMLFormElement, submitter?: HTMLElement | null): string | undefined => {
    if (!gateOn()) return undefined
    try {
      const method = (submitter?.getAttribute('formmethod') || form.getAttribute('method') || 'get').toUpperCase()
      if (method === 'DIALOG') return undefined // closes a dialog, sends nothing
      const url = new URL(submitter?.getAttribute('formaction') || form.getAttribute('action') || location.href, location.href)
      const data = new FormData(form)
      if (method !== 'POST') {
        url.search = ''
        for (const [k, v] of data) url.searchParams.append(k, typeof v === 'string' ? v : '<file>')
        return gateReason(method, url.href, undefined)
      }
      return gateReason(method, url.href, bodyText(data))
    } catch {
      return 'could not inspect the form' // fail closed
    }
  }
  const formURL = (form: HTMLFormElement) => form.getAttribute('action') || location.href
  if (typeof HTMLFormElement !== 'undefined') {
    window.addEventListener('submit', (e) => {
      const form = e.target as HTMLFormElement
      const why = formReason(form, (e as SubmitEvent).submitter)
      if (!why) return
      e.preventDefault()
      reportBlocked((form.getAttribute('method') || 'GET').toUpperCase(), formURL(form), why)
    }, true)
    const submit = HTMLFormElement.prototype.submit
    HTMLFormElement.prototype.submit = function (this: HTMLFormElement) {
      const why = formReason(this)
      if (why) return reportBlocked((this.getAttribute('method') || 'GET').toUpperCase(), formURL(this), why)
      return submit.call(this)
    }
  }

  // sendBeacon reports false when the browser does not queue the data, which is what the page sees here.
  if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    const beacon = Navigator.prototype.sendBeacon
    Navigator.prototype.sendBeacon = function (this: Navigator, url: string | URL, data?: BodyInit | null) {
      const why = gateReason('POST', String(url), data == null ? undefined : bodyText(data))
      if (why) {
        reportBlocked('POST', String(url), why)
        return false
      }
      return beacon.call(this, url, data)
    }
  }

  // A WebSocket can carry anything once open, so none is opened while the gate is on.
  if (typeof WebSocket === 'function') {
    window.WebSocket = new Proxy(WebSocket, {
      construct(t, args, newTarget) {
        if (gateOn()) {
          reportBlocked('WEBSOCKET', String(args[0]), 'WebSocket while auto-browsing')
          throw new DOMException('WebSocket blocked while auto-browsing', 'SecurityError')
        }
        return Reflect.construct(t, args, newTarget)
      },
    })
  }

  const nativeFetch = window.fetch
  window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
    try {
      const url = input instanceof Request ? input.url : String(input)
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
      const body = init?.body !== undefined ? bodyText(init.body) : input instanceof Request && input.body ? '<binary>' : undefined
      const why = gateReason(method, url, body)
      if (why) {
        reportBlocked(method, url, why)
        return Promise.reject(new TypeError('Failed to fetch'))
      }
    } catch {
      // Could not tell what this request is: while gated, do not send it.
      if (gateOn()) return Promise.reject(new TypeError('Failed to fetch'))
    }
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
