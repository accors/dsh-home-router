import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { MAX_RESPONSE_BYTES, request } from '../src/drivers/http.ts'

async function serve(t: { after: (fn: () => void) => void }, handler: Parameters<typeof createServer>[1]): Promise<URL> {
  const server: Server = createServer(handler)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/x`)
}

test('a response larger than the cap is cut off with ROUTER_HTTP', async (t) => {
  const chunk = Buffer.alloc(1 << 20, 97)
  const url = await serve(t, (_req, res) => {
    res.writeHead(200)
    let sent = 0
    const pump = () => {
      while (sent <= MAX_RESPONSE_BYTES + chunk.length) {
        sent += chunk.length
        if (!res.write(chunk)) return void res.once('drain', pump)
      }
      res.end()
    }
    pump()
  })
  await assert.rejects(request({ url: url.origin }, 'GET', url), { code: 'ROUTER_HTTP', message: /MiB/ })
})

test('a router that keeps trickling data hits the overall deadline', async (t) => {
  const url = await serve(t, (_req, res) => {
    res.writeHead(200)
    const timer = setInterval(() => res.write('.'), 50)
    res.on('close', () => clearInterval(timer))
  })
  const started = Date.now()
  // Never silent for 200 ms, so only the deadline (twice the timeout) can end it.
  await assert.rejects(request({ url: url.origin, timeoutMs: 200 }, 'GET', url), { code: 'ROUTER_NETWORK', message: /超时/ })
  assert.ok(Date.now() - started < 2000)
})

test('a normal response still comes through', async (t) => {
  const url = await serve(t, (_req, res) => res.end('{"ok":1}'))
  assert.equal((await request({ url: url.origin }, 'GET', url)).body, '{"ok":1}')
})
