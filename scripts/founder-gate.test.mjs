import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, existsSync, statSync, symlinkSync, chmodSync, renameSync } from 'node:fs'
import { createServer } from 'node:net'
import { resolve, dirname, relative, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import * as gate from './founder-gate.mjs'
import { hermeticEnv } from './hermetic-env.mjs'

const {
  isTimeoutFailure, classifyReport, planGate, judgeFull, judgeRetry, runGate,
  fingerprintOf, treeFingerprint, setupFilesFrom, RETRY_ARGS,
} = gate

// Real vitest 4.1.9 output (probe runs; /repo stands for the tree root): <name>.json from
// --reporter=json, <name>.run.json from scripts/founder-gate-reporter.mjs (unhandled errors).
const HERE = dirname(fileURLToPath(import.meta.url))
const FIX = resolve(HERE, '__fixtures__/founder-gate')
const report = (name) => JSON.parse(readFileSync(resolve(FIX, `${name}.json`), 'utf8'))
const unhandled = (name) => JSON.parse(readFileSync(resolve(FIX, `${name}.run.json`), 'utf8')).unhandledErrors
/** One recorded run, exactly as runSuite hands it to the gate. */
const suite = (name, exitCode) => ({ exitCode, report: report(name), unhandled: unhandled(name) })
const ROOT = '/repo'

// --- what counts as a timeout -------------------------------------------------

test('isTimeoutFailure: vitest 4.1.9 writes a test timeout to the JSON as the STACK_TRACE_ERROR placeholder stack', () => {
  const slow = report('timeouts-only').testResults.find(f => f.name.endsWith('slow.test.ts'))
  const message = slow.assertionResults.find(a => a.status === 'failed').failureMessages[0]
  // The measured reason a "timed out" grep of the JSON finds nothing: the text is not there.
  assert.doesNotMatch(message, /timed out/)
  assert.equal(isTimeoutFailure(message), true)
})
test('isTimeoutFailure: the real timeout text (hook message, or a vitest that fixes its stack) counts', () => {
  assert.equal(isTimeoutFailure('Hook timed out in 100ms.\nIf this is a long-running hook, ...'), true)
  assert.equal(isTimeoutFailure('Error: Test timed out in 5000ms.\nIf this is a long-running test, ...\n    at x'), true)
})
test('isTimeoutFailure: an assertion that merely mentions "timed out" is not a timeout', () => {
  assert.equal(isTimeoutFailure("AssertionError: expected 'ok' to be 'request timed out' // Object.is equality\n    at x"), false)
  assert.equal(isTimeoutFailure('AssertionError: expected 1 to be 2'), false)
  assert.equal(isTimeoutFailure(''), false)
})

test('classifyReport: timeouts only (test timeout + beforeAll hook timeout) → timeoutOnly, both files listed', () => {
  const c = classifyReport(report('timeouts-with-hook'), ROOT)
  assert.equal(c.timeoutOnly, true)
  assert.deepEqual(c.failedFiles, ['src/slow.test.ts', 'src/slowhook.test.ts'])
  assert.deepEqual(c.failures.map(f => f.kind), ['timeout', 'timeout'])
})
test('classifyReport: a timeout next to an assertion failure is not timeoutOnly', () => {
  const c = classifyReport(report('mixed'), ROOT)
  assert.equal(c.timeoutOnly, false)
  assert.deepEqual(c.failures.map(f => `${f.file}:${f.kind}`), ['src/assert.test.ts:other', 'src/slow.test.ts:timeout'])
})
test('classifyReport: a file that fails to import is a non-timeout failure', () => {
  const c = classifyReport(report('timeout-and-import-error'), ROOT)
  assert.equal(c.timeoutOnly, false)
  assert.ok(c.failures.some(f => f.file === 'src/importerr.test.ts' && f.kind === 'other'))
})
test('classifyReport: a failed file with no failure detail is a non-timeout failure, never ignored', () => {
  const r = { success: false, testResults: [{ name: '/repo/src/x.test.ts', status: 'failed', message: '', assertionResults: [] }] }
  const c = classifyReport(r, ROOT)
  assert.equal(c.timeoutOnly, false)
  assert.deepEqual(c.failedFiles, ['src/x.test.ts'])
  // Next to a genuine timeout it must still block the retry, not ride along with it.
  const withTimeout = report('timeouts-only')
  withTimeout.testResults.push(r.testResults[0])
  const mixed = classifyReport(withTimeout, ROOT)
  assert.equal(mixed.timeoutOnly, false)
  assert.ok(mixed.failures.some(f => f.file === 'src/x.test.ts' && f.kind === 'other'))
})

// --- the decision -------------------------------------------------------------

const FP = 'a'.repeat(40)
const record = { fingerprint: FP, result: 'green', at: '2026-09-24T13:00:00.000Z', runs: [] }

test('planGate: a pass record for this exact fingerprint → skip, with the line the PM greps for', () => {
  const p = planGate({ fingerprint: FP, record })
  assert.equal(p.skip, true)
  assert.equal(p.line, `tests: skipped — fingerprint ${FP} passed full suite at 2026-09-24T13:00:00.000Z`)
})
test('planGate: no record, or a record for another fingerprint or not green → run', () => {
  assert.equal(planGate({ fingerprint: FP, record: null }).skip, false)
  assert.equal(planGate({ fingerprint: FP, record: { ...record, fingerprint: 'b'.repeat(40) } }).skip, false)
  assert.equal(planGate({ fingerprint: FP, record: { ...record, result: 'red' } }).skip, false)
})

test('judgeFull: exit 0 → green; failed files → retry candidates (release comparison decides eligibility)', () => {
  assert.equal(judgeFull({ ...suite('all-green', 0), root: ROOT }).verdict, 'green')
  assert.deepEqual(judgeFull({ ...suite('timeouts-with-hook', 1), root: ROOT }),
    { verdict: 'retry', files: ['src/slow.test.ts', 'src/slowhook.test.ts'], classified: classifyReport(report('timeouts-with-hook'), ROOT) })
  const mixed = judgeFull({ ...suite('mixed', 1), root: ROOT })
  assert.equal(mixed.verdict, 'retry')
  assert.ok(mixed.files.includes('src/assert.test.ts'))
})
test('judgeFull: non-zero exit with no JSON report, or with no failed tests in it (unhandled error) → red', () => {
  assert.equal(judgeFull({ exitCode: 1, report: null, root: ROOT }).verdict, 'red')
  assert.equal(judgeFull({ ...suite('all-green', 1), root: ROOT }).verdict, 'red')
})
test('judgeRetry: green only if it exits 0 AND every retried file ran and passed', () => {
  assert.equal(judgeRetry({ ...suite('retry-green', 0), files: ['src/slow.test.ts'], root: ROOT }).verdict, 'green')
  assert.equal(judgeRetry({ ...suite('retry-still-timing-out', 1), files: ['src/slow.test.ts'], root: ROOT }).verdict, 'red')
  const missing = judgeRetry({ ...suite('retry-green', 0), files: ['src/slow.test.ts', 'src/slowhook.test.ts'], root: ROOT })
  assert.equal(missing.verdict, 'red')
  assert.match(missing.reason, /slowhook/)
  assert.equal(judgeRetry({ exitCode: 0, report: null, files: ['src/slow.test.ts'], root: ROOT }).verdict, 'red')
})

// --- unhandled errors: never masked by a timeout (verifier D, required fix 1) --

test('fixture check: in the verifier cases the JSON shows ONLY a timeout; the unhandled error is in the reporter record alone', () => {
  for (const name of ['timeout-and-unhandled-error', 'timeout-and-unhandled-rejection']) {
    assert.equal(classifyReport(report(name), ROOT).timeoutOnly, true, `${name}: JSON alone looks timeout-only`)
    assert.equal(unhandled(name).length, 1, `${name}: the reporter caught it`)
  }
})
test('judgeFull: timeout + unhandled error in another file (case b) → red, no retry', () => {
  const j = judgeFull({ ...suite('timeout-and-unhandled-error', 1), root: ROOT })
  assert.equal(j.verdict, 'red')
  assert.match(j.reason, /unhandled.*REAL BUG: unhandled error/s)
})
test('judgeFull: timeout + unhandled promise rejection (case d) → red, no retry', () => {
  const j = judgeFull({ ...suite('timeout-and-unhandled-rejection', 1), root: ROOT })
  assert.equal(j.verdict, 'red')
  assert.match(j.reason, /REAL BUG: unhandled rejection/)
})
test('judgeFull: unhandled error alone (case e) → red; unhandled errors are red even on exit 0', () => {
  assert.equal(judgeFull({ ...suite('unhandled-error-only', 1), root: ROOT }).verdict, 'red')
  assert.equal(judgeFull({ ...suite('all-green', 0), unhandled: ['boom'], root: ROOT }).verdict, 'red')
})
test('judgeFull: a failed run with no unhandled-error record cannot rule one out → red, no retry', () => {
  const j = judgeFull({ ...suite('timeouts-only', 1), unhandled: null, root: ROOT })
  assert.equal(j.verdict, 'red')
  assert.match(j.reason, /unhandled/)
})
test('judgeRetry: a retry that passes its files but raises an unhandled error → red', () => {
  assert.equal(judgeRetry({ ...suite('retry-green', 0), files: ['src/slow.test.ts'], root: ROOT }).verdict, 'green')
  assert.equal(judgeRetry({ ...suite('retry-green', 0), unhandled: ['late throw'], files: ['src/slow.test.ts'], root: ROOT }).verdict, 'red')
})

// --- runGate: the whole sequence with fakes -----------------------------------

const harnessRoots = []
after(() => { for (const root of harnessRoots) rmSync(root, { recursive: true, force: true }) })
function harness({ stored = null, runs = [], changedFiles = [] } = {}) {
  const parent = mkdtempSync(resolve(tmpdir(), 'gate-sequence-'))
  harnessRoots.push(parent)
  const root = resolve(parent, 'current'), previousRelease = resolve(parent, 'previous')
  for (const tree of [root, previousRelease]) {
    mkdirSync(resolve(tree, 'src'), { recursive: true })
    for (const name of ['slow', 'slowhook', 'assert', 'pass', 'importerr']) writeFileSync(resolve(tree, `src/${name}.test.ts`), 'export {}\n')
  }
  const calls = []
  const written = []
  const lines = []
  const queue = runs.map(run => JSON.parse(JSON.stringify(run).replaceAll('/repo/', root + '/')))
  return {
    calls, written, lines,
    deps: {
      fingerprint: FP,
      root, previousRelease, changedFiles,
      readRecord: (fp) => (stored && fp === stored.fingerprint ? stored : null),
      writeRecord: (fp, rec) => written.push({ fp, rec }),
      runSuite: (req) => { calls.push(req); const next = queue.shift(); if (!next) throw new Error('unexpected suite run'); return next },
      log: (l) => lines.push(l),
      loadavg: () => [35.1, 30.2, 20.3],
      now: () => '2026-09-24T14:00:00.000Z',
    },
  }
}

test('runGate: matching fingerprint → skip, no suite run, nothing written', () => {
  const h = harness({ stored: record })
  assert.equal(runGate(h.deps).outcome, 'skipped')
  assert.deepEqual(h.calls, [])
  assert.deepEqual(h.written, [])
  assert.ok(h.lines.includes(`tests: skipped — fingerprint ${FP} passed full suite at 2026-09-24T13:00:00.000Z`))
})
test('runGate: different fingerprint → full run (load printed first), green → record written for the new fingerprint', () => {
  const h = harness({ stored: { ...record, fingerprint: 'b'.repeat(40) }, runs: [{ ...suite('all-green', 0) }] })
  assert.equal(runGate(h.deps).outcome, 'green')
  assert.deepEqual(h.calls, [{ mode: 'full' }])
  assert.match(h.lines[0], /^load average: 35\.10 30\.20 20\.30/)
  assert.equal(h.written.length, 1)
  assert.equal(h.written[0].fp, FP)
  assert.equal(h.written[0].rec.fingerprint, FP)
  assert.equal(h.written[0].rec.result, 'green')
})
test('runGate: timeouts only, retry passes → green, retry is the failed files only, both runs printed and recorded', () => {
  const h = harness({ runs: [{ ...suite('timeouts-only', 1) }, { ...suite('retry-green', 0) }] })
  assert.equal(runGate(h.deps).outcome, 'green-after-retry')
  assert.deepEqual(h.calls, [{ mode: 'full' }, { mode: 'retry', files: ['src/slow.test.ts'], args: RETRY_ARGS }])
  assert.ok(RETRY_ARGS.includes('--maxWorkers=1') && RETRY_ARGS.includes('--testTimeout=30000'))
  assert.equal(h.written.length, 1)
  assert.deepEqual(h.written[0].rec.runs.map(r => r.mode), ['full', 'retry'])
  const out = h.lines.join('\n')
  assert.match(out, /run 1 \(full\).*1 failed.*all timeouts/s)
  assert.match(out, /src\/slow\.test\.ts > slow under load/)
  assert.match(out, /run 2 \(retry.*\).*passed/s)
})
test('runGate: timeouts only, retry also fails → red (throws), nothing recorded', () => {
  const h = harness({ runs: [{ ...suite('timeouts-only', 1) }, { ...suite('retry-still-timing-out', 1) }, { ...suite('retry-still-timing-out', 1) }] })
  assert.throws(() => runGate(h.deps), /test gate red.*retry/i)
  assert.equal(h.calls.length, 3)
  assert.deepEqual(h.written, [])
})
test('runGate: verifier cases b and d end-to-end → red after run 1, the timed-out file is NOT retried, nothing recorded', () => {
  for (const name of ['timeout-and-unhandled-error', 'timeout-and-unhandled-rejection']) {
    const h = harness({ runs: [suite(name, 1), suite('retry-green', 0)] })
    assert.throws(() => runGate(h.deps), /test gate red.*unhandled/s, name)
    assert.deepEqual(h.calls, [{ mode: 'full' }], `${name}: no retry`)
    assert.deepEqual(h.written, [], `${name}: nothing recorded`)
  }
})
test('runGate: failures in changed files → red at once, no retry, nothing recorded', () => {
  const h = harness({ changedFiles: ['src/assert.test.ts', 'src/slow.test.ts'], runs: [{ ...suite('mixed', 1) }] })
  assert.throws(() => runGate(h.deps), /test gate red.*src\/assert\.test\.ts/s)
  assert.deepEqual(h.calls, [{ mode: 'full' }])
  assert.deepEqual(h.written, [])
})

// --- fingerprint --------------------------------------------------------------

test('fingerprintOf: order-independent, and any content or path change moves it', () => {
  const a = [{ path: 'src/a.ts', sha1: '1'.repeat(40) }, { path: 'src/b.ts', sha1: '2'.repeat(40) }]
  assert.equal(fingerprintOf(a), fingerprintOf([...a].reverse()))
  assert.notEqual(fingerprintOf(a), fingerprintOf([a[0], { ...a[1], sha1: '3'.repeat(40) }]))
  assert.notEqual(fingerprintOf(a), fingerprintOf([a[0], { ...a[1], path: 'src/c.ts' }]))
})
test('setupFilesFrom: reads setupFiles out of the vitest config', () => {
  assert.deepEqual(setupFilesFrom("test: {\n    setupFiles: ['./src/test/setup.ts', \"./extra/setup2.ts\"],\n"), ['src/test/setup.ts', 'extra/setup2.ts'])
  assert.deepEqual(setupFilesFrom('test: {}'), [])
})

// The inputs outside src/ the suite reads, as measured on 24 Sep (verifier D, required fix 2).
const OUTSIDE = {
  'mcp-server/server.ts': "server.tool('workspace.health.list')\n",
  'mcp-server/instructions.ts': 'export const CONTRACT_VERSION = 1\n',
  'scripts/patch-node-pty.mjs': 'export const PATCH_MARKER = 1\n',
  'scripts/hermetic-env.mjs': 'export const isInheritedRouteVar = (n) => n.startsWith("HORMESIS_")\n',
  'resources/skill/SKILL.md': '# skill\n',
  'resources/agent-handbook/worker.md': '# Worker\n',
  'docs/HORMESIS-WORKSPACE-PHILOSOPHY.md': '# philosophy\n',
  'docs/LEAD-GUIDE.md': '# leads\n',
  'docs/GUIDELINES.md': '# guidelines\n',
  'electron-builder.yml': 'files: []\n',
  '.hormesis/graphs/home-operations-console.json': '{"nodes":{}}\n',
  // Read by vite's native TS/JSX transform (verifier E), outside JS fs: no trace or literal scan sees these.
  'tsconfig.json': '{"files":[],"references":[{"path":"./tsconfig.node.json"},{"path":"./tsconfig.web.json"}]}\n',
  'tsconfig.node.json': '{"compilerOptions":{"useDefineForClassFields":false}}\n',
  'tsconfig.web.json': '{"compilerOptions":{"jsx":"react-jsx"}}\n',
}
// Root config the build or test toolchain reads (PM, 25 Sep): matched by rule (ROOT_CONFIG), not listed.
const ROOT_CONFIGS = {
  'postcss.config.js': 'export default { plugins: { tailwindcss: {} } }\n',
  'tailwind.config.js': "export default { content: ['./src/**/*.tsx'] }\n",
  'electron.vite.config.ts': 'export default {}\n',
}
const PACKAGE_JSON = '{\n  "name": "fake",\n  "version": "1.0.0-founder.7",\n  "scripts": { "test": "vitest run" }\n}\n'

function sandbox() {
  const dir = mkdtempSync(resolve(tmpdir(), 'founder-gate-fp-'))
  const files = {
    'src/a.ts': 'export const a = 1\n', 'src/b.tsx': 'export const b = 2\n', 'src/c.css': '.c{}\n',
    'src/test/setup.ts': '// setup\n', 'src/shared/__fixtures__/data.json': '{"n":1}\n',
    'package-lock.json': '{}\n', 'vitest.config.ts': "export default { test: { setupFiles: ['./src/test/setup.ts'] } }\n",
    ...OUTSIDE, ...ROOT_CONFIGS, 'package.json': PACKAGE_JSON,
    // Not read by the suite: must not move the fingerprint.
    'docs/OTHER.md': '# other\n', 'scripts/other.mjs': '// other\n', 'resources/icon.png': 'PNG',
  }
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(resolve(dir, path)), { recursive: true })
    writeFileSync(resolve(dir, path), content)
  }
  return dir
}
const withSandbox = (fn) => { const dir = sandbox(); try { fn(dir) } finally { rmSync(dir, { recursive: true, force: true }) } }
function movesOn(dir, file, content) {
  const base = treeFingerprint(dir)
  const before = readFileSync(resolve(dir, file), 'utf8')
  writeFileSync(resolve(dir, file), content)
  const moved = treeFingerprint(dir) !== base
  writeFileSync(resolve(dir, file), before)
  assert.equal(treeFingerprint(dir), base, `${file} restored → fingerprint restored`)
  return moved
}

