/* 293: Electron main for scripts/pty-quit-harness.mjs. Not part of the app.
 *
 * Spawns N real PTYs that stream output, lets them run, then quits the way the
 * selected policy says. Prints one JSON line `HARNESS {...}` before app.quit();
 * the driver reads the process's exit signal (SIGABRT = the 293 crash).
 *
 *   HW_HARNESS_POLICY = none | v262 | fixed
 *   HW_HARNESS_PTYS, HW_HARNESS_STUBBORN (children that ignore SIGHUP), HW_HARNESS_SLOW (children
 *   that take HW_HARNESS_SLOW_FROM_MS + i*HW_HARNESS_SLOW_STEP_MS to exit after SIGHUP, like an agent
 *   saving its session under load), HW_HARNESS_WINDOWS (hidden BrowserWindows, so quit has a real
 *   browser shutdown phase), HW_HARNESS_EXIT_HOLD_MS (see process 'exit' below), HW_HARNESS_INFLIGHT_MS (see the quit below), HW_HARNESS_RUN_MS, HW_HARNESS_PTY_DIR, HW_HARNESS_TRACKER (bundled pty-shutdown).
 */
const { app, BrowserWindow } = require('electron')
const path = require('path')
const os = require('os')
const fs = require('fs')

const env = process.env
const policy = env.HW_HARNESS_POLICY || 'fixed'
const count = Number(env.HW_HARNESS_PTYS || 60)
const stubborn = Number(env.HW_HARNESS_STUBBORN || 0)
const slow = Number(env.HW_HARNESS_SLOW || 0)
const slowFromMs = Number(env.HW_HARNESS_SLOW_FROM_MS || 3100)
const slowStepMs = Number(env.HW_HARNESS_SLOW_STEP_MS || 10)
const windows = Number(env.HW_HARNESS_WINDOWS || 0)
const runMs = Number(env.HW_HARNESS_RUN_MS || 1500)

// Never touch the founder's profile or single-instance lock.
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'hw-293-harness-')))
app.disableHardwareAcceleration()

const pty = require(env.HW_HARNESS_PTY_DIR)
const { PtyExitTracker } = require(env.HW_HARNESS_TRACKER)

const STREAM = 'while :; do printf "%s line %s\\n" "$$" "$RANDOM" || exit 1; sleep 0.005; done'
const childEnv = { PATH: '/usr/bin:/bin', TERM: 'xterm-256color', HOME: os.homedir() }

// Timeline (HW_HARNESS_TRACE=1): every delivered exit and quit phase, relative to app.quit(), written synchronously.
let quitAt = 0
let killAt = 0
const trace = (what) => { if (env.HW_HARNESS_TRACE) fs.writeSync(1, `TRACE ${what} t=${quitAt ? Date.now() - quitAt : 'pre'} sinceKill=${killAt ? Date.now() - killAt : '-'}\n`) }
for (const ev of ['before-quit', 'will-quit', 'quit']) app.on(ev, () => trace(ev))
process.on('exit', () => {
  trace('process-exit')
  // HW_HARNESS_EXIT_HOLD_MS widens Electron's teardown window deterministically: 'exit' is emitted after the main
  // message loop has stopped pumping libuv, so a child exit that lands during this hold is still queued when
  // node::FreeEnvironment → CleanupHandles runs it — the production crash, without depending on renderer size.
  const hold = Number(env.HW_HARNESS_EXIT_HOLD_MS || 0)
  if (hold > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, hold)
})

app.whenReady().then(() => {
  const tracker = new PtyExitTracker()
  const sessions = []
  let bytes = 0
  for (let i = 0; i < windows; i++) {
    const w = new BrowserWindow({ show: false, width: 400, height: 300 })
    void w.loadURL('data:text/html,<body>harness</body>')
  }
  for (let i = 0; i < count; i++) {
    const slowSec = ((slowFromMs + (i - stubborn) * slowStepMs) / 1000).toFixed(3)
    const script = i < stubborn ? `trap '' HUP; ${STREAM}`
      : i < stubborn + slow ? `trap 'sleep ${slowSec}; exit 0' HUP; ${STREAM}`
      : STREAM
    const p = pty.spawn('/bin/bash', ['-c', script], { name: 'xterm-256color', cols: 80, rows: 24, cwd: os.tmpdir(), env: childEnv })
    let resolveExited
    const exited = new Promise((r) => { resolveExited = r })
    if (policy === 'fixed') {
      // The same wiring as PTYManager.create: data guarded + adopted, exit owned by the tracker.
      tracker.track(p, { label: `harness-${i}`, onExit: () => trace(`pty-exit ${i}`) })
      tracker.adopt(p, p.onData(tracker.guard('data', (d) => { bytes += d.length })))
    } else {
      p.onData((d) => { bytes += d.length })
      p.onExit(() => { trace(`pty-exit ${i}`); resolveExited() })
    }
    sessions.push({ p, exited })
  }

  setTimeout(async () => {
    const started = Date.now()
    killAt = started
    let report = null
    if (policy === 'v262') {
      // release262 PTYManager.shutdownAll, verbatim in behaviour: SIGHUP, wait ≤ 3000 ms, one 120 ms beat.
      for (const s of sessions) { try { s.p.kill() } catch {} }
      await Promise.race([Promise.allSettled(sessions.map((s) => s.exited)), new Promise((r) => setTimeout(r, 3000))])
      await new Promise((r) => setTimeout(r, 120))
    } else if (policy === 'fixed') {
      report = await tracker.drain()
    }
    fs.writeSync(1, `HARNESS ${JSON.stringify({ policy, count, stubborn, slow, windows, bytes, drainMs: Date.now() - started, quitAt: Date.now(), report })}\n`)
    // HW_HARNESS_INFLIGHT_MS: a libuv threadpool job still running at quit, like an async scrollback /
    // interactions / log write. node::Environment::CleanupHandles must wait for it inside uv_run, and a PTY
    // exit that lands during that wait is dispatched with JS already stopped.
    const inflight = Number(env.HW_HARNESS_INFLIGHT_MS || 0)
    if (inflight > 0) require('crypto').pbkdf2('x', 'salt', Math.round(inflight * 2500), 64, 'sha512', () => {})
    quitAt = Date.now()
    app.quit()
  }, runMs)
})

app.on('window-all-closed', () => {})
