// 445: the Codex release check's pure parts (codex-start-check-lib.mjs). The check itself drives real Codex panes in a
// secondary instance (codex-start-check.mjs); these tests pin how it reads what it saw.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { isRendererPage } from './delivery-soak-lib.mjs'
import { hermeticEnv } from './hermetic-env.mjs'
import { parseArgvLog, plainScreen, bootErrors, resumeVerdict, freshVerdict, checkVerdict, apiRequest, stoppedExitCode, resumeEstablishedFailure, restrictedVerdict, codexReady, codexTurns, codexPromptsWith, turnEndVerdict, TURN_END_WINDOW_MS } from './codex-start-check-lib.mjs'

// 332 (577's wall): the screen as release332 build 1's check recorded it (screens/turn1-B.txt, ANSI stripped).
const RESTRICTED_SCREEN = 'Opening\nwill\nnot\nchange\nsaved\ntrust.\n› 1. Open restricted\n2.\nQuit\nenter continue · esc quit\n'
const LOADING_SCREEN = '>_ OpenAI Codex (v0.166.0)\n   loading\n› Ask Codex to do anything\n  ? for shortcuts\n'

test('332: a subfolder start must have shown the screen, answered by the rig as the human', () => {
  assert.deepEqual(restrictedVerdict({ name: 'A', answered: 1 }), { pass: true })
  const miss = restrictedVerdict({ name: 'A', answered: 0 })
  assert.equal(miss.pass, false)
  assert.match(miss.why, /never showed "Open restricted"/)
})

