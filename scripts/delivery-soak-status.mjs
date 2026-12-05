/**
 * 701 scenario T: the Program Status Protocol (OSC 7501) in a real app pane, with real Claude (and Codex) on the secondary rig.
 * Its gate for turning `programStatus` on in public builds (671 DELIVERY §4, item 1). By name only: `--scenarios T`.
 * The rig tree must have FEATURES.programStatus on (a founder-flag copy; a public tree answers nothing and T stops with a rig error).
 *
 *  1. Handshake: Claude's OSC 7501 query is answered (`[7501] <id>: answered the agent's OSC 7501 query`), and its first report arrives.
 *  2. A turn that ends on a status report stays calm: the row reads `osc7501`, the run's report is not blocked, and the app logs
 *     `flash: calm` for it, never a shown card.
 *  3. AskUserQuestion is loud: the report is blocked:question and no calm line is written for it.
 *  4. A permission prompt is loud: blocked:permission, no calm line.
 *  5. Resume: 10 runs of sleep -> wake (the unarchive path, a new Claude each time): every run answers its query and reports; ZERO
 *     "no report 10 s after its answered query" lines (the PROD Lead case).
 *  6. Codex reports unasked (no query is answered for it).
 *  7. A crash (SIGKILL of Claude) leaves no stale report: working or blocked is never what the row says afterwards.
 *
 * The decisions live in the pure functions below (tested without a rig, scripts/delivery-soak.status.test.mjs). `runStatusStandard`
 * only drives the pane and collects the facts. It never reads a credential and answers no trust dialog.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

export const RESUME_RUNS = 10
const ANSWERED = (sessionId) => new RegExp(`\\[7501\\] ${sessionId}: answered the agent's OSC 7501 query`)
const SILENT = (sessionId) => new RegExp(`\\[7501\\] ${sessionId}: no report \\d+ s after its answered query`)

/** What a row's report says, from `/api/agents/active` (state, kind), never a message. */
export const reportOf = (row) => row?.programStatus ? { state: row.programStatus.state, kind: row.programStatus.kind ?? null, source: row.statusSource ?? null, at: row.programStatus.at ?? 0 } : null

/**
 * The app logs one `agent-notification-route { … }` block per notice (toast.ts; electron-log prints it like util.inspect: single quotes, but
 * DOUBLE quotes for a string with an apostrophe, such as the muted notice "…the founder's screen"; booleans and null bare).
 * Fields kept: the pane and session, what Needs you made of it (`needsYou: 'ask:question'`), whether it alerted (`flash`: calm, muted or held),
 * and the delivery facts that decide whether the human saw it: `decision` (alert | duplicate | replay | policy), `quiet`, `recipient`, `delivery`.
 * @returns {{at: number, sessionId: string|null, paneId: string|null, needsYou: string|null, flash: string|null, decision: string|null, quiet: boolean|null, recipient: string|null, delivery: string|null}[]}
 */
export function parseRoutes(text) {
  const out = []
  const re = /\[(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3})\][^\n]*agent-notification-route \{\n([\s\S]*?)\n\}/g
  for (let m; (m = re.exec(text));) {
    const f = {}
    for (const line of m[2].split('\n')) {
      const kv = /^\s*(\w+): (.*?),?\s*$/.exec(line)
      if (kv) f[kv[1]] = parseValue(kv[2])
    }
    out.push({ at: Date.parse(m[1].replace(' ', 'T')), sessionId: f.sessionId ?? null, paneId: f.paneId ?? null, needsYou: f.needsYou ?? null, flash: f.flash ?? null,
      decision: f.decision ?? null, quiet: typeof f.quiet === 'boolean' ? f.quiet : null, recipient: f.recipient ?? null, delivery: f.delivery ?? null })
  }
  return out
}
function parseValue(raw) {
  const q = raw[0]
  if (q === "'" || q === '"' || q === '`') {
    let v = ''
    for (let i = 1; i < raw.length; i++) {
      if (raw[i] === '\\' && i + 1 < raw.length) { v += raw[++i]; continue }
      if (raw[i] === q) return v
      v += raw[i]
    }
    return v
  }
  if (raw === 'true') return true
  if (raw === 'false') return false
  if (raw === 'null' || raw === 'undefined') return null
  return Number.isFinite(Number(raw)) ? Number(raw) : raw
}
/** An alert the HUMAN saw: a live, first-time ask routed to the human, not quiet, with no calm, muted or held mark. A missing field is never a yes. */
export const isVisibleAlert = (r) => r.needsYou?.startsWith('ask:') === true && !r.flash && r.decision === 'alert' && r.recipient === 'human' && r.quiet === false && r.delivery === 'live'
/** What reached the human for this pane and turn: calm (in Needs you, no alert) or loud (a visible alert). */
export function alertsOf(routes, { sessionId, paneId, since }) {
  const mine = routes.filter((r) => r.at >= since && ((sessionId && r.sessionId === sessionId) || (paneId && r.paneId === paneId)))
  const calm = mine.filter((r) => r.flash?.startsWith('calm:'))
  const loud = mine.filter(isVisibleAlert)
  return { calm, loud, seen: mine }
}