// POSIX reference recipe (sh/find/shasum/perl/sed), not a Windows command.
test('treeFingerprint: equals the shell recipe over the same inputs (find src mcp-server resources/skill resources/agent-handbook + files | sort -k2 | shasum)', { skip: process.platform === 'win32' }, () => withSandbox((dir) => {
  // package.json: the first "version" value blanked, as founder-build.mjs patch() rewrites it.
  const shell = execFileSync('/bin/sh', ['-c', "{ find src mcp-server resources/skill resources/agent-handbook -type f -exec shasum {} + ; shasum package-lock.json *.config.* tsconfig*.json scripts/patch-node-pty.mjs scripts/hermetic-env.mjs docs/HORMESIS-WORKSPACE-PHILOSOPHY.md docs/LEAD-GUIDE.md docs/GUIDELINES.md electron-builder.yml .hormesis/graphs/home-operations-console.json; perl -0777 -pe 's/(\"version\":\\s*)\"[^\"]+\"/$1\"\"/' package.json | shasum | sed 's/-$/package.json/'; } | LC_ALL=C sort -k2 | shasum | cut -d' ' -f1"], { cwd: dir, encoding: 'utf8', env: hermeticEnv(process.env) }).trim()
  assert.equal(treeFingerprint(dir), shell)
}))
test('treeFingerprint: moves on a src change, a JSON fixture change, a lock change and a config change', () => withSandbox((dir) => {
  for (const [file, content] of [['src/a.ts', 'export const a = 2\n'], ['src/shared/__fixtures__/data.json', '{"n":2}\n'], ['package-lock.json', '{"x":1}\n'], ['vitest.config.ts', '// changed\n']]) {
    assert.ok(movesOn(dir, file, content), `${file} change must move the fingerprint`)
  }
}))
test('treeFingerprint: verifier case — renaming workspace.health.list in mcp-server/server.ts moves it', () => withSandbox((dir) => {
  assert.ok(movesOn(dir, 'mcp-server/server.ts', "server.tool('workspace.health.renamed')\n"))
}))
test('treeFingerprint: track 9 — a resources/agent-handbook change moves it (the guide tests read it)', () => withSandbox((dir) => {
  assert.ok(movesOn(dir, 'resources/agent-handbook/worker.md', '# Worker\n\n## Start\n'))
}))
test('treeFingerprint: verifier case — a scripts/patch-node-pty.mjs change moves it', () => withSandbox((dir) => {
  assert.ok(movesOn(dir, 'scripts/patch-node-pty.mjs', 'export const PATCH_MARKER = 2\n'))
}))
test('treeFingerprint: 212 — a scripts/hermetic-env.mjs change moves it (hermetic-env.guard imports it)', () => withSandbox((dir) => {
  assert.ok(movesOn(dir, 'scripts/hermetic-env.mjs', 'export const isInheritedRouteVar = () => false\n'))
}))
test('treeFingerprint: verifier E case — dropping "useDefineForClassFields": false from tsconfig.node.json moves it', () => withSandbox((dir) => {
  // Tree A passes, tree B fails the same test, and tsc accepts both: without this, B would reuse A's pass record.
  assert.ok(movesOn(dir, 'tsconfig.node.json', '{"compilerOptions":{}}\n'))
}))
test('treeFingerprint: tsconfig.web.json (jsxImportSource), tsconfig.json and a new root tsconfig*.json all move it', () => withSandbox((dir) => {
  assert.ok(movesOn(dir, 'tsconfig.web.json', '{"compilerOptions":{"jsx":"react-jsx","jsxImportSource":"nonexistent-jsx"}}\n'))
  assert.ok(movesOn(dir, 'tsconfig.json', '{"files":[]}\n'))
  const base = treeFingerprint(dir)
  writeFileSync(resolve(dir, 'tsconfig.test.json'), '{}\n')
  assert.notEqual(treeFingerprint(dir), base, 'a new root tsconfig is picked up without editing a list')
}))
test('treeFingerprint: a tree-local tsconfig reached only by references/extends moves it', () => withSandbox((dir) => {
  mkdirSync(resolve(dir, 'tools/cfg'), { recursive: true })
  writeFileSync(resolve(dir, 'tools/cfg/tsconfig.json'), '{"compilerOptions":{}}\n')
  writeFileSync(resolve(dir, 'tools/cfg/base.json'), '{"compilerOptions":{}}\n')
  writeFileSync(resolve(dir, 'tsconfig.json'), '{"files":[],"references":[{"path":"./tools/cfg"}]}\n')
  writeFileSync(resolve(dir, 'tsconfig.node.json'), '{"extends":"./tools/cfg/base.json"}\n')
  assert.deepEqual(gate.gateFingerprint(dir).cacheDisabled, [])
  assert.ok(movesOn(dir, 'tools/cfg/tsconfig.json', '{"compilerOptions":{"strict":true}}\n'), 'referenced directory tsconfig')
  assert.ok(movesOn(dir, 'tools/cfg/base.json', '{"compilerOptions":{"strict":true}}\n'), 'extended local file')
}))
test('treeFingerprint: the real tree\'s form — extends "<pkg>/<file>.json" — is resolved in node_modules, hashed, and its own extends followed', () => withSandbox((dir) => {
  const pkg = resolve(dir, 'node_modules/@x/tsconfig')
  mkdirSync(pkg, { recursive: true })
  writeFileSync(resolve(pkg, 'package.json'), '{"name":"@x/tsconfig","main":"tsconfig.json"}\n')
  writeFileSync(resolve(pkg, 'tsconfig.json'), '{"compilerOptions":{"strict":true}}\n')
  writeFileSync(resolve(pkg, 'tsconfig.node.json'), '{"extends":"./tsconfig.json","compilerOptions":{"types":["node"]}}\n')
  writeFileSync(resolve(dir, 'tsconfig.node.json'), '{"extends":"@x/tsconfig/tsconfig.node.json","compilerOptions":{}}\n')
  assert.deepEqual(gate.gateFingerprint(dir).cacheDisabled, [], 'fully resolved: the cache stays on')
  assert.ok(movesOn(dir, 'node_modules/@x/tsconfig/tsconfig.node.json', '{"extends":"./tsconfig.json"}\n'), 'extended package file')
  assert.ok(movesOn(dir, 'node_modules/@x/tsconfig/tsconfig.json', '{"compilerOptions":{"strict":false}}\n'), 'what the package file extends')
}))

