// 643: the soak rig for release337. E (a receiver restored `state: 'asleep'` takes the asleep path) and L (640: a pane
// at its weekly limit frees its slot, its message is held, red memory parks it, the real Claude resumes and gets the
// message once). The rig itself drives a real app and a real Claude (scripts/delivery-soak.mjs); a rig run is heavy,
// so what it checks, and the stub and shims it installs, are proved here first.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, readlinkSync, appendFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  SCENARIOS, FULL, SHORT, pickScenarios, planPhases, estimateMs, restoredAsleep, limitStopText, limitStopOf, resumeIdOf, limitStopEntry,
  limitStubJs, memoryShim, limitVerdict, claudeWrapper, projectSlug, budgetOf, slotFree, deliveriesWith, classifyEntry,
} from './delivery-soak-lib.mjs'
import { settleRestored, SoakApp, _makeRig, _runLimitStop, _runQueued, writeBudget, sleepWhenIdle } from './delivery-soak.mjs'
import { hermeticEnv } from './hermetic-env.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const tmp = (t, name) => { const d = realpathSync(mkdtempSync(join(tmpdir(), name))); t.after(() => rmSync(d, { recursive: true, force: true })); return d }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ── E ───────────────────────────────────────────────────────────────────────
test('643 E: a pane restored with no terminal is asleep whether it reads archived or state asleep', () => {
  assert.equal(restoredAsleep({ archived: { at: 1, reason: 'restore' }, state: 'idle' }), true)
  assert.equal(restoredAsleep({ archived: null, state: 'asleep' }), true, '640 r2: the restart policy lists it asleep, not archived')
  assert.equal(restoredAsleep({ archived: null, state: 'idle' }), false)
  assert.equal(restoredAsleep(null), false)
})

/** A relaunch whose receiver came back as `row`; waitIdle fails the way the real one did on an asleep pane (640 r2). */
function relaunched(row) {
  const calls = []
  const app = {
    row: async () => row,
    waitIdle: async (pane, why) => { calls.push(`waitIdle ${why}`); if (row.state === 'asleep') throw new Error(`the ${pane.name} pane never went idle ${why} (state asleep)`) },
    wakePane: async (pane) => { calls.push('wakePane'); return { ...pane, sessionId: 'woken' } },
  }
  const r1 = { name: 'r1', paneId: 'p1', sessionId: 's1' }
  return { calls, ctx: { app, panes: { r1 }, ev: () => {} }, r1 }
}

test('643 E: a receiver restored state asleep is sent to at once (the message wakes it), never waited idle', async () => {
  const { calls, ctx, r1 } = relaunched({ paneId: 'p1', archived: null, state: 'asleep' })
  const extra = {}
  const r = await settleRestored(ctx, 'E', r1, extra)
  assert.equal(extra.restoredAsleep, true)
  assert.match(extra.typedWhy, /never typed/)
  assert.deepEqual(calls, [], 'no wait for idle on a pane with no terminal')
  assert.equal(r, r1)
})

test('643 E: a receiver restored live waits for idle as a new process; F wakes an asleep one first', async () => {
  const live = relaunched({ paneId: 'p1', archived: null, state: 'idle' })
  const extra = {}
  await settleRestored(live.ctx, 'E', live.r1, extra)
  assert.equal(extra.restoredAsleep, false)
  assert.deepEqual(live.calls, ['waitIdle after the relaunch'])
  // F reuses r1: an asleep receiver is woken (its poll is what F tests), then idle is awaited on the woken pane.
  const f = relaunched({ paneId: 'p1', archived: null, state: 'asleep' })
  f.ctx.app.waitIdle = async (pane, why) => { f.calls.push(`waitIdle ${why} ${pane.sessionId}`) }
  const fx = {}
  const r = await settleRestored(f.ctx, 'F', f.r1, fx)
  assert.deepEqual(f.calls, ['wakePane', 'waitIdle after the relaunch woken'])
  assert.equal(fx.wokenAfterRelaunch, true)
  assert.equal(r.sessionId, 'woken')
  assert.equal(f.ctx.panes.r1.sessionId, 'woken')
})

test('643 E: wakePane reveals a pane restored asleep (unarchive has nothing to wake), and unarchives an archived one', async () => {
  for (const [row, via] of [[{ paneId: 'p1', archived: null, state: 'asleep' }, 'reveal'], [{ paneId: 'p1', archived: { at: 1 }, state: 'idle' }, 'unarchive']]) {
    const app = new SoakApp({ rig: {}, tree: '/t', ev: () => {} })
    const seen = []
    let awake = false
    app.row = async () => (awake ? { paneId: 'p1', archived: null, state: 'idle', sessionId: 's2' } : row)
    app.evaluate = async (expr) => { seen.push(expr); awake = true; return { ok: true, action: 'restore' } }
    app.api = async (method, path, body) => { seen.push(`${method} ${path} ${JSON.stringify(body)}`); awake = true; return { status: 200, json: { results: [] } } }
    const woke = await app.wakePane({ name: 'r1', paneId: 'p1', sessionId: 's1' })
    assert.equal(woke.sessionId, 's2')
    assert.equal(seen.length, 1)
    if (via === 'reveal') assert.equal(seen[0], 'window.workspace.tabs.revealPane("p1")')
    else assert.equal(seen[0], 'POST /api/agents/unarchive {"paneIds":["p1"]}')
  }
})

