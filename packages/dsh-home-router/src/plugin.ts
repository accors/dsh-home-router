/** DeepSeek Harness plugin: read-only tools for home routers through their own web console, one driver per brand. */
import { createHash } from 'node:crypto'
import { redact } from '@dsh-home-router/sample-kit'
import type { Context, Volatile } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-credentials'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { defineTool } from '@deepseek-ai/dsh-tools'
import Schema from '@deepseek-ai/schemastery'
import { AUTO_DRIVER, AUTO_LABEL } from './drivers/catalog.ts'
import { detectDriver } from './drivers/detect.ts'
import { DRIVERS } from './drivers/index.ts'
import { RouterError } from './errors.ts'
import { DEFAULT_ENV_FILE, DEFAULT_PASSWORD_REF, resolveSettings, type PluginSettings, type SecretLookup } from './settings.ts'
import type { DriverDefinition, Json, RouterDriver } from './types.ts'

export const name = 'dsh-home-router'
export const inject = ['tools']

type Live<T> = { [K in keyof T]-?: Volatile<T[K]> }
export type Config = Live<PluginSettings>

export const Config = Schema.object({
  driver: Schema.union([
    Schema.const(AUTO_DRIVER).description(AUTO_LABEL),
    ...Object.values(DRIVERS).map((d) => Schema.const(d.id).description(d.label)),
  ])
    .default(AUTO_DRIVER).description('路由器品牌/管理界面类型').volatile(),
  url: Schema.string().description('路由器管理地址，如 http://192.168.5.1').volatile(),
  username: Schema.string().description('管理员账号；留空则自动读取').volatile(),
  passwordRef: Schema.string().role('credential-ref').default(DEFAULT_PASSWORD_REF)
    .description('管理密码在凭据存储中的引用名；密码本身不写进配置').volatile(),
  insecure: Schema.boolean().default(false).description('HTTPS 管理地址使用自签名证书时跳过证书校验').volatile(),
  timeoutMs: Schema.number().min(1000).default(15000).description('单次请求超时（毫秒）').volatile(),
  idleLogoutMs: Schema.number().min(0).default(60000)
    .description('空闲多久后自动退出登录（毫秒），把管理会话让给浏览器；0 表示不退出').volatile(),
  envFile: Schema.string().description(`.env 文件路径（默认 ${DEFAULT_ENV_FILE}），供命令行/无界面环境使用`).volatile(),
})

/** Reads a field whether the Loader handed a volatile reference or a plain value. */
function snapshot(config: Config): PluginSettings {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(config)) {
    out[k] = v && typeof v === 'object' && typeof (v as Volatile<unknown>).get === 'function' ? (v as Volatile<unknown>).get() : v
  }
  return out as PluginSettings
}

const OBJ = { type: 'object', additionalProperties: true } as const
const OBJ_LIST = { type: 'array', items: OBJ } as const
const asText = (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }]

