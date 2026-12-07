/**
 * `home-router-mcp`: the router tools over MCP on stdio. Logs go to stderr; stdout carries the protocol.
 * `home-router-mcp setup [--port N]`: the setup page for the router's address and password.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createServer } from './server.ts'

declare const __VERSION__: string | undefined
const version = typeof __VERSION__ === 'string' ? __VERSION__ : '0.0.0'

if (process.argv[2] === 'setup') {
  const { runSetup } = await import('./setup.ts')
  process.exit(await runSetup(process.argv.slice(3)))
}

const server = createServer(undefined, version)
const stop = () => void server.close().finally(() => process.exit(0))
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
await server.connect(new StdioServerTransport())
