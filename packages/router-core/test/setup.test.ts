import assert from 'node:assert/strict'
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { RouterError } from '../src/errors.ts'
import { createSession } from '../src/session.ts'
import { parseEnv, resolveSettings } from '../src/settings.ts'
import { writeEnvValues } from '../src/setup/env-file.ts'
import { startSetupServer, type SetupInput } from '../src/setup/server.ts'
import { TOOLS } from '../src/tools.ts'

const tmpEnv = () => join(mkdtempSync(join(tmpdir(), 'router-setup-')), 'sub', '.env')

test('.env writer: replaces the keys, keeps other lines, quotes values the reader takes literally', async () => {
  const file = tmpEnv()
  await writeEnvValues(file, { ROUTER_URL: 'http://192.168.1.1' })
  writeFileSync(file, `# mine\nROUTER_PROBE_HOST=1.1.1.1:443\n${readFileSync(file, 'utf8')}export ROUTER_PASSWORD=old\nROUTER_PASSWORD=older\n`)
  const tricky = `a b #c'"\\x`
  await writeEnvValues(file, { ROUTER_URL: 'http://10.0.0.1', ROUTER_PASSWORD: tricky })
  const text = readFileSync(file, 'utf8')
  assert.equal(text.match(/ROUTER_PASSWORD/g)?.length, 1, 'duplicates dropped')
  assert.ok(text.startsWith('# mine\nROUTER_PROBE_HOST=1.1.1.1:443\n'))
  assert.deepEqual(parseEnv(text), { ROUTER_PROBE_HOST: '1.1.1.1:443', ROUTER_URL: 'http://10.0.0.1', ROUTER_PASSWORD: tricky })
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  await assert.rejects(writeEnvValues(file, { ROUTER_PASSWORD: 'a\nROUTER_URL=x' }), /换行/)
})

test('.env writer replaces the file atomically: a file that was readable by others ends up 600, no temp files left', async () => {
  const file = tmpEnv()
  await writeEnvValues(file, { ROUTER_URL: 'http://192.168.1.1' })
  if (process.platform !== 'win32') chmodSync(file, 0o644)
  // Concurrent writers each replace the whole file; the result is one of them, never a mix or a torn file.
  await Promise.all(['a', 'b', 'c'].map((p) => writeEnvValues(file, { ROUTER_PASSWORD: p })))
  const env = parseEnv(readFileSync(file, 'utf8'))
  assert.equal(env.ROUTER_URL, 'http://192.168.1.1')
  assert.ok(['a', 'b', 'c'].includes(env.ROUTER_PASSWORD!))
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(dirname(file)), ['.env'])
})

test('.env writer keeps a symlinked .env a link and writes the file it points to', { skip: process.platform === 'win32' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'router-setup-'))
  mkdirSync(join(root, 'dotfiles'))
  mkdirSync(join(root, 'config'))
  const real = join(root, 'dotfiles', 'router.env')
  writeFileSync(real, '# kept\nROUTER_URL=http://192.168.1.1\n')
  // A relative link to a relative link, as stow makes them.
  symlinkSync('../dotfiles/router.env', join(root, 'config', 'middle.env'))
  symlinkSync('middle.env', join(root, 'config', '.env'))
  await writeEnvValues(join(root, 'config', '.env'), { ROUTER_PASSWORD: 'pw' })
  assert.ok(lstatSync(join(root, 'config', '.env')).isSymbolicLink())
  assert.ok(lstatSync(join(root, 'config', 'middle.env')).isSymbolicLink())
  assert.deepEqual(parseEnv(readFileSync(real, 'utf8')), { ROUTER_URL: 'http://192.168.1.1', ROUTER_PASSWORD: 'pw' })
  assert.ok(readFileSync(real, 'utf8').startsWith('# kept\n'))
  // A link whose target does not exist yet creates the target.
  symlinkSync('../dotfiles/new.env', join(root, 'config', 'dangling.env'))
  await writeEnvValues(join(root, 'config', 'dangling.env'), { ROUTER_URL: 'http://10.0.0.1' })
  assert.ok(lstatSync(join(root, 'config', 'dangling.env')).isSymbolicLink())
  assert.equal(parseEnv(readFileSync(join(root, 'dotfiles', 'new.env'), 'utf8')).ROUTER_URL, 'http://10.0.0.1')
  // A loop is refused instead of spinning.
  symlinkSync('loop-b', join(root, 'config', 'loop-a'))
  symlinkSync('loop-a', join(root, 'config', 'loop-b'))
  await assert.rejects(writeEnvValues(join(root, 'config', 'loop-a'), { ROUTER_URL: 'http://10.0.0.1' }), /符号链接/)
})

/** A raw request, so the Host and Origin headers can be set. */
function raw(url: string, opts: { method?: string; host?: string; origin?: string; body?: string } = {}): Promise<{ status: number; body: string; headers: Record<string, unknown> }> {
  const u = new URL(url)
  return new Promise((resolve, reject) => {
    const req = request({
      host: u.hostname, port: u.port, path: u.pathname, method: opts.method ?? 'GET',
      headers: { host: opts.host ?? u.host, ...(opts.origin ? { origin: opts.origin } : {}), ...(opts.body ? { 'content-type': 'application/json' } : {}) },
    }, (res) => {
      let body = ''
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }))
    })
    req.on('error', reject)
    req.end(opts.body)
  })
}

