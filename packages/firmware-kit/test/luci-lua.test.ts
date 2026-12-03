import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { accessOfLua, luaEntries, luaFunction, viewUrls } from '../src/analyzers/luci-lua.ts'
import { analyze } from '../src/index.ts'

// A tiny Lua LuCI tree in the 18.06 style, written for this test.
const root = mkdtempSync(join(tmpdir(), 'fwkit-lua-'))
const put = (rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), text)
}
after(() => rmSync(root, { recursive: true, force: true }))

put('etc/openwrt_release', "DISTRIB_ID='OpenWrt'\nDISTRIB_RELEASE='18.06.0'\n")
put('usr/lib/lua/luci/controller/admin/status.lua', `module("luci.controller.admin.status", package.seeall)
function index()
	entry({"admin", "status", "overview"}, template("admin_status/index"), _("Overview"), 1)
	entry({"admin", "status", "realtime", "bandwidth"}, template("admin_status/bandwidth"), _("Traffic"), 2).leaf = true
	entry({"admin", "status", "realtime", "bandwidth_status"}, call("action_bandwidth")).leaf = true
	entry({"admin", "network", "dhcplease_status"}, call("lease_status"), nil)
	entry({"admin", "network", "iface_reconnect"}, post("iface_reconnect"), nil)
	entry({"admin", "system", "clock_status"}, call("clock")).leaf = true
	entry({"admin", "network", "network", ifc}, true)
	entry({"admin", "logout"}, call("action_logout"), _("Logout"), 90)
	page = node("admin", "network", "dhcp")
	page.target = cbi("admin_network/dhcp")
	page.title = _("DHCP and DNS")
end

function action_bandwidth(iface)
	luci.http.prepare_content("application/json")
	local bwc = io.popen("luci-bwc -i %s" % iface)
	luci.http.write(bwc:read("*a"))
end

function lease_status()
	luci.http.prepare_content("application/json")
	luci.http.write_json(luci.sys.net.dhcp_leases())
end

function clock()
	local set = tonumber(luci.http.formvalue("set"))
	if set then luci.sys.call("date -s @%d" % set) end
	luci.http.write_json({ timestring = os.date() })
end

function action_logout()
	luci.http.redirect("/")
end
`)
put('usr/lib/lua/luci/view/admin_status/index.htm', `<%
	local has_dsl = fs.access("/etc/init.d/dsl_control")
	if luci.http.formvalue("status") == "1" then
		luci.http.prepare_content("application/json")
		luci.http.write_json({ wan = ntm:get_wannet() })
		return
	end
-%>
<%+admin_status/wifi_part%>
`)
put('usr/lib/lua/luci/view/admin_status/wifi_part.htm', "XHR.poll(5, '<%=url('admin/network/iface_status')%>', null, f)\n")
put('usr/lib/lua/luci/view/admin_status/bandwidth.htm', `XHR.poll(3, '<%=build_url("admin/status/realtime/bandwidth_status", curdev)%>', null, f)`)
put('usr/lib/lua/luci/model/cbi/admin_network/dhcp.lua', `m = Map("dhcp", translate("DHCP and DNS"))
m:section(SimpleSection).template = "admin_network/lease_status"
`)
put('usr/lib/lua/luci/view/admin_network/lease_status.htm', "XHR.poll(5, '<%=url('admin/network/dhcplease_status')%>', null, f)\n")
// A vendor controller compiled to bytecode: listed, not guessed at.
put('usr/lib/lua/luci/controller/vendor.lua', '\x1bLuaQ\x00\x01\x04')

test('Lua source parsers', () => {
  assert.deepEqual(luaEntries('entry({"a", "b"}, post_on({ x = true }, "fn"), _("T"), 1)\nentry({"a", v}, call("g"))'),
    [{ path: 'a/b', target: 'post_on', arg: 'fn', models: [], title: 'T' }])
  assert.deepEqual(luaEntries('entry({"a", "w"}, arcombine(cbi("m/one"), cbi("m/two")), _("W"), 15)')[0]?.models, ['m/one', 'm/two'])
  assert.equal(luaFunction('function a()\n x()\nend\n\nfunction b()\nend\n', 'a'), 'function a()\n x()\nend\n\n')
  assert.equal(accessOfLua('luci.http.write_json(x)'), 'read')
  assert.equal(accessOfLua('uci:set("network", "wan", "proto", "dhcp")\nluci.http.write_json(x)'), 'write')
  assert.equal(accessOfLua('luci.sys.exec("/etc/init.d/dsl_control lucistat")\nluci.http.write_json(x)'), 'read', 'a status query is not a restart')
  assert.equal(accessOfLua('luci.util.exec("/etc/init.d/firewall restart")'), 'write')
  assert.equal(accessOfLua('local x = 1'), 'unknown')
  assert.deepEqual(viewUrls(`'<%=url('admin/network/iface_status')%>' "<%=build_url("admin/status/x", dev)%>" url("admin", "system", "y")`),
    ['admin/network/iface_status', 'admin/status/x', 'admin/system/y'])
})

test('Lua LuCI: pages, read and write URLs, callers through includes and form models, opaque bytecode', () => {
  const c = analyze(root)
  assert.ok(c.stacks.includes('luci-lua'))
  assert.deepEqual(c.pages.map((p) => [p.path, p.title, p.view]), [
    ['admin/logout', 'Logout', undefined],
    ['admin/network/dhcp', 'DHCP and DNS', 'cbi:admin_network/dhcp'],
    ['admin/status/overview', 'Overview', 'admin_status/index'],
    ['admin/status/realtime/bandwidth', 'Traffic', 'admin_status/bandwidth'],
  ])
  const ep = (n: string) => c.endpoints.find((e) => e.name === n)!
  assert.deepEqual(ep('admin/status/overview?status=1'), {
    kind: 'lua', name: 'admin/status/overview?status=1', access: 'read', categories: ['devices', 'wan', 'wifi', 'system'], usedBy: ['admin/status/overview'],
  })
  assert.deepEqual(ep('admin/network/dhcplease_status').usedBy, ['admin/network/dhcp'])
  assert.deepEqual(ep('admin/status/realtime/bandwidth_status'), {
    kind: 'lua', name: 'admin/status/realtime/bandwidth_status', access: 'read', categories: ['ports'], usedBy: ['admin/status/realtime/bandwidth'],
  })
  assert.equal(ep('admin/network/iface_reconnect').access, 'write')
  assert.equal(ep('admin/system/clock_status').access, 'write', 'it can set the clock')
  assert.equal(ep('admin/logout').access, 'write')
  assert.deepEqual(c.uci, { read: ['dhcp'], write: ['dhcp'] })
  assert.deepEqual(c.opaque, ['usr/lib/lua/luci/controller/vendor.lua'])
  assert.deepEqual(c.coverage.devices, ['admin/network/dhcplease_status', 'admin/status/overview?status=1'])
})
