import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseRawPage } from '../src/drivers/zte/index.ts'
import { refuseActionLike } from '../src/tools.ts'
import { Session } from '../src/drivers/http.ts'
import * as zte from '../src/drivers/zte/map.ts'
import { parseXML } from '../src/drivers/zte/xml.ts'
import { parseEnv, resolveSettings } from '../src/settings.ts'

test('parseXML turns instances into objects and OBJ_* into lists', () => {
  const xml = `<ajax_response_xml_root><IF_ERRORSTR>SUCC</IF_ERRORSTR>
<OBJ_DEVINFO_ID><Instance><ParaName>_InstID</ParaName><ParaValue>IGD</ParaValue>
<ParaName>ModelName</ParaName><ParaValue>A &amp; B</ParaValue></Instance></OBJ_DEVINFO_ID>
<OBJ_ETH_ID><Instance><ParaName>_InstID</ParaName><ParaValue>ETH1</ParaValue></Instance>
<Instance><ParaName>_InstID</ParaName><ParaValue>ETH2</ParaValue></Instance></OBJ_ETH_ID>
<OBJ_EMPTY_ID></OBJ_EMPTY_ID></ajax_response_xml_root>`
  assert.deepEqual(parseXML(xml), {
    IF_ERRORSTR: 'SUCC',
    OBJ_DEVINFO_ID: [{ _InstID: 'IGD', ModelName: 'A & B' }],
    OBJ_ETH_ID: [{ _InstID: 'ETH1' }, { _InstID: 'ETH2' }],
    OBJ_EMPTY_ID: '',
  })
})

test('rateKbps normalises the router wording', () => {
  assert.equal(zte.rateKbps('22.1Mbps'), 22100)
  assert.equal(zte.rateKbps('800 Kbps'), 800)
  assert.equal(zte.rateKbps('1.5Gbps'), 1500000)
  assert.equal(zte.rateKbps('500bps'), 0.5)
  assert.equal(zte.rateKbps('n/a'), undefined)
})

test('status: typed fields, connected flag from the wording', () => {
  const p = { OBJ_HOME_BASICINFO_ID: [{ WANStatus: 'Connected', WANDownRate: '2Mbps', WANUpRate: '1.1Mbps', AccessDevNum: '23', TopoAPNum: '4' }] }
  assert.deepEqual(zte.status(p), { wan_connected: true, wan_status: 'Connected', wan_down_kbps: 2000, wan_up_kbps: 1100, online_devices: 23, mesh_nodes: 4 })
  assert.equal(zte.status({ OBJ_HOME_BASICINFO_ID: [{ WANStatus: 'Disconnected' }] }).wan_connected, false)
  assert.equal(zte.status({}).wan_connected, null)
})

test('portSpeed follows the web UI code table', () => {
  const cases: [string, number | 'auto' | null][] = [['0', 'auto'], ['1', 10], ['3', 1000], ['4', 2500], ['6', 10000], ['7', null], ['', null], ['x', null]]
  for (const [code, want] of cases) assert.equal(zte.portSpeed(code), want, code)
})

test('ports merges info and state rows', () => {
  const page = {
    OBJ_ETHPORT_INFO_ID: [
      { _InstID: 'IF1', EthPortAliasName: 'ETH_WAN', EthPortSpeed: '4', EthPortMaxSpeed: '4', EthPortUpStream: '1' },
      { _InstID: 'IF2', EthPortAliasName: 'LAN1', EthPortSpeed: '7', EthPortMaxSpeed: '4', EthPortUpStream: '0' },
    ],
    OBJ_ETHPORT_STATE_ID: [
      { _InstID: 'IF1', EthPortStatus: '0', EthPortRecvRate: '1Mbps', EthPortSendRate: '2Mbps' },
      { _InstID: 'IF2', EthPortStatus: '1', EthPortRecvRate: '0', EthPortSendRate: '0' },
    ],
  }
  assert.deepEqual(zte.ports(page), [
    { name: 'WAN', id: 'IF1', upstream: true, speed_mbps: 2500, max_speed_mbps: 2500, connected: true, rx_kbps: 1000, tx_kbps: 2000 },
    { name: 'LAN1', id: 'IF2', upstream: false, speed_mbps: null, max_speed_mbps: 2500, connected: false, rx_kbps: 0, tx_kbps: 0 },
  ])
})

