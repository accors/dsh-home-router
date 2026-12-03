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
