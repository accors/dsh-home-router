/** HTTP client for the ZTE Vue web console (`/?_type=vueData|hiddenData&_tag=...`). */
import { createHash } from 'node:crypto'
import * as http from 'node:http'
import * as https from 'node:https'
import { RouterError } from '../../errors.ts'
import { bounded } from '../http.ts'
import type { DriverOptions, Json } from '../../types.ts'
import { parseXML } from './xml.ts'

interface Response {
  status: number
  body: string
}

type Form = Record<string, string>

export class ZteClient {
  private cookies = new Map<string, string>()
  private token = ''
  private loggedIn = false
  private user = ''
  /** Pages that stayed missing right after a login: asking again must not log in again. */
  private readonly missing = new Set<string>()
  private queue: Promise<unknown> = Promise.resolve()
  private pending = 0
  private idleTimer: NodeJS.Timeout | undefined
  private readonly base: URL
  private readonly opts: DriverOptions

  constructor(opts: DriverOptions) {
    this.opts = opts
    this.base = new URL(opts.url)
  }

  /** Runs calls one at a time so concurrent tool calls never race a login. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn)
    this.queue = next.catch(() => undefined)
    return next
  }

  /** The quiet spell before logging out starts only when no read is running or waiting. */
  private armIdleLogout(): void {
    clearTimeout(this.idleTimer)
    const ms = this.opts.idleLogoutMs ?? 60000
    if (ms > 0 && this.loggedIn && this.pending === 0) {
      this.idleTimer = setTimeout(() => {
        if (this.pending === 0) void this.logout()
      }, ms)
      this.idleTimer.unref()
    }
  }

  private send(method: 'GET' | 'POST', path: string, form?: Form, token = '', signal?: AbortSignal): Promise<Response> {
    const url = new URL(path, this.base)
    let body: string | undefined
    if (method === 'POST') {
      const p = new URLSearchParams(form)
      p.append('_sessionTOKEN', token)
      body = p.toString()
    } else {
      url.searchParams.set('_', String(Date.now()))
    }
    const headers: http.OutgoingHttpHeaders = {}
    if (this.cookies.size) headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
    if (body !== undefined) {
      headers['content-type'] = 'application/x-www-form-urlencoded'
      headers['content-length'] = Buffer.byteLength(body)
    }
    const isHttps = url.protocol === 'https:'
    const mod = isHttps ? https : http
    return new Promise((resolve, reject) => {
      const req = mod.request(
        url,
        {
          method,
          headers,
          signal,
          timeout: this.opts.timeoutMs ?? 15000,
          ...(isHttps && this.opts.insecure ? { rejectUnauthorized: false } : {}),
        },
        (res) => {
          for (const raw of res.headers['set-cookie'] ?? []) {
            const [pair, ...attrs] = raw.split(';')
            const i = pair.indexOf('=')
            if (i <= 0) continue
            const name = pair.slice(0, i).trim()
            const value = pair.slice(i + 1).trim()
            const expired = attrs.some((a) => /^\s*max-age\s*=\s*(0|-\d+)\s*$/i.test(a))
            if (!value || expired) this.cookies.delete(name)
            else this.cookies.set(name, value)
          }
          const t = res.headers['x_xsrf_token']
          if (typeof t === 'string' && t) this.token = t
          bounded(req, res, `${url.pathname}${url.search}`, this.opts.timeoutMs ?? 15000, (b) => resolve({ status: res.statusCode ?? 0, body: b.toString('utf8') }))
          res.on('error', reject)
        },
      )
      req.on('timeout', () => req.destroy(new RouterError(`请求超时: ${url.pathname}${url.search}`, 'ROUTER_NETWORK')))
      req.on('error', (err) => {
        if (err.name === 'AbortError' || err instanceof RouterError) reject(err)
        else reject(new RouterError(`连接路由器失败: ${err.message}`, 'ROUTER_NETWORK', { cause: err }))
      })
      req.end(body)
    })
  }

  private async getJSON<T>(path: string, signal?: AbortSignal): Promise<T> {
    const r = await this.send('GET', path, undefined, '', signal)
    try {
      return JSON.parse(r.body) as T
    } catch {
      throw new RouterError(`${path} 返回了非 JSON 数据 (HTTP ${r.status})`, 'ROUTER_HTTP')
    }
  }

