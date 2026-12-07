// Signs dist/firefox as an unlisted (self-distributed) add-on on addons.mozilla.org; the .xpi lands in dist/signed.
// If AMO already has this version (an earlier run timed out waiting for review), it downloads the signed file instead.
// The AMO API key is read from ~/.config/dsh-home-router/amo.env (WEB_EXT_API_KEY, WEB_EXT_API_SECRET), or the
// file AMO_ENV names, and only passed to web-ext through its environment: nothing here prints it.
import { spawnSync } from 'node:child_process'
import { createHmac, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const envFile = process.env.AMO_ENV ?? join(homedir(), '.config', 'dsh-home-router', 'amo.env')

const keys = {}
for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
  const m = /^\s*(WEB_EXT_API_KEY|WEB_EXT_API_SECRET)\s*=\s*(.*?)\s*$/.exec(line)
  if (m) keys[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
}
if (!keys.WEB_EXT_API_KEY || !keys.WEB_EXT_API_SECRET) {
  console.error(`${envFile} needs WEB_EXT_API_KEY and WEB_EXT_API_SECRET`)
  process.exit(2)
}

const manifest = JSON.parse(readFileSync(join(root, 'dist', 'firefox', 'manifest.json'), 'utf8'))
const id = manifest.browser_specific_settings.gecko.id
const outDir = join(root, 'dist', 'signed')

// AMO API auth: a short-lived HS256 JWT signed with the API secret.
function auth() {
  const iat = Math.floor(Date.now() / 1000)
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ iss: keys.WEB_EXT_API_KEY, jti: randomUUID(), iat, exp: iat + 60 })}`
  return { Authorization: `JWT ${body}.${createHmac('sha256', keys.WEB_EXT_API_SECRET).update(body).digest('base64url')}` }
}

const res = await fetch(
  `https://addons.mozilla.org/api/v5/addons/addon/${encodeURIComponent(id)}/versions/v${manifest.version}/`,
  { headers: auth() },
)
if (res.ok) {
  const { file } = await res.json()
  if (file?.status !== 'public') {
    console.error(`${manifest.version} is already on AMO but not signed yet (file status: ${file?.status}); run this again later`)
    process.exit(3)
  }
  const dl = await fetch(file.url, { headers: auth() })
  if (!dl.ok) {
    console.error(`download of the signed ${manifest.version} failed: HTTP ${dl.status}`)
    process.exit(1)
  }
  mkdirSync(outDir, { recursive: true })
  const out = join(outDir, new URL(file.url).pathname.split('/').pop())
  writeFileSync(out, Buffer.from(await dl.arrayBuffer()))
  console.log(`${manifest.version} was already signed; saved ${out}`)
  process.exit(0)
}
if (res.status !== 404) {
  console.error(`AMO version lookup failed: HTTP ${res.status}`)
  process.exit(1)
}

const run = spawnSync(
  'npx',
  ['-y', 'web-ext@10.9.0', 'sign', '--channel', 'unlisted', '--source-dir', join(root, 'dist', 'firefox'), '--artifacts-dir', outDir],
  { stdio: 'inherit', env: { ...process.env, ...keys } },
)
process.exit(run.status ?? 1)
