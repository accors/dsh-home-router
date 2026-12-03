import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createZip, Redactor, type CapturedRequest } from '@dsh-home-router/sample-kit'
import { buildPack, scrubOrigin } from '../src/pack.ts'
import { addRecord, KEEP_PER_ENDPOINT, MAX_BYTES, newSession, originPattern } from '../src/session.ts'

const rec = (tag: string, t: number, body = 'x'): CapturedRequest =>
  ({ t, method: 'GET', path: '/', query: { _type: 'vueData', _tag: tag }, status: 200, contentType: 'application/json', body, page: '#/' })

test('polling endpoints keep only the latest few records', () => {
  const s = newSession('http://192.168.1.1', new Redactor().state(), 0)
  for (let i = 0; i < 5; i++) addRecord(s, rec('status', i))
  addRecord(s, rec('devices', 9))
  assert.deepEqual(s.records.map((r) => r.t), [2, 3, 4, 9])
  assert.equal(s.records.filter((r) => r.query._tag === 'status').length, KEEP_PER_ENDPOINT)
  assert.equal(s.bytes, s.records.reduce((n, r) => n + JSON.stringify(r).length, 0))
})

test('a full session drops new requests and counts them', () => {
  const s = newSession('http://192.168.1.1', new Redactor().state(), 0)
  assert.ok(addRecord(s, rec('a', 0, 'x'.repeat(MAX_BYTES - 500))))
  assert.equal(addRecord(s, rec('b', 1, 'x'.repeat(1000))), false)
  assert.equal(s.dropped, 1)
  assert.equal(s.records.length, 1)
})

test('origin patterns drop the port; exported origins keep only private IPs', () => {
  assert.equal(originPattern('http://192.168.5.1:8080'), 'http://192.168.5.1/*')
  assert.equal(scrubOrigin('http://192.168.5.1:8080'), 'http://192.168.5.1:8080')
  assert.equal(scrubOrigin('https://myhome.ddns.net:8443'), 'https://router.invalid:8443')
  assert.equal(scrubOrigin('http://router.miwifi.com'), 'http://router.invalid')
})

test('buildPack: redacted records, manifest with model and counts, three ZIP entries', async () => {
  const r = new Redactor()
  const s = newSession('http://192.168.1.1', r.state(), 1000)
  const add = (raw: Parameters<Redactor['record']>[0]) => {
    const x = new Redactor(s.redactor)
    addRecord(s, x.record(raw, s.startedAt, s.origin))
    s.redactor = x.state()
  }
  add({ t: 1100, method: 'POST', url: '/?_type=loginData&_tag=login_entry', body: 'Password=abc', status: 200, contentType: 'application/json', response: '{}', page: '#/login' })
  add({ t: 1200, method: 'GET', url: '/?_type=vueData&_tag=dev&_=5', status: 200, contentType: 'application/json',
    response: JSON.stringify({ ModelName: 'ZXHN T100', SoftwareVer: 'V1.0', list: [{ HostName: "Tom's iPad", MACAddress: 'a4:83:e7:12:34:56' }] }), page: '#/dev' })
  s.recording = false
  s.stoppedAt = 3000
  const pack = buildPack(s, {}, { name: 'test', version: '0.1.0' }, new Date(2026, 11, 3, 9, 5))
  assert.equal(pack.fileName, 'router-sample-zte-20261203-0905.zip')
  assert.equal(pack.manifest.model, 'ZXHN T100')
  assert.equal(pack.manifest.firmware, 'V1.0')
  assert.equal(pack.manifest.durationMs, 2000)
  assert.deepEqual(pack.manifest.counts, { requests: 2, login: 1, truncated: 0 })
  const jsonl = pack.entries.find((e) => e.name === 'requests.jsonl')!.data as string
  assert.ok(!jsonl.includes("Tom's iPad") && !jsonl.includes('12:34:56') && !jsonl.includes('abc'))
  assert.ok(jsonl.includes('DEVICE-1'))
  assert.equal(jsonl.trim().split('\n').length, 2)
  const zip = await createZip(pack.entries)
  assert.equal(new DataView(zip.buffer).getUint16(zip.length - 12, true), 3)
})
