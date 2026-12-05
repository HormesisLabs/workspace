// The real founder-build.mjs in a throwaway tree, with npm/npx shims: proves the
// gate is wired in, and that the licensing/agentGraphs/version revert holds on
// every gate path (skip, green, retry-green, retry-red, mixed-red).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, chmodSync, existsSync, readdirSync, realpathSync, rmSync, symlinkSync, cpSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { hermeticEnv } from './hermetic-env.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIX = resolve(HERE, '__fixtures__/founder-gate')
const FLAGS = "export const FLAGS = {\n  licensing: true,\n  agentGraphs: false,\n  founderTools: false,\n}\n"
const PKG = '{\n  "name": "fake",\n  "version": "1.0.0"\n}\n'

// npm: `run …` succeeds; `test …` logs its args + the flags it saw, writes the next queued
// fixture to --outputFile.json with /repo → this tree, exits by the fixture's success.
const NPM = `#!/usr/bin/env node
const fs = require('fs'), path = require('path')
const args = process.argv.slice(2), root = process.cwd()
if (args[0] !== 'test') process.exit(0)
const state = path.join(root, '.fake-npm-count')
const n = fs.existsSync(state) ? Number(fs.readFileSync(state, 'utf8')) : 0
fs.writeFileSync(state, String(n + 1))
const flags = fs.readFileSync(path.join(root, 'src/shared/feature-flags.ts'), 'utf8')
fs.appendFileSync(path.join(root, '.fake-calls'), JSON.stringify({ args, licensingOff: /licensing: false/.test(flags), officialMarksOn: /officialProviderMarks: true/.test(flags), routeVars: Object.keys(process.env).filter(k => k.startsWith('HORMESIS_') || k === 'CLAUDE_CONFIG_DIR' || k === 'CODEX_HOME').sort() }) + '\\n')
const name = (process.env.FAKE_REPORTS || '').split(',')[n]
if (!name) { console.error('fake npm: no report queued for run ' + (n + 1)); process.exit(99) }
const text = fs.readFileSync(path.join(process.env.FAKE_FIX, name + '.json'), 'utf8').replaceAll('/repo', root)
const out = args.find(a => a.startsWith('--outputFile.json='))
if (out) fs.writeFileSync(out.slice('--outputFile.json='.length), text)
// What scripts/founder-gate-reporter.mjs would have written for this run.
if (process.env.FOUNDER_GATE_RUN_FILE && args.some(a => a.endsWith('founder-gate-reporter.mjs'))) {
  fs.writeFileSync(process.env.FOUNDER_GATE_RUN_FILE, fs.readFileSync(path.join(process.env.FAKE_FIX, name + '.run.json'), 'utf8').replaceAll('/repo', root))
}
process.exit(JSON.parse(text).success ? 0 : 1)
`
// npx: electron-vite is where this test stops the build (exit 42): past the gate, before packaging.
const NPX = `#!/usr/bin/env node
const fs = require('fs'), path = require('path')
fs.appendFileSync(path.join(process.cwd(), '.fake-calls'), JSON.stringify({ npx: process.argv.slice(2) }) + '\\n')
if (process.argv[2] === 'electron-vite') { console.error('FAKE-STOP after gate'); process.exit(42) }
process.exit(0)
`

