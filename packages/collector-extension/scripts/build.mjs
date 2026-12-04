// Builds dist/chromium (Chrome, Edge) and dist/firefox from one source tree.
import { build } from 'esbuild'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))

// The extension's public name is not decided yet; this placeholder is used until it is.
const NAME = 'Router Sample Collector (dev)'
const DESCRIPTION = 'Records your router admin page\'s own API traffic, redacts it, and exports a sample pack so dsh-home-router can support your router model.'

const common = {
  manifest_version: 3,
  name: NAME,
  version: pkg.version,
  description: DESCRIPTION,
  // declarativeNetRequestWithHostAccess: the write gate's network layer, only on the origin the user granted.
  permissions: ['storage', 'scripting', 'activeTab', 'declarativeNetRequestWithHostAccess'],
  optional_host_permissions: ['http://*/*', 'https://*/*'],
  action: { default_popup: 'popup.html', default_title: NAME },
}

const targets = {
  chromium: {
    esbuildTarget: 'chrome116',
    manifest: { ...common, minimum_chrome_version: '116', background: { service_worker: 'background.js' } },
  },
  firefox: {
    esbuildTarget: 'firefox128',
    manifest: {
      ...common,
      background: { scripts: ['background.js'] },
      browser_specific_settings: {
        gecko: {
          id: 'router-collector@dsh-home-router',
          strict_min_version: '128.0',
          // Phase 1 sends nothing anywhere; revisit when upload lands.
          data_collection_permissions: { required: ['none'] },
        },
      },
    },
  },
}

for (const [name, target] of Object.entries(targets)) {
  const out = join(root, 'dist', name)
  await rm(out, { recursive: true, force: true })
  await mkdir(out, { recursive: true })
  await build({
    entryPoints: ['background', 'hook', 'relay', 'popup', 'preview'].map((e) => join(root, 'src', `${e}.ts`)),
    outdir: out,
    bundle: true,
    format: 'iife',
    target: target.esbuildTarget,
    legalComments: 'none',
    logLevel: 'warning',
  })
  for (const f of ['popup.html', 'preview.html', 'ui.css']) await copyFile(join(root, 'src', f), join(out, f))
  await writeFile(join(out, 'manifest.json'), JSON.stringify(target.manifest, null, 2) + '\n')
  console.log(`dist/${name}`)
}
