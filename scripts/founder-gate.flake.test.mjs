import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, cpSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, dirname } from 'node:path'
import * as gate from './founder-gate.mjs'

// F1: representative literal-path shapes from the seven files cited by review.
// StatusBar's command and handbook's error are text fixtures, not real spawns;
// the conservative rule also covers paths named as data by the closure.
const namedPathCases = [
  ['StatusBar.fit206', 'scripts/billing/reconcile-user.sh', "const command = 'scripts/billing/reconcile-user.sh'"],
  ['build-disk-floor.guard', 'scripts/founder-build.mjs', "readFileSync(join(SCRIPTS, 'founder-build.mjs'), 'utf8')"],
  ['hermetic-env.guard', 'scripts/hermetic-env.mjs', "const path = resolve('scripts/hermetic-env.mjs')"],
  ['pty-ptmx-leak', 'scripts/patch-node-pty.mjs', "const path = resolve('scripts/patch-node-pty.mjs')"],
  ['pane-own-edits.315', 'backend/scripts/prod_daily_report.py', "readFileSync(join(root, 'backend/scripts/prod_daily_report.py'), 'utf8')"],
  ['agent-handbook-routes', 'resources/agent-handbook/everyone.md', "readFileSync('resources/agent-handbook/everyone.md', 'utf8')"],
  ['node-workdir.315', 'backend/scripts/prod_daily_report.py', "readFileSync(join(tree, 'backend/scripts/prod_daily_report.py'), 'utf8')"],
]
for (const [name, changed, source] of namedPathCases) {
  test(`347 F1: ${name} literal-path shape refuses changed input`, t => {
    const f = fixture(t)
    f.put('src/a.test.ts', source)
    cpSync(resolve(f.root, 'src/a.test.ts'), resolve(f.previousRelease, 'src/a.test.ts'))
    const check = changedFiles => gate.retryEligibility({ ...f, file: 'src/a.test.ts', changedFiles })
    assert.equal(check([]).eligible, true, 'control must be eligible without changes')
    const result = check([changed])
    assert.equal(result.eligible, false)
    assert.match(result.reason, /changed path named by test closure:/)
    assert.ok(result.reason.includes(changed))
  })
}

test('347 F1 S7: unchanged test spawning changed script stays red without any retry', t => {
  const f = fixture(t)
  const file = 'src/a.test.ts'
  f.put(file, "import { spawnSync } from 'node:child_process'; spawnSync(process.execPath, ['scripts/spawned.mjs'], { env: {} })")
  cpSync(resolve(f.root, file), resolve(f.previousRelease, file))
  f.put('scripts/spawned.mjs', 'process.exit(1)')
  const h = harness(f, [run(f.root, [file], false), run(f.root, [file], true)])
  assert.throws(() => gate.runGate(h.deps), /changed path named by test closure: scripts\/spawned.mjs/)
  assert.equal(h.calls.length, 1)
  assert.equal(h.records.length, 0)
  assert.match(h.lines.join('\n'), /changed path named by test closure/)
})

test('347 F1: normalized suffixes in transitive closure match only whole path segments', t => {
  const f = fixture(t)
  f.put('src/impl.ts', "const subject = './nested/../worker.mjs'; const windows = '.\\\\scripts\\\\job.mjs'")
  cpSync(resolve(f.root, 'src/impl.ts'), resolve(f.previousRelease, 'src/impl.ts'))
  const check = changedFiles => gate.retryEligibility({ ...f, file: 'src/a.test.ts', changedFiles })
  assert.equal(check(['scripts/notworker.mjs']).eligible, true)
  for (const path of ['scripts/worker.mjs', 'scripts/job.mjs']) {
    const result = check([path])
    assert.equal(result.eligible, false)
    assert.match(result.reason, /changed path named by test closure:/)
    assert.ok(result.reason.includes('src/impl.ts'))
  }
})

