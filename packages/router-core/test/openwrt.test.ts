import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { openwrt, parseRawPage } from '../src/drivers/openwrt/index.ts'
import * as map from '../src/drivers/openwrt/map.ts'

// Shapes as the 18.06.9 and 25.12.6 test machines return them (addresses are the VMs' own).
const dump = {
  interface: [
    { interface: 'lan', up: true, l3_device: 'br-lan', 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }], route: [] },
    { interface: 'loopback', up: true, l3_device: 'lo', 'ipv4-address': [{ address: '127.0.0.1', mask: 8 }], route: [] },
    {
      interface: 'wan', up: true, proto: 'pppoe', uptime: 300, l3_device: 'pppoe-wan', 'ipv4-address': [{ address: '203.0.113.7', mask: 32 }],
      route: [{ target: '0.0.0.0', mask: 0, nexthop: '203.0.113.1' }], 'dns-server': ['203.0.113.53'],
    },
    { interface: 'wan6', up: true, l3_device: 'pppoe-wan', 'ipv6-address': [{ address: '2001:db8::2', mask: 64 }], 'ipv6-prefix': [{ address: '2001:db8:1::', mask: 60 }], route: [] },
  ],
}
const netdevs = {
  'br-lan': { name: 'br-lan', devtype: 'bridge', mac: '52:54:00:12:34:56' },
  eth0: { name: 'eth0', devtype: 'ethernet', mac: '52:54:00:12:34:56', link: { speed: 1000, carrier: true } },
  eth1: { name: 'eth1', devtype: 'ethernet', mac: '52:54:00:12:34:57', link: { speed: -1, carrier: false } },
  'pppoe-wan': { name: 'pppoe-wan', devtype: 'ppp', mtu: 1492, mac: '' },
  lo: { name: 'lo', devtype: 'loopback', mac: '00:00:00:00:00:00' },
}

test('raw reads: catalogued reads only, never files, sessions or actions', () => {
  assert.deepEqual(parseRawPage('luci-rpc.getDHCPLeases', {}, 'ubus'), { ubus: ['luci-rpc', 'getDHCPLeases'], args: {} })
  assert.deepEqual(parseRawPage('network.interface.dump', {}, 'ubus'), { ubus: ['network.interface', 'dump'], args: {} })
  for (const p of ['file.read', 'file.list', 'session.login', 'rpc-sys.upgrade_start', 'system.reboot', 'uci.set']) {
    assert.throws(() => parseRawPage(p, {}, 'ubus'), /只读/, p)
  }
  assert.throws(() => parseRawPage('luci.getSomethingNew', {}, 'ubus'), /清单/)
  assert.deepEqual(parseRawPage('admin/network/iface_status/lan,wan', {}, 'lua'), { lua: 'admin/network/iface_status/lan,wan' })
  assert.deepEqual(parseRawPage('admin/status/overview?status=1', {}, 'lua'), { lua: 'admin/status/overview?status=1' })
  assert.throws(() => parseRawPage('admin/status/overview', {}, 'lua'), /清单/, 'the HTML page is not a data URL')
  assert.throws(() => parseRawPage('admin/network/iface_status/../x', {}, 'lua'), /清单/)
  assert.throws(() => parseRawPage('admin/system/reboot/call', {}, 'lua'), /只读/)
  assert.throws(() => parseRawPage('admin/network/dhcplease_status', { x: '1' }, 'lua'), /参数/)
})

