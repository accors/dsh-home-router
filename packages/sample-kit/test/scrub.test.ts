import assert from 'node:assert/strict'
import { inflateRawSync } from 'node:zlib'
import { test } from 'node:test'
import { createZip, crc32, expandV6, guessBrand, isLoginRequest, Redactor, type RawRequest } from '../src/index.ts'

const base = 'http://192.168.1.1/'
const raw = (over: Partial<RawRequest>): RawRequest => ({ t: 1000, method: 'GET', url: '/', status: 200, contentType: 'text/xml', page: '#/home', ...over })

const ZTE_XML = `<ajax_response_xml_root><OBJ_LAN_INFO_ID><Instance>
<ParaName>DevName</ParaName><ParaValue>Tom&apos;s iPad</ParaValue>
<ParaName>MACAddress</ParaName><ParaValue>A4:83:E7:12:34:56</ParaValue>
<ParaName>IPAddress</ParaName><ParaValue>192.168.1.23</ParaValue>
<ParaName>Interface</ParaName><ParaValue>wlan0</ParaValue>
</Instance></OBJ_LAN_INFO_ID>
<OBJ_ETHWANCPPP_ID><Instance>
<ParaName>IPAddress</ParaName><ParaValue>58.33.12.7</ParaValue>
<ParaName>Gua1</ParaName><ParaValue>2408:8207:1234:5678:a483:e7ff:fe12:3456</ParaValue>
<ParaName>Pd</ParaName><ParaValue>2408:8207:1234:5678::</ParaValue>
<ParaName>UserName</ParaName><ParaValue>0571123456789@ADSL</ParaValue>
<ParaName>Password</ParaName><ParaValue>hunter2</ParaValue>
</Instance></OBJ_ETHWANCPPP_ID>
<OBJ_DEVINFO_ID><Instance>
<ParaName>ModelName</ParaName><ParaValue>ZXHN T100</ParaValue>
<ParaName>SoftwareVer</ParaName><ParaValue>V1.0.0.1B1.0000</ParaValue>
<ParaName>SerialNumber</ParaName><ParaValue>ZTEEH8LN9A01234</ParaValue>
</Instance></OBJ_DEVINFO_ID>
<OBJ_ETHPORT_INFO_ID><Instance><ParaName>EthPortAliasName</ParaName><ParaValue>LAN1</ParaValue></Instance></OBJ_ETHPORT_INFO_ID>
<OBJ_WLANAP_ID><Instance><ParaName>ESSID</ParaName><ParaValue>Smith-Home-5G</ParaValue></Instance></OBJ_WLANAP_ID>
</ajax_response_xml_root>`

test('ZTE XML: secrets masked, identities pseudonymised, structure and versions kept', () => {
  const r = new Redactor()
  const rec = r.record(raw({ url: '/?_type=vueData&_tag=localnet_lan_info_lua&_=1733', response: ZTE_XML }), 0, base)
  const b = rec.body!
  for (const secret of ["Tom's iPad", 'Tom&apos;s iPad', '12:34:56', '58.33.12.7', '2408:8207', '0571123456789', 'hunter2', 'ZTEEH8LN9A01234', 'Smith-Home-5G']) {
    assert.ok(!b.includes(secret), `leaked ${secret}`)
  }
  assert.match(b, /<ParaValue>DEVICE-1<\/ParaValue>/)
  assert.match(b, /<ParaValue>A4:83:E7:00:00:01<\/ParaValue>/, 'OUI kept, tail replaced, case kept')
  assert.match(b, /192\.168\.1\.23/, 'LAN addresses stay')
  assert.match(b, /203\.0\.113\.1/)
  assert.match(b, /2001:db8:1:0::1/)
  assert.match(b, /<ParaValue>2001:db8:1:0::<\/ParaValue>/, 'address and its prefix share the fake prefix')
  assert.match(b, /ACCOUNT-1/)
  assert.match(b, /\*\*\*/)
  assert.match(b, /ZXHN T100/)
  assert.match(b, /V1\.0\.0\.1B1\.0000/)
  assert.match(b, /SERIAL-1/)
  assert.match(b, /<ParaValue>LAN1<\/ParaValue>/, 'port names are structure')
  assert.match(b, /SSID-1/)
  assert.deepEqual(rec.query, { _type: 'vueData', _tag: 'localnet_lan_info_lua' }, 'cache-busting _ dropped')
  assert.deepEqual(r.meta, { model: 'ZXHN T100', firmware: 'V1.0.0.1B1.0000' })
})

