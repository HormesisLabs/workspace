/**
 * Lane 334 scene profiler (Electron main). Loads the BUILT production renderer offscreen (never shown) with the
 * mock preload in fixture mode, then runs scenes and records, per scene, a CDP CPU profile (self time per
 * function) + precise-coverage call counts + renderer long tasks:
 *   boot, idle, pan, zoom, status (idle → working flips), arrive (a new agent), wake (asleep → working).
 *
 * Usage (from the tree root):
 *   node_modules/.bin/electron scripts/perf/typing-harness/scenes-334.cjs --fixture fleet.json --out dir/ [--label base]
 *     [--scenes boot,idle,pan,zoom,status,arrive,wake] [--settle 15000]
 * Writes <out>/<label>-<scene>.cpuprofile and <out>/<label>.json; progress lines on stderr.
 */
'use strict'
const { app, BrowserWindow } = require('electron')
const { join, resolve } = require('path')
const { mkdtempSync, writeFileSync, mkdirSync, readFileSync, copyFileSync } = require('fs')
const { tmpdir } = require('os')

const ROOT = resolve(__dirname, '..', '..', '..')
const argv = process.argv.slice(2)
const arg = (name, def) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : def }
const LABEL = arg('label', 'run')
const OUT = resolve(arg('out', join(ROOT, 'tmp', 'scenes-334')))
const SETTLE_MS = Number(arg('settle', 15000))
const SCENES = arg('scenes', 'boot,idle,pan,zoom,status,arrive,wake,switch').split(',')
const TOP = Number(arg('top', 25))
// --dist <dir>: the built tree to load (default <root>/dist), e.g. a kept copy of the shipped dist for before/after.
const DIST = resolve(arg('dist', join(ROOT, 'dist')))
const t0 = Date.now()
const log = (...a) => process.stderr.write(`[334 +${((Date.now() - t0) / 1000).toFixed(1)}s] ${a.join(' ')}\n`)

