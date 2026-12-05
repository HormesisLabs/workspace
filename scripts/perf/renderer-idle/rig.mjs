#!/usr/bin/env node
/**
 * 553 · Renderer idle CPU on a realistic fleet, in the REAL app (a secondary instance; never the founder's).
 *
 *   node scripts/perf/renderer-idle/rig.mjs --app <dir with dist/ + package.json> --base <scratch dir> \
 *        [--live 52] [--working 13] [--asleep 196] [--archived 1138] [--views 1179] [--visit 52]
 *        [--seconds 30] [--settle 30] [--view pane|home] [--profile] [--census] [--label name] [--keep]
 *
 * What it builds (all under --base, which must be in the system temp folder):
 *   - the app's own userData with a seeded workspace.db: 13 projects sized like the founder's (31 Oct), live Claude
 *     tabs, asleep ones (archived, reason idle), archive-tier ones, and preview (view) tabs; no private data;
 *   - a `claude` on the panes' PATH (rig zsh dotfiles) that replays a recorded Claude 2.1.316 turn
 *     (fake-claude.cjs + claude-working.fixture.json); `--working` of the live panes loop the working segment;
 *   - the delivery soak's invisible-window guard plus rig-main.cjs (renderer pid, IPC census, clean quit).
 * Then: boot, let restore run, open (`--visit`) live tabs one by one through /api/tabs/:id/activate so each owns a
 * mounted terminal (as a founder's clicking around leaves them), end on a live agent pane (or Home), settle, and
 * measure for `--seconds`:
 *   1. renderer CPU from the renderer process's cputime (ps), whole window, plus per-second spread;
 *   2. with --profile, a CDP CPU profile over a second window of the same length (self time by function);
 *   3. with --census, the IPC census over a third window (messages/s and bytes/s per channel, both directions).
 * Output: <base>/<label>/result.json (+ profile.cpuprofile). Exit 2 = the rig could not run.
 */
import { spawn, execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync, copyFileSync, chmodSync, openSync, realpathSync, cpSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir, loadavg } from 'node:os'
import { randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { RIG_WINDOW_JS, rigWindowProblems, appEnv } from '../../delivery-soak-lib.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const argv = process.argv.slice(2)
const arg = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d }
const flag = (k) => argv.includes(`--${k}`)
const cfg = {
  app: resolve(arg('app', resolve(HERE, '../../..'))),
  base: resolve(arg('base', '')),
  live: Number(arg('live', 52)), working: Number(arg('working', 13)), asleep: Number(arg('asleep', 196)),
  archived: Number(arg('archived', 1138)), views: Number(arg('views', 1179)), visit: Number(arg('visit', 52)),
  seconds: Number(arg('seconds', 30)), settle: Number(arg('settle', 30)), view: arg('view', 'pane'),
  profile: flag('profile'), census: flag('census'), label: arg('label', 'run'), keep: flag('keep'),
  fleet: arg('fleet', null) && resolve(arg('fleet')), trace: Number(arg('trace', 0)),
  // The rig window is invisible (opacity 0); macOS may treat it as occluded, and Chromium then stops frames and rAF.
  // The founder's window is in front, so the rig keeps its renderer foreground unless --occluded is given.
  occluded: flag('occluded'),
  churn: Number(arg('churn', 0)), sampleEvery: Number(arg('sample-every', 10)),
  // Keys per second typed into the visible terminal during every measured window (0 = rest). The founder's slow
  // window was 80–99 % native while he typed, and < 20 % after (his 60 s profile, 31 Oct).
  type: Number(arg('type', 0)),
  invalidations: flag('invalidations'),
  // Experiment: every CSS animation/transition off (an injected style) before measuring, to size what animation costs.
  noAnimations: flag('no-animations') ? 'all' : arg('disable', null), // all | animations | transitions
  ax: flag('ax'), // experiment: renderer accessibility ON, as an active macOS accessibility client makes it
  css: arg('css', null), // experiment: inject this CSS before measuring (e.g. '.animate-pulse{animation:none!important}')
  motionCensus: Number(arg('motion-census', 0)), // seconds: which elements transition/animate at rest, by class and property
  mutationCensus: Number(arg('mutation-census', 0)), // seconds: DOM writes at rest (attributes/text/children, same value or not)
  animTime: Number(arg('anim-time', 0)), // seconds: share of time each animation/transition is running (sampled every 50 ms)
  clipResumes: Number(arg('clip-resumes', 0)), // n: PNG frames of one working card across its next n idle → working changes
  clipRealStart: flag('clip-real-start'), // freeze that card's fake agent 65 s first, so the first clip is a real start
  reducedMotion: flag('reduced-motion'), // measure as a Reduce-motion user (CDP media emulation on the measuring session)
  layers: flag('layers'), // compositor layer census (CDP LayerTree): count, reasons, owning elements
  steady: flag('steady'), // working agents never pause (long turns, as the founder's 13): steady working state
}
class RigError extends Error {}
const log = (...a) => console.error(`[rig ${new Date().toISOString().slice(11, 19)}]`, ...a)

// The founder's projects by tab count (31 Oct, read-only GET of /api/tabs/list); names are made up.
const PROJECT_WEIGHTS = [1129, 801, 425, 60, 49, 27, 24, 22, 17, 16, 4, 1, 1]
const GROUPS = ['Lead', 'Frontend', 'Backend', 'Testing', 'Infra', 'Research', 'Docs', 'Ops']

function freePort(avoid = []) {
  for (let i = 0; i < 20; i++) {
    const r = spawnSync(process.execPath, ['-e', "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{process.stdout.write(String(s.address().port));s.close()})"], { encoding: 'utf8' })
    const p = Number(r.stdout)
    if (p && p !== 7020 && !avoid.includes(p)) return p
  }
  throw new RigError('no free port')
}

function http(port, method, path, body, key) {
  return new Promise((ok, bad) => {
    const data = body == null ? null : JSON.stringify(body)
    const req = httpRequest({ hostname: '127.0.0.1', port, path, method, timeout: 60_000,
      headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) } }, (res) => {
      let buf = ''
      res.on('data', (c) => { buf += c })
      res.on('end', () => { let json = null; try { json = JSON.parse(buf) } catch { json = buf } ok({ status: res.statusCode, json }) })
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', bad)
    if (data) req.write(data)
    req.end()
  })
}

async function until(fn, ms, every = 500) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) return null
    await sleep(every)
  }
}

// ── the rig folder ─────────────────────────────────────────────────────────
function setup() {
  if (!cfg.base) throw new RigError('--base <scratch dir> is required')
  const tmp = realpathSync(tmpdir())
  if (!realpathSync(dirname(cfg.base)).startsWith(tmp) && !cfg.base.startsWith('/private/tmp/') && !cfg.base.startsWith(tmp)) throw new RigError(`--base must be under the system temp folder (${tmp})`)
  const d = {
    base: cfg.base, userData: join(cfg.base, 'userData'), bin: join(cfg.base, 'bin'), nodeAs: join(cfg.base, 'node-as'),
    zdot: join(cfg.base, 'zdot'), projects: join(cfg.base, 'projects'), run: join(cfg.base, cfg.label),
  }
  for (const p of Object.values(d)) mkdirSync(p, { recursive: true })
  copyFileSync(join(HERE, 'claude-working.fixture.json'), join(d.base, 'fixture.json'))
  copyFileSync(join(HERE, 'fake-claude.cjs'), join(d.base, 'fake-claude.cjs'))
  // argv[0] must end in /claude (claude-discovery AGENT_COMM): node, exec'd through a symlink named claude.
  // Codex panes run the same replay under a `codex` name (a rig must never start the real CLI).
  for (const name of ['claude', 'codex']) {
    const nodeLink = join(d.nodeAs, name)
    rmSync(nodeLink, { force: true })
    symlinkSync(process.execPath, nodeLink)
    writeFileSync(join(d.bin, name), `#!/bin/sh\n# 553 rig ${name} (generated)\nexec ${JSON.stringify(nodeLink)} ${JSON.stringify(join(d.base, 'fake-claude.cjs'))} "$@"\n`)
    chmodSync(join(d.bin, name), 0o755)
  }
  writeFileSync(join(d.zdot, '.zshenv'), '# 553 rig\n')
  writeFileSync(join(d.zdot, '.zprofile'), '# 553 rig\n')
  writeFileSync(join(d.zdot, '.zshrc'), `# 553 rig\nexport PATH=${JSON.stringify(d.bin)}:"$PATH"\nPS1='rig %# '\n`)
  writeFileSync(join(d.base, 'rig-window.cjs'), RIG_WINDOW_JS)
  copyFileSync(join(HERE, 'rig-main.cjs'), join(d.base, 'rig-main.cjs'))
  return d
}