// --- fail closed: a tsconfig form the resolver does not fully resolve disables the cache (verifier D, 201) ---
// No chasing forms: if any tsconfig in the tree is not strict JSON, or links in a way not resolved above,
// the build runs the full suite, prints why, and writes no pass record.
const LINKED = { 'vd-x/base.json': '{"compilerOptions":{}}\n' }
function disabledBy(dir, files) {
  for (const [path, content] of Object.entries({ ...LINKED, ...files })) {
    mkdirSync(dirname(resolve(dir, path)), { recursive: true })
    writeFileSync(resolve(dir, path), content)
  }
  return gate.gateFingerprint(dir).cacheDisabled
}
const FAIL_CLOSED = [
  ['verifier row 2: array extends', { 'tsconfig.json': '{"extends":["./vd-x/base.json"]}\n' }, /tsconfig\.json: extends is an array/],
  ['verifier row 3: JSONC comment', { 'tsconfig.json': '{\n  // comment\n  "extends": "./vd-x/base.json"\n}\n' }, /tsconfig\.json: not strict JSON/],
  ['verifier row 4: references with a trailing comma', { 'tsconfig.json': '{"references":[{"path":"./vd-x"},]}\n' }, /tsconfig\.json: not strict JSON/],
  ['verifier row 5: extensionless extends', { 'tsconfig.json': '{"extends":"./vd-x/base"}\n' }, /tsconfig\.json: extends "\.\/vd-x\/base" is not a \.json path/],
  ['missing extends target', { 'tsconfig.json': '{"extends":"./vd-x/nope.json"}\n' }, /tsconfig\.json: extends "\.\/vd-x\/nope\.json": missing/],
  ['missing reference target', { 'tsconfig.json': '{"references":[{"path":"./nowhere"}]}\n' }, /tsconfig\.json: reference "\.\/nowhere": missing/],
  ['bare package-name extends', { 'tsconfig.node.json': '{"extends":"@x/tsconfig"}\n' }, /tsconfig\.node\.json: extends "@x\/tsconfig" names a package without an explicit \.json file/],
  ['package extends not installed', { 'tsconfig.node.json': '{"extends":"@x/tsconfig/tsconfig.node.json"}\n' }, /tsconfig\.node\.json: extends "@x\/tsconfig\/tsconfig\.node\.json": missing/],
  ['package with an exports map', {
    'node_modules/@x/tsconfig/package.json': '{"name":"@x/tsconfig","exports":{"./node":"./tsconfig.node.json"}}\n',
    'node_modules/@x/tsconfig/tsconfig.node.json': '{}\n',
    'tsconfig.node.json': '{"extends":"@x/tsconfig/tsconfig.node.json"}\n',
  }, /package @x\/tsconfig has an exports map/],
  ['JSON5 in a linked (not root) file', { 'vd-x/base.json': "{ compilerOptions: { strict: true } }\n", 'tsconfig.json': '{"extends":"./vd-x/base.json"}\n' }, /vd-x\/base\.json: not strict JSON/],
  ['JSONC in a nested tsconfig nothing links to', { 'mcp-server/tsconfig.json': '{\n  /* block */ "compilerOptions": {}\n}\n' }, /mcp-server\/tsconfig\.json: not strict JSON/],
  ['extends that leaves the tree', { 'tsconfig.json': '{"extends":"../elsewhere/tsconfig.json"}\n' }, /tsconfig\.json: extends "\.\.\/elsewhere\/tsconfig\.json" leaves the tree/],
  ['references that is not an array of {path}', { 'tsconfig.json': '{"references":"./vd-x"}\n' }, /tsconfig\.json: references is not an array/],
]
for (const [name, files, reason] of FAIL_CLOSED) {
  test(`fail closed — ${name} → cache disabled, with the reason`, () => withSandbox((dir) => {
    assert.deepEqual(gate.gateFingerprint(dir).cacheDisabled, [], 'the sandbox itself is fully resolved')
    const reasons = disabledBy(dir, files)
    assert.ok(reasons.some((r) => reason.test(r)), `expected ${reason} in ${JSON.stringify(reasons)}`)
  }))
}

