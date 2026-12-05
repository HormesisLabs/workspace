// 324: the real founder-build.mjs in a throwaway tree (npm/npx shims as in founder-build.gate.test.mjs, plus a fake
// scripts/delivery-soak.mjs): the delivery soak runs after electron-vite and before electron-builder, gets the short
// scenarios and this tree, and a red soak stops the build before anything is packaged.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, chmodSync, existsSync, realpathSync, rmSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { hermeticEnv } from './hermetic-env.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIX = resolve(HERE, '__fixtures__/founder-gate')
const FLAGS = "export const FLAGS = {\n  licensing: true,\n  agentGraphs: false,\n  founderTools: false,\n  officialProviderMarks: false,\n}\n"

// npm: `test …` answers with the all-green fixture; everything else succeeds.
const NPM = `#!/usr/bin/env node
const fs = require('fs'), path = require('path')
const args = process.argv.slice(2)
if (args[0] !== 'test') process.exit(0)
const text = fs.readFileSync(path.join(process.env.FAKE_FIX, 'all-green.json'), 'utf8').replaceAll('/repo', process.cwd())
const out = args.find(a => a.startsWith('--outputFile.json='))
if (out) fs.writeFileSync(out.slice('--outputFile.json='.length), text)
if (process.env.FOUNDER_GATE_RUN_FILE) fs.copyFileSync(path.join(process.env.FAKE_FIX, 'all-green.run.json'), process.env.FOUNDER_GATE_RUN_FILE)
process.exit(0)
`
// npx: logs every call; electron-builder is where this test stops the build (exit 43): the packaging step.
const NPX = `#!/usr/bin/env node
const fs = require('fs'), path = require('path')
fs.appendFileSync(path.join(process.cwd(), '.fake-calls'), JSON.stringify({ npx: process.argv.slice(2) }) + '\\n')
if (process.argv[2] === 'electron-builder') { console.error('FAKE-STOP at packaging'); process.exit(43) }
process.exit(0)
`
// The soak: logs its argv and the route variables it was handed, exits FAKE_SOAK_EXIT.
const SOAK = `
import { appendFileSync } from 'node:fs'
appendFileSync(process.cwd() + '/.fake-calls', JSON.stringify({ soak: process.argv.slice(2), cwdRoot: process.env.HW_SOAK_CWD_ROOT ?? null, routeVars: Object.keys(process.env).filter(k => k.startsWith('HORMESIS_')).sort() }) + '\\n')
process.exit(Number(process.env.FAKE_SOAK_EXIT || 0))
`

function tree() {
  const root = realpathSync(mkdtempSync(resolve(tmpdir(), 'founder-build-soak-')))
  for (const d of ['scripts', 'bin', 'src/shared', 'src/renderer/assets/provider-marks', 'dist/renderer']) mkdirSync(resolve(root, d), { recursive: true })
  writeFileSync(resolve(root, 'dist/renderer/index.html'), '<!doctype html>\n')
  writeFileSync(resolve(root, 'scripts/patch-node-pty.mjs'), '')
  for (const f of ['founder-build.mjs', 'founder-gate.mjs', 'founder-gate-diff.mjs', 'founder-gate-reporter.mjs', 'founder-signing.mjs', 'hermetic-env.mjs', 'public-release.mjs', 'disk-floor.mjs']) copyFileSync(resolve(HERE, f), resolve(root, 'scripts', f))
  writeFileSync(resolve(root, 'scripts/delivery-soak.mjs'), SOAK)
  // 445 runs the Codex release check right after the soak; a green stand-in (its own tests: codex-start-check.test.mjs).
  writeFileSync(resolve(root, 'scripts/codex-start-check.mjs'), 'process.exit(0)\n')
  writeFileSync(resolve(root, 'src/shared/feature-flags.ts'), FLAGS)
  writeFileSync(resolve(root, 'package.json'), '{\n  "name": "fake",\n  "version": "1.0.0"\n}\n')
  writeFileSync(resolve(root, 'package-lock.json'), '{}\n')
  writeFileSync(resolve(root, 'vitest.config.ts'), 'export default {}\n')
  writeFileSync(resolve(root, 'bin/npm'), NPM)
  writeFileSync(resolve(root, 'bin/npx'), NPX)
  chmodSync(resolve(root, 'bin/npm'), 0o755)
  chmodSync(resolve(root, 'bin/npx'), 0o755)
  return root
}