test('ubus: WAN from the default route, LAN clients without the router itself or WAN neighbours, ports', () => {
  assert.deepEqual(map.wanUbus(dump, netdevs), {
    connected: true, status: 'up', type: 'pppoe', ip: '203.0.113.7', gateway: '203.0.113.1', dns: ['203.0.113.53'],
    ipv6: '2001:db8::2', ipv6_prefix: '2001:db8:1::/60', mtu: 1492, uptime_sec: 300,
  })
  const hints = {
    '02:00:00:00:00:11': { ipaddrs: ['192.168.1.150'], name: 'laptop' },
    '52:54:00:12:34:56': { ipaddrs: ['192.168.1.1'] },
    '52:55:0A:00:02:03': { ipaddrs: ['203.0.113.1'] },
    '02:00:00:00:00:22': { ipaddrs: [] },
  }
  const leases = { dhcp_leases: [{ macaddr: '02:00:00:00:00:22', ipaddr: '192.168.1.151', hostname: 'phone' }] }
  assert.deepEqual(map.devicesUbus(hints, leases, netdevs, dump).map(({ raw: _r, ...d }) => d), [
    { mac: '02:00:00:00:00:11', name: 'laptop', ip: '192.168.1.150', online: true },
    { mac: '02:00:00:00:00:22', name: 'phone', ip: '192.168.1.151', online: true },
  ])
  assert.equal(map.wanDevice(dump), 'pppoe-wan')
  assert.deepEqual(map.portsUbus({ result: [{ role: 'lan', device: 'eth0' }, { role: 'wan', device: 'eth1' }] }, netdevs, 'eth1'), [
    { name: 'eth0', id: 'eth0', upstream: false, speed_mbps: 1000, max_speed_mbps: 1000, connected: true },
    { name: 'eth1', id: 'eth1', upstream: true, speed_mbps: null, max_speed_mbps: null, connected: false },
  ])
  // Before luci.getBuiltinEthernetPorts: every physical Ethernet device.
  assert.deepEqual(map.portsUbus(undefined, netdevs, 'eth1').map((p) => [p.name, p.upstream]), [['eth0', false], ['eth1', true]])
})

test('Lua LuCI: info from the overview table (English or Chinese), WAN, leases, ports', () => {
  const html = `<div class="tr"><div class="td left" width="33%">Hostname</div><div class="td left">gw</div></div>
    <div class="tr"><div class="td left" width="33%">Model</div><div class="td left">TL-WR841N v9</div></div>
    <div class="tr"><div class="td left" width="33%">Firmware Version</div><div class="td left">
      OpenWrt 18.06.9 r8077 /
      LuCI openwrt-18.06 branch</div></div>`
  assert.deepEqual(map.infoLua(html, { uptime: 54 }), {
    brand: 'OpenWrt', model: 'TL-WR841N v9', name: 'gw', firmware: 'OpenWrt 18.06.9 r8077 / LuCI openwrt-18.06 branch', uptime_sec: 54,
  })
  assert.equal(map.infoLua('<tr><td width="33%">型号</td><td>Newifi D2</td></tr>', {}).model, 'Newifi D2')
  assert.deepEqual(map.wanLua({ wan: { proto: 'dhcp', ipaddr: '10.0.2.15', gwaddr: '10.0.2.2', dns: ['10.0.2.3'], uptime: 30, mac: '52:54:00:12:34:57' }, wan6: { ip6addr: '2001:db8::2/64' } }), {
    connected: true, type: 'dhcp', ip: '10.0.2.15', gateway: '10.0.2.2', dns: ['10.0.2.3'], ipv6: '2001:db8::2', uptime_sec: 30, mac: '52:54:00:12:34:57',
  })
  assert.deepEqual(map.wanLua({ uptime: 5 }), { connected: null, dns: [] })
  assert.deepEqual(map.devicesLua([[{ macaddr: '02:00:00:00:00:11', ipaddr: '192.168.1.150', hostname: 'laptop' }], []]).map(({ raw: _r, ...d }) => d), [
    { mac: '02:00:00:00:00:11', name: 'laptop', ip: '192.168.1.150', online: true },
  ])
  assert.deepEqual(map.portsLua([
    { id: 'wan', ifname: 'eth1', type: 'ethernet', is_up: true, subdevices: [] },
    { id: 'lan', ifname: 'br-lan', type: 'bridge', is_up: true, subdevices: [{ ifname: 'eth0', type: 'ethernet', is_up: false }, { ifname: 'wlan0', type: 'wifi', is_up: true }] },
  ]).map((p) => [p.name, p.upstream, p.connected]), [['eth1', true, true], ['eth0', false, false]])
})