// --- fail closed on entry kinds (verifier E, 202): the walkers must never skip what they cannot hash ---
// Anything met on the way that is not a plain file or directory disables the cache, its path the reason.
// A symlink is the measured case (vitest collects a linked test file; vite reads a linked tsconfig):
// the target changes and nothing the gate hashes does.
const reasonsOf = (dir) => gate.gateFingerprint(dir).cacheDisabled
function outsideTarget(content) {
  const out = mkdtempSync(resolve(tmpdir(), 'founder-gate-target-'))
  writeFileSync(resolve(out, 'target'), content)
  return { path: resolve(out, 'target'), dir: out }
}
function assertDisabled(dir, reason) {
  const reasons = reasonsOf(dir)
  assert.ok(reasons.some((r) => reason.test(r)), `expected ${reason} in ${JSON.stringify(reasons)}`)
}
const SYMLINKS = [
  ['a symlinked test file in src (verifier E-S3), target then edited', 'src/zz-ve-link.test.ts', 'it("x", () => {})\n', /^src\/zz-ve-link\.test\.ts: symbolic link$/],
  ['the root tsconfig.json replaced by a symlink (verifier E-S1), target then edited', 'tsconfig.json', '{"compilerOptions":{"useDefineForClassFields":false}}\n', /^tsconfig\.json: symbolic link$/],
  ['a symlinked outside-src input (docs/LEAD-GUIDE.md)', 'docs/LEAD-GUIDE.md', '# leads\n', /^docs\/LEAD-GUIDE\.md: symbolic link$/],
  ['a symlinked file under a walked outside-src directory (mcp-server)', 'mcp-server/linked.ts', 'export {}\n', /^mcp-server\/linked\.ts: symbolic link$/],
  ['a symlinked nested tsconfig nothing else reads', 'tools/tsconfig.extra.json', '{}\n', /^tools\/tsconfig\.extra\.json: symbolic link$/],
]
for (const [name, at, content, reason] of SYMLINKS) {
  test(`fail closed — ${name} → cache disabled, with its path`, () => withSandbox((dir) => {
    assert.deepEqual(reasonsOf(dir), [])
    const t = outsideTarget(content)
    try {
      mkdirSync(dirname(resolve(dir, at)), { recursive: true })
      rmSync(resolve(dir, at), { force: true })
      symlinkSync(t.path, resolve(dir, at))
      assertDisabled(dir, reason)
      writeFileSync(t.path, content + '// edited\n')
      assertDisabled(dir, reason)
    } finally { rmSync(t.dir, { recursive: true, force: true }) }
  }))
}
test('fail closed — a symlinked directory (src/lib → a directory outside) is not walked through; it disables the cache', () => withSandbox((dir) => {
  const out = mkdtempSync(resolve(tmpdir(), 'founder-gate-target-'))
  try {
    writeFileSync(resolve(out, 'x.test.ts'), 'it("x", () => {})\n')
    symlinkSync(out, resolve(dir, 'src/lib'))
    assertDisabled(dir, /^src\/lib: symbolic link$/)
  } finally { rmSync(out, { recursive: true, force: true }) }
}))
test('fail closed — a symlinked input directory itself (mcp-server) and a symlinked ancestor (docs/) disable the cache', () => withSandbox((dir) => {
  const out = mkdtempSync(resolve(tmpdir(), 'founder-gate-target-'))
  try {
    for (const top of ['mcp-server', 'docs']) {
      const moved = resolve(out, top)
      renameSync(resolve(dir, top), moved)
      symlinkSync(moved, resolve(dir, top))
    }
    assertDisabled(dir, /^mcp-server: symbolic link$/)
    assertDisabled(dir, /^docs: symbolic link$/)
  } finally { rmSync(out, { recursive: true, force: true }) }
}))
test('fail closed — a symlinked package dir under node_modules (npm link), which no tree walk enters, disables the cache', () => withSandbox((dir) => {
  const out = mkdtempSync(resolve(tmpdir(), 'founder-gate-target-'))
  try {
    writeFileSync(resolve(out, 'package.json'), '{"name":"@x/tsconfig"}\n')
    writeFileSync(resolve(out, 'tsconfig.node.json'), '{"compilerOptions":{"useDefineForClassFields":false}}\n')
    mkdirSync(resolve(dir, 'node_modules/@x'), { recursive: true })
    symlinkSync(out, resolve(dir, 'node_modules/@x/tsconfig'))
    writeFileSync(resolve(dir, 'tsconfig.node.json'), '{"extends":"@x/tsconfig/tsconfig.node.json"}\n')
    assertDisabled(dir, /^node_modules\/@x\/tsconfig: symbolic link$/)
  } finally { rmSync(out, { recursive: true, force: true }) }
}))
test('fail closed — a dangling symlink (an outside-src input pointing nowhere) is not taken for a deleted input', () => withSandbox((dir) => {
  rmSync(resolve(dir, 'docs/LEAD-GUIDE.md'))
  symlinkSync('/nonexistent/founder-gate-target', resolve(dir, 'docs/LEAD-GUIDE.md'))
  assertDisabled(dir, /^docs\/LEAD-GUIDE\.md: symbolic link$/)
}))
// 506: every git checkout has the tracked root alias CLAUDE.md → AGENTS.md, and the tsconfig walk took it for a
// symlinked input: the cache was off in every worker tree. That one alias is a file; any other shape of it is not.
const withAlias = (fn) => withSandbox((dir) => { writeFileSync(resolve(dir, 'AGENTS.md'), '# handbook\n'); fn(dir) })
test('506: the root CLAUDE.md → AGENTS.md alias leaves the cache on, and AGENTS.md stays out of the fingerprint', () => withAlias((dir) => {
  symlinkSync('AGENTS.md', resolve(dir, 'CLAUDE.md'))
  assert.deepEqual(reasonsOf(dir), [])
  assert.equal(movesOn(dir, 'AGENTS.md', '# edited\n'), false, 'the handbook is not a gate input')
}))
const ALIAS_LOOKALIKES = [
  ['an absolute target', (dir, out) => symlinkSync(out, resolve(dir, 'CLAUDE.md')), 'CLAUDE.md'],
  ['the target spelled ./AGENTS.md', (dir) => symlinkSync('./AGENTS.md', resolve(dir, 'CLAUDE.md')), 'CLAUDE.md'],
  ['another root file as the target', (dir) => { writeFileSync(resolve(dir, 'PLAN.md'), '# plan\n'); symlinkSync('PLAN.md', resolve(dir, 'CLAUDE.md')) }, 'CLAUDE.md'],
  ['no AGENTS.md (dangling)', (dir) => { rmSync(resolve(dir, 'AGENTS.md')); symlinkSync('AGENTS.md', resolve(dir, 'CLAUDE.md')) }, 'CLAUDE.md'],
  ['AGENTS.md itself a link (a chain)', (dir, out) => { rmSync(resolve(dir, 'AGENTS.md')); symlinkSync(out, resolve(dir, 'AGENTS.md')); symlinkSync('AGENTS.md', resolve(dir, 'CLAUDE.md')) }, 'CLAUDE.md'],
  ['the same alias below the root', (dir) => { writeFileSync(resolve(dir, 'src/AGENTS.md'), '# x\n'); symlinkSync('AGENTS.md', resolve(dir, 'src/CLAUDE.md')) }, 'src/CLAUDE.md'],
]
for (const [name, make, at] of ALIAS_LOOKALIKES) {
  test(`506: fail closed — CLAUDE.md alias lookalike: ${name} → cache disabled, with its path`, () => withAlias((dir) => {
    const t = outsideTarget('# elsewhere\n')
    try {
      make(dir, t.path)
      assertDisabled(dir, new RegExp(`^${at.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: symbolic link$`))
    } finally { rmSync(t.dir, { recursive: true, force: true }) }
  }))
}
// Windows has no Unix FIFO/mkfifo fixture.
test('fail closed — a FIFO in src disables the cache (and is never opened: reading one would hang the build)', { skip: process.platform === 'win32' }, () => withSandbox((dir) => {
  execFileSync('/usr/bin/mkfifo', [resolve(dir, 'src/zz.fifo')], { env: hermeticEnv(process.env) })
  assertDisabled(dir, /^src\/zz\.fifo: FIFO$/)
}))
test('fail closed — a unix socket in src disables the cache', async () => {
  const dir = sandbox()
  const server = createServer()
  try {
    await new Promise((ok, fail) => { server.once('error', fail); server.listen(resolve(dir, 'src/zz.sock'), ok) })
    assertDisabled(dir, /^src\/zz\.sock: socket$/)
  } finally {
    await new Promise((ok) => server.close(ok))
    rmSync(dir, { recursive: true, force: true })
  }
})
test('fail closed — a device: entryKind names it (no device node can be made without root, so /dev/null stands in)', () => {
  assert.deepEqual(gate.entryKind('/dev/null'), { problem: 'device' })
  assert.deepEqual(gate.entryKind(HERE), { kind: 'dir' })
  assert.deepEqual(gate.entryKind(resolve(HERE, 'founder-gate.mjs')), { kind: 'file' })
})
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0
test('fail closed — an unreadable file in src, an unreadable tsconfig, an unreadable directory, and a stat error', { skip: asRoot && 'root reads everything' }, () => withSandbox((dir) => {
  const locked = []
  const lock = (rel, mode) => { chmodSync(resolve(dir, rel), mode); locked.push(rel) }
  try {
    lock('src/a.ts', 0o000)
    assertDisabled(dir, /^src\/a\.ts: cannot read \(EACCES\)$/)
    lock('tsconfig.web.json', 0o000)
    assertDisabled(dir, /^tsconfig\.web\.json: cannot read \(EACCES\)$/)
    assert.ok(!reasonsOf(dir).some((r) => /tsconfig\.web\.json: not strict JSON/.test(r)), 'a read error is named as one, not as a JSON form')
    mkdirSync(resolve(dir, 'src/noread'))
    writeFileSync(resolve(dir, 'src/noread/x.ts'), 'export {}\n')
    lock('src/noread', 0o000)
    assertDisabled(dir, /^src\/noread: cannot read directory \(EACCES\)$/)
    // Listable but not searchable: readdir works, lstat of each entry fails.
    mkdirSync(resolve(dir, 'src/nosearch'))
    writeFileSync(resolve(dir, 'src/nosearch/y.ts'), 'export {}\n')
    lock('src/nosearch', 0o600)
    assertDisabled(dir, /^src\/nosearch\/y\.ts: cannot stat \(EACCES\)$/)
  } finally { for (const rel of locked) chmodSync(resolve(dir, rel), 0o755) }
}))
test('fail closed — a required input that is missing (package-lock.json) disables the cache instead of crashing the build', () => withSandbox((dir) => {
  rmSync(resolve(dir, 'package-lock.json'))
  assertDisabled(dir, /^package-lock\.json: cannot stat \(ENOENT\)$/)
}))

