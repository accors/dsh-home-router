// Bundles both halves into lib/. Workspace packages (@dsh-home-router/*) are inlined so the published
// package has no dependency the user must install; dsh's own packages stay external (peer dependencies).
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = new URL('..', import.meta.url)
const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))
// fileURLToPath, not URL.pathname: on Windows the latter is "/C:/..." and esbuild cannot find it.
const src = (p) => fileURLToPath(new URL(p, root))

// Host half: one ESM file for dsh's Loader.
await build({
  entryPoints: [src('src/plugin.ts')],
  outfile: src('lib/plugin.js'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  external: ['@deepseek-ai/*'],
  legalComments: 'none',
  logLevel: 'warning',
})

// Browser half: dsh's client module loader wants one script registering a lazy CommonJS factory.
// React and @deepseek-ai packages come from the page's shared module table.
const out = await build({
  entryPoints: [src('src/client/index.ts')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  external: ['react', 'react/*', 'react-dom', '@deepseek-ai/*'],
  legalComments: 'none',
  logLevel: 'warning',
})
const client =
  `window.__ModuleLoader__.load({id:${JSON.stringify(pkg.name)},factory:require=>{` +
  'var module={exports:{}};var exports=module.exports;\n' +
  out.outputFiles[0].text +
  '\nreturn module.exports}});\n'
writeFileSync(src('lib/client.js'), client)
console.log(`lib/plugin.js + lib/client.js (${client.length} bytes)`)
