// Builds dist/chromium (Chrome, Edge) and dist/firefox from one source tree.
import { build } from 'esbuild'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))

// Names and descriptions per browser language (_locales); English is the fallback.
const LOCALES = {
  en: {
    name: 'Home Router API Exporter',
    short_name: 'Router Exporter',
    description: "Exports your router admin page's API data, redacted locally, so home-router can support your router model. Nothing is uploaded.",
  },
  zh_CN: {
    name: '路由器后台接口导出',
    short_name: '接口导出',
    description: '导出路由器管理后台的接口数据（在本机自动打码），用于让 home-router 支持你的路由器型号。不上传任何内容。',
  },
}
const msg = (key) => `__MSG_${key}__`

const ICON_SIZES = [16, 32, 48, 96, 128]
const ICONS = Object.fromEntries(ICON_SIZES.map((n) => [n, `icons/icon-${n}.png`]))

const common = {
  manifest_version: 3,
  name: msg('name'),
  short_name: msg('short_name'),
  version: pkg.version,
  description: msg('description'),
  default_locale: 'en',
  // declarativeNetRequestWithHostAccess: the write gate's network layer, only on the origin the user granted.
  permissions: ['storage', 'scripting', 'activeTab', 'declarativeNetRequestWithHostAccess'],
  // 16 and 32 are a simplified drawing that stays legible in the toolbar; the larger sizes carry the details.
  icons: ICONS,
  action: { default_popup: 'popup.html', default_title: msg('name'), default_icon: { 16: ICONS[16], 32: ICONS[32] } },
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
      // Chromium works from the activeTab grant of the toolbar click, which lasts while the tab stays on the
      // router's origin, reloads included. In Firefox activeTab ends at every reload and does not cover
      // declarativeNetRequest, so Firefox asks for the one origin at the start of a recording instead.
      optional_host_permissions: ['http://*/*', 'https://*/*'],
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
  for (const [locale, texts] of Object.entries(LOCALES)) {
    const messages = Object.fromEntries(Object.entries(texts).map(([k, message]) => [k, { message }]))
    await mkdir(join(out, '_locales', locale), { recursive: true })
    await writeFile(join(out, '_locales', locale, 'messages.json'), JSON.stringify(messages, null, 2) + '\n')
  }
  await mkdir(join(out, 'icons'))
  for (const n of ICON_SIZES) await copyFile(join(root, 'icons', `icon-${n}.png`), join(out, 'icons', `icon-${n}.png`))
  await writeFile(join(out, 'manifest.json'), JSON.stringify(target.manifest, null, 2) + '\n')
  console.log(`dist/${name}`)
}
