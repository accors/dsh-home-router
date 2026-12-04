import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildCatalog, categoriesOf, coverageOf, extractEndpoints, isWriteRequest, planRoutes, scanRoutes, webpackChunkMap, type CapturedRequest } from '../src/index.ts'

const BASE = 'http://192.168.1.1/static/js/'
// Shaped like a minified Vue 2 + webpack 3 build (written for this test, not copied from any firmware).
const RUNTIME = 'o.e=function(e){a.src=o.p+"static/js/"+e+"."+{0:"aaa111",1:"bbb222",2:"ccc333",3:"ddd444",4:"eee555"}[e]+".js"}'
const APP = `var x=1;Ke.use(at);var Ci=[{path:"/",name:"login",component:fa,hidden:!0},
{path:"/wizard",name:"wizard",component:wz,meta:{title:yi.r1},hidden:!0},
{path:"/home",component:Layout,children:[{path:"dashboard",name:"Dashboard",component:function(){return a.e(1).then(a.bind(null,"X"))},meta:{title:yi.r2,icon:"/img/home.svg",auth:!0}}]},
{path:"/devices",component:Layout,children:[{path:"index",name:"devices",component:function(){return Promise.all([a.e(0),a.e(2)]).then(a.bind(null,"Y"))},meta:{title:yi.r3,auth:!0,subitems:[{title:yi.s1,get showSubPage(){return Ei()}}]}}]},
{path:"/wifi",component:Layout,children:[{path:"",name:"wifi",component:function(){return Promise.all([a.e(0),a.e(3)]).then(a.bind(null,"Z"))},meta:{auth:!0}}]},
{path:"/diag",component:Layout,children:[{path:"index",name:"diag",component:function(){return Promise.all([a.e(0),a.e(4)]).then(a.bind(null,"W"))}}]},
{path:"/item/:id",name:"item",component:it},
{path:"*",redirect:"/"}];`
const CHUNKS: Record<string, string> = {
  '0': 'var ui="kit";',
  '1': 'n.get("/?_type=vueData&_tag=home_internetreg_lua")',
  '2': 'n.post({_tag:"localnet_lan_info_lua",IF_ACTION:"Apply"});n.get("vue_topo_data")',
  '3': 'n.get("/?_type=vueData&_tag=wlan_list_data")',
  '4': 'n.get("/?_type=vueData&_tag=arp_arptable_lua")',
}
const chunkUrl = (id: string) => `${BASE}${id}.${{ 0: 'aaa111', 1: 'bbb222', 2: 'ccc333', 3: 'ddd444', 4: 'eee555' }[id]}.js`

test('route tables: nested paths, hidden flags, chunk refs; params and redirects skipped', () => {
  const main = [{ url: `${BASE}manifest.js`, text: RUNTIME }, { url: `${BASE}app.js`, text: APP }]
  assert.equal(webpackChunkMap(main).get('2'), chunkUrl('2'))
  const routes = scanRoutes(main)
  assert.deepEqual(routes.map((r) => [r.path, r.hidden]), [
    ['/', true], ['/wizard', true], ['/home/dashboard', false], ['/devices/index', false], ['/wifi', false], ['/diag/index', false],
  ])
  assert.deepEqual(routes.find((r) => r.path === '/devices/index')!.refs, [chunkUrl('0'), chunkUrl('2')])
})

test('catalog: endpoints per page (shared chunk ignored), categories, plan skips hidden and denied pages', () => {
  const main = [{ url: `${BASE}manifest.js`, text: RUNTIME }, { url: `${BASE}app.js`, text: APP }]
  const chunks = Object.entries(CHUNKS).map(([id, text]) => ({ url: chunkUrl(id), text }))
  const cat = buildCatalog(scanRoutes(main), main, chunks)
  const dev = cat.routes.find((r) => r.path === '/devices/index')!
  assert.deepEqual(dev.endpoints, ['localnet_lan_info_lua', 'vue_topo_data'])
  assert.deepEqual(dev.categories, ['devices', 'topology'])
  assert.deepEqual(cat.actions, ['Apply'])
  const plan = planRoutes(cat)
  assert.deepEqual(plan.map((p) => [p.path, p.selected]), [['/devices/index', true], ['/home/dashboard', true], ['/wifi', true]])
})

