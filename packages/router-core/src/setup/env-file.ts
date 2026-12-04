/**
 * Writes settings into a docker-compose style .env, keeping every other line, readable by the owner only.
 * The new content goes to a temporary file created with mode 600 and then replaces the old one, so a crash
 * midway leaves the old file whole and the password is never in a file others can read.
 */
import { randomBytes } from 'node:crypto'
import { lstat, mkdir, readFile, readlink, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { RouterError } from '../errors.ts'

/**
 * On Windows a rename onto a file that another process holds open (an editor, antivirus, a concurrent
 * writer) fails with EPERM, EACCES or EBUSY for a moment; try again briefly before giving up.
 */
async function replaceFile(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      return await rename(from, to)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (i >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '')) throw err
      await new Promise((r) => setTimeout(r, 25 * (i + 1)))
    }
  }
}

/**
 * The file a symlinked .env points to (dotfile managers such as stow keep the real file elsewhere), so the
 * rename replaces that file and the link stays. A link to a file that does not exist yet resolves to it too.
 */
async function realTarget(path: string): Promise<string> {
  let p = resolve(path)
  for (let i = 0; i < 40; i++) {
    try {
      if (!(await lstat(p)).isSymbolicLink()) return p
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return p
      throw err
    }
    p = resolve(dirname(p), await readlink(p))
  }
  throw new RouterError(`${path} 的符号链接层数太多`, 'ROUTER_CONFIG')
}

/**
 * Sets each key, replacing its first line and dropping later duplicates; new keys go at the end.
 * Values are single-quoted, which the .env reader takes literally (spaces, #, quotes included).
 */
export async function writeEnvValues(envPath: string, values: Record<string, string>): Promise<void> {
  for (const [k, v] of Object.entries(values)) {
    if (/[\r\n]/.test(v)) throw new RouterError(`${k} 不能包含换行`, 'ROUTER_CONFIG')
  }
  const path = await realTarget(envPath)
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
  const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await writeFile(tmp, out.join('\n') + '\n', { mode: 0o600, flag: 'wx' })
    await replaceFile(tmp, path)
  } catch (err) {
    await rm(tmp, { force: true })
    throw err
  }
}
