import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TOOLS, type RouterSession } from '../src/index.ts'

// A driver stub: the tools add masking on top of whatever the driver returns.
const driver = {
  info: async () => ({ brand: 'ZTE', model: 'SR7410', serial: 'ZX1234567890ABCD', firmware: 'V1.0.0.4' }),
  wan: async () => ({ connected: true, ip: '203.0.113.7', gateway: '203.0.113.1', dns: ['223.5.5.5'], ipv6: '2408:8207:1:2::1', ipv6_prefix: '2408:8207:1:2::/60' }),
  devices: async () => [{ mac: 'aa:bb:cc:dd:ee:01', name: 'Laptop', ip: '192.168.31.120', online: true }],
}
const session = { resolve: async () => ({ def: {} as never, driver: driver as never }), close() {} } satisfies RouterSession
const run = (name: string) => TOOLS.find((t) => t.name === name)!.execute(session, {})

test('tool results reach the model with serials and public addresses masked', async () => {
  assert.deepEqual(await run('router_info'), { brand: 'ZTE', model: 'SR7410', serial: 'ZX12********ABCD', firmware: 'V1.0.0.4' })
  assert.deepEqual(await run('router_wan'), {
    connected: true, ip: '203.0.**.**', gateway: '203.0.**.**', dns: ['223.5.5.5'], ipv6: '2408:8207:****:****:****', ipv6_prefix: '2408:8207:****:****:****/60',
  })
  assert.deepEqual(await run('router_devices'), { count: 1, devices: [{ mac: 'aa:bb:cc:dd:ee:01', name: 'Laptop', ip: '192.168.31.120', online: true }] })
})
