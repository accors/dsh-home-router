/** Keeps one driver per effective settings and detects the brand once per address when the driver is "auto". */
import { createHash } from 'node:crypto'
import { detectDriver } from './drivers/detect.ts'
import type { Resolved } from './settings.ts'
import type { DriverDefinition, RouterDriver } from './types.ts'

export interface RouterSession {
  /** Re-reads the settings on every call, so a change (including a rotated password) takes effect at once. */
  resolve(signal?: AbortSignal): Promise<{ def: DriverDefinition; driver: RouterDriver }>
  /** Logs the current driver out. */
  close(): void
}

export function createSession(load: () => Promise<Resolved>): RouterSession {
  let current: { key: string; def: DriverDefinition; driver: RouterDriver } | undefined
  let detected: { key: string; def: DriverDefinition } | undefined

  return {
    async resolve(signal) {
      const { driver: chosen, options } = await load()
      let def = chosen
      if (!def) {
        const where = JSON.stringify([options.url, options.insecure])
        if (detected?.key !== where) detected = { key: where, def: await detectDriver(options, signal) }
        def = detected.def
      }
      const key = createHash('sha256').update(JSON.stringify([def.id, options])).digest('hex')
      if (current?.key !== key) {
        void current?.driver.close()
        current = { key, def, driver: def.create(options) }
      }
      return current
    },
    close() {
      void current?.driver.close()
      current = undefined
    },
  }
}
