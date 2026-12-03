import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { detectDriver } from '../src/drivers/detect.ts'
import { DRIVERS } from '../src/drivers/index.ts'
import { createSession } from '../src/session.ts'
import { resolveSettings } from '../src/settings.ts'
import { TOOLS } from '../src/tools.ts'

type Page = [status: number, body: string]

/** Serves fixed pages; anything else is a 404. Records every request. */
async function site(pages: Record<string, Page>) {
  const seen: string[] = []
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    seen.push(`${req.method} ${req.url}`)
    req.resume()
    req.on('end', () => {
      const [status, body] = pages[req.url ?? ''] ?? [404, 'not found']
      res.writeHead(status).end(body)
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { url, seen, close: () => new Promise<void>((r) => server.close(() => r())) }
}

const FINGERPRINTS: Record<string, Record<string, Page>> = {
  xiaomi: { '/cgi-bin/luci/api/xqsystem/init_info': [200, JSON.stringify({ code: 0, romversion: '1.0.64', hardware: 'RD03', newEncryptMode: 0 })] },
  huawei: { '/html/index.html': [200, '<html><head><meta name="csrf_param" content="x"/><meta name="csrf_token" content="y"/></head></html>'] },
  tplink: { '/web-static/dynaform/class.js': [200, 'this.securityEncode = function(input1, input2, input3) {}'] },
  zte: { '/?_type=loginsceneData&_tag=login_token_json': [200, JSON.stringify({ logintoken: '123', _sessionToken: 'abc' })] },
  // Both LuCI generations answer the login form with HTTP 403.
  openwrt: { '/cgi-bin/luci/': [403, '<form method="post"><input name="luci_username"/><input type="password" name="luci_password"/></form>'] },
}

test('every driver declares its capabilities and a detector', () => {
  for (const d of Object.values(DRIVERS)) {
    assert.ok(d.capabilities.length > 0, d.id)
    assert.equal(typeof d.experimental, 'boolean', d.id)
    assert.equal(typeof d.detect, 'function', d.id)
  }
  assert.ok(!DRIVERS.huawei!.capabilities.includes('wifi'))
  assert.ok(!DRIVERS.xiaomi!.capabilities.includes('ports'))
  // Only the ZTE driver has been run against a live router.
  assert.deepEqual(Object.values(DRIVERS).filter((d) => !d.experimental).map((d) => d.id), ['zte'])
})

test('detection recognises each brand from unauthenticated GETs only', async () => {
  for (const [id, pages] of Object.entries(FINGERPRINTS)) {
    const s = await site(pages)
    assert.equal((await detectDriver({ url: s.url })).id, id)
    assert.ok(s.seen.every((r) => r.startsWith('GET ')), `${id}: ${s.seen.join(', ')}`)
    // No login request of any brand.
    assert.ok(!s.seen.some((r) => /login_entry|user_login|xqsystem\/login|\/ds$/.test(r)), `${id}: ${s.seen.join(', ')}`)
    await s.close()
  }
})

test('an unknown console or a 404 everywhere is not mistaken for a brand', async () => {
  const s = await site({ '/': [200, '<html>some other router</html>'], '/html/index.html': [200, '<html>no csrf here</html>'] })
  await assert.rejects(detectDriver({ url: s.url }), { code: 'ROUTER_NOT_SUPPORTED', message: /手动选择/ })
  await s.close()
})

test('a router that never answers costs one timeout, not one per brand', async () => {
  let requests = 0
  const server = createServer(() => { requests++ })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await assert.rejects(detectDriver({ url, timeoutMs: 300 }), { code: 'ROUTER_NETWORK', message: /连接不上/ })
  assert.equal(requests, 1)
  server.closeAllConnections()
  await new Promise<void>((r) => server.close(() => r()))
})

test('an unreachable address is reported as a network problem', async () => {
  const s = await site({})
  const url = s.url
  await s.close()
  await assert.rejects(detectDriver({ url }), { code: 'ROUTER_NETWORK' })
})

test('session: auto detects once, then router_status names the driver and its capabilities', async () => {
  const s = await site({
    ...FINGERPRINTS.xiaomi,
    '/cgi-bin/luci/api/xqsystem/login': [200, JSON.stringify({ code: 0, token: 'tok' })],
    '/cgi-bin/luci/;stok=tok/api/misystem/status': [200, JSON.stringify({ code: 0, count: { online: 3 } })],
    '/cgi-bin/luci/;stok=tok/api/xqnetwork/wan_info': [200, JSON.stringify({ code: 0, info: { uptime: 50 } })],
  })
  const env = join(mkdtempSync(join(tmpdir(), 'router-detect-')), '.env')
  writeFileSync(env, `ROUTER_URL=${s.url}\nROUTER_PASSWORD=pw\n`)
  const session = createSession(() => resolveSettings({ envFile: env, idleLogoutMs: 0 }, undefined, {}))
  const status = TOOLS.find((t) => t.name === 'router_status')!
  const want = { wan_connected: true, online_devices: 3, driver: 'xiaomi', capabilities: [...DRIVERS.xiaomi!.capabilities], experimental: true }
  assert.deepEqual(await status.execute(session, {}), want)
  assert.deepEqual(await status.execute(session, {}), want)
  // One detection probe, one login (the second init_info read is the login's own).
  assert.equal(s.seen.filter((r) => r.includes('init_info')).length, 2)
  assert.equal(s.seen.filter((r) => r.includes('xqsystem/login')).length, 1)
  session.close()
  await s.close()
})

test('session: when the address answers like another brand, the next call detects again', async () => {
  const xiaomiApi: Record<string, Page> = {
    ...FINGERPRINTS.xiaomi,
    '/cgi-bin/luci/api/xqsystem/login': [200, JSON.stringify({ code: 0, token: 'tok' })],
    '/cgi-bin/luci/;stok=tok/api/misystem/status': [200, JSON.stringify({ code: 0, count: { online: 3 } })],
    '/cgi-bin/luci/;stok=tok/api/xqnetwork/wan_info': [200, JSON.stringify({ code: 0, info: { uptime: 50 } })],
  }
  const pages: Record<string, Page> = { ...xiaomiApi }
  const s = await site(pages)
  const env = join(mkdtempSync(join(tmpdir(), 'router-redetect-')), '.env')
  writeFileSync(env, `ROUTER_URL=${s.url}\nROUTER_PASSWORD=pw\n`)
  const session = createSession(() => resolveSettings({ envFile: env, idleLogoutMs: 0 }, undefined, {}))
  const tool = (name: string) => TOOLS.find((t) => t.name === name)!
  const logins = () => s.seen.filter((r) => r.includes('xqsystem/login')).length

  assert.equal((await tool('router_status').execute(session, {}) as { driver: string }).driver, 'xiaomi')
  // A page this model lacks: detection runs again, finds the same brand and keeps the logged-in driver.
  await assert.rejects(tool('router_ports').execute(session, {}), { code: 'ROUTER_NOT_SUPPORTED' })
  assert.equal((await tool('router_status').execute(session, {}) as { driver: string }).driver, 'xiaomi')
  assert.equal(logins(), 1)

  // The address now belongs to a Huawei router.
  for (const k of Object.keys(pages)) delete pages[k]
  Object.assign(pages, FINGERPRINTS.huawei)
  await assert.rejects(tool('router_status').execute(session, {}))
  assert.equal((await session.resolve()).def.id, 'huawei')
  session.close()
  await s.close()
})