test('panel and tab titles that are never clicked', async () => {
  const { DENY_LABEL } = await import('../src/index.ts')
  for (const label of ['重启', '定时重启', '恢复出厂', '版本更新', '备份配置', '固件升级', '备份与还原', '网络诊断', '修改密码', 'Reboot', 'Firmware update', 'Log out']) assert.ok(DENY_LABEL.test(label), label)
  for (const label of ['关于系统', '指示灯', '时间管理', '设备信息', '端口状态', '运行状态', 'LAN 设置', 'Port status', 'Wireless']) assert.ok(!DENY_LABEL.test(label), label)
})

test('endpoint names and categories', () => {
  assert.deepEqual(extractEndpoints('a("/cgi-bin/luci/admin/status?x=1");b("_tag=vue_mainwan_data")'), ['/cgi-bin/luci/admin/status', 'vue_mainwan_data'])
  assert.deepEqual(categoriesOf('v6_dhcpserver_data'), [])
  assert.deepEqual(categoriesOf('dhcp_leases'), ['devices'])
  assert.deepEqual(categoriesOf('vue_mainwan_data'), ['wan'])
  assert.deepEqual(categoriesOf('vue_internet_ethport_data'), ['wan', 'ports'])
  assert.deepEqual(categoriesOf('portforwarding_data'), [])
})

test('write gate: ZTE action values seen in real firmware', () => {
  const zte = (action: string) => isWriteRequest('POST', '/?_type=vueData&_tag=localnet_lan_info_lua', `IF_ACTION=${action}&_sessionTOKEN=x`)
  for (const read of ['GET', 'POLL', 'REFRESH', 'Refresh', 'getStaGameAcc', 'GetPsk']) assert.equal(zte(read), undefined, read)
  for (const write of ['Apply', 'AddALL', 'Delete', 'DeleteALL', 'Remove', 'Reset', 'Restart', 'UPGRADE', 'PPPONRECONNECT', 'setStaGameAcc',
    'setAliasName', 'preempt', 'login', 'changepwd', 'allow', 'ban', 'del', 'Cancel', 'AC', 'PingDiagnosis']) assert.ok(zte(write), write)
  assert.equal(isWriteRequest('GET', '/?_type=vueData&_tag=vue_topo_data&_=1'), undefined)
  assert.ok(isWriteRequest('GET', '/?_type=hiddenData&_tag=do_restore_usrcfg'))
  assert.ok(isWriteRequest('GET', '/cgi-bin/reboot'))
})

test('write gate fails closed: a POST passes only with a known read marker', () => {
  const post = (body?: string) => isWriteRequest('POST', '/cgi-bin/luci/;stok=x/ds', body)
  // TP-Link / Mercury JSON: method get is a read; set and do (reboot, reset) are not.
  assert.equal(post('{"method":"get","system":{"name":["sys"]}}'), undefined)
  assert.ok(post('{"method":"do","system":{"reboot":null}}'))
  assert.ok(post('{"method":"set","wireless":{"wlan_host_2g":{"ssid":"x"}}}'))
  // Nothing that says read: unknown JSON, form or text bodies, binary bodies, no body at all.
  assert.ok(post('{"ssid":"x","enable":1}'))
  assert.ok(post('ssid=x&enable=1'))
  assert.ok(post('<xml><ssid>x</ssid></xml>'))
  assert.ok(post('<binary>'))
  assert.ok(post())
  assert.ok(isWriteRequest('PUT', '/api/wifi', '{"action":"get"}') === undefined, 'any method is judged by its markers')
  assert.ok(isWriteRequest('DELETE', '/api/device/1'))
  assert.ok(post('{"method":{"name":"get"}}'), 'a marker that is not a plain string is not trusted')
  // GET stays allowed unless it names a write.
  assert.equal(isWriteRequest('GET', '/api/status'), undefined)
})

test('write gate: GETs that name an action are blocked; reads that only mention one are not', () => {
  for (const url of ['/cgi-bin/luci/;stok=x/api/xqnetwork/set_wifi?wifiIndex=1&on=0', '/cgi-bin/luci/;stok=x/api/misystem/set_router_name?name=x',
    '/cgi-bin/luci/;stok=x/api/xqsystem/shutdown', '/cgi-bin/luci/;stok=x/api/xqnetwork/pppoe_stop', '/goform/delDevice?mac=1',
    '/?_type=vueData&_tag=wlan_disable_lua', '/api?cmd=kickDevice']) {
    assert.ok(isWriteRequest('GET', url), url)
  }
  for (const url of ['/cgi-bin/luci/;stok=x/api/xqnetwork/get_ch_adj_enable', '/cgi-bin/luci/;stok=x/api/misystem/devicelist',
    '/?_type=vueData&_tag=vue_home_device_data_no_update_sess&IF_OP=refresh', '/api/system/settings', '/api/device/address']) {
    assert.equal(isWriteRequest('GET', url), undefined, url)
  }
})

