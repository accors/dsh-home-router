/**
 * OpenWrt and LuCI-based firmware. Both LuCI generations log in the same way: a form POST to /cgi-bin/luci
 * sets the sysauth cookie (sysauth_http / sysauth_https on newer builds), whose value is an rpcd session.
 * - JavaScript LuCI (19.07+) also serves ubus JSON-RPC at /ubus, and that session id works there.
 * - Lua LuCI (18.06 and older, and many vendor builds) has no /ubus; its controllers answer JSON on
 *   admin/... URLs. Builds of the 15.05 era add a ;stok=<token> path segment, given in the login redirect.
 * Which one is decided before logging in, by whether /ubus exists.
 */
import { RouterError } from '../../errors.ts'
import type { DriverOptions, Json } from '../../types.ts'
import { isObj, request, Session, type HttpResponse } from '../http.ts'

export type Mode = 'ubus' | 'lua'

/** ubus status codes (libubus): 6 = permission denied, which is also what an expired session gets. */
const UBUS_PERMISSION_DENIED = 6
const UBUS_ERRORS: Record<number, string> = { 2: '参数无效', 3: '方法不存在', 4: '对象不存在', 5: '没有数据', 6: '没有权限', 7: '超时', 8: '不支持' }

export class OpenwrtClient {
  private sid: string | undefined
  private cookie = ''
  /** "/cgi-bin/luci" or "/cgi-bin/luci/;stok=…" */
  private prefix = '/cgi-bin/luci'
  private mode: Mode | undefined
  private readonly base: URL
  private readonly opts: DriverOptions
  private readonly session: Session

  constructor(opts: DriverOptions) {
    this.opts = opts
    this.base = new URL(opts.url)
    this.session = new Session(opts.idleLogoutMs, () => this.logout())
  }

  private send(method: 'GET' | 'POST', path: string, body?: { type: string; text: string }, signal?: AbortSignal): Promise<HttpResponse> {
    return request(this.opts, method, new URL(path, this.base), body, signal, this.cookie ? { cookie: this.cookie } : {})
  }

  /** ubus when /ubus answers at all (a bad request still proves it is there); otherwise the Lua pages. */
  async detectMode(signal?: AbortSignal): Promise<Mode> {
    if (!this.mode) {
      const r = await request(this.opts, 'POST', new URL('/ubus', this.base), { type: 'application/json', text: '{}' }, signal)
      this.mode = r.status === 404 ? 'lua' : 'ubus'
    }
    return this.mode
  }

  /** The LuCI login form. Never retried: a wrong password must not be tried again and again. */
  private async login(signal?: AbortSignal): Promise<void> {
    this.sid = undefined
    this.cookie = ''
    this.prefix = '/cgi-bin/luci'
    const form = new URLSearchParams({ luci_username: this.opts.username || 'root', luci_password: this.opts.password })
    const r = await request(this.opts, 'POST', new URL('/cgi-bin/luci/', this.base),
      { type: 'application/x-www-form-urlencoded', text: form.toString() }, signal)
    const auth = r.cookies.map((c) => /^(sysauth(?:_https?)?)=([^;]*)/.exec(c)).find((m) => m && m[2])
    if (!auth) {
      if (r.status === 403 || /luci_password/.test(r.body)) {
        throw new RouterError('路由器拒绝登录：账号或密码不对。不会自动重试，请检查管理密码（OpenWrt 默认账号是 root）', 'ROUTER_LOGIN_REJECTED')
      }
      throw new RouterError(`登录后没有拿到会话 (HTTP ${r.status})，可能不是 OpenWrt/LuCI 的管理界面`, 'ROUTER_NOT_SUPPORTED')
    }
    this.sid = auth[2]!
    this.cookie = `${auth[1]}=${auth[2]}`
    const stok = /;stok=([0-9a-f]+)/i.exec(r.location ?? '')?.[1]
    if (stok) this.prefix = `/cgi-bin/luci/;stok=${stok}`
  }