// ── L: plan ─────────────────────────────────────────────────────────────────
test('643 L: its own pane, after every other scenario, never in the release gate; picked by name', () => {
  assert.ok(SCENARIOS.L.limitStop && !SCENARIOS.L.short)
  assert.equal(SCENARIOS.L.receiver, undefined)
  assert.ok(!SHORT.includes('L'))
  // 644: N (the menu + automatic move) follows it, on its own pane too.
  assert.deepEqual(FULL.slice(-2), ['L', 'N'])
  assert.deepEqual(planPhases(pickScenarios({ list: 'A,B,D,G,H,I,K,E,L' })).at(-1), [['L']], 'last: its red-memory step may put other panes to sleep')
  assert.ok(estimateMs(['L']) >= 8 * 60_000)
})

// ── L: the stub ─────────────────────────────────────────────────────────────
test('643 L: the limit text is the app\'s usage stop and Claude\'s own synthetic entry, last in the conversation', () => {
  const text = limitStopText(new Date(2026, 10, 17, 21))
  assert.match(text, /^You've hit your weekly limit · resets Nov 17 at 9pm/)
  const entry = limitStopEntry({ sessionId: 'c1', cwd: '/w', parentUuid: 'u0', version: '2.1.325', text, at: Date.parse('2026-11-14T15:00:00Z'), uuid: 'u1' })
  assert.equal(entry.parentUuid, 'u0')
  assert.ok(limitStopOf(entry), 'the rig\'s own limit reader (509) sees a stop')
  // The app's reader (src/shared/limit-stop.ts), run as it is: a usage stop at the entry's time.
  const app = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e',
    `import { limitStopOf } from ${JSON.stringify(join(HERE, '..', 'src', 'shared', 'limit-stop.ts'))}; process.stdout.write(JSON.stringify(limitStopOf(${JSON.stringify(text)}, 5) ?? null))`], { encoding: 'utf8', env: hermeticEnv(process.env) })
  assert.equal(app.status, 0, app.stderr)
  assert.deepEqual(JSON.parse(app.stdout), { kind: 'usage', at: 5 })
  assert.equal(resumeIdOf(['--resume', 'c1', '--settings', '{}']), 'c1')
  assert.equal(resumeIdOf(['--resume=c2']), 'c2')
  assert.equal(resumeIdOf(['--session-id', 'x']), null)
})

/** Start the generated stub as the rig does (through a link named `claude` to node), in `cwd`, on `configDir`. */
function startStub(t, { args, cwd, configDir, report, text = limitStopText() }) {
  const dir = tmp(t, 'soak-stub-')
  const script = join(dir, 'limit-stub.cjs')
  writeFileSync(script, limitStubJs({ text }))
  const child = spawn(process.execPath, [script, ...args], { cwd, env: { PATH: '/usr/bin:/bin', CLAUDE_CONFIG_DIR: configDir, HW_SOAK_LIMIT_REPORT: report, PWD: cwd }, stdio: ['pipe', 'pipe', 'pipe'] })
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  t.after(() => { try { child.kill('SIGKILL') } catch { /* gone */ } })
  return { child, out: () => out }
}

test('643 L: the stub appends one limit entry to the conversation it resumes, draws the limit screen and records any typing', async (t) => {
  const root = tmp(t, 'soak-l-')
  const cwd = join(root, 'l'), configDir = join(root, 'account')
  mkdirSync(cwd)
  const conv = join(configDir, 'projects', projectSlug(cwd))
  mkdirSync(conv, { recursive: true })
  const file = join(conv, 'c1.jsonl')
  const before = [{ type: 'user', uuid: 'u0', sessionId: 'c1', message: { content: 'hi' } }, { type: 'assistant', uuid: 'u1', parentUuid: 'u0', version: '2.1.325', gitBranch: 'main', cwd, message: { content: [{ type: 'text', text: 'READY' }] } }]
  writeFileSync(file, before.map((e) => JSON.stringify(e)).join('\n') + '\n')
  const report = join(root, 'report.json')
  const { child, out } = startStub(t, { args: ['--resume', 'c1', '--settings', '{"theme":"dark"}'], cwd, configDir, report })
  child.stdin.write('\x1b]7501;v=1\x07') // the app answers OSC 7501 before DA1 (founder builds, 579)
  await sleep(2_200)
  child.stdin.write('typed by someone\r')
  const r = await (async () => { for (let i = 0; i < 40; i++) { try { const j = JSON.parse(readFileSync(report, 'utf8')); if (j.entry && j.typed.length) return j } catch { /* not yet */ } await sleep(250) } return null })()
  assert.ok(r, 'the stub reported its entry and the typing')
  assert.equal(r.resumeId, 'c1')
  assert.equal(r.transcript, file)
  assert.equal(r.osc, true)
  assert.equal(r.typed[0].text, 'typed by someone\r')
  const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(lines.length, 3, 'one line appended, nothing else changed')
  assert.deepEqual(lines.slice(0, 2), before)
  const entry = lines[2]
  assert.equal(entry.uuid, r.entry.uuid)
  assert.equal(entry.parentUuid, 'u1')
  assert.equal(entry.isApiErrorMessage, true)
  assert.ok(limitStopOf(entry))
  assert.match(out(), /\x1b\]7501;\?\x07\x1b\[c/, 'it asks OSC 7501 then DA1, as Claude does')
  assert.match(out(), /You've hit your weekly limit/)
  assert.match(out(), /What do you want to do\?/)
  assert.match(out(), /Stop and wait for limit to reset/)
  assert.match(out(), /\x1b\]7501;state=blocked:app=claude-code\x07/, 'blocked at its limit menu once the app answered')
  child.kill('SIGTERM')
  await new Promise((res) => child.on('exit', res))
  assert.match(out(), /state=clear/)
  assert.ok(JSON.parse(readFileSync(report, 'utf8')).exitedAt)
})