// Run the real rig decision with a stale restricted journal and the live renderer row.
test('the rig answers only the app-classified restricted dialog, once per occurrence', async () => {
  const src = readFileSync(new URL('./codex-start-check.mjs', import.meta.url), 'utf8')
  assert.match(src, /judged\(restrictedVerdict/)
  const code = src.slice(src.indexOf('async function classifiedPane('), src.indexOf('function watchRestricted('))
  const pane = { paneId: 'pane-a', sessionId: 'old', ptyIds: new Set(), restricted: [], restrictedTo: 0 }
  const live = { paneId: pane.paneId, sessionId: 'current', provider: 'codex', dialog: 'codex-hooks', dialogSince: 10 }
  const writes = []
  const workspace = { agentPanes: async () => [live], writeTerminal: (...args) => writes.push(args) }
  const context = vm.createContext({ pane, journal: () => RESTRICTED_SCREEN,
    evaluate: expression => vm.runInNewContext(expression, { window: { workspace } }), ev: () => {} })
  const answer = vm.runInContext(code + '\nanswerRestricted', context)
  assert.equal(await answer(pane), false)
  assert.deepEqual(writes, [])
  live.dialog = 'trust'
  assert.equal(await answer(pane), false)
  live.dialog = 'codex-restricted'
  assert.equal(await answer(pane), true)
  assert.equal(await answer(pane), false)
  live.dialogSince = 20
  assert.equal(await answer(pane), true)
  live.sessionId = 'resumed'
  assert.equal(await answer(pane), true)
  assert.deepEqual(writes, [['current', '\r'], ['current', '\r'], ['resumed', '\r']])
})

test('332 r2: Codex still loading at its composer is not up; past loading (a status line) it is', () => {
  assert.equal(codexReady(LOADING_SCREEN), false)
  assert.equal(codexReady('› Ask Codex to do anything\n100% context left'), true)
  assert.equal(codexReady(`${LOADING_SCREEN}› Ask Codex to do anything\n  100% context left\n`), true, 'a status line after the loading frame')
  assert.equal(codexReady('› Ask Codex to do anything\n  ? for shortcuts\n'), true, 'no loading in sight: the composer is enough, as before')
  assert.equal(codexReady('nothing drawn yet'), false)
})

// Codex review of 62a0c845 (the agent, tmp/reviews/332-codex-check/probe.mjs): run the check's own waitCodexUp.
async function codexUpWith(after, answered, dialog) {
  const src = readFileSync(new URL('./codex-start-check.mjs', import.meta.url), 'utf8')
  const code = src.slice(src.indexOf('async function waitCodexUp('), src.indexOf('async function ask('))
  const pane = { name: 'A', sessionId: 'rig-session', ptyIds: new Set(), restricted: answered ? [100] : [], restrictedTo: 0 }
  const context = vm.createContext({ pane, showTab: async () => {}, waitUntil: (fn) => fn(), app: { exited: false }, RigError: Error,
    row: async () => ({ sessionId: 'rig-session', state: 'idle' }), strip: plainScreen, journal: () => after, journalFrom: () => after,
    argvSince: () => [{ pid: 123, argv: ['codex'] }], alive: () => true, classifiedPane: async () => ({ sessionId: 'rig-session', dialog }), codexReady, ev: () => {} })
  return vm.runInContext(`${code}\nwaitCodexUp(pane, 50, 'probe')`, context)
}
test('332 r2: waitCodexUp: a loading composer is not up, before or after the screen was answered', async () => {
  assert.equal(await codexUpWith(LOADING_SCREEN, false), null)
  assert.equal(await codexUpWith(LOADING_SCREEN, true), null, 'the reviewer\'s case: answered, then still loading')
  assert.equal(await codexUpWith('› Ask Codex to do anything', true, 'codex-restricted'), null, 'a new screen after the answer')
  assert.equal((await codexUpWith('› Ask Codex to do anything\n100% context left', true))?.pid, 123)
  assert.equal(await codexUpWith('› Ask Codex to do anything\n100% context left', false), null, 'no answer for this launch')
})

const BOOT_ERROR = 'Error: account/read failed during TUI bootstrap: account/read failed: workspace routing discovery timed out (code -32603)'

// parseArgvLog
test('reads the wrapper log: seconds, pid, pane route, cwd and argv (unit-separated)', () => {
    const log = '1792503970\t6641\tpty-a\t/w/shared\t\x1fresume\x1f01a1598e-4109-7e72-878a-9e7c2d2102c1\x1f--approve-for-me\n1792503851\t99835\t\t/tree\t\x1flogin\x1fstatus\n'
    assert.deepEqual(parseArgvLog(log), [
      { at: 1792503970000, pid: 6641, pane: 'pty-a', cwd: '/w/shared', argv: ['resume', '01a1598e-4109-7e72-878a-9e7c2d2102c1', '--approve-for-me'] },
      { at: 1792503851000, pid: 99835, pane: '', cwd: '/tree', argv: ['login', 'status'] },
    ])
})

// plainScreen / bootErrors
test('turns cursor-forward into spaces so words stay words, and finds Codex\'s start error', () => {
    const raw = 'Waiting\x1b[1Cfor\x1b[1Cstartup\r\n\x1b[31m' + BOOT_ERROR + '\x1b[0m\r\n'
    assert.ok(plainScreen(raw).includes('Waiting for startup'))
    assert.deepEqual(bootErrors(plainScreen(raw)), [BOOT_ERROR])
})

// verdicts
const id = '01a1598e-4109-7e72-878a-9e7c2d2102c1'
/** What the live codex's rollout holds: its session_meta id and its last agent message (as lastAgentText reads it). */
const answer = (text, rid = id) => [{ id: rid, text: JSON.stringify([{ type: 'output_text', text }]) }]
test('a wake passes when every launch resumes the pane\'s own conversation and its answer names its word', () => {
    assert.deepEqual(resumeVerdict({ name: 'A', firstId: id, word: 'MAPLE-445A', suffix: '-BACK2', rollouts: answer('MAPLE-445A-BACK2'), launches: [{ argv: ['resume', id, '--approve-for-me'] }], bootErrors: [] }), { pass: true })
})
test('a wake that started a fresh codex, resumed another conversation or lost its answer fails, with why', () => {
    assert.deepEqual(resumeVerdict({ name: 'A', firstId: id, word: 'MAPLE-445A', suffix: '-BACK2', rollouts: [], launches: [{ argv: ['--approve-for-me'] }], bootErrors: [] }), { pass: false, why: 'A: woke as a fresh codex, not `codex resume <its id>`' })
    assert.deepEqual(resumeVerdict({ name: 'A', firstId: id, word: 'MAPLE-445A', suffix: '-BACK2', rollouts: answer('MAPLE-445A-BACK2'), launches: [{ argv: ['resume', '01a1598e-0000-7000-8000-000000000000'] }], bootErrors: [] }), { pass: false, why: 'A: resumed 01a1598e-0000-7000-8000-000000000000, not its own 01a1598e-4109-7e72-878a-9e7c2d2102c1' })
    assert.deepEqual(resumeVerdict({ name: 'A', firstId: id, word: 'MAPLE-445A', suffix: '-BACK2', rollouts: [], launches: [{ argv: ['resume', id] }], bootErrors: [] }), { pass: false, why: 'A: never answered after its wake (its conversation did not come back, or the message was lost): no rollout of its conversation was open' })
})
test('a Codex start failure that the app recovered (relaunched, then answered) passes and is noted', () => {
    assert.deepEqual(resumeVerdict({ name: 'B', firstId: id, word: 'CEDAR-445B', suffix: '-BACK2', rollouts: answer('CEDAR-445B-BACK2'), launches: [{ argv: ['resume', id] }, { argv: ['resume', id] }], bootErrors: [BOOT_ERROR] }), { pass: true, note: 'B: Codex failed to start 1 time(s) and was relaunched' })
})

// r3 (release308, 9/11): the answer is Codex's own record, never the screen. Codex streams a reply in frames, so the
// journal held "• CED" then "AR-445B-BACK2" before the finished "• CEDAR-445B-BACK2"; the check read the fragment.
test('a woken pane whose screen holds a streamed fragment passes on its own rollout\'s answer (release308 B and C)', () => {
    const launches = [{ argv: ['resume', id, '--approve-for-me'] }]
    assert.deepEqual(resumeVerdict({ name: 'B', firstId: id, word: 'CEDAR-445B', suffix: '-BACK2', said: 'AR-445B-BACK2', rollouts: answer('CEDAR-445B-BACK2'), launches, bootErrors: [] }), { pass: true })
    assert.deepEqual(resumeVerdict({ name: 'C', firstId: id, word: 'BIRCH-445C', suffix: '-BACK2', said: 'CH-445C-BACK2', rollouts: answer('BIRCH-445C-BACK2'), launches, bootErrors: [], wakeMessage: { answered: true, resentAnswered: false } }), { pass: true })
})
test('the screen never makes a wake pass: no answer in its own rollout fails, whatever the screen shows', () => {
    const base = { name: 'B', firstId: id, word: 'CEDAR-445B', suffix: '-BACK2', said: 'CEDAR-445B-BACK2', launches: [{ argv: ['resume', id] }], bootErrors: [] }
    const why = 'B: never answered after its wake (its conversation did not come back, or the message was lost)'
    assert.deepEqual(resumeVerdict({ ...base, rollouts: answer('NOPE-BACK2') }), { pass: false, why: `${why}: its conversation's last answer was "NOPE-BACK2"` })
    assert.deepEqual(resumeVerdict({ ...base, rollouts: answer('CEDAR-445B') }), { pass: false, why: `${why}: its conversation's last answer was "CEDAR-445B"` })
    assert.deepEqual(resumeVerdict({ ...base, rollouts: answer('CEDAR-445B-BACK2', '01a1598e-0000-7000-8000-000000000000') }), { pass: false, why: `${why}: no rollout of its conversation was open` })
    assert.deepEqual(resumeVerdict({ ...base, rollouts: [] }), { pass: false, why: `${why}: no rollout of its conversation was open` })
})
test('a fresh spawn passes when its brief was taken and it answered; fails when the brief was lost', () => {
    assert.deepEqual(freshVerdict({ name: 'D', word: 'ASPEN-445D', answered: true, codexSessionId: id, bootErrors: [] }), { pass: true })
    assert.deepEqual(freshVerdict({ name: 'D', word: 'ASPEN-445D', answered: false, codexSessionId: null, bootErrors: [BOOT_ERROR] }), { pass: false, why: `D: its first brief was never answered (Codex: ${BOOT_ERROR})` })
    assert.deepEqual(freshVerdict({ name: 'D', word: 'ASPEN-445D', answered: true, codexSessionId: null, bootErrors: [] }), { pass: false, why: 'D: answered but no conversation id was recorded for the pane' })
})
test('the check passes only when every scenario passed, and lists every failure', () => {
    assert.deepEqual(checkVerdict([{ pass: true }, { pass: true, note: 'n' }]), { pass: true, failures: [], notes: ['n'] })
    assert.deepEqual(checkVerdict([{ pass: true }, { pass: false, why: 'x' }, { pass: false, why: 'y' }]), { pass: false, failures: ['x', 'y'], notes: [] })
})

// founder-build wiring
test('founder-build runs the Codex release check right after the delivery soak and records it (or its loud skip)', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('./founder-build.mjs', import.meta.url), 'utf8')
  assert.match(src, /runDeliverySoak\(\)\n\s*runCodexCheck\(\)/)
  assert.match(src, /--no-codex-check/)
  assert.match(src, /scripts\/codex-start-check\.mjs/)
  assert.match(src, /deliverySoak, codexCheck, testGate/)
})

