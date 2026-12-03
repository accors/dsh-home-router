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

/** Runs every driver call through `onError` first. */
function watched(driver: RouterDriver, onError: (err: unknown) => void): RouterDriver {
  const out = {} as Record<string, unknown>
  for (const [k, fn] of Object.entries(driver) as [string, (...a: unknown[]) => Promise<unknown>][]) {
    out[k] = (...args: unknown[]) => fn(...args).catch((err) => {
      onError(err)
      throw err
    })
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
          driver: auto
            ? watched(driver, (err) => {
              if (err instanceof RouterError && WRONG_BRAND.has(err.code)) detected = undefined
            })
            : driver,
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