export function apply(ctx: Context, config: Config) {
  // The credential store is optional: without it the password comes from the environment or the .env file.
  const lookupSecret: SecretLookup = async (ref) => {
    const store = ctx.get('credentials')
    if (!store) return undefined
    let key
    try {
      key = credentialRef(ref)
    } catch (err) {
      throw new RouterError(`密码引用名不合法: ${ref}（只能是字母、数字和下划线）`, 'ROUTER_CONFIG', { cause: err })
    }
    return (await store.resolve(key))?.value
  }

  // One driver per effective settings; a change (including a rotated password) logs the old one out.
  // "auto" looks at the router once per address and keeps the answer until the settings change.
  let current: { key: string; def: DriverDefinition; driver: RouterDriver } | undefined
  let detected: { key: string; def: DriverDefinition } | undefined
  async function resolve(signal?: AbortSignal): Promise<{ def: DriverDefinition; driver: RouterDriver }> {
    const { driver: chosen, options } = await resolveSettings(snapshot(config), lookupSecret)
    let def = chosen
    if (!def) {
      const where = JSON.stringify([options.url, options.insecure])
      if (detected?.key !== where) detected = { key: where, def: await detectDriver(options, signal) }
      def = detected.def
    }
    const key = createHash('sha256').update(JSON.stringify([def.id, options])).digest('hex')
    if (current?.key !== key) {
      void current?.driver.close()
      current = { key, def, driver: def.create(options) }
    }
    return current
  }
  const driver = async (signal?: AbortSignal) => (await resolve(signal)).driver

  ctx.effect(() => () => {
    void current?.driver.close()
    current = undefined
  })

  ctx.tools.register(defineTool({
    name: 'router_status',
    description: '家用路由器总览：WAN 是否联网、实时上下行速率（Kbps）、在线设备数、Mesh 节点数，以及所用驱动（driver）和它支持的查询（capabilities）。了解家里网络整体情况时先调用它；不在 capabilities 里的查询这个品牌没有适配，改用 router_raw。',
    parameters: {},
    output: { schema: OBJ, render: asText },
    async execute(_args, exec) {
      const { def, driver: d } = await resolve(exec.signal)
      return { ...(await d.status(exec.signal)), driver: def.id, capabilities: [...def.capabilities] }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'router_devices',
    description: '列出连接到路由器（含 Mesh 子节点）的终端：名称、MAC、IP、厂商、类型、频段、所连节点、实时速率（Kbps）、累计流量（字节）、在线时长（秒）。默认只含在线设备。',
    parameters: {
      include_offline: { type: 'boolean', description: '为 true 时包含离线的历史设备' },
    },
    output: { schema: { type: 'object', additionalProperties: true, properties: { count: { type: 'integer' }, devices: OBJ_LIST } } as const, render: asText },
    async execute(args, exec) {
      const devices = await (await driver(exec.signal)).devices(args.include_offline ?? false, exec.signal)
      return { count: devices.length, devices } as unknown as Record<string, Json>
    },
  }))

  ctx.tools.register(defineTool({
    name: 'router_device',
    description: '按 MAC 地址查询单个终端：统一字段之外，raw 里是路由器返回的全部原始信息。',
    parameters: {
      mac: { type: 'string', required: true, description: 'MAC 地址，冒号或短横线分隔均可' },
    },
    output: { schema: OBJ, render: asText },
    async execute(args, exec) {
      return redact((await (await driver(exec.signal)).device(args.mac, exec.signal)) as unknown as Json) as Record<string, Json>
    },
  }))

  ctx.tools.register(defineTool({
    name: 'router_wan',
    description: '路由器外网（WAN）连接：是否联网、拨号方式、IP、网关、DNS、IPv6 地址与前缀、MTU、在线时长（秒）、实时速率（Kbps）。',
    parameters: {},
    output: { schema: OBJ, render: asText },
    async execute(_args, exec) {
      return (await driver(exec.signal)).wan(exec.signal)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'router_ports',
    description: '路由器各网口：是否接线、协商速率与最大速率（Mbps，未接线为 null）、是否上行（WAN）口、实时收发速率（以路由器为视角）。',
    parameters: {},
    output: { schema: OBJ_LIST, render: asText },
    async execute(_args, exec) {
      return (await driver(exec.signal)).ports(exec.signal)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'router_wifi',
    description: '路由器的 Wi-Fi 网络列表：SSID、是否启用、加密方式，以及 MLO 是否开启。不返回密码。',
    parameters: {},
    output: { schema: OBJ, render: asText },
    async execute(_args, exec) {
      return (await driver(exec.signal)).wifi(exec.signal)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'router_topology',
    description: 'Mesh 组网拓扑：主路由与各子节点的名称、型号、IP、固件、回程方式与速率（Mbps）、下挂终端数、上级节点。',
    parameters: {},
    output: { schema: OBJ, render: asText },
    async execute(_args, exec) {
      return (await driver(exec.signal)).topology(exec.signal)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'router_info',
    description: '主路由的品牌、型号、固件与硬件版本、序列号、运行时长（秒）。',
    parameters: {},
    output: { schema: OBJ, render: asText },
    async execute(_args, exec) {
      return (await driver(exec.signal)).info(exec.signal)
    },
  }))

  const rawHints = Object.values(DRIVERS).map((d) => d.rawHint).join(' ')
  ctx.tools.register(defineTool({
    name: 'router_raw',
    description:
      `只读：读取路由器管理界面的原始数据页，仅在其他 router_ 工具缺少所需字段时使用。${rawHints}` +
      '报“不支持”说明该型号没有这个页面，不要反复重试。',
    parameters: {
      page: { type: 'string', required: true, description: '数据页名，格式见工具说明' },
      params: { type: 'object', additionalProperties: true, description: '附加查询参数（值为字符串）；不能带会修改设置的参数' },
    },
    output: { schema: OBJ, render: asText },
    async execute(args, exec) {
      const params: Record<string, string> = {}
      for (const [k, v] of Object.entries((args.params ?? {}) as Record<string, Json>)) params[k] = String(v)
      return redact(await (await driver(exec.signal)).raw(args.page, params, exec.signal)) as Record<string, Json>
    },
  }))
}