test('the same original always maps to the same fake, across requests and formats', () => {
  const r = new Redactor()
  const a = r.record(raw({ response: ZTE_XML }), 0, base)
  const json = JSON.stringify({ list: [{ HostName: "Tom's iPad", MacAddr: 'a4-83-e7-12-34-56', wan: '58.33.12.7' }] })
  const b = r.record(raw({ contentType: 'application/json', response: json }), 0, base)
  const parsed = JSON.parse(b.body!)
  assert.equal(parsed.list[0].HostName, 'DEVICE-1')
  assert.equal(parsed.list[0].MacAddr, 'a4-83-e7-00-00-01')
  assert.equal(parsed.list[0].wan, '203.0.113.1')
  assert.ok(a.body!.includes('DEVICE-1'))
})

test('version strings are not mistaken for IP addresses, XML attributes are scrubbed', () => {
  const r = new Redactor()
  assert.equal(r.scrubText('fw V1.0.0.1B1.0000 R1.2.3.4a'), 'fw V1.0.0.1B1.0000 R1.2.3.4a')
  const rec = r.record(raw({ response: '<root><node name="Tom\'s iPad" ip="58.33.12.7" ver="1.0.0.4"/></root>' }), 0, base)
  assert.equal(rec.body, '<root><node name="DEVICE-1" ip="203.0.113.1" ver="1.0.0.4"/></root>')
})

test('numeric accounts are identities, short digit flags are not; CGNAT WAN addresses are masked', () => {
  const r = new Redactor()
  assert.equal(r.scrubValue('UserName', '13800138000'), 'ACCOUNT-1')
  assert.equal(r.scrubValue('DevName', '1'), '1')
  assert.equal(r.scrubText('wan 100.72.13.9 lan 10.0.0.2'), 'wan 203.0.113.1 lan 10.0.0.2')
  r.scrubValue('Model', 'tv')
  r.scrubValue('ModelName', 'ZXHN T100')
  assert.equal(r.meta.model, 'ZXHN T100', 'client device "Model" fields are not the router model')
})

test('rescanning output does not re-map fakes', () => {
  const r = new Redactor()
  const once = r.scrubText('mac aa:bb:cc:11:22:33 ip 8.8.8.8 v6 2408:1::5 mail a@b.cn')
  assert.equal(r.scrubText(once), once)
})

test('login requests keep only URL and field names', () => {
  const r = new Redactor()
  const rec = r.record(raw({ method: 'POST', url: '/?_type=loginData&_tag=login_entry', body: 'Username=admin&Password=abc123&_sessionTOKEN=xyz', response: '{"sess_token":"zzz"}' }), 0, base)
  assert.equal(rec.login, true)
  assert.deepEqual(rec.form, { Username: '<omitted>', Password: '<omitted>', _sessionTOKEN: '<omitted>' })
  assert.equal(rec.body, undefined)
  assert.ok(isLoginRequest('/', { _tag: 'login_token_json' }, []))
  assert.ok(!isLoginRequest('/', { _tag: 'vue_topo_data' }, ['IF_ACTION']))
})

test('form fields of normal POSTs are redacted by name', () => {
  const r = new Redactor()
  const rec = r.record(raw({ method: 'POST', url: '/?_type=vueData&_tag=wlan', body: 'ESSID=Smith-Home&KeyPassphrase=pw12345&_sessionTOKEN=abc&Enable=1' }), 0, base)
  assert.deepEqual(rec.form, { ESSID: 'SSID-1', KeyPassphrase: '***', _sessionTOKEN: '***', Enable: '1' })
})

