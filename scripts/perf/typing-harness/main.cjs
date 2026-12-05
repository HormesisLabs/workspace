/**
 * Typing-latency harness (Electron main). Loads the BUILT production renderer
 * (dist/renderer) in an offscreen window with a mock preload and a synthetic
 * fleet, drives keystrokes into the visible agent pane, and measures:
 *   - keystroke → echo delivered to the renderer (ms; p50/p95/max)
 *   - keystroke → xterm onData → writeTerminal (renderer input dispatch delay)
 *   - renderer long tasks (count, total, max)
 *   - an optional CPU profile, aggregated by self time per function
 *
 * Fake PTYs, not real ones: output is generated in-process and routed through
 * the production OutputCoalescer with pty-manager's visible/hidden windows, so
 * the host's PTY budget is untouched and nothing talks to a live app.
 *
 * Usage (from the repo root, after `npx electron-vite build`):
 *   node_modules/.bin/electron scripts/perf/typing-harness/main.cjs \
 *     --working 20 --seconds 30 --label baseline --out tmp/typing.json [--profile] [--budget-p95 50]
 *
 * Options: --view pane|home, --visit N (tabs opened first), --payload small|realistic,
 * --bridge on|off (contextBridge copying), --bps (bytes/s per working agent),
 * --burst-every/--burst-bytes, --modules <src tree>, --journal <file|off>,
 * --work-rail N [--rail-every ms], --pill N [--pill-every ms] (see main-io.cjs), --main-stall-every/--main-stall-ms (synthetic
 * main-thread work, to model main-process stalls), --tabs/--live/--domains,
 * --wire off (serve the plain per-row agentPanes reply even when the tree has the packed poll).
 */
'use strict'
const { app, BrowserWindow, ipcMain } = require('electron')
const { join, resolve } = require('path')
const { mkdtempSync, writeFileSync, mkdirSync, readFileSync, copyFileSync, rmSync, existsSync } = require('fs')
const { tmpdir } = require('os')
const { buildSync } = require('esbuild')
const { buildFleet, makeOutputGenerator } = require('./fleet.cjs')

const ROOT = resolve(__dirname, '..', '..', '..')
const argv = process.argv.slice(2)
const arg = (name, def) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : def
}
const flag = (name) => argv.includes(`--${name}`)
const cfg = {
  domains: Number(arg('domains', 6)),
  tabs: Number(arg('tabs', 200)),
  live: Number(arg('live', 58)),
  working: Number(arg('working', 20)),
  interactions: Number(arg('interactions', 200)),
  payload: arg('payload', 'realistic'),
  bridge: arg('bridge', 'on'), // 'off' = same-world mock (no contextBridge copy cost) // 'small' drops the throughput instruments from agentPanes rows
}
const SECONDS = Number(arg('seconds', 30))
const SETTLE_MS = Number(arg('settle', 8000))
const KEYS_PER_SEC = Number(arg('kps', 8))
const BYTES_PER_SEC = Number(arg('bps', 900)) // measured ~0.9KB/s per working agent (Sep 15 journals)
const BURST_EVERY_MS = Number(arg('burst-every', 20000))
const BURST_BYTES = Number(arg('burst-bytes', 250_000))
const LABEL = arg('label', 'run')
const OUT = arg('out', null)
const PROFILE = flag('profile')
const MAIN_STALL_EVERY_MS = Number(arg('main-stall-every', 0))
const MAIN_STALL_MS = Number(arg('main-stall-ms', 0))
// Scrollback journal under test: a path to a scrollback-journal.ts (default:
// this checkout's), or 'off'. Journals are seeded at the sizes observed live
// (Sep 15: 10 at the 16 MB cap, 10 at ~3 MB, the rest ~0.5 MB) with a few
// non-Latin1 glyphs, so each loads as a two-byte string like production.
// --modules <dir>: the source tree the main-process modules under test are
// bundled from (journal, last-message, agent adapters) — point it at a
// snapshot of the previous revision for a before/after on identical load.
const MODULES = resolve(arg('modules', ROOT))
const JOURNAL = arg('journal', join(MODULES, 'src/main/services/scrollback-journal.ts'))
const WORK_RAIL = Number(arg('work-rail', 0))
const RAIL_EVERY_MS = Number(arg('rail-every', 5000))
const PILL = Number(arg('pill', 0))
const PILL_EVERY_MS = Number(arg('pill-every', 15000))
const SEED_CAPPED = Number(arg('seed-capped', 10))
const BUDGET_P95 = arg('budget-p95', null) // gate: exit 1 when echo p95 exceeds this many ms
const VIEW = arg('view', 'pane') // 'pane' = type in Agent 0's terminal; 'home' = stay on Home, type nowhere visible
const VISIT = Number(arg('visit', 20)) // agent tabs opened (xterm created) before measuring, like a founder clicking through

