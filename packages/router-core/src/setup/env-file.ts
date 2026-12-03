/** Writes settings into a docker-compose style .env, keeping every other line, readable by the owner only. */
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { RouterError } from '../errors.ts'

/**
 * Sets each key, replacing its first line and dropping later duplicates; new keys go at the end.
 * Values are single-quoted, which the .env reader takes literally (spaces, #, quotes included).
 */
export async function writeEnvValues(path: string, values: Record<string, string>): Promise<void> {
  for (const [k, v] of Object.entries(values)) {
    if (/[\r\n]/.test(v)) throw new RouterError(`${k} 不能包含换行`, 'ROUTER_CONFIG')
  }
  let text = ''
  try {
    text = await readFile(path, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  const lines = text ? text.replace(/\r?\n$/, '').split(/\r?\n/) : []
  const seen = new Set<string>()
  const out: string[] = []
  for (const line of lines) {
    const key = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1]
    if (key && key in values) {
      if (!seen.has(key)) out.push(`${key}='${values[key]}'`)
      seen.add(key)
      continue
    }
    out.push(line)
  }
  for (const [k, v] of Object.entries(values)) if (!seen.has(k)) out.push(`${k}='${v}'`)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await writeFile(path, out.join('\n') + '\n', { mode: 0o600 })
  await chmod(path, 0o600) // an existing file keeps its mode on write
}
