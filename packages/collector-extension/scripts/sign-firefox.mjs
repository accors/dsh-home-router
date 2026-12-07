// Signs dist/firefox as an unlisted (self-distributed) add-on on addons.mozilla.org; the .xpi lands in dist/signed.
// The AMO API key is read from ~/.config/dsh-home-router/amo.env (WEB_EXT_API_KEY, WEB_EXT_API_SECRET), or the
// file AMO_ENV names, and only passed to web-ext through its environment: nothing here prints it.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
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

const run = spawnSync(
  'npx',
  ['-y', 'web-ext@10.9.0', 'sign', '--channel', 'unlisted', '--source-dir', join(root, 'dist', 'firefox'), '--artifacts-dir', join(root, 'dist', 'signed')],
  { stdio: 'inherit', env: { ...process.env, ...keys } },
)
process.exit(run.status ?? 1)
