import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { clientProof } from '../src/drivers/huawei/client.ts'
import { huawei, parseRawPage } from '../src/drivers/huawei/index.ts'
import * as map from '../src/drivers/huawei/map.ts'

// Computed independently (Python hashlib/hmac) from the SCRAM steps the web UI uses.
test('Huawei: SCRAM client proof', () => {
  assert.equal(clientProof('admin123', '0011223344556677', 100, 'aa', 'bb'), 'de3d11074e1cc7402f08238330e7379c0e71623bb20fe22436c7b9922b3f0da0')
})

test('Huawei: raw reads accept GET pages and only the type parameter', () => {
  assert.equal(parseRawPage('system/HostInfo', {}), 'system/HostInfo')
  assert.equal(parseRawPage('ntwk/WlanGuideBasic', { type: 'notshowpassall' }), 'ntwk/WlanGuideBasic?type=notshowpassall')
  for (const page of ['service/reboot', 'system/user_logout', 'ntwk/wan?x=1', '../system/x', 'bsp/nfc_switch']) {
    assert.throws(() => parseRawPage(page, {}), (e: Error & { code?: string }) => e.code === 'ROUTER_CONFIG')
  }
  assert.throws(() => parseRawPage('ntwk/wan', { action: 'x' }))
  assert.throws(() => parseRawPage('ntwk/wan', { type: 'a&b=1' }))
})

const HOSTS = [
  { MACAddress: 'AA:BB:CC:00:00:01', Active: true, IPAddress: '192.168.3.10', HostName: 'phone', ActualName: '手机', InterfaceType: '5GHz', IsGuest: false, rssi: -52 },
  { MACAddress: 'AA:BB:CC:00:00:02', Active: false, HostName: 'tv', InterfaceType: 'LAN' },
  { MACAddress: 'AA:BB:CC:00:00:03', Active: true, IPAddress: '192.168.3.20', ActualName: '客厅', HiLinkDevice: true, VendorClassID: 'router' },
  { MACAddress: 'AA:BB:CC:00:00:04', Active: true, InterfaceType: '2.4GHz', IsGuest: true },
]
const TOPO = [
  { MACAddress: 'AA:BB:CC:00:00:01', HiLinkType: 'None' },
  { MACAddress: 'AA:BB:CC:00:00:03', HiLinkType: 'Device', ConnectedDevices: [{ MACAddress: 'AA:BB:CC:00:00:04', HiLinkType: 'None' }] },
]

test('Huawei: hosts, mesh nodes and WAN map to the unified shapes', () => {
  const devs = map.devices(HOSTS, false, TOPO)
  assert.deepEqual(devs.map((d) => d.mac), ['aa:bb:cc:00:00:01', 'aa:bb:cc:00:00:04'])
  assert.deepEqual(devs[0], { mac: 'aa:bb:cc:00:00:01', online: true, name: '手机', hostname: 'phone', ip: '192.168.3.10', band: '5G', rssi: -52, ap: '主路由' })
  assert.deepEqual(devs[1], { mac: 'aa:bb:cc:00:00:04', online: true, band: '2.4G', ap: '客厅', ap_mac: 'aa:bb:cc:00:00:03', guest: true })
  assert.equal(map.devices(HOSTS, true).length, 3)

  const t = map.publicTopology(map.topology(TOPO, HOSTS))
  assert.equal(t.count, 2)
  assert.deepEqual(t.nodes[1], { id: 'aa:bb:cc:00:00:03', mac: 'aa:bb:cc:00:00:03', parent: 'main', name: '客厅', ip: '192.168.3.20', clients: 1 })
  assert.equal(t.nodes[0]!.clients, 1)

  assert.deepEqual(map.wan({ Status: 'Connected', ExternalIPAddress: '100.64.1.2', Uptime: 3600 }),
    { connected: true, dns: [], status: 'Connected', ip: '100.64.1.2', uptime_sec: 3600 })
  assert.equal(map.wan({ Status: 'Disconnected' }).connected, false)
  assert.deepEqual(map.status({ Status: 'Connected' }, HOSTS), { wan_connected: true, wan_status: 'Connected', online_devices: 2 })
  assert.equal(map.info({ FriendlyName: 'HUAWEI', custinfo: { CustDeviceName: 'WS7200' }, SoftwareVersion: '10.0.5' }).model, 'WS7200')
})

/** A fake router: the index page carries the CSRF pair, login sets the session cookie, reads need it. */
async function fakeHuawei(opts: { wrongPassword?: boolean } = {}) {
  const seen: { method: string; url: string; body: string; cookie?: string }[] = []
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', body, cookie: req.headers.cookie })
      const json = (v: unknown, headers: Record<string, string> = {}) =>
        res.writeHead(200, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(v))
      if (req.url === '/html/index.html') {
        res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'SessionID_R3=pre; path=/' })
          .end('<meta name="csrf_param" content="p0"/><meta name="csrf_token" content="t0"/>')
      } else if (req.url === '/api/system/user_login_nonce') {
        json({ err: 0, servernonce: 'aabb', salt: '00ff', iterations: 10, csrf_param: 'p1', csrf_token: 't1' })
      } else if (req.url === '/api/system/user_login_proof') {
        if (opts.wrongPassword) json({ errcode: 3, count: 2 })
        else json({ err: 0, csrf_param: 'p2', csrf_token: 't2' }, { 'set-cookie': 'SessionID_R3=good; path=/; HttpOnly' })
      } else if (req.headers.cookie !== 'SessionID_R3=good') {
        res.writeHead(404).end()
      } else if (req.url === '/api/system/HostInfo') {
        json(HOSTS)
      } else if (req.url === '/api/system/user_logout') {
        json({ errcode: 0 })
      } else {
        res.writeHead(404).end()
      }
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { url, seen, close: () => new Promise<void>((r) => server.close(() => r())) }
}

test('Huawei: logs in with SCRAM, reads with the session cookie, logs out with the CSRF pair', async () => {
  const r = await fakeHuawei()
  const d = huawei.create({ url: r.url, password: 'pw', idleLogoutMs: 0 })
  assert.equal((await d.devices(true)).length, 3)
  await d.close()
  const nonce = JSON.parse(r.seen[1]!.body)
  assert.deepEqual(nonce.csrf, { csrf_param: 'p0', csrf_token: 't0' })
  assert.equal(nonce.data.username, 'admin')
  const proof = JSON.parse(r.seen[2]!.body)
  assert.deepEqual(proof.csrf, { csrf_param: 'p1', csrf_token: 't1' })
  assert.equal(proof.data.clientproof, clientProof('pw', '00ff', 10, nonce.data.firstnonce, 'aabb'))
  assert.ok(r.seen.filter((s) => s.method === 'GET' && s.url.startsWith('/api/')).every((s) => s.cookie === 'SessionID_R3=good'))
  const logout = r.seen.at(-1)!
  assert.equal(logout.url, '/api/system/user_logout')
  assert.deepEqual(JSON.parse(logout.body).csrf, { csrf_param: 'p2', csrf_token: 't2' })
  await r.close()
})

test('Huawei: a wrong password is reported once and never retried', async () => {
  const r = await fakeHuawei({ wrongPassword: true })
  const d = huawei.create({ url: r.url, password: 'wrong', idleLogoutMs: 0 })
  await assert.rejects(d.info(), (e: Error & { code?: string }) => e.code === 'ROUTER_LOGIN_REJECTED' && /剩余次数 2/.test(e.message))
  assert.equal(r.seen.filter((s) => s.url === '/api/system/user_login_proof').length, 1)
  await r.close()
})
