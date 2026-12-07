/**
 * MCP server exposing the read-only router tools. Settings come from ROUTER_* environment variables
 * and the .env file (default ~/.config/home-router/.env), exactly as for the dsh plugin without a settings page.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js'
import { checkArgs, createSession, resolveSettings, RouterError, TOOLS, type OutputSchema, type ParamSpec, type RouterSession } from '@dsh-home-router/core'

export const SERVER_NAME = 'home-router-mcp'

/** JSON Schema for one tool's arguments. */
function inputSchema(params: Record<string, ParamSpec>): Tool['inputSchema'] {
  const properties: Record<string, object> = {}
  const required: string[] = []
  for (const [name, p] of Object.entries(params)) {
    const { required: req, ...schema } = p
    properties[name] = schema
    if (req) required.push(name)
  }
  return { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false }
}

const text = (t: string, isError = false): CallToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError } : {}) })

/** structuredContent must be an object, so a list (or any other non-object, as router_raw can return) goes under `items`. */
const outputSchema = (o: OutputSchema): Tool['outputSchema'] =>
  (o.type === 'array' ? { type: 'object', properties: { items: o }, required: ['items'] } : o) as Tool['outputSchema']

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function createServer(
  session: RouterSession = createSession(() => resolveSettings({}, undefined)),
  version = '0.0.0',
): Server {
  const server = new Server({ name: SERVER_NAME, version }, { capabilities: { tools: {} } })

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: inputSchema(t.parameters),
      outputSchema: outputSchema(t.output),
      // Every tool only reads; router_diagnose also connects to a public host.
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: t.openWorld === true },
    })),
  }))

  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const spec = TOOLS.find((t) => t.name === req.params.name)
    if (!spec) return text(`未知工具: ${req.params.name}`, true)
    const args = (req.params.arguments ?? {}) as Record<string, unknown>
    const bad = checkArgs(spec, args)
    if (bad) return text(`参数错误: ${bad}`, true)
    try {
      const result = await spec.execute(session, args, extra.signal)
      // The text stays for clients that read only content; structuredContent carries the same data.
      return {
        ...text(JSON.stringify(result, null, 2)),
        structuredContent: isRecord(result) ? result : { items: result },
      }
    } catch (err) {
      // Router errors are written for the model; anything else is reported by name only, details go to the local log.
      if (err instanceof RouterError) return text(`[${err.code}] ${err.message}`, true)
      if (err instanceof Error && err.name === 'AbortError') throw err
      console.error(`${SERVER_NAME}: ${spec.name} failed:`, err)
      return text(`[INTERNAL] 内部错误（${err instanceof Error ? err.name : typeof err}），详情见 MCP 服务日志`, true)
    }
  })

  server.onclose = () => session.close()
  return server
}