test('runGate: cache disabled → no skip even with a matching pass record, the reason is printed, nothing is recorded', () => {
  const h = harness({ stored: record, runs: [suite('all-green', 0)] })
  assert.equal(runGate({ ...h.deps, cacheDisabled: ['tsconfig.json: not strict JSON'] }).outcome, 'green')
  assert.deepEqual(h.calls, [{ mode: 'full' }], 'the full suite ran despite the matching record')
  assert.ok(h.lines.some((l) => /tests: cache disabled — tsconfig\.json: not strict JSON — running the full suite/.test(l)), h.lines.join('\n'))
  assert.ok(!h.lines.some((l) => /tests: skipped/.test(l)))
  assert.deepEqual(h.written, [], 'no pass record under a fingerprint that may miss an input')
})
test('runGate: cache disabled does not touch the timeout retry, and still records nothing', () => {
  const h = harness({ runs: [suite('timeouts-only', 1), suite('retry-green', 0)] })
  assert.equal(runGate({ ...h.deps, cacheDisabled: ['x'] }).outcome, 'green-after-retry')
  assert.equal(h.calls.length, 2)
  assert.deepEqual(h.written, [])
})
test('treeFingerprint: every other measured outside-src input moves it, a new mcp-server file moves it, and a deleted one moves it', () => withSandbox((dir) => {
  for (const file of Object.keys(OUTSIDE)) assert.ok(movesOn(dir, file, 'changed\n'), `${file} change must move the fingerprint`)
  const base = treeFingerprint(dir)
  writeFileSync(resolve(dir, 'mcp-server/new.ts'), 'export {}\n')
  assert.notEqual(treeFingerprint(dir), base, 'new mcp-server file')
  rmSync(resolve(dir, 'mcp-server/new.ts'))
  rmSync(resolve(dir, 'docs/LEAD-GUIDE.md'))
  assert.notEqual(treeFingerprint(dir), base, 'a test asserts docs/LEAD-GUIDE.md exists: deleting it must move the fingerprint')
}))
test('treeFingerprint: root config the toolchain reads moves it — postcss, tailwind, electron-vite, and a new vite/playwright config or .env picked up by rule', () => withSandbox((dir) => {
  for (const file of Object.keys(ROOT_CONFIGS)) assert.ok(movesOn(dir, file, '// changed\n'), `${file} change must move the fingerprint`)
  for (const file of ['vite.config.ts', 'playwright.config.ts', 'vitest.workspace.config.mjs', '.env', '.env.test', '.postcssrc.json', '.browserslistrc']) {
    const base = treeFingerprint(dir)
    writeFileSync(resolve(dir, file), 'x\n')
    assert.notEqual(treeFingerprint(dir), base, `a new root ${file} is picked up without editing a list`)
    rmSync(resolve(dir, file))
    assert.equal(treeFingerprint(dir), base)
  }
}))
test('treeFingerprint: package.json moves it on anything but the version the build rewrites', () => withSandbox((dir) => {
  assert.ok(movesOn(dir, 'package.json', PACKAGE_JSON.replace('vitest run', 'vitest run --coverage')), 'a script')
  assert.ok(movesOn(dir, 'package.json', PACKAGE_JSON.replace('"scripts"', '"dependencies": { "tailwindcss": "^3" },\n  "scripts"')), 'a dependency')
  assert.ok(movesOn(dir, 'package.json', PACKAGE_JSON.replace('"name": "fake",\n  ', '')), 'a removed field')
  for (const v of ['1.0.0-founder.8', '1.0.0-founder.203', '2.0.0']) {
    assert.equal(movesOn(dir, 'package.json', PACKAGE_JSON.replace('1.0.0-founder.7', v)), false, `version ${v} alone must not move it`)
  }
  assert.deepEqual(gate.gateFingerprint(dir).cacheDisabled, [])
}))
const PKG_FAIL_CLOSED = [
  ['package.json not strict JSON', '{\n  // comment\n  "version": "1.0.0"\n}\n', /^package\.json: not strict JSON$/],
  ['a nested "version" before the top-level one (the build\'s blanking would hit the wrong field)', '{"engines":{"version":"x"},"version":"1.0.0"}\n', /^package\.json: the first "version" match is not the top-level version field$/],
  ['no top-level version but a nested one', '{"engines":{"version":"x"}}\n', /^package\.json: the first "version" match is not the top-level version field$/],
  ['package.json missing', null, /^package\.json: cannot stat \(ENOENT\)$/],
]
for (const [name, content, reason] of PKG_FAIL_CLOSED) {
  test(`fail closed — ${name} → cache disabled, with the reason`, () => withSandbox((dir) => {
    if (content === null) rmSync(resolve(dir, 'package.json'))
    else writeFileSync(resolve(dir, 'package.json'), content)
    assertDisabled(dir, reason)
  }))
}
test('packageJsonForFingerprint: blanks exactly the top-level version, the way founder-build.mjs rewrites it', () => {
  assert.equal(gate.packageJsonForFingerprint('{\n  "name": "a",\n  "version": "1.2.3-founder.9"\n}\n').text, '{\n  "name": "a",\n  "version": ""\n}\n')
  assert.equal(gate.packageJsonForFingerprint('{"name":"a"}').text, '{"name":"a"}', 'no version: unchanged')
})
test('treeFingerprint: files the suite does not read leave it alone', () => withSandbox((dir) => {
  for (const file of ['docs/OTHER.md', 'scripts/other.mjs', 'resources/icon.png']) assert.equal(movesOn(dir, file, 'changed\n'), false, file)
}))

