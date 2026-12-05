// 701: scenario T (the OSC 7501 status standard). The decisions are pure and proved here; the driver is run against a fake app.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SCENARIOS, FULL, pickScenarios } from './delivery-soak-lib.mjs'
import { judgeHandshake, judgeCalm, judgeLoud, judgeResumeRun, judgeCodex, judgeCrash, parseRoutes, alertsOf, isVisibleAlert, reportOf, runStatusStandard } from './delivery-soak-status.mjs'

const row = (state, kind, source = 'osc7501', extra = {}) => ({ state: 'idle', statusSource: source, programStatus: { state, ...(kind ? { kind } : {}), at: 1000 }, ...extra })
const route = (o) => ({ at: 5000, sessionId: 's1', paneId: 'p1', needsYou: null, flash: null, decision: 'alert', quiet: false, recipient: 'human', delivery: 'live', ...o })
const ID = { sessionId: 's1', paneId: 'p1', since: 4000 }
const CALM = 'calm: its agent reported it is not blocked (osc7501:done); in Needs you, no alert'

test('T is registered, by name only, and never in --full', () => {
  assert.equal(SCENARIOS.T.statusStandard, true)
  assert.ok(!FULL.includes('T'))
  assert.deepEqual(pickScenarios({ list: 't' }), ['T'])
})

// The block exactly as electron-log writes it (util.inspect: single quotes, DOUBLE quotes around a string with an apostrophe).
const block = (at, o) => `[2026-11-25 ${at}] [info]   (toast)                 agent-notification-route {
  id: 'toast-1',
  title: 'Claude needs permission',
  sourceEvent: 'claude-hook:notification',
  decision: '${o.decision ?? 'alert'}',
  delivery: '${o.delivery ?? 'live'}',
  scope: 'agent',
  kind: 'permission',
  paneId: '${o.paneId ?? 'p1'}',
  sessionId: '${o.sessionId ?? 's1'}',
  recipient: '${o.recipient ?? 'human'}',
  quiet: ${o.quiet ?? false},
  needsYou: 'ask:permission:run a command',
  needsYouRule: 'native-permission'${o.flash ? `,\n  flash: ${o.flash}` : ''}
}
`
const MUTED = `"muted: its pane is on the founder's screen"`
const at = (n) => `13:09:${String(n).padStart(2, '0')}.000`

test('parseRoutes reads electron-log blocks: quotes of both kinds, booleans, and the delivery fields', () => {
  const r = parseRoutes(block(at(1), {}) + block(at(2), { flash: MUTED, quiet: true }) + block(at(3), { flash: "'calm: its agent reported it is not blocked (osc7501:done); in Needs you, no alert'" }) + block(at(4), { recipient: 'lead' }))
  assert.equal(r.length, 4)
  assert.deepEqual([r[0].sessionId, r[0].paneId, r[0].needsYou, r[0].decision, r[0].quiet, r[0].recipient, r[0].delivery, r[0].flash], ['s1', 'p1', 'ask:permission:run a command', 'alert', false, 'human', 'live', null])
  assert.equal(r[1].flash, "muted: its pane is on the founder's screen") // the double-quoted apostrophe string
  assert.equal(r[1].quiet, true)
  assert.match(r[2].flash, /^calm:/)
  assert.equal(r[3].recipient, 'lead')
})

test('only the visible control is a human-visible alert; a quiet duplicate, a replay, a non-human recipient and the muted notice as electron-log formats it all FAIL the loud check', () => {
  const q = { row: row('blocked', 'permission'), ...ID }
  const verdict = (o) => judgeLoud('permission', { ...q, routes: parseRoutes(block(at(5), o)).map((r) => ({ ...r, at: 5000 })) })
  assert.equal(verdict({}), null, 'the visible control must pass')
  assert.match(verdict({ decision: 'duplicate', quiet: true }), /no human-visible alert/)
  assert.match(verdict({ decision: 'duplicate' }), /no human-visible alert/)
  assert.match(verdict({ decision: 'replay', delivery: 'replay' }), /no human-visible alert/)
  assert.match(verdict({ delivery: 'replay' }), /no human-visible alert/)
  assert.match(verdict({ recipient: 'lead' }), /no human-visible alert/)
  assert.match(verdict({ recipient: 'unknown' }), /no human-visible alert/)
  assert.match(verdict({ quiet: true }), /no human-visible alert/)
  assert.match(verdict({ flash: MUTED }), /no human-visible alert/) // the reviewer's control: double-quoted muted wording
  assert.match(verdict({ flash: "'held: exact repeat of the card on screen, updated in place'" }), /no human-visible alert/)
  // a missing field is never loud
  for (const k of ['decision', 'recipient', 'quiet', 'delivery']) assert.equal(isVisibleAlert({ ...route({ needsYou: 'ask:permission' }), [k]: null }), false, k)
})