/** Step 1: answered, and a report followed (so the run is `osc7501`, not `inferred`). */
export function judgeHandshake({ answered, silent, row }) {
  if (!answered) return 'the OSC 7501 query was never answered (is programStatus on in the rig tree?)'
  if (silent) return 'no report followed the answered query'
  if (!reportOf(row)) return 'the row carries no report after the first turn'
  return null
}

/** Step 2: a turn that ended on a status report: THIS pane's notice for THIS turn was calm and nothing alerted. */
export function judgeCalm({ row, routes, sessionId, paneId, since }) {
  const r = reportOf(row)
  if (!r) return 'the row carries no report'
  if (r.state === 'blocked') return `the report says blocked (${r.kind ?? 'no kind'}) after a plain status turn`
  if (r.source !== 'osc7501') return `the row's state came from ${r.source}, not the report`
  const { calm, loud } = alertsOf(routes, { sessionId, paneId, since })
  if (loud.length) return `a loud ask (${loud[0].needsYou}) was raised for this pane's status-report turn`
  if (!calm.length) return 'no calm notice for this pane and turn: the status-report ask was never routed, or was attributed elsewhere'
  return null
}

/** Steps 3 and 4: a blocked question or permission is loud: blocked:<kind> AND this pane's own ask alerted, and nothing about it was calm. */
export function judgeLoud(kind, { row, routes, sessionId, paneId, since }) {
  const r = reportOf(row)
  if (!r) return 'the row carries no report'
  if (r.state !== 'blocked' || r.kind !== kind) return `the report is ${r.state}${r.kind ? `:${r.kind}` : ''}, not blocked:${kind}`
  const { calm, loud, seen } = alertsOf(routes, { sessionId, paneId, since })
  if (calm.length) return `this pane's ${kind} ask was calmed (${calm.length} calm notice(s)); it must be loud`
  if (!loud.some((x) => x.needsYou === `ask:${kind}` || x.needsYou?.startsWith(`ask:${kind}:`))) return `no human-visible alert for this pane's ${kind} ask (dropped, quiet, muted, a duplicate, a replay or not addressed to the human): routes seen ${JSON.stringify(seen.map((x) => ({ needsYou: x.needsYou, decision: x.decision, quiet: x.quiet, recipient: x.recipient, delivery: x.delivery, flash: x.flash ? x.flash.slice(0, 20) : null })))}`
  return null
}

/** Step 5: one resume run. */
export function judgeResumeRun({ answered, silent, row }) {
  if (!answered) return 'the woken Claude never had its query answered'
  if (silent) return 'no report 10 s after the answered query'
  if (!reportOf(row)) return 'the woken pane carries no report'
  return null
}

/** Step 6: Codex sends a report of its own, after our brief, without being asked (we answered no query for it). */
export function judgeCodex({ answered, row, briefAt }) {
  if (answered) return 'a query was answered for Codex: it must report unasked'
  const r = reportOf(row)
  if (!r) return 'Codex reported nothing'
  if (r.at < briefAt) return 'Codex has only a report older than its brief: no fresh report of its own turn'
  return null
}

/** Step 7: after SIGKILL. The process must be gone, the post-exit listing must have SUCCEEDED (an HTTP error is not "absent"), and ANY pre-crash report must have cleared. */
export function judgeCrash({ row, exited, listed = true, status = null }) {
  if (!exited) return 'the killed Claude process is still alive'
  if (!listed) return `the post-exit pane listing failed${status ? ` (HTTP ${status})` : ''}: an error is not an absent pane`
  const r = reportOf(row)
  if (r) return `the pre-crash report is still on the row after the crash (${r.state}${r.kind ? `:${r.kind}` : ''})`
  if (row?.state === 'working' || row?.state === 'blocked') return `the row still says ${row.state} after the crash`
  return null
}

