// 390 r2: the gate's reporter against REAL vitest runs. Vitest's JSON report drops failures (a file's second module
// error, every error of a nested suite), so a hook timeout beside an assertion failure reads as timeout-only there.
// These cases run tiny test files through the real `vitest run` with the real reporter, then give the real reports
// to the real gate: timeouts only → re-verified; anything else beside a timeout → red, no rerun.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { hermeticEnv } from './hermetic-env.mjs'
import * as gate from './founder-gate.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const MODULES = resolve(HERE, '../node_modules')
const FILE = 'src/probe.test.ts'

// Each source fails only in the FULL phase (PHASE=full), so the alone run can pass.
const SOURCES = {
  // The positive control: one test times out, nothing else is wrong.
  timeoutOnly: `import { test, expect } from 'vitest'
test('slow under load', async () => { if (process.env.PHASE === 'full') await new Promise(r => setTimeout(r, 400)); expect(true).toBe(true) })
test('fast neighbour', () => expect(true).toBe(true))`,
  // Module hooks: beforeAll times out AND afterAll fails an assertion. The JSON report keeps the first error only.
  mixedHooks: `import { beforeAll, afterAll, test, expect } from 'vitest'
const full = process.env.PHASE === 'full'
beforeAll(async () => { if (full) await new Promise(r => setTimeout(r, 400)) })
afterAll(() => { if (full) expect('actual').toBe('expected') })
test('body', () => expect(true).toBe(true))`,
  // A test times out AND a nested suite's beforeAll fails an assertion. The JSON report has no place for the latter.
  mixedSuite: `import { describe, beforeAll, test, expect } from 'vitest'
const full = process.env.PHASE === 'full'
test('timeout', async () => { if (full) await new Promise(r => setTimeout(r, 400)) })
describe('suite with assertion failure', () => {
  beforeAll(() => { if (full) expect('actual').toBe('expected') })
  test('body', () => expect(true).toBe(true))
})`,
  // r3: slow in BOTH runs (400 ms against a 150 ms limit). Alone it passes, but only under the 30 s re-verify limit.
  slowTest: `import { test, expect } from 'vitest'
test('new regression', async () => { await new Promise(r => setTimeout(r, 400)); expect(true).toBe(true) })`,
  slowHook: `import { beforeAll, test, expect } from 'vitest'
beforeAll(async () => { await new Promise(r => setTimeout(r, 400)) })
test('fast body behind slow setup', () => expect(true).toBe(true))`,
  // r3: a test with a limit of its own (1 s) that a loaded host missed and a quiet one meets.
  ownLimit: `import { test, expect } from 'vitest'
test('long by design', async () => { await new Promise(r => setTimeout(r, process.env.PHASE === 'full' ? 1500 : 400)); expect(true).toBe(true) }, 1000)`,
  // r4: a test with its own 100 ms limit that needs 300 ms in both runs: it times out alone as well.
  ownLimitFails: `import { test, expect } from 'vitest'
test('too slow for its own limit', async () => { await new Promise(r => setTimeout(r, 300)); expect(true).toBe(true) }, 100)`,
  // The case the JSON report does show: a timeout and an assertion in two tests.
  mixedTests: `import { test, expect } from 'vitest'
const full = process.env.PHASE === 'full'
test('timeout', async () => { if (full) await new Promise(r => setTimeout(r, 400)) })
test('assertion', () => expect(full).toBe(false))`,
}