// Same constants as pty-manager (OUT_FLUSH_MS / _HIDDEN / _BYTES).
const OUT_FLUSH_MS = 8
const OUT_FLUSH_MS_HIDDEN = 100
const OUT_FLUSH_BYTES = 64 * 1024

const bundleDir = mkdtempSync(join(tmpdir(), 'hw-typing-harness-'))
buildSync({
  entryPoints: [join(ROOT, 'src/main/services/output-coalescer.ts')],
  outfile: join(bundleDir, 'output-coalescer.cjs'),
  bundle: true, platform: 'node', format: 'cjs', logLevel: 'error',
})
const { OutputCoalescer } = require(join(bundleDir, 'output-coalescer.cjs'))
// The packed agentPanes poll (shared/agent-panes-wire), when the module tree
// under test has it: the mock preload then serves `agentPanesPoll` like the
// real preload does, and the renderer's store uses it. An older tree gets
// the plain per-row reply.
const wireSrc = join(MODULES, 'src/shared/agent-panes-wire.ts')
if (existsSync(wireSrc) && arg('wire', 'on') !== 'off') {
  buildSync({ entryPoints: [wireSrc], outfile: join(bundleDir, 'agent-panes-wire.cjs'), bundle: true, platform: 'node', format: 'cjs', logLevel: 'error' })
  process.env.HW_TYPING_HARNESS_WIRE = join(bundleDir, 'agent-panes-wire.cjs')
}

let journal = null
if (JOURNAL !== 'off') {
  // Bundle a copy whose settings import points at a stub (the real settings
  // module pulls in the app's store).
  const src = readFileSync(JOURNAL, 'utf8').replace("from './settings'", "from './settings-stub.js'")
  writeFileSync(join(bundleDir, 'scrollback-journal.ts'), src)
  writeFileSync(join(bundleDir, 'settings-stub.js'), 'export const getPerformancePrefsSync = () => ({ liveAgentBudget: 60, idleSuspendMinutes: 30, scrollbackMB: 16 })\n')
  buildSync({
    entryPoints: [join(bundleDir, 'scrollback-journal.ts')],
    outfile: join(bundleDir, 'scrollback-journal.cjs'),
    bundle: true, platform: 'node', format: 'cjs', logLevel: 'error', external: ['electron'],
  })
  journal = require(join(bundleDir, 'scrollback-journal.cjs'))
}

app.setPath('userData', join(bundleDir, 'userData'))
if (journal) {
  const dir = join(bundleDir, 'userData', 'scrollback')
  mkdirSync(dir, { recursive: true })
  const gen = makeOutputGenerator(7)
  const unit = (() => { let u = ''; while (u.length < 256 * 1024) u += gen.prose(8) + gen.promptFrame() + gen.spinner() + '\r\n'; return u })()
  const fill = (bytes) => { let t = ''; while (t.length < bytes) t += unit; return t.slice(0, bytes) }
  const big = fill(16 * 1024 * 1024), mid = fill(3 * 1024 * 1024), small = fill(512 * 1024)
  for (const p of buildFleet(cfg).panes) {
    const body = p.working ? (p.i <= SEED_CAPPED ? big : mid) : small
    writeFileSync(join(dir, `${p.paneId}.log`), body)
  }
}
app.disableHardwareAcceleration() // offscreen + deterministic; WebGL falls back to xterm's DOM renderer

const pct = (xs, p) => {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]
}
const summary = (xs) => ({ n: xs.length, p50: Math.round(pct(xs, 50)), p95: Math.round(pct(xs, 95)), max: Math.round(pct(xs, 100)) })

