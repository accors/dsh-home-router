/**
 * Keeps one driver per effective settings and detects the brand once per address when the driver is "auto".
 * A detected driver that later answers as if the router were another brand drops the detection, so the next
 * call detects again: the address may now belong to a different router.
 */
import { createHash } from 'node:crypto'
import { detectDriver } from './drivers/detect.ts'
import { RouterError } from './errors.ts'
import type { Resolved } from './settings.ts'
import type { DriverDefinition, RouterDriver } from './types.ts'

export interface RouterSession {
  /** Re-reads the settings on every call, so a change (including a rotated password) takes effect at once. */
  resolve(signal?: AbortSignal): Promise<{ def: DriverDefinition; driver: RouterDriver }>
  /** The settings alone, for checks that neither detect the brand nor log in. */
  settings(): Promise<Resolved>
  /** Logs the current driver out. */
  close(): void
}

/** Errors that can mean "this is not the brand we took it for". */
const WRONG_BRAND = new Set(['ROUTER_HTTP', 'ROUTER_NOT_SUPPORTED'])

/** How long a lockout reported by the router keeps every call away from it. */
export const LOCKOUT_PAUSE_MS = 5 * 60_000

/**
 * Runs the driver's calls one after another and through `onError`. After a rejected login no call reaches the
 * router again: routers lock the account after a few wrong passwords, and parallel tool calls would otherwise
 * each log in once. A new password makes a new driver, which starts clean. After a lockout calls pause for
 * LOCKOUT_PAUSE_MS. Logging out is never held back.
 */
function guarded(driver: RouterDriver, onError: (err: unknown) => void, now = Date.now): RouterDriver {
  let queue: Promise<unknown> = Promise.resolve()
  let refused: { err: RouterError; until: number } | undefined
  const out = {} as Record<string, unknown>
  for (const [k, fn] of Object.entries(driver) as [string, (...a: unknown[]) => Promise<unknown>][]) {
    if (k === 'close') {
      out[k] = fn
      continue
    }
    out[k] = (...args: unknown[]) => {
      const next = queue.then(async () => {
        if (refused && now() < refused.until) {
          throw new RouterError(`${refused.err.message}（为避免路由器锁定，没有再次登录；改好密码设置后会自动重试）`, refused.err.code, { cause: refused.err })
        }
        try {
          return await fn(...args)
        } catch (err) {
          if (err instanceof RouterError && err.code === 'ROUTER_LOGIN_REJECTED') refused = { err, until: Infinity }
          if (err instanceof RouterError && err.code === 'ROUTER_LOGIN_LOCKED') refused = { err, until: now() + LOCKOUT_PAUSE_MS }
          onError(err)
          throw err
        }
      })
      queue = next.catch(() => undefined)
      return next
    }
  }
  return out as unknown as RouterDriver
}

export function createSession(load: () => Promise<Resolved>): RouterSession {
  let current: { key: string; def: DriverDefinition; driver: RouterDriver } | undefined
  let detected: { key: string; def: DriverDefinition } | undefined

  return {
    async resolve(signal) {
      const { driver: chosen, options, missingPassword } = await load()
      if (missingPassword) throw missingPassword
      let def = chosen
      const auto = !def
      if (!def) {
        const where = JSON.stringify([options.url, options.insecure])
        if (detected?.key !== where) detected = { key: where, def: await detectDriver(options, signal) }
        def = detected.def
      }
      const key = createHash('sha256').update(JSON.stringify([def.id, options])).digest('hex')
      if (current?.key !== key) {
        void current?.driver.close()
        const driver = def.create(options)
        current = {
          key,
          def,
          driver: guarded(driver, (err) => {
            if (auto && err instanceof RouterError && WRONG_BRAND.has(err.code)) detected = undefined
          }),
        }
      }
      return current
    },
    settings: load,
    close() {
      void current?.driver.close()
      current = undefined
    },
  }
}
