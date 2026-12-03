#!/usr/bin/env node
/**
 * firmware-kit analyze <rootfs-dir> [--url <download-url> --sha256 <hash>] [--vendor V --model M --version X] [--out <file.json>]
 *
 * <rootfs-dir> is a firmware root filesystem already unpacked (for example with unblob or unsquashfs).
 * Nothing in it is executed.
 */
import { writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { CATEGORIES } from '@dsh-home-router/sample-kit'
import { analyze } from './index.ts'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    url: { type: 'string' }, sha256: { type: 'string' }, out: { type: 'string' },
    vendor: { type: 'string' }, model: { type: 'string' }, version: { type: 'string' },
  },
})
const [cmd, root] = positionals
if (cmd !== 'analyze' || !root) {
  console.error('usage: firmware-kit analyze <rootfs-dir> [--url <download-url> --sha256 <hash>] [--vendor V --model M --version X] [--out <file.json>]')
  process.exit(2)
}
if (!!values.url !== !!values.sha256) {
  console.error('--url and --sha256 go together')
  process.exit(2)
}

const info = Object.fromEntries((['vendor', 'model', 'version'] as const).filter((k) => values[k]).map((k) => [k, values[k]!]))
const catalog = analyze(root, values.url ? { url: values.url, sha256: values.sha256!.toLowerCase() } : undefined, info)
const json = JSON.stringify(catalog, null, 1) + '\n'
if (values.out) writeFileSync(values.out, json)
else process.stdout.write(json)

const f = catalog.firmware
const byAccess = (a: string) => catalog.endpoints.filter((e) => e.access === a).length
console.error(`${[f.vendor, f.model, f.version, f.target].filter(Boolean).join(' ') || 'unknown firmware'}: stacks ${catalog.stacks.join(', ') || 'none found'}`)
console.error(`${catalog.pages.length} pages, ${catalog.endpoints.length} endpoints (read ${byAccess('read')}, write ${byAccess('write')}, both ${byAccess('both')}, unknown ${byAccess('unknown')})`)
for (const c of CATEGORIES) console.error(`  ${c.padEnd(9)} ${catalog.coverage[c].join(', ') || '— not found'}`)