// review r1 (Hani F.): a lost waking message is a failure, whatever a resend by the check gets
test('a wake by message passes only when THAT message was answered; a resend by the check never makes it pass', () => {
  const id = '01a1598e-4109-7e72-878a-9e7c2d2102c1'
  const base = { name: 'A', firstId: id, word: 'MAPLE-445A', suffix: '-BACK2', rollouts: answer('MAPLE-445A-BACK2'), launches: [{ argv: ['resume', id] }], bootErrors: [] }
  assert.deepEqual(resumeVerdict({ ...base, wakeMessage: { answered: false, resentAnswered: true } }),
    { pass: false, why: 'A: the message that woke it was never answered (only a resend by the check was): the app lost it' })
  assert.deepEqual(resumeVerdict({ ...base, wakeMessage: { answered: false } }), { pass: false, why: 'A: the message that woke it was never answered: the app lost it' })
  assert.deepEqual(resumeVerdict({ ...base, wakeMessage: { answered: true } }), { pass: true })
})

// s2 (release309 attempt 6): "socket hang up" 3 ms after B's wake. The check's synchronous lsof held its event loop
// ~30 s; the app closed the idle keep-alive socket meanwhile (keepAliveTimeout), unseen, and the next request (C's
// waking message) went out on it and died. The app API runs in its own process here, as in the rig.
async function appServer(t, keepAliveMs, failFirst = {}) {
  const src = `
    const fail = ${JSON.stringify(failFirst)}, n = {}
    const s = require('http').createServer((req, res) => {
      const k = req.method + ' ' + req.url
      n[k] = (n[k] ?? 0) + 1
      console.log('SEEN ' + k)
      if (n[k] <= (fail[k] ?? 0)) return req.socket.destroy()
      req.resume(); req.on('end', () => { res.setHeader('content-type', 'application/json'); res.end('{"ok":true}') })
    })
    s.keepAliveTimeout = ${keepAliveMs}
    s.listen(0, '127.0.0.1', () => console.log('PORT ' + s.address().port))`
  const proc = spawn(process.execPath, ['-e', src], { stdio: ['ignore', 'pipe', 'inherit'], env: hermeticEnv(process.env) })
  t.after(() => proc.kill())
  let out = ''
  const port = await new Promise((res) => proc.stdout.on('data', (c) => { out += c; const m = out.match(/PORT (\d+)/); if (m) res(Number(m[1])) }))
  return { port, seen: (k) => out.split('\n').filter((l) => l === `SEEN ${k}`).length }
}
const blockLoop = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

