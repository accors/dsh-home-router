/**
 * The read-only router tools, independent of any agent framework: name, description, parameters,
 * output shape and what they do. The dsh plugin and the MCP server only adapt these.
 */
import { maskIdentifiers, redact } from '@dsh-home-router/sample-kit'
import { diagnose } from './diagnose.ts'
import { DRIVERS } from './drivers/index.ts'
import { RouterError } from './errors.ts'
import type { RouterSession } from './session.ts'
import { withSetupLink } from './setup/index.ts'
import type { Json } from './types.ts'

/** Words that name an action rather than data. Checked on every raw read, whatever the brand. */
const ACTION_WORD = /reboot|restart|reset|restore|factory|upgrade|backup|logout|delete|remove|apply|reconnect|unbind/i
/** Verbs as whole words: set_x, x/do, setAlias, doFormat; not settings, address, delay or information. */
const ACTION_VERB = /(?:(?<![A-Za-z])|(?<=[a-z])(?=[A-Z]))(?:[Ss]et|[Dd]o|[Aa]dd|[Dd]el|[Ss]ave|[Cc]ommit|[Cc]hange|[Mm]odify|[Ff]ormat)(?:[^a-z]|$)/

/**
 * The first check on a raw read, before the driver's own: a page name, parameter name or value that names
 * an action is refused. Each driver then accepts only the page shapes and parameters it knows.
 */
export function refuseActionLike(page: string, params: Record<string, string>): void {
  for (const s of [page, ...Object.keys(params), ...Object.values(params)]) {
    if (ACTION_WORD.test(s) || ACTION_VERB.test(s)) {
      throw new RouterError(`${s} 看起来是操作而不是读取，已拒绝（router_raw 只读）`, 'ROUTER_CONFIG')
    }
  }
}

export type ParamSpec =
  | { type: 'string'; description: string; required?: boolean }
  | { type: 'boolean'; description: string; required?: boolean }
  | { type: 'integer'; description: string; required?: boolean }
  | { type: 'object'; description: string; required?: boolean; additionalProperties: true }

export type OutputSchema = { type: 'object' | 'array'; [key: string]: unknown }

export interface ToolSpec {
  name: string
  description: string
  parameters: Record<string, ParamSpec>
  output: OutputSchema
  /** Reaches hosts outside the home network (MCP's openWorldHint). Every tool only reads. */
  openWorld?: boolean
  execute(session: RouterSession, args: Record<string, unknown>, signal?: AbortSignal): Promise<Json>
}

const OBJ = { type: 'object', additionalProperties: true } as const
const OBJ_LIST = { type: 'array', items: OBJ } as const

const driver = async (s: RouterSession, signal?: AbortSignal) => (await s.resolve(signal)).driver
const json = (v: unknown) => v as Json

const rawHints = Object.values(DRIVERS).map((d) => d.rawHint).join(' ')

