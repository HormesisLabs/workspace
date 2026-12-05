#!/usr/bin/env node
/**
 * Public build smoke, per arch: node scripts/public-smoke.mjs '<…/Hormesis Workspace.app>' <arm64|x64>
 *
 * Launches the packed app with isolated data and proves the three things an
 * arch mix-up breaks, on the running process rather than on the files:
 *   1. the main process runs as <arch> (x64 on an Apple Silicon host = Rosetta 2);
 *   2. SQLite (better-sqlite3, not N-API) opens: a project is written and read back;
 *   3. a real shell PTY (node-pty) runs a command and its output comes back;
 * and, via lsof on the app's pid, that the native modules loaded are the ones
 * built for this arch (build/Release), not node-pty's unpatched prebuild fallback.
 * Run it on the packed .app from `npm run dist:public` (or `-- --pack-only`).
 */
import { _electron as electron } from 'playwright'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { wrongArchBinaries } from './public-release.mjs'

const bundle = resolve(process.argv[2] ?? '')
const arch = process.argv[3]
if (!['arm64', 'x64'].includes(arch)) throw new Error('usage: public-smoke.mjs <App.app> <arm64|x64>')
const exe = join(bundle, 'Contents', 'MacOS', 'Hormesis Workspace')
const hostArch = execFileSync('uname', ['-m'], { encoding: 'utf8' }).trim() === 'arm64' ? 'arm64' : 'x64'
const report = { app: bundle, arch, host: hostArch, rosetta: hostArch === 'arm64' && arch === 'x64' }

assert.deepEqual(wrongArchBinaries(execFileSync('file', [exe], { encoding: 'utf8' }), arch), [], `main executable is not ${arch}`)

const scratch = await mkdtemp(join(tmpdir(), 'hormesis-public-smoke-'))
let app
try {
  await mkdir(join(scratch, 'data'))
  await mkdir(join(scratch, 'project'))
  app = await electron.launch({
    executablePath: exe,
    args: [],
    cwd: scratch,
    env: { ...process.env, HORMESIS_E2E: '1', HORMESIS_USERDATA_OVERRIDE: join(scratch, 'data'), HORMESIS_DISABLE_API_SERVER: '1', HORMESIS_OPEN_DEVTOOLS: '0' },
    timeout: 90000, // first launch under Rosetta translates the binaries
  })
  report.mainArch = await app.evaluate(() => process.arch)
  assert.equal(report.mainArch, arch, `main process runs as ${report.mainArch}`)
  const page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.waitForFunction(() => !!window.workspace?.createTerminal)

  report.sqlite = await page.evaluate(async (projectPath) => {
    const created = await window.workspace.createDomain({ name: 'Public smoke', projectPath })
    const all = await window.workspace.listDomains()
    return { created: Boolean(created), readBack: all.some((d) => d.name === 'Public smoke') }
  }, join(scratch, 'project'))
  assert.equal(report.sqlite.readBack, true, 'SQLite write/read failed')

  report.pty = await page.evaluate(async (cwd) => {
    const id = await window.workspace.createTerminal({ cwd, kind: 'shell' })
    await window.workspace.setTerminalVisible(id, true)
    let out = ''
    const off = window.workspace.onTerminalOutputForSession(id, (d) => { out += d })
    const deadline = Date.now() + 30000
    let sent = false
    while (Date.now() < deadline && !out.includes('HW_SMOKE_42')) {
      if (!sent && out.length > 0) { window.workspace.writeTerminal(id, 'echo HW_SMOKE_$((6*7))\r'); sent = true }
      await new Promise((r) => setTimeout(r, 200))
    }
    off()
    window.workspace.killTerminal(id)
    return { sessionId: id, ok: out.includes('HW_SMOKE_42') }
  }, join(scratch, 'project'))
  assert.equal(report.pty.ok, true, 'shell PTY produced no output for the echo')

  const pid = app.process().pid
  const lsof = execFileSync('lsof', ['-p', String(pid), '-Fn'], { encoding: 'utf8' })
  report.loaded = lsof.split('\n').filter((l) => /\.node$/.test(l)).map((l) => l.slice(l.indexOf('app.asar.unpacked')))
  assert.ok(report.loaded.some((l) => l.endsWith('better-sqlite3/build/Release/better_sqlite3.node')), 'better_sqlite3.node not loaded from build/Release')
  assert.ok(report.loaded.some((l) => l.endsWith('node-pty/build/Release/pty.node')), 'pty.node not loaded from build/Release (fell back to the unpatched prebuild?)')
  report.pageErrors = errors
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ ok: true, ...report }, null, 2))
} finally {
  await app?.close().catch(() => {})
  await rm(scratch, { recursive: true, force: true })
}