function fixture(t) {
  const dir = realpathSync(mkdtempSync(resolve(tmpdir(), 'gate-reporter-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = resolve(dir, 'candidate'), previousRelease = resolve(dir, 'previous')
  for (const tree of [root, previousRelease]) {
    mkdirSync(resolve(tree, 'src'), { recursive: true })
    writeFileSync(resolve(tree, 'package.json'), '{"type":"module"}\n')
  }
  // The previous release has another version of the test file: the candidate's is CHANGED, so no forgiveness (347).
  writeFileSync(resolve(previousRelease, FILE), 'export {}\n')
  writeFileSync(resolve(root, 'vitest.config.mjs'), 'export default { test: { environment: "node", testTimeout: 150, hookTimeout: 150 } }\n')
  symlinkSync(MODULES, resolve(root, 'node_modules'))
  return { dir, root, previousRelease }
}

/** One real vitest run of FILE with the JSON reporter and the gate's reporter, as founder-build.mjs runs it. */
function vitest(f, phase, args = []) {
  const report = resolve(f.dir, `${phase}.json`), runFile = resolve(f.dir, `${phase}.run.json`)
  const r = spawnSync(process.execPath, [resolve(MODULES, 'vitest/vitest.mjs'), 'run', FILE, '--config', 'vitest.config.mjs', '--maxWorkers=1', '--reporter=json', `--outputFile.json=${report}`, `--reporter=${resolve(HERE, 'founder-gate-reporter.mjs')}`, ...args], {
    cwd: f.root, encoding: 'utf8', timeout: 120_000, env: hermeticEnv(process.env, { PHASE: phase, FOUNDER_GATE_RUN_FILE: runFile }),
  })
  assert.notEqual(r.status, null, `vitest did not finish: ${r.error?.message ?? r.signal}`)
  const run = JSON.parse(readFileSync(runFile, 'utf8'))
  return { exitCode: r.status, report: JSON.parse(readFileSync(report, 'utf8')), unhandled: run.unhandledErrors, failures: run.failureEvidence ?? null }
}

function judge(t, source, { aloneExit = 0 } = {}) {
  const f = fixture(t)
  writeFileSync(resolve(f.root, FILE), source)
  const full = vitest(f, 'full')
  const alone = vitest(f, 'alone', ['--testTimeout=30000', '--hookTimeout=30000'])
  assert.equal(full.exitCode, 1, 'the full run fails')
  assert.equal(alone.exitCode, aloneExit, aloneExit ? 'the same file fails alone too' : 'the same file passes alone')
  const calls = [], lines = [], records = []
  const deps = {
    root: f.root, previousRelease: f.previousRelease, changedFiles: [FILE], fingerprint: '390r2',
    readRecord: () => null, writeRecord: (_, rec) => records.push(rec),
    runSuite: req => { calls.push(req); return req.mode === 'full' ? full : alone },
    log: l => lines.push(l), loadavg: () => [1, 1, 1], now: () => '2026-10-09T18:00:00Z',
  }
  let result, error
  try { result = gate.runGate(deps) } catch (e) { error = e }
  const entry = full.failures?.files.find(x => x.file === resolve(f.root, FILE))
  return { f, full, calls, lines, records, result, error, entry, json: gate.classifyReport(full.report, f.root) }
}

test('390 r2 real vitest: a test that only timed out is on record as exactly that, and the changed file is re-verified', t => {
  const r = judge(t, SOURCES.timeoutOnly)
  const timed = ({ durationMs, ...rest }) => { assert.equal(typeof durationMs, 'number'); return rest }
  assert.deepEqual({ ...timed(r.entry), tests: r.entry.tests.map(timed) }, { file: resolve(r.f.root, FILE), state: 'failed', errors: [], suites: [], tests: [
    { name: 'slow under load', state: 'failed', errors: ['Test timed out in 150ms.'] }, { name: 'fast neighbour', state: 'passed', errors: [] },
  ] })
  assert.equal(r.error, undefined, r.error?.message)
  assert.equal(r.result.outcome, 'green-after-verify')
  assert.equal(r.result.retryPolicy, 390.2)
  // r3: the alone run lists the passed file with its timings, and the test fits its original 150 ms limit.
  const [budget] = r.result.runs[1].budget.tests
  assert.deepEqual({ test: budget.test, limitMs: budget.limitMs, within: budget.within }, { test: 'slow under load', limitMs: 150, within: true })
  assert.ok(budget.fullMs >= 150 && budget.aloneMs < 150, JSON.stringify(budget))
  assert.equal(r.result.runs[1].budget.retryLimitMs, 30000)
  assert.equal(r.calls.length, 2)
  assert.deepEqual(r.records, [r.result])
})

test('390 r2 real vitest: a beforeAll timeout with an afterAll assertion failure stays red, though the JSON report shows only the timeout', t => {
  const r = judge(t, SOURCES.mixedHooks)
  // What made r1 wrong: the JSON report alone reads as timeouts only.
  assert.equal(r.json.timeoutOnly, true, JSON.stringify(r.json))
  assert.equal(r.entry.errors.length, 2, JSON.stringify(r.entry))
  assert.match(r.entry.errors[0], /^Hook timed out in 150ms/)
  assert.match(r.entry.errors[1], /expected 'actual' to be 'expected'/)
  assert.match(r.error?.message ?? '', /test gate red: src\/probe\.test\.ts: changed test: src\/probe\.test\.ts/)
  assert.match(r.error.gateRecord.eligibility[0].evidence, /not only timeouts: expected 'actual' to be 'expected'/)
  assert.equal(r.calls.length, 1, 'no alone run')
  assert.equal(r.records.length, 0)
})

test('390 r2 real vitest: a test timeout with a nested suite beforeAll assertion failure stays red, though the JSON report shows only the timeout', t => {
  const r = judge(t, SOURCES.mixedSuite)
  assert.equal(r.json.timeoutOnly, true, JSON.stringify(r.json))
  assert.deepEqual(r.entry.suites.map(s => [s.name, s.errors.length]), [['suite with assertion failure', 1]])
  assert.match(r.entry.suites[0].errors[0], /expected 'actual' to be 'expected'/)
  assert.deepEqual(r.entry.tests.map(x => [x.name, x.state]), [['timeout', 'failed'], ['suite with assertion failure > body', 'skipped']])
  assert.match(r.error?.message ?? '', /test gate red: src\/probe\.test\.ts: changed test/)
  assert.match(r.error.gateRecord.eligibility[0].evidence, /not only timeouts: expected 'actual' to be 'expected'/)
  assert.equal(r.calls.length, 1, 'no alone run')
  assert.equal(r.records.length, 0)
})

test('390 r2 real vitest: a timeout and an assertion failure in two tests stay red (the JSON report shows both)', t => {
  const r = judge(t, SOURCES.mixedTests)
  assert.equal(r.json.timeoutOnly, false)
  assert.match(r.error?.message ?? '', /test gate red: src\/probe\.test\.ts: changed test/)
  assert.equal(r.calls.length, 1)
  assert.equal(r.records.length, 0)
})

test('390 r3 real vitest: a test that is slow alone too passes under the 30 s limit but not within its original one: red, both durations recorded', t => {
  const r = judge(t, SOURCES.slowTest)
  assert.match(r.error?.message ?? '', /test gate red: src\/probe\.test\.ts: failed its alone re-verification/)
  const again = r.error.gateRecord.runs[1]
  assert.equal(again.verify, true)
  assert.match(again.reason, /passed alone only under the 30000 ms re-verify limit, not within the original one: new regression: \d+ ms alone, over its original 150 ms limit/)
  const [budget] = again.budget.tests
  assert.equal(budget.limitMs, 150)
  assert.ok(budget.fullMs >= 150 && budget.aloneMs >= 400 && budget.within === false, JSON.stringify(budget))
  assert.equal(r.error.gateRecord.retryPolicy, 390.2)
  assert.equal(r.calls.length, 2, 'one alone run, no second')
  assert.equal(r.records.length, 0)
})

test('390 r3 real vitest: a setup hook that is slow alone too stays red: the file does not fit the hook limit', t => {
  const r = judge(t, SOURCES.slowHook)
  assert.match(r.error?.message ?? '', /failed its alone re-verification/)
  const [hook] = r.error.gateRecord.runs[1].budget.hooks
  assert.deepEqual({ where: hook.where, limitMs: hook.limitMs, within: hook.within }, { where: 'file', limitMs: 150, within: false })
  assert.ok(hook.fileAloneMs >= 400, JSON.stringify(hook))
  assert.match(r.error.gateRecord.runs[1].reason, /hook of file: the file took \d+ ms alone, over the hook's original 150 ms limit/)
  assert.equal(r.records.length, 0)
})

test('390 r3 real vitest: a test with its own limit is held to that limit, not to the default', t => {
  const r = judge(t, SOURCES.ownLimit)
  assert.equal(r.error, undefined, r.error?.message)
  assert.equal(r.result.outcome, 'green-after-verify')
  const [budget] = r.result.runs[1].budget.tests
  assert.equal(budget.limitMs, 1000)
  assert.ok(budget.aloneMs >= 400 && budget.aloneMs <= 1000 && budget.within, JSON.stringify(budget))
})

test('390 r4 real vitest: a re-verification that fails keeps its budget evidence: the original limit and both durations', t => {
  const r = judge(t, SOURCES.ownLimitFails, { aloneExit: 1 })
  assert.match(r.error?.message ?? '', /failed its alone re-verification/)
  const again = r.error.gateRecord.runs[1]
  assert.equal(again.verify, true)
  assert.equal(again.result, 'red')
  assert.equal(r.error.gateRecord.retryPolicy, gate.VERIFY_POLICY)
  assert.equal(again.budget.retryLimitMs, 30000)
  const [budget] = again.budget.tests
  assert.deepEqual({ test: budget.test, limitMs: budget.limitMs, within: budget.within }, { test: 'too slow for its own limit', limitMs: 100, within: false })
  assert.ok(budget.fullMs >= 100 && budget.aloneMs >= 100, JSON.stringify(budget))
  assert.equal(again.budget.unavailable, undefined)
  assert.equal(r.calls.length, 2)
  assert.equal(r.records.length, 0)
})