test('643 L: the stub reports no OSC when DA1 answers first, and fails loudly without a conversation to resume', async (t) => {
  const root = tmp(t, 'soak-l2-')
  const cwd = join(root, 'l'), configDir = join(root, 'account')
  mkdirSync(cwd)
  mkdirSync(join(configDir, 'projects', projectSlug(cwd)), { recursive: true })
  writeFileSync(join(configDir, 'projects', projectSlug(cwd), 'c1.jsonl'), JSON.stringify({ type: 'user', uuid: 'u0' }) + '\n')
  const report = join(root, 'report.json')
  const { child, out } = startStub(t, { args: ['--resume', 'c1'], cwd, configDir, report })
  child.stdin.write('\x1b[?62;22c\x1b]7501;v=1\x07')
  await sleep(2_000)
  assert.equal(JSON.parse(readFileSync(report, 'utf8')).osc, false)
  assert.doesNotMatch(out(), /state=blocked/)
  child.kill('SIGTERM')
  for (const [args, why] of [[['--session-id', 'x'], /no --resume/], [['--resume', 'nope'], /no conversation nope/]]) {
    const r2 = join(root, `r-${args[1]}.json`)
    const s = startStub(t, { args, cwd, configDir, report: r2 })
    const code = await new Promise((res) => s.child.on('exit', res))
    assert.equal(code, 3)
    assert.match(JSON.parse(readFileSync(r2, 'utf8')).error, why)
  }
})

test('643 L: the wrapper starts the stub only while armed for this very folder, with Workspace\'s own arguments', async (t) => {
  const dir = tmp(t, 'soak-lw-')
  const l = join(dir, 'l'), other = join(dir, 'other')
  mkdirSync(l); mkdirSync(other)
  writeFileSync(join(dir, 'fake'), '#!/bin/sh\necho "real $*"\n', { mode: 0o755 })
  writeFileSync(join(dir, 'stub'), '#!/bin/sh\necho "stub $* report=$HW_SOAK_LIMIT_REPORT"\n', { mode: 0o755 })
  const stub = { arm: join(dir, 'arm'), report: join(dir, 'report.json'), link: join(dir, 'stub'), script: join(dir, 'limit-stub.cjs') }
  writeFileSync(join(dir, 'claude'), claudeWrapper({ realClaude: join(dir, 'fake'), settings: '/s.json', port: 7333, limitStub: stub }), { mode: 0o755 })
  const run = (cwd) => spawnSync(join(dir, 'claude'), ['--resume', 'c1'], { cwd, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HORMESIS_API_PORT: '7333' } }).stdout
  assert.match(run(l), /^real /, 'not armed: the real claude')
  writeFileSync(stub.arm, l)
  assert.equal(run(l).trim(), `stub ${stub.script} --resume c1 report=${stub.report}`)
  assert.match(run(other), /^real /, 'armed for another folder: the real claude')
  rmSync(stub.arm)
  assert.match(run(l), /^real /)
})

test('643 L: the app\'s sysctl answers critical memory pressure only while flagged, and only to the governor\'s read', async (t) => {
  const dir = tmp(t, 'soak-ls-')
  writeFileSync(join(dir, 'real'), '#!/bin/sh\nif [ "$*" = "-n vm.swapusage" ]; then echo "total = 2048.00M  used = 10.00M  free = 2038.00M  (encrypted)"; exit 0; fi\necho "real $*"\nif [ "$3" = "kern.memorystatus_vm_pressure_level" ]; then echo 1; fi\n', { mode: 0o755 })
  const flag = join(dir, 'memory-red')
  writeFileSync(join(dir, 'sysctl'), memoryShim({ flag, real: join(dir, 'real') }), { mode: 0o755 })
  const run = (...a) => spawnSync(join(dir, 'sysctl'), a, { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } }).stdout
  const level = (text) => /^\s*([124])\s*$/m.exec(text)?.[1] // src/shared/host-bar.ts parseMemSysctl
  const read = ['-n', 'vm.swapusage', 'kern.memorystatus_vm_pressure_level']
  assert.equal(level(run(...read)), '1')
  writeFileSync(flag, '')
  assert.equal(level(run(...read)), '4')
  assert.match(run(...read), /total = 2048\.00M/)
  assert.equal(run('-n', 'kern.memorystatus_level').trim(), 'real -n kern.memorystatus_level', 'every other read is the real one')
  rmSync(flag)
  assert.equal(level(run(...read)), '1')
})

