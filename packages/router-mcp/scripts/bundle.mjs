// Bundles the server into one file, the MCP SDK and the workspace packages included,
// so `npx home-router-mcp` installs nothing else.
import { chmodSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = new URL('..', import.meta.url)
const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))
// fileURLToPath, not URL.pathname: on Windows the latter is "/C:/..." and esbuild cannot find it.
const out = fileURLToPath(new URL('lib/cli.js', root))

await build({
  entryPoints: [fileURLToPath(new URL('src/cli.ts', root))],
  outfile: out,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  define: { __VERSION__: JSON.stringify(pkg.version) },
  // Some bundled CommonJS dependencies call require(); give ESM a real one.
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  legalComments: 'none',
  logLevel: 'warning',
})
chmodSync(out, 0o755)
console.log(`lib/cli.js (${readFileSync(out).length} bytes)`)