// --- the connection: every outside-src file a test names is fingerprinted --------
// A list of inputs with nothing checking it rots the day a test reads a new file.
// This scans the real tree's tests for string literals naming a file at the tree
// root (outside src/) and fails unless the fingerprint covers it or the test is
// exempt here with the reason it reads nothing.
const TREE = process.env.FOUNDER_GATE_TREE ?? resolve(HERE, '..')
const EXEMPT = {
  'src/main/services/lane-copy/plan.test.ts': 'pure planner: top-level names are strings in a fake readdir listing',
  'src/main/services/lane-copy/routes.test.ts': "'package.json' is a string in a fake copy result",
  'src/main/services/lanes/routes-482.test.ts': 'STATUS.md is a docs argument passed to a fake delivery service, never read',
  'src/main/services/perma-agents/secretary.667.test.ts': 'STATUS.md and docs/INDEX.md are words the rendered Secretary brief must contain, never read',
  'src/main/services/project-scanner.test.ts': 'package.json is written into a mkdtemp project',
}
function testFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = resolve(dir, e.name)
    return e.isDirectory() ? testFiles(p) : /\.test\.tsx?$/.test(e.name) ? [p] : []
  })
}
// 506: a git checkout's root also has entries no release tree carries: git's own, and the project's notes. The gate
// runs in release trees, so no gated test can read them, and the tests that name them name fixtures or labels
// (runner.test.ts writes README.md into a temp repo, provision.test.ts CLAUDE.md into a temp home, the judge tests
// label a card PLAN.md, HomeActivityMap.test.tsx presses an 'Auto' button). Left out of the scan only in a checkout (a
// `.git` at the root); a release tree is scanned whole, as before. A name here must never be a gate input (checked).
const CHECKOUT_ONLY = {
  '.git': 'git metadata: a folder in the main checkout, a FILE in a worktree',
  '.gitignore': 'git metadata',
  'AGENTS.md': 'the agent handbook',
  'CLAUDE.md': 'the agent handbook, as a link to AGENTS.md',
  'README.md': 'project notes',
  'PLAN.md': 'project notes',
  'Auto': 'an empty file tracked at the root since 7d1542be',
}
function outsideSrcFilesNamedByTests(tree) {
  const checkout = existsSync(resolve(tree, '.git'))
  const tops = readdirSync(tree).filter((n) => !['src', 'node_modules', 'dist', 'dist-pack', '.gate-pass'].includes(n) && !(checkout && CHECKOUT_ONLY[n]))
  const alt = tops.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  const literal = new RegExp(`['"\`](?:\\.\\.\\/)*((?:${alt})(?:\\/[^'"\`\\s$]*)?)['"\`]`, 'g')
  const hits = []
  for (const file of testFiles(resolve(tree, 'src'))) {
    const rel = relative(tree, file)
    for (const m of readFileSync(file, 'utf8').matchAll(literal)) {
      const target = ['', '.ts', '.mjs', '.js'].map((ext) => m[1] + ext).find((p) => existsSync(resolve(tree, p)) && statSync(resolve(tree, p)).isFile())
      if (target) hits.push({ test: rel, path: target })
    }
  }
  return hits
}
test('every file outside src/ that a test names is in the fingerprint (or the test is exempt with a reason)', { skip: !existsSync(resolve(TREE, 'src/main')) && 'no app tree here' }, () => {
  const hits = outsideSrcFilesNamedByTests(TREE)
  const named = new Set(hits.map((h) => h.path))
  // The scanner must see the reads that motivated this, or it proves nothing.
  // The graph file is absent from the public source snapshot (.hormesis/graphs is left out there).
  const known = ['mcp-server/server.ts', 'scripts/patch-node-pty.mjs', 'resources/skill/SKILL.md', '.hormesis/graphs/home-operations-console.json'].filter((p) => !p.startsWith('.hormesis/') || existsSync(resolve(TREE, p)))
  for (const k of known) assert.ok(named.has(k), `scanner sees ${k}`)
  const covered = new Set(gate.fingerprintPaths(TREE))
  const gaps = hits.filter((h) => !EXEMPT[h.test] && !covered.has(h.path)).map((h) => `${h.test} names ${h.path}`)
  assert.deepEqual(gaps, [], 'outside-src inputs missing from the fingerprint')
  assert.deepEqual(Object.keys(CHECKOUT_ONLY).filter((n) => covered.has(n)), [], 'a checkout-only name became a gate input: scan it again')
})

