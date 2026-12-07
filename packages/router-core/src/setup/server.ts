/**
 * The setup page: a form on this machine where the user enters the router's address and password, so the
 * password goes from the browser straight into the .env file and never through the AI assistant.
 * - Listens on 127.0.0.1 only; every path carries a random token, and other Host or Origin headers are refused.
 * - Saving logs in once to check the password (no retries: routers lock logins), writes the file, then closes.
 * - The page can write settings but never reads them back.
 */
import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { detectDriver } from '../drivers/detect.ts'
import { RouterError, type SetupTarget } from '../errors.ts'
import { discoverRouters, type Found } from './discover.ts'
import { writeEnvValues } from './env-file.ts'
import { PAGE } from './page.ts'

export interface SetupInput {
  url: string
  password: string
  username?: string
}

export interface Verified {
  driver: string
  label: string
  online?: number
}

export interface SetupOptions {
  target: SetupTarget
  /** Checked for variables that would override what the page writes. */
  env?: NodeJS.ProcessEnv
  /** Logs in once and reads the status; injectable for tests. */
  verify?: (input: SetupInput, signal: AbortSignal) => Promise<Verified>
  discover?: (signal: AbortSignal) => Promise<Found[]>
  /** How long the page stays open without a successful save. */
  lifetimeMs?: number
  /** A fixed port, so a tunnel to a remote host can be set up in advance; default: any free port. */
  port?: number
}

export interface SetupServer {
  url: string
  /** Settles when the settings are saved (the result) or the page closes without them (undefined). */
  done: Promise<Verified | undefined>
  close(): void
}

export const SETUP_LIFETIME_MS = 30 * 60_000

async function verifyLogin(input: SetupInput, signal: AbortSignal): Promise<Verified> {
  const def = await detectDriver({ url: input.url }, signal)
  const driver = def.create({ url: input.url, password: input.password, username: input.username, idleLogoutMs: 0 })
  try {
    const status = await driver.status(signal)
    return { driver: def.id, label: def.label, ...(typeof status.online_devices === 'number' ? { online: status.online_devices } : {}) }
  } finally {
    await driver.close()
  }
}

function readBody(req: IncomingMessage, limit = 8192): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (c: string) => {
      body += c
      if (body.length > limit) {
        reject(new RouterError('请求太大', 'ROUTER_CONFIG'))
        // Stop reading: an endless upload must not keep filling memory.
        req.destroy()
      }
    })
    req.on('end', () => resolve(body))
    req.on('error', reject)
  })
}

export async function startSetupServer(opts: SetupOptions): Promise<SetupServer> {
  const token = randomBytes(16).toString('hex')
  const verify = opts.verify ?? verifyLogin
  const discover = opts.discover ?? ((signal: AbortSignal) => discoverRouters(2500, signal))
  const abort = new AbortController()
  let found: Promise<Found[]> | undefined
  let busy = false
  let lastTry = 0
  let finish: (v: Verified | undefined) => void = () => {}
  const done = new Promise<Verified | undefined>((r) => (finish = r))
  let origin = ''

  const json = (res: ServerResponse, status: number, body: unknown) =>
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body))

  async function save(req: IncomingMessage, res: ServerResponse) {
    if (req.headers.origin && req.headers.origin !== origin) return json(res, 403, { ok: false, message: '来源不对' })
    if (busy) return json(res, 429, { ok: false, message: '上一次还没结束，请稍等' })
    busy = true
    try {
      const raw = JSON.parse(await readBody(req)) as Record<string, unknown>
      let url = String(raw.url ?? '').trim().replace(/\/+$/, '')
      if (url && !/^https?:\/\//i.test(url)) url = `http://${url}`
      const password = String(raw.password ?? '')
      const username = String(raw.username ?? '').trim()
      if (!/^https?:\/\/[^/\s]+$/i.test(url)) return json(res, 400, { ok: false, message: '管理地址的格式不对，例如 http://192.168.1.1' })
      if (!password) return json(res, 400, { ok: false, message: '请填写管理密码' })
      // Only login attempts count: a few seconds between them, so a stuck key cannot lock the router.
      if (Date.now() - lastTry < 3000) return json(res, 429, { ok: false, message: '请过几秒再试' })
      lastTry = Date.now()
      const result = await verify({ url, password, ...(username ? { username } : {}) }, abort.signal)
      await writeEnvValues(opts.target.envFile, {
        ROUTER_URL: url,
        [opts.target.passwordKey]: password,
        ...(username ? { ROUTER_USERNAME: username } : {}),
      })
      const env = opts.env ?? process.env
      const overridden = ['ROUTER_URL', opts.target.passwordKey].filter((k) => env[k])
      // Close as soon as the answer is out: the page has done its job.
      res.once('finish', close)
      json(res, 200, {
        ok: true,
        ...result,
        ...(overridden.length ? { note: `注意：环境变量 ${overridden.join('、')} 已经设置，它会优先于刚保存的内容。` } : {}),
      })
      finish(result)
    } catch (err) {
      if (err instanceof RouterError) return json(res, 200, { ok: false, code: err.code, message: err.message })
      if (err instanceof SyntaxError) return json(res, 400, { ok: false, message: '请求格式不对' })
      json(res, 500, { ok: false, message: `保存失败：${(err as Error).message}` })
    } finally {
      busy = false
    }
  }

  const server = createServer((req, res) => {
    // A page on another site cannot reach us through a DNS name pointing at 127.0.0.1 (DNS rebinding).
    if (req.headers.host !== origin.slice('http://'.length)) return res.writeHead(403).end()
    const path = new URL(req.url ?? '/', origin).pathname
    if (req.method === 'GET' && path === `/${token}/`) {
      return res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'",
      }).end(PAGE)
    }
    if (req.method === 'GET' && path === `/${token}/discover`) {
      found ??= discover(abort.signal).catch(() => [])
      void found.then((list) => json(res, 200, list))
      return
    }
    if (req.method === 'POST' && path === `/${token}/save`) return void save(req, res)
    res.writeHead(404).end()
  })

  await new Promise<void>((resolve, reject) => {
    const failed = (err: NodeJS.ErrnoException) =>
      reject(err.code === 'EADDRINUSE' ? new RouterError(`端口 ${opts.port} 已被占用，换一个端口`, 'ROUTER_CONFIG') : err)
    server.once('error', failed)
    server.listen(opts.port ?? 0, '127.0.0.1', () => {
      server.off('error', failed)
      resolve()
    })
  })
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  server.unref()
  const timer = setTimeout(close, opts.lifetimeMs ?? SETUP_LIFETIME_MS)
  timer.unref()

  function close() {
    clearTimeout(timer)
    abort.abort()
    server.close()
    server.closeAllConnections()
    finish(undefined)
  }

  return { url: `${origin}/${token}/`, done, close }
}
