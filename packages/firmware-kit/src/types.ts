import type { Category } from '@dsh-home-router/sample-kit'

export const SCHEMA_VERSION = 1

/** read: allowed to read-only users / never changes state; write: changes state; both: granted in both kinds of ACL. */
export type Access = 'read' | 'write' | 'both' | 'unknown'

export interface Endpoint {
  /** ubus: "object.method" over JSON-RPC; lua: a LuCI controller path; http: a URL or tag the front end calls. */
  kind: 'ubus' | 'lua' | 'http'
  name: string
  access: Access
  categories: Category[]
  /**
   * Admin pages whose code can call it, directly or through a shared library the page loads (so this errs
   * towards too many). Empty: offered by the firmware but not used by any page.
   */
  usedBy: string[]
}

export interface Page {
  path: string
  title?: string
  /** Front-end view or template that renders it. */
  view?: string
  /** ACL groups the page needs (OpenWrt). */
  acl?: string[]
}

export interface FirmwareInfo {
  vendor?: string
  model?: string
  version?: string
  target?: string
  /** Where the maintainer got the image; the image itself is never committed. */
  source?: { url: string; sha256: string }
}

export interface FirmwareCatalog {
  schemaVersion: number
  kind: 'firmware-catalog'
  firmware: FirmwareInfo
  /** Which admin stacks were found: "openwrt-ubus", "luci-lua", "web". */
  stacks: string[]
  pages: Page[]
  endpoints: Endpoint[]
  /** UCI configuration files the admin pages read and write (OpenWrt). */
  uci?: { read: string[]; write: string[] }
  /** For each data category the dsh-home-router tools need: the read endpoints that provide it. */
  coverage: Record<Category, string[]>
  /** Admin code that could not be analyzed (e.g. LuCI controllers shipped as Lua bytecode); its endpoints are missing. */
  opaque?: string[]
}

/** What one analyzer found; merged into the catalog. */
export interface Finding {
  stack: string
  firmware?: FirmwareInfo
  pages: Page[]
  endpoints: Endpoint[]
  uci?: { read: string[]; write: string[] }
  opaque?: string[]
}