function fixture(t) {
  const dir = mkdtempSync(resolve(tmpdir(), 'gate-flake-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = resolve(dir, 'candidate'), previousRelease = resolve(dir, 'previous')
  const put = (path, text) => { mkdirSync(dirname(resolve(root, path)), { recursive: true }); writeFileSync(resolve(root, path), text) }
  put('src/a.test.ts', "import { x } from './barrel'; export { x }\n")
  put('src/barrel.ts', "export { x } from './impl'\n")
  put('src/impl.ts', 'export const x = 1\n')
  put('src/b.test.ts', 'export {}\n')
  put('src/unrelated.ts', 'export const y = 1\n')
  put('package.json', '{"version":"1.0.0-founder.274"}')
  put('tsconfig.json', '{"compilerOptions":{"baseUrl":".","paths":{"@shared/*":["src/*"]}}}')
  cpSync(root, previousRelease, { recursive: true })
  return { root, previousRelease, put }
}
function run(root, files, ok) {
  return { exitCode: ok ? 0 : 1, unhandled: [], ...(ok ? { failures: timings(root, files, 12) } : {}), report: {
    success: ok, numPassedTests: ok ? files.length : 0, numFailedTests: ok ? 0 : files.length,
    testResults: files.map(file => ({ name: resolve(root, file), status: ok ? 'passed' : 'failed', assertionResults: [{ status: ok ? 'passed' : 'failed', fullName: 'measured flake', failureMessages: ok ? [] : ['AssertionError: stale blur-time bottom state'] }] })),
  } }
}
function harness(f, queue, extra = {}) {
  const calls = [], records = [], lines = []
  return { calls, records, lines, deps: {
    root: f.root, previousRelease: f.previousRelease, fingerprint: '347',
    // The old gate has no comparison API; still exercise its real runGate for RED.
    changedFiles: gate.releaseDiff ? gate.releaseDiff(f.root, f.previousRelease).files : [],
    readRecord: () => null, writeRecord: (_, rec) => records.push(rec),
    runSuite: req => { calls.push(req); assert.ok(queue.length, 'no unexpected extra run'); return queue.shift() },
    log: line => lines.push(line), loadavg: () => [12, 10, 9], now: () => '2026-10-06T15:00:00Z', ...extra,
  } }
}

test('347: assertion flakes rerun only failed files, separately and serially, up to twice; all attempts retained', t => {
  const f = fixture(t)
  f.put('src/unrelated.ts', 'export const y = 2\n')
  const h = harness(f, [run(f.root, ['src/a.test.ts', 'src/b.test.ts'], false), run(f.root, ['src/a.test.ts'], false), run(f.root, ['src/a.test.ts'], true), run(f.root, ['src/b.test.ts'], true)])
  const result = gate.runGate(h.deps)
  assert.equal(result.outcome, 'green-after-retry')
  assert.deepEqual(h.calls.slice(1).map(x => x.files), [['src/a.test.ts'], ['src/a.test.ts'], ['src/b.test.ts']])
  for (const call of h.calls.slice(1)) assert.ok(call.args.includes('--maxWorkers=1'))
  assert.deepEqual(result.runs.slice(1).map(x => [x.file, x.attempt, x.result, x.load]), [
    ['src/a.test.ts', 1, 'red', [12, 10, 9]], ['src/a.test.ts', 2, 'green', [12, 10, 9]], ['src/b.test.ts', 1, 'green', [12, 10, 9]],
  ])
  assert.deepEqual(h.records[0].runs, result.runs)
  assert.match(h.lines.join('\n'), /ALONE.*src\/a.test.ts.*attempt 2\/2/s)
})

for (const changed of ['src/a.test.ts', 'src/impl.ts', 'src/barrel.ts', 'tsconfig.json', 'package.json']) {
  test(`347: changed ${changed} stays red even if it could pass alone`, t => {
    const f = fixture(t)
    f.put(changed, changed.endsWith('.json') ? '{"changed":true}' : 'export const changed = true\n')
    const h = harness(f, [run(f.root, ['src/a.test.ts'], false), run(f.root, ['src/a.test.ts'], true)])
    assert.throws(() => gate.runGate(h.deps), /test gate red/)
    assert.equal(h.records.length, 0)
  })
}

// --- 390: a failed file that cannot be FORGIVEN (its closure changed, or nothing proves it did not) is re-VERIFIED ---
// Founder287 failed four times on 5 s timeouts under load; every failed file was green alone, and a lane that touched
// HomeActivityMap had made every map test un-retryable. A timeout-only file now reruns alone, once, on this very tree.

/** A full-run result in which every failure of every listed file is a timeout. */
function timedOut(root, files) {
  const r = run(root, files, false)
  for (const file of r.report.testResults) file.assertionResults[0].failureMessages = ['Error: Test timed out in 5000ms.']
  r.failures = evidence(root, files)
  return r
}
/** What founder-gate-reporter.mjs records for such a run (r2): each failed file, one test, timed out on the 5 s limit. */
function evidence(root, files) {
  return { version: 1, files: files.map(file => ({ file: resolve(root, file), state: 'failed', durationMs: 5012, errors: [], suites: [], tests: [{ name: 'measured flake', state: 'failed', durationMs: 5003, errors: ['Test timed out in 5000ms.'] }] })) }
}
/** What it records for a passed alone run (r3): the same test, taking `ms`. */
function timings(root, files, ms) {
  return { version: 1, files: files.map(file => ({ file: resolve(root, file), state: 'passed', durationMs: ms + 30, errors: [], suites: [], tests: [{ name: 'measured flake', state: 'passed', durationMs: ms, errors: [] }] })) }
}

test('390: a timeout in a changed file is re-verified alone, once; green is accepted and both runs are recorded', t => {
  const f = fixture(t); f.put('src/a.test.ts', 'export {}\n')
  const h = harness(f, [timedOut(f.root, ['src/a.test.ts']), run(f.root, ['src/a.test.ts'], true)])
  const result = gate.runGate(h.deps)
  assert.equal(result.outcome, 'green-after-verify')
  assert.equal(result.result, 'green')
  assert.equal(result.retryPolicy, 390.2)
  assert.deepEqual(h.calls.slice(1), [{ mode: 'retry', files: ['src/a.test.ts'], args: gate.RETRY_ARGS }])
  assert.deepEqual(gate.RETRY_ARGS.slice(0, 2), ['--maxWorkers=1', '--testTimeout=30000'])
  assert.deepEqual(result.runs.map(x => [x.mode, x.file ?? null, x.attempt ?? null, x.verify ?? false, x.result]), [
    ['full', null, null, false, 'red'], ['retry', 'src/a.test.ts', 1, true, 'green'],
  ])
  assert.deepEqual(result.eligibility, [{ file: 'src/a.test.ts', eligible: false, reason: 'changed test: src/a.test.ts', verify: true }])
  assert.deepEqual(h.records, [result])
  const out = h.lines.join('\n')
  assert.match(out, /RE-VERIFY ALONE src\/a\.test\.ts attempt 1\/1/)
  assert.match(out, /re-verified ALONE/)
  assert.doesNotMatch(out, /are unchanged with their imports/)
})

for (const changed of ['src/impl.ts', 'src/barrel.ts', 'tsconfig.json', 'package.json']) {
  test(`390: a timeout behind changed ${changed} is re-verified, not forgiven`, t => {
    const f = fixture(t)
    f.put(changed, changed.endsWith('.json') ? '{"changed":true}' : 'export const changed = true\n')
    const h = harness(f, [timedOut(f.root, ['src/a.test.ts']), run(f.root, ['src/a.test.ts'], true)])
    const result = gate.runGate(h.deps)
    assert.equal(result.outcome, 'green-after-verify')
    assert.equal(result.eligibility[0].eligible, false)
    assert.equal(result.eligibility[0].verify, true)
  })
}

test('390: a real failure still fails: the alone run is red, there is no second attempt and no pass record', t => {
  const f = fixture(t); f.put('src/a.test.ts', 'export {}\n')
  for (const again of [timedOut(f.root, ['src/a.test.ts']), run(f.root, ['src/a.test.ts'], false)]) {
    const h = harness(f, [timedOut(f.root, ['src/a.test.ts']), again, run(f.root, ['src/a.test.ts'], true)])
    assert.throws(() => gate.runGate(h.deps), err => {
      assert.deepEqual(err.gateRecord.runs.map(x => [x.mode, x.result]), [['full', 'red'], ['retry', 'red']])
      assert.equal(err.gateRecord.runs[1].verify, true)
      return /test gate red: src\/a\.test\.ts: failed its alone re-verification/.test(err.message)
    })
    assert.equal(h.calls.length, 2)
    assert.equal(h.records.length, 0)
  }
})

test('390: only timeouts are re-verified: an assertion failure in a changed file stays red with no rerun', t => {
  const f = fixture(t); f.put('src/a.test.ts', 'export {}\n')
  const assertion = harness(f, [run(f.root, ['src/a.test.ts'], false), run(f.root, ['src/a.test.ts'], true)])
  assert.throws(() => gate.runGate(assertion.deps), /test gate red: src\/a\.test\.ts: changed test: src\/a\.test\.ts/)
  assert.equal(assertion.calls.length, 1)
  assert.match(assertion.lines.join('\n'), /STAYS RED/)
  // One test timed out and another failed an assertion in the same file: not timeout-only.
  const both = timedOut(f.root, ['src/a.test.ts'])
  both.report.testResults[0].assertionResults.push({ status: 'failed', fullName: 'real', failureMessages: ['AssertionError: expected 1 to be 2'] })
  const mixed = harness(f, [both, run(f.root, ['src/a.test.ts'], true)])
  assert.throws(() => gate.runGate(mixed.deps), /test gate red/)
  assert.equal(mixed.calls.length, 1)
  // A failed file the report cannot explain is never a timeout.
  const blank = timedOut(f.root, ['src/a.test.ts'])
  blank.report.testResults[0].assertionResults = []
  const unexplained = harness(f, [blank, run(f.root, ['src/a.test.ts'], true)])
  assert.throws(() => gate.runGate(unexplained.deps), /test gate red/)
  assert.equal(unexplained.calls.length, 1)
})

test('390 r2: the JSON report alone never proves "timeouts only": without a complete failure record the file stays red, no rerun', t => {
  const f = fixture(t); f.put('src/a.test.ts', 'export {}\n')
  const file = resolve(f.root, 'src/a.test.ts')
  const timeout = 'Test timed out in 5000ms.'
  const entry = over => ({ file, state: 'failed', errors: [], suites: [], tests: [{ name: 'measured flake', state: 'failed', errors: [timeout] }], ...over })
  const cases = [
    ['no record at all (an older reporter)', undefined, /left no structured failure record/],
    ['the reporter could not collect it', null, /left no structured failure record/],
    ['an unknown record version', { version: 2, files: [entry()] }, /left no structured failure record/],
    ['no entry for the file', { version: 1, files: [] }, /0 entries for this file/],
    ['two entries for the file', { version: 1, files: [entry(), entry()] }, /2 entries for this file/],
    ['a file the record does not call failed', { version: 1, files: [entry({ state: 'passed' })] }, /not failed/],
    ['a nested suite hook that failed an assertion (the JSON report drops it)', { version: 1, files: [entry({ suites: [{ name: 'suite', state: 'failed', errors: ["expected 'actual' to be 'expected' // Object.is equality"] }] })] }, /not only timeouts: expected 'actual'/],
    ['a second module error after a hook timeout (the JSON report keeps the first)', { version: 1, files: [entry({ errors: ['Hook timed out in 5000ms.', "expected 'actual' to be 'expected' // Object.is equality"] })] }, /not only timeouts: expected 'actual'/],
    ['a test that never reached a final state', { version: 1, files: [entry({ tests: [{ name: 'measured flake', state: 'pending', errors: [] }] })] }, /has no final state/],
    ['a failed test with no error on record', { version: 1, files: [entry({ tests: [{ name: 'measured flake', state: 'failed', errors: [] }] })] }, /failed with no error on record/],
    ['fewer tests than the JSON report lists', { version: 1, files: [entry({ errors: ['Hook timed out in 5000ms.'], tests: [] })] }, /disagree on the tests/],
    ['a malformed record', { version: 1, files: [entry({ suites: 'none' })] }, /malformed/],
    ['the placeholder the JSON report prints for a timeout', { version: 1, files: [entry({ tests: [{ name: 'measured flake', state: 'failed', errors: ['STACK_TRACE_ERROR'] }] })] }, /not only timeouts: STACK_TRACE_ERROR/],
  ]
  for (const [name, failures, why] of cases) {
    const full = timedOut(f.root, ['src/a.test.ts'])
    if (failures === undefined) delete full.failures; else full.failures = failures
    const h = harness(f, [full, run(f.root, ['src/a.test.ts'], true)])
    assert.throws(() => gate.runGate(h.deps), err => {
      assert.equal(err.gateRecord.eligibility[0].verify, false, name)
      assert.match(err.gateRecord.eligibility[0].evidence, why, name)
      assert.equal(err.gateRecord.retryPolicy, 347, name)
      return /test gate red: src\/a\.test\.ts: changed test: src\/a\.test\.ts/.test(err.message)
    }, name)
    assert.equal(h.calls.length, 1, name)
    assert.equal(h.records.length, 0, name)
    assert.match(h.lines.join('\n'), /STAYS RED.*no re-verification: /, name)
  }
  // Positive controls: hook timeouts at module and suite level with skipped tests behind them are still timeouts only.
  const hooks = timedOut(f.root, ['src/a.test.ts'])
  hooks.failures = { version: 1, files: [entry({ errors: ['Hook timed out in 10000ms.'], suites: [{ name: 'suite', state: 'failed', errors: ['Hook timed out in 10000ms.'] }], tests: [{ name: 'measured flake', state: 'skipped', errors: [] }] })] }
  const ok = harness(f, [hooks, run(f.root, ['src/a.test.ts'], true)])
  assert.equal(gate.runGate(ok.deps).outcome, 'green-after-verify')
})

test('390 r2: the record names the policy that was attempted: a failed re-verification is 390, whatever failed in it', t => {
  const f = fixture(t); f.put('src/a.test.ts', 'export {}\n')
  const attempts = {
    timeout: timedOut(f.root, ['src/a.test.ts']),
    assertion: run(f.root, ['src/a.test.ts'], false),
    'unhandled error': { ...run(f.root, ['src/a.test.ts'], true), unhandled: ['late rejection'] },
  }
  const measured = (aloneMs) => [{ test: 'measured flake', limitMs: 5000, fullMs: 5003, aloneMs, within: false }]
  const expectedBudget = {
    // It timed out again alone: both durations are known.
    timeout: { retryLimitMs: 30000, tests: measured(5003), hooks: [] },
    // The alone run left no timing record: explicit nulls and the reason, never a missing budget.
    assertion: { retryLimitMs: 30000, tests: measured(null), hooks: [], unavailable: 'the alone run left no timing record for this file' },
    // It passed alone in 12 ms, but an unhandled error made the run red: measured all the same (within its limit).
    'unhandled error': { retryLimitMs: 30000, tests: [{ test: 'measured flake', limitMs: 5000, fullMs: 5003, aloneMs: 12, within: true }], hooks: [] },
  }
  for (const [name, again] of Object.entries(attempts)) {
    const h = harness(f, [timedOut(f.root, ['src/a.test.ts']), again])
    assert.throws(() => gate.runGate(h.deps), err => {
      assert.equal(err.gateRecord.retryPolicy, gate.VERIFY_POLICY, name)
      assert.equal(err.gateRecord.outcome, 'red', name)
      assert.equal(err.gateRecord.runs[1].verify, true, name)
      // r4: a failed re-verification keeps its budget evidence: the retry limit, the original limit and the full
      // run's duration always; the alone duration when the alone run recorded one, else null with the reason.
      assert.deepEqual(err.gateRecord.runs[1].budget, expectedBudget[name], name)
      return /test gate red/.test(err.message)
    }, name)
  }
  // No re-verification attempted: a forgiven flake that fails twice is still 347.
  const g = fixture(t)
  const flake = harness(g, Array.from({ length: 3 }, () => run(g.root, ['src/a.test.ts'], false)))
  assert.throws(() => gate.runGate(flake.deps), err => err.gateRecord.retryPolicy === 347)
})

test('390: nothing reruns while any failed file must stay red', t => {
  const f = fixture(t); f.put('src/a.test.ts', 'export {}\n'); f.put('src/b.test.ts', 'export const b = 1\n')
  const full = timedOut(f.root, ['src/a.test.ts', 'src/b.test.ts'])
  full.report.testResults[1].assertionResults[0].failureMessages = ['AssertionError: real']
  const h = harness(f, [full, run(f.root, ['src/a.test.ts'], true)])
  assert.throws(() => gate.runGate(h.deps), /src\/b\.test\.ts: changed test/)
  assert.equal(h.calls.length, 1)
})

test('390: forgiveness and re-verification in one build: unchanged flake up to twice, changed timeout once', t => {
  const f = fixture(t); f.put('src/b.test.ts', 'export const b = 1\n')
  const full = run(f.root, ['src/a.test.ts', 'src/b.test.ts'], false)
  full.report.testResults[1].assertionResults[0].failureMessages = ['Error: Test timed out in 5000ms.']
  full.failures = evidence(f.root, ['src/b.test.ts'])
  const h = harness(f, [full, run(f.root, ['src/a.test.ts'], false), run(f.root, ['src/a.test.ts'], true), run(f.root, ['src/b.test.ts'], true)])
  const result = gate.runGate(h.deps)
  assert.equal(result.outcome, 'green-after-verify')
  assert.deepEqual(result.runs.slice(1).map(x => [x.file, x.attempt, x.verify ?? false, x.result]), [
    ['src/a.test.ts', 1, false, 'red'], ['src/a.test.ts', 2, false, 'green'], ['src/b.test.ts', 1, true, 'green'],
  ])
  assert.deepEqual(result.eligibility.map(e => [e.file, e.eligible, e.verify ?? false]), [['src/a.test.ts', true, false], ['src/b.test.ts', false, true]])
})

test('390: an unhandled error, a missing report or the wrong file in the alone run never turns green', t => {
  const f = fixture(t); f.put('src/a.test.ts', 'export {}\n')
  for (const bad of [{ ...run(f.root, ['src/a.test.ts'], true), unhandled: ['late rejection'] }, { exitCode: 0, report: null, unhandled: [] }, { ...run(f.root, ['src/a.test.ts'], true), unhandled: null }, run(f.root, ['src/b.test.ts'], true), run(f.root, ['src/a.test.ts', 'src/b.test.ts'], true)]) {
    const h = harness(f, [timedOut(f.root, ['src/a.test.ts']), bad])
    assert.throws(() => gate.runGate(h.deps), /test gate red/)
    assert.equal(h.calls.length, 2)
    assert.equal(h.records.length, 0)
  }
  // An unhandled error in the FULL run is red before any rerun, as before.
  const h = harness(f, [{ ...timedOut(f.root, ['src/a.test.ts']), unhandled: ['boom'] }])
  assert.throws(() => gate.runGate(h.deps), /unhandled error/)
  assert.equal(h.calls.length, 1)
})

test('390: without diff evidence a timeout stays red: no previous release, or imports that cannot be resolved', t => {
  const f = fixture(t)
  const h = harness(f, [timedOut(f.root, ['src/a.test.ts']), run(f.root, ['src/a.test.ts'], true)], { previousRelease: undefined })
  assert.throws(() => gate.runGate(h.deps), err => {
    assert.deepEqual(err.gateRecord.eligibility, [{ file: 'src/a.test.ts', eligible: false, reason: 'no verified previous-release diff', verify: false }])
    return /test gate red: src\/a\.test\.ts: no verified previous-release diff/.test(err.message)
  })
  assert.equal(h.calls.length, 1)
  f.put('src/a.test.ts', 'const file = "./impl"; import(file)\n')
  cpSync(resolve(f.root, 'src/a.test.ts'), resolve(f.previousRelease, 'src/a.test.ts'))
  const dynamic = harness(f, [timedOut(f.root, ['src/a.test.ts']), run(f.root, ['src/a.test.ts'], true)])
  assert.throws(() => gate.runGate(dynamic.deps), /cannot prove unchanged imports/)
  assert.equal(dynamic.calls.length, 1)
})

test('390 r3: green alone counts only within the ORIGINAL limit; both durations and both limits are recorded', t => {
  const f = fixture(t); f.put('src/a.test.ts', 'export {}\n')
  const file = resolve(f.root, 'src/a.test.ts')
  const alone = (failures) => ({ ...run(f.root, ['src/a.test.ts'], true), failures })
  // A flake: 5 s was not enough under load, 12 ms is enough alone.
  const ok = harness(f, [timedOut(f.root, ['src/a.test.ts']), run(f.root, ['src/a.test.ts'], true)])
  const green = gate.runGate(ok.deps)
  assert.equal(green.outcome, 'green-after-verify')
  assert.deepEqual(green.runs[1].budget, { retryLimitMs: 30000, tests: [{ test: 'measured flake', limitMs: 5000, fullMs: 5003, aloneMs: 12, within: true }], hooks: [] })
  assert.match(ok.lines.join('\n'), /within its original limits alone: measured flake 12\/5000 ms/)
  // Exactly at the limit still fits; one millisecond over does not.
  assert.equal(gate.runGate(harness(f, [timedOut(f.root, ['src/a.test.ts']), alone(timings(f.root, ['src/a.test.ts'], 5000))]).deps).outcome, 'green-after-verify')
  // A real slowdown: it passes alone, but needs 9.2 s. The 30 s limit let us see that; it does not make it a pass.
  const reds = [
    ['9.2 s alone against a 5 s limit', timings(f.root, ['src/a.test.ts'], 9200), /passed alone only under the 30000 ms re-verify limit, not within the original one: measured flake: 9200 ms alone, over its original 5000 ms limit/],
    ['one millisecond over', timings(f.root, ['src/a.test.ts'], 5001), /5001 ms alone, over its original 5000 ms limit/],
    ['no timing record from the alone run', undefined, /the alone run left no timing record for this file/],
    ['a record without the test that had timed out', { version: 1, files: [{ file, state: 'passed', durationMs: 40, errors: [], suites: [], tests: [{ name: 'another test', state: 'passed', durationMs: 3, errors: [] }] }] }, /measured flake: no alone duration or original limit on record/],
    ['a record without a duration', { version: 1, files: [{ file, state: 'passed', durationMs: 40, errors: [], suites: [], tests: [{ name: 'measured flake', state: 'passed', durationMs: null, errors: [] }] }] }, /measured flake: no alone duration or original limit on record/],
    ['a record that does not say the file passed', { version: 1, files: [{ file, state: 'failed', durationMs: 40, errors: [], suites: [], tests: [{ name: 'measured flake', state: 'passed', durationMs: 3, errors: [] }] }] }, /the alone run's record says the file is "failed"/],
  ]
  for (const [name, failures, why] of reds) {
    const h = harness(f, [timedOut(f.root, ['src/a.test.ts']), alone(failures), run(f.root, ['src/a.test.ts'], true)])
    assert.throws(() => gate.runGate(h.deps), err => {
      const again = err.gateRecord.runs[1]
      assert.equal(again.result, 'red', name)
      assert.match(again.reason, why, name)
      assert.equal(again.budget.retryLimitMs, 30000, name)
      assert.equal(err.gateRecord.retryPolicy, 390.2, name)
      return /test gate red: src\/a\.test\.ts: failed its alone re-verification/.test(err.message)
    }, name)
    assert.equal(h.calls.length, 2, `${name}: one alone run, no second`)
    assert.equal(h.records.length, 0, name)
  }
  // A test that sets its own limit is held to that one: 20 s of its own, 9.2 s alone is within it (and noted as slow).
  const own = timedOut(f.root, ['src/a.test.ts'])
  own.failures.files[0].tests[0].errors = ['Test timed out in 20000ms.']
  const long = alone(timings(f.root, ['src/a.test.ts'], 9200))
  long.report.testResults[0].assertionResults[0].duration = 9200.4
  const kept = gate.runGate(harness(f, [own, long]).deps)
  assert.equal(kept.outcome, 'green-after-verify')
  assert.deepEqual(kept.runs[1].budget.tests, [{ test: 'measured flake', limitMs: 20000, fullMs: 5003, aloneMs: 9200, within: true }])
  assert.deepEqual(kept.runs[1].slow, [{ test: 'measured flake', ms: 9200 }])
  // A hook that timed out has no duration of its own on record: the whole file's alone duration must fit the hook's limit.
  const hook = timedOut(f.root, ['src/a.test.ts'])
  hook.failures.files[0] = { file, state: 'failed', durationMs: 10020, errors: ['Hook timed out in 10000ms.'], suites: [], tests: [{ name: 'measured flake', state: 'skipped', durationMs: null, errors: [] }] }
  const quick = gate.runGate(harness(f, [hook, run(f.root, ['src/a.test.ts'], true)]).deps)
  assert.deepEqual(quick.runs[1].budget, { retryLimitMs: 30000, tests: [], hooks: [{ where: 'file', limitMs: 10000, fileAloneMs: 42, measured: 'whole file alone (a hook has no duration on record)', within: true }] })
  const slowHook = harness(f, [hook, alone(timings(f.root, ['src/a.test.ts'], 12_000))])
  assert.throws(() => gate.runGate(slowHook.deps), err => /hook of file: the file took 12030 ms alone, over the hook's original 10000 ms limit/.test(err.gateRecord.runs[1].reason))
})

test('390: a re-verified record skips only for the same release diff; its alone run is shown again', t => {
  const f = fixture(t); f.put('src/a.test.ts', 'export {}\n')
  const h = harness(f, [timedOut(f.root, ['src/a.test.ts']), run(f.root, ['src/a.test.ts'], true)])
  const green = gate.runGate(h.deps)
  const lines = []
  const cached = gate.runGate({ ...h.deps, log: l => lines.push(l), readRecord: () => green, runSuite: () => assert.fail('cached pass should skip') })
  assert.equal(cached.outcome, 'skipped')
  assert.equal(cached.cachedOutcome, 'green-after-verify')
  assert.deepEqual(cached.runs, green.runs)
  assert.match(lines.join('\n'), /CACHED RE-VERIFIED ALONE src\/a\.test\.ts attempt 1\/1: green/)
  for (const other of [{ changedFiles: [...h.deps.changedFiles, 'src/other.ts'] }, { previousRelease: `${f.previousRelease}-2` }]) {
    const again = harness(f, [run(f.root, ['src/a.test.ts'], true)], { readRecord: () => green, ...other })
    assert.equal(gate.runGate(again.deps).outcome, 'green')
    assert.equal(again.calls.length, 1)
  }
  assert.equal(green.retryPolicy, gate.VERIFY_POLICY)
  // A record that claims a re-verified pass without the current policy stamp cannot skip.
  const forged = harness(f, [run(f.root, ['src/a.test.ts'], true)], { readRecord: () => ({ ...green, retryPolicy: 347 }) })
  assert.equal(gate.runGate(forged.deps).outcome, 'green')
  // r4: a pass cached under the EARLIER rule (policy 390: r1/r2, no original-limit bound), same fingerprint, same
  // release diff. It may be a slow pass the current rule refuses (6 s alone against 5 s), so it is never skipped on:
  // the suite runs again and the current rule judges it.
  const slowPassR2 = { ...green, retryPolicy: 390, runs: green.runs.map(({ budget, ...r }) => r) }
  const stale = harness(f, [timedOut(f.root, ['src/a.test.ts']), { ...run(f.root, ['src/a.test.ts'], true), failures: timings(f.root, ['src/a.test.ts'], 6007) }], { readRecord: () => slowPassR2 })
  assert.throws(() => gate.runGate(stale.deps), /failed its alone re-verification/)
  assert.equal(stale.calls.length, 2, 'the old record was not skipped on: the suite ran and the file was re-verified')
  assert.equal(stale.records.length, 0)
  assert.doesNotMatch(stale.lines.join('\n'), /skipped — fingerprint/)
})

test('347: no previous release, deleted import, or unresolvable dynamic import cannot forgive a failure', t => {
  const f = fixture(t)
  const first = run(f.root, ['src/a.test.ts'], false)
  const h = harness(f, [first], { previousRelease: undefined })
  assert.throws(() => gate.runGate(h.deps), /test gate red/)
  rmSync(resolve(f.root, 'src/impl.ts'))
  const deleted = harness(f, [first])
  assert.throws(() => gate.runGate(deleted.deps), /test gate red/)
  f.put('src/a.test.ts', 'const file = "./impl"; import(file)\n')
  cpSync(resolve(f.root, 'src/a.test.ts'), resolve(f.previousRelease, 'src/a.test.ts'))
  const dynamic = harness(f, [first])
  assert.throws(() => gate.runGate(dynamic.deps), /test gate red/)
})

test('347: unchanged alias and literal dynamic import resolve; changed transitive source blocks', t => {
  const f = fixture(t)
  f.put('src/a.test.ts', 'export const go = () => import("@shared/impl")\n')
  cpSync(resolve(f.root, 'src/a.test.ts'), resolve(f.previousRelease, 'src/a.test.ts'))
  const h = harness(f, [run(f.root, ['src/a.test.ts'], false), run(f.root, ['src/a.test.ts'], true)])
  assert.equal(gate.runGate(h.deps).outcome, 'green-after-retry')
  f.put('src/impl.ts', 'export const x = 2\n')
  const changed = harness(f, [run(f.root, ['src/a.test.ts'], false)])
  assert.throws(() => gate.runGate(changed.deps), /test gate red/)
})

test('347: still failing after two retries stops; no pass record, failure carries attempts', t => {
  const f = fixture(t)
  const h = harness(f, Array.from({ length: 3 }, () => run(f.root, ['src/a.test.ts'], false)))
  assert.throws(() => gate.runGate(h.deps), err => {
    assert.equal(err.gateRecord.runs.length, 3)
    return /test gate red/.test(err.message)
  })
  assert.equal(h.calls.length, 3)
  assert.equal(h.records.length, 0)
})

test('347: an unhandled error, missing report or missing retried file never turns green', t => {
  const f = fixture(t)
  for (const bad of [{ ...run(f.root, ['src/a.test.ts'], false), unhandled: ['boom'] }, { exitCode: 1, report: null, unhandled: [] }]) {
    const h = harness(f, [bad])
    assert.throws(() => gate.runGate(h.deps), /test gate red/)
    assert.equal(h.calls.length, 1)
  }
  const h = harness(f, [run(f.root, ['src/a.test.ts'], false), run(f.root, ['src/b.test.ts'], true), run(f.root, ['src/b.test.ts'], true)])
  assert.throws(() => gate.runGate(h.deps), /test gate red/)
  assert.equal(h.records.length, 0)
})

test('347: cached retry evidence survives skip, but old retry-policy records cannot skip', t => {
  const f = fixture(t)
  const h = harness(f, [run(f.root, ['src/a.test.ts'], false), run(f.root, ['src/a.test.ts'], true)])
  const green = gate.runGate(h.deps)
  const cached = gate.runGate({ ...h.deps, readRecord: () => green, runSuite: () => assert.fail('cached pass should skip') })
  assert.equal(cached.outcome, 'skipped')
  assert.deepEqual(cached.runs, green.runs)
  const old = harness(f, [run(f.root, ['src/a.test.ts'], true)], { readRecord: () => ({ fingerprint: '347', result: 'green', outcome: 'green-after-retry', runs: [] }) })
  assert.equal(gate.runGate(old.deps).outcome, 'green')
})

test('347: diff lists additions, deletions and edits; same-tree aliases cannot act as a release baseline', t => {
  const f = fixture(t)
  f.put('src/added.ts', 'export {}\n')
  f.put('src/impl.ts', 'export const x = 9\n')
  rmSync(resolve(f.root, 'src/unrelated.ts'))
  assert.deepEqual(gate.releaseDiff(f.root, f.previousRelease).files, ['src/added.ts', 'src/impl.ts', 'src/unrelated.ts'])
  const alias = resolve(f.root, '../alias')
  symlinkSync(f.root, alias)
  assert.equal(gate.releaseDiff(f.root, alias).files, null)
  assert.match(gate.releaseDiff(f.root, alias).problem, /separate tree/)
})

test('347: unchanged setup passes; changed setup dependency blocks even when the test imports neither', t => {
  const f = fixture(t)
  f.put('vitest.config.ts', "export default { test: { setupFiles: ['./src/setup.ts'] } }\n")
  f.put('src/setup.ts', "import './setup-helper'\n")
  f.put('src/setup-helper.ts', 'export const setup = 1\n')
  for (const file of ['vitest.config.ts', 'src/setup.ts', 'src/setup-helper.ts']) cpSync(resolve(f.root, file), resolve(f.previousRelease, file))
  const check = () => gate.retryEligibility({ ...f, file: 'src/b.test.ts', changedFiles: gate.releaseDiff(f.root, f.previousRelease).files })
  assert.equal(check().eligible, true, check().reason)
  f.put('src/setup-helper.ts', 'export const setup = 2\n')
  assert.equal(check().eligible, false)
  assert.match(check().reason, /src\/setup-helper.ts/)
})

test('347: a new JS sibling that can shadow imported TS remains red', t => {
  const f = fixture(t)
  f.put('src/impl.js', 'export const x = 100\n')
  const h = harness(f, [run(f.root, ['src/a.test.ts'], false)])
  assert.throws(() => gate.runGate(h.deps), /changed imported input: src\/impl.js/)
})

test('347: module.require follows imports, while custom require bindings disable forgiveness', t => {
  const f = fixture(t)
  f.put('src/a.test.ts', "module.require('./impl')\n")
  cpSync(resolve(f.root, 'src/a.test.ts'), resolve(f.previousRelease, 'src/a.test.ts'))
  const check = () => gate.retryEligibility({ ...f, file: 'src/a.test.ts', changedFiles: gate.releaseDiff(f.root, f.previousRelease).files })
  assert.equal(check().eligible, true, check().reason)
  f.put('src/impl.ts', 'export const x = 3\n')
  assert.equal(check().eligible, false)
  f.put('src/a.test.ts', "import { createRequire as custom } from 'node:module'; const load = custom(import.meta.url); load('./impl')\n")
  cpSync(resolve(f.root, 'src/a.test.ts'), resolve(f.previousRelease, 'src/a.test.ts'))
  // An aliased custom loader must not hide the changed implementation.
  assert.equal(check().eligible, false)
})

test('347: an unhandled error on an isolated attempt cannot be forgiven by another attempt', t => {
  const f = fixture(t)
  const bad = { ...run(f.root, ['src/a.test.ts'], true), unhandled: ['late rejection'] }
  const h = harness(f, [run(f.root, ['src/a.test.ts'], false), bad, run(f.root, ['src/a.test.ts'], true)])
  assert.throws(() => gate.runGate(h.deps), /test gate red/)
  assert.equal(h.calls.length, 2)
  assert.equal(h.records.length, 0)
})

test('347: a Vite alias must not resolve to a same-named npm package and hide a changed source', t => {
  const f = fixture(t)
  f.put('src/a.test.ts', "import { x } from 'local-module'; export { x }\n")
  f.put('vitest.config.ts', "import { resolve } from 'node:path'; export default { resolve: { alias: { 'local-module': resolve('src/impl.ts') } } }\n")
  f.put('node_modules/local-module/package.json', '{"name":"local-module","main":"index.js"}')
  f.put('node_modules/local-module/index.js', 'exports.x = 10\n')
  for (const file of ['src/a.test.ts', 'vitest.config.ts']) cpSync(resolve(f.root, file), resolve(f.previousRelease, file))
  cpSync(resolve(f.root, 'node_modules'), resolve(f.previousRelease, 'node_modules'), { recursive: true })
  const check = () => gate.retryEligibility({ ...f, file: 'src/a.test.ts', changedFiles: gate.releaseDiff(f.root, f.previousRelease).files })
  assert.equal(check().eligible, true, check().reason)
  f.put('src/impl.ts', 'export const x = 2\n')
  assert.equal(check().eligible, false)
  assert.match(check().reason, /src\/impl.ts/)
})