const SPECS: readonly ToolSpec[] = [
  {
    name: 'router_status',
    description: '家用路由器总览：WAN 是否联网、实时上下行速率（Kbps）、在线设备数、Mesh 节点数，以及所用驱动（driver）、它支持的查询（capabilities）和驱动是否尚未经真机验证（experimental，为 true 时字段含义可能有误，结论应谨慎）。了解家里网络整体情况时先调用它；不在 capabilities 里的查询这个品牌没有适配，改用 router_raw。',
    parameters: {},
    output: OBJ,
    async execute(s, _args, signal) {
      const { def, driver: d } = await s.resolve(signal)
      return json({ ...(await d.status(signal)), driver: def.id, capabilities: [...def.capabilities], experimental: def.experimental })
    },
  },
  {
    name: 'router_devices',
    description: '列出连接到路由器（含 Mesh 子节点）的终端：名称、MAC、IP、厂商、类型、频段、所连节点、实时速率（Kbps）、累计流量（字节）、在线时长（秒）。默认只含在线设备。',
    parameters: {
      include_offline: { type: 'boolean', description: '为 true 时包含离线的历史设备' },
    },
    output: { type: 'object', additionalProperties: true, properties: { count: { type: 'integer' }, devices: OBJ_LIST } },
    async execute(s, args, signal) {
      const devices = await (await driver(s, signal)).devices(args.include_offline === true, signal)
      return json({ count: devices.length, devices })
    },
  },
  {
    name: 'router_device',
    description: '按 MAC 地址查询单个终端：统一字段之外，raw 里是路由器返回的全部原始信息。',
    parameters: {
      mac: { type: 'string', required: true, description: 'MAC 地址，冒号或短横线分隔均可' },
    },
    output: OBJ,
    async execute(s, args, signal) {
      return redact(json(await (await driver(s, signal)).device(String(args.mac), signal)))
    },
  },
  {
    name: 'router_wan',
    description: '路由器外网（WAN）连接：是否联网、拨号方式、IP、网关、DNS、IPv6 地址与前缀、MTU、在线时长（秒）、实时速率（Kbps）。',
    parameters: {},
    output: OBJ,
    execute: async (s, _args, signal) => json(await (await driver(s, signal)).wan(signal)),
  },
  {
    name: 'router_ports',
    description: '路由器各网口：是否接线、协商速率与最大速率（Mbps，未接线为 null）、是否上行（WAN）口、实时收发速率（Kbps，以路由器为视角：rx 为路由器从该口收到的）。',
    parameters: {},
    output: OBJ_LIST,
    execute: async (s, _args, signal) => json(await (await driver(s, signal)).ports(signal)),
  },
  {
    name: 'router_wifi',
    description: '路由器的 Wi-Fi 网络列表：SSID、是否启用、加密方式，以及 MLO 是否开启。不返回密码。',
    parameters: {},
    output: OBJ,
    execute: async (s, _args, signal) => json(await (await driver(s, signal)).wifi(signal)),
  },
  {
    name: 'router_topology',
    description: 'Mesh 组网拓扑：主路由与各子节点的名称、型号、IP、固件、回程方式与速率（Mbps）、下挂终端数、上级节点。',
    parameters: {},
    output: OBJ,
    execute: async (s, _args, signal) => json(await (await driver(s, signal)).topology(signal)),
  },
  {
    name: 'router_info',
    description: '主路由的品牌、型号、固件与硬件版本、序列号、运行时长（秒）。',
    parameters: {},
    output: OBJ,
    execute: async (s, _args, signal) => json(await (await driver(s, signal)).info(signal)),
  },
  {
    name: 'router_diagnose',
    openWorld: true,
    description:
      '网络质量诊断：从运行本工具的这台机器测到路由器和到公网的 TCP 连接失败率（fail_pct，不等于 ICMP 丢包率）、平均/最大延迟、抖动（毫秒），并给出结论（verdict），' +
      '区分是内网（Wi-Fi、网线）还是外网（宽带、运营商）的问题。用户问“网卡不卡、是不是掉线、延迟高不高”时调用。' +
      '测的是这台机器的网络，不代表手机等其他设备；目标固定（路由器和一个公网地址），不能指定。用 TCP 连接耗时测量，不登录路由器，约 5 秒。',
    parameters: {
      count: { type: 'integer', description: '每个目标测几次，5 到 40，默认 20' },
    },
    output: OBJ,
    async execute(s, args, signal) {
      const { options, probe } = await s.settings()
      const count = typeof args.count === 'number' ? Math.min(40, Math.max(5, Math.round(args.count))) : 20
      return diagnose(options.url, probe, count, signal)
    },
  },
  {
    name: 'router_raw',
    description:
      `只读：读取路由器管理界面的原始数据页，仅在其他 router_ 工具缺少所需字段时使用。${rawHints}` +
      '报“不支持”说明该型号没有这个页面，不要反复重试。',
    parameters: {
      page: { type: 'string', required: true, description: '数据页名，格式见工具说明' },
      params: { type: 'object', additionalProperties: true, description: '附加查询参数（值为字符串）；不能带会修改设置的参数' },
    },
    output: OBJ,
    async execute(s, args, signal) {
      const params: Record<string, string> = {}
      const given = args.params && typeof args.params === 'object' ? (args.params as Record<string, Json>) : {}
      for (const [k, v] of Object.entries(given)) params[k] = String(v)
      refuseActionLike(String(args.page), params)
      return redact(await (await driver(s, signal)).raw(String(args.page), params, signal))
    },
  },
]

/**
 * Every result passes through maskIdentifiers: serial numbers and public IP addresses are masked before they
 * reach the model. MACs, names and LAN addresses stay, since router_device looks devices up by MAC.
 * A missing address or password comes back with a link to the setup page on this machine.
 */
export const TOOLS: readonly ToolSpec[] = SPECS.map((spec) => ({
  ...spec,
  async execute(s, args, signal) {
    try {
      return maskIdentifiers(await spec.execute(s, args, signal))
    } catch (err) {
      throw await withSetupLink(err)
    }
  },
}))

/**
 * Checks arguments against a tool's parameters, for hosts that do not validate them before calling.
 * Returns a message for the model, or undefined when they are fine.
 */
export function checkArgs(spec: ToolSpec, args: Record<string, unknown>): string | undefined {
  for (const [name, p] of Object.entries(spec.parameters)) {
    const v = args[name]
    if (v === undefined || v === null) {
      if (p.required) return `缺少参数 ${name}`
      continue
    }
    const ok = p.type === 'object' ? typeof v === 'object' && !Array.isArray(v) : p.type === 'integer' ? Number.isInteger(v) : typeof v === p.type
    if (!ok) return `参数 ${name} 应为 ${p.type}`
  }
  const unknown = Object.keys(args).filter((k) => !(k in spec.parameters))
  return unknown.length ? `未知参数: ${unknown.join(', ')}` : undefined
}
