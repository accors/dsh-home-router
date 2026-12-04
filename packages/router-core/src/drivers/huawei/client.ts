/**
 * Huawei home and mesh routers (AX / BE series, Mesh, web UI at 192.168.3.1): the session is a cookie,
 * writes need a CSRF pair taken from the index page, reads are GET /api/<area>/<name> returning JSON.
 * Login is SCRAM-SHA256 in two steps (user_login_nonce, user_login_proof).
 * Learned from the MIT-licensed huawei_mesh_router project (AX3, Mesh 3, Mesh 7, ...);
 * Huawei publishes no firmware images, and this has not been run against a live router.
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto'
import { RouterError } from '../../errors.ts'
import type { DriverOptions, Json } from '../../types.ts'
import { isObj, request, Session, type HttpResponse } from '../http.ts'

/** SCRAM client proof: ClientKey XOR HMAC(authMessage, H(ClientKey)), with the password salted by PBKDF2-SHA256. */
export function clientProof(password: string, saltHex: string, iterations: number, firstNonce: string, serverNonce: string): string {
  const salted = pbkdf2Sync(password, Buffer.from(saltHex, 'hex'), iterations, 32, 'sha256')
  const clientKey = createHmac('sha256', 'Client Key').update(salted).digest()
  const storedKey = createHash('sha256').update(clientKey).digest()
  // The web UI keys the HMAC with the auth message and signs the stored key.
  const signature = createHmac('sha256', `${firstNonce},${serverNonce},${serverNonce}`).update(storedKey).digest()
  return Buffer.from(clientKey.map((b, i) => b ^ signature[i]!)).toString('hex')
}

type Csrf = { csrf_param: string; csrf_token: string }

export class HuaweiClient {
  private cookies = new Map<string, string>()
  private csrf: Csrf | undefined
  private loggedIn = false
  /** Paths that answered 404 right after a login: asking again must not log in again. */
  private readonly missing = new Set<string>()
  private readonly base: URL
  private readonly opts: DriverOptions
  private readonly session: Session

  constructor(opts: DriverOptions) {
    this.opts = opts
    this.base = new URL(opts.url)
    this.session = new Session(opts.idleLogoutMs, () => this.logout())
  }

  private async send(method: 'GET' | 'POST', path: string, body?: Record<string, Json>, signal?: AbortSignal): Promise<HttpResponse> {
    const cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
    const r = await request(this.opts, method, new URL(path, this.base),
      body && { type: 'application/json;charset=UTF-8', text: JSON.stringify(body) }, signal, cookie ? { cookie } : {})
    for (const c of r.cookies) {
      const m = /^([^=;\s]+)=([^;]*)/.exec(c)
      if (m) this.cookies.set(m[1]!, m[2]!)
    }
    return r
  }

  /** JSON object or array; a reply also hands over the next CSRF pair. */
  private parse(r: HttpResponse, what: string): Json {
    let v: Json
    try {
      v = JSON.parse(r.body) as Json
    } catch {
      throw new RouterError(`${what} 返回了非 JSON 数据 (HTTP ${r.status})，可能不是华为路由器的管理界面`, 'ROUTER_HTTP')
    }
    if (isObj(v) && typeof v.csrf_param === 'string' && typeof v.csrf_token === 'string') {
      this.csrf = { csrf_param: v.csrf_param, csrf_token: v.csrf_token }
    }
    return v
  }

  /** Logs in the way the web UI does. Never retries: repeated wrong passwords lock the login. */
  private async login(signal?: AbortSignal): Promise<void> {
    this.loggedIn = false
    this.cookies.clear()
    this.csrf = undefined
    const index = await this.send('GET', '/html/index.html', undefined, signal)
    const meta = (name: string) => new RegExp(`<meta name="${name}" content="([^"]+)"`).exec(index.body)?.[1]
    const param = meta('csrf_param')
    const token = meta('csrf_token')
    if (!param || !token) throw new RouterError('管理页面里没有找到 CSRF 参数，可能不是华为路由器', 'ROUTER_NOT_SUPPORTED')
    this.csrf = { csrf_param: param, csrf_token: token }

    const firstNonce = randomBytes(32).toString('hex')
    const step1 = this.parse(await this.send('POST', '/api/system/user_login_nonce',
      { csrf: this.csrf, data: { username: this.opts.username || 'admin', firstnonce: firstNonce } }, signal), '登录接口')
    const r1 = isObj(step1) ? step1 : {}
    this.rejectOnError(r1)
    const { servernonce, salt, iterations } = r1
    if (typeof servernonce !== 'string' || typeof salt !== 'string' || !Number.isFinite(Number(iterations))) {
      throw new RouterError('登录接口没有返回 SCRAM 参数，可能是不支持的华为固件', 'ROUTER_NOT_SUPPORTED')
    }
    const proof = clientProof(this.opts.password, salt, Number(iterations), firstNonce, servernonce)
    const step2 = this.parse(await this.send('POST', '/api/system/user_login_proof',
      { csrf: this.csrf, data: { clientproof: proof, finalnonce: servernonce } }, signal), '登录接口')
    this.rejectOnError(isObj(step2) ? step2 : {})
    this.loggedIn = true
  }

  private rejectOnError(res: Record<string, Json>): void {
    const code = res.err ?? res.errcode
    if (code === undefined || code === 0 || code === '0') return
    const detail = [res.errorCategory, res.count !== undefined ? `剩余次数 ${String(res.count)}` : undefined].filter(Boolean).join('，')
    throw new RouterError(
      `路由器拒绝登录（code=${String(code)}${detail ? `，${detail}` : ''}）。多次输错会锁定登录，因此不会自动重试，请检查管理密码`,
      'ROUTER_LOGIN_REJECTED',
    )
  }

  /**
   * One read. An expired session shows up as HTTP 404 or, for some pages, a placeholder "-" in a key field
   * (`unauthed`); then it logs in once more.
   */
  get(path: string, signal?: AbortSignal, unauthed: (v: Json) => boolean = () => false): Promise<Json> {
    return this.session.run(async () => {
      let fresh = false
      if (!this.loggedIn) {
        await this.login(signal)
        fresh = true
      }
      const once = async () => {
        const r = await this.send('GET', `/api/${path}`, undefined, signal)
        return { r, v: r.status === 404 ? null : this.parse(r, path) }
      }
      let { r, v } = await once()
      if (!fresh && ((r.status === 404 && !this.missing.has(path)) || unauthed(v))) {
        await this.login(signal)
        ;({ r, v } = await once())
        fresh = true
      }
      if (r.status === 404) {
        if (fresh) this.missing.add(path)
        throw new RouterError(`本型号没有接口 ${path}`, 'ROUTER_NOT_SUPPORTED')
      }
      this.missing.delete(path)
      if (isObj(v)) {
        const code = v.err ?? v.errcode
        if (code !== undefined && code !== 0 && code !== '0') {
          throw new RouterError(`读取 ${path} 失败（code=${String(code)}）`, 'ROUTER_PAGE_ERROR')
        }
      }
      return v
    })
  }

  /** Best-effort logout, the same call the web UI makes, so the plugin does not hold an admin session. */
  logout(): Promise<void> {
    return this.session.end(async () => {
      if (!this.loggedIn) return
      this.loggedIn = false
      try {
        await this.send('POST', '/api/system/user_logout', { csrf: this.csrf ?? null })
      } catch {
        // The session expires on its own.
      }
      this.cookies.clear()
    })
  }
}