app.whenReady().then(async () => {
  process.env.HW_TYPING_HARNESS_CFG = JSON.stringify(cfg)
  const fleet = buildFleet(cfg)
  const win = new BrowserWindow({
    width: 1600, height: 1000, show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'), contextIsolation: cfg.bridge !== 'off', sandbox: false,
      offscreen: true, backgroundThrottling: false,
    },
  })
  win.webContents.setFrameRate(60)
  const rendererErrors = []
  win.webContents.on('console-message', (e) => {
    const { level, message } = e
    if (level === 'error' || level === 3) rendererErrors.push(String(message).slice(0, 300))
  })

  // ── fake PTYs ────────────────────────────────────────────────────────────
  const sessions = new Map()
  let pendingEcho = null // { seq, sessionId }
  for (const p of fleet.panes) {
    const s = { p, visible: true, gen: makeOutputGenerator(p.i + 1), timers: [] }
    s.coalescer = new OutputCoalescer({
      flushMs: OUT_FLUSH_MS, flushBytes: OUT_FLUSH_BYTES,
      onFlush: (data) => {
        let echoOf
        if (pendingEcho && pendingEcho.sessionId === p.sessionId && pendingEcho.written) {
          echoOf = pendingEcho.seq
          pendingEcho = null
        }
        if (journal) journal.appendScrollback(p.paneId, data) // as pty-manager's onFlush does
        if (!win.isDestroyed()) win.webContents.send('h:out', { id: p.sessionId, data, echoOf })
      },
    })
    sessions.set(p.sessionId, s)
  }
  ipcMain.on('h:visible', (_e, { id, visible }) => {
    const s = sessions.get(id)
    if (!s || s.visible === visible) return
    s.visible = visible
    s.coalescer.setFlushMs(visible ? OUT_FLUSH_MS : OUT_FLUSH_MS_HIDDEN)
    if (visible) s.coalescer.flush()
  })

  const keySent = new Map() // seq → Date.now() at sendInputEvent
  const inputDelay = []
  const echo = []
  let typedSession = null
  ipcMain.on('h:write', (_e, { id, data, at }) => {
    const s = sessions.get(id)
    if (!s) return
    typedSession = id
    const seq = [...keySent.keys()].pop()
    if (seq !== undefined && keySent.has(seq) && !keySent.get(seq).written) {
      const k = keySent.get(seq)
      k.written = true
      inputDelay.push(at - k.at)
      pendingEcho = { seq, sessionId: id, written: true }
    }
    // A TUI echoes the key and repaints its prompt line.
    setTimeout(() => s.coalescer.push(`${data}\x1b[K\x1b[2m  ? for shortcuts\x1b[22m\r\x1b[${3 + (data.length % 60)}C`), 1)
  })
  ipcMain.on('h:echo-delivered', (_e, { seq, at }) => {
    const k = keySent.get(seq)
    if (k) echo.push(at - k.at)
  })
  const perfLines = []
  ipcMain.on('h:perf', (_e, line) => perfLines.push(line))

  // harness.html = the built index.html with the main-world mock loaded first.
  const html = readFileSync(join(ROOT, 'dist/renderer/index.html'), 'utf8')
  copyFileSync(join(__dirname, 'world.cjs'), join(ROOT, 'dist/renderer/harness-world.js'))
  writeFileSync(join(ROOT, 'dist/renderer/harness.html'), html.replace('<head>', '<head>\n    <script src="./harness-world.js"></script>'))
  await win.loadFile(join(ROOT, cfg.bridge === 'off' ? 'dist/renderer/index.html' : 'dist/renderer/harness.html'))
  await new Promise((r) => setTimeout(r, SETTLE_MS))

  // Start output only after boot settles (boot cost is not what we measure).
  let totalBytes = 0
  const working = fleet.panes.filter((p) => p.working)
  for (const p of working) {
    const s = sessions.get(p.sessionId)
    const tick = 250
    s.timers.push(setInterval(() => {
      let chunk = s.gen.spinner()
      if (Math.random() < 0.25) chunk += s.gen.prose(1)
      if (Math.random() < 0.05) chunk += s.gen.promptFrame()
      // Scale to the configured per-agent byte rate.
      const want = (BYTES_PER_SEC * tick) / 1000
      while (chunk.length < want) chunk += s.gen.spinner()
      totalBytes += chunk.length
      s.coalescer.push(chunk)
    }, tick))
  }
  let burstTimer = null
  if (BURST_EVERY_MS > 0 && working.length) {
    let b = 0
    burstTimer = setInterval(() => {
      const p = working[b++ % working.length]
      const s = sessions.get(p.sessionId)
      let chunk = ''
      while (chunk.length < BURST_BYTES) chunk += s.gen.prose(20)
      // node-pty delivers big writes in ≤64KB reads; mirror that.
      for (let o = 0; o < chunk.length; o += 16 * 1024) s.coalescer.push(chunk.slice(o, o + 16 * 1024))
      totalBytes += chunk.length
    }, BURST_EVERY_MS)
  }

  // Open VISIT agent tabs (so they own real, now-hidden xterms), end on Agent 0.
  const nav = await win.webContents.executeJavaScript(`(async () => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms))
    const leaf = (t) => [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.textContent.trim() === t)
    const domains = ${cfg.domains}
    if (${JSON.stringify(VIEW)} === 'home') return { home: true }
    const order = [...Array(${VISIT}).keys()].map(i => i + 1).concat([0])
    let opened = 0
    for (const i of order) {
      leaf('Project ' + (i % domains))?.click(); await sleep(250)
      const a = leaf('Agent ' + i); if (a) { a.click(); opened++ } ; await sleep(350)
    }
    await sleep(1500)
    return { opened, xterms: document.querySelectorAll('.xterm').length }
  })()`)
  await new Promise((r) => setTimeout(r, 3000))

  // Focus the visible terminal's input and install a long-task observer.
  const focusInfo = await win.webContents.executeJavaScript(`(() => {
    window.__lt = []
    try { new PerformanceObserver(l => { for (const e of l.getEntries()) window.__lt.push(e.duration) }).observe({ entryTypes: ['longtask'] }) } catch {}
    const tas = [...document.querySelectorAll('.xterm-helper-textarea')].filter(t => t.closest('.xterm') && t.closest('.xterm').offsetParent !== null)
    if (tas[0]) tas[0].focus()
    return { textareas: document.querySelectorAll('.xterm-helper-textarea').length, visible: tas.length, root: (document.getElementById('root')?.innerText || '').slice(0, 120) }
  })()`)

  if (PROFILE) {
    win.webContents.debugger.attach('1.3')
    await win.webContents.debugger.sendCommand('Profiler.enable')
    await win.webContents.debugger.sendCommand('Profiler.setSamplingInterval', { interval: 500 })
    await win.webContents.debugger.sendCommand('Profiler.start')
  }

  // Main-process I/O loads (see main-io.cjs).
  const { startWorkRail, startPill } = require('./main-io.cjs')
  const stopLoads = []
  if (WORK_RAIL > 0) stopLoads.push(['workRail', await startWorkRail({ root: ROOT, modulesRoot: MODULES, bundleDir, targets: WORK_RAIL, everyMs: RAIL_EVERY_MS })])
  if (PILL > 0) stopLoads.push(['pill', await startPill({ root: ROOT, modulesRoot: MODULES, bundleDir, processes: PILL, everyMs: PILL_EVERY_MS })])

  // Main heap and GC: where journal storage shows up.
  const { PerformanceObserver } = require('perf_hooks')
  const gcPauses = []
  const gcObs = new PerformanceObserver((list) => { for (const e of list.getEntries()) gcPauses.push(e.duration) })
  gcObs.observe({ entryTypes: ['gc'] })
  const mem = { heapUsedMax: 0, externalMax: 0, rssMax: 0 }
  const memTimer = setInterval(() => {
    const m = process.memoryUsage()
    mem.heapUsedMax = Math.max(mem.heapUsedMax, m.heapUsed)
    mem.externalMax = Math.max(mem.externalMax, m.external)
    mem.rssMax = Math.max(mem.rssMax, m.rss)
  }, 500)

  // Main-loop lag, measured like perf-monitor: a heartbeat whose firing drifts.
  const drifts = []
  let lastBeat = Date.now()
  const beat = setInterval(() => {
    const now = Date.now()
    drifts.push(now - lastBeat - 100)
    lastBeat = now
  }, 100)
  let stallTimer = null
  if (MAIN_STALL_EVERY_MS > 0 && MAIN_STALL_MS > 0) {
    stallTimer = setInterval(() => {
      const end = Date.now() + MAIN_STALL_MS
      while (Date.now() < end) {} // synthetic synchronous main-thread work
    }, MAIN_STALL_EVERY_MS)
  }

  let seq = 0
  const keyTimer = setInterval(() => {
    const ch = String.fromCharCode(97 + (seq % 26))
    seq++
    keySent.set(seq, { at: Date.now(), written: false })
    win.webContents.sendInputEvent({ type: 'char', keyCode: ch })
  }, 1000 / KEYS_PER_SEC)

  await new Promise((r) => setTimeout(r, SECONDS * 1000))
  clearInterval(keyTimer)
  if (stallTimer) clearInterval(stallTimer)
  clearInterval(beat)
  clearInterval(memTimer)
  gcObs.disconnect()
  const loads = Object.fromEntries(stopLoads.map(([name, stop]) => [name, stop()]))
  if (burstTimer) clearInterval(burstTimer)
  for (const s of sessions.values()) for (const t of s.timers) clearInterval(t)

  const longtasks = await win.webContents.executeJavaScript('window.__lt || []')
  let profileTop = null
  if (PROFILE) {
    const { profile } = await win.webContents.debugger.sendCommand('Profiler.stop')
    const self = new Map()
    const dt = profile.timeDeltas
    const byId = new Map(profile.nodes.map((n) => [n.id, n]))
    const counts = new Map()
    profile.samples.forEach((id, i) => counts.set(id, (counts.get(id) || 0) + (dt[i] || 0)))
    for (const [id, us] of counts) {
      const n = byId.get(id)
      const f = n.callFrame
      const file = (f.url || '').split('/').pop()
      const key = `${f.functionName || '(anon)'} ${file}:${f.lineNumber + 1}`
      self.set(key, (self.get(key) || 0) + us)
    }
    const total = [...self.values()].reduce((a, b) => a + b, 0)
    profileTop = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40)
      .map(([k, us]) => ({ fn: k, ms: Math.round(us / 1000), pct: +(100 * us / total).toFixed(1) }))
    if (OUT) writeFileSync(OUT.replace(/\.json$/, '') + '.cpuprofile', JSON.stringify(profile))
  }

  const result = {
    label: LABEL, cfg, seconds: SECONDS, kps: KEYS_PER_SEC, bytesPerSecPerAgent: BYTES_PER_SEC,
    outputBytes: totalBytes, keys: seq, nav, focus: focusInfo, typedSession,
    journal: JOURNAL === 'off' ? 'off' : JOURNAL.replace(ROOT, '.'),
    echo: summary(echo), inputDelay: summary(inputDelay),
    modules: MODULES.replace(ROOT, '.'),
    loads,
    mainGc: { n: gcPauses.length, totalMs: Math.round(gcPauses.reduce((a, b) => a + b, 0)), max: Math.round(Math.max(0, ...gcPauses)), over50: gcPauses.filter((d) => d >= 50).length },
    mainMemMB: { heapUsedMax: Math.round(mem.heapUsedMax / 1048576), externalMax: Math.round(mem.externalMax / 1048576), rssMax: Math.round(mem.rssMax / 1048576) },
    mainLoop: { stalls50: drifts.filter((d) => d >= 50).length, stalls250: drifts.filter((d) => d >= 250).length, maxDrift: Math.max(0, ...drifts), p99: Math.round(pct(drifts, 99)) },
    longtasks: { n: longtasks.length, totalMs: Math.round(longtasks.reduce((a, b) => a + b, 0)), max: Math.round(Math.max(0, ...longtasks)) },
    rendererErrors: rendererErrors.slice(0, 10), perfLines, profileTop,
  }
  const text = JSON.stringify(result, null, 2)
  if (OUT) {
    mkdirSync(resolve(OUT, '..'), { recursive: true })
    writeFileSync(OUT, text)
  }
  console.log(text)
  // Drain the journal before deleting its directory, or its 2 s flush timer
  // races the cleanup and logs ENOENT on the way out.
  for (const s of sessions.values()) s.coalescer.dispose() // no output after this point
  if (journal) await journal.flushAll().catch(() => {})
  try { rmSync(bundleDir, { recursive: true, force: true }) } catch {}
  if (BUDGET_P95 !== null && (result.echo.n === 0 || result.echo.p95 > Number(BUDGET_P95))) {
    console.error(`typing budget FAILED: echo p95 ${result.echo.p95}ms > ${BUDGET_P95}ms (n=${result.echo.n})`)
    app.exit(1)
    return
  }
  app.exit(0)
})
