// The network-layer gate's patterns, checked with JavaScript regexes that use only what RE2 supports.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { actionWordPatterns, NET_GATE_IDS, netGateRules, STATIC_PATTERN, WRITE_PATTERN } from '../src/netgate.ts'

const words = actionWordPatterns().map((p) => new RegExp(p))
const action = (url: string) => words.some((r) => r.test(url))
const write = (url: string) => new RegExp(WRITE_PATTERN, 'i').test(url)

test('net gate: action words as the hook splits them, in any of the usual spellings', () => {
  for (const url of ['http://192.168.1.1/goform/set_wifi?x=1', 'http://192.168.1.1/goform/delDevice?mac=1', 'http://192.168.1.1/api/xqsystem/shutdown',
    'http://192.168.1.1/goform/goform_set_cmd_process?goformId=SET_WIFI', 'http://192.168.1.1/cgi?wifiSet=1', 'http://192.168.1.1/x?a=pppoe_stop',
    'http://192.168.1.1/?_tag=wlan_disable_lua', 'http://192.168.1.1/Apply.cgi', 'http://192.168.1.1/x?cmd=WPS']) {
    assert.ok(action(url), url)
  }
  for (const url of ['http://192.168.1.1/api/system/settings', 'http://192.168.1.1/api/device/address', 'http://192.168.1.1/x?offset=3',
    'http://192.168.1.1/?_tag=vue_home_device_data_no_update_sess', 'http://192.168.1.1/api/status', 'http://192.168.1.1/Settings.html',
    'http://192.168.1.1/x?SETTINGS=1', 'http://192.168.1.1/x?resetting']) {
    assert.ok(!action(url), url)
  }
})

test('net gate: strong write words anywhere after the host, static files without a query allowed', () => {
  assert.ok(write('http://192.168.1.1/cgi-bin/luci/admin/system/Reboot'))
  assert.ok(write('http://192.168.1.1/x?do=factory_reset'))
  assert.ok(!write('http://reboot.lan/api/status'), 'the host is not judged')
  const st = new RegExp(STATIC_PATTERN, 'i')
  assert.ok(st.test('http://192.168.1.1/img/delete.png'))
  assert.ok(!st.test('http://192.168.1.1/img/delete.png?id=1'))
  assert.ok(!st.test('http://192.168.1.1/goform/delete'))
})

test('net gate: every rule is scoped to the tab and the router host, ids stay in the reserved range', () => {
  const rules = netGateRules(7, '192.168.1.1')
  assert.ok(rules.every((r) => r.condition.tabIds?.[0] === 7 && r.condition.requestDomains?.[0] === '192.168.1.1'))
  assert.ok(rules.every((r) => NET_GATE_IDS.includes(r.id)))
  assert.equal(new Set(rules.map((r) => r.id)).size, rules.length)
  // RE2 rejects lookaround and backreferences; keep each pattern small (Chrome caps a compiled regex at 2 KB).
  for (const r of rules) {
    const re = r.condition.regexFilter
    if (re) {
      assert.ok(!/\(\?[=!<]|\\[1-9]/.test(re), re)
      assert.ok(re.length < 200, re)
    }
  }
  assert.ok(rules.some((r) => r.condition.resourceTypes?.includes('websocket' as chrome.declarativeNetRequest.ResourceType)))
  assert.ok(rules.some((r) => r.condition.requestMethods?.includes('post' as chrome.declarativeNetRequest.RequestMethod) && r.condition.excludedResourceTypes?.includes('xmlhttprequest' as chrome.declarativeNetRequest.ResourceType)))
})
