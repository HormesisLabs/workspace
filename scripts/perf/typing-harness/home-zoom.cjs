/**
 * Home zoom frame-rate harness (hr-lod). Loads the BUILT production renderer
 * offscreen with the mock preload in founder-fixture mode (the captured Home
 * storage + agents from src/renderer/views/home-captured-140.data.ts), stays on
 * Home, and scrubs zoom with real wheel events: z0 → 0.1 → z0, `--cycles` times.
 *
 * Measures, during the scrub only:
 *   - frame intervals from a rAF loop in the page (fps, p95, max, frames > 25 ms)
 *   - renderer long tasks (count, max)
 *   - the zoom actually reached (read back from the SVG viewBox)
 * and idle behaviour after the scrub: frames painted while nothing changes.
 *
 * Usage (repo root, after `npx electron-vite build`):
 *   node_modules/.bin/electron scripts/perf/typing-harness/home-zoom.cjs \
 *     --label after --out tmp/zoom.json [--expand-all] [--cycles 3] [--scrub-ms 3000] [--profile]
 */
'use strict'
const { app, BrowserWindow } = require('electron')
const { join, resolve } = require('path')
const { mkdtempSync, writeFileSync, mkdirSync, readFileSync, copyFileSync, rmSync, existsSync } = require('fs')
const { tmpdir } = require('os')
const { buildSync } = require('esbuild')

const ROOT = resolve(__dirname, '..', '..', '..')
const argv = process.argv.slice(2)
const arg = (name, def) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : def }
const flag = (name) => argv.includes(`--${name}`)
const LABEL = arg('label', 'run')
const OUT = arg('out', null)
const CYCLES = Number(arg('cycles', 3))
const SCRUB_MS = Number(arg('scrub-ms', 3000)) // one direction
const MIN_ZOOM = Number(arg('min-zoom', 0.1))
const SETTLE_MS = Number(arg('settle', 6000))
const PROFILE = flag('profile')

const bundleDir = mkdtempSync(join(tmpdir(), 'hw-home-zoom-'))
buildSync({ entryPoints: [join(ROOT, 'src/renderer/views/home-captured-140.data.ts')], outfile: join(bundleDir, 'fixture.cjs'), bundle: true, platform: 'node', format: 'cjs', logLevel: 'error' })
const { captured140 } = require(join(bundleDir, 'fixture.cjs'))
// --fixture <file.json>: a fleet in the same shape (e.g. an anonymised capture) instead of captured140.
const fixture = arg('fixture', null) ? JSON.parse(readFileSync(resolve(arg('fixture')), 'utf8')) : structuredClone(captured140)
// --scale N: clone agents into their own saved groups (new panes below the originals) to reach the
// founder's live size (~190 panes) from the 83-agent capture. Saved positions are extended, not moved.
const SCALE = Number(arg('scale', 1))
if (SCALE > 1) {
  const extra = Math.round(fixture.agents.length * (SCALE - 1))
  const originals = fixture.agents.slice()
  // Each clone goes a whole group-height below its original's group, so clones never sit on saved cards.
  const rowsOf = new Map()
  for (const a of originals) {
    const pos = fixture.layout.positions[`node:["pane","${a.paneId}"]`]; if (!pos) continue
    const k = `${a.projectId}::${a.group}`, ys = rowsOf.get(k) ?? new Set(); ys.add(Math.round(pos.y)); rowsOf.set(k, ys)
  }
  for (let i = 0; i < extra; i++) {
    const src = originals[i % originals.length], id = `pane-x${i}`
    const key = `node:["pane","${src.paneId}"]`, pos = fixture.layout.positions[key]
    fixture.agents.push({ ...src, paneId: id, sessionId: `s-${id}`, tabId: `t-${id}`, title: `${src.title} ·${i}`, state: i % 9 === 0 ? 'working' : src.state })
    const rows = rowsOf.get(`${src.projectId}::${src.group}`)?.size ?? 1
    if (pos) fixture.layout.positions[`node:["pane","${id}"]`] = { ...pos, y: pos.y + 104 * rows * (1 + Math.floor(i / originals.length)) }
  }
}
if (flag('expand-all')) {
  // Decision (a) stand-in until the model includes every member: every group explicit, so every agent is on the map.
  fixture.expandedGroups = [...new Set(fixture.agents.map((a) => `${a.projectId}::${a.group?.trim() || 'Ungrouped'}`))]
  fixture.collapsedGroups = []
}
writeFileSync(join(bundleDir, 'fixture.json'), JSON.stringify(fixture))
const wireSrc = join(ROOT, 'src/shared/agent-panes-wire.ts')
if (existsSync(wireSrc)) {
  buildSync({ entryPoints: [wireSrc], outfile: join(bundleDir, 'agent-panes-wire.cjs'), bundle: true, platform: 'node', format: 'cjs', logLevel: 'error' })
  process.env.HW_TYPING_HARNESS_WIRE = join(bundleDir, 'agent-panes-wire.cjs')
}
process.env.HW_TYPING_HARNESS_CFG = JSON.stringify({ fixture: join(bundleDir, 'fixture.json'), bridge: 'on', farStyle: arg('far-style', null) })
// --shots 1,0.6,0.3: after the scrub, zoom to each value and save a PNG next to --out.
const SHOTS = arg('shots', null)
app.setPath('userData', join(bundleDir, 'userData'))
app.disableHardwareAcceleration()

