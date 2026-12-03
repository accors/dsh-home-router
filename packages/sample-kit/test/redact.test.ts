import assert from 'node:assert/strict'
import { test } from 'node:test'
import { redact } from '../src/index.ts'

test('redact masks credential fields at any depth', () => {
  const out = redact({ ESSID: 'home', WLANPwd: 'secret', WEPKeyIndex: '1', list: [{ Password: 'p', Empty_Pwd: '' }] })
  assert.deepEqual(out, { ESSID: 'home', WLANPwd: '***', WEPKeyIndex: '1', list: [{ Password: '***', Empty_Pwd: '' }] })
})

test('redact covers token, psk and secret style names and leaves other values alone', () => {
  const out = redact({ sess_token: 't', WPAPSK: 'k', ClientSecret: 's', Count: 3, Enabled: true, Note: null })
  assert.deepEqual(out, { sess_token: '***', WPAPSK: '***', ClientSecret: '***', Count: 3, Enabled: true, Note: null })
})

test('redact covers TP-Link key/pin fields and non-string secrets', () => {
  const out = redact({
    wlan_host_2g: { ssid: 'home', key: 'wifi-pass', wps_pin: '12345670', enable: '1' },
    protocol: { wan: { username: 'acct', password: 12345678 } },
    info: [{ ssid: 'mi', password: ['p'] }],
    // Not secrets: names that only contain "key" or "pin" inside a word.
    keyIndex: '1', monkey: 'x', spinning: 'y', hidden: '0',
  })
  assert.deepEqual(out, {
    wlan_host_2g: { ssid: 'home', key: '***', wps_pin: '***', enable: '1' },
    protocol: { wan: { username: 'wan_username', password: '***' } },
    info: [{ ssid: 'mi', password: '***' }],
    keyIndex: '1', monkey: 'x', spinning: 'y', hidden: '0',
  })
})

test('redact labels account names by where they appear', () => {
  assert.deepEqual(redact({ wan: { pppoe_user: '13800000000' }, admin: { username: 'root' }, PPPUsername: 'x', UserName: '' }), {
    wan: { pppoe_user: 'wan_username' }, admin: { username: 'username' }, PPPUsername: 'wan_username', UserName: '',
  })
})