test('a request after the check\'s event loop was stuck past the app\'s keep-alive timeout still reaches the app', async (t) => {
  const app = await appServer(t, 1000)
  assert.equal((await apiRequest({ port: app.port, method: 'GET', path: '/api/agents/active' })).status, 200)
  await new Promise((r) => setTimeout(r, 50))
  blockLoop(1500)
  const r = await apiRequest({ port: app.port, method: 'POST', path: '/api/agents/queue-input', body: { paneId: 'C', prompt: 'wake' } })
  assert.deepEqual(r, { status: 200, json: { ok: true } })
  assert.equal(app.seen('POST /api/agents/queue-input'), 1)
})

test('a GET is retried once when the app\'s API drops it; a POST never is; what remains names the call', async (t) => {
  const app = await appServer(t, 5000, { 'GET /flaky': 1, 'POST /api/agents/queue-input': 1, 'GET /dead': 9 })
  assert.equal((await apiRequest({ port: app.port, method: 'GET', path: '/flaky' })).status, 200)
  assert.equal(app.seen('GET /flaky'), 2)
  await assert.rejects(apiRequest({ port: app.port, method: 'POST', path: '/api/agents/queue-input', body: { prompt: 'x' } }),
    (err) => err.transport === true && /^POST \/api\/agents\/queue-input: .+ \(no answer from the app's API\)$/.test(err.message))
  assert.equal(app.seen('POST /api/agents/queue-input'), 1)
  await assert.rejects(apiRequest({ port: app.port, method: 'GET', path: '/dead' }),
    (err) => err.transport === true && /^GET \/dead: .+ \(no answer from the app's API, also on a retry\)$/.test(err.message))
  assert.equal(app.seen('GET /dead'), 2)
})

// s2 r2 (Codex review, REVIEW-codex.md): a scenario FAIL already measured stands when the run is stopped after it.
test('a run stopped by a rig error after a measured FAIL exits 1 (FAIL); with no FAIL recorded it exits 2', () => {
  const failed = freshVerdict({ name: 'A (fresh)', answered: false, codexSessionId: null })
  const passed = { pass: true }
  assert.equal(stoppedExitCode({ rigError: true, results: [passed, failed] }), 1)
  assert.equal(stoppedExitCode({ rigError: true, results: [passed] }), 2)
  assert.equal(stoppedExitCode({ rigError: true, results: [] }), 2)
  assert.equal(stoppedExitCode({ rigError: false, results: [] }), 1)
  assert.equal(stoppedExitCode({ rigError: false, results: [failed] }), 1)
})
test('what a wake has already proven before its answer is read: an unanswered waking message, a launch that is not its own resume', () => {
  const id = '01a1598e-4109-7e72-878a-9e7c2d2102c1'
  const own = [{ argv: ['resume', id] }]
  assert.deepEqual(resumeEstablishedFailure({ name: 'C', firstId: id, launches: own, wakeMessage: { answered: false, resentAnswered: false } }),
    { pass: false, why: 'C: the message that woke it was never answered: the app lost it' })
  assert.deepEqual(resumeEstablishedFailure({ name: 'C', firstId: id, launches: [{ argv: ['--approve-for-me'] }] }), { pass: false, why: 'C: woke as a fresh codex, not `codex resume <its id>`' })
  assert.deepEqual(resumeEstablishedFailure({ name: 'C', firstId: id, launches: [{ argv: ['resume', '01a1598e-0000-7000-8000-000000000000'] }] }),
    { pass: false, why: 'C: resumed 01a1598e-0000-7000-8000-000000000000, not its own 01a1598e-4109-7e72-878a-9e7c2d2102c1' })
  // Not proven: no launch yet, or the message's wait was not over (no wakeMessage), or it was answered.
  assert.equal(resumeEstablishedFailure({ name: 'C', firstId: id, launches: [] }), null)
  assert.equal(resumeEstablishedFailure({ name: 'C', firstId: id, launches: own, wakeMessage: { answered: true } }), null)
  // resumeVerdict decides those first, with the same words.
  assert.deepEqual(resumeVerdict({ name: 'C', firstId: id, word: 'BIRCH-445C', suffix: '-BACK2', rollouts: [], launches: own, wakeMessage: { answered: false } }),
    resumeEstablishedFailure({ name: 'C', firstId: id, launches: own, wakeMessage: { answered: false } }))
})

// s2 r3 (Codex re-review, REVIEW-codex-r2.md): the check's own snapshot() and turn-1 block, run verbatim; all three
// briefs answered, A's binding read completes, then the app's API stops answering while B is read.
async function turn1StoppedAtB(bindingOfA) {
  const src = readFileSync(new URL('./codex-start-check.mjs', import.meta.url), 'utf8')
  const code = src.slice(src.indexOf('async function snapshot('), src.indexOf('// ── panes')) + src.slice(src.indexOf('  report.steps.turn1 = {}'), src.indexOf('  // Sleep, then wake A'))
  class RigError extends Error {}
  const results = []
  const panes = ['A', 'B', 'C'].map((name) => ({ name, paneId: name, ptyIds: new Set(), word: `WORD-445${name}` }))
  const scope = { RigError, freshVerdict, report: { steps: {} }, panes, A: panes[0], B: panes[1], C: panes[2],
    judged: (fn, input) => results.push({ scenario: input.name, ...fn(input) }),
    showTab: async () => {}, ask: async () => ({ matched: true }), sleep: async () => {}, ev: () => {}, bootErrors: () => [],
    row: async (p) => { if (p.name === 'B') throw new RigError("GET /api/agents/active?archived=include: socket hang up (no answer from the app's API, also on a retry)"); return { codexSessionId: bindingOfA } },
    leafOf: async () => ({ codexSessionId: bindingOfA }), argvRows: () => [], alive: () => false, openRollouts: () => [], rolloutMeta: () => ({}) }
  vm.createContext(scope)
  const err = await vm.runInContext(`(async () => { ${code}\n })().then(() => null, (e) => e)`, scope)
  return { err, results, read: Object.keys(scope.report.steps.bound1 ?? {}), exit: stoppedExitCode({ rigError: err instanceof RigError, results }) }
}
test('a binding measured before the API stopped answering is judged: A answered with no conversation id is a FAIL (exit 1), not "could not run"', async () => {
  const r = await turn1StoppedAtB(null)
  assert.match(r.err?.message ?? '', /socket hang up/)
  assert.deepEqual(r.read, ['A'])
  assert.deepEqual(r.results, [{ scenario: 'A (fresh)', pass: false, why: 'A (fresh): answered but no conversation id was recorded for the pane' }])
  assert.equal(r.exit, 1)
})
test('control: A\'s measured binding is present, so nothing failed and the stop is "could not run" (exit 2); B and C, never read, are not judged', async () => {
  const r = await turn1StoppedAtB('019a0000-0000-7000-8000-00000000000a')
  assert.match(r.err?.message ?? '', /socket hang up/)
  assert.deepEqual(r.read, ['A'])
  assert.deepEqual(r.results, [{ scenario: 'A (fresh)', pass: true }])
  assert.equal(r.exit, 2)
})

// 506: the check's own cdpPage(), run verbatim against a fake /json/list, from a tree path with a space, # and % (worker
// trees live under "Application Support"). The url is a URL; the tree is a path.
test('506: cdpPage finds the rig page from a tree path with a space, # and %, never another tree\'s or a non-file page', async (t) => {
  const src = readFileSync(new URL('./codex-start-check.mjs', import.meta.url), 'utf8')
  const code = src.slice(src.indexOf('async function cdpPage()'), src.indexOf('async function evaluate('))
  const tree = join(tmpdir(), 'hw 506 codex', 'Application Support #100%')
  const at = (dir, rest = 'dist/renderer/index.html') => pathToFileURL(join(dir, rest)).href
  let pages = []
  const server = createServer((_q, res) => res.end(JSON.stringify(pages)))
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => new Promise((r) => server.close(r)))
  const scope = vm.createContext({ httpRequest, cdpPort: server.address().port, args: { tree }, lib: { isRendererPage } })
  const cdpPage = () => vm.runInContext(`${code}\ncdpPage()`, scope)
  pages = [{ type: 'page', id: 'other', url: at(`${tree} copy`) }, { type: 'page', id: 'devtools', url: 'devtools://devtools/bundled/inspector.html' }, { type: 'page', id: 'ours', url: `${at(tree)}?mode=rig#home` }]
  assert.equal((await cdpPage()).id, 'ours')
  pages = [{ type: 'page', id: 'old', url: at(tree, 'dist/renderer-old/index.html') }]
  await assert.rejects(cdpPage, /no rig page on the CDP port/)
})

// ── 643 (641c): typed at turn end with no click, never onto the human's text ────────────────────────────────────
const rec = (at, type, payload) => JSON.stringify({ timestamp: new Date(at).toISOString(), type, payload })
const started = (at, id) => rec(at, 'event_msg', { type: 'task_started', turn_id: id })
const completed = (at, id) => rec(at, 'event_msg', { type: 'task_complete', turn_id: id, last_agent_message: 'DONE' })
const prompt = (at, text) => rec(at, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] })
const userItem = (at, text) => rec(at, 'event_msg', { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text }] } })

