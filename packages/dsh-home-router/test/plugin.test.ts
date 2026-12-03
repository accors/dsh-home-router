import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { projectToolSchema, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { apply, Config } from '../src/plugin.ts'

function load(config: Record<string, unknown>, services: Record<string, unknown> = {}) {
  const tools = new Map<string, ToolDefinition>()
  const disposers: (() => void)[] = []
  const ctx = {
    tools: { register: (d: ToolDefinition) => (tools.set(d.name, d), () => tools.delete(d.name)) },
    effect: (fn: () => () => void) => disposers.push(fn()),
    get: (name: string) => services[name],
    // Runs the callback at once when every named service is present, like cordis does once they are.
    inject: (names: string[], fn: (c: unknown) => void) => {
      if (names.every((n) => services[n] !== undefined)) fn({ ...ctx, ...services })
    },
  }
  apply(ctx as never, Config(config) as never)
  return { tools, dispose: () => disposers.forEach((d) => d()) }
}

const exec = () => ({ signal: new AbortController().signal }) as never

// An empty .env and no ROUTER_* variables: nothing may reach the network.
const emptyEnv = join(mkdtempSync(join(tmpdir(), 'router-plugin-')), '.env')
writeFileSync(emptyEnv, '')
for (const k of Object.keys(process.env)) if (k.startsWith('ROUTER_')) delete process.env[k]

test('registers the documented tools with model-visible schemas', () => {
  const { tools } = load({ envFile: emptyEnv })
  assert.deepEqual([...tools.keys()].sort(), [
    'router_device', 'router_devices', 'router_diagnose', 'router_info', 'router_ports', 'router_raw', 'router_status', 'router_topology', 'router_wan', 'router_wifi',
  ])
  for (const d of tools.values()) {
    const s = projectToolSchema(d, true)
    assert.ok(s.description && s.description.length > 10, d.name)
    assert.equal(typeof d.output.render, 'function')
  }
})

test('config schema fills defaults', () => {
  // Volatile fields arrive as live references, as the Loader hands them over.
  const raw = Config({}) as Record<string, { get(): unknown }>
  const c = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v.get()]))
  assert.equal(c.driver, 'auto')
  assert.equal(c.passwordRef, 'ROUTER_PASSWORD')
  assert.equal(c.insecure, false)
  assert.equal(c.timeoutMs, 15000)
  assert.equal(c.idleLogoutMs, 60000)
  assert.throws(() => Config({ driver: 'nope' }))
})

test('argument validation runs before any request', async () => {
  const { tools } = load({ envFile: emptyEnv })
  await assert.rejects(tools.get('router_device')!.execute({}, exec()), (e: Error) => e.name === 'ToolArgsError')
  await assert.rejects(tools.get('router_raw')!.execute({}, exec()), (e: Error) => e.name === 'ToolArgsError')
})

test('missing settings surface as ROUTER_CONFIG at call time, not at load time', async () => {
  const { tools, dispose } = load({ envFile: emptyEnv })
  await assert.rejects(tools.get('router_status')!.execute({}, exec()), { code: 'ROUTER_CONFIG', message: /地址/ })
  dispose()
})

test('password is looked up in the credential store under the configured reference', async () => {
  const asked: string[] = []
  const credentials = { resolve: async (ref: string) => (asked.push(ref), undefined) }
  const { tools } = load({ envFile: emptyEnv, url: 'http://127.0.0.1:9', passwordRef: 'HOME_PW' }, { credentials })
  await assert.rejects(tools.get('router_status')!.execute({}, exec()), { code: 'ROUTER_CONFIG', message: /HOME_PW/ })
  assert.deepEqual(asked, ['HOME_PW'])
  const bad = load({ envFile: emptyEnv, url: 'http://127.0.0.1:9', passwordRef: 'not valid' }, { credentials })
  await assert.rejects(bad.tools.get('router_status')!.execute({}, exec()), { code: 'ROUTER_CONFIG', message: /引用名/ })
})

test('the router tab route is owner-route shaped and reports a missing address without a request', async () => {
  const routes: { path: string; methods: readonly string[]; fetch: (r: Request) => Promise<Response> }[] = []
  const connection = { fetch: { register: (r: (typeof routes)[number]) => (routes.push(r), async () => {}) } }
  const { dispose } = load({ envFile: emptyEnv }, { connection })
  assert.deepEqual(routes.map((r) => [r.path, r.methods]), [['/api/home-router/overview', ['GET']]])
  const res = await routes[0]!.fetch(new Request('http://localhost/api/home-router/overview'))
  assert.equal(res.headers.get('cache-control'), 'no-store')
  const body = await res.json()
  assert.equal(body.ok, false)
  assert.equal(body.code, 'ROUTER_CONFIG')
  dispose()
})

test('hosts without the Connection service still load the tools', () => {
  const { tools } = load({ envFile: emptyEnv })
  assert.equal(tools.size, 10)
})
