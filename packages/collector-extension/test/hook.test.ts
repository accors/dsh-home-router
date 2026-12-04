// Runs the page hook against a stubbed page: same-origin XHR and fetch are reported, others are not,
// and what the page itself receives is unchanged.
import assert from 'node:assert/strict'
import { test } from 'node:test'

type Posted = { channel: string; req: Record<string, unknown>; blocked?: Record<string, unknown> }
const posted: Posted[] = []

class FakeXHR {
  status = 0
  responseType = ''
  responseText = ''
  private listeners: { type: string; fn: (e?: Event) => void }[] = []
  private headers: Record<string, string> = {}
  open(_method: string, _url: string) {}
  send(_body?: unknown) {
    // Simulates the router answering.
    this.status = 200
    this.headers = { 'content-type': 'text/xml' }
    this.responseText = '<r><ParaName>DevName</ParaName><ParaValue>x</ParaValue></r>'
    queueMicrotask(() => this.dispatchEvent(new Event('loadend')))
  }
  addEventListener(type: string, fn: (e?: Event) => void) { this.listeners.push({ type, fn }) }
  dispatchEvent(e: Event) { this.listeners.filter((l) => l.type === e.type).forEach((l) => l.fn(e)); return true }
  getResponseHeader(k: string) { return this.headers[k] ?? null }
}

const g = globalThis as Record<string, unknown>
g.window = globalThis
g.location = new URL('http://192.168.1.1/index.html#/home')
g.XMLHttpRequest = FakeXHR
g.ProgressEvent ??= class extends Event {}
g.postMessage = (data: Posted, origin: string) => {
  assert.equal(origin, 'http://192.168.1.1')
  posted.push(data)
}
g.fetch = async (input: RequestInfo | URL) => {
  const url = String(input instanceof Request ? input.url : input)
  return new Response(url.endsWith('.png') ? 'PNG' : '{"HostName":"pc"}', { headers: { 'content-type': url.endsWith('.png') ? 'image/png' : 'application/json' } })
}

// Forms, sendBeacon and WebSocket, as far as the hook uses them.
const capture: ((e: Event) => void)[] = []
g.addEventListener = (type: string, fn: (e: Event) => void, opt?: boolean) => {
  if (type === 'submit' && opt === true) capture.push(fn)
}
const sent: string[] = []
class FakeForm {
  attrs: Record<string, string>
  fields: [string, string][]
  constructor(attrs: Record<string, string>, fields: [string, string][]) {
    this.attrs = attrs
    this.fields = fields
  }
  getAttribute(k: string) { return this.attrs[k] ?? null }
  submit() { sent.push(`form ${this.attrs.action}`) }
}
g.HTMLFormElement = FakeForm
const RealFormData = FormData
g.FormData = class extends RealFormData {
  constructor(form?: FakeForm) {
    super()
    for (const [k, v] of form?.fields ?? []) this.append(k, v)
  }
}
class FakeNavigator {
  sendBeacon(url: string) { sent.push(`beacon ${url}`); return true }
}
g.Navigator = FakeNavigator
Object.defineProperty(g, 'navigator', { value: new FakeNavigator(), configurable: true })
g.WebSocket = class FakeWS { constructor(url: string) { sent.push(`ws ${url}`) } }

await import('../src/hook.ts')
await import(`../src/hook.ts?${'again'}`) // a second injection must not wrap twice

const settle = () => new Promise((r) => setTimeout(r, 10))

test('XHR: same-origin request reported with body and route; page still gets its response', async () => {
  posted.length = 0
  const x = new (g.XMLHttpRequest as typeof FakeXHR)()
  x.open('POST', '/?_type=vueData&_tag=lan&_=123')
  x.send(new URLSearchParams({ IF_ACTION: 'Apply', Name: 'pc' }))
  await settle()
  assert.equal(posted.length, 1)
  const req = posted[0].req
  assert.equal(posted[0].channel, 'dsh-home-router-collector')
  assert.equal(req.method, 'POST')
  assert.equal(req.url, 'http://192.168.1.1/?_type=vueData&_tag=lan&_=123')
  assert.equal(req.body, 'IF_ACTION=Apply&Name=pc')
  assert.equal(req.page, '#/home')
  assert.match(String(req.response), /DevName/)
  assert.match(x.responseText, /DevName/)
})

test('fetch: same-origin API reported, static files and other origins ignored', async () => {
  posted.length = 0
  const res = await fetch('/api/devices', { method: 'post', body: JSON.stringify({ a: 1 }) })
  assert.equal(await res.text(), '{"HostName":"pc"}', 'the page can still read the body')
  await fetch('/img/logo.png')
  await fetch('https://example.com/x')
  await fetch(new Request('http://192.168.1.1/api/wan'))
  await settle()
  assert.deepEqual(posted.map((p) => [p.req.method, p.req.url]), [
    ['POST', 'http://192.168.1.1/api/devices'],
    ['GET', 'http://192.168.1.1/api/wan'],
  ])
  assert.equal(posted[0].req.body, '{"a":1}')
  assert.equal(posted[0].req.response, '{"HostName":"pc"}')
})