const pct = (xs, p) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))] }

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1600, height: 1000, show: false, webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: false, offscreen: true, backgroundThrottling: false } })
  win.webContents.setFrameRate(60)
  const errors = []
  win.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 3) errors.push(String(e.message).slice(0, 300)) })
  const html = readFileSync(join(ROOT, 'dist/renderer/index.html'), 'utf8')
  copyFileSync(join(__dirname, 'world.cjs'), join(ROOT, 'dist/renderer/harness-world.js'))
  writeFileSync(join(ROOT, 'dist/renderer/harness.html'), html.replace('<head>', '<head>\n    <script src="./harness-world.js"></script>'))
  await win.loadFile(join(ROOT, 'dist/renderer/harness.html'))
  await new Promise((r) => setTimeout(r, SETTLE_MS))

  const probe = await win.webContents.executeJavaScript(`(() => {
    const svg = document.querySelector('svg[aria-label="Workspace activity map"]')
    const r = svg ? svg.getBoundingClientRect() : null
    return { agents: document.querySelectorAll('[data-home-agent]').length, nodes: document.querySelectorAll('*').length, svg: r && { x: r.x, y: r.y, w: r.width, h: r.height }, viewBox: svg && svg.getAttribute('viewBox') }
  })()`)
  if (!probe.svg) { console.log(JSON.stringify({ label: LABEL, error: 'no home map', probe, errors })); app.exit(2); return }

  await win.webContents.executeJavaScript(`(() => {
    window.__zoom = { frames: [], lt: [], zooms: [], on: false, last: 0 }
    try { new PerformanceObserver(l => { if (__zoom.on) for (const e of l.getEntries()) __zoom.lt.push(e.duration) }).observe({ entryTypes: ['longtask'] }) } catch {}
    const loop = (t) => { if (__zoom.on && __zoom.last) __zoom.frames.push(t - __zoom.last); __zoom.last = t; requestAnimationFrame(loop) }
    requestAnimationFrame(loop)
    setInterval(() => { if (!__zoom.on) return; const vb = document.querySelector('svg[aria-label="Workspace activity map"]')?.getAttribute('viewBox'); if (vb) __zoom.zooms.push(${probe.svg.w} / +vb.split(' ')[2]) }, 50)
  })()`)

  if (PROFILE) { win.webContents.debugger.attach('1.3'); await win.webContents.debugger.sendCommand('Profiler.enable'); await win.webContents.debugger.sendCommand('Profiler.setSamplingInterval', { interval: 500 }); await win.webContents.debugger.sendCommand('Profiler.start') }

  // Wheel scrub around the map centre. Home zooms by exp(-deltaY · 0.0015) per event.
  const cx = Math.round(probe.svg.x + probe.svg.w / 2), cy = Math.round(probe.svg.y + probe.svg.h / 2)
  const z0 = probe.svg.w / +probe.viewBox.split(' ')[2]
  const hz = 60, events = Math.round((SCRUB_MS / 1000) * hz)
  const perEvent = Math.log(z0 / MIN_ZOOM) / 0.0015 / events
  // --inject-css '<rules>': attribution by elimination (e.g. hide one layer, drop transitions).
  const CSS = arg('inject-css', null)
  if (CSS) await win.webContents.insertCSS(CSS)
  // --jank-ms N: sensitivity check — N ms of busy work on every wheel event must show up as dropped frames.
  const JANK = Number(arg('jank-ms', 0))
  if (JANK) await win.webContents.executeJavaScript(`document.addEventListener('wheel', () => { const e = performance.now() + ${JANK}; while (performance.now() < e) {} }, { capture: true, passive: true })`)
  await win.webContents.executeJavaScript('__zoom.on = true; __zoom.last = 0')
  const wheel = (dy) => win.webContents.sendInputEvent({ type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY: -dy, wheelTicksY: 0, canScroll: true })
  for (let c = 0; c < CYCLES; c++) for (const dir of [1, -1]) for (let i = 0; i < events; i++) {
    // sendInputEvent's deltaY is the negated DOM WheelEvent.deltaY; wheel(+) zooms out.
    wheel(dir * perEvent)
    await new Promise((r) => setTimeout(r, 1000 / hz))
  }
  await new Promise((r) => setTimeout(r, 400))
  const scrub = await win.webContents.executeJavaScript('(() => { __zoom.on = false; return { frames: __zoom.frames, lt: __zoom.lt, zooms: __zoom.zooms } })()')

  // Idle: nothing changes for 3 s. Count renders by watching the SVG subtree for mutations.
  const idle = await win.webContents.executeJavaScript(`new Promise(res => {
    const svg = document.querySelector('svg[aria-label="Workspace activity map"]'); let muts = 0
    const mo = new MutationObserver(l => { muts += l.length }); mo.observe(svg, { subtree: true, attributes: true, childList: true, characterData: true })
    setTimeout(() => { mo.disconnect(); res({ mutations: muts }) }, 3000)
  })`)

  // no-overlap-any-stop (founder HARD RULE): at each --shots zoom, read every drawn rect from the DOM
  // (real transforms) and count overlaps. Cards, chips, labels, count glyphs, group/project headers
  // and badges may overlap nothing; dots/slivers may overlap only each other (heap / deck).
  const overlapCheck = () => win.webContents.executeJavaScript(`(() => {
    const svg = document.querySelector('svg[aria-label="Workspace activity map"]'); if (!svg) return null
    const box = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom } }
    const items = []
    for (const a of svg.querySelectorAll('.home-lod-agent')) {
      const rep = a.getAttribute('data-lod-rep'), shown = a.querySelector('.home-lod-rep[data-shown="true"]')
      if (!shown) continue
      const target = rep === 'card' ? (shown.querySelector('.home-map-halo') || shown) : shown
      const b = box(target); if (b.r - b.l < 1 || b.b - b.t < 1) continue
      items.push({ id: a.closest('[data-layout-key]')?.getAttribute('data-layout-key') || '?', kind: rep, ...b })
    }
    for (const h of svg.querySelectorAll('.home-map-group-header, .home-map-project-header, .home-lod-group-chip')) { const b = box(h); if (b.r - b.l > 1) items.push({ id: h.closest('[data-layout-key]')?.getAttribute('data-layout-key') || h.className.baseVal || 'header', kind: 'header', ...b }) }
    for (const h of svg.querySelectorAll('.home-human-badge, .home-work-badge')) { const b = box(h); if (b.r - b.l > 1) items.push({ id: 'badge', kind: 'badge', ...b }) }
    const small = (i) => i.kind === 'dot' || i.kind === 'dotbig' || i.kind === 'sliver'
    const hits = []
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
      const a = items[i], c = items[j]
      if (!(a.l < c.r - 0.5 && c.l < a.r - 0.5 && a.t < c.b - 0.5 && c.t < a.b - 0.5)) continue
      if (a.kind === 'badge' && c.kind === 'card' || c.kind === 'badge' && a.kind === 'card') continue // a badge sits inside its own card's corner
      if (a.kind === 'mass' && c.kind === 'mass') continue
      if (a.kind === 'sliver' && c.kind === 'sliver') continue // a deck overlaps by design
      hits.push(a.kind + ':' + a.id + ' x ' + c.kind + ':' + c.id)
    }
    return { items: items.length, byKind: items.reduce((m, i) => (m[i.kind] = (m[i.kind] || 0) + 1, m), {}), overlaps: hits.length, sample: hits.slice(0, 12) }
  })()`)

  const shots = []
  if (SHOTS && OUT) {
    const current = async () => { const vb = await win.webContents.executeJavaScript(`document.querySelector('svg[aria-label="Workspace activity map"]').getAttribute('viewBox')`); return probe.svg.w / +vb.split(' ')[2] }
    for (const target of SHOTS.split(',').map(Number)) {
      for (let i = 0; i < 200; i++) {
        const z = await current()
        if (Math.abs(Math.log(z / target)) < 0.01) break
        wheel(Math.max(-60, Math.min(60, Math.log(z / target) / 0.0015)))
        await new Promise((r) => setTimeout(r, 16))
      }
      await new Promise((r) => setTimeout(r, 900)) // morphs settle
      const image = await win.webContents.capturePage()
      const file = OUT.replace(/\.json$/, '') + `-z${target}.png`
      writeFileSync(file, image.toPNG())
      const probeSel = arg('probe', null)
      const probed = probeSel ? await win.webContents.executeJavaScript(`[...document.querySelectorAll(${JSON.stringify(probeSel)})].slice(0, 12).map(e => { const r = e.getBoundingClientRect(); return { tag: e.tagName, cls: (e.getAttribute('class') || '').slice(0, 40), key: e.getAttribute('data-layout-key') || e.closest('[data-layout-key]')?.getAttribute('data-layout-key'), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), style: (e.getAttribute('style') || '').slice(0, 80) } })`) : undefined
      shots.push({ target, zoom: +(await current()).toFixed(3), file, noOverlap: await overlapCheck(), probed })
    }
  }

  // --scene multiselect (hr-multiselect s1): after the shots, at the last shot's zoom, drive slice 1 with real input
  // events — ⇧-click three cards of one group, drag the selection (ghost + Δ), ⌘Z, Arrange selection from the Layout
  // menu, ⌘A — and save a PNG per step next to --out, with what the page said at each step.
  const scene = []
  if (arg('scene', null) === 'multiselect' && OUT) {
    const exec = (js) => win.webContents.executeJavaScript(js)
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    const snap = async (name, extra = {}) => { const image = await win.webContents.capturePage(); const file = OUT.replace(/\.json$/, '') + `-${name}.png`; writeFileSync(file, image.toPNG()); scene.push({ step: name, file, ...extra }) }
    const mouse = (type, x, y, o = {}) => win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, ...o })
    const click = async (x, y, modifiers = []) => { mouse('mouseDown', x, y, { modifiers }); await sleep(30); mouse('mouseUp', x, y, { modifiers }); await sleep(120) }
    const key = async (keyCode, modifiers = []) => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers }); await sleep(20); win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers }); await sleep(250) }
    const state = () => exec(`({ chip: document.querySelector('.home-scope-chip')?.textContent ?? null, toast: document.querySelector('.home-undo-toast')?.textContent ?? null, selected: document.querySelectorAll('[data-multiselected="true"]').length, ghost: document.querySelectorAll('.home-drag-ghost rect').length, delta: document.querySelector('[data-testid="home-drag-delta"]')?.textContent ?? null, containers: Object.fromEntries([...document.querySelectorAll('.home-container-boundary[data-container-key]')].map(e => [e.getAttribute('data-container-key'), ['x', 'y', 'width', 'height'].map(k => +e.getAttribute(k))])), cards: Object.fromEntries([...document.querySelectorAll('g.home-agent-tile[data-layout-key]')].map(e => [e.getAttribute('data-layout-key'), [+e.getAttribute('data-world-x'), +e.getAttribute('data-world-y')]])) })`)
    const movedCards = (a, b) => Object.keys(a.cards).filter(k => String(a.cards[k]) !== String(b.cards?.[k]))
    // Which container rects (world units, saved-box drawing) differ between two states: the R1 invariant is "none outside the selection".
    const movedContainers = (a, b) => Object.keys(a.containers).filter(k => String(a.containers[k]) !== String(b.containers?.[k]))
    // Card centres from the DOM (client px), keyed by layout key; the biggest group with three card-sized tiles is the subject.
    const tiles = await exec(`(() => { const svg = document.querySelector('svg[aria-label="Workspace activity map"]'), b = svg.getBoundingClientRect(); return [...svg.querySelectorAll('g.home-agent-tile[data-layout-key]')].map(t => { const r = (t.querySelector('rect.home-map-halo') || t).getBoundingClientRect(); return { key: t.getAttribute('data-layout-key'), x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height } }).filter(t => t.w > 60 && t.h > 30 && t.x > b.x + 20 && t.x < b.right - 20 && t.y > b.y + 60 && t.y < b.bottom - 20) })()`)
    const byGroup = new Map()
    for (const a of fixture.agents) { const t = tiles.find((x) => x.key === `node:["pane","${a.paneId}"]`); if (!t) continue; const g = `${a.projectId}::${a.group?.trim() || 'Ungrouped'}`; byGroup.set(g, [...(byGroup.get(g) ?? []), t]) }
    const [group, members] = [...byGroup.entries()].sort((a, b) => b[1].length - a[1].length)[0] ?? [null, []]
    if (members.length >= 3) {
      const [c1, c2, c3] = members
      await snap('ms0-before', { group, cards: members.length })
      // ⇧ on every click: a plain click also inspects, and the detail dock it opens would shift the map under the next click.
      await click(c1.x, c1.y, ['shift']); await click(c2.x, c2.y, ['shift']); await click(c3.x, c3.y, ['shift']); await sleep(300)
      await snap('ms1-selected', await state())
      // Drag the selection by its first card: +140, +60 px in 14 steps, snapshot mid-drag (ghost + Δ), then release.
      mouse('mouseDown', c1.x, c1.y); await sleep(40)
      for (let i = 1; i <= 14; i++) { mouse('mouseMove', c1.x + 10 * i, c1.y + (60 / 14) * i, { movementX: 10, movementY: 4 }); await sleep(16) }
      await sleep(300)
      await snap('ms2-dragging', await state())
      mouse('mouseUp', c1.x + 140, c1.y + 60); await sleep(500)
      await snap('ms3-moved', await state())
      await key('z', ['meta']); await sleep(300)
      const undone = await state()
      await snap('ms4-undone', undone)
      // Arrange selection from the Layout menu: the item names its target.
      const menu = await exec(`(() => { const b = [...document.querySelectorAll('.home-layout-menu > button')].find(x => x.textContent.startsWith('Layout')); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
      await click(menu.x, menu.y); await sleep(200)
      const item = await exec(`(() => { const b = [...document.querySelectorAll('.home-layout-popover [role="menuitem"]')].find(x => x.textContent.startsWith('Arrange ')); if (!b) return null; const r = b.getBoundingClientRect(); return { label: b.textContent, disabled: b.disabled, x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
      await snap('ms5-menu', { item })
      if (item && !item.disabled) { await click(item.x, item.y); await sleep(600) }
      const arranged = await state()
      await snap('ms6-arranged', { ...arranged, noOverlap: await overlapCheck(), containersMovedSinceMs4: movedContainers(undone, arranged), cardsMovedSinceMs4: movedCards(undone, arranged) })
      // A second arrange with something to do: drag the third card out below the group (a single free move), select the
      // three again and Arrange — it fills the free cell next to the unselected card; every other container keeps its rect.
      await key('Escape'); await sleep(200)
      mouse('mouseDown', c3.x, c3.y); await sleep(40)
      for (let i = 1; i <= 12; i++) { mouse('mouseMove', c3.x + 4 * i, c3.y + 20 * i, { movementX: 4, movementY: 20 }); await sleep(16) }
      mouse('mouseUp', c3.x + 48, c3.y + 240); await sleep(500)
      const scattered = await state()
      await snap('ms8-scattered', scattered)
      await click(c1.x, c1.y, ['shift']); await click(c2.x, c2.y, ['shift']); await click(c3.x + 48, c3.y + 240, ['shift']); await sleep(300)
      await snap('ms9-reselected', await state())
      await key('a', ['control', 'alt']); await sleep(600)
      const arranged2 = await state()
      await snap('ms10-arranged-back', { ...arranged2, noOverlap: await overlapCheck(), containersMovedSinceMs8: movedContainers(scattered, arranged2), cardsMovedSinceMs8: movedCards(scattered, arranged2) })
      // ⌘A needs focus on the map: a click on empty canvas (top-left of the svg) gives it and clears the selection first.
      await click(probe.svg.x + 12, probe.svg.y + 60); await sleep(200)
      await key('a', ['meta']); await sleep(300)
      await snap('ms7-select-all', await state())
      await key('Escape'); await sleep(200)
    } else scene.push({ step: 'skipped', reason: 'no group with three card-sized tiles in view', tiles: tiles.length })
  }

  let profileTop = null
  if (PROFILE) {
    const { profile } = await win.webContents.debugger.sendCommand('Profiler.stop')
    const self = new Map(), byId = new Map(profile.nodes.map((n) => [n.id, n])), dt = profile.timeDeltas
    profile.samples.forEach((id, i) => { const f = byId.get(id).callFrame; const k = `${f.functionName || '(anon)'} ${(f.url || '').split('/').pop()}:${f.lineNumber + 1}`; self.set(k, (self.get(k) || 0) + (dt[i] || 0)) })
    const total = [...self.values()].reduce((a, b) => a + b, 0)
    profileTop = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([fn, us]) => ({ fn, ms: Math.round(us / 1000), pct: +(100 * us / total).toFixed(1) }))
    if (OUT) writeFileSync(OUT.replace(/\.json$/, '') + '.cpuprofile', JSON.stringify(profile))
  }

  const f = scrub.frames
  const result = {
    label: LABEL, fixtureAgents: fixture.agents.length, scale: SCALE, expandAll: flag('expand-all'), probe,
    scrub: { cycles: CYCLES, msPerDirection: SCRUB_MS, zoomFrom: +z0.toFixed(3), zoomMin: +Math.min(...scrub.zooms).toFixed(3), zoomMax: +Math.max(...scrub.zooms).toFixed(3) },
    frames: { n: f.length, fps: +(1000 / (f.reduce((a, b) => a + b, 0) / Math.max(1, f.length))).toFixed(1), p50: +pct(f, 50).toFixed(1), p95: +pct(f, 95).toFixed(1), max: +Math.max(0, ...f).toFixed(1), over25ms: f.filter((x) => x > 25).length, over50ms: f.filter((x) => x > 50).length },
    longtasks: { n: scrub.lt.length, max: Math.round(Math.max(0, ...scrub.lt)), totalMs: Math.round(scrub.lt.reduce((a, b) => a + b, 0)) },
    idle, shots, scene, errors: errors.slice(0, 10), profileTop,
  }
  const text = JSON.stringify(result, null, 2)
  if (OUT) { mkdirSync(resolve(OUT, '..'), { recursive: true }); writeFileSync(OUT, text) }
  console.log(text)
  try { rmSync(bundleDir, { recursive: true, force: true }) } catch {}
  // --gate: required — any overlap at any shot, or fps under 55, fails the run.
  if (flag('gate')) {
    const overlaps = shots.reduce((n, s) => n + (s.noOverlap?.overlaps ?? 0), 0)
    if (overlaps > 0 || result.frames.fps < 55) { console.error(`GATE FAILED: overlaps=${overlaps} fps=${result.frames.fps}`); app.exit(1); return }
  }
  app.exit(0)
})
