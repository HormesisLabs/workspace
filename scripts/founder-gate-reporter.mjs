/**
 * vitest reporter for the founder-build gate: writes to $FOUNDER_GATE_RUN_FILE what the JSON reporter leaves out.
 *
 * - The run's UNHANDLED errors. The JSON reporter has no field for them (its keys are num*, snapshot, startTime,
 *   success, testResults), so a run with timeouts plus an unhandled error elsewhere looks timeout-only there.
 *   Any unhandled error makes the gate red with no retry (scripts/founder-gate.mjs).
 * - 390 r2: every failure of every FAILED file (`failureEvidence`). Vitest 4.1.9's JSON keeps only a file's first
 *   module error and drops the errors of nested suites (a failed `beforeAll` or `afterAll`), so a file with a hook
 *   timeout and an assertion failure looks timeout-only there. Here each failed file lists its module errors, each
 *   suite's errors and each test with its state and errors. The gate re-verifies a changed file only on this record,
 *   and only when it is complete; if it cannot be collected it is written as null, which keeps the file red.
 * - 390 r3: timings. Each listed file and test carries its duration, and a small run (an alone re-run) lists its
 *   passed files as well: the gate accepts a re-verified file only when each test that had timed out finished within
 *   its ORIGINAL limit, which it reads from here.
 */
import { writeFileSync } from 'node:fs'

const firstLine = e => String(e?.message ?? e).split('\n', 1)[0]
const ms = n => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : null)
/** A run of at most this many files lists every file, passed ones too: an alone re-run's timings are evidence (r3). */
const LIST_ALL_UP_TO = 20

/** One failed test file, with nothing summarised away: a state for every test, and every error first line. */
function fileEvidence(module) {
  return {
    file: module.moduleId,
    state: module.state(),
    durationMs: ms(module.diagnostic()?.duration),
    errors: module.errors().map(firstLine),
    suites: [...module.children.allSuites()].map(s => ({ name: s.fullName, state: s.state(), errors: s.errors().map(firstLine) })),
    tests: [...module.children.allTests()].map(t => {
      const result = t.result()
      return { name: t.fullName, state: result.state, durationMs: ms(t.diagnostic()?.duration), errors: (result.errors ?? []).map(firstLine) }
    }),
  }
}

export default class FounderGateReporter {
  onTestRunEnd(testModules, unhandledErrors, reason) {
    const out = process.env.FOUNDER_GATE_RUN_FILE
    if (!out) return
    const errors = (unhandledErrors ?? []).map(firstLine)
    let failureEvidence = null
    try {
      const modules = [...testModules]
      failureEvidence = { version: 1, files: modules.filter(m => modules.length <= LIST_ALL_UP_TO || m.state() !== 'passed').map(fileEvidence) }
    } catch { /* an incomplete record is no record: the gate then re-verifies nothing */ }
    writeFileSync(out, JSON.stringify({ reason: reason ?? null, unhandledErrors: errors, failureEvidence }) + '\n')
  }
}