test('643 L: the rig installs the stub (a `claude` link to node), the arm, the report and the app\'s sysctl first on its PATH', (t) => {
  const dir = tmp(t, 'soak-lr-')
  const launch = join(dir, 'launch')
  mkdirSync(launch)
  const rig = _makeRig(join(dir, 'run'), { claude: '/bin/echo', model: 'haiku', cwdRoot: join(dir, 'cwd'), accountConfigDir: launch, limit: true })
  assert.equal(readlinkSync(rig.limit.link), process.execPath)
  assert.ok(rig.limit.link.endsWith('/claude'), 'its process is named claude, as Workspace recognises an agent')
  assert.equal(spawnSync(process.execPath, ['--check', rig.limit.script], { env: hermeticEnv(process.env) }).status, 0)
  assert.ok(rig.env.PATH.startsWith(`${rig.limit.hostBin}:`))
  assert.ok(existsSync(join(rig.limit.hostBin, 'sysctl')))
  assert.ok(existsSync(rig.cwds.l) && existsSync(rig.cwds.lprobe))
  const wrapper = readFileSync(join(rig.bin, 'claude'), 'utf8')
  assert.ok(wrapper.includes(rig.limit.arm) && wrapper.includes(rig.limit.script))
  assert.equal(existsSync(rig.limit.arm), false, 'never armed at start')
  const plain = _makeRig(join(dir, 'run2'), { claude: '/bin/echo', model: 'haiku', cwdRoot: join(dir, 'cwd2'), accountConfigDir: launch })
  assert.equal(plain.limit, undefined)
  assert.ok(!readFileSync(join(plain.bin, 'claude'), 'utf8').includes('limit stub'))
  assert.equal(plain.env.PATH, process.env.PATH)
})

// ── L: the verdict ──────────────────────────────────────────────────────────
const GOOD = {
  stub: { pid: 41, entry: { at: 1 }, typed: [] }, stoppedAfterSec: 50, probe: { budget: 4, queued: false }, held: { status: 202, parked: true, reason: 'r' },
  parked: true, parkHeld: 1, claudePidAfter: 77, receipt: { channel: 'wake', afterWakeMs: 4_000 }, messageTurns: 1, realSettingsChanged: [],
}

test('643 L: the verdict fails each broken link, in order, and passes the whole chain', () => {
  assert.equal(limitVerdict(GOOD), null)
  const cases = [
    [{ stub: null }, /never started the limit stub/],
    [{ stub: { error: 'no conversation' } }, /could not run: no conversation/],
    [{ stoppedAfterSec: null }, /never marked the pane stopped/],
    [{ probe: { budget: 4, queued: true } }, /budget of 4 .* was queued \(no reason given\): the stopped pane still holds its slot/],
    [{ held: { status: 200, parked: false } }, /was not held/],
    [{ stub: { pid: 41, entry: { at: 1 }, typed: [{ text: 'Message' }] } }, /TYPED into the stopped pane/],
    [{ parked: false }, /did not park/],
    [{ parkHeld: 0 }, /held 0 message/],
    [{ claudePidAfter: 41 }, /no real Claude/],
    [{ receipt: null }, /never reached the resumed Claude/],
    [{ receipt: { channel: 'typed', afterWakeMs: 1 } }, /TYPED into the resumed Claude/],
    [{ receipt: { channel: 'wake', afterWakeMs: 90_000 } }, /90 s after the wake/],
    [{ messageTurns: 2 }, /2 times, not once/],
    [{ realSettingsChanged: ['/x/settings.json'] }, /real settings file changed/],
  ]
  for (const [bad, why] of cases) assert.match(limitVerdict({ ...GOOD, ...bad }) ?? 'PASSED', why)
})

// ── L: the run, against a fake app ──────────────────────────────────────────
/** The app's live-agent budget as it runs on it: settings.json is re-read by a poll (settings.ts watchSettingsFile, 1 s),
 *  so a change on disk applies `lagMs` after the rig wrote it. `start` is what the app ran on before (K's budget, on 338). */
function appBudget(path, { lagMs = 0, start } = {}) {
  const read = () => (existsSync(path) ? readFileSync(path, 'utf8') : null)
  const writtenAt = () => { try { return statSync(path).mtimeMs } catch { return Date.now() } } // a removal: when first seen
  let text = read(), since = Date.now(), applied = start ?? budgetOf(text)
  return () => {
    const now = read()
    if (now !== text) { text = now; since = writtenAt() }
    if (Date.now() - since >= lagMs) applied = budgetOf(text)
    return applied
  }
}
const WAKE = (tok) => ({ type: 'user', message: { role: 'user', content: `<task-notification> HW-MESSAGES- Message ${tok} for you` } })
const HOOK_CONTEXT = (tok) => ({ type: 'attachment', attachment: { type: 'hook_additional_context', content: [`HW-MESSAGES- Message ${tok} for you`] } })