function tree() {
  const root = realpathSync(mkdtempSync(resolve(tmpdir(), 'founder-build-gate-')))
  mkdirSync(resolve(root, 'scripts'))
  mkdirSync(resolve(root, 'bin'))
  mkdirSync(resolve(root, 'src/shared'), { recursive: true })
  for (const f of ['founder-build.mjs', 'founder-gate.mjs', 'founder-gate-diff.mjs', 'founder-gate-reporter.mjs', 'founder-signing.mjs', 'hermetic-env.mjs', 'public-release.mjs', 'disk-floor.mjs']) copyFileSync(resolve(HERE, f), resolve(root, 'scripts', f))
  writeFileSync(resolve(root, 'src/shared/feature-flags.ts'), FLAGS)
  writeFileSync(resolve(root, 'package.json'), PKG)
  writeFileSync(resolve(root, 'package-lock.json'), '{}\n')
  writeFileSync(resolve(root, 'vitest.config.ts'), 'export default {}\n')
  writeFileSync(resolve(root, 'bin/npm'), NPM)
  writeFileSync(resolve(root, 'bin/npx'), NPX)
  chmodSync(resolve(root, 'bin/npm'), 0o755)
  chmodSync(resolve(root, 'bin/npx'), 0o755)
  // Source fixtures exist in both release trees; assert.test.ts is deliberately new in the candidate.
  for (const name of ['slow', 'pass']) writeFileSync(resolve(root, `src/${name}.test.ts`), 'export {}\n')
  const previous = resolve(root, 'previous-release')
  mkdirSync(previous)
  for (const name of ['src', 'package.json', 'package-lock.json', 'vitest.config.ts']) cpSync(resolve(root, name), resolve(previous, name), { recursive: true })
  writeFileSync(resolve(root, 'src/assert.test.ts'), 'export {}\n')
  // Only the parser package is linked in this tiny fixture. The node_modules directory
  // remains plain so the real gate fingerprint does not (correctly) disable its cache.
  mkdirSync(resolve(root, 'node_modules'))
  symlinkSync(resolve(HERE, '../node_modules/typescript'), resolve(root, 'node_modules/typescript'))
  return root
}

function build(root, reports, n = '195', parentEnv = {}) {
  for (const f of ['.fake-calls', '.fake-npm-count']) rmSync(resolve(root, f), { force: true })
  const r = spawnSync(process.execPath, ['scripts/founder-build.mjs', n, '--graphs', '--no-mount', '--unsigned', '--previous-release', resolve(root, 'previous-release')], {
    cwd: root, encoding: 'utf8',
    env: { ...hermeticEnv(process.env), ...parentEnv, PATH: `${resolve(root, 'bin')}:${process.env.PATH}`, FAKE_REPORTS: reports.join(','), FAKE_FIX: parentEnv.FAKE_FIX ?? FIX },
  })
  const calls = existsSync(resolve(root, '.fake-calls')) ? readFileSync(resolve(root, '.fake-calls'), 'utf8').trim().split('\n').map(l => JSON.parse(l)) : []
  const records = existsSync(resolve(root, '.gate-pass')) ? readdirSync(resolve(root, '.gate-pass')) : []
  return { out: r.stdout + r.stderr, status: r.status, tests: calls.filter(c => c.args), reachedPackaging: calls.some(c => c.npx?.[0] === 'electron-vite'), records }
}

function assertReverted(root) {
  assert.equal(readFileSync(resolve(root, 'src/shared/feature-flags.ts'), 'utf8'), FLAGS, 'feature flags restored')
  assert.equal(readFileSync(resolve(root, 'package.json'), 'utf8'), PKG, 'version restored')
}

