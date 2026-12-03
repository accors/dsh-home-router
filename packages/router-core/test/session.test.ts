import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RouterError } from '../src/errors.ts'
import { createSession } from '../src/session.ts'
import type { Resolved } from '../src/settings.ts'
import type { DriverDefinition, DriverOptions, RouterDriver } from '../src/types.ts'

/** A brand whose router accepts only "right": every call logs in once (as the real clients do without a session). */
function fakeBrand(logins: string[]): DriverDefinition {
  const create = (o: DriverOptions): RouterDriver => {
    const call = async () => {
      logins.push(o.password)
      await new Promise((r) => setTimeout(r, 10))
      if (o.password !== 'right') throw new RouterError('路由器拒绝登录：密码不对', 'ROUTER_LOGIN_REJECTED')
      return {}
    }
    return { info: call, status: call, devices: call, device: call, wan: call, ports: call, wifi: call, topology: call, raw: call, close: async () => {} } as unknown as RouterDriver
  }
  return { id: 'fake', label: 'Fake', capabilities: [], experimental: true, rawHint: '', detect: async () => true, create } as unknown as DriverDefinition
}

test('after a rejected login no further call logs in, even calls made in parallel; a new password tries again', async () => {
  const logins: string[] = []
  let password = 'wrong'
  const def = fakeBrand(logins)
  const session = createSession(async () => ({ driver: def, options: { url: 'http://192.168.1.1', password }, probe: { host: '223.5.5.5', port: 443 } }) as unknown as Resolved)
  const calls = async () => {
    const { driver } = await session.resolve()
    return Promise.allSettled([driver.status(), driver.devices(false), driver.wan()])
  }
  const first = await calls()
  assert.ok(first.every((r) => r.status === 'rejected' && (r.reason as RouterError).code === 'ROUTER_LOGIN_REJECTED'))
  assert.equal(logins.length, 1, 'three parallel calls, one login attempt')
  await calls()
  assert.equal(logins.length, 1, 'later calls do not reach the router either')
  assert.match(String(((await calls())[0] as PromiseRejectedResult).reason.message), /没有再次登录/)
  password = 'right'
  const after = await calls()
  assert.ok(after.every((r) => r.status === 'fulfilled'))
  assert.deepEqual(logins, ['wrong', 'right', 'right', 'right'])
})