test('alertsOf: only this pane\'s notices since the turn count', () => {
  const routes = [route({ needsYou: 'ask:question' }), route({ sessionId: 's9', paneId: 'p9', needsYou: 'ask:question' }), route({ at: 1, needsYou: 'ask:question' }),
    route({ needsYou: 'ask:permission', flash: CALM.replace('calm', 'muted') }), route({ flash: CALM })]
  const a = alertsOf(routes, ID)
  assert.equal(a.loud.length, 1)
  assert.equal(a.calm.length, 1)
})

test('handshake: unanswered, silent and report-less runs fail; an answered, reporting run passes', () => {
  assert.match(judgeHandshake({ answered: 0, silent: 0, row: row('idle') }), /never answered/)
  assert.match(judgeHandshake({ answered: 1, silent: 1, row: row('idle') }), /no report followed/)
  assert.match(judgeHandshake({ answered: 1, silent: 0, row: { state: 'idle' } }), /no report/)
  assert.equal(judgeHandshake({ answered: 1, silent: 0, row: row('idle') }), null)
})

test('calm: needs THIS pane\'s calm notice; a blocked report, an inferred state, a loud ask or an unrelated pane\'s calm event fail', () => {
  const ok = { row: row('done'), routes: [route({ flash: CALM, needsYou: 'ask:question' })], ...ID }
  assert.equal(judgeCalm(ok), null)
  assert.match(judgeCalm({ ...ok, row: row('blocked', 'question') }), /says blocked/)
  assert.match(judgeCalm({ ...ok, row: row('done', undefined, 'inferred') }), /came from inferred/)
  assert.match(judgeCalm({ ...ok, routes: [...ok.routes, route({ needsYou: 'ask:question' })] }), /loud ask/)
  // the reviewer's control: the only calm event belongs to another pane
  assert.match(judgeCalm({ ...ok, routes: [route({ sessionId: 's9', paneId: 'p9', flash: CALM })] }), /no calm notice for this pane/)
  assert.match(judgeCalm({ ...ok, routes: [] }), /no calm notice/)
})

test('loud: needs THIS pane\'s alert of the right kind; a dropped alert, a calm one or another pane\'s fail', () => {
  const q = { row: row('blocked', 'question'), routes: [route({ needsYou: 'ask:question' })], ...ID }
  assert.equal(judgeLoud('question', q), null)
  assert.equal(judgeLoud('permission', { row: row('blocked', 'permission'), routes: [route({ needsYou: 'ask:permission:run a command' })], ...ID }), null)
  assert.match(judgeLoud('question', { ...q, row: row('blocked', 'permission') }), /not blocked:question/)
  assert.match(judgeLoud('question', { ...q, row: row('working') }), /not blocked:question/)
  // the reviewer's control: blocked report, but no alert was raised (a dropped alert)
  assert.match(judgeLoud('question', { ...q, routes: [] }), /no human-visible alert/)
  assert.match(judgeLoud('question', { ...q, routes: [route({ needsYou: 'ask:question', flash: "muted: its pane is on the founder's screen" })] }), /no human-visible alert/)
  assert.match(judgeLoud('question', { ...q, routes: [route({ sessionId: 's9', paneId: 'p9', needsYou: 'ask:question' })] }), /no human-visible alert/)
  assert.match(judgeLoud('question', { ...q, routes: [route({ needsYou: 'ask:question' }), route({ flash: CALM })] }), /calmed/)
})

test('resume: a missed handshake is a failure (the PROD Lead case)', () => {
  assert.equal(judgeResumeRun({ answered: 1, silent: 0, row: row('idle') }), null)
  assert.match(judgeResumeRun({ answered: 1, silent: 1, row: row('idle') }), /no report 10 s/)
  assert.match(judgeResumeRun({ answered: 0, silent: 0, row: row('idle') }), /never had its query answered/)
})

test('codex: needs a fresh report of its own turn, with no query answered', () => {
  assert.equal(judgeCodex({ answered: 0, row: row('idle'), briefAt: 500 }), null)
  assert.match(judgeCodex({ answered: 1, row: row('idle'), briefAt: 500 }), /must report unasked/)
  assert.match(judgeCodex({ answered: 0, row: { state: 'idle' }, briefAt: 500 }), /reported nothing/)
  assert.match(judgeCodex({ answered: 0, row: row('idle'), briefAt: 2000 }), /older than its brief/)
})