function build(root, extraArgs = [], env = {}) {
  rmSync(resolve(root, '.fake-calls'), { force: true })
  const r = spawnSync(process.execPath, ['scripts/founder-build.mjs', '301', '--no-mount', '--unsigned', ...extraArgs], {
    cwd: root, encoding: 'utf8',
    env: { ...hermeticEnv(process.env), HORMESIS_API_PORT: '7020', HORMESIS_PANE_ID: 'pane-x', ...env, PATH: `${resolve(root, 'bin')}:${process.env.PATH}`, FAKE_FIX: FIX, HW_BUILD_ALLOW_LOW_DISK: '1' },
  })
  const calls = existsSync(resolve(root, '.fake-calls')) ? readFileSync(resolve(root, '.fake-calls'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
  const order = calls.map((c) => (c.soak ? 'soak' : c.npx?.[0])).filter(Boolean)
  return { out: r.stdout + r.stderr, status: r.status, calls, order }
}

test('green soak: runs once with --short on this tree, after electron-vite, before electron-builder', () => {
  const root = tree()
  try {
    const b = build(root)
    const soak = b.calls.find((c) => c.soak)
    assert.ok(soak, b.out)
    assert.deepEqual(soak.soak.slice(0, 3), ['--short', '--tree', root])
    assert.ok(b.order.indexOf('electron-vite') < b.order.indexOf('soak'), b.order.join(' '))
    assert.ok(b.order.indexOf('soak') < b.order.indexOf('electron-builder'), b.order.join(' '))
    assert.match(b.out, /FAKE-STOP at packaging/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('red soak: the build fails before packaging and says why', () => {
  const root = tree()
  try {
    const b = build(root, [], { FAKE_SOAK_EXIT: '1' })
    assert.notEqual(b.status, 0)
    assert.ok(b.calls.some((c) => c.soak))
    assert.ok(!b.order.includes('electron-builder'), 'nothing packaged after a red soak')
    assert.match(b.out, /delivery soak failed \(exit 1\): agent messages are not delivered by this build/)
    assert.equal(readFileSync(resolve(root, 'src/shared/feature-flags.ts'), 'utf8'), FLAGS, 'flags reverted')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('a soak that could not run (exit 2) fails the build and says it could not run; HW_SOAK_CWD_ROOT is passed through', () => {
  const root = tree()
  try {
    const b = build(root, [], { FAKE_SOAK_EXIT: '2', HW_SOAK_CWD_ROOT: '/trusted/soak' })
    assert.notEqual(b.status, 0)
    assert.match(b.out, /delivery soak could not run \(exit 2: a rig error, nothing was measured\)/)
    assert.doesNotMatch(b.out, /agent messages are not delivered/)
    assert.equal(b.calls.find((c) => c.soak).cwdRoot, '/trusted/soak')
    assert.ok(!b.order.includes('electron-builder'))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('--no-delivery-soak skips it loudly (and only then)', () => {
  const root = tree()
  try {
    const b = build(root, ['--no-delivery-soak'], { FAKE_SOAK_EXIT: '1' })
    assert.ok(!b.calls.some((c) => c.soak))
    assert.match(b.out, /delivery soak SKIPPED \(--no-delivery-soak\)/)
    assert.ok(b.order.includes('electron-builder'))
  } finally { rmSync(root, { recursive: true, force: true }) }
})
