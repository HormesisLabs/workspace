import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import * as soak from './delivery-soak.mjs'
import { verdict, reportMarkdown } from './delivery-soak-lib.mjs'

const good = id => verdict({ id, sentAt: 1000, receipt: { at: 1100, channel: 'hook-context' } })
const sleepMiss = () => ({ ...verdict({ id: 'D', receipt: null, sentAt: 1000, extra: { ok: false, why: 'the pane never went to sleep (monitor-or-loop)' } }), rigPrecondition: 'pane-not-asleep' })
const busyMiss = () => ({ ...good('G'), pass: false, why: 'the receiver was not mid-turn at the send (received via wake)', channel: 'wake', rigPrecondition: 'receiver-not-busy' })
const ctx = () => ({ ev: () => {} })
// RED can exercise the old single-call loop; _runScenario is only an export seam.
const execute = soak.runScenarioWithRetry ?? (async (ctx, id, { run = soak._runScenario } = {}) => run(ctx, id))

for (const [id, miss] of [['D', sleepMiss], ['G', busyMiss]]) {
  test(`347: ${id} retries its rig precondition once and includes both attempts in report.md`, async () => {
    const events = [], c = ctx(); c.ev = (what, data) => events.push({ what, ...data })
    let calls = 0
    const result = await execute(c, id, { run: async () => ++calls === 1 ? miss() : good(id), wait: async () => {}, load: () => [11, 10, 9] })
    assert.equal(calls, 2)
    assert.equal(result.pass, true)
    assert.equal(result.attempts.length, 2)
    assert.equal(result.attempts[0].pass, false)
    assert.equal(result.attempts[1].pass, true)
    assert.ok(events.some(e => e.what === 'scenario-retry' && e.id === id))
    const md = reportMarkdown({ results: [result], meta: { date: '2026-10-06', scenarios: [id] } })
    assert.match(md, /retry/i)
    assert.ok(md.includes(miss().why), md)
    assert.match(md, /attempt 2.*PASS/i)
  })
  test(`347: ${id} recurring rig failure stays red after exactly two attempts`, async () => {
    let calls = 0
    const r = await execute(ctx(), id, { run: async () => { calls++; return miss() }, wait: async () => {} })
    assert.equal(calls, 2); assert.equal(r.pass, false); assert.equal(r.attempts.length, 2)
  })
}

test('347: genuine non-delivery, late delivery, typed delivery and scenario exceptions are never retried', async () => {
  for (const result of [
    verdict({ id: 'G', sentAt: 1000, receipt: null }),
    verdict({ id: 'D', sentAt: 1000, receipt: { at: 90_000, channel: 'wake' } }),
    verdict({ id: 'G', sentAt: 1000, receipt: { at: 1100, channel: 'typed' } }),
    { id: 'G', pass: false, why: busyMiss().why },
  ]) {
    let calls = 0
    const r = await execute(ctx(), result.id, { run: async () => { calls++; return result }, wait: async () => {} })
    assert.equal(calls, 1); assert.equal(r.pass, false)
  }
  let calls = 0
  const r = await execute(ctx(), 'D', { run: async () => { calls++; throw new Error('receipt I/O failure') } })
  assert.equal(calls, 1); assert.equal(r.pass, false)
})

test('347: successful first attempt runs once; delivery failure on retry remains red', async () => {
  let calls = 0
  const first = await execute(ctx(), 'G', { run: async () => { calls++; return good('G') } })
  assert.equal(first.pass, true); assert.equal(calls, 1)
  calls = 0
  const second = await execute(ctx(), 'G', { run: async () => ++calls === 1 ? busyMiss() : verdict({ id: 'G', sentAt: 1000, receipt: null }), wait: async () => {} })
  assert.equal(second.pass, false); assert.equal(calls, 2)
})

test('347: real D precondition producer is connected to retry, before any send occurs', async () => {
  let sleeps = 0
  const c = { ...ctx(), panes: { r1: {} }, app: {
    assertInvisible: async () => {}, waitIdle: async () => {},
    sleepPane: async () => { sleeps++; return { asleep: false, result: 'kept: monitor-or-loop (ssh -T git@github.com)' } },
    send: () => assert.fail('must not send before sleeping'),
  } }
  const r = await execute(c, 'D', { wait: async () => {} })
  assert.equal(sleeps, 2)
  assert.equal(r.pass, false)
  assert.equal(r.attempts[0].rigPrecondition, 'pane-not-asleep')
})

test('347: real G producer retries delivered-but-idle once; non-delivery does not retry', async t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'soak-busy-retry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const transcript = resolve(dir, 'receiver.jsonl')
  for (const delivered of [true, false]) {
    let messages = 0, receipts = 0
    const c = { ...ctx(), rig: {}, panes: { r1: {}, sender: {} }, app: {
      assertInvisible: async () => {}, waitIdle: async () => {}, state: async () => 'idle',
      transcripts: () => [transcript], logTail: () => [],
      send: async () => {
        messages++
        writeFileSync(transcript, JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', input: { command: 'echo soak-step-1' } }] } }) + '\n')
        return { status: 200 }
      },
      awaitReceipt: async (_r, _token, sentAt) => {
        receipts++
        return delivered ? { at: sentAt + 100, channel: receipts === 1 ? 'wake' : 'hook-context' } : null
      },
    } }
    const r = await execute(c, 'G', { wait: async () => {} })
    assert.equal(r.pass, delivered)
    assert.equal(messages, delivered ? 4 : 2)
    assert.equal(r.attempts.length, delivered ? 2 : 1)
    if (delivered) assert.equal(r.attempts[0].rigPrecondition, 'receiver-not-busy')
  }
})
