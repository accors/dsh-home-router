import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { measure, onLocalNetwork, parseProbe, summarize, verdict, type PathStats } from '../src/diagnose.ts'
import { createSession } from '../src/session.ts'
import { resolveSettings } from '../src/settings.ts'
import { TOOLS } from '../src/tools.ts'

const stats = (o: Partial<PathStats>): PathStats => ({ sent: 20, received: 20, fail_pct: 0, rtt_avg_ms: 5, rtt_max_ms: 9, jitter_ms: 1, ...o })

test('summary: loss, average, maximum, jitter; nothing answered gives nulls and 100% loss', () => {
  assert.deepEqual(summarize([10, 20, undefined, 10]), { sent: 4, received: 3, fail_pct: 25, rtt_avg_ms: 13.3, rtt_max_ms: 20, jitter_ms: 10 })
  assert.deepEqual(summarize([undefined, undefined]), { sent: 2, received: 0, fail_pct: 100, rtt_avg_ms: null, rtt_max_ms: null, jitter_ms: null })
  assert.equal(summarize([3]).jitter_ms, 0)
})

test('verdict: the nearest problem first; one lost reply is not a problem', () => {
  const ok = stats({})
  assert.equal(verdict(ok, ok, true), '正常')
  assert.equal(verdict(stats({ received: 19, fail_pct: 5 }), stats({ received: 19, fail_pct: 5 }), true), '正常')
  assert.match(verdict(stats({ received: 0, fail_pct: 100 }), ok, true), /本机到路由器完全不通/)
  // A lossy LAN explains a bad internet result too.
  assert.match(verdict(stats({ received: 16, fail_pct: 20 }), stats({ received: 0, fail_pct: 100 }), true), /本机到路由器的连接时有失败.*Wi-Fi/)
  assert.match(verdict(ok, stats({ received: 0, fail_pct: 100 }), true), /公网测试地址连不上/)
  assert.match(verdict(ok, stats({ received: 17, fail_pct: 15 }), true), /公网测试地址的连接时有失败/)
  assert.match(verdict(ok, stats({ jitter_ms: 35 }), true), /公网测试地址延迟或抖动高/)
  assert.match(verdict(stats({ rtt_avg_ms: 80 }), ok, true), /Wi-Fi/)
  // Not on the router's LAN (a tunnel): no verdict about the home broadband or Wi-Fi, whatever the numbers.
  assert.match(verdict(stats({ received: 16, fail_pct: 20 }), ok, false), /隧道.*不在路由器的局域网/)
  assert.match(verdict(stats({ received: 0, fail_pct: 100 }), ok, false), /不通/)
  for (const internet of [ok, stats({ jitter_ms: 35 }), stats({ received: 0, fail_pct: 100 })]) {
    const v = verdict(stats({ rtt_avg_ms: 260 }), internet, false)
    assert.match(v, /^路由器可以访问。.*不代表家里的宽带/)
    assert.doesNotMatch(v, /运营商|正常/)
  }
})

test('probe host: host, host:port, [v6]:port; anything else is refused', () => {
  assert.deepEqual(parseProbe('223.5.5.5', 443), { host: '223.5.5.5', port: 443 })
  assert.deepEqual(parseProbe('dns.example:53', 443), { host: 'dns.example', port: 53 })
  assert.deepEqual(parseProbe('[2001:db8::1]:443', 80), { host: '2001:db8::1', port: 443 })
  assert.deepEqual(parseProbe('2400:3200::1', 443), { host: '2400:3200::1', port: 443 })
  for (const bad of ['a b', 'h:0', 'h:99999', 'http://h/']) assert.equal(parseProbe(bad, 443), undefined, bad)
})

test('measure: an open port answers, a closed one is still reachable, a silent address is loss', async (t) => {
  const server = createServer((s) => s.destroy())
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.listening && new Promise<void>((r) => server.close(() => r())))
  const port = (server.address() as AddressInfo).port
  const open = await measure({ host: '127.0.0.1', port }, 3)
  assert.equal(open.received, 3)
  assert.ok(open.rtt_avg_ms !== null && open.rtt_avg_ms < 500)
  await new Promise<void>((r) => server.close(() => r()))
  assert.equal((await measure({ host: '127.0.0.1', port }, 2)).received, 2, 'refused means the host answered')
  // TEST-NET-1 (RFC 5737) is never routed: every probe times out or fails, none throws.
  const silent = await measure({ host: '192.0.2.1', port: 9 }, 2)
  assert.equal(silent.fail_pct, 100)
  assert.equal(silent.rtt_avg_ms, null)
})

test('router_diagnose needs no password, no detection and no login, and fixes its targets', async (t) => {
  let routerHits = 0
  let sentData = false
  const router = createServer((s) => {
    routerHits++
    s.on('data', () => (sentData = true))
    setTimeout(() => s.destroy(), 20)
  })
  await new Promise<void>((r) => router.listen(0, '127.0.0.1', r))
  t.after(() => new Promise<void>((r) => router.close(() => r())))
  const port = (router.address() as AddressInfo).port
  const env = join(mkdtempSync(join(tmpdir(), 'router-diag-')), '.env')
  // No password; the public target is the same local server so the test needs no internet.
  writeFileSync(env, `ROUTER_URL=http://127.0.0.1:${port}\nROUTER_PROBE_HOST=127.0.0.1:${port}\n`)
  const session = createSession(() => resolveSettings({ envFile: env, idleLogoutMs: 0 }, undefined, {}))
  const tool = TOOLS.find((x) => x.name === 'router_diagnose')!
  assert.deepEqual(Object.keys(tool.parameters), ['count'])
  const out = (await tool.execute(session, { count: 5 })) as { gateway: PathStats; internet: PathStats; verdict: string }
  assert.equal(out.gateway.received, 5)
  assert.equal(out.internet.received, 5)
  // The server sees a connection a moment after the client does.
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(routerHits, 10)
  assert.equal(sentData, false, 'connects only: no HTTP request, so no detection or login')
  // Other tools still refuse without a password.
  await assert.rejects(TOOLS.find((x) => x.name === 'router_status')!.execute(session, {}), { code: 'ROUTER_CONFIG', message: /密码/ })
})

test('loopback is not mistaken for the router being on a LAN of this machine', async () => {
  assert.equal(await onLocalNetwork('127.0.0.1'), false)
  assert.equal(await onLocalNetwork('192.0.2.1'), false)
})
