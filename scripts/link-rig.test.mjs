import test from 'node:test'
import assert from 'node:assert/strict'
import { exitCode, parseArgs, reportMarkdown, result, SCENARIOS } from './link-rig-lib.mjs'

test('529 rig: arguments, pipe transport only, known scenarios only', () => {
  assert.deepEqual(parseArgs([]), { out: null, transport: 'pipe', only: null })
  assert.deepEqual(parseArgs(['--out', '/x', '--only', 'pair,message']), { out: '/x', transport: 'pipe', only: ['pair', 'message'] })
  assert.throws(() => parseArgs(['--transport', 'ssh-localhost']), /pipe only/)
  assert.throws(() => parseArgs(['--only', 'nope']), /unknown scenario/)
  assert.throws(() => parseArgs(['--bogus']), /unknown argument/)
  assert.ok(SCENARIOS.includes('resync') && SCENARIOS.includes('revoke'))
})

test('529 rig: a result over its bound fails even when it worked', () => {
  assert.equal(result('message', { ok: true, ms: 4000, boundMs: 5000 }).pass, true)
  assert.equal(result('message', { ok: true, ms: 6000, boundMs: 5000 }).pass, false)
  assert.equal(result('pair', { ok: false }).pass, false)
})

test('529 rig: the report lists every scenario, the count, and what it does not prove; exit 1 on any fail', () => {
  const results = [result('pair', { ok: true, ms: 500 }), result('message', { ok: false, ms: 10, boundMs: 5000, seen: 'a|b' })]
  const md = reportMarkdown({ results, meta: { at: 'now', transport: 'pipe', host: 'h' } })
  assert.match(md, /\| pair \| PASS \| 500 ms/)
  assert.match(md, /\| message \| FAIL/)
  assert.match(md, /a\\\|b/)
  assert.match(md, /1 of 2 passed/)
  assert.match(md, /Not proved here: the real SSH hop/)
  assert.equal(exitCode(results), 1)
  assert.equal(exitCode([results[0]]), 0)
  assert.equal(exitCode([]), 1)
})
