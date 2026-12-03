/**
 * Finds the router's admin page for the setup page: the default gateway, the .1 address of each local
 * network and the addresses routers commonly use, each checked with the brand detection's unauthenticated
 * GETs only. Nothing logs in.
 */
import { readFile } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { detectDriver } from '../drivers/detect.ts'

const COMMON = [
  '192.168.1.1', '192.168.0.1', '192.168.2.1', '192.168.3.1', '192.168.5.1', '192.168.10.1', '192.168.31.1',
  '192.168.50.1', '10.0.0.1', 'tplogin.cn', 'melogin.cn', 'miwifi.com',
]

export interface Found {
  url: string
  driver: string
  label: string
}

/** Linux keeps the routing table in /proc; elsewhere the local networks' .1 addresses stand in for it. */
async function defaultGateways(): Promise<string[]> {
  try {
    const rows = (await readFile('/proc/net/route', 'utf8')).split('\n').slice(1).map((l) => l.trim().split(/\s+/))
    return rows.filter((r) => r[1] === '00000000' && r[2] && r[2] !== '00000000').map((r) => {
      const n = parseInt(r[2]!, 16)
      return [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255].join('.')
    })
  } catch {
    return []
  }
}

const isPrivate = (ip: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)

function localNetworkGuesses(): string[] {
  return Object.values(networkInterfaces()).flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal && isPrivate(a.address))
    .map((a) => a!.address.replace(/\.\d+$/, '.1'))
}

export async function discoverRouters(timeoutMs = 2500, signal?: AbortSignal): Promise<Found[]> {
  const hosts = [...new Set([...(await defaultGateways()), ...localNetworkGuesses(), ...COMMON])]
  const found = await Promise.all(hosts.map(async (host) => {
    const url = `http://${host}`
    try {
      const def = await detectDriver({ url, timeoutMs }, signal)
      return { url, driver: def.id, label: def.label }
    } catch {
      return undefined
    }
  }))
  return found.filter((f): f is Found => !!f)
}