test('write gate: read markers must be whole reads, duplicated and nested markers are judged too', () => {
  const post = (body: string, url = '/api') => isWriteRequest('POST', url, body)
  // A read verb followed by words of an action is not a read.
  for (const v of ['load_default', 'initialize', 'init', 'get_and_set', 'getThenApply', 'list_reset', 'query_factory', 'readEnable']) {
    assert.ok(post(`cmd=${v}`), v)
  }
  for (const v of ['get', 'getStaGameAcc', 'list_devices', 'query_status', 'load', 'dump']) assert.equal(post(`cmd=${v}`), undefined, v)
  // Every copy of a key counts.
  assert.ok(post('action=set&action=get'))
  assert.ok(post('action=get&action=set'))
  assert.ok(isWriteRequest('GET', '/api?action=set&action=get'))
  // A marker in the query does not vouch for a body that carries settings; an empty body is fine.
  assert.ok(post('enable=0', '/api?action=get'))
  assert.equal(isWriteRequest('POST', '/api?action=get'), undefined)
  // Markers below the top level are checked; a nested read marker does not make a request a read.
  assert.ok(post('{"action":"get","data":{"action":"set","enable":0}}'))
  assert.ok(post('{"method":"get","list":[{"cmd":"reboot"}]}'))
  assert.ok(post('{"data":{"action":"get"}}'))
  assert.equal(post('{"method":"get","system":{"name":["sys"],"table":[{"method":"get"}]}}'), undefined)
  // A batch must be reads all the way through.
  assert.equal(post('[{"method":"get"},{"action":"list"}]'), undefined)
  assert.ok(post('[{"method":"get"},{"method":"set"}]'))
  assert.ok(post('[{"method":"get"},"x"]'))
  assert.ok(post('[]'))
  // ubus: arguments may not hide a write, and a duplicated method key is not trusted.
  const ubus = (args: unknown) => post(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'call', params: ['sid', 'luci-rpc', 'getHostHints', args] }), '/ubus')
  assert.equal(ubus({}), undefined)
  assert.ok(ubus({ action: 'set' }))
  assert.ok(post('{"method":"call","params":["sid","uci","get_and_set",{}]}', '/ubus'))
})

test('write gate: OpenWrt ubus reads pass, calls that change state do not', () => {
  const ubus = (obj: string, m: string) => isWriteRequest('POST', '/ubus', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'call', params: ['sid', obj, m, {}] }))
  assert.equal(ubus('system', 'board'), undefined)
  assert.equal(ubus('luci-rpc', 'getHostHints'), undefined)
  assert.ok(ubus('system', 'reboot'))
  assert.ok(ubus('uci', 'set'))
  assert.ok(ubus('uci', 'apply'))
})

test('coverage from redacted records', () => {
  const rec = (tag: string, body: string): CapturedRequest => ({ t: 0, method: 'GET', path: '/', query: { _tag: tag }, status: 200, contentType: 'application/json', body, page: '#/' })
  assert.deepEqual(coverageOf(rec('localnet_lan_info_lua', 'a4:83:e7:00:00:01 a4:83:e7:00:00:02 a4:83:e7:00:00:03')), ['devices'])
  assert.deepEqual(coverageOf(rec('vue_mainwan_data', '{"IPAddress":"203.0.113.1"}')), ['wan'])
  assert.deepEqual(coverageOf(rec('wlan_list_data', '{"ESSID":"SSID-1"}')), ['wifi'])
  assert.deepEqual(coverageOf(rec('vue_topo_data', '{"nodes":[{"name":"DEVICE-1"},{"name":"DEVICE-2"}],"links":[{"from":0,"to":1}]}')), ['topology'])
  assert.deepEqual(coverageOf(rec('devinfo', '<ParaName>SoftwareVer</ParaName>')), ['system'])
  assert.deepEqual(coverageOf(rec('eth_port_list', '{"EthPortAliasName":"LAN1","EthPortSpeed":"5","EthPortStatus":"2"}')), ['ports'])
  assert.deepEqual(coverageOf({ ...rec('x', ''), body: undefined, login: true }), [])
})
