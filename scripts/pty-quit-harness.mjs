#!/usr/bin/env node
/**
 * 293 harness: quit Electron while many real PTYs stream output, and report
 * whether the process died of SIGABRT (node-pty exit callback → std::terminate).
 *
 *   node scripts/pty-quit-harness.mjs [--policy none|v262|fixed] [--ptys 60] [--stubborn 6] [--runs 3]
 *
 *     [--slow 50 --slow-from 3100 --slow-step 10] [--windows 4] [--exit-hold 600] [--inflight 600] [--trace] [--stop-on-abort]
 *
 * Bundles src/main/services/pty-shutdown.ts with esbuild into a temp dir (the
 * tree is never written), runs the Electron binary directly on
 * scripts/pty-quit-harness.main.cjs with a throwaway userData and a hermetic env
 * (no HORMESIS_* route, no account dirs), and prints a JSON summary. Exit code 0 = every run exited 0 (no abort, no hang).
 */
import { execFileSync, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { hermeticEnv } from './hermetic-env.mjs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export async function bundleTracker(outDir = mkdtempSync(join(tmpdir(), 'hw-293-tracker-'))) {
  const { build } = await import('esbuild')
  const outfile = join(outDir, 'pty-shutdown.cjs')
  await build({ entryPoints: [join(root, 'src/main/services/pty-shutdown.ts')], bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'silent' })
  return outfile
}

/** Every process still in the run's process group (Electron's GPU/renderer/utility helpers), by exact pid. */
function groupPids(pgid) {
  try { return execFileSync('pgrep', ['-g', String(pgid)], { encoding: 'utf8', env: hermeticEnv(process.env) }).split('\n').filter(Boolean).map(Number) }
  catch { return [] } // pgrep exits 1 when the group is empty
}

/** Lane rule (2 Oct): no harness process outlives its run. SIGKILL each leftover by exact pid; return what was killed. */
export function reapRun(pgid) {
  const left = groupPids(pgid)
  for (const pid of left) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
  return left
}

/** One Electron run. Resolves { pid, code, signal, hung, aborted, reaped, line, stderrTail }. hung = killed by the driver's timeout;
 *  reaped = leftover helper pids SIGKILLed after the run (Electron runs in its own process group, pgid = pid). */
export function runOnce({ trace = false, exitHoldMs = 0, inflightMs = 0, policy, ptys, stubborn, slow = 0, slowFromMs = 3100, slowStepMs = 10, windows = 0, runMs = 1500, tracker, ptyDir = join(root, 'node_modules/node-pty'), timeoutMs = 60_000 }) {
  const env = hermeticEnv(process.env, {
    HW_HARNESS_POLICY: policy,
    HW_HARNESS_PTYS: String(ptys),
    HW_HARNESS_STUBBORN: String(stubborn),
    HW_HARNESS_SLOW: String(slow),
    HW_HARNESS_SLOW_FROM_MS: String(slowFromMs),
    HW_HARNESS_SLOW_STEP_MS: String(slowStepMs),
    HW_HARNESS_WINDOWS: String(windows),
    HW_HARNESS_EXIT_HOLD_MS: String(exitHoldMs),
    HW_HARNESS_INFLIGHT_MS: String(inflightMs),
    HW_HARNESS_RUN_MS: String(runMs),
    HW_HARNESS_PTY_DIR: ptyDir,
    HW_HARNESS_TRACKER: tracker,
    ELECTRON_ENABLE_LOGGING: '0',
    HW_HARNESS_TRACE: trace ? '1' : undefined,
  })
  delete env.ELECTRON_RUN_AS_NODE // set inside a Workspace/Electron pane, it would run main.cjs as plain node
  // The real binary, not node_modules/.bin/electron: that wrapper turns a signal death into `exit 1`.
  const electron = createRequire(join(root, 'package.json'))('electron')
  return new Promise((done) => {
    const child = spawn(electron, [join(root, 'scripts/pty-quit-harness.main.cjs')], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    let hung = false
    const timer = setTimeout(() => { hung = true; child.kill('SIGKILL') }, timeoutMs)
    child.on('exit', (code, signal) => {
      const exitedAt = Date.now()
      clearTimeout(timer)
      const line = out.split('\n').find((l) => l.startsWith('HARNESS ')) ?? null
      const reaped = reapRun(child.pid)
      done({ pid: child.pid, reaped, code, signal, hung, aborted: signal === 'SIGABRT' || code === 134 || /terminate|Abort trap|SIGABRT/.test(err), line: line && JSON.parse(line.slice(8)), exitedAt, trace: out.split('\n').filter((l) => l.startsWith('TRACE ')).map((l) => l.slice(6)), stderrTail: err.slice(-600) })
    })
  })
}

async function main() {
  const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def }
  const policy = arg('policy', 'fixed')
  const ptys = Number(arg('ptys', 60))
  const stubborn = Number(arg('stubborn', 6))
  const slow = Number(arg('slow', 0))
  const slowFromMs = Number(arg('slow-from', 3100))
  const slowStepMs = Number(arg('slow-step', 10))
  const windows = Number(arg('windows', 0))
  const runs = Number(arg('runs', 3))
  const trace = process.argv.includes('--trace')
  // Each abort pops a macOS "Electron quit unexpectedly" dialog (lane rule, 2 Oct): RED stops at the first.
  const stopOnAbort = process.argv.includes('--stop-on-abort')
  const exitHoldMs = Number(arg('exit-hold', 0))
  const inflightMs = Number(arg('inflight', 0))
  const tracker = await bundleTracker()
  const results = []
  for (let i = 0; i < runs; i++) {
    const r = await runOnce({ policy, ptys, stubborn, slow, slowFromMs, slowStepMs, windows, exitHoldMs, inflightMs, tracker, trace })
    results.push({ run: i + 1, pid: r.pid, reaped: r.reaped, code: r.code, signal: r.signal, aborted: r.aborted, hung: r.hung, harness: r.line, quitToExitMs: r.line ? r.exitedAt - r.line.quitAt : null, trace: trace ? r.trace.filter((l) => !l.includes('t=pre')) : undefined, stderr: r.aborted || r.code !== 0 ? r.stderrTail : undefined })
    process.stderr.write(`run ${i + 1}/${runs}: ${r.aborted ? 'SIGABRT' : r.hung ? 'HUNG (killed after timeout)' : `exit ${r.code ?? r.signal}`}${r.reaped.length ? ` (reaped pids ${r.reaped.join(' ')})` : ''}\n`)
    if (stopOnAbort && r.aborted) break
  }
  const aborted = results.filter((r) => r.aborted).length
  const hung = results.filter((r) => r.hung).length
  const failed = results.filter((r) => r.aborted || r.hung || r.code !== 0).length
  console.log(JSON.stringify({ policy, ptys, stubborn, slow, windows, exitHoldMs, inflightMs, runs, aborted, hung, failed, results }, null, 1))
  process.exit(failed ? 1 : 0)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