test('devices: unified shape, offline filter, band inference, numeric fields', () => {
  const page = {
    OBJ_LAN_INFO_ID: [
      { MACAddress: 'AA:BB:CC:00:00:01', Active: '1', Interface: 'wlan0', Band: '', DownloadSpeed: '120', BytesReceived: '2048', Rssi: '-50', isGuestAcessDev: '0', DevName: 'pad' },
      { MACAddress: 'cc-dd-ee-00-00-02', Active: '0', Interface: 'eth1', Band: '' },
    ],
  }
  assert.deepEqual(zte.devices(page, false), [
    { mac: 'aa:bb:cc:00:00:01', name: 'pad', online: true, band: '2.4G', rssi: -50, down_kbps: 120, bytes_rx: 2048, guest: false },
  ])
  assert.deepEqual(zte.devices(page, true)[1], { mac: 'cc:dd:ee:00:00:02', online: false, band: 'wired' })
  assert.equal(zte.findDevice(page, 'CC:DD:EE:00:00:02')?.Active, '0')
})

test('devices behind a Mesh child node take their band from DirectBand; Mesh nodes are not devices', () => {
  const row = (mac: string, extra: Record<string, string>) => ({ MACAddress: mac, Active: '1', Interface: 'eth1', Band: '', Rssi: '0', InterfaceType: '1', ...extra })
  const page = {
    OBJ_LAN_INFO_ID: [
      row('00:00:00:00:00:01', { DevMeshType: '3', DirectBand: '1', DirectRssi: '-75' }),
      row('00:00:00:00:00:02', { DevMeshType: '3', DirectBand: '2', DirectRssi: '-49' }),
      row('00:00:00:00:00:03', { DevMeshType: '3', DirectBand: '0', DirectRssi: '0' }),
      row('00:00:00:00:00:04', { DevMeshType: '0', DirectBand: '0' }),
      row('00:00:00:00:00:05', { DevMeshType: '2' }),
      row('00:00:00:00:00:06', { DevMeshType: '0', InterfaceType: '3', Interface: 'wlan0', Band: '2.4G' }),
      row('00:00:00:00:00:07', { DevMeshType: '3', DirectBand: '2', MLOEnable: '1' }),
    ],
  }
  assert.deepEqual(zte.devices(page, false).map((d) => [d.mac.slice(-1), d.band, d.rssi]), [
    ['1', '2.4G', -75], ['2', '5G', -49], ['3', 'wired', undefined], ['4', 'wired', undefined], ['6', '2.4G', undefined], ['7', 'MLO', undefined],
  ])
})

test('wan: dns list merges override and plain servers, prefix gets its length', () => {
  const p = {
    OBJ_ETHWANCPPP_ID: [{ ConnStatus: 'Connected', TransType: 'PPPoE', DNS1: '1.1.1.1', DNS2: '0.0.0.0', OverridedDNS1: '1.1.1.1', Pd: '2001:db8::', PdLen: '60', MTU: '1492' }],
    OBJ_TOTALSPEED_ID: [{ TotalDownRate: '3Mbps' }],
  }
  assert.deepEqual(zte.wan(p), { connected: true, status: 'Connected', type: 'PPPoE', dns: ['1.1.1.1'], ipv6_prefix: '2001:db8::/60', mtu: 1492, down_kbps: 3000 })
})

test('zte raw page names and read-only params', () => {
  assert.deepEqual(parseRawPage('vue_client_data', {}), ['vueData', 'vue_client_data', {}])
  assert.deepEqual(parseRawPage('hiddenData/vue_dev_info_data', {}), ['hiddenData', 'vue_dev_info_data', {}])
  assert.throws(() => parseRawPage('../x', {}), { code: 'ROUTER_CONFIG' })
  assert.throws(() => parseRawPage('loginData/login_entry', {}), { code: 'ROUTER_CONFIG' })
  assert.throws(() => parseRawPage('vue_topo_data', { Action: 'SET_ALIAS' }), { code: 'ROUTER_CONFIG', message: /只读/ })
  assert.throws(() => parseRawPage('vue_topo_data', { _sessionTOKEN: 'x' }), { code: 'ROUTER_CONFIG' })
  // Only the parameters the driver itself uses: anything else is refused, not just names that say action.
  assert.deepEqual(parseRawPage('localnet_lan_detailinfo_lua', { MACAddress: 'aa:bb:cc:dd:ee:ff' })[2], { MACAddress: 'aa:bb:cc:dd:ee:ff' })
  assert.deepEqual(parseRawPage('vue_home_device_data_no_update_sess', { IF_OP: 'refresh' })[2], { IF_OP: 'refresh' })
  for (const params of [{ Alias: 'x' }, { IF_OP: 'Apply' }, { MACAddress: 'x&IF_ACTION=Apply' }, { enable: '0' }]) {
    assert.throws(() => parseRawPage('vue_topo_data', params), { code: 'ROUTER_CONFIG' }, JSON.stringify(params))
  }
})