  /** Runs one read with a session, logging in again once when the session turns out to have expired. */
  private run<T>(signal: AbortSignal | undefined, once: () => Promise<{ expired: boolean; value?: T }>): Promise<T> {
    return this.session.run(async () => {
      await this.detectMode(signal)
      let fresh = false
      if (!this.sid) {
        await this.login(signal)
        fresh = true
      }
      let r = await once()
      if (r.expired && !fresh) {
        await this.login(signal)
        r = await once()
      }
      if (r.expired) throw new RouterError('登录成功但没有读取权限，可能账号权限不足', 'ROUTER_LOGIN_REJECTED')
      return r.value as T
    })
  }

  /** One ubus call (JSON-RPC "call"); the result's data part. */
  ubus(object: string, method: string, args: Record<string, Json> = {}, signal?: AbortSignal): Promise<Json> {
    return this.run(signal, async () => {
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'call', params: [this.sid, object, method, args] })
      const r = await this.send('POST', '/ubus', { type: 'application/json', text: body }, signal)
      let v: Json
      try {
        v = JSON.parse(r.body) as Json
      } catch {
        throw new RouterError(`ubus 返回了非 JSON 数据 (HTTP ${r.status})`, 'ROUTER_HTTP')
      }
      const err = isObj(v) && isObj(v.error) ? v.error : undefined
      // -32002 "Access denied": the session is gone or lacks this method.
      if (err && err.code === -32002) return { expired: true }
      if (err) throw new RouterError(`ubus ${object}.${method} 出错: ${String(err.message)}`, 'ROUTER_PAGE_ERROR')
      const result = isObj(v) && Array.isArray(v.result) ? v.result : undefined
      const code = typeof result?.[0] === 'number' ? result[0] : -1
      if (code === UBUS_PERMISSION_DENIED) return { expired: true }
      if (code === 3 || code === 4) throw new RouterError(`本固件没有 ubus 方法 ${object}.${method}`, 'ROUTER_NOT_SUPPORTED')
      if (code !== 0) throw new RouterError(`ubus ${object}.${method} 失败: ${UBUS_ERRORS[code] ?? `code ${code}`}`, 'ROUTER_PAGE_ERROR')
      return { expired: false, value: result![1] ?? {} }
    })
  }

  /** One Lua LuCI URL below admin/; JSON when `json`, otherwise the page's HTML. */
  lua(path: string, json: boolean, signal?: AbortSignal): Promise<Json> {
    return this.run(signal, async () => {
      const r = await this.send('GET', `${this.prefix}/${path}`, undefined, signal)
      // An expired session gets the login form again (HTTP 403, or 200 with the form on some builds).
      if (r.status === 403 || (r.status === 200 && /name="luci_password"/.test(r.body))) return { expired: true }
      if (r.status === 404) throw new RouterError(`本固件没有页面 ${path}`, 'ROUTER_NOT_SUPPORTED')
      if (r.status !== 200) throw new RouterError(`读取 ${path} 失败 (HTTP ${r.status})`, 'ROUTER_PAGE_ERROR')
      if (!json) return { expired: false, value: r.body }
      try {
        return { expired: false, value: JSON.parse(r.body) as Json }
      } catch {
        throw new RouterError(`${path} 返回了非 JSON 数据`, 'ROUTER_HTTP')
      }
    })
  }

  /**
   * LuCI's own logout URL, in both generations, so the router does not keep the session until it times out.
   * (ubus session.destroy is refused to the session itself on 25.12.)
   */
  logout(): Promise<void> {
    return this.session.end(async () => {
      if (!this.sid) return
      this.sid = undefined
      try {
        await this.send('GET', `${this.prefix}/admin/logout`)
      } catch {
        // The session expires on its own.
      }
      this.cookie = ''
    })
  }
}