function limitWorld(t, o = {}) {
  const dir = tmp(t, 'soak-lrun-')
  const launch = join(dir, 'launch')
  mkdirSync(launch)
  const moveCase = o.id === 'N'
  const rig = _makeRig(join(dir, 'run'), { claude: '/bin/echo', model: 'haiku', cwdRoot: join(dir, 'cwd'), accountConfigDir: launch, limit: true, ...(moveCase ? { limitMove: true, moves: true } : {}) })
  rig.projectId = 'proj'
  const transcript = join(dir, 'l.jsonl')
  writeFileSync(transcript, '')
  const log = []
  const events = []
  const seen = { budgets: [], deleted: [], activated: [], wakes: 0, sent: null, dryRuns: 0, redWhileOnScreen: false, sleepTries: 0, budgetAtSpawn: undefined }
  const budget = o.budgetStuck !== undefined ? () => o.budgetStuck : appBudget(join(rig.userData, 'settings.json'), { lagMs: o.budgetLagMs ?? 0, start: o.startBudget })
  let parked = false, cleared = false, token = null
  // 710: the app's focused tab, as tab-store moves it: a new pane takes it; closing the focused tab hands it to the
  // newest tab left, here the L pane's own.
  let focus = 'tl', senderAsleep = o.senderAsleep === true
  seen.senderWakes = 0
  seen.readingsFrom = []
  const app = {
    spawnAgent: async (name, { cwd }) => { seen.budgetAtSpawn = budget(); return { name, paneId: 'pl', tabId: 'tl', sessionId: 's1', cwd } },
    brief: async () => {},
    waitIdle: async (pane) => { pane.claudePid = seen.wakes >= 2 ? 300 : 100 },
    state: async () => 'idle',
    sleepPane: async () => {
      const asleep = o.sleeps !== false && ++seen.sleepTries > (o.refusals ?? 0)
      return asleep ? { asleep: true, outcome: 'archived' } : { asleep: false, result: JSON.stringify({ outcome: 'skipped', detail: 'kept', keeps: [{ code: 'live-state', detail: 'agent is monitoring' }] }) }
    },
    wakePane: async (pane) => {
      if (pane.name === 'sender') { senderAsleep = false; seen.senderWakes++; return { ...pane, sessionId: 'ss2' } }
      seen.wakes++
      if (seen.wakes === 1 && existsSync(rig.limit.arm) && readFileSync(rig.limit.arm, 'utf8') === realpathSync(rig.cwds.l)) {
        writeFileSync(rig.limit.report, JSON.stringify({ pid: 41, entry: { uuid: 'e', at: Date.now() }, typed: o.typed ?? [], osc: true }))
      }
      if (seen.wakes === 2) {
        seen.armedAtSecondWake = existsSync(rig.limit.arm); parked = false
        for (let i = 0; i < (o.turns ?? 1); i++) appendFileSync(transcript, JSON.stringify(WAKE(token)) + '\n')
        if (o.dupVia === 'hook-context') appendFileSync(transcript, JSON.stringify(HOOK_CONTEXT(token)) + '\n')
      }
      return { ...pane, sessionId: `s${seen.wakes + 1}` }
    },
    slots: async () => ({ live: 2, queued: 0, budget: budget(), held: [{ paneId: 'sender' }, { paneId: 'r1' }], stopped: o.neverStopped ? [] : [{ paneId: 'pl' }] }),
    api: async (method, path) => {
      // The budget the app runs on at the probe's spawn, not the one on disk.
      if (method === 'POST' && path === '/api/claude-plan-usage') { seen.readingsFrom.push(senderAsleep ? 'asleep' : 'awake'); return { status: 200, json: { ok: true, stored: true } } }
      if (method === 'POST' && path === '/api/panes') { focus = 'tp'; seen.budgets.push(budget()); return { status: 200, json: { paneId: 'probe', tabId: 'tp', queued: o.probeQueued === true } } }
      if (method === 'DELETE') { if (focus === 'tp') focus = 'tl'; seen.deleted.push(path); return { status: 200, json: {} } }
      if (path.endsWith('/activate')) { focus = path.split('/')[3]; seen.activated.push(path); return { status: 200, json: { ok: true } } }
      if (path === '/api/agents/archive') {
        const onScreen = ++seen.dryRuns <= (o.onScreenPolls ?? 1)
        if (onScreen && existsSync(rig.limit.memoryRed)) seen.redWhileOnScreen = true
        return { status: 200, json: { panes: [{ keeps: [...(onScreen ? [{ code: 'visible' }] : []), ...(focus === 'tl' ? [{ code: 'focused-tab' }] : []), { code: 'pending-messages' }] }] } }
      }
      throw new Error(`unexpected ${method} ${path}`)
    },
    send: async (from, to, text) => { token = /SOAK-L-[0-9a-f]+/.exec(text)[0]; seen.sent = { from: from.name, to: to.sessionId }; return { status: o.heldStatus ?? 202, json: { parked: (o.heldStatus ?? 202) === 202, reason: 'Claude is showing its screen' } } },
    rows: async () => [{ paneId: 'ps', state: o.senderAsleep ? 'asleep' : 'idle' }, { paneId: 'pl', state: 'blocked' }],
    row: async (pane) => {
      if (pane?.name === 'sender') return { paneId: 'ps', claudeSessionId: 'c-sender', archived: null, state: senderAsleep ? 'asleep' : 'idle' }
      if (!parked && existsSync(rig.limit.memoryRed) && !o.neverParked) { parked = true; log.push(`[park] pane pl stopped at its limit or sign-in: archived at red memory, ${o.parkHeld ?? 1} message(s) held for its next session`) }
      return { paneId: 'pl', archived: parked ? { at: 1, reason: 'suspend' } : null, state: 'blocked' }
    },
    logTail: (re) => {
      if (log.some((l) => l.startsWith('[park]')) && !existsSync(rig.limit.memoryRed) && !cleared) { cleared = true; log.push('memory clear → green: within limits') }
      return log.filter((l) => re.test(l))
    },
    awaitReceipt: async (pane, tok, since) => (o.noDelivery ? null : { channel: o.channel ?? 'wake', at: Date.now() + 2_000 }),
    claudePidFor: () => o.claudeAfter ?? 300,
    transcripts: () => [transcript],
  }
  const ctx = { app, rig, ev: (what, data) => events.push({ what, ...data }), meta: { notes: [] }, panes: { sender: { name: 'sender', tabId: 'ts', paneId: 'ps', sessionId: 'ss' } } }
  const fast = { pollMs: 5, stubWaitMs: 50, stopWaitMs: 50, parkWaitMs: 50, clearWaitMs: 50, offScreenWaitMs: o.onScreenPolls === Infinity ? 30 : 200, roomWaitMs: 150, budgetWaitMs: 300,
    sleep: { gapMs: 1, idleStateMs: 20, idleWaitMs: 50, pollMs: 2 } }
  return { ctx, seen, events, rig, run: () => _runLimitStop(ctx, o.id ?? 'L', fast) }
}

