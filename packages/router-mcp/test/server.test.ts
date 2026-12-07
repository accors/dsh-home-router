import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer as createHttp } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createSession, resolveSettings, TOOLS, type RouterSession } from '@dsh-home-router/core'
import { createServer } from '../src/server.ts'

/** A Xiaomi-looking router: detection, login and two reads. */
async function fakeRouter() {
  const seen: string[] = []
  const pages: Record<string, unknown> = {
    '/cgi-bin/luci/api/xqsystem/init_info': { code: 0, romversion: '1.0.64', hardware: 'RD03', newEncryptMode: 0 },
    '/cgi-bin/luci/api/xqsystem/login': { code: 0, token: 'tok' },
    '/cgi-bin/luci/;stok=tok/api/misystem/status': { code: 0, count: { online: 3 } },
    '/cgi-bin/luci/;stok=tok/api/xqnetwork/wan_info': { code: 0, info: { uptime: 50 } },
    '/cgi-bin/luci/;stok=tok/api/xqnetwork/wifi_detail_all': { code: 0, info: [{ ssid: 'home', status: '1', password: 'secret' }] },
  }
  const server = createHttp((req, res) => {
    seen.push(`${req.method} ${req.url}`)
    req.resume()
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0]!
      const body = pages[path]
      if (body === undefined) res.writeHead(404).end()
      else res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { url, seen, close: () => new Promise<void>((r) => server.close(() => r())) }
}

async function connect(envText: string, custom?: RouterSession) {
  const env = join(mkdtempSync(join(tmpdir(), 'router-mcp-')), '.env')
  writeFileSync(env, envText)
  const session = custom ?? createSession(() => resolveSettings({ envFile: env, idleLogoutMs: 0 }, undefined, {}))
  const server = createServer(session)
  const client = new Client({ name: 'test', version: '0' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), client.connect(b)])
  return { client, close: () => client.close() }
}

const text = (r: { content: unknown }) => ((r.content as { type: string; text: string }[])[0]!).text

test('lists every tool as read-only, with JSON Schema arguments', async () => {
  const { client, close } = await connect('')
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map((t) => t.name), TOOLS.map((t) => t.name))
  for (const t of tools) {
    assert.equal(t.annotations?.readOnlyHint, true, t.name)
    assert.equal(t.annotations?.openWorldHint, t.name === 'router_diagnose', t.name)
    assert.equal(t.inputSchema.type, 'object', t.name)
    assert.equal(t.outputSchema?.type, 'object', t.name)
  }
  const ports = tools.find((t) => t.name === 'router_ports')!
  assert.deepEqual(ports.outputSchema?.required, ['items'])
  const device = tools.find((t) => t.name === 'router_device')!
  assert.deepEqual(device.inputSchema.required, ['mac'])
  await close()
})

test('a call detects the brand, logs in once and returns the unified result', async () => {
  const r = await fakeRouter()
  const { client, close } = await connect(`ROUTER_URL=${r.url}\nROUTER_PASSWORD=pw\n`)
  const status = await client.callTool({ name: 'router_status', arguments: {} })
  assert.equal(status.isError, undefined)
  const expected = {
    wan_connected: true, online_devices: 3, driver: 'xiaomi', capabilities: ['info', 'status', 'devices', 'wan', 'wifi', 'topology'], experimental: true,
  }
  assert.deepEqual(JSON.parse(text(status)), expected)
  assert.deepEqual(status.structuredContent, expected)
  const wifi = JSON.parse(text(await client.callTool({ name: 'router_wifi', arguments: {} })))
  assert.deepEqual(wifi, { ssids: [{ ssid: 'home', enabled: true, id: '0' }] })
  assert.equal(r.seen.filter((s) => s.includes('xqsystem/login')).length, 1)
  await close()
  await r.close()
})

test('raw reads are masked and argument or router errors come back as tool errors', async () => {
  const r = await fakeRouter()
  const { client, close } = await connect(`ROUTER_URL=${r.url}\nROUTER_PASSWORD=pw\nROUTER_DRIVER=xiaomi\n`)
  const raw = JSON.parse(text(await client.callTool({ name: 'router_raw', arguments: { page: 'xqnetwork/wifi_detail_all' } })))
  assert.equal(raw.info[0].password, '***')

  const missing = await client.callTool({ name: 'router_device', arguments: {} })
  assert.equal(missing.isError, true)
  assert.match(text(missing), /缺少参数 mac/)

  const write = await client.callTool({ name: 'router_raw', arguments: { page: 'xqsystem/reboot' } })
  assert.equal(write.isError, true)
  assert.match(text(write), /\[ROUTER_CONFIG\].*只读/)

  const ports = await client.callTool({ name: 'router_ports', arguments: {} })
  assert.equal(ports.isError, true)
  assert.match(text(ports), /\[ROUTER_NOT_SUPPORTED\]/)
  await close()
  await r.close()
})

test('missing settings are reported to the model, not thrown', async () => {
  const { client, close } = await connect('')
  const r = await client.callTool({ name: 'router_status', arguments: {} })
  assert.equal(r.isError, true)
  assert.match(text(r), /\[ROUTER_CONFIG\].*ROUTER_URL/)
  await close()
})

test('an unexpected error reports its name only and logs the details locally', async (t) => {
  const logged: unknown[] = []
  t.mock.method(console, 'error', (...a: unknown[]) => logged.push(...a))
  const broken: RouterSession = {
    resolve: async () => { throw new TypeError('detail from 192.168.1.1') },
    settings: async () => { throw new Error('unused') },
    close: () => {},
  }
  const { client, close } = await connect('', broken)
  const r = await client.callTool({ name: 'router_status', arguments: {} })
  assert.equal(r.isError, true)
  assert.match(text(r), /^\[INTERNAL\].*TypeError/)
  assert.doesNotMatch(text(r), /192\.168/)
  assert.ok(logged.some((x) => x instanceof TypeError))
  await close()
})

test('a list or other non-object result is given as items in structuredContent', async () => {
  const ports = [{ name: 'LAN1', speed_mbps: 2500 }, { name: 'LAN2', speed_mbps: 100 }]
  const stub: { raw: unknown } = { raw: null }
  const session = {
    resolve: async () => ({ def: { id: 'stub' }, driver: { ports: async () => ports, raw: async () => stub.raw } }),
    settings: async () => { throw new Error('unused') },
    close: () => {},
  } as unknown as RouterSession
  const { client, close } = await connect('', session)
  const r = await client.callTool({ name: 'router_ports', arguments: {} })
  assert.equal(r.isError, undefined)
  assert.deepEqual(r.structuredContent, { items: ports })
  assert.deepEqual(JSON.parse(text(r)), ports)

  // router_raw declares an object, but a raw page can be a list (Huawei system/HostInfo) or null.
  for (const page of [[{ MACAddress: 'x' }], null]) {
    stub.raw = page
    const raw = await client.callTool({ name: 'router_raw', arguments: { page: 'system/HostInfo' } })
    assert.equal(raw.isError, undefined)
    assert.deepEqual(raw.structuredContent, { items: page })
  }
  await close()
})