test('finalize back-scans originals everywhere, warns on short ones, applies extras', () => {
  const r = new Redactor()
  const a = r.record(raw({ contentType: 'application/json', response: JSON.stringify({ DevName: "Tom's iPad", AliasName: 'Bob' }) }), 0, base)
  // The same name inside free text that no field rule saw:
  const b = r.record(raw({ contentType: 'text/html', response: "<!doctype html><p>Last seen: Tom's iPad at Bob's desk, room Lab42</p>" }), 0, base)
  const out = r.finalize([a, b], { extra: ['Lab42'] })
  assert.ok(!out.records[1].body!.includes("Tom's iPad"))
  assert.ok(out.records[1].body!.includes('DEVICE-1'))
  assert.ok(out.records[1].body!.includes('EXTRA-1'))
  assert.ok(out.records[1].body!.includes('Bob'), 'short names are not back-scanned automatically')
  assert.deepEqual(out.warnings, [{ category: 'device', original: 'Bob', pseudonym: 'DEVICE-2' }])
  assert.equal(out.stats.extra, 1)
  assert.ok(out.stats.backscan >= 1)
  const forced = r.finalize([a, b], { forceBackscan: ['Bob'] })
  assert.ok(!forced.records[1].body!.includes('Bob'))
})

test('structure-only keeps keys and numbers, drops text', () => {
  const r = new Redactor()
  const a = r.record(raw({ response: ZTE_XML }), 0, base)
  const h = r.record(raw({ contentType: 'text/html', response: '<!doctype html><p>hello</p>' }), 0, base)
  const out = r.finalize([a, h], { structureOnly: true })
  assert.match(out.records[0].body!, /<ParaName>DevName<\/ParaName>\s*<ParaValue>&lt;string len=8&gt;<\/ParaValue>/)
  assert.ok(!out.records[0].body!.includes('ZXHN'))
  assert.equal(out.records[1].body, undefined)
})

test('expandV6 and brand guess', () => {
  assert.deepEqual(expandV6('2408:8207:1::'), ['2408', '8207', '1', '0', '0', '0', '0', '0'])
  assert.equal(expandV6('2408::1::2'), null)
  assert.equal(expandV6('2026:12:03'), null)
  assert.equal(guessBrand(['/?_type=vueData&_tag=x']), 'zte')
  assert.equal(guessBrand(['/cgi-bin/luci/;stok=abc/api/xqsystem/info']), 'xiaomi')
  assert.equal(guessBrand(['/ubus']), 'openwrt')
  assert.equal(guessBrand(['/index.html']), 'unknown')
})

test('createZip produces a valid archive with deflated UTF-8 entries', async () => {
  const zip = await createZip([{ name: 'manifest.json', data: '{"a":1}' }, { name: '说明.txt', data: '你好'.repeat(100) }])
  const dv = new DataView(zip.buffer, zip.byteOffset)
  const end = zip.length - 22
  assert.equal(dv.getUint32(end, true), 0x06054b50)
  assert.equal(dv.getUint16(end + 10, true), 2)
  // First local entry: inflate and check content and CRC.
  const nameLen = dv.getUint16(26, true)
  const size = dv.getUint32(18, true)
  const data = inflateRawSync(zip.subarray(30 + nameLen, 30 + nameLen + size))
  assert.equal(data.toString(), '{"a":1}')
  assert.equal(dv.getUint32(14, true), crc32(new TextEncoder().encode('{"a":1}')))
})

test('JSON numbers get the same treatment as strings: PINs, accounts and phone numbers masked, counters kept', () => {
  const r = new Redactor()
  const out = JSON.parse(r.scrubBody(JSON.stringify({ wps_pin: 12345670, pppoe_username: 13800138000, mobile: 13912345678, online: 5, rx_bytes: 9876543210, nested: [{ pwd: 0 }] })))
  assert.equal(out.wps_pin, '***')
  assert.equal(out.nested[0].pwd, '***', 'nested, and even 0')
  assert.equal(typeof out.pppoe_username, 'string')
  assert.notEqual(out.pppoe_username, '13800138000')
  assert.notEqual(String(out.mobile), '13912345678')
  assert.equal(out.online, 5)
  assert.equal(out.rx_bytes, 9876543210)
})

