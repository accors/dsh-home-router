import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseRawPage } from '../src/drivers/zte/index.ts'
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
    { name: 'WAN', id: 'IF1', upstream: true, speed_mbps: 2500, max_speed_mbps: 2500, connected: true, rx_rate: '1Mbps', tx_rate: '2Mbps' },
    { name: 'LAN1', id: 'IF2', upstream: false, speed_mbps: null, max_speed_mbps: 2500, connected: false, rx_rate: '0', tx_rate: '0' },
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
  await assert.rejects(resolveSettings({ envFile: file }, undefined, {}), { code: 'ROUTER_CONFIG', message: /ROUTER_PASSWORD/ })
})