  /**
   * Logs in the way the web UI does: password = sha256(password + logintoken).
   * Never retries — routers lock the account after a few wrong passwords.
   */
  private async login(signal?: AbortSignal): Promise<void> {
    this.cookies.clear()
    this.token = ''
    this.loggedIn = false
    await this.send('GET', '/', undefined, '', signal)
    let lockNum = 0
    let user = this.opts.username ?? ''
    try {
      const info = await this.getJSON<{ data?: { user?: string; lockNum?: number } }>(
        '/?_type=hiddenScene&_tag=initial_info_json',
        signal,
      )
      lockNum = info.data?.lockNum ?? 0
      if (!user) user = info.data?.user ?? ''
    } catch (err) {
      if ((err as Error).name === 'AbortError') throw err
    }
    if (!user) throw new RouterError('无法从路由器读取管理员用户名，请在配置中填写管理员账号', 'ROUTER_CONFIG')
    const tok = await this.getJSON<{ logintoken?: string; _sessionToken?: string }>(
      '/?_type=loginsceneData&_tag=login_token_json',
      signal,
    )
    if (!tok.logintoken) throw new RouterError('获取 logintoken 失败，可能不是新版（Vue）管理界面', 'ROUTER_NOT_SUPPORTED')
    const hash = createHash('sha256').update(this.opts.password + tok.logintoken).digest('hex')
    const r = await this.send(
      'POST',
      '/?_type=loginData&_tag=login_entry',
      { Username: user, Password: hash, action: 'login', Frm_Logintoken: '', captchaCode: '' },
      tok._sessionToken ?? '',
      signal,
    )
    let res: { login_need_refresh?: boolean; lockingTime?: number; loginErrMsg?: string; promptMsg?: string; sess_token?: string }
    try {
      res = JSON.parse(r.body)
    } catch {
      throw new RouterError(`登录响应无法解析 (HTTP ${r.status})`, 'ROUTER_HTTP')
    }
    if (!res.login_need_refresh) {
      this.cookies.clear()
      const lock = res.lockingTime ?? 0
      if (lock > 0 || (lock !== -1 && res.promptMsg)) {
        throw new RouterError(`路由器登录已被锁定 ${lock} 秒（${res.promptMsg ?? ''}）`, 'ROUTER_LOGIN_LOCKED')
      }
      const hint = lockNum > 0 ? `连续输错 ${lockNum} 次会锁定登录` : '多次输错会锁定登录'
      throw new RouterError(
        `路由器拒绝登录: ${res.loginErrMsg || '未知原因'}。${hint}，因此不会自动重试，请检查管理密码`,
        'ROUTER_LOGIN_REJECTED',
      )
    }
    if (res.sess_token) this.token = res.sess_token

    // Another admin session (e.g. a browser) may hold the login; the web UI asks before taking it over.
    const u = await this.send('GET', '/?_type=hiddenData&_tag=vue_userif_data', undefined, '', signal)
    if (u.body.includes('<LOGIN_PREEMPT_ID><Instance>')) {
      const pre = firstRow(parseXML(u.body), 'LOGIN_PREEMPT_ID')
      this.cookies.clear()
      throw new RouterError(
        `已有其他管理会话在线（ip=${pre.preempt_ip ?? '?'}），请先在浏览器中退出路由器后台再试`,
        'ROUTER_SESSION_BUSY',
      )
    }
    this.user = user
    this.loggedIn = true
  }

  /** Reads one page tag; logs in when needed and once more if the session looks stale. */
  page(type: string, tag: string, params: Record<string, string> = {}, signal?: AbortSignal): Promise<Record<string, Json>> {
    clearTimeout(this.idleTimer)
    this.pending++
    return this.serial(async () => {
      const q = new URLSearchParams({ _type: type, _tag: tag, ...params })
      const path = `/?${q}`
      let fresh = false
      if (!this.loggedIn) {
        await this.login(signal)
        fresh = true
      }
      const key = `${type}:${tag}`
      let r = await this.send('GET', path, undefined, '', signal)
      if (!fresh && stale(r) && !this.missing.has(key)) {
        await this.login(signal)
        r = await this.send('GET', path, undefined, '', signal)
        fresh = true
      }
      if (stale(r)) {
        if (fresh) this.missing.add(key)
        throw new RouterError(`本路由器没有该页面或不支持: ${tag}`, 'ROUTER_NOT_SUPPORTED')
      }
      this.missing.delete(key)
      if (r.status !== 200) throw new RouterError(`${tag}: HTTP ${r.status}`, 'ROUTER_HTTP')
      const data = decodeBody(r.body)
      const err = data.IF_ERRORSTR
      if (typeof err === 'string' && err !== 'SUCC') throw new RouterError(`${tag} 失败: ${err}`, 'ROUTER_PAGE_ERROR')
      for (const k of Object.keys(data)) if (k === 'OBJ_GLOBAL_ENV' || k.startsWith('IF_ERROR')) delete data[k]
      return data
    }).finally(() => {
      this.pending--
      this.armIdleLogout()
    })
  }

  /** Best-effort logout so the plugin does not keep the router's single admin session. */
  logout(): Promise<void> {
    clearTimeout(this.idleTimer)
    return this.serial(async () => {
      if (!this.loggedIn) return
      this.loggedIn = false
      try {
        await this.send('POST', '/?_type=vueData&_tag=vue_logout_data', { IF_LogOff: '1' }, this.token)
      } catch {
        // The session expires on its own.
      }
      this.cookies.clear()
    })
  }

  get username(): string {
    return this.user
  }
}

// An expired session answers vueData pages with a SessionTimeout page and hiddenData pages with 404 or the login HTML.
function stale(r: Response): boolean {
  if (r.status === 404) return true
  const s = r.body.trimStart()
  return s.includes('<IF_ERRORSTR>SessionTimeout</IF_ERRORSTR>') || /^<!DOCTYPE|^<html/i.test(s)
}

function decodeBody(body: string): Record<string, Json> {
  const s = body.trim()
  if (s.startsWith('{')) {
    try {
      return JSON.parse(s) as Record<string, Json>
    } catch {
      // fall through
    }
  }
  if (s.startsWith('<')) return parseXML(s)
  throw new RouterError('路由器返回了无法识别的数据', 'ROUTER_HTTP')
}

export function rows(m: Record<string, Json>, name: string): Record<string, Json>[] {
  const v = m[name]
  return Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) as Record<string, Json>[]) : []
}

export function firstRow(m: Record<string, Json>, name: string): Record<string, Json> {
  return rows(m, name)[0] ?? {}
}
