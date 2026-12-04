/** Builds the exported sample pack from a session. Browser-independent. */
import {
  guessBrand, Redactor, SCHEMA_VERSION,
  type FinalizeOptions, type Finalized, type SampleManifest, type ZipEntry,
} from '@dsh-home-router/sample-kit'
import type { Session } from './session.ts'

export interface Pack {
  fileName: string
  manifest: SampleManifest
  finalized: Finalized
  entries: ZipEntry[]
}

const PRIVATE_V4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/

/** Private IPs are kept (they say nothing about who you are); any host name may be a DDNS name, so it goes. */
export function scrubOrigin(origin: string): string {
  const u = new URL(origin)
  const host = PRIVATE_V4.test(u.hostname) ? u.host : `router.invalid${u.port ? `:${u.port}` : ''}`
  return `${u.protocol}//${host}`
}

const README = `This is a router sample pack made by the Home Router API Exporter browser extension.
它由浏览器扩展“路由器后台接口导出”生成，用来给 dsh-home-router 适配新的路由器型号。

manifest.json   型号、固件版本、打码统计 / model, firmware, redaction counts
requests.jsonl  录到的接口，每行一个请求，已打码 / recorded API requests, one per line, redacted
catalog.json    从后台前端脚本里读出的页面和接口清单（不含任何数据），以及自动浏览期间拦下的请求
                pages and endpoints read from the admin page's own scripts (no data), and requests blocked during auto-browse

密码和令牌已替换为 ***；设备名、SSID、宽带账号、序列号已替换为 DEVICE-1、SSID-1 这类假名；
MAC 地址保留厂商前缀、其余部分替换；公网 IP 替换为文档专用地址段（203.0.113.0/24、2001:db8::/32）。
登录相关请求只保留 URL 和字段名。
`

const stamp = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

export function buildPack(s: Session, opts: FinalizeOptions, extension: { name: string; version: string }, now = new Date()): Pack {
  const redactor = new Redactor(s.redactor)
  const finalized = redactor.finalize(s.records, opts)
  const { records, stats } = finalized
  const brandGuess = guessBrand(records.map((r) => `${r.path}?${new URLSearchParams(r.query)}`))
  const { model, firmware } = redactor.meta
  const manifest: SampleManifest = {
    schemaVersion: SCHEMA_VERSION,
    kind: 'router-sample',
    createdAt: now.toISOString(),
    extension,
    origin: scrubOrigin(s.origin),
    brandGuess,
    ...(model ? { model } : {}),
    ...(firmware ? { firmware } : {}),
    durationMs: (s.stoppedAt ?? now.getTime()) - s.startedAt,
    structureOnly: !!opts.structureOnly,
    counts: {
      requests: records.length,
      login: records.filter((r) => r.login).length,
      truncated: records.filter((r) => r.truncated).length,
    },
    redaction: stats,
    coverage: s.coverage,
    ...(s.auto ? { autoBrowse: { pages: s.auto.paths.length, visited: s.auto.index + 1, stoppedBy: s.auto.stoppedBy, blocked: s.blocked.length } } : {}),
  }
  return {
    fileName: `router-sample-${brandGuess}-${stamp(now)}.zip`,
    manifest,
    finalized,
    entries: [
      { name: 'manifest.json', data: JSON.stringify(manifest, null, 2) + '\n' },
      { name: 'requests.jsonl', data: records.map((r) => JSON.stringify(r)).join('\n') + '\n' },
      ...(s.catalog || s.blocked.length
        ? [{ name: 'catalog.json', data: JSON.stringify({ catalog: s.catalog ?? null, plan: s.plan ?? null, blocked: s.blocked }, null, 1) + '\n' }]
        : []),
      { name: 'README.txt', data: README },
    ],
  }
}