test('643 L: the whole chain passes; budget, arm and red memory are the rig\'s for their step only', async (t) => {
  const w = limitWorld(t)
  const r = await w.run()
  assert.equal(r.pass, true, r.why)
  assert.match(r.why, /a spawn at budget 3 started; the message was held .*parked it with 1 held; the real Claude got it via wake/)
  assert.deepEqual(w.seen.budgets, [3], 'the old count: 2 held + the stopped pane')
  assert.deepEqual(w.seen.deleted, ['/api/panes/tp/probe'], 'the probe pane is closed at once')
  assert.deepEqual(w.seen.activated, ['/api/tabs/ts/activate'], 'a focused tab is never parked: an awake pane\'s tab is shown')
  assert.ok(w.seen.dryRuns >= 2, 'the rig waits until the app no longer has the pane on screen')
  assert.equal(w.seen.redWhileOnScreen, false, 'red memory only once the pane is off screen')
  assert.equal(r.shownInstead.pane, 'sender')
  assert.equal(w.seen.armedAtSecondWake, false, 'the stub is disarmed before the real wake')
  assert.deepEqual(w.seen.sent, { from: 'sender', to: 's2' }, 'sent to the stopped (stub) session')
  assert.equal(existsSync(w.rig.limit.memoryRed), false)
  assert.equal(existsSync(join(w.rig.userData, 'settings.json')), false, 'the budget is taken back')
  assert.ok(w.ctx.meta.notes.some((n) => /stub `claude`.*No walled account/.test(n)))
})

test('643 L: each break in the chain fails the run, with why (RED cases a pre-640 or broken build shows)', async (t) => {
  const cases = [
    [{ neverStopped: true }, /never marked the pane stopped/],
    [{ probeQueued: true }, /was queued .*: the stopped pane still holds its slot/],
    [{ heldStatus: 200 }, /not held/],
    [{ typed: [{ at: 1, text: 'Message' }] }, /TYPED into the stopped pane/],
    [{ neverParked: true }, /did not park/],
    [{ parkHeld: 0 }, /held 0 message/],
    [{ noDelivery: true }, /never reached the resumed Claude/],
    [{ channel: 'typed' }, /TYPED into the resumed Claude/],
    [{ turns: 2 }, /2 times, not once/],
    [{ claudeAfter: 41 }, /no real Claude/],
  ]
  for (const [o, why] of cases) {
    const r = await limitWorld(t, o).run()
    assert.equal(r.pass, false, JSON.stringify(o))
    assert.match(r.why, why, JSON.stringify(o))
  }
  const asleep = await limitWorld(t, { sleeps: false }).run()
  assert.equal(asleep.rigPrecondition, 'pane-not-asleep')
  // Run 14:06Z: the invisible rig's renderer kept the pane on screen; that is the rig's, never a product FAIL.
  const shown = await limitWorld(t, { onScreenPolls: Infinity }).run()
  assert.equal(shown.rigPrecondition, 'pane-on-screen')
  assert.match(shown.why, /^rig: the L pane stayed on screen \(visible\)/)
})

// ── 710: the nightly's two states ─────────────────────────────────────────
test('710 L: the probe pane takes the focus and hands it to the L tab when closed; the park step still finds L off screen', async (t) => {
  const w = limitWorld(t)
  const r = await w.run()
  assert.equal(r.pass, true, r.why)
  assert.equal(r.shownInstead.ok, true)
})

test('710 N: a sender put to sleep is woken before the target\'s plan reading is posted as its session', async (t) => {
  const w = limitWorld(t, { id: 'N', senderAsleep: true })
  await w.run()
  assert.equal(w.seen.readingsFrom[0], 'awake', 'Workspace counts a reading only from a live pane')
  assert.equal(w.seen.senderWakes, 1)
  assert.equal(w.ctx.panes.sender.sessionId, 'ss2', 'later sends name its new session')
})

// ── r2 (338 soak): the budget K leaves, L's Sleep race, and exactly once ──────
test('643 r2: the budget a settings text gives, and a free slot', () => {
  assert.equal(budgetOf(null), 0, 'no file: no budget')
  assert.equal(budgetOf('{}'), 0)
  assert.equal(budgetOf(JSON.stringify({ performance: { liveAgentBudget: 3.7 } })), 3)
  assert.equal(budgetOf(JSON.stringify({ performance: { liveAgentBudget: -2 } })), 0)
  assert.equal(budgetOf('{"performance":'), null, 'mid-save: the app keeps what it had')
  assert.equal(slotFree({ live: 5, queued: 0, budget: 0 }), true, 'budget 0 is no budget')
  assert.equal(slotFree({ live: 1, queued: 0, budget: 1 }), false, '338: K left live 1 of 1')
  assert.equal(slotFree({ live: 1, queued: 1, budget: 2 }), false, 'a queued spawn takes the slot first')
  assert.equal(slotFree({ live: 1, queued: 0, budget: 2 }), true)
  assert.equal(slotFree(undefined), false)
})