test('setup page: token, Host and Origin checks; discovery; one login per save; saves only after it succeeds', async () => {
  const envFile = tmpEnv()
  const tries: SetupInput[] = []
  const page = await startSetupServer({
    target: { envFile, passwordKey: 'ROUTER_PASSWORD' },
    env: {},
    discover: async () => [{ url: 'http://192.168.31.1', driver: 'xiaomi', label: '小米' }],
    verify: async (input) => {
      tries.push(input)
      if (input.password !== 'right pw') throw new RouterError('路由器拒绝登录', 'ROUTER_LOGIN_REJECTED')
      return { driver: 'xiaomi', label: '小米', online: 7 }
    },
  })
  const u = new URL(page.url)
  const html = await raw(page.url)
  assert.equal(html.status, 200)
  assert.match(String(html.headers['content-security-policy']), /default-src 'none'/)
  assert.match(html.body, /type="password"/)
  assert.equal((await raw(`${u.origin}/wrongtoken/`)).status, 404)
  assert.equal((await raw(page.url, { host: `evil.example:${u.port}` })).status, 403, 'DNS rebinding')
  assert.deepEqual(JSON.parse((await raw(`${page.url}discover`)).body), [{ url: 'http://192.168.31.1', driver: 'xiaomi', label: '小米' }])

  const save = (body: object, origin = u.origin) => raw(`${page.url}save`, { method: 'POST', origin, body: JSON.stringify(body) }).then((r) => ({ status: r.status, ...JSON.parse(r.body) }))
  assert.equal((await save({ url: 'http://x', password: 'p' }, 'http://evil.example')).status, 403)
  assert.match((await save({ url: 'not a url', password: 'p' })).message, /格式/)
  const wrong = await save({ url: '192.168.31.1', password: 'wrong' })
  assert.deepEqual([wrong.ok, wrong.code], [false, 'ROUTER_LOGIN_REJECTED'])
  assert.throws(() => readFileSync(envFile), 'nothing written after a rejected login')
  // A second try right away is refused: one login per few seconds at most.
  assert.equal((await save({ url: '192.168.31.1', password: 'right pw' })).status, 429)
  await new Promise((r) => setTimeout(r, 3100))
  const ok = await save({ url: '192.168.31.1/', password: 'right pw' })
  assert.deepEqual([ok.ok, ok.label, ok.online], [true, '小米', 7])
  assert.deepEqual(tries.map((t) => [t.url, t.password]), [['http://192.168.31.1', 'wrong'], ['http://192.168.31.1', 'right pw']])
  assert.deepEqual(parseEnv(readFileSync(envFile, 'utf8')), { ROUTER_URL: 'http://192.168.31.1', ROUTER_PASSWORD: 'right pw' })
  assert.deepEqual(await page.done, { driver: 'xiaomi', label: '小米', online: 7 })
  await assert.rejects(raw(page.url), 'closed after saving')
})

test('setup page: an oversized upload is cut off instead of read to the end', async () => {
  const page = await startSetupServer({ target: { envFile: tmpEnv(), passwordKey: 'ROUTER_PASSWORD' }, env: {}, discover: async () => [], verify: async () => ({ driver: 'x', label: 'X' }) })
  const u = new URL(page.url)
  let sent = 0
  const outcome = await new Promise<string>((resolve) => {
    const req = request({ host: u.hostname, port: u.port, path: `${u.pathname}save`, method: 'POST', headers: { host: u.host, 'content-type': 'application/json' } })
    req.on('response', (res) => res.resume().on('end', () => resolve('answered')))
    req.on('error', () => resolve('cut off'))
    const chunk = 'x'.repeat(64 * 1024)
    const pump = () => {
      while (sent < 64 * 1024 * 1024) {
        sent += chunk.length
        if (!req.write(chunk)) return void req.once('drain', pump)
      }
      req.end()
    }
    pump()
  })
  assert.ok(sent < 64 * 1024 * 1024, `stopped after ${sent} bytes (${outcome})`)
  page.close()
})

test('a missing address or password comes back with the setup link, the same one each time', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'router-setup-'))
  const env = join(dir, '.env')
  writeFileSync(env, 'ROUTER_URL=http://127.0.0.1:9\n')
  const session = createSession(() => resolveSettings({ envFile: env, idleLogoutMs: 0 }, undefined, {}))
  const status = TOOLS.find((t) => t.name === 'router_status')!
  const link = async () => {
    try {
      await status.execute(session, {})
    } catch (err) {
      assert.equal((err as RouterError).code, 'ROUTER_CONFIG')
      return /http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\//.exec((err as Error).message)?.[0]
    }
  }
  const first = await link()
  assert.ok(first, 'link in the message')
  assert.equal(await link(), first)
  assert.equal((await raw(first!)).status, 200)
  // Other configuration errors (a malformed address) get no link.
  writeFileSync(env, 'ROUTER_URL=ftp://x\nROUTER_PASSWORD=p\n')
  await assert.rejects(status.execute(session, {}), (err: Error) => !/127\.0\.0\.1/.test(err.message))
})

test('setup page: a fixed port is used, and a taken one is reported', async () => {
  const opts = { target: { envFile: tmpEnv(), passwordKey: 'ROUTER_PASSWORD' }, env: {}, discover: async () => [], verify: async () => ({ driver: 'x', label: 'X' }) }
  const first = await startSetupServer(opts)
  const port = Number(new URL(first.url).port)
  first.close()
  const page = await startSetupServer({ ...opts, port })
  assert.equal(new URL(page.url).port, String(port))
  await assert.rejects(startSetupServer({ ...opts, port }), (e: RouterError) => e.code === 'ROUTER_CONFIG' && e.message.includes(String(port)))
  page.close()
})