// ── the app ────────────────────────────────────────────────────────────────
class App {
  constructor(d, ids) { this.d = d; this.ids = ids; this.proc = null }
  async start(tag) {
    const d = this.d
    for (const f of ['quit', 'status.json', 'window.json', 'census.json', 'census.on']) rmSync(join(d.base, f), { force: true })
    this.port = freePort()
    this.cdp = freePort([this.port])
    const env = appEnv(process.env, { userData: d.userData, port: this.port, zdot: d.zdot })
    delete env.ELECTRON_RUN_AS_NODE
    Object.assign(env, {
      NODE_OPTIONS: `--require ${JSON.stringify(join(d.base, 'rig-window.cjs'))} --require ${JSON.stringify(join(d.base, 'rig-main.cjs'))}`,
      HW_SOAK_WINDOW_STATUS: join(d.base, 'window.json'), RIG_STATUS: join(d.base, 'status.json'), RIG_CENSUS: join(d.base, 'census.json'),
      RIG_CENSUS_ON: join(d.base, 'census.on'), RIG_QUIT: join(d.base, 'quit'),
      RIG_FIXTURE: join(d.base, 'fixture.json'), RIG_WORKING_IDS: this.ids.working.join(','), ...(cfg.steady ? { RIG_STEADY: '1' } : {}),
      ...(cfg.ax ? { RIG_AX: '1' } : {}),
      HW_SILENT: '1', // 553: no native notifications, muted windows (rig-main.cjs stubs the same for an unpatched build)
    })
    const electron = join(cfg.app, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
    if (!existsSync(electron)) throw new RigError(`no Electron at ${electron}`)
    if (!existsSync(join(cfg.app, 'dist/main/index.js'))) throw new RigError(`${cfg.app} has no build`)
    const fd = openSync(join(d.base, `electron-${tag}.log`), 'a')
    const switches = cfg.occluded ? [] : ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling']
    this.proc = spawn(electron, [cfg.app, `--remote-debugging-port=${this.cdp}`, ...switches], { cwd: cfg.app, env, detached: true, stdio: ['ignore', fd, fd] })
    this.pgid = this.proc.pid
    this.exited = false
    this.proc.on('exit', () => { this.exited = true })
    const keyPath = join(d.userData, 'api-key')
    const up = await until(async () => {
      if (this.exited) throw new RigError(`the app exited during startup (electron-${tag}.log)`)
      const r = await http(this.port, 'GET', '/api/agents/active', null, 'rig-bootstrap').catch(() => null)
      return r && existsSync(keyPath)
    }, 120_000, 1000)
    if (!up) throw new RigError('the API never answered')
    this.key = readFileSync(keyPath, 'utf8').trim()
    const st = await until(() => { try { const s = JSON.parse(readFileSync(join(d.base, 'status.json'), 'utf8')); return s.renderers?.length ? s : null } catch { return null } }, 60_000)
    if (!st) throw new RigError('no renderer pid reported')
    const r = st.renderers[st.renderers.length - 1]
    this.rendererPid = r.pid
    // Fail closed on sound: a rig that could play a notification or a chime on the founder's Mac does not run.
    if (r.muted !== true || r.notifications !== false) { await this.stop(); throw new RigError(`rig is not silent (muted ${r.muted}, notifications ${r.notifications})`) }
    await this.assertInvisible()
    log(`app up (${tag}): pid ${this.pgid}, api ${this.port}, cdp ${this.cdp}, renderer ${this.rendererPid}`)
  }
  async assertInvisible() {
    const read = () => { try { return JSON.parse(readFileSync(join(this.d.base, 'window.json'), 'utf8')) } catch { return null } }
    const st = await until(() => { const s = read(); return s?.windows?.some((w) => w.shown) ? s : null }, 30_000) ?? read()
    const problems = rigWindowProblems(st)
    if (problems.length) { await this.stop(); throw new RigError(`rig window may be on screen: ${problems.join('; ')}`) }
  }
  api(method, path, body) { return http(this.port, method, path, body, this.key) }
  async stop() {
    if (!this.proc || this.exited) return
    writeFileSync(join(this.d.base, 'quit'), '1')
    await until(() => this.exited, 20_000, 250)
    let left = []
    try { left = execFileSync('pgrep', ['-g', String(this.pgid)], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number) } catch { /* none */ }
    for (const p of left) { try { process.kill(p, 'SIGKILL') } catch { /* gone */ } }
    // The fleet's claudes run in their own sessions: kill by the rig's unique script path, exact pids.
    let fakes = []
    try { fakes = execFileSync('pgrep', ['-f', join(this.d.base, 'fake-claude.cjs')], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number) } catch { /* none */ }
    for (const p of fakes) { try { process.kill(p, 'SIGKILL') } catch { /* gone */ } }
    await until(() => this.exited, 5_000, 250)
    this.proc = null
  }
}

// ── seed ───────────────────────────────────────────────────────────────────
function seed(d) {
  const db = join(d.userData, 'workspace.db')
  if (!existsSync(db)) throw new RigError('no workspace.db after the bootstrap boot')
  const now = Date.now()
  const iso = new Date(now).toISOString()
  const q = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`)
  const sql = ['BEGIN;', 'DELETE FROM terminal_tabs;']
  const projects = PROJECT_WEIGHTS.map((w, i) => ({ id: `rigdom-${i}`, name: `Rig project ${i}`, path: join(d.projects, `p${i}`), w }))
  for (const p of projects) {
    mkdirSync(p.path, { recursive: true })
    sql.push(`INSERT OR REPLACE INTO domains (id, name, project_path, is_active, pressure, momentum, health_status, created_at, default_pane_kind) VALUES (${q(p.id)}, ${q(p.name)}, ${q(p.path)}, 1, 0, 0, 'healthy', ${q(iso)}, 'claude');`)
  }
  const total = PROJECT_WEIGHTS.reduce((a, b) => a + b, 0)
  // Live tabs round-robin across the busiest projects; the rest by weight.
  let cursor = 0
  const pickProject = () => {
    let r = (cursor++ * 2654435761) % total
    for (const p of projects) { if (r < p.w) return p; r -= p.w }
    return projects[0]
  }
  const ids = { live: [], working: [] }
  let n = 0
  const tab = (kind, i) => {
    const p = kind === 'live' ? projects[i % 4] : pickProject()
    const tabId = `rigtab-${kind}-${i}`
    const paneId = `rigpane-${kind}-${i}`
    const group = GROUPS[(n++) % GROUPS.length]
    let leaf
    if (kind === 'view') {
      leaf = { id: paneId, kind: 'leaf', sessionId: `view-${i}`, paneKind: 'view', viewKind: 'preview', viewState: { path: join(p.path, `report-${i}.md`) }, title: `report-${i}.md` }
    } else {
      const conv = randomUUID()
      const cwd = kind === 'live' && i < cfg.working ? join(p.path, `w-${i}`) : p.path
      mkdirSync(cwd, { recursive: true })
      leaf = {
        id: paneId, kind: 'leaf', sessionId: `rigsess-${kind}-${i}`, paneKind: 'claude', cwd, cols: 120, rows: 40,
        title: `✳ Rig agent ${kind} ${i}`, claudeSessionId: conv, agentIdentity: { name: `Agent ${kind} ${i}`, role: group, source: 'automatic' },
        lastWorkAt: now - (i + 1) * 60_000,
      }
      if (kind === 'asleep') leaf.archived = { at: now - 3_600_000, reason: 'idle' }
      if (kind === 'archived') leaf.archived = { at: now - 3 * 86_400_000, reason: 'idle', archivedTierAt: now - 2 * 86_400_000 }
      if (kind === 'live') { ids.live.push({ tabId, conv }); if (i < cfg.working) ids.working.push(conv) }
    }
    const meta = { group: kind === 'view' ? null : group, lastInteractionAt: now - (i + 1) * 30_000 }
    sql.push(`INSERT INTO terminal_tabs (id, domain_id, title, cwd, tree, active_pane_id, position, meta, created_at) VALUES (${q(tabId)}, ${q(p.id)}, ${q(leaf.title)}, ${q(p.path)}, ${q(JSON.stringify(leaf))}, ${q(paneId)}, ${n}, ${q(JSON.stringify(meta))}, ${q(iso)});`)
  }
  if (cfg.fleet) seedFleet(d, sql, q, now, iso, ids)
  else {
    for (let i = 0; i < cfg.live; i++) tab('live', i)
    for (let i = 0; i < cfg.asleep; i++) tab('asleep', i)
    for (let i = 0; i < cfg.archived; i++) tab('archived', i)
    for (let i = 0; i < cfg.views; i++) tab('view', i)
  }
  sql.push('COMMIT;')
  writeFileSync(join(d.base, 'seed.sql'), sql.join('\n'))
  execFileSync('sqlite3', [db, `.read ${join(d.base, 'seed.sql')}`])
  writeFileSync(join(d.base, 'ids.json'), JSON.stringify(ids))
  return ids
}

/**
 * `--fleet <dir>`: the founder's fleet SHAPE from a read-only capture (agents-active.json = GET /api/agents/active,
 * tabs-list.json = GET /api/tabs/list, layout.json = his hw.home.layout.v1 from a leveldb WAL copy). His pane, tab and
 * project ids are kept so his saved Home layout applies; every title, name and folder is replaced (`Agent n`,
 * `Project n`, rig folders). Live (live/stuck) panes restore live, `working` ones get a `w-<n>` folder, asleep ones
 * are archived (idle), the rest are archive-tier; view tabs become preview tabs of rig files.
 */
function seedFleet(d, sql, q, now, iso, ids) {
  const agents = JSON.parse(readFileSync(join(cfg.fleet, 'agents-active.json'), 'utf8')).agents
  const tabs = JSON.parse(readFileSync(join(cfg.fleet, 'tabs-list.json'), 'utf8'))
  const projectIds = [...new Set([...tabs.map((t) => t.projectId), ...agents.map((a) => a.projectId)].filter(Boolean))]
  const pathOf = new Map()
  projectIds.forEach((id, i) => {
    const path = join(d.projects, `p${i}`)
    mkdirSync(path, { recursive: true })
    pathOf.set(id, path)
    sql.push(`INSERT OR REPLACE INTO domains (id, name, project_path, is_active, pressure, momentum, health_status, created_at, default_pane_kind) VALUES (${q(id)}, ${q(`Project ${i}`)}, ${q(path)}, 1, 0, 0, 'healthy', ${q(iso)}, 'claude');`)
  })
  sql.push(`DELETE FROM domains WHERE id LIKE 'rigdom-%';`)
  const byTab = new Map()
  for (const a of agents) { if (!a.tabId || !a.paneId) continue; (byTab.get(a.tabId) ?? byTab.set(a.tabId, []).get(a.tabId)).push(a) }
  let n = 0, w = 0
  for (const [tabId, panes] of byTab) {
    const projectId = panes[0].projectId ?? projectIds[0]
    const base = pathOf.get(projectId) ?? join(d.projects, 'p0')
    const leaves = panes.map((a) => {
      const i = n++
      const live = a.liveness === 'live' || a.liveness === 'stuck'
      const working = live && a.state === 'working'
      const cwd = working ? join(base, `w-${w++}`) : base
      mkdirSync(cwd, { recursive: true })
      const kind = a.kind === 'codex' ? 'codex' : 'claude'
      const leaf = {
        id: a.paneId, kind: 'leaf', sessionId: a.sessionId ?? `rigsess-${i}`, paneKind: kind, cwd, cols: 120, rows: 40,
        title: `Agent ${i}`, agentIdentity: a.agentIdentity ? { name: `Agent ${i}`, role: a.agentIdentity.role, source: a.agentIdentity.source ?? 'automatic' } : undefined,
        ...(kind === 'claude' ? { claudeSessionId: randomUUID() } : {}),
        ...(a.spawnedByPaneId ? { spawnedByPaneId: a.spawnedByPaneId } : {}),
        lastWorkAt: a.lastActivityAt ?? now - (i + 1) * 60_000,
      }
      if (!live) leaf.archived = a.state === 'asleep' ? { at: now - 3_600_000, reason: 'idle' } : { at: now - 3 * 86_400_000, reason: 'idle', archivedTierAt: now - 2 * 86_400_000 }
      if (!live && a.state === 'asleep') (ids.asleep ??= []).push({ tabId, paneId: a.paneId })
      if (live) { ids.live.push({ tabId, paneId: a.paneId }); if (working) ids.working.push(a.paneId) }
      return leaf
    })
    let tree = leaves[0]
    for (let k = 1; k < leaves.length; k++) tree = { id: `split-${tabId}-${k}`, kind: 'branch', direction: 'right', a: tree, b: leaves[k] }
    const meta = { group: panes[0].group ?? null, lastInteractionAt: panes[0].lastActivityAt ?? now }
    sql.push(`INSERT INTO terminal_tabs (id, domain_id, title, cwd, tree, active_pane_id, position, meta, created_at) VALUES (${q(tabId)}, ${q(projectId)}, ${q(leaves[0].title)}, ${q(base)}, ${q(JSON.stringify(tree))}, ${q(leaves[0].id)}, ${n}, ${q(JSON.stringify(meta))}, ${q(iso)});`)
  }
  let v = 0
  for (const t of tabs) {
    if (t.activePaneKind !== 'view' || byTab.has(t.tabId)) continue
    const base = pathOf.get(t.projectId) ?? join(d.projects, 'p0')
    const leaf = { id: `rigview-${v}`, kind: 'leaf', sessionId: `view-${v}`, paneKind: 'view', viewKind: 'preview', viewState: { path: join(base, `report-${v}.md`) }, title: `report-${v}.md` }
    sql.push(`INSERT INTO terminal_tabs (id, domain_id, title, cwd, tree, active_pane_id, position, meta, created_at) VALUES (${q(t.tabId)}, ${q(t.projectId)}, ${q(leaf.title)}, ${q(base)}, ${q(JSON.stringify(leaf))}, ${q(leaf.id)}, ${n + v}, ${q(JSON.stringify({ group: null }))}, ${q(iso)});`)
    v++
  }
  log(`fleet: ${byTab.size} agent tabs (${ids.live.length} live, ${ids.working.length} working), ${v} view tabs, ${projectIds.length} projects`)
}

// ── CDP ────────────────────────────────────────────────────────────────────
async function cdpPage(port) {
  const pages = await new Promise((ok, bad) => {
    httpRequest({ hostname: '127.0.0.1', port, path: '/json/list' }, (res) => { let b = ''; res.on('data', (c) => { b += c }); res.on('end', () => ok(JSON.parse(b))) }).on('error', bad).end()
  })
  const want = realpathSync(join(cfg.app, 'dist/renderer/index.html'))
  const page = pages.find((p) => { try { return p.type === 'page' && realpathSync(fileURLToPath(p.url.split(/[?#]/)[0])) === want } catch { return false } })
  if (!page) throw new RigError(`no CDP page for ${want} on ${port} (another app on this port?)`)
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = bad })
  let id = 0
  const waiting = new Map()
  const listeners = new Map()
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data)
    if (msg.id && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id) }
    else if (msg.method) for (const fn of listeners.get(msg.method) ?? []) fn(msg.params)
  }
  const send = (method, params = {}) => new Promise((ok, bad) => { const i = ++id; waiting.set(i, (m) => (m.error ? bad(new Error(`${method}: ${m.error.message}`)) : ok(m.result))); ws.send(JSON.stringify({ id: i, method, params })) })
  const on = (method, fn) => { (listeners.get(method) ?? listeners.set(method, []).get(method)).push(fn) }
  return { send, on, close: () => ws.close() }
}

const cputime = (pid) => {
  const t = execFileSync('ps', ['-o', 'time=', '-p', String(pid)], { encoding: 'utf8' }).trim() // [[dd-]hh:]mm:ss.cc
  const parts = t.split(/[:-]/).map(Number)
  return parts.reduce((acc, v) => acc * 60 + v, 0)
}

async function cpuWindow(pid, seconds) {
  const per = []
  const t0 = cputime(pid), w0 = Date.now()
  let prev = t0, pw = w0
  for (let s = 0; s < seconds; s++) {
    await sleep(1000)
    const c = cputime(pid), w = Date.now()
    per.push((c - prev) / ((w - pw) / 1000))
    prev = c; pw = w
  }
  const total = (prev - t0) / ((pw - w0) / 1000)
  const sorted = [...per].sort((a, b) => a - b)
  return { pctOfCore: +(100 * total).toFixed(1), p50: +(100 * sorted[Math.floor(sorted.length / 2)]).toFixed(1), max: +(100 * sorted[sorted.length - 1]).toFixed(1), load1: +loadavg()[0].toFixed(1) }
}

function topSelf(profile, n = 40) {
  const byId = new Map(profile.nodes.map((x) => [x.id, x]))
  const self = new Map()
  const dt = profile.timeDeltas
  profile.samples.forEach((sid, i) => {
    const f = byId.get(sid).callFrame
    const key = `${f.functionName || '(anon)'} ${(f.url || '').split('/').pop()}:${f.lineNumber + 1}`
    self.set(key, (self.get(key) || 0) + (dt[i] || 0))
  })
  const total = [...self.values()].reduce((a, b) => a + b, 0)
  return { totalMs: Math.round(total / 1000), top: [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([fn, us]) => ({ fn, ms: Math.round(us / 1000), pct: +(100 * us / total).toFixed(1) })) }
}

/** Runs IN the renderer (serialized with toString): structuredClone / JSON counters, stringify callers, long tasks. */
function installRendererProbe() {
  const c = window.__rigCensus = { clone: { n: 0, ms: 0 }, stringify: { n: 0, ms: 0, chars: 0 }, parse: { n: 0, ms: 0, chars: 0 }, longtasks: { n: 0, ms: 0, max: 0 }, since: performance.now(), callers: {} }
  const sc = window.structuredClone
  window.structuredClone = function (v, o) { const t = performance.now(); try { return sc.call(this, v, o) } finally { c.clone.n++; c.clone.ms += performance.now() - t } }
  const st = JSON.stringify, pa = JSON.parse
  JSON.stringify = function (...a) {
    const t = performance.now()
    const r = st.apply(JSON, a)
    c.stringify.n++; c.stringify.ms += performance.now() - t
    const n = r ? r.length : 0
    c.stringify.chars += n
    if (n > 2000 || (c.stringify.n % 64) === 0) {
      const f = (new Error().stack || '').split('\n')[2] || '?'
      const k = f.replace(/^\s*at /, '').replace(/\(.*\/([^/]+:\d+):\d+\)/, '$1').slice(0, 90)
      const e = c.callers[k] ?? (c.callers[k] = { n: 0, chars: 0, big: 0 })
      e.n++; e.chars += n; if (n > 2000) e.big++
    }
    return r
  }
  JSON.parse = function (s, r) { const t = performance.now(); try { return pa.call(JSON, s, r) } finally { c.parse.n++; c.parse.ms += performance.now() - t; c.parse.chars += typeof s === 'string' ? s.length : 0 } }
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) { c.longtasks.n++; c.longtasks.ms += e.duration; if (e.duration > c.longtasks.max) c.longtasks.max = e.duration } }).observe({ entryTypes: ['longtask'] }) } catch { /* no observer */ }
}
function readRendererProbe() {
  const c = window.__rigCensus
  const s = (performance.now() - c.since) / 1000
  const r = (x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, +(v / s).toFixed(1)]))
  return {
    seconds: +s.toFixed(1), perSec: { clone: r(c.clone), stringify: r(c.stringify), parse: r(c.parse), longtasks: r(c.longtasks) }, longtaskMax: Math.round(c.longtasks.max),
    stringifyCallers: Object.entries(c.callers).sort((a, b) => b[1].chars - a[1].chars).slice(0, 15).map(([k, v]) => ({ at: k, sampled: v.n, big: v.big, kbPerSec: +(v.chars / s / 1024).toFixed(1) })),
  }
}

/** Runs IN the renderer: DOM size, terminals, window geometry, and the CSS animations that are running now. */
function domCensus() {
  const anims = document.getAnimations().filter((a) => a.playState === 'running' || a.playState === 'pending')
  const byName = {}
  for (const a of anims) {
    const t = a.effect && a.effect.target
    const visible = !!(t && t.isConnected && t.getClientRects().length)
    const k = `${a.animationName || a.constructor.name}${visible ? '' : ' (hidden)'} ${t && t.className && typeof t.className === 'string' ? t.className.split(' ')[0] : t ? t.tagName : ''}`
    byName[k] = (byName[k] || 0) + 1
  }
  const smil = document.querySelectorAll('animate, animateTransform, animateMotion, set').length
  const allAnims = document.getAnimations()
  const byState = {}
  for (const a of allAnims) byState[a.playState] = (byState[a.playState] || 0) + 1
  return {
    smil, animationsByState: byState,
    visibility: document.visibilityState, focus: document.hasFocus(),
    xterms: document.querySelectorAll('.xterm').length, visibleXterms: [...document.querySelectorAll('.xterm')].filter((x) => x.getClientRects().length).length, nodes: document.getElementsByTagName('*').length, canvases: document.getElementsByTagName('canvas').length,
    window: [innerWidth, innerHeight, devicePixelRatio], path: location.pathname.slice(-40), runningAnimations: anims.length,
    animations: Object.entries(byName).sort((a, b) => b[1] - a[1]).slice(0, 12),
  }
}

/** A short Chromium trace of the renderer: busy ms/s per thread (top-level tasks), and the main thread's split by event. */
async function traceThreads(page, pid, seconds) {
  const events = []
  page.on('Tracing.dataCollected', (p) => { for (const e of p.value) events.push(e) })
  const done = new Promise((ok) => page.on('Tracing.tracingComplete', ok))
  const cats = ['toplevel', 'devtools.timeline', 'disabled-by-default-devtools.timeline', 'blink', 'cc', 'gpu', 'v8', 'ipc', 'mojom']
  if (cfg.invalidations) cats.push('disabled-by-default-devtools.timeline.invalidationTracking', 'disabled-by-default-devtools.timeline.stack')
  await page.send('Tracing.start', { traceConfig: { includedCategories: cats, recordMode: 'recordAsMuchAsPossible' }, transferMode: 'ReportEvents' })
  await sleep(seconds * 1000)
  await page.send('Tracing.end')
  await done
  const names = new Map()
  for (const e of events) if (e.ph === 'M' && e.name === 'thread_name') names.set(`${e.pid}:${e.tid}`, e.args.name)
  const mine = events.filter((e) => e.pid === pid && e.ph === 'X' && typeof e.dur === 'number')
  const busy = {}
  const mainSplit = {}
  for (const e of mine) {
    const thread = names.get(`${e.pid}:${e.tid}`) || String(e.tid)
    if (e.cat.includes('toplevel') && /RunTask|ThreadControllerImpl::RunTask|TaskQueueManager/.test(e.name)) busy[thread] = (busy[thread] || 0) + e.dur
    if (thread === 'CrRendererMain' && /timeline/.test(e.cat)) mainSplit[e.name] = (mainSplit[e.name] || 0) + e.dur
  }
  const perSec = (o) => Object.entries(o).map(([k, us]) => [k, +(us / 1000 / seconds).toFixed(1)]).sort((a, b) => b[1] - a[1]).slice(0, 14)
  // JS entry points by function (FunctionCall carries the callee): rAF loops show as ~60 calls/s.
  const calls = {}
  for (const e of mine) {
    if (e.name !== 'FunctionCall' && e.name !== 'FireAnimationFrame' && e.name !== 'TimerFire' && e.name !== 'EventDispatch') continue
    const d = e.args?.data ?? {}
    const k = e.name === 'FunctionCall' ? `fn ${d.functionName || '(anon)'} ${(d.url || '').split('/').pop()}:${d.lineNumber ?? '?'}` : e.name === 'EventDispatch' ? `event ${d.type}` : e.name
    const c = calls[k] ?? (calls[k] = { n: 0, us: 0 })
    c.n++; c.us += e.dur
  }
  const topCalls = Object.entries(calls).map(([k, c]) => [k, +(c.n / seconds).toFixed(1), +(c.us / 1000 / seconds).toFixed(1)]).sort((a, b) => b[2] - a[2]).slice(0, 18)
  // Who dirtied layout/style (invalidation tracking): reason, node and the JS frame that did it, counted.
  const inval = {}
  for (const e of events) {
    if (e.pid !== pid || !/InvalidationTracking$/.test(e.name)) continue
    const d = e.args?.data ?? {}
    const st = d.stackTrace?.[0]
    const at = st ? `${st.functionName || '(anon)'} ${(st.url || '').split('/').pop()}:${st.lineNumber}` : '-'
    const k = `${e.name.replace('InvalidationTracking', '')} | ${d.reason ?? d.invalidatedSelectorId ?? d.changedAttribute ?? d.changedClass ?? '?'} | ${d.nodeName ?? '?'} | ${at}`
    inval[k] = (inval[k] || 0) + 1
  }
  // Layout cost by the size of each layout (objects laid out), the forced ones (inside JS) apart.
  const layouts = mine.filter((e) => e.name === 'Layout')
  const layoutObjects = layouts.map((e) => e.args?.beginData?.dirtyObjects ?? 0)
  const workerTop = {}
  for (const e of mine) {
    const thread = names.get(`${e.pid}:${e.tid}`) || String(e.tid)
    if (thread === 'CrRendererMain') continue
    const k = `${thread} ${e.name}`
    workerTop[k] = (workerTop[k] || 0) + e.dur
  }
  const count = (name) => +(mine.filter((e) => e.name === name).length / seconds).toFixed(1)
  // 553 (the founder's trace: Layerize 10.8 ms/frame, ~134 cc layers updated per frame): the same two numbers here.
  const layerize = mine.filter((e) => e.name === 'Layerize')
  const updateLayers = events.filter((e) => e.pid === pid && e.name === 'UpdateLayer').length
  const layerizeStats = { perSec: +(layerize.length / seconds).toFixed(1), msEach: +(layerize.reduce((a, e) => a + e.dur, 0) / 1000 / Math.max(1, layerize.length)).toFixed(2),
    msPerSec: +(layerize.reduce((a, e) => a + e.dur, 0) / 1000 / seconds).toFixed(1), layersPerFrame: +(updateLayers / Math.max(1, layerize.length)).toFixed(1) }
  const frames = { beginMainFramePerSec: +(events.filter((e) => e.pid === pid && /BeginMainThreadFrame|BeginMainFrame$/.test(e.name)).length / seconds).toFixed(1), commitPerSec: count('Commit'), paintPerSec: count('Paint'), updateLayoutTreePerSec: count('UpdateLayoutTree') }
  return { seconds, events: events.length, frames, layerize: layerizeStats, workerTop: perSec(workerTop), busyMsPerSecByThread: perSec(busy), mainTimelineMsPerSec: perSec(mainSplit), topCalls,
    layouts: { perSec: +(layouts.length / seconds).toFixed(1), msEach: +(layouts.reduce((a, e) => a + e.dur, 0) / 1000 / Math.max(1, layouts.length)).toFixed(1), dirtyObjectsP50: layoutObjects.sort((a, b) => a - b)[Math.floor(layoutObjects.length / 2)] ?? 0, totalObjectsMax: Math.max(0, ...layouts.map((e) => e.args?.beginData?.totalObjects ?? 0)) },
    invalidations: Object.entries(inval).sort((a, b) => b[1] - a[1]).slice(0, 25) }
}

/** One sample of the renderer: CPU over 20 s (no churn meanwhile), DOM/terminal census, JS heap, listeners, IPC rates. */
async function sample(app, page, d, t0) {
  writeFileSync(join(d.base, 'census.on'), '1')
  await sleep(1200)
  const cpu = await cpuWindow(app.rendererPid, 20)
  const c = JSON.parse(readFileSync(join(d.base, 'census.json'), 'utf8'))
  rmSync(join(d.base, 'census.on'), { force: true })
  const secs = (c.at - c.since) / 1000
  const top = (o) => Object.entries(o).map(([ch, r]) => [ch, +(r.n / secs).toFixed(1), +(r.bytes / secs / 1024).toFixed(1)]).sort((a, b) => b[1] - a[1]).slice(0, 6)
  const dom = (await page.send('Runtime.evaluate', { expression: `(${domCensus})()`, returnByValue: true })).result.value
  const heap = await page.send('Runtime.getHeapUsage')
  const listeners = (await page.send('Runtime.evaluate', { expression: '(() => { const n = (t) => Object.values(getEventListeners(t)).reduce((a, l) => a + l.length, 0); return { window: n(window), document: n(document) } })()', includeCommandLineAPI: true, returnByValue: true })).result.value
  const rss = Number(execFileSync('ps', ['-o', 'rss=', '-p', String(app.rendererPid)], { encoding: 'utf8' }).trim()) / 1024
  return { min: +((Date.now() - t0) / 60000).toFixed(1), cpu: cpu.pctOfCore, cpuP50: cpu.p50, load1: cpu.load1, xterms: dom.xterms, nodes: dom.nodes, anims: dom.runningAnimations,
    heapMB: +(heap.usedSize / 1048576).toFixed(0), rssMB: Math.round(rss), listeners, ipcOut: top(c.out), ipcReply: top(c.reply) }
}

/** `--churn <min>`: what a founder's day does to the renderer, compressed: every 15 s one of wake 2 asleep agents and
 *  open one, put 2 live agents to sleep, rename a tab, open another tab; a sample every `--sample-every` minutes. */
async function churn(app, page, ids, d) {
  const t0 = Date.now()
  const series = [await sample(app, page, d, t0)]
  log('sample', JSON.stringify(series[0]))
  const asleep = [...(ids.asleep ?? [])]
  const awake = [...ids.live]
  const pick = (xs) => xs[Math.floor(Math.random() * xs.length)]
  let step = 0
  let nextSample = t0 + cfg.sampleEvery * 60_000
  while (Date.now() - t0 < cfg.churn * 60_000) {
    try {
      const kind = step++ % 4
      if (kind === 0 && asleep.length) {
        const two = asleep.splice(0, 2)
        await app.api('POST', '/api/agents/unarchive', { paneIds: two.map((x) => x.paneId) })
        awake.push(...two)
        await app.api('POST', `/api/tabs/${two[0].tabId}/activate`, {})
      } else if (kind === 1 && awake.length > 10) {
        const two = [awake.splice(Math.floor(Math.random() * awake.length), 1)[0], awake.splice(Math.floor(Math.random() * awake.length), 1)[0]]
        await app.api('POST', '/api/agents/archive', { paneIds: two.map((x) => x.paneId), dryRun: false })
        asleep.push(...two)
      } else if (kind === 2) {
        const t = pick(awake)
        await app.api('POST', '/api/tabs/rename', { tabId: t.tabId, title: `Renamed ${step}` })
      } else {
        await app.api('POST', `/api/tabs/${pick(awake).tabId}/activate`, {})
      }
    } catch (err) { log('churn step failed', String(err).slice(0, 120)) }
    await sleep(15_000)
    if (Date.now() >= nextSample) {
      const s = await sample(app, page, d, t0)
      series.push(s)
      log('sample', JSON.stringify(s))
      writeFileSync(join(d.run, 'series.json'), JSON.stringify(series, null, 1))
      nextSample = Date.now() + cfg.sampleEvery * 60_000
    }
  }
  series.push(await sample(app, page, d, t0))
  return series
}

/** Runs IN the renderer: count transition and animation events by target (first class or tag), property / name. */
function installMotionCensus() {
  const c = window.__rigMotion = {}
  const key = (e) => {
    const t = e.target
    const cls = t && t.getAttribute ? (t.getAttribute('class') || '').split(' ').filter((x) => !x.includes('[') && !x.includes(':')).slice(0, 2).join('.') : ''
    return `${e.type} ${e.propertyName || e.animationName || ''} @ ${t && t.tagName ? t.tagName.toLowerCase() : '?'}.${cls}`
  }
  for (const type of ['transitionrun', 'animationstart', 'animationiteration']) document.addEventListener(type, (e) => { const k = key(e); c[k] = (c[k] || 0) + 1 }, true)
}
function readMotionCensus(seconds) {
  return Object.entries(window.__rigMotion).map(([k, n]) => [k, +(n / seconds).toFixed(2)]).sort((a, b) => b[1] - a[1]).slice(0, 25)
}

/** `--layers`: every compositor layer now (CDP LayerTree), grouped by compositing reason and by the element that owns it
 *  (tag + first classes, via DOM.describeNode), with how many draw content. The founder's trace shows ~134 layers per
 *  frame and 10.8 ms Layerize; this names them. */
async function layerCensus(page) {
  await page.send('DOM.enable').catch(() => {})
  await page.send('DOM.getDocument', { depth: 0 }).catch(() => {})
  const got = new Promise((ok) => page.on('LayerTree.layerTreeDidChange', (p) => { if (p.layers) ok(p.layers) }))
  await page.send('LayerTree.enable')
  const layers = await Promise.race([got, sleep(5000).then(() => null)])
  if (!layers) return { error: 'no layer tree event' }
  const byReason = {}, byOwner = {}
  let draws = 0
  for (const l of layers) {
    if (l.drawsContent) draws++
    let reasons = []
    try { reasons = (await page.send('LayerTree.compositingReasons', { layerId: l.layerId })).compositingReasonIds ?? [] } catch { /* gone */ }
    for (const r of reasons.length ? reasons : ['(none)']) byReason[r] = (byReason[r] || 0) + 1
    let owner = l.backendNodeId ? '?' : '(no node)'
    if (l.backendNodeId) {
      try {
        const n = (await page.send('DOM.describeNode', { backendNodeId: l.backendNodeId })).node
        const attrs = n.attributes ?? []
        const ci = attrs.indexOf('class')
        const cls = ci >= 0 ? attrs[ci + 1].split(/\s+/).filter((x) => x && !x.includes('[') && !x.includes(':') && !x.includes('/')).slice(0, 2).join('.') : ''
        owner = `${(n.localName || n.nodeName || '?').toLowerCase()}${cls ? '.' + cls : ''}`
      } catch { /* gone */ }
    }
    const k = `${owner} [${reasons.slice(0, 2).join(',')}]`
    byOwner[k] = (byOwner[k] || 0) + 1
  }
  await page.send('LayerTree.disable').catch(() => {})
  const top = (o, n) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n)
  return { layers: layers.length, drawsContent: draws, byReason: top(byReason, 20), byOwner: top(byOwner, 40) }
}

/** `--clip-resumes <n>`: frames of ONE working card on screen across its next n idle → working changes (2 s before,
 *  6.5 s after each), PNG at ~8 fps into <run>/clip-<k>/, for a judge card (553 cut 2: real start vs quick resume).
 *  The card: the largest unselected card on screen among the rig's working panes; frames are clipped to it. */
/** The rig's own fake agent serving the pane whose folder is `cwd` (exact pid: the rig's script path, then lsof's cwd). */
function fakePidFor(d, cwd) {
  let pids = []
  try { pids = execFileSync('pgrep', ['-f', join(d.base, 'fake-claude.cjs')], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number) } catch { return null }
  for (const pid of pids) {
    try {
      const out = execFileSync('lsof', ['-n', '-P', '-a', '-d', 'cwd', '-Fn', '-p', String(pid)], { encoding: 'utf8' })
      const n = out.split('\n').find((l) => l.startsWith('n'))
      if (n && realpathSync(n.slice(1)) === realpathSync(cwd)) return pid
    } catch { /* gone */ }
  }
  return null
}

async function clipResumes(page, d, ids, n, app) {
  const keys = ids.working.map((id) => `node:${JSON.stringify(['pane', id])}`)
  const pick = await page.send('Runtime.evaluate', { returnByValue: true, expression: `((keys) => {
    const vw = innerWidth, vh = innerHeight, m = 16
    const cards = keys.map((k) => document.querySelector('g.home-agent-tile[data-layout-key="' + CSS.escape(k) + '"]')).filter(Boolean)
      .filter((g) => g.getAttribute('data-selected') !== 'true').map((g) => ({ g, r: g.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 40 && r.left - m >= 0 && r.top - m >= 0 && r.right + m <= vw && r.bottom + m <= vh)
      // On screen and not under the dock or a panel: its centre and corners land on the map's own drawing (the map's
      // hit layer may sit over the card), never on a terminal, the dock or another view.
      .filter(({ g, r }) => [[0.5, 0.5], [0.1, 0.15], [0.9, 0.15], [0.1, 0.85], [0.9, 0.85]].every(([fx, fy]) => {
        const e = document.elementFromPoint(r.left + fx * r.width, r.top + fy * r.height)
        const svg = g.closest('svg')
        return !!e && (g.contains(e) || (!!svg && svg.contains(e))) && !e.closest('.xterm, [data-home-dock]')
      }))
      .sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height)
    const best = cards[0]
    if (!best) return { none: keys.filter((k) => document.querySelector('g.home-agent-tile[data-layout-key="' + CSS.escape(k) + '"]')).length, vw, vh,
      seen: keys.map((k) => document.querySelector('g.home-agent-tile[data-layout-key="' + CSS.escape(k) + '"]')).filter(Boolean).map((g) => {
        const r = g.getBoundingClientRect(), e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height), g.getAttribute('data-selected'), e ? e.tagName + '.' + String(e.getAttribute('class') || '').split(' ')[0] : null]
      }) }
    window.__rigClipKey = best.g.getAttribute('data-layout-key')
    return { key: window.__rigClipKey, x: best.r.left - m, y: best.r.top - m, width: best.r.width + 2 * m, height: best.r.height + 2 * m }
  })(${JSON.stringify(keys)})` })
  const clip = pick.result.value
  if (!clip || clip.none !== undefined) return { error: `no working card on screen (${clip?.none ?? 0} of ${keys.length} drawn)`, seen: clip?.seen, viewport: [clip?.vw, clip?.vh] }
  const work = async () => (await page.send('Runtime.evaluate', { returnByValue: true, expression: `(() => { const g = document.querySelector('g.home-agent-tile[data-layout-key="' + CSS.escape(window.__rigClipKey) + '"]'); return g ? [g.getAttribute('data-work'), g.hasAttribute('data-work-start'), g.hasAttribute('data-motion-quiet')] : null })()` })).result.value
  const shot = async () => (await page.send('Page.captureScreenshot', { format: 'png', clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: 1 } })).data
  const clips = []
  const ring = []
  // `--clip-real-start`: the rig's working agents pause 31 s per loop (< 60 s), so none starts from a SETTLED idle.
  // Freeze this card's own fake agent (SIGSTOP, the rig's exact pid) for 65 s, so its next start is a real one; the
  // first clip is that start, the next ones are ordinary quick resumes.
  let held = null
  if (cfg.clipRealStart && app) {
    const paneId = JSON.parse(clip.key.slice('node:'.length))[1]
    const row = ((await app.api('GET', '/api/agents/active')).json?.agents ?? []).find((a) => a.paneId === paneId)
    const pid = row?.cwd ? fakePidFor(d, row.cwd) : null
    if (!pid) return { error: `no fake agent for ${paneId}` }
    await until(async () => (await work())?.[0] === 'working', 60_000, 250)
    process.kill(pid, 'SIGSTOP')
    held = { pid, at: Date.now() }
    log(`clip: froze fake agent ${pid} (${paneId}) for 65 s`)
    await sleep(65_000)
    process.kill(pid, 'SIGCONT')
  }
  let prev = (await work())?.[0]
  const deadline = Date.now() + 240_000
  while (clips.length < n && Date.now() < deadline) {
    const t = Date.now()
    ring.push(await shot())
    if (ring.length > 16) ring.shift()
    const w = await work()
    if (w && prev && prev !== 'working' && w[0] === 'working') {
      const dir = join(d.run, `clip-${clips.length + 1}`)
      mkdirSync(dir, { recursive: true })
      const frames = [...ring]
      const end = Date.now() + 6500
      while (Date.now() < end) { const t2 = Date.now(); frames.push(await shot()); await sleep(Math.max(0, 125 - (Date.now() - t2))) }
      frames.forEach((b64, i) => writeFileSync(join(dir, `frame-${String(i).padStart(4, '0')}.png`), Buffer.from(b64, 'base64')))
      clips.push({ dir, frames: frames.length, at: new Date().toISOString(), flags: { start: w[1], quiet: w[2] } })
      ring.length = 0
    }
    prev = w?.[0] ?? prev
    await sleep(Math.max(0, 125 - (Date.now() - t)))
  }
  return { card: clip.key, clip, clips, frozen: held }
}

/** Runs IN the renderer: every 50 ms, which animations and transitions are running on a connected element, by name or
 *  property and target. `anyShare` = the share of samples with at least one running (each keeps the frame pipeline on);
 *  `share[k]` = that source's own share. Resolves after `seconds`. */
function sampleAnimationTime(seconds) {
  return new Promise((ok) => {
    const counts = {}
    let samples = 0, any = 0
    const t0 = performance.now()
    const tick = () => {
      samples++
      const seen = new Set()
      for (const a of document.getAnimations()) {
        if (a.playState !== 'running') continue
        const t = a.effect && a.effect.target
        if (!t || !t.isConnected) continue
        const cls = (t.getAttribute('class') || '').split(' ').filter((x) => x && !x.includes('[') && !x.includes(':')).slice(0, 2).join('.')
        seen.add(`${a.transitionProperty ? `transition ${a.transitionProperty}` : `animation ${a.animationName}`} @ ${t.tagName.toLowerCase()}${cls ? '.' + cls : ''}`)
      }
      if (seen.size) any++
      for (const k of seen) counts[k] = (counts[k] || 0) + 1
      if (performance.now() - t0 < seconds * 1000) setTimeout(tick, 50)
      else ok({ samples, anyShare: +(any / samples).toFixed(3), share: Object.entries(counts).map(([k, n]) => [k, +(n / samples).toFixed(3)]).sort((a, b) => b[1] - a[1]).slice(0, 20) })
    }
    tick()
  })
}

/** Runs IN the renderer: every DOM mutation at rest, by kind, attribute, target (tag + first classes) and whether the
 *  value really changed (React only writes a changed prop, so `same` = a remount or a non-React writer). Terminal
 *  subtrees (.xterm) are counted apart: their drawing is not UI churn. */
function installMutationCensus() {
  const c = window.__rigMut = { rows: {}, examples: {}, total: 0, xterm: 0, since: performance.now() }
  const name = (t) => {
    const el = t && t.nodeType === 1 ? t : t && t.parentElement
    if (!el) return '?'
    const cls = (el.getAttribute('class') || '').split(' ').filter((x) => x && !x.includes('[') && !x.includes(':') && !x.includes('/')).slice(0, 2).join('.')
    return `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}`
  }
  const mo = new MutationObserver((list) => {
    for (const m of list) {
      const el = m.target.nodeType === 1 ? m.target : m.target.parentElement
      if (el && el.closest && el.closest('.xterm')) { c.xterm++; continue }
      c.total++
      let k, ex
      if (m.type === 'attributes') {
        const now = m.target.getAttribute(m.attributeName)
        k = `attr ${m.attributeName} ${now === m.oldValue ? 'same' : 'diff'} @ ${name(m.target)}`
        ex = `${String(m.oldValue).slice(-48)} → ${String(now).slice(-48)}`
      } else if (m.type === 'characterData') { k = `text ${m.target.nodeValue === m.oldValue ? 'same' : 'diff'} @ ${name(m.target)}`; ex = `${m.oldValue} → ${m.target.nodeValue}` }
      else k = `child +${m.addedNodes.length}/-${m.removedNodes.length} @ ${name(m.target)}`
      c.rows[k] = (c.rows[k] || 0) + 1
      // Values are the rig's own (made-up names, fake agents): a few transitions per key show what changed.
      if (ex && (c.examples[k] ??= []).length < 4) c.examples[k].push(ex)
    }
  })
  mo.observe(document.body, { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true, characterDataOldValue: true })
  c.stop = () => mo.disconnect()
}
function readMutationCensus() {
  const c = window.__rigMut
  c.stop()
  const s = (performance.now() - c.since) / 1000
  return { seconds: +s.toFixed(1), perSec: +(c.total / s).toFixed(1), xtermPerSec: +(c.xterm / s).toFixed(1),
    top: Object.entries(c.rows).map(([k, n]) => [k, +(n / s).toFixed(2), ...(c.examples[k] ?? []).slice(0, 3)]).sort((a, b) => b[1] - a[1]).slice(0, 40),
    tiles: { since: document.querySelectorAll('.home-tile-since').length, states: document.querySelectorAll('.home-map-state').length } }
}

// ── run ────────────────────────────────────────────────────────────────────
async function main() {
  const d = setup()
  let ids
  if (!existsSync(join(d.base, 'ids.json'))) {
    log('bootstrap boot (creates the db)')
    const boot = new App(d, { working: [] })
    await boot.start('bootstrap')
    await sleep(3000)
    await boot.stop()
    ids = seed(d)
    log(`seeded: live ${cfg.live} (working ${cfg.working}), asleep ${cfg.asleep}, archived ${cfg.archived}, views ${cfg.views}`)
    // A pristine copy of the seeded userData: every run starts from it, so one run's restores, visits and archive
    // passes never leak into the next (a reused folder once restored with 0 terminals).
    cpSync(d.userData, join(d.base, 'userData.seeded'), { recursive: true })
  } else ids = JSON.parse(readFileSync(join(d.base, 'ids.json'), 'utf8'))
  rmSync(d.userData, { recursive: true, force: true })
  cpSync(join(d.base, 'userData.seeded'), d.userData, { recursive: true })
  const app = new App(d, ids)
  const result = { cfg, at: new Date().toISOString() }
  try {
    await app.start(cfg.label)
    if (cfg.fleet && existsSync(join(cfg.fleet, 'layout.json'))) {
      // The founder's saved Home layout (ids match the seeded fleet). Set it, then reload so the map boots from it.
      const page = await cdpPage(app.cdp)
      const text = readFileSync(join(cfg.fleet, 'layout.json'), 'utf8')
      await page.send('Runtime.evaluate', { expression: `localStorage.setItem('hw.home.layout.v1', ${JSON.stringify(text)})` })
      await page.send('Page.reload', {})
      page.close()
      await sleep(8000)
      const check = await cdpPage(app.cdp)
      const got = await check.send('Runtime.evaluate', { expression: "(localStorage.getItem('hw.home.layout.v1') || '').length", returnByValue: true })
      check.close()
      result.layoutChars = got.result.value
      log(`founder layout set: ${result.layoutChars} chars`)
    }
    // Restore spawns the live panes; their claudes start once a renderer pane subscribes (deferred auto-command).
    log('visiting live tabs')
    const visit = ids.live.slice(0, cfg.visit)
    for (const t of [...visit].reverse()) { await app.api('POST', `/api/tabs/${t.tabId}/activate`, {}); await sleep(600) }
    if (cfg.view === 'home-dock') {
      // The founder's view (his profile is full of Home map + Work rail frames and dockHeaderFit): Home shown, one
      // working agent's terminal docked beside the map. Click Home, then that agent's map card (selectNode → inspect).
      const page = await cdpPage(app.cdp)
      await page.send('Runtime.evaluate', { expression: "document.querySelector('button.home-brand')?.click()" })
      await sleep(4000)
      const target = ids.working[0] ?? ids.live[0]?.paneId
      const key = JSON.stringify(`node:${JSON.stringify(['pane', target])}`)
      const r = await page.send('Runtime.evaluate', { expression: `(() => { const g = document.querySelector('[data-home-agent][data-layout-key=' + ${JSON.stringify(key)} + ']'); if (!g) return 'no card'; g.dispatchEvent(new MouseEvent('click', { bubbles: true })); return 'clicked' })()`, returnByValue: true })
      await sleep(3000)
      const dock = await page.send('Runtime.evaluate', { expression: "!!document.querySelector('[data-home-dock]')", returnByValue: true })
      result.homeDock = { card: r.result.value, docked: dock.result.value }
      log('home dock', JSON.stringify(result.homeDock))
      page.close()
    }
    if (cfg.view === 'home') {
      const page = await cdpPage(app.cdp)
      // The ⇧⌘H keydown dispatched on window never opened Home (553: cards stayed 0×0); click Home, as home-dock does.
      await page.send('Runtime.evaluate', { expression: "document.querySelector('button.home-brand')?.click()" })
      await sleep(4000)
      page.close()
    }
    if (cfg.css) {
      const page = await cdpPage(app.cdp)
      await page.send('Runtime.evaluate', { expression: `(() => { const s = document.createElement('style'); s.id = 'rig-css'; s.textContent = ${JSON.stringify(cfg.css)}; document.head.appendChild(s) })()` })
      page.close()
      result.css = cfg.css
    }
    if (cfg.noAnimations) {
      const page = await cdpPage(app.cdp)
      const css = cfg.noAnimations === 'transitions' ? '*, *::before, *::after { transition: none !important }' : cfg.noAnimations === 'animations' ? '*, *::before, *::after { animation: none !important }' : '*, *::before, *::after { animation: none !important; transition: none !important }'
      await page.send('Runtime.evaluate', { expression: `(() => { const s = document.createElement('style'); s.id = 'rig-no-animations'; s.textContent = ${JSON.stringify(css)}; document.head.appendChild(s) })()` })
      page.close()
      result.disabled = cfg.noAnimations
    }
    if (cfg.clipResumes > 0) {
      // Soon after Home opens (its map drawn), so a card's FIRST change is caught (the first change after a card appears is real).
      await sleep(4000)
      const page = await cdpPage(app.cdp)
      result.clips = await clipResumes(page, d, ids, cfg.clipResumes, app)
      log('clips', JSON.stringify(result.clips))
      page.close()
    }
    log(`settling ${cfg.settle}s`)
    await sleep(cfg.settle * 1000)
    const agents = await app.api('GET', '/api/agents/active')
    const list = agents.json?.agents ?? []
    result.fleet = { agents: list.length, live: list.filter((a) => a.liveness === 'live').length, states: list.reduce((m, a) => { m[a.state] = (m[a.state] || 0) + 1; return m }, {}) }
    const page = await cdpPage(app.cdp)
    if (cfg.reducedMotion) {
      // As a Reduce-motion user's window: emulated on this DevTools session, which stays open through every window below.
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
      await sleep(3000)
      result.reducedMotion = (await page.send('Runtime.evaluate', { expression: "matchMedia('(prefers-reduced-motion: reduce)').matches", returnByValue: true })).result.value
    }
    const dom = await page.send('Runtime.evaluate', { expression: `(${domCensus})()`, returnByValue: true })
    result.dom = dom.result.value
    const raf = await page.send('Runtime.evaluate', { expression: 'new Promise((ok) => { let n = 0; const t0 = performance.now(); setTimeout(() => ok(n), 1500); const f = () => { n++; if (performance.now() - t0 < 1000) requestAnimationFrame(f); else ok(n) }; requestAnimationFrame(f) })', awaitPromise: true, returnByValue: true })
    result.dom.rafPerSec = raf.result.value
    log('dom', JSON.stringify(result.dom), 'fleet', JSON.stringify(result.fleet))
    let typing = null
    if (cfg.type > 0) {
      const focused = await page.send('Runtime.evaluate', { expression: "(() => { const t = [...document.querySelectorAll('.xterm-helper-textarea')].find((x) => getComputedStyle(x).visibility === 'visible'); if (t) t.focus(); return !!t && document.activeElement === t })()", returnByValue: true })
      result.typingFocused = focused.result.value
      let n = 0
      typing = setInterval(() => {
        const ch = String.fromCharCode(97 + (n++ % 26))
        page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch }).then(() => page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })).catch(() => {})
      }, 1000 / cfg.type)
      result.typedKps = cfg.type
    }
    if (cfg.motionCensus > 0) {
      await page.send('Runtime.evaluate', { expression: `(${installMotionCensus})()` })
      await sleep(cfg.motionCensus * 1000)
      result.motion = (await page.send('Runtime.evaluate', { expression: `(${readMotionCensus})(${cfg.motionCensus})`, returnByValue: true })).result.value
      log('motion', JSON.stringify(result.motion).slice(0, 1500))
    }
    if (cfg.animTime > 0) {
      result.animTime = (await page.send('Runtime.evaluate', { expression: `(${sampleAnimationTime})(${cfg.animTime})`, awaitPromise: true, returnByValue: true })).result.value
      log('animTime', JSON.stringify(result.animTime).slice(0, 2000))
    }
    if (cfg.mutationCensus > 0) {
      await page.send('Runtime.evaluate', { expression: `(${installMutationCensus})()` })
      await sleep(cfg.mutationCensus * 1000)
      result.mutations = (await page.send('Runtime.evaluate', { expression: `(${readMutationCensus})()`, returnByValue: true })).result.value
      log('mutations', JSON.stringify(result.mutations).slice(0, 2500))
    }
    log(`measuring renderer cputime ${cfg.seconds}s${cfg.type ? ` while typing ${cfg.type} keys/s` : ''}`)
    result.cpu = await cpuWindow(app.rendererPid, cfg.seconds)
    log('renderer', JSON.stringify(result.cpu))
    if (cfg.profile) {
      await page.send('Profiler.enable')
      await page.send('Profiler.setSamplingInterval', { interval: 1000 })
      await page.send('Profiler.start')
      const during = cpuWindow(app.rendererPid, cfg.seconds)
      result.cpuDuringProfile = await during
      const { profile } = await page.send('Profiler.stop')
      writeFileSync(join(d.run, 'profile.cpuprofile'), JSON.stringify(profile))
      result.profile = topSelf(profile)
    }
    if (cfg.trace > 0) result.trace = await traceThreads(page, app.rendererPid, cfg.trace)
    if (cfg.layers) { result.layers = await layerCensus(page); log('layers', JSON.stringify(result.layers).slice(0, 3000)) }
    if (cfg.churn > 0) result.series = await churn(app, page, ids, d)
    if (typing) clearInterval(typing)
    if (cfg.census) {
      writeFileSync(join(d.base, 'census.on'), '1')
      // Renderer-side counters for the same window: structuredClone / JSON calls (count, ms, chars) and long tasks.
      await page.send('Runtime.evaluate', { expression: `(${installRendererProbe})()` })
      await sleep(1500)
      const t0 = Date.now()
      await sleep(cfg.seconds * 1000)
      const rc = await page.send('Runtime.evaluate', { expression: `(${readRendererProbe})()`, returnByValue: true })
      result.rendererCensus = rc.result.value
      const c = JSON.parse(readFileSync(join(d.base, 'census.json'), 'utf8'))
      rmSync(join(d.base, 'census.on'), { force: true })
      const secs = (c.at - c.since) / 1000
      const rows = (o) => Object.entries(o).map(([ch, r]) => ({ ch, perSec: +(r.n / secs).toFixed(1), kbPerSec: +(r.bytes / secs / 1024).toFixed(1), maxKB: +(r.max / 1024).toFixed(1) })).sort((a, b) => b.kbPerSec - a.kbPerSec || b.perSec - a.perSec)
      result.census = { seconds: +secs.toFixed(1), wall: Math.round((Date.now() - t0) / 1000), out: rows(c.out), in: rows(c.in), reply: rows(c.reply) }
    }
    page.close()
  } finally {
    await app.stop()
  }
  writeFileSync(join(d.run, 'result.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result, null, 2))
}

main().catch((err) => { console.error(err instanceof RigError ? `rig: ${err.message}` : err); process.exit(2) })
