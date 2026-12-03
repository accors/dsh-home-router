/** DeepSeek Harness plugin: read-only tools for home routers through their own web console, one driver per brand. */
import type { Context, Volatile } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-credentials'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { defineTool } from '@deepseek-ai/dsh-tools'
import Schema from '@deepseek-ai/schemastery'
import {
  AUTO_DRIVER, AUTO_LABEL, createSession, DEFAULT_ENV_FILE, DEFAULT_PASSWORD_REF, DRIVERS, resolveSettings, RouterError, TOOLS,
  type RouterSettings, type SecretLookup,
} from '@dsh-home-router/core'
import { overviewRoute, type ConnectionFetch } from './overview.ts'

export const name = 'dsh-home-router'
export const inject = ['tools']

type Live<T> = { [K in keyof T]-?: Volatile<T[K]> }
export type Config = Live<RouterSettings>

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
function snapshot(config: Config): RouterSettings {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(config)) {
    out[k] = v && typeof v === 'object' && typeof (v as Volatile<unknown>).get === 'function' ? (v as Volatile<unknown>).get() : v
  }
  return out as RouterSettings
}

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

  const session = createSession(() => resolveSettings(snapshot(config), lookupSecret))
  ctx.effect(() => () => session.close())

  // The router tab in the right sidebar reads through an owner-only route; hosts without Connection skip it.
  ctx.inject(['connection'], (c) => {
    const connection = (c as unknown as { connection: ConnectionFetch }).connection
    c.effect(() => connection.fetch.register(overviewRoute(session)), 'home-router: overview route')
  })

  for (const spec of TOOLS) {
    // The specs are plain data; dsh's literal-typed schema helpers cannot see through them.
    ctx.tools.register(defineTool({
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters as never,
      output: { schema: spec.output as never, render: asText },
      execute: (async (args: Record<string, unknown>, exec: { signal?: AbortSignal }) => {
        try {
          return await spec.execute(session, args, exec.signal)
        } catch (err) {
          // dsh shows HarnessError codes to the model; the core stays framework-free.
          if (err instanceof RouterError) throw new HarnessError(err.message, err.code, { cause: err })
          throw err
        }
      }) as never,
    }))
  }
}