test('router_raw refuses action-like names for every brand before the driver runs', () => {
  for (const page of ['do_restore_usrcfg', 'hiddenData/vue_reboot_data', 'system/setAlias', 'wireless.set_ssid', 'x/factory_reset', 'Delete_dev']) {
    assert.throws(() => refuseActionLike(page, {}), { code: 'ROUTER_CONFIG' }, page)
  }
  assert.throws(() => refuseActionLike('vue_topo_data', { mode: 'reboot' }), { code: 'ROUTER_CONFIG' })
  assert.throws(() => refuseActionLike('system/doFormat', {}), { code: 'ROUTER_CONFIG' })
  for (const page of ['vue_client_data', 'system/settings', 'ntwk/WlanGuideBasic', 'xqsystem/get_login_record', 'device/address', 'luci-rpc.getDHCPLeases', 'devinformation', 'vue_dev_info_data']) {
    assert.doesNotThrow(() => refuseActionLike(page, {}), page)
  }
})

test('parseEnv handles export, quotes and comments', () => {
  assert.deepEqual(parseEnv("# c\nexport ROUTER_URL=http://r/ # note\nROUTER_PASSWORD='a #b'\nX=\"y\"\nbad\n"), {
    ROUTER_URL: 'http://r/',
    ROUTER_PASSWORD: 'a #b',
    X: 'y',
  })
})

test('resolveSettings: settings > env > file; password store > env > file, never from settings', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'router-'))
  const file = join(dir, '.env')
  writeFileSync(file, 'ROUTER_URL=http://file/\nROUTER_PASSWORD=filepw\nROUTER_USERNAME=fileuser\n')

  const r = await resolveSettings({ envFile: file, url: 'http://cfg' }, undefined, { ROUTER_PASSWORD: 'envpw' })
  // No brand chosen: detected from the router's web console.
  assert.equal(r.driver, undefined)
  assert.equal((await resolveSettings({ envFile: file, driver: 'tplink' }, undefined, {})).driver?.id, 'tplink')
  assert.equal((await resolveSettings({ envFile: file }, undefined, { ROUTER_DRIVER: 'zte' })).driver?.id, 'zte')
  assert.deepEqual(r.options, { url: 'http://cfg', password: 'envpw', username: 'fileuser', insecure: false, timeoutMs: undefined, idleLogoutMs: undefined })

  const stored = await resolveSettings({ envFile: file }, async (ref) => (ref === 'ROUTER_PASSWORD' ? 'storepw' : undefined), { ROUTER_PASSWORD: 'envpw' })
  assert.equal(stored.options.password, 'storepw')
  assert.equal(stored.options.url, 'http://file')

  // A custom reference name is looked up in every source under that name.
  const custom = await resolveSettings({ envFile: file, passwordRef: 'MY_ROUTER_PW' }, undefined, { MY_ROUTER_PW: 'x' })
  assert.equal(custom.options.password, 'x')

  assert.equal((await resolveSettings({ envFile: file }, undefined, {})).options.password, 'filepw')
  await assert.rejects(resolveSettings({ envFile: file, driver: 'nope' }, undefined, {}), { code: 'ROUTER_CONFIG', message: /不支持/ })
  await assert.rejects(resolveSettings({ envFile: file, url: 'ftp://x' }, undefined, {}), { code: 'ROUTER_CONFIG', message: /格式/ })
  await assert.rejects(resolveSettings({ envFile: join(dir, 'missing') }, undefined, {}), /读取/)
  writeFileSync(file, 'ROUTER_URL=http://file\n')
  // A missing password stops logins, not the settings: router_diagnose needs none.
  const nopw = await resolveSettings({ envFile: file }, undefined, {})
  assert.match(nopw.missingPassword?.message ?? '', /ROUTER_PASSWORD/)
  assert.deepEqual(nopw.probe, { host: '223.5.5.5', port: 443 })
  assert.deepEqual((await resolveSettings({ envFile: file }, undefined, { ROUTER_PROBE_HOST: '1.1.1.1:53' })).probe, { host: '1.1.1.1', port: 53 })
  await assert.rejects(resolveSettings({ envFile: file }, undefined, { ROUTER_PROBE_HOST: 'a b' }), { code: 'ROUTER_CONFIG', message: /ROUTER_PROBE_HOST/ })
})

test('Session: idle logout waits until the queue is empty and runs in turn', async () => {
  const log: string[] = []
  let idle = 0
  const s = new Session(40, async () => {
    idle++
    await s.end(async () => void log.push('logout'))
  })
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const a = s.run(async () => void log.push('a'))
  // B runs well past the idle spell that would have started when A finished.
  const b = s.run(async () => {
    log.push('b start')
    await wait(120)
    log.push('b end')
  })
  await Promise.all([a, b])
  assert.equal(idle, 0, 'no logout while B was running')
  await wait(80)
  assert.deepEqual(log, ['a', 'b start', 'b end', 'logout'])
  // An explicit logout queues behind a running read instead of cutting into it.
  const order: string[] = []
  const c = s.run(async () => {
    await wait(30)
    order.push('read')
  })
  await s.end(async () => void order.push('logout'))
  await c
  assert.deepEqual(order, ['read', 'logout'])
  s.stop()
})