const fixture = JSON.parse(readFileSync(resolve(arg('fixture')), 'utf8'))
const bundleDir = mkdtempSync(join(tmpdir(), 'hw-334-'))
writeFileSync(join(bundleDir, 'fixture.json'), JSON.stringify(fixture))
process.env.HW_TYPING_HARNESS_CFG = JSON.stringify({ fixture: join(bundleDir, 'fixture.json'), bridge: 'on', scrollbackMB: Number(arg('scrollback-mb', 4)) })
app.setPath('userData', join(bundleDir, 'userData'))
app.disableHardwareAcceleration()
mkdirSync(OUT, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

app.whenReady().then(async () => {
  const win = new BrowserWindow({ title: 'RIG 334', width: 1600, height: 1000, show: false, webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: false, offscreen: true, backgroundThrottling: false } })
  win.webContents.setFrameRate(60)
  const errors = []
  win.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 3) errors.push(String(e.message).slice(0, 300)) })
  // CDP commands queue until a renderer exists: give it one first (a blank page; the boot scene then navigates it).
  await win.loadURL('about:blank')
  const dbg = win.webContents.debugger
  dbg.attach('1.3')
  log('debugger attached')
  const cdp = (m, p) => dbg.sendCommand(m, p)
  await cdp('Profiler.enable')
  await cdp('Profiler.setSamplingInterval', { interval: 250 })
  const exec = (js) => win.webContents.executeJavaScript(js)
  const results = { label: LABEL, agents: fixture.agents.length, scenes: {} }

  // One scene = profile + call counts + long tasks over `run()`.
  async function scene(name, run) {
    if (!SCENES.includes(name)) return
    log('scene', name, 'start')
    if (name !== 'boot') await exec('window.__lt334 = []')
    await cdp('Profiler.startPreciseCoverage', { callCount: true, detailed: false })
    await cdp('Profiler.start')
    const start = Date.now()
    await run()
    const wallMs = Date.now() - start
    const { profile } = await cdp('Profiler.stop')
    const { result: cov } = await cdp('Profiler.takePreciseCoverage')
    await cdp('Profiler.stopPreciseCoverage')
    const lt = await exec('window.__lt334 || []').catch(() => [])
    // Diagnostic counters, present only in an instrumented bundle (window.__d334); reset per scene.
    const diag = await exec('(() => { const d = window.__d334 ?? null; window.__d334 = { calls: {}, why: {} }; return d })()').catch(() => null)
    writeFileSync(join(OUT, `${LABEL}-${name}.cpuprofile`), JSON.stringify(profile))
    // Self time per function (callFrame name + file:line).
    const byId = new Map(profile.nodes.map((n) => [n.id, n])), self = new Map()
    profile.samples.forEach((id, i) => { const f = byId.get(id).callFrame; const k = `${f.functionName || '(anon)'} ${(f.url || '').split('/').pop()}:${f.lineNumber + 1}`; self.set(k, (self.get(k) || 0) + (profile.timeDeltas[i] || 0)) })
    const total = [...self.values()].reduce((a, b) => a + b, 0)
    const idle = (self.get('(idle) :0') || 0) + (self.get('(program) :0') || 0)
    // Call counts: function-level counts (the first range of each function), renderer bundle only.
    const calls = []
    for (const s of cov) if (/assets\/index-/.test(s.url)) for (const f of s.functions) if (f.ranges[0]?.count) calls.push({ fn: f.functionName || '(anon)', count: f.ranges[0].count })
    calls.sort((a, b) => b.count - a.count)
    const heap = await cdp('Runtime.getHeapUsage').catch(() => null)
    const r = {
      wallMs, cpuMs: Math.round((total - (self.get('(idle) :0') || 0)) / 1000), busyPct: +(100 * (total - (self.get('(idle) :0') || 0)) / Math.max(1, total)).toFixed(1),
      longtasks: { n: lt.length, max: Math.round(Math.max(0, ...lt)), totalMs: Math.round(lt.reduce((a, b) => a + b, 0)) },
      heapMB: heap ? +(heap.usedSize / 1048576).toFixed(1) : null,
      selfTop: [...self.entries()].filter(([k]) => !/^\((idle|program|garbage collector)\)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, TOP).map(([fn, us]) => ({ fn, ms: Math.round(us / 1000) })),
      gcMs: Math.round((self.get('(garbage collector) :0') || 0) / 1000), programMs: Math.round((self.get('(program) :0') || 0) / 1000),
      callsTop: calls.slice(0, TOP), diag,
    }
    void idle
    results.scenes[name] = r
    writeFileSync(join(OUT, `${LABEL}.json`), JSON.stringify(results, null, 2))
    log('scene', name, `wall=${wallMs}ms cpu=${r.cpuMs}ms longtasks n=${r.longtasks.n} max=${r.longtasks.max}ms heap=${r.heapMB}MB top=${r.selfTop.slice(0, 3).map((x) => `${x.fn}(${x.ms})`).join(' | ')}${diag ? ` diag=${JSON.stringify(diag)}` : ''}`)
  }

  const html = readFileSync(join(DIST, 'renderer/index.html'), 'utf8')
  copyFileSync(join(__dirname, 'world.cjs'), join(DIST, 'renderer/harness-world.js'))
  // Long-task observer installed before the app's own scripts, so boot long tasks are counted too.
  writeFileSync(join(DIST, 'renderer/harness-334.html'), html.replace('<head>', `<head>\n    <script src="./harness-world.js"></script>\n    <script>window.__lt334=[];try{new PerformanceObserver(l=>{for(const e of l.getEntries())window.__lt334.push(e.duration)}).observe({entryTypes:['longtask']})}catch(e){}</script>`))

  await scene('boot', async () => {
    await win.loadFile(join(DIST, 'renderer/harness-334.html'))
    log('loaded; settling', SETTLE_MS)
    await sleep(SETTLE_MS)
  })
  if (!SCENES.includes('boot')) { await win.loadFile(join(DIST, 'renderer/harness-334.html')); await sleep(SETTLE_MS) }

  const probe = await exec(`(() => { const svg = document.querySelector('svg[aria-label="Workspace activity map"]'); const r = svg && svg.getBoundingClientRect(); return { cards: document.querySelectorAll('[data-home-agent]').length, tiles: document.querySelectorAll('g.home-agent-tile').length, nodes: document.querySelectorAll('*').length, svg: r && { x: r.x, y: r.y, w: r.width, h: r.height }, viewBox: svg && svg.getAttribute('viewBox') } })()`)
  results.probe = probe
  log('probe', JSON.stringify(probe))
  if (!probe.svg) { results.error = 'no home map'; results.errors = errors; writeFileSync(join(OUT, `${LABEL}.json`), JSON.stringify(results, null, 2)); app.exit(2); return }
  const cx = Math.round(probe.svg.x + probe.svg.w / 2), cy = Math.round(probe.svg.y + probe.svg.h / 2)
  const mouse = (type, x, y, o = {}) => win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, ...o })
  const wheel = (dy) => win.webContents.sendInputEvent({ type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY: -dy, wheelTicksY: 0, canScroll: true })
  const mutate = (m) => win.webContents.send('h:mutate', m)

  await scene('idle', () => sleep(10000))

  await scene('pan', async () => {
    // Drag on the canvas: 3 s each way, 60 Hz.
    const x0 = probe.svg.x + 40, y0 = probe.svg.y + probe.svg.h - 40
    for (const dir of [1, -1]) {
      mouse('mouseDown', x0 + (dir < 0 ? 600 : 0), y0); await sleep(30)
      for (let i = 1; i <= 180; i++) { mouse('mouseMove', x0 + (dir > 0 ? i * 3.3 : 600 - i * 3.3), y0 - i * (dir > 0 ? 1 : -1), { movementX: 3 * dir, movementY: -dir }); await sleep(16) }
      mouse('mouseUp', x0 + (dir > 0 ? 600 : 0), y0); await sleep(300)
    }
    await sleep(1000)
  })

  await scene('zoom', async () => {
    // Zoom out to 0.15 of the start and back, 3 s each way (Home zooms by exp(-deltaY · 0.0015) per event).
    const events = 180, per = Math.log(1 / 0.15) / 0.0015 / events
    for (const dir of [1, -1]) for (let i = 0; i < events; i++) { wheel(dir * per); await sleep(16) }
    await sleep(1500)
  })

  const idleAgents = fixture.agents.filter((a) => a.state === 'idle')
  await scene('status', async () => {
    // Five single-agent status changes, 4 s apart (the renderer's poll picks each up).
    for (let i = 0; i < 5; i++) { mutate({ op: 'state', paneId: idleAgents[i * 37].paneId, state: i % 2 ? 'idle' : 'working' }); await sleep(4000) }
  })

  await scene('arrive', async () => {
    const big = fixture.agents[0]
    for (let i = 0; i < 2; i++) {
      const n = `arr${i}`
      mutate({ op: 'arrive', agent: { ...big, paneId: `pane-${n}`, tabId: `tab-${n}`, sessionId: `s-${n}`, title: `Agent ${n}`, displayName: `Agent ${n}`, state: 'working', lead: false, role: null, spawnedByPaneId: big.paneId } })
      await sleep(5000)
    }
  })

  const asleep = fixture.agents.filter((a) => a.state === 'unknown')
  await scene('wake', async () => {
    for (let i = 0; i < 3; i++) { const a = asleep[i] ?? idleAgents[200 + i]; mutate({ op: 'state', paneId: a.paneId, state: 'working' }); await sleep(4000) }
  })

  // switch (founder, 5 Oct: the freezes come when he switches to another agent): click six visible cards in turn; a click
  // selects the agent and docks its terminal. Per switch: click → the first frame after it, and the long tasks within 3 s.
  await scene('switch', async () => {
    await exec(`(() => { window.__sw = []; document.addEventListener('click', e => { const t0 = e.timeStamp, lt0 = window.__lt334.length; requestAnimationFrame(() => setTimeout(() => window.__sw.push({ frameMs: Math.round(performance.now() - t0), lt0 }), 0)) }, { capture: true }) })()`)
    const tiles = await exec(`(() => { const svg = document.querySelector('svg[aria-label="Workspace activity map"]'), b = svg.getBoundingClientRect(); return [...svg.querySelectorAll('g.home-agent-tile[data-layout-key]')].map(t => { const r = (t.querySelector('rect.home-map-halo') || t).getBoundingClientRect(); return { key: t.getAttribute('data-layout-key'), role: t.getAttribute('data-role'), work: t.getAttribute('data-work'), x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height } }).filter(t => t.w > 40 && t.h > 20 && t.x > b.x + 30 && t.x < b.right - 30 && t.y > b.y + 70 && t.y < b.bottom - 30) })()`)
    const picks = []
    for (const want of ['lead', 'working', 'asleep', 'idle', 'worker', 'any']) { const t = tiles.find((x) => !picks.includes(x) && (want === 'any' || x.role === want || x.work === want)); if (t) picks.push(t) }
    while (picks.length < 6 && tiles.length > picks.length) picks.push(tiles.find((x) => !picks.includes(x)))
    results.switchTargets = picks.map((t) => `${t.role}/${t.work}`)
    for (const t of picks) {
      mouse('mouseDown', t.x, t.y); await sleep(40); mouse('mouseUp', t.x, t.y)
      await sleep(3000)
    }
    const sw = await exec(`(() => window.__sw.map((s, i, a) => { const lt = window.__lt334.slice(s.lt0, a[i + 1]?.lt0 ?? undefined); return { ...s, longtasks: lt.length, ltMax: Math.round(Math.max(0, ...lt)), ltSum: Math.round(lt.reduce((x, y) => x + y, 0)) } }))()`)
    results.switches = sw
    log('switches', JSON.stringify(results.switchTargets), JSON.stringify(sw))
  })

  results.errors = errors.slice(0, 15)
  writeFileSync(join(OUT, `${LABEL}.json`), JSON.stringify(results, null, 2))
  log('done', join(OUT, `${LABEL}.json`))
  app.exit(0)
})