/** A LuCI-like server: login form, sysauth cookie, optional /ubus. `state` lets a test expire the session. */
async function fakeLuci(opts: { ubus: boolean; stok?: string; password?: string }) {
  const seen: string[] = []
  const state = { sid: '', logins: 0 }
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const url = req.url ?? ''
      seen.push(`${req.method} ${url}`)
      const authed = state.sid !== '' && (req.headers.cookie ?? '').includes(`=${state.sid}`)
      if (url === '/ubus') {
        if (!opts.ubus) return res.writeHead(404).end('not found')
        const call = JSON.parse(body || '{}') as { params?: [string, string, string] }
        if (!call.params) return res.writeHead(400).end('{}')
        if (call.params[0] !== state.sid || !state.sid) return res.writeHead(200).end(JSON.stringify({ error: { code: -32002, message: 'Access denied' } }))
        return res.writeHead(200).end(JSON.stringify({ result: [0, { hostname: 'vm', model: 'QEMU', release: { distribution: 'OpenWrt', version: '25.12.6' } }] }))
      }
      if (req.method === 'POST' && url === '/cgi-bin/luci/') {
        state.logins++
        if (!new URLSearchParams(body).get('luci_password') || new URLSearchParams(body).get('luci_password') !== (opts.password ?? 'pw')) {
          return res.writeHead(403).end('<input name="luci_password">')
        }
        state.sid = `s${state.logins}`
        return res.writeHead(302, {
          'set-cookie': `sysauth_http=${state.sid}; path=/cgi-bin/luci/; HttpOnly`,
          location: opts.stok ? `/cgi-bin/luci/;stok=${opts.stok}` : '/cgi-bin/luci/',
        }).end()
      }
      if (!authed) return res.writeHead(403).end('<input name="luci_password">')
      if (url.endsWith('/admin/logout')) {
        state.sid = ''
        return res.writeHead(302).end()
      }
      if (url.endsWith('/admin/status/overview?status=1')) return res.writeHead(200).end(JSON.stringify({ uptime: 9, wan: { ipaddr: '10.0.2.15' } }))
      if (url.endsWith('/admin/status/overview')) return res.writeHead(200).end('<td width="33%">Model</td><td>VM</td>')
      return res.writeHead(404).end()
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { url, seen, state, close: () => new Promise<void>((r) => server.close(() => r())) }
}

test('Lua LuCI: one login, the stok path from the redirect, one re-login after expiry, logout', async () => {
  const r = await fakeLuci({ ubus: false, stok: 'abc123' })
  const d = openwrt.create({ url: r.url, password: 'pw', idleLogoutMs: 0 })
  assert.equal((await d.info()).model, 'VM')
  assert.deepEqual(r.seen, [
    'POST /ubus', 'POST /cgi-bin/luci/', 'GET /cgi-bin/luci/;stok=abc123/admin/status/overview', 'GET /cgi-bin/luci/;stok=abc123/admin/status/overview?status=1',
  ])
  r.state.sid = 'gone' // the router dropped the session
  assert.equal((await d.wan()).ip, '10.0.2.15')
  assert.equal(r.state.logins, 2)
  await d.close()
  assert.equal(r.seen.at(-1), 'GET /cgi-bin/luci/;stok=abc123/admin/logout')
  await r.close()
})

test('ubus: the LuCI session id is the ubus session; access denied means log in once more', async () => {
  const r = await fakeLuci({ ubus: true })
  const d = openwrt.create({ url: r.url, password: 'pw', idleLogoutMs: 0 })
  assert.equal((await d.raw('system.board', {})) && r.state.logins, 1)
  r.state.sid = 'gone'
  await d.raw('system.board', {})
  assert.equal(r.state.logins, 2)
  await r.close()
})

test('a wrong password is reported once and never retried', async () => {
  for (const ubus of [false, true]) {
    const r = await fakeLuci({ ubus })
    const d = openwrt.create({ url: r.url, password: 'wrong', idleLogoutMs: 0 })
    await assert.rejects(d.info(), (e: Error & { code?: string }) => e.code === 'ROUTER_LOGIN_REJECTED')
    await assert.rejects(d.status(), (e: Error & { code?: string }) => e.code === 'ROUTER_LOGIN_REJECTED')
    assert.equal(r.state.logins, 2, 'one attempt per call, none repeated within a call')
    await r.close()
  }
})
