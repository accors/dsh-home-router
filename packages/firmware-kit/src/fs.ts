/** Reading an unpacked firmware tree: never follows symlinks out of it, never executes anything. */
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

export class Rootfs {
  readonly root: string

  constructor(root: string) {
    this.root = realpathSync(root)
  }

  /** Absolute path inside the tree, or undefined when it does not exist or escapes the tree. */
  resolve(rel: string): string | undefined {
    try {
      const p = realpathSync(join(this.root, rel))
      return p === this.root || p.startsWith(this.root + sep) ? p : undefined
    } catch {
      return undefined
    }
  }

  read(rel: string, maxBytes = 16 * 1024 * 1024): string | undefined {
    const p = this.resolve(rel)
    if (!p) return undefined
    try {
      const st = lstatSync(p)
      if (!st.isFile() || st.size > maxBytes) return undefined
      return readFileSync(p, 'utf8')
    } catch {
      return undefined
    }
  }

  json<T>(rel: string): T | undefined {
    const text = this.read(rel)
    if (text === undefined) return undefined
    try {
      return JSON.parse(text) as T
    } catch {
      return undefined
    }
  }

  /** Files under a directory (relative paths, "/"-separated), recursively, filtered by name. */
  files(dir: string, match: RegExp = /./, limit = 20000): string[] {
    const out: string[] = []
    const start = this.resolve(dir)
    if (!start) return out
    const walk = (abs: string) => {
      if (out.length >= limit) return
      let entries
      try {
        entries = readdirSync(abs, { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const p = join(abs, e.name)
        if (e.isDirectory()) walk(p)
        else if (e.isFile() && match.test(e.name)) out.push(relative(this.root, p).split(sep).join('/'))
      }
    }
    walk(start)
    return out
  }

  exists(rel: string): boolean {
    return this.resolve(rel) !== undefined
  }
}

/** KEY='value' lines (openwrt_release, os-release). */
export function parseShellVars(text: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of (text ?? '').split('\n')) {
    const m = /^([A-Z_][A-Z0-9_]*)=(['"]?)(.*)\2\s*$/.exec(line.trim())
    if (m) out[m[1]] = m[3]
  }
  return out
}
