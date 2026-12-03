/**
 * Xiaomi routers (MiWiFi): /cgi-bin/luci/api/xqsystem/login gives a token, then every read is
 * GET /cgi-bin/luci/;stok=<token>/api/<module>/<method>. Learned from the official firmware images'
 * plain-text admin pages (RD03, RA72, RD16, RP04); not yet checked against a live router.
 */
import { createHash, randomInt } from 'node:crypto'
import { RouterError } from '../../errors.ts'
import type { DriverOptions, Json } from '../../types.ts'
import { num, parseJson, request, Session } from '../http.ts'

/** The fixed key the web UI mixes into the password hash. */
const KEY = 'a2ffa5c9be07488bbb04a3a47d3c5f6a'

/** hash(nonce + hash(password + key)); SHA-256 when the router reports newEncryptMode, else SHA-1. */
export function hashPassword(password: string, nonce: string, sha256: boolean): string {
  const h = (s: string) => createHash(sha256 ? 'sha256' : 'sha1').update(s).digest('hex')
  return h(nonce + h(password + KEY))
}

/** The web UI's nonce: type 0, an empty device id, the time in seconds and a random number. */
export const makeNonce = (now = Date.now()) => `0__${Math.floor(now / 1000)}_${randomInt(10000)}`

export class XiaomiClient {
  private token = ''
  private readonly base: URL
  private readonly opts: DriverOptions
  private readonly session: Session

  constructor(opts: DriverOptions) {
    this.opts = opts
    this.base = new URL(opts.url)
    this.session = new Session(opts.idleLogoutMs, () => this.logout())
  }

  private url(path: string, params?: Record<string, string>): URL {
    const u = new URL(path, this.base)
    for (const [k, v] of Object.entries(params ?? {})) u.searchParams.set(k, v)
    return u
  }

  /** Logs in the way the web UI does. Never retries: repeated wrong passwords lock the login. */
  private async login(signal?: AbortSignal): Promise<void> {
    this.token = ''
    // Unauthenticated; says which hash the router expects.
    const init = parseJson(await request(this.opts, 'GET', this.url('/cgi-bin/luci/api/xqsystem/init_info'), undefined, signal), 'init_info')
    const nonce = makeNonce()
    const form = new URLSearchParams({
      username: this.opts.username || 'admin',
      password: hashPassword(this.opts.password, nonce, num(init.newEncryptMode) === 1),
      logtype: '2',
      nonce,
    })
    const r = await request(this.opts, 'POST', this.url('/cgi-bin/luci/api/xqsystem/login'),
      { type: 'application/x-www-form-urlencoded', text: form.toString() }, signal)
    const res = parseJson(r, '登录接口')
    if (num(res.code) === 0 && typeof res.token === 'string' && res.token) {
      this.token = res.token
      return
    }
    if (r.status === 403 || num(res.code) === 403) {
      throw new RouterError('路由器暂时拒绝登录（可能已被锁定），请稍后在浏览器中确认后再试', 'ROUTER_LOGIN_LOCKED')
    }
    throw new RouterError(
      `路由器拒绝登录（code=${String(res.code ?? '?')}${typeof res.msg === 'string' ? `，${res.msg}` : ''}）。多次输错会锁定登录，因此不会自动重试，请检查管理密码`,
      'ROUTER_LOGIN_REJECTED',
    )
  }

  /** One read; logs in when needed and once more if the token expired. */
  get(module: string, method: string, params: Record<string, string> = {}, signal?: AbortSignal): Promise<Record<string, Json>> {
    return this.session.run(async () => {
      let fresh = false
      if (!this.token) {
        await this.login(signal)
        fresh = true
      }
      const send = async () => {
        const r = await request(this.opts, 'GET', this.url(`/cgi-bin/luci/;stok=${this.token}/api/${module}/${method}`, params), undefined, signal)
        return { r, res: r.status === 401 ? { code: 401 } : parseJson(r, `${module}/${method}`) }
      }
      let { r, res } = await send()
      if (!fresh && (r.status === 401 || num(res.code) === 401)) {
        await this.login(signal)
        ;({ r, res } = await send())
      }
      if (r.status === 404) throw new RouterError(`本型号没有接口 ${module}/${method}`, 'ROUTER_NOT_SUPPORTED')
      if (num(res.code) !== 0) {
        throw new RouterError(`${module}/${method} 失败（code=${String(res.code ?? '?')}${typeof res.msg === 'string' ? `，${res.msg}` : ''}）`, 'ROUTER_PAGE_ERROR')
      }
      delete res.code
      return res
    })
  }

  logout(): Promise<void> {
    return this.session.end(async () => {
      if (!this.token) return
      const token = this.token
      this.token = ''
      try {
        await request(this.opts, 'GET', this.url(`/cgi-bin/luci/;stok=${token}/web/logout`))
      } catch {
        // The token expires on its own.
      }
    })
  }
}