test('643 r2: writeBudget returns once the app runs on the budget it wrote, and never throws', async (t) => {
  const dir = tmp(t, 'soak-budget-')
  const path = join(dir, 'settings.json')
  const lagging = appBudget(path, { lagMs: 40 })
  const app = { slots: async () => ({ live: 1, queued: 0, budget: lagging() }) }
  const set = await writeBudget(app, path, JSON.stringify({ performance: { liveAgentBudget: 1 } }), { ms: 2_000, pollMs: 5 })
  assert.deepEqual(set, { budget: 1, applied: true })
  assert.equal(lagging(), 1, 'the app runs on it when writeBudget returns')
  const back = await writeBudget(app, path, null, { ms: 2_000, pollMs: 5 })
  assert.deepEqual(back, { budget: 0, applied: true })
  assert.equal(existsSync(path), false)
  // An app that never takes it, one without agentSlots (pre-640), and one whose API is gone.
  assert.deepEqual(await writeBudget({ slots: async () => ({ budget: 9 }) }, path, '{}', { ms: 30, pollMs: 5 }), { budget: 0, applied: false })
  const waited = []
  assert.deepEqual(await writeBudget({ slots: async () => undefined }, path, '{}', { wait: async (ms) => { waited.push(ms) } }), { budget: 0, applied: null })
  assert.deepEqual(waited, [3_000])
  const gone = await writeBudget({ slots: async () => { throw new Error('ECONNREFUSED') } }, path, JSON.stringify({ performance: { liveAgentBudget: 2 } }))
  assert.equal(gone.applied, false)
  assert.match(gone.error, /ECONNREFUSED/)
  assert.equal(budgetOf(readFileSync(path, 'utf8')), 2, 'the file is written whatever the app answers')
})

/** K (571) against a fake app whose settings apply `budgetLagMs` after they are written, as the real one's 1 s poll. */
function queuedWorld(t, o = {}) {
  const dir = tmp(t, 'soak-krun-')
  const launch = join(dir, 'launch')
  mkdirSync(launch)
  const rig = _makeRig(join(dir, 'run'), { claude: '/bin/echo', model: 'haiku', cwdRoot: join(dir, 'cwd'), accountConfigDir: launch })
  rig.projectId = 'proj'
  const settingsPath = join(rig.userData, 'settings.json')
  const before = JSON.stringify({ performance: { idleSuspendMinutes: 30 } })
  writeFileSync(settingsPath, before)
  const budget = appBudget(settingsPath, { lagMs: o.budgetLagMs ?? 30 })
  const transcript = join(dir, 'k.jsonl')
  writeFileSync(transcript, '')
  const seen = { budgetAtSpawn: null }
  const typed = (tok) => ({ type: 'user', message: { role: 'user', content: `Message ${tok} for you` } })
  const app = {
    rows: async () => [{ paneId: 'ps', state: 'idle' }, { paneId: 'p1', state: 'idle' }],
    slots: async () => ({ live: 2, queued: 0, budget: budget(), held: [], stopped: [] }),
    api: async (method, path) => {
      if (method === 'POST' && path === '/api/panes') { seen.budgetAtSpawn = budget(); return { status: 200, json: { paneId: 'pk', tabId: 'tk', sessionId: 'sk', queued: true, briefParked: true, queuedReason: 'live-agent budget full (2 of 2)' } } }
      if (method === 'DELETE') return { status: 200, json: {} }
      if (path === '/api/agents/archive') return { status: 200, json: { panes: [{ keeps: [{ code: 'visible' }] }] } }
      throw new Error(`unexpected ${method} ${path}`)
    },
    send: async () => ({ status: 202, json: { parked: true, reason: 'queued for a slot' } }),
    awaitReceipt: async (pane, tok) => {
      appendFileSync(transcript, JSON.stringify(typed(tok)) + '\n')
      if (o.dupVia === 'hook-context' && tok.startsWith('SOAK-KM-')) appendFileSync(transcript, JSON.stringify(HOOK_CONTEXT(tok)) + '\n')
      return { channel: 'typed', at: Date.now() }
    },
    waitIdle: async () => {},
    transcripts: () => [transcript],
  }
  const events = []
  const ctx = { app, rig, ev: (what, data) => events.push({ what, ...data }), meta: { notes: [] }, opts: {},
    panes: { sender: { name: 'sender', tabId: 'ts', paneId: 'ps', sessionId: 'ss' }, r1: { name: 'r1', tabId: 't1', paneId: 'p1', sessionId: 's1' } } }
  return { ctx, seen, events, budget, settingsPath, before, run: () => _runQueued(ctx, 'K') }
}

test('643 r2 (338, K then L): K puts its budget back and returns only once the app runs on it', async (t) => {
  const w = queuedWorld(t)
  const r = await w.run()
  assert.equal(r.pass, true, r.why)
  assert.equal(w.seen.budgetAtSpawn, 2, 'K spawns at its own budget: the live count')
  assert.equal(readFileSync(w.settingsPath, 'utf8'), w.before, 'the settings file is put back as it was')
  assert.equal(w.budget(), 0, 'the next scenario (L, in the same second on 338) meets the budget put back, not K\'s')
  assert.ok(w.events.some((e) => e.what === 'budget-restored' && e.applied === true))
})

