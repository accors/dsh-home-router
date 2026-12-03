import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { encodePassword } from '../src/drivers/tplink/client.ts'
import { parseRawPage as tpRaw, tplink } from '../src/drivers/tplink/index.ts'
import * as tpMap from '../src/drivers/tplink/map.ts'
import { hashPassword } from '../src/drivers/xiaomi/client.ts'
import { APIS, parseRawPage as miRaw, xiaomi } from '../src/drivers/xiaomi/index.ts'
import * as miMap from '../src/drivers/xiaomi/map.ts'

// Vectors computed independently (Python) from the algorithms the web UIs use.
test('TP-Link password encoding matches the web UI', () => {
  assert.equal(encodePassword('admin123'), 'WaQ7x6b09TefbwK')
  assert.equal(encodePassword('a-much-longer-password-xyz'), 'W0Q7BK9iq3PVMDz4990CYyMlaE')
})

test('Xiaomi password hash matches the web UI, SHA-1 and SHA-256', () => {
  assert.equal(hashPassword('admin123', '0__1700000000_42', false), 'f974c8b1087e5ebfd4402ea91d84690c0ddd2648')
  assert.equal(hashPassword('admin123', '0__1700000000_42', true), 'd54296742100f6038f770bd96ed75b924dd281bab0626a9315be09c34f4ea7d1')
})

test('raw reads accept only read requests', () => {
  assert.deepEqual(tpRaw('network.wan_status', {}), { network: { name: 'wan_status' } })
  assert.deepEqual(tpRaw('table:hosts_info.online_host', {}), { hosts_info: { table: 'online_host' } })
  assert.throws(() => tpRaw('network.wan_status', { method: 'set' }), /参数/)
  assert.throws(() => tpRaw('system', {}), /非法/)
  assert.deepEqual(miRaw('misystem/devicelist', {}), ['misystem', 'devicelist'])
  assert.deepEqual(miRaw('xqnetwork/get_wan_lan_port', {}), ['xqnetwork', 'get_wan_lan_port'])
  for (const p of ['xqsystem/reboot', 'xqnetwork/set_wifi', 'xqsystem/upgrade_rom', 'misystem/qos_switch', 'xqnetwork/check_wan_type', 'xqnetwork/dmz']) {
    assert.throws(() => miRaw(p, {}), /只读|拒绝/, p)
  }
  assert.throws(() => miRaw('misystem/status', { action: 'x' }), /参数/)
  // Read-looking names the official firmware never uses are refused too (first gate: the catalog whitelist).
  assert.throws(() => miRaw('misystem/some_new_info', {}), /清单/)
  // A catalogued method whose name still sounds like an action is refused by the second gate.
  assert.throws(() => miRaw('misystem/check_ip_conflict', {}), /只读/)
  // Every API the driver itself uses is on the whitelist.
  for (const [mod, method] of Object.values(APIS)) assert.deepEqual(miRaw(`${mod}/${method}`, {}), [mod, method])
})

test('TP-Link maps tables, link state and bands', () => {
  const res = {
    network: { wan_status: { link_status: '1', ipaddr: '203.0.113.5', gateway: '203.0.113.1', pri_dns: '198.51.100.1', snd_dns: '0.0.0.0', up_time: '3600', proto: 'pppoe' } },
    hosts_info: {
      online_host: [
        { online_host_1: { mac: 'AA-BB-CC-00-00-01', hostname: 'my%20phone', ip: '192.168.1.10', type: '1', wifi_mode: '1' } },
        { online_host_2: { mac: 'AA-BB-CC-00-00-02', hostname: 'pc', type: '0' } },
      ],
      offline_host: [{ offline_host_1: { mac: 'AA-BB-CC-00-00-03', type: '2', wifi_mode: '0' } }],
    },
  }
  assert.equal(tpMap.wan(res).connected, true)
  assert.deepEqual(tpMap.wan(res).dns, ['198.51.100.1'])
  assert.equal(tpMap.wan(res).uptime_sec, 3600)
  const devs = tpMap.devices(res, true)
  assert.deepEqual(devs.map((d) => [d.mac, d.band, d.online, d.hostname]), [
    ['aa:bb:cc:00:00:01', '5G', true, 'my phone'],
    ['aa:bb:cc:00:00:02', 'wired', true, 'pc'],
    ['aa:bb:cc:00:00:03', '2.4G', false, undefined],
  ])
  assert.equal(devs[2].guest, true)
  assert.equal(tpMap.status(res).online_devices, 2)
  const ports = tpMap.ports({ port_manage: { dev_info: [{ dev_info_1: { cap: '1', phy_info: [{ phy: '4', role: 'wan', nego_rate: '1000', status: '1' }, { phy: '1', role: 'lan', status: '0' }] } }] } })
  assert.deepEqual(ports.map((p) => [p.name, p.upstream, p.speed_mbps, p.connected]), [['WAN1', true, 1000, true], ['LAN1', false, null, false]])
})