/** @returns {Promise<{id: string, title: string, pass: boolean, why: string, steps?: object}>} */
export async function runStatusStandard(ctx, id, { title, waitUntil, sleep, RigError, resumeRuns = RESUME_RUNS, slackMs = 1_000 }) {
  const { app, ev, rig } = ctx
  const steps = {}
  const fail = (step, why) => ({ id, title, pass: false, why: `step ${step}: ${why}`, steps })
  const dir = (n) => { const d = join(rig.cwdRoot, n); mkdirSync(d, { recursive: true }); return d }
  const rowOf = (pane) => app.row(pane)
  const reported = (pane, ms = 60_000) => waitUntil(async () => { const r = await rowOf(pane); return reportOf(r) ? r : null }, ms, 1_000)
  const lines = (re, since) => app.logTail(re, 5_000).filter((l) => Date.parse(l.slice(1, 24).replace(' ', 'T')) >= since - slackMs)
  const summarize = ({ calm, loud }) => ({ calm: calm.length, loud: loud.map((x) => x.needsYou) })
  const close = (pane) => app.api('DELETE', `/api/panes/${pane.tabId}/${pane.paneId}`).catch(() => {})

  // 1. Handshake and first report.
  const t = await app.spawnAgent('T1', { cwd: dir('T1'), title: 'soak T1' })
  await app.brief(t, 'Reply with exactly: READY')
  await app.waitIdle(t, 'after READY', 180_000)
  const first = await reported(t)
  steps.handshake = { answered: lines(ANSWERED(t.sessionId), 0).length, silent: lines(SILENT(t.sessionId), 0).length, report: reportOf(first) }
  if (!steps.handshake.answered && !first) throw new RigError('scenario T: the rig tree answered no OSC 7501 query and Claude reported nothing: its FEATURES.programStatus is off (use a founder-flag tree)')
  let bad = judgeHandshake({ answered: steps.handshake.answered, silent: steps.handshake.silent, row: first })
  if (bad) return fail(1, bad)

  // 2. A turn ending on a status report stays calm.
  let since = Date.now()
  await app.brief(t, 'Finish with a short status report to the human in exactly this form, nothing else: "Status: all done. Let me know if you want anything else?"')
  await app.waitIdle(t, 'after the status report', 180_000)
  await sleep(3_000)
  const calmRow = await rowOf(t)
  const ids = (pane) => ({ sessionId: pane.sessionId, paneId: pane.paneId, since })
  steps.calm = { report: reportOf(calmRow), alerts: summarize(alertsOf(app.logRoutes(), ids(t))) }
  bad = judgeCalm({ row: calmRow, routes: app.logRoutes(), ...ids(t) })
  if (bad) return fail(2, bad)

  // 3. AskUserQuestion is loud (its own pane, left blocked and closed).
  const q = await app.spawnAgent('T-ask', { cwd: dir('T-ask'), title: 'soak T-ask' })
  since = Date.now()
  await app.brief(q, 'Use the AskUserQuestion tool once to ask me "Which colour?" with the options Red and Blue, and wait for my answer.')
  const asked = await waitUntil(async () => ((await app.state(q)) === 'blocked' ? await rowOf(q) : null), 120_000, 1_000)
  await sleep(2_000)
  steps.question = { report: reportOf(asked), alerts: summarize(alertsOf(app.logRoutes(), ids(q))) }
  bad = asked ? judgeLoud('question', { row: asked, routes: app.logRoutes(), ...ids(q) }) : 'the pane never stopped at its question'
  await close(q)
  if (bad) return fail(3, bad)

  // 4. A permission prompt is loud (default permission mode: Claude asks before a Bash command).
  const p = await app.spawnAgent('T-perm', { cwd: dir('T-perm'), title: 'soak T-perm', isolate: false, autoCommand: 'claude --permission-mode default' })
  since = Date.now()
  await app.brief(p, 'Run exactly this one Bash command, once, in the foreground, and nothing else: touch soak-t.done')
  const asking = await waitUntil(async () => ((await app.state(p)) === 'blocked' ? await rowOf(p) : null), 120_000, 1_000)
  await sleep(2_000)
  steps.permission = { report: reportOf(asking), alerts: summarize(alertsOf(app.logRoutes(), ids(p))) }
  bad = asking ? judgeLoud('permission', { row: asking, routes: app.logRoutes(), ...ids(p) }) : 'the pane never stopped at its permission prompt'
  await close(p)
  if (bad) return fail(4, bad)

  // 5. Resume: sleep -> wake, `resumeRuns` times; each new Claude must be asked and must report.
  steps.resume = []
  let pane = t
  for (let i = 1; i <= resumeRuns; i++) {
    await app.waitIdle(pane, `before sleep ${i}`, 120_000)
    const pidBefore = pane.claudePid
    const slept = await app.sleepPane(pane)
    if (!slept.asleep) return fail(5, `run ${i}: the pane never went to sleep (${slept.result})`)
    await sleep(3_000)
    since = Date.now()
    pane = await app.wakePane(pane)
    await app.waitIdle(pane, `after wake ${i}`, 240_000, { notPid: pidBefore ?? null })
    // A turn gives the report its chance, as a human's next message would.
    await app.brief(pane, `Reply with exactly: RUN${i}`)
    await app.waitIdle(pane, `after RUN${i}`, 180_000)
    await sleep(12_000) // PROGRAM_STATUS_SILENT_MS is 10 s: the miss line needs its window to pass
    const row = await rowOf(pane)
    const run = { run: i, answered: lines(ANSWERED(pane.sessionId), since).length, silent: lines(SILENT(pane.sessionId), since).length, report: reportOf(row) }
    steps.resume.push(run)
    ev('status-resume-run', run)
    bad = judgeResumeRun({ answered: run.answered, silent: run.silent, row })
    if (bad) return fail(5, `run ${i} of ${resumeRuns}: ${bad}`)
  }

  // 7 before 6 (it needs a live Claude): SIGKILL, wait for the process to be gone, then the pre-crash report (idle and done too) must clear.
  const pid = app.claudePidFor(pane)
  if (!pid) throw new RigError('scenario T: no Claude process to crash')
  const before = reportOf(await rowOf(pane))
  process.kill(pid, 'SIGKILL')
  const exited = !!(await waitUntil(() => { try { process.kill(pid, 0); return false } catch { return true } }, 30_000, 250))
  let last = null
  const cleared = await waitUntil(async () => { last = await app.listing(pane); return judgeCrash({ row: last.row, exited, listed: last.listed, status: last.status }) ? null : last }, 60_000, 1_000)
  // The verdict is read from the same successful listing that cleared it: the recorded snapshot is that listing, never a later or earlier read.
  steps.crash = { exited, before, listed: last?.listed ?? false, status: last?.status ?? null, report: reportOf(last?.row), state: last?.row?.state ?? null }
  if (!cleared) return fail(7, judgeCrash({ row: last?.row, exited, listed: last?.listed ?? false, status: last?.status }) ?? 'the pane never listed after the crash')
  bad = judgeCrash({ row: cleared.row, exited, listed: cleared.listed })
  if (bad) return fail(7, bad)

  // 6. Codex reports unasked.
  try { execFileSync('which', ['codex'], { stdio: 'ignore' }) } catch { throw new RigError('scenario T: the codex CLI is not on PATH, so "Codex reports unasked" cannot be proved') }
  const cx = await app.spawnAgent('T-codex', { cwd: dir('T-codex'), title: 'soak T-codex', kind: 'codex' })
  const briefAt = Date.now()
  await app.brief(cx, 'Reply with exactly: READY')
  // Codex keeps no Claude transcript, so `waitIdle` would time out on a healthy pane: wait for Codex's own fresh report to rest.
  const cxRow = await waitUntil(async () => { const r = await rowOf(cx); const rep = reportOf(r); return rep && rep.at >= briefAt && r.state === 'idle' ? r : null }, 240_000, 1_000)
  steps.codex = { answered: lines(ANSWERED(cx.sessionId), 0).length, report: reportOf(cxRow) }
  await close(cx)
  bad = cxRow ? judgeCodex({ answered: steps.codex.answered, row: cxRow, briefAt }) : 'Codex never sent a fresh report of its own turn (no report newer than the brief, at rest) within 240 s'
  if (bad) return fail(6, bad)

  await close(pane)
  return { id, title, pass: true, why: `handshake answered; status turn calm; question and permission loud; ${resumeRuns} resumes answered and reported with 0 misses; Codex reported unasked; a crash left no stale report`, steps }
}
