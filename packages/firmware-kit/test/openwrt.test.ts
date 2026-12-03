import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { declaredCalls, requires, ucodeMethods, uciLoads } from '../src/analyzers/openwrt.ts'
import { analyze, Rootfs } from '../src/index.ts'

// A tiny OpenWrt-shaped tree, written for this test.
const root = mkdtempSync(join(tmpdir(), 'fwkit-'))
const put = (rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), text)
}
put('etc/openwrt_release', "DISTRIB_ID='OpenWrt'\nDISTRIB_RELEASE='99.1.0'\nDISTRIB_TARGET='test/generic'\n")
put('usr/share/rpcd/acl.d/test.json', JSON.stringify({
  'status-index': { read: { ubus: { 'luci-rpc': ['getDHCPLeases', 'getNetworkDevices'], system: ['board'] }, uci: ['network'] } },
  'system-admin': { write: { ubus: { system: ['reboot'], uci: ['*'] }, uci: ['system'] } },
}))
put('usr/share/luci/menu.d/test.json', JSON.stringify({
  'admin/status/overview': { title: 'Overview', action: { type: 'template', path: 'admin_status/index' }, depends: { acl: ['status-index'] } },
  'admin/system/reboot': { title: 'Reboot', action: { type: 'view', path: 'system/reboot' } },
  'admin/network': { title: 'Network', action: { type: 'firstchild' } },
}))
put('www/luci-static/resources/view/status/include/10_dhcp.js', "'use strict';'require baseclass';'require rpc';'require network';var a=rpc.declare({object:'luci-rpc',method:'getDHCPLeases',expect:{'':{}}});")
put('www/luci-static/resources/network.js', "'use strict';'require rpc';var b=rpc.declare({object:'luci-rpc',method:'getNetworkDevices',expect:{'':{}}});")
put('www/luci-static/resources/view/system/reboot.js', "'use strict';'require rpc';var c=rpc.declare({object:'system',method:'reboot',expect:{result:0}});uci.load('system');")
put('usr/share/rpcd/ucode/luci', "'use strict';\nconst methods = {\n\tgetVersion: {\n\t\tcall: function() { return {}; }\n\t},\n\tsetPassword: {\n\t\targs: {}\n\t}\n};\n\nreturn { luci: methods };\n")
// A real directory outside the tree, holding a file a link inside the tree points at.
const outside = mkdtempSync(join(tmpdir(), 'fwkit-outside-'))
writeFileSync(join(outside, 'hostname'), 'outside\n')
after(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

test('source parsers', () => {
  assert.deepEqual(declaredCalls("rpc.declare({object:'a',method:'b',expect:{'':{}}});rpc.declare({ object: \"c\", method: \"d\" })"), ['a.b', 'c.d'])
  assert.deepEqual(requires("'require rpc';'require tools.widgets as widgets';"), ['rpc', 'tools.widgets'])
  assert.deepEqual(uciLoads("uci.load('network');uci.load(['dhcp', \"wireless\"])"), ['network', 'dhcp', 'wireless'])
  assert.deepEqual(ucodeMethods("const methods = {\n\tgetA: {\n\t},\n\tsetB: {\n\t}\n};\nreturn { luci: methods };"), ['luci.getA', 'luci.setB'])
})

test('OpenWrt: pages, access from ACLs, callers through libraries, coverage', () => {
  const c = analyze(root, { url: 'https://example.invalid/fw.bin', sha256: 'ab' })
  assert.deepEqual(c.firmware, { vendor: 'OpenWrt', version: '99.1.0', target: 'test/generic', source: { url: 'https://example.invalid/fw.bin', sha256: 'ab' } })
  assert.deepEqual(c.stacks, ['openwrt-ubus'])
  assert.deepEqual(c.pages.map((p) => p.path), ['admin/status/overview', 'admin/system/reboot'])
  const ep = (n: string) => c.endpoints.find((e) => e.name === n)!
  assert.deepEqual(ep('luci-rpc.getDHCPLeases'), { kind: 'ubus', name: 'luci-rpc.getDHCPLeases', access: 'read', categories: ['devices'], usedBy: ['admin/status/overview'] })
  assert.deepEqual(ep('luci-rpc.getNetworkDevices').usedBy, ['admin/status/overview'], 'reached through network.js')
  assert.equal(ep('system.reboot').access, 'write')
  assert.equal(ep('luci.getVersion').access, 'unknown', 'offered by a plugin but granted by no ACL')
  assert.deepEqual(ep('luci.getVersion').categories, ['system'])
  assert.deepEqual(c.coverage.devices, ['luci-rpc.getDHCPLeases'])
  assert.deepEqual(c.coverage.ports, ['luci-rpc.getNetworkDevices'])
  assert.deepEqual(c.coverage.system, ['system.board'], 'only read endpoints count')
  assert.deepEqual(c.uci, { read: ['network'], write: ['system'] })
})

test('the tree is read without leaving it', () => {
  const fs = new Rootfs(root)
  assert.equal(fs.read('../../etc/passwd'), undefined)
  assert.ok(fs.read('etc/openwrt_release'))
})

test('a link inside the tree pointing outside it is not followed', (t) => {
  // Windows: a junction needs no admin rights (a plain symlink fails with EPERM there), and its target exists.
  try {
    symlinkSync(outside, join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
  } catch (err) {
    t.skip(`cannot create a link here: ${(err as Error).message}`)
    return
  }
  assert.equal(new Rootfs(root).read('escape/hostname'), undefined)
})
