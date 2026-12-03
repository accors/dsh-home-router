import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { accessOfMethod, apiCalls, categoriesOfApi } from '../src/analyzers/xiaomi.ts'
import { analyze } from '../src/index.ts'

// A tiny MiWiFi-shaped tree, written for this test.
const root = mkdtempSync(join(tmpdir(), 'fwkit-mi-'))
const put = (rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), text)
}
put('usr/share/xiaoqiang/xiaoqiang_version', "config core 'version'\n\toption ROM '9.9.9'\n\toption HARDWARE 'TEST1'\n")
put('usr/lib/lua/luci/view/web/inc/sysinfo.htm', `$.getJSON('<%=luci.dispatcher.build_url("api", "misystem", "devicelist")%>');
$.getJSON('<%=luci.dispatcher.build_url("api", "xqsystem", "reboot")%>')`)
put('www/static/js/main.js', 'a:function(e){return l("/api/xqnetwork/wan_info",e)},b:function(e){return f("/api/xqnetwork/set_wan",e)}')
put('www/index.html', '<p>no api</p>')
after(() => rmSync(root, { recursive: true, force: true }))

test('apiCalls finds template and bundle paths', () => {
  assert.deepEqual(apiCalls('build_url("api", "xqnetwork", "wan_info") /api/misystem/status'), ['misystem.status', 'xqnetwork.wan_info'])
})

test('accessOfMethod judges by name and leaves unclear names unknown', () => {
  assert.equal(accessOfMethod('get_wan_status'), 'read')
  assert.equal(accessOfMethod('wan_info'), 'read')
  assert.equal(accessOfMethod('set_wifi'), 'write')
  assert.equal(accessOfMethod('upgrade_rom'), 'write')
  assert.equal(accessOfMethod('reboot'), 'write')
  assert.equal(accessOfMethod('vpn_switch'), 'write')
  assert.equal(accessOfMethod('dmz'), 'unknown')
})

test('categoriesOfApi does not count every misystem method as system', () => {
  assert.deepEqual(categoriesOfApi('misystem.router_info'), ['system'])
  assert.deepEqual(categoriesOfApi('misystem.get_temp_control'), [])
  assert.deepEqual(categoriesOfApi('misystem.get_storage_device_list'), [])
})

test('analyze builds a catalog from a MiWiFi tree', () => {
  const c = analyze(root)
  assert.deepEqual(c.stacks, ['xiaomi-api'])
  assert.deepEqual(c.firmware, { vendor: 'Xiaomi', model: 'TEST1', version: '9.9.9' })
  assert.deepEqual(c.pages.map((p) => p.path), ['web/inc/sysinfo', 'www/static/js/main.js'])
  const by = Object.fromEntries(c.endpoints.map((e) => [e.name, e]))
  assert.equal(by['api:xqsystem.reboot'].access, 'write')
  assert.deepEqual(by['api:xqsystem.reboot'].categories, [])
  assert.deepEqual(c.coverage.devices, ['api:misystem.devicelist'])
  assert.deepEqual(c.coverage.wan, ['api:xqnetwork.wan_info'])
})
