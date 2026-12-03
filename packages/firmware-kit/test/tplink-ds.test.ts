import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { categoriesOfDs, pageUses, parseUciModules } from '../src/analyzers/tplink-ds.ts'
import { analyze } from '../src/index.ts'

// A tiny dynaform-shaped web root, written for this test.
const root = mkdtempSync(join(tmpdir(), 'fwkit-tp-'))
const put = (rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), text)
}
const UCI = 'var uciHosts={fileName:"hosts_info",secType:{},secName:{online:"online_host"},dynData:{},actionName:{}},' +
  'uciSys={fileName:"system",secName:{sys:"sys"},actionName:{reboot:"reboot",getDomain:"get_domain_array"}},' +
  'uciVpn={fileName:"sdwan",secName:{site:"site_info"}};'
put('web/web-static/dynaform/uci.js', UCI)
put('web/pc/Hosts.htm', '<script>function a(){var b={};b[uciHosts.fileName]={};b[uciHosts.fileName][KEY_NAME]=[uciHosts.secName.online];$.query(b,function(){})}</script>')
put('web/pc/Sys.htm', '<script>function r(){var b={};b[uciSys.fileName][uciSys.actionName.reboot]=null;$.action(b)}' +
  'function s(){var c={};c[uciSys.fileName][KEY_NAME]=uciSys.secName.sys;$.query(c);var d={};d[uciSys.fileName][uciSys.secName.sys]={};$.modify(d)}</script>')
put('web/pc/Static.htm', '<p>no requests</p>')
after(() => rmSync(root, { recursive: true, force: true }))

test('parseUciModules reads file names, sections and actions', () => {
  const mods = parseUciModules(UCI)
  assert.equal(mods.get('uciHosts')?.file, 'hosts_info')
  assert.equal(mods.get('uciSys')?.refs.actionName.reboot, 'reboot')
})

test('pageUses takes the method from the next helper call', () => {
  const uses = pageUses('x[uciSys.secName.sys]={};$.modify(x)', parseUciModules(UCI))
  assert.deepEqual([...uses.get('data:system.sys')!], ['set'])
})

test('categoriesOfDs leaves out unrelated modules and the router\'s own device info', () => {
  assert.deepEqual(categoriesOfDs('hosts_info', 'online_host'), ['devices'])
  assert.deepEqual(categoriesOfDs('sdwan', 'getTopologyStatus'), [])
  assert.ok(!categoriesOfDs('device_info', 'info').includes('devices'))
})

test('analyze builds a catalog from a dynaform web root', () => {
  const c = analyze(root)
  assert.deepEqual(c.stacks, ['tplink-ds'])
  assert.deepEqual(c.pages.map((p) => p.path), ['pc/Hosts.htm', 'pc/Sys.htm'])
  const by = Object.fromEntries(c.endpoints.map((e) => [e.name, e]))
  assert.equal(by['ds:hosts_info.online_host'].access, 'read')
  assert.equal(by['ds:system.sys'].access, 'both')
  assert.equal(by['ds:do system.reboot'].access, 'write')
  assert.deepEqual(by['ds:do system.reboot'].categories, [])
  assert.equal(by['ds:do system.get_domain_array'].access, 'read')
  assert.equal(by['ds:sdwan.site_info'].access, 'unknown')
  assert.deepEqual(c.coverage.devices, ['ds:hosts_info.online_host'])
})