test('write gate (auto-browse only): writes are not sent and are reported, reads pass', async () => {
  const w = globalThis as { __dshRouterGate?: boolean }
  posted.length = 0
  w.__dshRouterGate = true
  try {
    const x = new (g.XMLHttpRequest as typeof FakeXHR)()
    let failed = false
    x.addEventListener('error', () => { failed = true })
    x.open('POST', '/?_type=vueData&_tag=localnet_lan_info_lua')
    x.send('IF_ACTION=Apply&AliasName=pc')
    const ok = new (g.XMLHttpRequest as typeof FakeXHR)()
    ok.open('POST', '/?_type=vueData&_tag=localnet_lan_info_lua')
    ok.send('IF_ACTION=POLL')
    await assert.rejects(fetch('/cgi-bin/reboot', { method: 'POST' }))
    await settle()
    assert.ok(failed, 'the page sees a network error')
    assert.equal(x.status, 0, 'the write never reached the router')
    assert.equal(ok.status, 200, 'reads still go out')
    const blocked = posted.filter((p) => p.blocked).map((p) => p.blocked!)
    assert.deepEqual(blocked.map((b) => [b.method, b.reason]), [['POST', 'IF_ACTION=Apply'], ['POST', 'path /cgi-bin/reboot']])
  } finally {
    w.__dshRouterGate = false
  }
  posted.length = 0
  const x = new (g.XMLHttpRequest as typeof FakeXHR)()
  x.open('POST', '/?_type=vueData&_tag=lan')
  x.send('IF_ACTION=Apply')
  await settle()
  assert.equal(x.status, 200, 'without auto-browse nothing is blocked')
})

test('write gate: a frame created after auto-browse started follows its gated parent', async () => {
  const w = globalThis as { __dshRouterGate?: boolean; parent?: unknown }
  posted.length = 0
  w.__dshRouterGate = undefined
  w.parent = { __dshRouterGate: true, parent: undefined }
  try {
    await assert.rejects(fetch('/goform/delDevice?mac=1'))
    const x = new (g.XMLHttpRequest as typeof FakeXHR)()
    x.open('GET', '/cgi-bin/luci/;stok=x/api/xqnetwork/set_wifi?on=0')
    x.send()
    await settle()
    assert.equal(x.status, 0)
    assert.equal(posted.filter((p) => p.blocked).length, 2)
  } finally {
    delete w.parent
  }
})

test('write gate: forms, sendBeacon and WebSocket are gated too', async () => {
  const w = globalThis as { __dshRouterGate?: boolean }
  posted.length = 0
  sent.length = 0
  const submitEvent = (form: FakeForm) => {
    let prevented = false
    const e = { target: form, submitter: null, preventDefault: () => { prevented = true } } as unknown as Event
    for (const fn of capture) fn(e)
    return prevented
  }
  const write = new FakeForm({ method: 'post', action: '/goform/set' }, [['ssid', 'x']])
  const read = new FakeForm({ method: 'get', action: '/api/status' }, [['action', 'get']])
  const getWrite = new FakeForm({ action: '/api/status' }, [['cmd', 'reboot']])
  w.__dshRouterGate = true
  try {
    assert.equal(submitEvent(write), true, 'a write form submit is cancelled')
    assert.equal(submitEvent(read), false)
    assert.equal(submitEvent(getWrite), true, 'a GET form is judged by the query it would send')
    ;(write as unknown as HTMLFormElement).submit()
    ;(read as unknown as HTMLFormElement).submit()
    assert.equal(navigator.sendBeacon('/cgi-bin/reboot'), false)
    assert.equal(navigator.sendBeacon('/api/log', 'action=get'), true)
    assert.throws(() => new (g.WebSocket as new (u: string) => unknown)('ws://192.168.1.1/ws'), /blocked/)
    assert.deepEqual(sent, ['form /api/status', 'beacon /api/log'])
    assert.equal(posted.filter((p) => p.blocked).length, 5)
  } finally {
    w.__dshRouterGate = false
  }
  sent.length = 0
  ;(write as unknown as HTMLFormElement).submit()
  assert.equal(submitEvent(write), false)
  assert.equal(navigator.sendBeacon('/cgi-bin/reboot'), true)
  new (g.WebSocket as new (u: string) => unknown)('ws://192.168.1.1/ws')
  assert.deepEqual(sent, ['form /goform/set', 'beacon /cgi-bin/reboot', 'ws ws://192.168.1.1/ws'], 'without auto-browse nothing is blocked')
})
