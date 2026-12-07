import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parsePort } from '../src/setup.ts'

test('setup arguments: --port N and --port=N; anything else is refused, not ignored', () => {
  assert.equal(parsePort([]), undefined)
  assert.equal(parsePort(['--port', '47391']), 47391)
  assert.equal(parsePort(['--port=47391']), 47391)
  for (const bad of [['--port'], ['--port', '80'], ['--port', '1e4'], ['--port=47391x'], ['-p', '47391'], ['--prot', '47391']]) {
    assert.equal(typeof parsePort(bad), 'string', bad.join(' '))
  }
})