test('names that merely start like an interface are still identities; real interface names stay', () => {
  const r = new Redactor()
  const out = JSON.parse(r.scrubBody(JSON.stringify({ hostname: 'Brandon-iPhone', name: 'Rachel-PC', ssid: 'Brown_Family_5G', username: 'ra13912345678', SerialNumber: 'ETH0A1B2C3D4E',
    ports: [{ name: 'LAN1' }, { name: 'eth0.2' }, { name: 'br-lan' }, { name: 'ETH_WAN' }, { name: 'wlan0' }] })))
  for (const k of ['hostname', 'name', 'ssid', 'username', 'SerialNumber']) assert.doesNotMatch(String(out[k]), /Brandon|Rachel|Brown|1391|0A1B/, k)
  assert.deepEqual(out.ports.map((p: { name: string }) => p.name), ['LAN1', 'eth0.2', 'br-lan', 'ETH_WAN', 'wlan0'])
})

test('bodies that do not parse still lose their secrets and identities', () => {
  const r = new Redactor()
  const html = r.scrubBody('<!doctype html><form><input name="wpa_key" value="hunter2secret"><script>var cfg={"pppoe_user":"13912345678","hostname":"Tom-iPad"}</script></form>')
  assert.doesNotMatch(html, /hunter2secret|13912345678|Tom-iPad/)
  assert.match(html, /name="wpa_key"/, 'field names are structure')
  // A bare fragment goes the XML way: the field name stays a field name, the value is masked.
  assert.equal(r.scrubBody('<input name="wpa_key" value="hunter2secret">'), '<input name="wpa_key" value="***">')
  assert.doesNotMatch(r.scrubBody('<div><input type="password" name="pppoe_pwd" value="hunter2secret"/></div>'), /hunter2secret/)
  assert.doesNotMatch(r.scrubBody('wpa_psk=hunter2secret&mode=psk2'), /hunter2secret/)
  assert.doesNotMatch(r.scrubBody('<cfg><KeyPassphrase><![CDATA[hunter2secret]]></KeyPassphrase></cfg>'), /hunter2secret/)
  // Cut off at the capture limit, mid-value: no longer JSON, still scrubbed pair by pair.
  const cut = r.scrubBody('{"wifi":{"password":"hunter2secret","ssid":"Smith Home","clients":[{"hostname":"Tom-iPad","rx":123456},{"hostname":"Ann-Lap')
  assert.doesNotMatch(cut, /hunter2secret|Smith Home|Tom-iPad|Ann-Lap/)
  assert.match(cut, /"rx":123456/)
})

test('MAC keys, more device-name fields, session tokens and prototype names are handled', () => {
  const r = new Redactor()
  assert.doesNotMatch(r.scrubBody(JSON.stringify({ 'AA:BB:CC:11:22:33': { name: 'x' } })), /11:22:33/)
  const names = JSON.parse(r.scrubBody(JSON.stringify({ ActualName: 'Tom-iPad', oname: 'Tom-iPad2', origin_name: 'Ann', FriendlyName: 'Living Room TV' })))
  assert.doesNotMatch(JSON.stringify(names), /Tom|Ann|Living/)
  const sid = 'a'.repeat(32)
  const rec = r.record({ t: 1, method: 'POST', url: `http://192.168.1.1/cgi-bin/luci/;stok=${'b'.repeat(32)}/admin/ubus`, status: 200, contentType: 'application/json', page: '/',
    body: JSON.stringify({ jsonrpc: '2.0', method: 'call', params: [sid, 'system', 'board', {}] }), response: JSON.stringify({ ubus_rpc_session: sid }) }, 0, 'http://192.168.1.1/')
  assert.doesNotMatch(JSON.stringify(rec), /aaaaaaaa|bbbbbbbb/)
  // Any LAN device may call itself "constructor".
  const proto = r.scrubBody(JSON.stringify({ hostname: 'constructor', name: '__proto__' }))
  assert.deepEqual(Object.keys(JSON.parse(proto)), ['hostname', 'name'])
  assert.doesNotMatch(proto, /constructor|__proto__"/)
  assert.doesNotThrow(() => r.scrubBody('<Host><HostName>constructor</HostName></Host>'))
})