test('Xiaomi maps device list, WAN and topology', () => {
  const devs = miMap.devices({ list: [
    { mac: 'AA:BB:CC:00:00:01', name: 'Phone', oname: 'android-1', type: 2, parent: 'AA:BB:CC:00:00:09', ip: [{ ip: '192.168.31.20', online: '120' }] },
    { mac: 'AA:BB:CC:00:00:02', type: 3 },
  ] })
  assert.deepEqual(devs[0], { mac: 'aa:bb:cc:00:00:01', online: true, name: 'Phone', hostname: 'android-1', ip: '192.168.31.20', band: '5G', ap_mac: 'aa:bb:cc:00:00:09', online_time_sec: 120 })
  assert.equal(devs[1].guest, true)
  const w = miMap.wan({ info: { uptime: 300, ipv4: [{ ip: '203.0.113.9', mask: '255.255.255.0' }], gateway: '203.0.113.1', dnsAddrs: '198.51.100.1', dnsAddrs1: '198.51.100.2', details: { wanType: 'pppoe' } } })
  assert.deepEqual([w.connected, w.ip, w.type, w.dns, w.uptime_sec], [true, '203.0.113.9', 'pppoe', ['198.51.100.1', '198.51.100.2'], 300])
  assert.equal(miMap.wan({ info: { uptime: 0 } }).connected, false)
  assert.deepEqual(miMap.wifi({ info: [{ ssid: 'Home', ifname: 'wl1', status: 1 }, { ssid: 'Off', ifname: 'wl0', status: '0' }] }).ssids.map((x) => x.enabled), [true, false])
  const t = miMap.topology({ graph: { name: 'Main', ip: '192.168.31.1', leafs: [{ name: 'Node', ip: '192.168.31.2', link_type: 'wireless' }] } })
  assert.deepEqual(t, { count: 2, nodes: [{ name: 'Main', ip: '192.168.31.1' }, { name: 'Node', ip: '192.168.31.2', backhaul: 'wireless', parent: '192.168.31.1' }] })
})

/** A fake router: `handler` answers each request; the bodies of every request are recorded. */
async function fakeRouter(handler: (req: IncomingMessage, body: string) => [number, unknown]) {
  const seen: { url: string; body: string }[] = []
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      seen.push({ url: req.url ?? '', body })
      const [status, json] = handler(req, body)
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(json))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { url, seen, close: () => new Promise<void>((r) => server.close(() => r())) }
}

test('TP-Link: a wrong password is reported once and never retried', async () => {
  const r = await fakeRouter(() => [200, { error_code: -40401, data: { time: 4 } }])
  const d = tplink.create({ url: r.url, password: 'wrong', idleLogoutMs: 0 })
  await assert.rejects(d.info(), (e: Error & { code?: string }) => e.code === 'ROUTER_LOGIN_REJECTED' && /4 次/.test(e.message))
  // The encryption probe, then one login attempt.
  assert.equal(r.seen.length, 2)
  await r.close()
})

test('TP-Link: logs in, reads with method get only, logs out', async () => {
  const r = await fakeRouter((req, body) => {
    const b = JSON.parse(body)
    if (b.user_management) return [200, { error_code: -40210 }]
    if (req.url === '/') return [200, { error_code: 0, stok: 'abc' }]
    if (b.system?.logout) return [200, { error_code: 0 }]
    return [200, { error_code: 0, device_info: { info: { device_model: 'TL-TEST', sw_version: '1.0.0' } } }]
  })
  const d = tplink.create({ url: r.url, password: 'pw', idleLogoutMs: 0 })
  assert.deepEqual(await d.info(), { brand: 'TP-Link', model: 'TL-TEST', firmware: '1.0.0' })
  await d.close()
  assert.equal(JSON.parse(r.seen[1].body).login.password, encodePassword('pw'))
  assert.deepEqual(JSON.parse(r.seen[2].body), { device_info: { name: 'info' }, method: 'get' })
  assert.equal(r.seen[2].url, '/stok=abc/ds')
  assert.equal(r.seen.length, 4)
  await r.close()
})

test('TP-Link: newer firmware gets md5(password:nonce)', async () => {
  const r = await fakeRouter((_req, body) => {
    const b = JSON.parse(body)
    if (b.user_management) return [200, { error_code: 0, encrypt_type: ['3'], nonce: 'n1' }]
    if (b.login) return [200, { error_code: 0, stok: 's' }]
    return [200, { error_code: 0 }]
  })
  const d = tplink.create({ url: r.url, password: 'pw', idleLogoutMs: 0 })
  await d.wan()
  // md5("pw:n1")
  assert.deepEqual(JSON.parse(r.seen[1].body).login, { password: '2f1c266ddfea5e1bdaa9ff5eebfb829f', encrypt_type: '3' })
  await d.close()
  await r.close()
})