test('green full run → recorded; rebuild of the same tree → skipped; a src edit → full run again; reverted every time', () => {
  const root = tree()
  try {
    const first = build(root, ['all-green'])
    assert.equal(first.tests.length, 1)
    assert.ok(first.tests[0].licensingOff, 'suite ran on the patched flags')
    assert.ok(first.tests[0].args.includes('--maxWorkers=2') && first.tests[0].args.includes('--reporter=json'))
    assert.match(first.out, /load average: [\d.]+ [\d.]+ [\d.]+/)
    assert.ok(first.reachedPackaging, first.out)
    assert.equal(first.records.length, 1)
    assertReverted(root)

    const second = build(root, [])
    assert.equal(second.tests.length, 0, 'no suite run on a matching fingerprint')
    assert.match(second.out, new RegExp(`tests: skipped — fingerprint ${first.records[0].replace('.json', '')} passed full suite at \\S+`))
    assert.ok(second.reachedPackaging)
    assertReverted(root)

    writeFileSync(resolve(root, 'src/shared/extra.ts'), 'export const x = 1\n')
    const third = build(root, ['all-green'])
    assert.equal(third.tests.length, 1, 'fingerprint moved → full run')
    assert.equal(third.records.length, 2)
    assertReverted(root)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('a tsconfig the gate cannot fully resolve (JSONC) → cache disabled: full run despite a matching pass record, reason printed, record untouched, reverted', async () => {
  const root = tree()
  try {
    writeFileSync(resolve(root, 'tsconfig.json'), '{\n  // JSONC: tsc accepts it, the gate does not resolve it\n  "extends": "./base.json"\n}\n')
    writeFileSync(resolve(root, 'base.json'), '{}\n')
    // A green record for exactly the fingerprint this build will compute (flags patched as the build patches them).
    const flagsPath = resolve(root, 'src/shared/feature-flags.ts')
    writeFileSync(flagsPath, FLAGS.replace('licensing: true', 'licensing: false').replace('agentGraphs: false', 'agentGraphs: true').replace('founderTools: false', 'founderTools: true'))
    const { gateFingerprint } = await import(resolve(root, 'scripts/founder-gate.mjs'))
    const fp = gateFingerprint(root)
    writeFileSync(flagsPath, FLAGS)
    assert.ok(fp.cacheDisabled.length > 0)
    mkdirSync(resolve(root, '.gate-pass'))
    const planted = JSON.stringify({ fingerprint: fp.fingerprint, result: 'green', at: '2026-09-01T00:00:00.000Z' }) + '\n'
    writeFileSync(resolve(root, '.gate-pass', `${fp.fingerprint}.json`), planted)

    const r = build(root, ['all-green'])
    assert.ok(r.out.includes(`(fingerprint ${fp.fingerprint})`), 'the build computed exactly the planted record\'s fingerprint')
    assert.equal(r.tests.length, 1, 'the full suite ran despite the matching record')
    assert.match(r.out, /tests: cache disabled — tsconfig\.json: not strict JSON.*running the full suite/)
    assert.doesNotMatch(r.out, /tests: skipped/)
    assert.equal(readFileSync(resolve(root, '.gate-pass', `${fp.fingerprint}.json`), 'utf8'), planted, 'no record written or refreshed')
    assert.ok(r.reachedPackaging)
    assertReverted(root)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('a symlinked test file (verifier E, 202) → cache disabled on every build: full run each time, its path printed, no record written, reverted', () => {
  const root = tree()
  const out = mkdtempSync(resolve(tmpdir(), 'founder-build-gate-target-'))
  try {
    writeFileSync(resolve(out, 'x.test.ts'), 'it("x", () => {})\n')
    symlinkSync(resolve(out, 'x.test.ts'), resolve(root, 'src/shared/zz-link.test.ts'))
    for (const round of [1, 2]) {
      const r = build(root, ['all-green'])
      assert.equal(r.tests.length, 1, `build ${round}: the full suite ran`)
      assert.match(r.out, /tests: cache disabled — src\/shared\/zz-link\.test\.ts: symbolic link — running the full suite/)
      assert.doesNotMatch(r.out, /tests: skipped/)
      assert.deepEqual(r.records, [], `build ${round}: no pass record for a fingerprint that cannot see the link's target`)
      assert.ok(r.reachedPackaging)
      assertReverted(root)
      writeFileSync(resolve(out, 'x.test.ts'), 'it("x", () => { throw new Error("now red") })\n')
    }
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(out, { recursive: true, force: true }) }
})

test('root config (PM, 25 Sep): a new founder number (version rewritten) still skips; a postcss/tailwind or package.json change runs the suite again', () => {
  const root = tree()
  try {
    writeFileSync(resolve(root, 'postcss.config.js'), 'export default { plugins: { tailwindcss: {} } }\n')
    writeFileSync(resolve(root, 'tailwind.config.js'), "export default { content: ['./src/**/*.tsx'] }\n")
    const first = build(root, ['all-green'], '195')
    assert.equal(first.tests.length, 1)
    assert.equal(first.records.length, 1)
    const next = build(root, [], '196')
    assert.match(next.out, /founder\.196/)
    assert.equal(next.tests.length, 0, 'the build rewrote version to …-founder.196; the fingerprint blanks it, so the green record still holds')
    assert.match(next.out, /tests: skipped/)
    assertReverted(root)
    for (const [file, content] of [['tailwind.config.js', 'export default { content: [] }\n'], ['postcss.config.js', 'export default { plugins: {} }\n'], ['package.json', PKG.replace('"name": "fake"', '"name": "fake", "description": "changed"')]]) {
      writeFileSync(resolve(root, file), content)
      const r = build(root, ['all-green'], '197')
      assert.equal(r.tests.length, 1, `${file} changed → full run`)
      assert.doesNotMatch(r.out, /tests: skipped/)
      if (file !== 'package.json') assertReverted(root)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('timeouts only → one retry of just those files, slower; passes → green, recorded, packaging continues', () => {
  const root = tree()
  try {
    const r = build(root, ['timeouts-only', 'retry-green'])
    assert.equal(r.tests.length, 2)
    const retry = r.tests[1].args
    for (const a of ['--maxWorkers=1', '--testTimeout=30000', 'src/slow.test.ts']) assert.ok(retry.includes(a), `${a} in ${retry}`)
    assert.ok(!retry.includes('src/pass.test.ts'), 'only the failed file is retried')
    assert.match(r.out, /run 1 \(full\).*all timeouts/)
    assert.match(r.out, /all failed files passed ALONE.*gate green/)
    assert.ok(r.reachedPackaging)
    assert.equal(r.records.length, 1)
    assert.equal(JSON.parse(readFileSync(resolve(root, '.gate-pass', r.records[0]), 'utf8')).outcome, 'green-after-retry')
    assertReverted(root)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

/** 390 r3: what the reporter records for the alone run of src/slow.test.ts, with the test that had timed out taking `ms`. */
const aloneRecord = (ms) => JSON.stringify({ reason: 'passed', unhandledErrors: [], failureEvidence: { version: 1, files: [{ file: '/repo/src/slow.test.ts', state: 'passed', durationMs: ms + 3, errors: [], suites: [], tests: [
  { name: 'slow under load', state: 'passed', durationMs: ms, errors: [] }, { name: 'fast neighbour', state: 'passed', durationMs: 0, errors: [] },
] }] } }) + '\n'

test('390: timeouts only in a file the lane CHANGED → re-verified alone, once; passes within its ORIGINAL limit → green-after-verify, recorded, packaging continues; slower, still timing out or unproven → red', () => {
  const root = tree()
  // The full run timed out on a 150 ms limit (timeouts-only). Alone, the same test: 40 ms (a flake) or 403 ms (too slow).
  const fix = mkdtempSync(resolve(tmpdir(), 'founder-gate-fix-'))
  try {
    cpSync(FIX, fix, { recursive: true })
    for (const [name, ms] of [['alone-quick', 40], ['alone-slow', 403]]) {
      copyFileSync(resolve(FIX, 'retry-green.json'), resolve(fix, `${name}.json`))
      writeFileSync(resolve(fix, `${name}.run.json`), aloneRecord(ms))
    }
    const env = { FAKE_FIX: fix }
    // The candidate's slow.test.ts differs from the previous release: no forgiveness (347b), re-verification instead.
    writeFileSync(resolve(root, 'src/slow.test.ts'), 'export const changed = true\n')
    const r = build(root, ['timeouts-only', 'alone-quick'], '195', env)
    assert.equal(r.tests.length, 2, r.out)
    const again = r.tests[1].args
    for (const a of ['--maxWorkers=1', '--testTimeout=30000', 'src/slow.test.ts']) assert.ok(again.includes(a), `${a} in ${again}`)
    assert.ok(!again.includes('src/pass.test.ts'), 'only the failed file is rerun')
    assert.match(r.out, /src\/slow\.test\.ts cannot be forgiven — changed test: src\/slow\.test\.ts; timeouts only, so it is RE-VERIFIED alone, once/)
    assert.match(r.out, /RE-VERIFY ALONE src\/slow\.test\.ts attempt 1\/1/)
    assert.match(r.out, /src\/slow\.test\.ts within its original limits alone: slow under load 40\/150 ms/)
    assert.match(r.out, /re-verified ALONE on this tree: src\/slow\.test\.ts; gate green/)
    assert.ok(r.reachedPackaging, r.out)
    assert.equal(r.records.length, 1)
    const record = JSON.parse(readFileSync(resolve(root, '.gate-pass', r.records[0]), 'utf8'))
    assert.equal(record.outcome, 'green-after-verify')
    assert.equal(record.retryPolicy, 390.2)
    assert.deepEqual(record.runs.map(x => [x.mode, x.file ?? null, x.verify ?? false, x.result]), [['full', null, false, 'red'], ['retry', 'src/slow.test.ts', true, 'green']])
    // Both durations and both limits are on record.
    assert.deepEqual(record.runs[1].budget, { retryLimitMs: 30000, tests: [{ test: 'slow under load', limitMs: 150, fullMs: 165, aloneMs: 40, within: true }], hooks: [] })
    assertReverted(root)
    // The same tree again: skipped on the record, its alone run shown.
    const cached = build(root, [])
    assert.equal(cached.tests.length, 0, cached.out)
    assert.match(cached.out, /CACHED RE-VERIFIED ALONE src\/slow\.test\.ts attempt 1\/1: green/)
    // r3: it passes alone, but only under the 30 s re-verify limit (403 ms against its own 150 ms): a real slowdown. Red.
    rmSync(resolve(root, '.gate-pass'), { recursive: true, force: true })
    const slow = build(root, ['timeouts-only', 'alone-slow', 'alone-quick'], '195', env)
    assert.equal(slow.tests.length, 2, slow.out)
    assert.equal(slow.reachedPackaging, false)
    assert.match(slow.out, /RED: passed alone only under the 30000 ms re-verify limit, not within the original one: slow under load: 403 ms alone, over its original 150 ms limit/)
    assert.match(slow.out, /src\/slow\.test\.ts: failed its alone re-verification/)
    assert.equal(slow.records.length, 0)
    // r3: a pass alone with no timing record (the stock retry-green fixture has none) proves nothing about the limit. Red.
    const untimed = build(root, ['timeouts-only', 'retry-green'], '195', env)
    assert.equal(untimed.tests.length, 2, untimed.out)
    assert.equal(untimed.reachedPackaging, false)
    assert.match(untimed.out, /RED: the alone run left no timing record for this file/)
    assert.equal(untimed.records.length, 0)
    // A real failure: it times out alone as well. One alone run, no second, build stops before packaging, no record.
    const red = build(root, ['timeouts-only', 'timeouts-only', 'alone-quick'], '195', env)
    assert.equal(red.tests.length, 2, red.out)
    assert.equal(red.reachedPackaging, false)
    assert.match(red.out, /src\/slow\.test\.ts: failed its alone re-verification/)
    assert.equal(red.records.length, 0)
    assertReverted(root)
    // r2: the same timeouts with no failure record from the reporter (the JSON report alone cannot rule out a
    // failure it drops): no alone run at all, red.
    writeFileSync(resolve(fix, 'timeouts-only.run.json'), '{"reason":"failed","unhandledErrors":[]}\n')
    const bare = build(root, ['timeouts-only', 'alone-quick'], '195', env)
    assert.equal(bare.tests.length, 1, bare.out)
    assert.equal(bare.reachedPackaging, false)
    assert.match(bare.out, /src\/slow\.test\.ts STAYS RED — changed test: src\/slow\.test\.ts; no flake forgiveness, and no re-verification: the run left no structured failure record/)
    assert.equal(bare.records.length, 0)
    assertReverted(root)
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(fix, { recursive: true, force: true }) }
})

test('timeouts only, both retries still time out → build fails before packaging, nothing recorded, reverted', () => {
  const root = tree()
  try {
    const r = build(root, ['timeouts-only', 'retry-still-timing-out', 'retry-still-timing-out'])
    assert.notEqual(r.status, 0)
    assert.equal(r.tests.length, 3)
    assert.match(r.out, /test gate red/)
    assert.equal(r.reachedPackaging, false)
    assert.deepEqual(r.records, [])
    assertReverted(root)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('timeout + unhandled error elsewhere (verifier D case b) → build fails at once, no retry, nothing recorded, reverted', () => {
  const root = tree()
  try {
    const r = build(root, ['timeout-and-unhandled-error', 'retry-green'])
    assert.notEqual(r.status, 0)
    assert.equal(r.tests.length, 1, 'no retry')
    assert.ok(r.tests[0].args.some(a => a.endsWith('founder-gate-reporter.mjs')), 'the unhandled-error reporter is on the run')
    assert.match(r.out, /test gate red.*unhandled.*REAL BUG: unhandled error/s)
    assert.equal(r.reachedPackaging, false)
    assert.deepEqual(r.records, [])
    assertReverted(root)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('timeout + assertion failure → build fails at once, no retry, nothing recorded, reverted', () => {
  const root = tree()
  try {
    const r = build(root, ['mixed', 'retry-green'])
    assert.notEqual(r.status, 0)
    assert.equal(r.tests.length, 1, 'no retry')
    assert.match(r.out, /test gate red.*src\/assert\.test\.ts/s)
    assert.equal(r.reachedPackaging, false)
    assert.deepEqual(r.records, [])
    assertReverted(root)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('212: a build started from a Workspace pane runs its suite (and the retry) without the pane route — no HORMESIS_*, CLAUDE_CONFIG_DIR or CODEX_HOME', () => {
  const root = tree()
  try {
    const pane = { HORMESIS_API_PORT: '7020', HORMESIS_API_KEY_PATH: '/live/api-key', HORMESIS_PANE_ID: 'pty-live', HORMESIS_TERM_THEME: 'dark', CLAUDE_CONFIG_DIR: '/live/claude', CODEX_HOME: '/live/codex' }
    const r = build(root, ['timeouts-only', 'retry-green'], '195', pane)
    assert.equal(r.tests.length, 2, r.out)
    for (const t of r.tests) assert.deepEqual(t.routeVars, [], 'suite saw no pane route')
    assertReverted(root)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

for (const initial of [false, true]) test(`founder marks initially ${initial}: enabled during gate, exact flags restored after green and red`, () => {
  const root = tree()
  const flags = FLAGS.replace('  founderTools:', `  officialProviderMarks: ${initial},\n  founderTools:`)
  try {
    for (const reports of [['all-green'], ['mixed']]) {
      writeFileSync(resolve(root, 'src/shared/feature-flags.ts'), flags)
      // Ensure this run exercises the gate rather than a cached pass.
      rmSync(resolve(root, '.gate-pass'), { recursive: true, force: true })
      const result = build(root, reports)
      assert.equal(result.tests.length, 1, result.out)
      assert.equal(result.tests[0].officialMarksOn, true, 'founder suite sees official marks enabled')
      assert.equal(readFileSync(resolve(root, 'src/shared/feature-flags.ts'), 'utf8'), flags)
      assert.equal(readFileSync(resolve(root, 'package.json'), 'utf8'), PKG)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('347: build records assertion retry evidence and restores flags; previous release is required', () => {
  const root = tree()
  try {
    // Mark the mixed fixture's assertion file as shipped so both failed files qualify.
    copyFileSync(resolve(root, 'src/assert.test.ts'), resolve(root, 'previous-release/src/assert.test.ts'))
    const fixture = JSON.parse(readFileSync(resolve(FIX, 'retry-green.json'), 'utf8'))
    const localFix = resolve(root, 'fixtures')
    mkdirSync(localFix)
    for (const name of readdirSync(FIX)) copyFileSync(resolve(FIX, name), resolve(localFix, name))
    fixture.testResults[0].name = '/repo/src/assert.test.ts'
    writeFileSync(resolve(localFix, 'assert-green.json'), JSON.stringify(fixture))
    copyFileSync(resolve(FIX, 'retry-green.run.json'), resolve(localFix, 'assert-green.run.json'))
    const r = build(root, ['mixed', 'assert-green', 'retry-green'], '195', { FAKE_FIX: localFix })
    assert.ok(r.reachedPackaging, r.out)
    assert.equal(r.tests.length, 3)
    const evidence = JSON.parse(readFileSync(resolve(root, 'dist-pack/Hormesis Workspace-1.0.0-founder.195-test-gate.json'), 'utf8'))
    assert.equal(evidence.outcome, 'green-after-retry')
    assert.deepEqual(evidence.runs.slice(1).map(r => [r.file, r.attempt, r.result]), [['src/assert.test.ts', 1, 'green'], ['src/slow.test.ts', 1, 'green']])
    assert.ok(evidence.runs.every(r => r.load.length === 3))
    assertReverted(root)
    rmSync(resolve(root, 'previous-release'), { recursive: true, force: true })
    rmSync(resolve(root, '.gate-pass'), { recursive: true, force: true })
    const absent = build(root, ['timeouts-only', 'retry-green'])
    assert.equal(absent.reachedPackaging, false)
    assert.equal(absent.tests.length, 1)
    assert.match(absent.out, /release comparison unavailable/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('347: the real build writes every retry into signing JSON, including cache reuse', () => {
  const root = tree()
  try {
    // Packaging/signing are shims; the build, gate, diff and JSON writing are real.
    writeFileSync(resolve(root, 'bin/npx'), '#!/usr/bin/env node\nprocess.exit(0)\n')
    writeFileSync(resolve(root, 'bin/codesign'), '#!/usr/bin/env node\nconsole.error("Identifier=com.hormesislabs.workspace\\nSignature=adhoc")\n')
    chmodSync(resolve(root, 'bin/codesign'), 0o755)
    writeFileSync(resolve(root, 'scripts/public-release.mjs'), 'export function assertAppContent() {}\nexport function assertNoProviderMarks() { return {} }\n')
    writeFileSync(resolve(root, 'scripts/patch-node-pty.mjs'), '')
    writeFileSync(resolve(root, 'scripts/delivery-soak.mjs'), 'process.exit(0)\n')
    writeFileSync(resolve(root, 'scripts/codex-start-check.mjs'), 'process.exit(0)\n')
    const first = build(root, ['timeouts-only', 'retry-still-timing-out', 'retry-green'])
    assert.equal(first.status, 0, first.out)
    const path = resolve(root, 'dist-pack/Hormesis Workspace-1.0.0-founder.195-signing.json')
    const signing = JSON.parse(readFileSync(path, 'utf8'))
    assert.equal(signing.testGate.outcome, 'green-after-retry')
    assert.deepEqual(signing.testGate.runs.slice(1).map(r => [r.file, r.attempt, r.result]), [['src/slow.test.ts', 1, 'red'], ['src/slow.test.ts', 2, 'green']])
    assert.ok(signing.testGate.runs.every(r => r.load.length === 3))
    assertReverted(root)
    const second = build(root, [])
    assert.equal(second.status, 0, second.out)
    const cached = JSON.parse(readFileSync(path, 'utf8'))
    assert.equal(cached.testGate.outcome, 'skipped')
    assert.deepEqual(cached.testGate.runs, signing.testGate.runs)
    assert.match(second.out, /CACHED ALONE.*attempt 2\/2: green/)
    assertReverted(root)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