test('643 r2 (338, K then L): L spawns only at a free slot, never into a budget K left full', async (t) => {
  // 338: the app still ran on K's budget (1 of 1) when L spawned; it applies the restored file 30 ms later.
  const w = limitWorld(t, { startBudget: 1, budgetLagMs: 30 })
  const r = await w.run()
  assert.equal(r.pass, true, r.why)
  assert.equal(w.seen.budgetAtSpawn, 0, 'L spawned once the app ran on the budget put back')
  const full = limitWorld(t, { budgetStuck: 1 })
  const stuck = await full.run()
  assert.equal(stuck.rigPrecondition, 'budget-full')
  assert.match(stuck.why, /^rig: no free live-agent slot for the L pane \(2 live of a budget of 1, 0 queued\)/)
  assert.equal(full.seen.budgetAtSpawn, undefined, 'no L pane is opened into a full budget')
})

test('643 r2: L\'s probe spawns only once the app runs on the probe budget', async (t) => {
  const w = limitWorld(t, { budgetLagMs: 30 })
  const r = await w.run()
  assert.equal(r.pass, true, r.why)
  assert.deepEqual(w.seen.budgets, [3], 'the app ran on budget 3 at the probe, not on the old one')
})

test('643 r2 (338, L alone): a Sleep refused while the app reads the pane busy is tried again', async (t) => {
  const w = limitWorld(t, { refusals: 1 })
  const r = await w.run()
  assert.equal(r.pass, true, r.why)
  assert.equal(r.sleepTries.length, 2)
  assert.equal(r.sleepTries[0].asleep, false)
  assert.match(r.sleepTries[0].result, /agent is monitoring/)
  assert.equal(r.sleepTries[1].asleep, true)
  assert.ok(w.events.some((e) => e.what === 'sleep-refused' && e.attempt === 1))
  const never = await limitWorld(t, { refusals: 9 }).run()
  assert.equal(never.rigPrecondition, 'pane-not-asleep')
  assert.match(never.why, /^rig: the L pane never went to sleep in 3 tries \(last: .*agent is monitoring/)
  assert.equal(never.sleepTries.length, 3)
})

test('643 r2: sleepWhenIdle waits for the state idle before each try', async () => {
  const states = ['monitoring', 'monitoring', 'idle']
  const calls = []
  const app = {
    state: async () => { const s = states.length > 1 ? states.shift() : states[0]; calls.push(`state ${s}`); return s },
    sleepPane: async () => { calls.push('sleep'); return { asleep: true } },
    waitIdle: async () => { calls.push('waitIdle') },
  }
  const r = await sleepWhenIdle({ app, ev: () => {} }, { name: 'l' }, { idleStateMs: 1_000, pollMs: 1 })
  assert.equal(r.asleep, true)
  assert.deepEqual(calls, ['state monitoring', 'state monitoring', 'state idle', 'sleep'])
  assert.deepEqual(r.tries, [{ attempt: 1, state: 'idle', asleep: true }])
})

test('643 r2: exactly once counts every delivery channel, never a non-delivery entry (mutation-proof)', async (t) => {
  const dir = tmp(t, 'soak-once-')
  const file = join(dir, 't.jsonl')
  const tok = 'SOAK-L-0a1b2c3d'
  // Every entry a real delivery wrote in the 14 Nov soak transcripts, with the token (338 + 643 runs).
  const noise = [
    { type: 'queue-operation', operation: 'enqueue', content: `Message ${tok}` },
    { type: 'attachment', attachment: { type: 'hook_system_message', content: `HW-MESSAGES- ${tok}` } },
    { type: 'api-request-blob', message: { role: 'user', content: `Message ${tok}` } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `ACK ${tok}` }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: `grep ${tok}` }] }, toolUseResult: {} },
    { type: 'last-prompt', prompt: `Message ${tok}` },
  ]
  const write = (...entries) => writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n')
  write(WAKE(tok), ...noise)
  assert.equal(deliveriesWith([file], tok), 1, 'one wake turn among every non-delivery shape')
  write(HOOK_CONTEXT(tok), ...noise)
  assert.equal(deliveriesWith([file], tok), 1, 'G\'s shape: a hook-context delivery has no user turn, and is once')
  write(WAKE(tok), HOOK_CONTEXT(tok), ...noise)
  assert.equal(deliveriesWith([file], tok), 2, 'delivered by hook-context AND by wake is twice')
  assert.ok(noise.every((e) => classifyEntry(e, tok) === null))
  // Through the scenarios: a duplicate by another channel fails L and K; removing either check, or counting user turns
  // only, turns these red.
  const l = await limitWorld(t, { dupVia: 'hook-context' }).run()
  assert.equal(l.pass, false)
  assert.equal(l.messageTurns, 2)
  assert.match(l.why, /the held message reached the transcript 2 times, not once/)
  const k = await queuedWorld(t, { dupVia: 'hook-context' }).run()
  assert.equal(k.pass, false)
  assert.equal(k.messageTurns, 2)
  assert.match(k.why, /the held message reached the transcript 2 times, not once/)
})
