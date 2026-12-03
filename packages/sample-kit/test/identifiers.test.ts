import assert from 'node:assert/strict'
import { test } from 'node:test'
import { maskIdentifiers, maskPublicIps, maskSerial, redact, type Json } from '../src/index.ts'

test('serials keep head and tail around a fixed-length middle', () => {
  assert.equal(maskSerial('ZX1234567890ABCD'), 'ZX12********ABCD')
  assert.equal(maskSerial('AB123456'), 'AB********56')
  assert.equal(maskSerial('1234'), '********')
})

test('public addresses are masked, LAN and documentation-free text is not', () => {
  assert.equal(maskPublicIps('203.0.113.7'), '203.0.**.**')
  assert.equal(maskPublicIps('100.72.1.9'), '100.72.**.**', 'carrier-grade NAT is the WAN side')
  assert.equal(maskPublicIps('192.168.31.4 10.0.0.2 172.16.0.1 169.254.1.1 255.255.255.0'), '192.168.31.4 10.0.0.2 172.16.0.1 169.254.1.1 255.255.255.0')
  assert.equal(maskPublicIps('2408:8207:1:2::1'), '2408:8207:****:****:****')
  assert.equal(maskPublicIps('2408:8207:1:2::/60'), '2408:8207:****:****:****/60')
  assert.equal(maskPublicIps('fe80::1 fd00::2'), 'fe80::1 fd00::2')
  assert.equal(maskPublicIps('aa:bb:cc:dd:ee:ff 12:30:45'), 'aa:bb:cc:dd:ee:ff 12:30:45')
  assert.equal(maskPublicIps('a 203.0.113.7,198.51.100.1'), 'a 203.0.**.**,198.51.**.**')
})

test('maskIdentifiers walks the tree: serial keys, public IPs; versions, DNS, MACs and names stay', () => {
  const out = maskIdentifiers({
    serial: 'ZX1234567890ABCD',
    raw: { SerialNumber: 123456789012, SN: '' },
    ip: '203.0.113.7',
    dns: ['1.1.1.1', '223.5.5.5'],
    OverridedDNS1: '114.114.114.114',
    firmware: '1.2.3.4',
    nodes: [{ mac: 'aa:bb:cc:dd:ee:ff', name: 'Laptop', ip: '192.168.31.2' }],
  })
  assert.deepEqual(out, {
    serial: 'ZX12********ABCD',
    raw: { SerialNumber: '1234********9012', SN: '' },
    ip: '203.0.**.**',
    dns: ['1.1.1.1', '223.5.5.5'],
    OverridedDNS1: '114.114.114.114',
    firmware: '1.2.3.4',
    nodes: [{ mac: 'aa:bb:cc:dd:ee:ff', name: 'Laptop', ip: '192.168.31.2' }],
  })
})

test('redact: camelCase key fields, PPPoE account names and name/value pairs', () => {
  const out = redact({ wifiKey: 'k1', WpaKey: 'k2', key1: 'k3', pppoeName: '13912345678', PPPoEAccount: '13912345679', monkey: 'banana',
    params: [{ name: 'wpa_psk', value: 'hunter2' }, { name: 'ssid', value: 'Home' }] } as Json) as Record<string, Json>
  assert.deepEqual([out.wifiKey, out.WpaKey, out.key1], ['***', '***', '***'])
  assert.doesNotMatch(JSON.stringify(out), /1391234567/)
  assert.equal(out.monkey, 'banana')
  assert.deepEqual(out.params, [{ name: 'wpa_psk', value: '***' }, { name: 'ssid', value: 'Home' }])
  assert.deepEqual(Object.keys(maskIdentifiers({ '8.8.4.4': 1, '192.168.1.2': 2 } as Json) as object), ['8.8.**.**', '192.168.1.2'])
})
