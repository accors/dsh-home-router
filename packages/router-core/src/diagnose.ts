/**
 * Network quality from this machine: timed TCP connects to the router's web console and to one fixed public
 * host. TCP rather than ping: Node cannot send ICMP, and the ping command's output differs by platform and,
 * on Windows, by display language. No login, so it works even when the password is missing or locked out.
 */
import { connect } from 'node:net'
import { lookup } from 'node:dns/promises'
import { networkInterfaces } from 'node:os'
import type { Json } from './types.ts'

/** Public target when ROUTER_PROBE_HOST is not set: AliDNS answers HTTPS (DoH) on this address. */
export const DEFAULT_PROBE = '223.5.5.5:443'
const PROBE_TIMEOUT_MS = 1000
const INTERVAL_MS = 250

export interface Probe {
  host: string
  port: number
}

export interface PathStats {
  sent: number
  received: number
  fail_pct: number
  /** null when nothing answered. */
  rtt_avg_ms: number | null
  rtt_max_ms: number | null
  /** Mean difference between consecutive round trips (the RFC 3550 idea): what makes calls and games stutter. */
  jitter_ms: number | null
}

/** "host", "host:port" or "[v6]:port". */
export function parseProbe(text: string, defaultPort: number): Probe | undefined {
  const m = /^\[([^\]]+)\](?::(\d+))?$/.exec(text) ?? /^([^:\s]+)(?::(\d+))?$/.exec(text) ?? /^([0-9a-f:]+)$/i.exec(text)
  if (!m) return undefined
  const port = m[2] ? Number(m[2]) : defaultPort
  return port > 0 && port < 65536 ? { host: m[1]!, port } : undefined
}

/** One connect: its time in ms, or undefined when it timed out or the network was unreachable. */
function once(p: Probe, signal?: AbortSignal): Promise<number | undefined> {
  return new Promise((resolve) => {
    const start = performance.now()
    const sock = connect({ host: p.host, port: p.port })
    const done = (ms: number | undefined) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      sock.destroy()
      resolve(ms)
    }
    const abort = () => done(undefined)
    const timer = setTimeout(abort, PROBE_TIMEOUT_MS)
    signal?.addEventListener('abort', abort)
    sock.once('connect', () => done(performance.now() - start))
    // A refusal is still an answer from the host: it is reachable, the port is just closed.
    sock.once('error', (err: NodeJS.ErrnoException) => done(err.code === 'ECONNREFUSED' ? performance.now() - start : undefined))
  })
}

const round = (n: number) => Math.round(n * 10) / 10

export function summarize(rtts: (number | undefined)[]): PathStats {
  const ok = rtts.filter((x): x is number => x !== undefined)
  const diffs = ok.slice(1).map((x, i) => Math.abs(x - ok[i]!))
  return {
    sent: rtts.length,
    received: ok.length,
    fail_pct: rtts.length ? round(((rtts.length - ok.length) / rtts.length) * 100) : 100,
    rtt_avg_ms: ok.length ? round(ok.reduce((a, b) => a + b, 0) / ok.length) : null,
    rtt_max_ms: ok.length ? round(Math.max(...ok)) : null,
    jitter_ms: diffs.length ? round(diffs.reduce((a, b) => a + b, 0) / diffs.length) : ok.length ? 0 : null,
  }
}

/** `count` connects, one every INTERVAL_MS, each waiting at most PROBE_TIMEOUT_MS. */
export async function measure(p: Probe, count: number, signal?: AbortSignal): Promise<PathStats> {
  const runs: Promise<number | undefined>[] = []
  for (let i = 0; i < count && !signal?.aborted; i++) {
    if (i) await new Promise((r) => setTimeout(r, INTERVAL_MS))
    runs.push(once(p, signal))
  }
  return summarize(await Promise.all(runs))
}

const v4 = (s: string) => s.split('.').reduce((n, x) => (n << 8) + Number(x), 0) >>> 0

/** Whether the router's address sits on one of this machine's IPv4 networks (not reached through a tunnel). */
export async function onLocalNetwork(host: string): Promise<boolean> {
  let ip: string
  try {
    ip = (await lookup(host, { family: 4 })).address
  } catch {
    return false
  }
  return Object.values(networkInterfaces()).flat().some((a) => {
    if (!a || a.family !== 'IPv4' || a.internal || !a.cidr) return false
    const bits = Number(a.cidr.split('/')[1])
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0
    return ((v4(a.address) & mask) >>> 0) === ((v4(ip) & mask) >>> 0)
  })
}

/** Two lost replies at least, so one stray loss in a short run is not called a problem. */
const lossy = (s: PathStats) => s.sent - s.received >= 2 && s.fail_pct >= 5

/** One plain-language conclusion, the nearest problem first. */
export function verdict(gateway: PathStats, internet: PathStats, local: boolean): string {
  if (!local) {
    // Neither leg runs through the home network the way a device at home would: judge only reachability.
    const note = '本机不在路由器的局域网里（比如经隧道访问），两项都是从本机测的，不代表家里的宽带和 Wi-Fi'
    if (gateway.received === 0) return `本机到路由器不通。${note}`
    if (lossy(gateway)) return `本机到路由器的连接时有失败，可能在中间的隧道或网络上。${note}`
    return `路由器可以访问。${note}`
  }
  if (gateway.received === 0) return '本机到路由器完全不通'
  if (lossy(gateway)) return '本机到路由器的连接时有失败，可能是 Wi-Fi 信号或网线问题，外网结果参考价值有限'
  if ((gateway.rtt_avg_ms ?? 0) > 50 || (gateway.jitter_ms ?? 0) > 30) return '本机到路由器延迟或抖动高，可能是 Wi-Fi 信号差或路由器负载高'
  if (internet.received === 0) return '内网正常，公网测试地址连不上：可能是宽带拨号或运营商问题，也可能只是这个地址不可达'
  if (lossy(internet)) return '内网正常，到公网测试地址的连接时有失败，可能是宽带或运营商线路问题（只测了一个地址，仅供参考）'
  if ((internet.rtt_avg_ms ?? 0) > 100 || (internet.jitter_ms ?? 0) > 20) return '内网正常，到公网测试地址延迟或抖动高，可能是宽带或运营商线路问题（只测了一个地址，仅供参考）'
  return '正常'
}

export async function diagnose(routerUrl: string, probe: Probe, count: number, signal?: AbortSignal): Promise<Json> {
  const u = new URL(routerUrl)
  const router: Probe = { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80) }
  const [gateway, internet, local] = await Promise.all([measure(router, count, signal), measure(probe, count, signal), onLocalNetwork(router.host)])
  return {
    measured_from: local ? '本机（与路由器在同一局域网）' : '本机（不在路由器的局域网里）',
    method: 'TCP 连接耗时',
    gateway: { ...gateway },
    internet: { ...internet },
    verdict: verdict(gateway, internet, local),
  }
}
