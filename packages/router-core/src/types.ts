/**
 * Brand-neutral results every driver returns, and the driver contract.
 * Fields a router does not report are left out rather than guessed.
 * Rates are in Kbps, traffic in bytes, durations in seconds.
 */

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

export type RouterInfo = {
  brand: string
  model?: string
  name?: string
  manufacturer?: string
  serial?: string
  firmware?: string
  hardware?: string
  uptime_sec?: number
}

export type RouterStatus = {
  wan_connected: boolean | null
  /** The router's own wording, e.g. "Connected". */
  wan_status?: string
  wan_down_kbps?: number
  wan_up_kbps?: number
  online_devices?: number
  mesh_nodes?: number
  /** Added by the plugin: the driver in use and the queries it maps. */
  driver?: string
  capabilities?: Capability[]
  experimental?: boolean
}

export type Device = {
  mac: string
  name?: string
  hostname?: string
  ip?: string
  online: boolean
  vendor?: string
  type?: string
  /** "2.4G", "5G", "6G", "MLO" (several bands at once) or "wired". */
  band?: string
  rssi?: number
  /** Name and MAC of the mesh node or AP the device is attached to. */
  ap?: string
  ap_mac?: string
  down_kbps?: number
  up_kbps?: number
  bytes_rx?: number
  bytes_tx?: number
  online_time_sec?: number
  guest?: boolean
}

export type Wan = {
  connected: boolean | null
  status?: string
  status_v6?: string
  error?: string
  /** Connection type as the router names it, e.g. PPPoE, DHCP. */
  type?: string
  ip?: string
  gateway?: string
  dns: string[]
  ipv6?: string
  ipv6_prefix?: string
  mtu?: number
  uptime_sec?: number
  mac?: string
  down_kbps?: number
  up_kbps?: number
}

export type Port = {
  name: string
  id: string | null
  upstream: boolean
  /** Negotiated speed in Mbps; "auto" when the router reports auto-negotiation without a speed; null when unplugged. */
  speed_mbps: number | 'auto' | null
  max_speed_mbps: number | 'auto' | null
  connected?: boolean
  /** Live rates in Kbps from the router's point of view (rx: received by the router on this port). */
  rx_kbps?: number
  tx_kbps?: number
}

export type Ssid = {
  ssid: string
  enabled: boolean
  security?: string
  encryption?: string
  id?: string
}

export type Wifi = {
  ssids: Ssid[]
  mlo_enabled?: boolean | null
}

export type MeshNode = {
  name?: string
  model?: string
  ip?: string
  mac?: string
  firmware?: string
  /** "wired", "wireless" or the router's own wording. */
  backhaul?: string
  link_speed_mbps?: number
  backhaul_rssi?: number
  clients?: number
  id?: string
  parent?: string
}

export type Topology = {
  count: number
  nodes: MeshNode[]
}

/** One brand's protocol: login, session handling and mapping its pages to the shapes above. */
export interface RouterDriver {
  info(signal?: AbortSignal): Promise<RouterInfo>
  status(signal?: AbortSignal): Promise<RouterStatus>
  devices(includeOffline: boolean, signal?: AbortSignal): Promise<Device[]>
  /** The unified device plus everything the router knows about it, unmapped. */
  device(mac: string, signal?: AbortSignal): Promise<Device & { raw: Json }>
  wan(signal?: AbortSignal): Promise<Wan>
  ports(signal?: AbortSignal): Promise<Port[]>
  wifi(signal?: AbortSignal): Promise<Wifi>
  topology(signal?: AbortSignal): Promise<Topology>
  /** Read-only access to one raw page; the driver validates `page` and rejects parameters that could change settings. */
  raw(page: string, params: Record<string, string>, signal?: AbortSignal): Promise<Json>
  close(): Promise<void>
}

export interface DriverOptions {
  url: string
  password: string
  username?: string
  insecure?: boolean
  timeoutMs?: number
  idleLogoutMs?: number
}

/** The unified queries; a driver lists the ones it maps, the rest stay reachable through `router_raw`. */
export type Capability = 'info' | 'status' | 'devices' | 'wan' | 'ports' | 'wifi' | 'topology'

/** An unauthenticated GET for brand detection: never logs in, so it cannot trip a login lockout. */
export type Probe = (path: string) => Promise<{ status: number; body: string }>

export interface DriverDefinition {
  id: string
  /** Shown in settings and tool output. */
  label: string
  /** Tells the model what `router_raw`'s `page` means for this brand. */
  rawHint: string
  capabilities: readonly Capability[]
  /** Written from firmware or other projects and not yet run against a live router: treat its data with care. */
  experimental: boolean
  /** True when the web console at the probed address looks like this brand's. */
  detect(probe: Probe): Promise<boolean>
  create(options: DriverOptions): RouterDriver
}

/** Plain values of the settings a host passes in. The password is never one of them. */
export interface RouterSettings {
  driver?: string
  url?: string
  username?: string
  passwordRef?: string
  insecure?: boolean
  timeoutMs?: number
  idleLogoutMs?: number
  envFile?: string
}