test('crash: the process must be gone and ANY pre-crash report must clear, idle and done included', () => {
  assert.equal(judgeCrash({ row: { state: 'gone' }, exited: true }), null)
  assert.equal(judgeCrash({ row: null, exited: true, listed: true }), null) // a successful listing that omits the pane is clearance
  assert.match(judgeCrash({ row: null, exited: true, listed: false, status: 503 }), /listing failed \(HTTP 503\)/) // an HTTP error is not absent
  assert.match(judgeCrash({ row: { state: 'gone' }, exited: false }), /still alive/)
  for (const s of ['idle', 'done', 'working', 'blocked', 'error']) assert.match(judgeCrash({ row: row(s), exited: true }), /pre-crash report is still on the row/)
  assert.match(judgeCrash({ row: { state: 'working' }, exited: true }), /still says working/)
  assert.equal(reportOf(null), null)
})

// A fake app that behaves as the standard says. `miss` makes resume run N miss its handshake; `dropAlerts` raises none; `keepReport` leaves the pre-crash row.
function fakeCtx({ miss = 0, dropAlerts = false, misattribute = false, listings = [] } = {}) {
  const log = []; const routes = []; const rows = new Map(); let n = 0; let t0 = Date.now()
  const stamp = () => { const d = new Date(), z = (x, w = 2) => String(x).padStart(w, '0'); return `[${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())}.${z(d.getMilliseconds(), 3)}]` }
  const addr = (name, kind) => ({ name, paneId: `p${++n}`, tabId: `t${n}`, sessionId: `s${n}`, cwd: `/x/${name}`, kind })
  const rep = (state, kind) => ({ statusSource: 'osc7501', programStatus: { state, ...(kind ? { kind } : {}), at: Date.now() } })
  const app = {
    async spawnAgent(name, o = {}) { const p = addr(name, o.kind); rows.set(p.paneId, { state: 'idle' }); return p },
    async brief(p, text) {
      if (!p.kind || p.kind === 'claude') log.push(`${stamp()} [info]   (pty)  [7501] ${p.sessionId}: answered the agent's OSC 7501 query`)
      rows.set(p.paneId, { state: 'idle', ...rep('idle') })
      const note = (o) => { if (!dropAlerts) routes.push({ at: Date.now(), sessionId: misattribute ? 'other' : p.sessionId, paneId: misattribute ? 'other' : p.paneId, needsYou: null, flash: null, decision: 'alert', quiet: false, recipient: 'human', delivery: 'live', ...o }) }
      if (/AskUserQuestion/.test(text)) { rows.set(p.paneId, { state: 'blocked', ...rep('blocked', 'question') }); note({ needsYou: 'ask:question' }) }
      else if (/touch soak-t/.test(text)) { rows.set(p.paneId, { state: 'blocked', ...rep('blocked', 'permission') }); note({ needsYou: 'ask:permission' }) }
      else if (/status report/.test(text)) { rows.set(p.paneId, { state: 'idle', ...rep('done') }); note({ needsYou: 'ask:question', flash: 'calm: its agent reported it is not blocked (osc7501:done); in Needs you, no alert' }) }
      else if (/RUN(\d+)/.test(text) && Number(/RUN(\d+)/.exec(text)[1]) === miss) log.push(`${stamp()} [warn]  (pty)  [7501] ${p.sessionId}: no report 10 s after its answered query; this run falls back`)
    },
    async waitIdle(p) { p.claudePid = 100 + n },
    async row(p) { return { paneId: p.paneId, ...(rows.get(p.paneId) ?? { state: 'gone' }) } },
    async listing(p) { const next = listings.shift(); if (next) return next; const r = await app.row(p); return { listed: true, status: 200, row: rows.has(p.paneId) && r.state !== 'gone' || r.programStatus ? r : null } },
    async state(p) { return (await app.row(p)).state },
    async sleepPane() { return { asleep: true } },
    async wakePane(p) { const q = { ...p, sessionId: `s${++n}` }; rows.set(q.paneId, { state: 'idle', ...rep('idle') }); log.push(`${stamp()} [info]   (pty)  [7501] ${q.sessionId}: answered the agent's OSC 7501 query`); return q },
    async api() { return { status: 200 } },
    claudePidFor() { return 4242 },
    logTail(re, k) { return log.filter((l) => re.test(l)).slice(-k) },
    logRoutes() { return routes },
  }
  return { ctx: { app, ev: () => {}, rig: { cwdRoot: '/tmp' } }, rows, app, t0 }
}
const deps = (o = {}) => ({ title: 't', slackMs: 0, sleep: () => new Promise((r) => setTimeout(r, 3)), waitUntil: async (fn) => { for (let i = 0; i < 4; i++) { const v = await fn(); if (v) return v } return null }, RigError: class extends Error {}, ...o })
// The real signal(0) probe of the crash step is faked: pid 4242 is "alive" until it is killed, then gone.
function withKill(rows, { keepReport }) {
  const real = process.kill; let dead = false
  process.kill = (pid, sig) => {
    if (pid !== 4242) return real(pid, sig)
    if (sig === 0) { if (dead) { const e = new Error('ESRCH'); e.code = 'ESRCH'; throw e } return true }
    dead = true
    for (const [k, v] of rows) rows.set(k, keepReport ? v : { state: 'gone' })
    return true
  }
  return () => { process.kill = real }
}