test('Xiaomi: logs in with the hash the router asks for, then reads with the token', async () => {
  const r = await fakeRouter((req) => {
    if (req.url?.endsWith('/api/xqsystem/init_info')) return [200, { code: 0, newEncryptMode: 1, hardware: 'TEST1', romversion: '9.9.9', routername: 'Home' }]
    if (req.url?.endsWith('/api/xqsystem/login')) return [200, { code: 0, token: 'tok' }]
    if (req.url?.includes('/web/logout')) return [200, {}]
    return [200, { code: 0, list: [{ mac: 'AA:BB:CC:00:00:01' }] }]
  })
  const d = xiaomi.create({ url: r.url, password: 'pw', idleLogoutMs: 0 })
  assert.equal((await d.devices(false)).length, 1)
  await d.close()
  const login = new URLSearchParams(r.seen[1].body)
  assert.equal(login.get('password'), hashPassword('pw', login.get('nonce')!, true))
  assert.equal(r.seen[2].url, '/cgi-bin/luci/;stok=tok/api/misystem/devicelist')
  await r.close()
})

test('Xiaomi: a rejected login is not retried', async () => {
  const r = await fakeRouter((req) => (req.url?.endsWith('init_info') ? [200, { code: 0 }] : [200, { code: 401, msg: 'not auth' }]))
  const d = xiaomi.create({ url: r.url, password: 'wrong', idleLogoutMs: 0 })
  await assert.rejects(d.wan(), (e: Error & { code?: string }) => e.code === 'ROUTER_LOGIN_REJECTED')
  assert.equal(r.seen.length, 2)
  await r.close()
})

// Shapes seen in responses recorded by other open-source clients (data here is made up).
test('TP-Link: a down WAN reports no addresses; mesh nodes are not clients', () => {
  const w = tpMap.wan({ network: { wan_status: { link_status: '0', ipaddr: '0.0.0.0', gateway: '0.0.0.0', pri_dns: '0.0.0.0', error_code: '4' } } })
  assert.deepEqual([w.connected, w.ip, w.gateway, w.dns, w.error], [false, undefined, undefined, [], '4'])
  const devs = tpMap.devices({ hosts_info: { online_host: [
    { h1: { mac: 'aa-bb-cc-00-00-01', type: '1', wifi_mode: '0', is_mesh: '0' } },
    { h2: { mac: 'aa-bb-cc-00-00-02', type: '0', is_mesh: '1' } },
  ] } }, false)
  assert.deepEqual(devs.map((d) => d.mac), ['aa:bb:cc:00:00:01'])
})

test('Xiaomi: WAN gateway is gateWay; static addresses sit in details; status/link do not mean connected', () => {
  const w = miMap.wan({ info: { gateWay: '203.0.113.1', status: 1, link: 1, uptime: 0, details: { wanType: 'static', ipaddr: '203.0.113.7', dns: ['198.51.100.1'] } } })
  assert.deepEqual([w.connected, w.ip, w.gateway, w.dns], [false, '203.0.113.7', '203.0.113.1', ['198.51.100.1']])
  const t = miMap.topology({ graph: { name: 'Main', hardware: 'RX01', ip: '192.168.31.1', version: '1.0.0', leafs: [] } })
  assert.deepEqual(t.nodes[0], { name: 'Main', model: 'RX01', ip: '192.168.31.1', firmware: '1.0.0' })
})

test('TP-Link: firmware without an offline host table still lists online hosts', async () => {
  const r = await fakeRouter((req, body) => {
    const b = JSON.parse(body)
    if (b.user_management) return [200, { error_code: -40210 }]
    if (req.url === '/') return [200, { error_code: 0, stok: 's' }]
    const tables = ([] as string[]).concat(b.hosts_info?.table ?? [])
    if (tables.includes('offline_host')) return [200, { error_code: -40210 }]
    return [200, { error_code: 0, hosts_info: { online_host: [{ h1: { mac: 'aa-bb-cc-00-00-01', type: '0' } }] } }]
  })
  const d = tplink.create({ url: r.url, password: 'pw', idleLogoutMs: 0 })
  assert.deepEqual((await d.devices(true)).map((x) => x.mac), ['aa:bb:cc:00:00:01'])
  assert.equal((await d.device('AA-BB-CC-00-00-01')).mac, 'aa:bb:cc:00:00:01')
  await r.close()
})