// The scan above sees only what TESTS name. The toolchain reads config no test
// names: vite 8/rolldown's TS/JSX transform reads tsconfig natively, outside JS
// fs, so neither a literal scan nor an fs trace sees it (verifier E). The gate
// fails closed on any tsconfig form it does not fully resolve (verifier D, 201);
// this guard, on the real tree, walks for tsconfig*.json on its own and checks
// (1) every one is fingerprinted and (2) the resolver disabled nothing, i.e. the
// cache is actually usable on the tree we ship.
function tsconfigsOnDisk(tree, dir = '') {
  return readdirSync(resolve(tree, dir || '.'), { withFileTypes: true }).flatMap((e) => {
    const rel = dir ? `${dir}/${e.name}` : e.name
    if (e.isDirectory()) return ['node_modules', 'dist', 'dist-pack', '.git', '.gate-pass'].includes(e.name) ? [] : tsconfigsOnDisk(tree, rel)
    return /^tsconfig.*\.json$/.test(e.name) ? [rel] : []
  })
}
test('every tsconfig in the tree is fingerprinted, and the real tree resolves fully (cache not disabled)', { skip: !existsSync(resolve(TREE, 'src/main')) && 'no app tree here' }, () => {
  const onDisk = tsconfigsOnDisk(TREE)
  assert.ok(['tsconfig.json', 'tsconfig.node.json', 'tsconfig.web.json', 'mcp-server/tsconfig.json'].every((n) => onDisk.includes(n)), `sees the tree's tsconfigs: ${onDisk}`)
  const { cacheDisabled } = gate.gateFingerprint(TREE)
  assert.deepEqual(cacheDisabled, [], 'the shipped tree must not disable its own cache')
  const covered = new Set(gate.fingerprintPaths(TREE))
  assert.deepEqual(onDisk.filter((p) => !covered.has(p)), [], 'tsconfigs missing from the fingerprint')
  assert.ok([...covered].some((p) => p.startsWith('node_modules/@electron-toolkit/tsconfig/')), 'the extended package tsconfigs are hashed')
  const rootConfigs = readdirSync(TREE).filter((n) => /\.config\.[cm]?[jt]s$/.test(n) || n === 'package.json' || n === 'package-lock.json')
  assert.ok(['electron.vite.config.ts', 'postcss.config.js', 'tailwind.config.js', 'vitest.config.ts', 'package.json'].every((n) => rootConfigs.includes(n)), `sees the tree's root configs: ${rootConfigs}`)
  assert.deepEqual(rootConfigs.filter((p) => !covered.has(p)), [], 'root configs missing from the fingerprint')
})
