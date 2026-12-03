/**
 * TP-Link China home routers with the "dynaform" web UI (tplogin.cn): every call is a JSON POST,
 * the login to "/" and the rest to /stok=<token>/ds. Learned from the official firmware images'
 * front end (XDR3010 V8, XDR6010 V2, XDR6060 V1, XDR6080 V1); not yet checked against a live router.
 */
import { createHash } from 'node:crypto'
import { RouterError } from '../../errors.ts'
import type { DriverOptions, Json } from '../../types.ts'
import { isObj, num, parseJson, request, Session } from '../http.ts'

/** Error codes the web UI checks (web-static error constants). */
export const E = {
  NONE: 0,
  UNAUTH: -40401,
  SESSION_TIMEOUT: -40403,
  LOCKED: -40404,
  CLIENT_FULL: -40406,
  LOCKED_FOREVER: -40408,
} as const

// The web UI's password encoding: each character pair is XORed and mapped into a fixed dictionary.
const KEY = 'RDpbLfCPsJZ7fiv'
const DICT =
  'yLwVl0zKqws7LgKPRQ84Mdt708T1qQ3Ha7xv3H7NyU84p21BriUWBU43odz3iP4rBL3cD02KZciXTysVXiV8ngg6vL48rPJyAUw0HurW20xqxv9aYb4M9wK1Ae0wlro510qXeU07kV57fQMc8L6aLgMLwygtc0F10a0Dg70TOoouyFhdysuRMO51yY5ZlOZZLEal1h0t9YQW0Ko7oBwmCAHoic4HYbUyVeU3sfQ1xtXcPcf1aT303wAQhv66qzW'

export function encodePassword(password: string): string {
  let out = ''
  for (let i = 0; i < Math.max(KEY.length, password.length); i++) {
    const a = i < KEY.length ? KEY.charCodeAt(i) : 187
    const b = i < password.length ? password.charCodeAt(i) : 187
    out += DICT.charAt((a ^ b) % DICT.length)
  }
  return out
}

/** A "get" request body: module → { name: section(s) } or { table: section(s) }. */
export type Query = Record<string, { name?: string | string[]; table?: string | string[] }>

export class TplinkClient {
  private stok = ''
  private readonly base: URL
  private readonly opts: DriverOptions
  private readonly session: Session

  constructor(opts: DriverOptions) {
    this.opts = opts
    this.base = new URL(opts.url)
    this.session = new Session(opts.idleLogoutMs, () => this.logout())
  }

  private async post(path: string, body: Record<string, Json>, signal?: AbortSignal): Promise<Record<string, Json>> {
    const r = await request(this.opts, 'POST', new URL(path, this.base), { type: 'application/json; charset=UTF-8', text: JSON.stringify(body) }, signal)
    return parseJson(r, path.startsWith('/stok=') ? 'ds 接口' : '登录接口')
  }

  /** Logs in the way the web UI does. Never retries: a few wrong passwords lock the login. */
  private async login(signal?: AbortSignal): Promise<void> {
    this.stok = ''
    // Newer firmware (e.g. 7DR series) hands out a nonce and wants md5(password:nonce); older firmware
    // answers this probe with an error and takes the encoded password.
    const probe = await this.post('/', { method: 'do', user_management: { get_encrypt_info: null } }, signal)
      .catch((err: Error) => (err.name === 'AbortError' ? Promise.reject(err) : ({} as Record<string, Json>)))
    const types = ([] as Json[]).concat(probe.encrypt_type ?? []).map(String)
    const nonce = typeof probe.nonce === 'string' ? probe.nonce : ''
    const login: Record<string, Json> =
      num(probe.error_code) === E.NONE && types.includes('3') && nonce
        ? { password: createHash('md5').update(`${this.opts.password}:${nonce}`).digest('hex'), encrypt_type: '3' }
        : { password: encodePassword(this.opts.password) }
    if (this.opts.username) login.username = this.opts.username
    const res = await this.post('/', { method: 'do', login }, signal)
    const code = num(res.error_code)
    if (code === E.NONE && typeof res.stok === 'string' && res.stok) {
      this.stok = decodeURIComponent(res.stok)
      return
    }
    const data = isObj(res.data) ? res.data : {}
    if (code === E.LOCKED || code === E.LOCKED_FOREVER) {
      throw new RouterError('路由器登录已被锁定，请稍后在浏览器中确认后再试', 'ROUTER_LOGIN_LOCKED')
    }
    if (code === E.CLIENT_FULL) throw new RouterError('路由器的管理会话已满，请先在浏览器中退出后台再试', 'ROUTER_SESSION_BUSY')
    if (code === E.UNAUTH) {
      const left = num(data.time)
      throw new RouterError(
        `路由器拒绝登录：密码错误${left !== undefined ? `（还可尝试 ${left} 次）` : ''}。多次输错会锁定登录，因此不会自动重试，请检查管理密码`,
        'ROUTER_LOGIN_REJECTED',
      )
    }
    throw new RouterError(`登录失败（error_code=${code ?? '?'}），可能不是 TP-Link 新版管理界面`, 'ROUTER_NOT_SUPPORTED')
  }

  /** Read-only: the method is always "get". Logs in when needed and once more if the session expired. */
  query(q: Query, signal?: AbortSignal): Promise<Record<string, Json>> {
    return this.session.run(async () => {
      let fresh = false
      if (!this.stok) {
        await this.login(signal)
        fresh = true
      }
      const send = () => this.post(`/stok=${encodeURIComponent(this.stok)}/ds`, { ...(q as Record<string, Json>), method: 'get' }, signal)
      let res = await send()
      let code = num(res.error_code)
      if (!fresh && (code === E.UNAUTH || code === E.SESSION_TIMEOUT)) {
        await this.login(signal)
        res = await send()
        code = num(res.error_code)
      }
      if (code !== E.NONE) {
        throw new RouterError(`读取 ${Object.keys(q).join(', ')} 失败（error_code=${code ?? '?'}），本型号可能没有该数据`, 'ROUTER_PAGE_ERROR')
      }
      delete res.error_code
      return res
    })
  }

  /** Best-effort logout, the same call the web UI makes, so the plugin does not hold an admin session. */
  logout(): Promise<void> {
    return this.session.end(async () => {
      if (!this.stok) return
      const stok = this.stok
      this.stok = ''
      try {
        await this.post(`/stok=${encodeURIComponent(stok)}/ds`, { system: { logout: 'null' }, method: 'do' })
      } catch {
        // The session expires on its own.
      }
    })
  }
}