test('643: Codex turns pair by turn_id (else in order); prompts count once when Codex writes both shapes', () => {
  const lines = [started(1000, 't1'), prompt(1001, 'list'), started(5000, 't2'), completed(4000, 't1'), rec(6000, 'event_msg', { type: 'turn_aborted', turn_id: 't2' }), 'not json']
  assert.deepEqual(codexTurns(lines), [{ turnId: 't1', startedAt: 1000, endedAt: 4000 }, { turnId: 't2', startedAt: 5000, endedAt: 6000, aborted: true }])
  assert.deepEqual(codexTurns([started(1, null), started(2, null), completed(3, null)]).map((t) => t.endedAt), [3, null])
  const once = codexPromptsWith([prompt(7000, '[Hormesis] Message TOK-1 for you'), userItem(7000, '[Hormesis] Message TOK-1 for you'), prompt(7100, 'other')], 'TOK-1')
  assert.equal(once.count, 1)
  assert.deepEqual(once.prompts, [{ at: 7000, text: '[Hormesis] Message TOK-1 for you' }])
  assert.equal(codexPromptsWith([prompt(1, 'TOK-1'), prompt(2, 'TOK-1')], 'TOK-1').count, 2)
  assert.equal(codexPromptsWith([userItem(1, 'TOK-1')], 'TOK-1').count, 1, 'a Codex that writes only item_completed')
})

