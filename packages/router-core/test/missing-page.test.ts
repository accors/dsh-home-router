// A page the router does not have must not cost a login every time it is asked for: the first miss logs in
// again in case the session expired, later misses of the same page do not.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { ZteClient } from '../src/drivers/zte/client.ts'
import { huawei } from '../src/drivers/huawei/index.ts'

async function serve(handler: (method: string, url: string, cookie: string | undefined) => [number, string, Record<string, string>?]) {
  const server = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      const [status, body, headers] = handler(req.method ?? '', req.url ?? '', req.headers.cookie)
      res.writeHead(status, { 'content-type': 'text/plain', ...headers }).end(body)
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => server.close(() => r())) }
}

test('ZTE: a missing page is confirmed with one fresh login, then reported without logging in again', async () => {
  let logins = 0
  let expired = false
  const ok = '<ajax_response_xml_root><IF_ERRORSTR>SUCC</IF_ERRORSTR><A>1</A></ajax_response_xml_root>'
  const r = await serve((method, url) => {
    if (url.includes('initial_info_json')) return [200, '{"data":{"user":"admin"}}']
    if (url.includes('login_token_json')) return [200, '{"logintoken":"1","_sessionToken":"t"}']
    if (url.includes('login_entry')) {
      logins++
      expired = false
      return [200, '{"login_need_refresh":true,"sess_token":"s"}']
    }
    if (url.includes('vue_userif_data')) return [200, '<x/>']
    if (url.includes('_tag=here')) return expired ? [404, ''] : [200, ok]
    return [method === 'GET' ? 404 : 200, '']
  })
  const c = new ZteClient({ url: r.url, password: 'pw', idleLogoutMs: 0 })
  await c.page('vueData', 'here')
  assert.equal(logins, 1)
  for (let i = 0; i < 3; i++) await assert.rejects(c.page('vueData', 'nothere'), (e: Error & { code?: string }) => e.code === 'ROUTER_NOT_SUPPORTED')
  assert.equal(logins, 2, 'one extra login to tell a missing page from an expired session, not one per call')
  // An expired session still logs in again for a page that exists.
  expired = true
  assert.deepEqual(await c.page('vueData', 'here'), { A: '1' })
  assert.equal(logins, 3)
  await r.close()
})

test('Huawei: a 404 path is confirmed with one fresh login, then reported without logging in again', async () => {
  let logins = 0
  const r = await serve((_method, url, cookie) => {
    if (url === '/html/index.html') return [200, '<meta name="csrf_param" content="p"/><meta name="csrf_token" content="t"/>']
    if (url === '/api/system/user_login_nonce') return [200, '{"err":0,"servernonce":"aabb","salt":"00ff","iterations":10,"csrf_param":"p","csrf_token":"t"}']
    if (url === '/api/system/user_login_proof') {
      logins++
      return [200, '{"err":0,"csrf_param":"p","csrf_token":"t"}', { 'set-cookie': 'SessionID_R3=good; path=/' }]
    }
    if (cookie === 'SessionID_R3=good' && url === '/api/system/HostInfo') return [200, '[]']
    return [404, '']
  })
  const d = huawei.create({ url: r.url, password: 'pw', idleLogoutMs: 0 })
  await d.raw!('system/HostInfo', {})
  assert.equal(logins, 1)
  for (let i = 0; i < 3; i++) await assert.rejects(d.raw!('ntwk/Nothing', {}), (e: Error & { code?: string }) => e.code === 'ROUTER_NOT_SUPPORTED')
  assert.equal(logins, 2)
  await d.close()
  await r.close()
})