test('the driver passes a fake app that follows the standard (all seven steps)', async () => {
  const { ctx, rows, app } = fakeCtx()
  const restore = withKill(rows, {})
  // Codex: its own report after the brief, at rest.
  const spawn = app.spawnAgent; app.spawnAgent = async (name, o) => { const p = await spawn(name, o); return p }
  try {
    const r = await runStatusStandard(ctx, 'T', deps({ resumeRuns: 3 }))
    assert.equal(r.pass, true, r.why)
    assert.equal(r.steps.resume.length, 3)
    assert.equal(r.steps.crash.exited, true)
    assert.equal(r.steps.crash.report, null)
  } finally { restore() }
})

test('the driver fails a run whose resume missed its handshake, naming the run', async () => {
  const { ctx } = fakeCtx({ miss: 2 })
  const r = await runStatusStandard(ctx, 'T', deps({ resumeRuns: 3 }))
  assert.equal(r.pass, false)
  assert.match(r.why, /step 5: run 2 of 3: no report 10 s/)
})

test('the driver fails when no calm notice was routed, or when it was attributed to another pane (reviewer control)', async () => {
  for (const o of [{ dropAlerts: true }, { misattribute: true }]) {
    const { ctx } = fakeCtx(o)
    const r = await runStatusStandard(ctx, 'T', deps({ resumeRuns: 1 }))
    assert.equal(r.pass, false)
    assert.match(r.why, /step 2: no calm notice for this pane/)
  }
})

test('the driver fails a crash that leaves the pre-crash idle report on the row (reviewer control)', async () => {
  const { ctx, rows } = fakeCtx()
  const restore = withKill(rows, { keepReport: true })
  try {
    const r = await runStatusStandard(ctx, 'T', deps({ resumeRuns: 1 }))
    assert.equal(r.pass, false)
    assert.match(r.why, /step 7: the pre-crash report is still on the row/)
  } finally { restore() }
})

test('the driver fails a failed post-exit listing followed by the unchanged pre-crash report (reviewer control: HTTP 503 was read as absent)', async () => {
  const { ctx, rows } = fakeCtx({ listings: [{ listed: false, status: 503, row: null }] })
  const restore = withKill(rows, { keepReport: true })
  try {
    const r = await runStatusStandard(ctx, 'T', deps({ resumeRuns: 1 }))
    assert.equal(r.pass, false)
    assert.match(r.why, /step 7: the pre-crash report is still on the row/)
  } finally { restore() }
})

test('the driver passes a failed listing followed by a successful one that clears the pane', async () => {
  const { ctx, rows } = fakeCtx({ listings: [{ listed: false, status: 503, row: null }, { listed: true, status: 200, row: null }] })
  const restore = withKill(rows, {})
  try {
    const r = await runStatusStandard(ctx, 'T', deps({ resumeRuns: 1 }))
    assert.equal(r.pass, true, r.why)
    assert.equal(r.steps.crash.listed, true)
  } finally { restore() }
})

test('the driver fails when every post-exit listing fails', async () => {
  const { ctx, rows } = fakeCtx({ listings: Array.from({ length: 10 }, () => ({ listed: false, status: 503, row: null })) })
  const restore = withKill(rows, {})
  try {
    const r = await runStatusStandard(ctx, 'T', deps({ resumeRuns: 1 }))
    assert.equal(r.pass, false)
    assert.match(r.why, /step 7: the post-exit pane listing failed \(HTTP 503\)/)
  } finally { restore() }
})

test('the driver stops with a rig error when the tree answers no query (flag off)', async () => {
  const { ctx, app } = fakeCtx()
  const brief = app.brief
  app.brief = async (p, t) => { await brief(p, t); app.logTail = () => []; ctx.app.row = async (q) => ({ paneId: q.paneId, state: 'idle' }) }
  await assert.rejects(runStatusStandard(ctx, 'T', deps()), /FEATURES.programStatus is off/)
})