const TURN = { turnId: 't', startedAt: 1_000, endedAt: 9_000 }
const CLEAN = { name: 'D', busy: TURN, midTurnAtSend: true, sentAt: 5_000, sent: { status: 202, parked: true, reason: 'the agent is working: …', deliverOn: ['turn-end', 'click'] }, promptCount: 1, prompts: [{ at: 12_000, text: 'Message T' }] }
const DRAFT = { ...CLEAN, name: 'E', sent: { status: 202, parked: true, reason: 'draft', deliverOn: ['draft-cleared', 'click'] }, draftText: 'rig human draft x', heldWhileDraft: true, draftSubmitted: false, clearedAt: 60_000, prompts: [{ at: 63_000, text: 'Message T' }] }

test('643: turn-end verdict: held at the send, typed once after the turn ended (or the draft was cleared), nothing clicked', () => {
  assert.deepEqual(turnEndVerdict(CLEAN), { pass: true, afterMs: 3_000 })
  assert.deepEqual(turnEndVerdict(DRAFT), { pass: true })
  // Run 14:19Z: behind Workspace's own brief (the serial fence) the answer promised only a click, and it was typed 0.5 s
  // after the turn ended by itself: a pass, with the answer's promise noted.
  const fence = turnEndVerdict({ ...CLEAN, sent: { status: 202, parked: true, reason: 'waiting for the previous Codex brief to finish', deliverOn: ['click'] }, prompts: [{ at: 9_500, text: 'Message T' }] })
  assert.equal(fence.pass, true)
  assert.match(fence.note, /typed 0\.5 s after the turn ended with no click, but the API's answer promised only \["click"\]/)
  const cases = [
    [{ precondition: 'the pane was never seen working on its turn' }, /not exercised: the pane was never seen working/],
    [{ busy: { ...TURN, endedAt: null } }, /busy turn never ended/],
    [{ midTurnAtSend: false }, /not exercised: its turn had ended before the message was sent/],
    [{ sent: { status: 200, parked: false } }, /not held .*typed into a running turn/],
    [{ sent: { ...CLEAN.sent, deliverOn: ['click'] } }, /held for the running turn, but the answer did not promise its end/],
    [{ promptCount: 0, prompts: [] }, /never typed after the turn ended \(nothing was clicked/],
    [{ promptCount: 2 }, /typed 2 times/],
    [{ prompts: [{ at: 8_000, text: 'Message T' }] }, /typed before its turn ended/],
    [{ prompts: [{ at: 9_000 + TURN_END_WINDOW_MS + 1_000, text: 'Message T' }] }, /typed 121 s after the turn ended/],
  ]
  for (const [bad, why] of cases) assert.match(turnEndVerdict({ ...CLEAN, ...bad }).why ?? 'PASSED', why)
  for (const [bad, why] of [
    [{ heldWhileDraft: false }, /typed while the human's text stood/],
    [{ draftSubmitted: true }, /draft was submitted/],
    [{ prompts: [{ at: 63_000, text: 'rig human draft xMessage T' }] }, /typed onto the human's text/],
    [{ promptCount: 2 }, /typed 2 times/],
  ]) assert.match(turnEndVerdict({ ...DRAFT, ...bad }).why ?? 'PASSED', why)
  // The brief asks that nothing is typed onto the human's text; what happens once the rig cleared its draft is a note.
  const after = turnEndVerdict({ ...DRAFT, promptCount: 0, prompts: [] })
  assert.equal(after.pass, true)
  assert.match(after.note, /not typed within 120 s after the rig cleared its draft/)
})

/** Run the check's own turnEndDelivery against a fake app: `app` decides what Workspace does with the message. */
async function turnEndWith({ draft = false, startBy = 'brief', app }) {
  const src = readFileSync(new URL('./codex-start-check.mjs', import.meta.url), 'utf8')
  const code = src.slice(src.indexOf('async function turnEndDelivery('), src.indexOf('// ── teardown'))
  const rollout = []
  const calls = []
  const state = { working: false, clock: Date.now() }
  const now = () => (state.clock += 50)
  const pane = { name: draft ? 'E' : 'D', paneId: 'p', sessionId: 's', ptyIds: new Set(['s']) }
  const fake = {
    pane, draft, startBy, Date: { now }, RigError: Error, randomBytes: () => Buffer.from('abc'), JSON, Math, Buffer,
    argvRows: () => [{ pane: 's', pid: 9 }], alive: () => true, openRollouts: () => ['/r/rollout-1.jsonl'],
    readFileSync: () => rollout.join('\n'), journal: () => '', screen: () => '', ev: () => {}, sleep: async () => {},
    waitUntil: async (fn) => { for (let i = 0; i < 400; i++) { const v = await fn(); if (v) return v; await app.tick?.({ rollout, state, now, calls }) } return null },
    row: async () => ({ state: state.working ? 'working' : 'idle' }),
    evaluate: async (expr) => {
      calls.push(expr)
      // The human's Enter after the list: the turn starts, with no brief of Workspace's (no serial claim).
      if (startBy === 'human' && expr.includes("'\\r'")) { state.working = true; rollout.push(started(now(), 'busy')) }
      app.key?.({ expr, rollout, state, now, calls })
    },
    codexTurns, codexPromptsWith,
    raw: async (method, path, body) => {
      calls.push(`${body.interactionKind ?? 'ask'}`)
      if (!body.interactionKind) { state.working = true; rollout.push(started(now(), 'busy')); return { status: 200, json: {} } }
      return app.message({ body, rollout, state, now, calls })
    },
  }
  const context = vm.createContext(fake)
  const f = await vm.runInContext(`${code}\nturnEndDelivery(pane, { draft, startBy })`, context)
  return { f: JSON.parse(JSON.stringify(f)), calls }
}

/** Workspace as 641c means it: held while the turn runs; once it ends, typed (behind a draft: once the draft is cleared). */
const goodApp = (deliverOn = ['turn-end', 'click']) => {
  let pending = null, ticks = 0, cleared = false, drafted = false
  return {
    message: ({ body }) => { pending = body.prompt; return { status: 202, json: { parked: true, reason: 'held', deliverOn } } },
    key: ({ expr }) => { if (expr.includes('\\x7f') || expr.includes('\x7f')) cleared = true; else if (expr.includes('rig human draft')) drafted = true },
    tick: ({ rollout, state, now }) => {
      ticks++
      if (state.working && pending && ticks > 3) { state.working = false; rollout.push(completed(now(), 'busy')) }
      else if (!state.working && pending && (!drafted || cleared)) { rollout.push(prompt(now(), `[Hormesis Workspace] ${pending}`), started(now(), 'ack')); rollout.push(completed(now(), 'ack')); pending = null }
    },
  }
}

test('643: the check sends while the turn runs, clicks nothing, and passes Workspace typing at turn end', async () => {
  const { f, calls } = await turnEndWith({ app: goodApp() })
  assert.equal(f.midTurnAtSend, true)
  assert.deepEqual(turnEndVerdict(f), { pass: true, afterMs: turnEndVerdict(f).afterMs })
  assert.deepEqual(calls, ['ask', 'message'], 'one ask, one message; no click, no key')
})

test('643: a turn the human started: the list goes in by the human key path, Enter starts it, the message is held for its end', async () => {
  const { f, calls } = await turnEndWith({ startBy: 'human', app: goodApp(['turn-end', 'click']) })
  assert.equal(f.step, 'turn-end-human')
  assert.deepEqual(calls.filter((c) => !c.includes('writeTerminal')), ['message'], 'no brief from Workspace; one message')
  assert.ok(calls.some((c) => c.includes('643 rig: write the whole numbers')) && calls.some((c) => c.includes("'\\r'")))
  assert.deepEqual(turnEndVerdict(f), { pass: true, afterMs: turnEndVerdict(f).afterMs })
  // Held by the working hold, but the answer promises only a click: 641c's API promise is broken, so it fails.
  const clickOnly = goodApp(['click'])
  const message = clickOnly.message
  clickOnly.message = (w) => { const r = message(w); return { ...r, json: { ...r.json, reason: 'the agent is working: Workspace types it into Codex the moment this turn ends (nothing for you to do)' } } }
  const noPromise = await turnEndWith({ startBy: 'human', app: clickOnly })
  assert.match(turnEndVerdict(noPromise.f).why ?? 'PASSED', /held for the running turn, but the answer did not promise its end/)
})

test('643: a Workspace that types into the running turn fails the check (the 641c defect shape)', async () => {
  const typesNow = { message: ({ body, rollout, now }) => { rollout.push(prompt(now(), body.prompt)); return { status: 200, json: { typed: true } } }, tick: ({ rollout, state, now }) => { if (state.working) { state.working = false; rollout.push(completed(now(), 'busy')) } } }
  const { f } = await turnEndWith({ app: typesNow })
  assert.match(turnEndVerdict(f).why, /not held .*typed into a running turn/)
  const neverTypes = { message: () => ({ status: 202, json: { parked: true, deliverOn: ['turn-end', 'click'] } }), tick: ({ rollout, state, now }) => { if (state.working) { state.working = false; rollout.push(completed(now(), 'busy')) } } }
  assert.match(turnEndVerdict((await turnEndWith({ app: neverTypes })).f).why, /never typed after the turn ended/)
})

test('643: with the human\'s text in the composer nothing is typed; once the human clears it, the message goes by itself', async () => {
  const { f, calls } = await turnEndWith({ draft: true, app: goodApp(['draft-cleared', 'click']) })
  assert.equal(f.heldWhileDraft, true)
  assert.equal(turnEndVerdict(f).pass, true, turnEndVerdict(f).why)
  assert.ok(calls.some((c) => c.includes('rig human draft')), 'the draft goes in through the human key path')
  assert.ok(calls.some((c) => c.includes('\\u007f') || c.includes('\\x7f') || c.includes('\x7f')), 'and is cleared the same way')
  const overDraft = goodApp(['draft-cleared', 'click'])
  overDraft.key = () => {} // never sees the clear: types onto the draft at turn end
  const tick = overDraft.tick
  overDraft.tick = (w) => { if (!w.state.working && w.rollout.some((l) => l.includes('task_complete'))) w.rollout.push(prompt(w.now(), 'rig human draft 616263[Hormesis Workspace] Message TURNEND-D-616263')); else tick(w) }
  const bad = await turnEndWith({ draft: true, app: overDraft })
  // Typed onto the human's text: the draft goes out with it (whichever check sees it first).
  assert.match(turnEndVerdict(bad.f).why, /the human's draft was submitted|typed while the human's text stood/)
  assert.equal(bad.f.draftSubmitted, true)
})
