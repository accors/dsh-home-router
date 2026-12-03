import { CATEGORIES, type Category } from '@dsh-home-router/sample-kit'
import { analyzeLuciLua } from './analyzers/luci-lua.ts'
import { analyzeOpenwrt } from './analyzers/openwrt.ts'
import { analyzeTplinkDs } from './analyzers/tplink-ds.ts'
import { analyzeXiaomi } from './analyzers/xiaomi.ts'
import { Rootfs } from './fs.ts'
import { SCHEMA_VERSION, type Endpoint, type FirmwareCatalog, type FirmwareInfo, type Finding } from './types.ts'

export * from './types.ts'
export { Rootfs } from './fs.ts'

const ANALYZERS: ((fs: Rootfs) => Finding | undefined)[] = [analyzeOpenwrt, analyzeLuciLua, analyzeTplinkDs, analyzeXiaomi]

/** `info` fills what the image does not say about itself (model and version are often only in the file name). */
export function analyze(root: string, source?: FirmwareInfo['source'], info: Omit<FirmwareInfo, 'source'> = {}): FirmwareCatalog {
  const fs = new Rootfs(root)
  const findings = ANALYZERS.map((a) => a(fs)).filter((f): f is Finding => !!f)
  const endpoints = new Map<string, Endpoint>()
  for (const f of findings) for (const e of f.endpoints) endpoints.set(`${e.kind}:${e.name}`, e)
  const list = [...endpoints.values()]
  const coverage = Object.fromEntries(CATEGORIES.map((c) => [c,
    list.filter((e) => e.categories.includes(c) && (e.access === 'read' || e.access === 'both')).map((e) => e.name),
  ])) as Record<Category, string[]>
  const merge = (k: 'read' | 'write') => [...new Set(findings.flatMap((f) => f.uci?.[k] ?? []))].sort()
  const uci = findings.some((f) => f.uci) ? { read: merge('read'), write: merge('write') } : undefined
  const opaque = findings.flatMap((f) => f.opaque ?? [])
  return {
    schemaVersion: SCHEMA_VERSION,
    kind: 'firmware-catalog',
    firmware: { ...Object.assign({}, ...findings.map((f) => f.firmware ?? {})), ...info, ...(source ? { source } : {}) },
    stacks: findings.map((f) => f.stack),
    pages: findings.flatMap((f) => f.pages),
    endpoints: list,
    ...(uci ? { uci } : {}),
    coverage,
    ...(opaque.length ? { opaque } : {}),
  }
}
