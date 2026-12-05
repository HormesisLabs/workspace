// Public 1.0.6 (P1): the dist:public gate's vitest worker count comes from HW_GATE_MAX_WORKERS (default 2, as before), so
// a release can run its one full suite with a single worker on a loaded machine instead of a second, separate run.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gateTestArgs } from './public-release.mjs'

test('gateTestArgs: 2 workers by default, HW_GATE_MAX_WORKERS when set', () => {
  assert.deepEqual(gateTestArgs({}), ['--maxWorkers=2'])
  assert.deepEqual(gateTestArgs({ HW_GATE_MAX_WORKERS: '' }), ['--maxWorkers=2'])
  assert.deepEqual(gateTestArgs({ HW_GATE_MAX_WORKERS: '1' }), ['--maxWorkers=1'])
  assert.deepEqual(gateTestArgs({ HW_GATE_MAX_WORKERS: ' 4 ' }), ['--maxWorkers=4'])
})

test('gateTestArgs: anything but a whole number 1-16 is refused, never silently replaced', () => {
  for (const v of ['0', '-1', '1.5', 'two', '17', '2x']) assert.throws(() => gateTestArgs({ HW_GATE_MAX_WORKERS: v }), /HW_GATE_MAX_WORKERS/)
})

test('public-build.mjs runs its gate with gateTestArgs, not a fixed worker count', () => {
  const src = readFileSync(new URL('./public-build.mjs', import.meta.url), 'utf8')
  assert.match(src, /run\('npm', \['test', '--', \.\.\.gateTestArgs\(process\.env\)\]/)
  assert.doesNotMatch(src, /run\('npm', \['test', '--', '--maxWorkers=/)
})
