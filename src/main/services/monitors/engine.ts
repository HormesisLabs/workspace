/**
 * Monitors — the state engine (lane 338 v2). Pure: (record, manifest, run outcome) → (record', intents).
 * The host saves record' durably FIRST, then performs the intents idempotently
 * (CODEX-REVIEW-v2 #3: never consume events before the save).
 *
 *  - Events: identity (rule + opaque id) is separate from the cursor. Dedupe is
 *    by (rule, id), never by "id > max" (ids are not commit order) and never by
 *    the day bucket. The cursor moves only on a COMPLETE, valid batch. The first
 *    complete run sets the baseline: its events never arrive.
 *  - Incidents: run health (`|run`: the run failed or printed FAIL) closes after
 *    RECOVERY_CONFIRM_RUNS valid non-FAIL runs; an entity condition
 *    (`|cond:<rule>|<entity>`) closes only on fresh positive evidence for THAT
 *    entity — an OK run that doesn't mention it changes nothing. A reopen within
 *    FLAP_WINDOW_MS keeps the episode (no new lead message; 438: a Needs-you row
 *    the recovery took away comes back, as a new round of the episode: delivery.ts).
 *  - Deadlines, acks, leases and delivery are the delivery half's (`delivery.ts`);
 *    the engine only opens, refreshes and resolves.
 */
import {
  FLAP_WINDOW_MS, MONITOR_LIMITS, RECOVERY_CONFIRM_RUNS, renderTemplate,
  type MonitorCard, type MonitorIncident, type MonitorIntent, type MonitorManifest, type MonitorRecord, type MonitorRunRecord, type MonitorStatus,
} from '../../../shared/monitors'
import { monitorIncidentTitle } from '../../../shared/monitor-incident'

export type RunResult =
  | { ok: true; card: MonitorCard; truncated: string[] }
  | { ok: false; error: string; stderrTail: string }

export interface RunOutcome {
  runId: string
  generation: number
  scheduledFor: number
  startedAt: number
  durationMs: number
  result: RunResult
}

export interface EngineContext {
  now: number
  projectName: string
  /** Human time for copy ("09:00"), in the monitor's tz; injected so the engine stays pure. */
  clock: (ms: number) => string
}

export interface EngineResult { record: MonitorRecord; intents: MonitorIntent[] }

const RUNS_KEPT = 50
const RESOLVED_KEPT_MS = 30 * 24 * 3_600_000
const CONDITION_CONFIRM_RUNS = 1

export const runIncidentId = (key: string) => `${key}|run`
export const conditionIncidentId = (key: string, rule: string, entity: string) => `${key}|cond:${rule}|${entity}`

export function emptyRecord(key: string, projectId: string, name: string): MonitorRecord {
  return { key, projectId, name, approval: null, paused: false, cursor: null, baselined: false, seen: {}, incidents: {}, runs: [], lastScheduledFor: null }
}

/** Open condition entities to re-check next run (stdin `pendingEntities`), for rules with `recheck`. */
export function pendingEntities(record: MonitorRecord, m: Pick<MonitorManifest, 'conditions'>): Record<string, string[]> {
  const recheck = new Set(m.conditions.filter((c) => c.recheck).map((c) => c.id))
  const out: Record<string, string[]> = {}
  for (const inc of Object.values(record.incidents)) {
    if (inc.kind !== 'condition' || inc.state === 'resolved' || !inc.rule || !inc.entity || !recheck.has(inc.rule)) continue
    ;(out[inc.rule] ??= []).push(inc.entity)
  }
  for (const k of Object.keys(out)) out[k].sort()
  return out
}

function clone(r: MonitorRecord): MonitorRecord {
  return { ...r, seen: Object.fromEntries(Object.entries(r.seen).map(([k, v]) => [k, { ...v }])), incidents: Object.fromEntries(Object.entries(r.incidents).map(([k, v]) => [k, { ...v }])), runs: [...r.runs] }
}

interface Ctx { r: MonitorRecord; m: MonitorManifest; c: EngineContext; out: MonitorIntent[] }

function failMessage(x: Ctx, inc: MonitorIncident): string {
  const what = inc.kind === 'run' ? `monitor ${x.m.name} failed at ${x.c.clock(inc.openedAt)}` : `monitor ${x.m.name}: ${inc.entity} — ${inc.detail}`
  const after = x.m.fail.needsYouAfterMin
  return `${x.c.projectName} ${what}: ${inc.detail}. Card in Reports. If you're on it: workspace.monitors.ack({ incident: "${inc.id}", episode: ${inc.episode} }) (holds ${Math.round(x.m.fail.ackLeaseMin / 60 * 10) / 10} h). ` +
    `Otherwise this goes to Needs you ${after === 0 ? 'now' : `at ${x.c.clock(inc.deadlineAt)}`}. ${inc.kind === 'run' ? 'The next valid runs close it.' : `It closes when the monitor confirms this ${(inc.entity ?? '').split(':')[0] || 'item'} is fixed.`}`
}

/** A failure observed now: open a new episode, reopen a flap, or refresh an open incident. */
function fail(x: Ctx, id: string, kind: MonitorIncident['kind'], rule: string | null, entity: string | null, detail: string): void {
  const now = x.c.now
  const prev = x.r.incidents[id]
  const d = detail.slice(0, MONITOR_LIMITS.anomaly)
  const failureOutput = detail.slice(0, 8000)
  const failures = (prev?.failures ?? 1) + 1
  if (prev && prev.state !== 'resolved') {
    x.r.incidents[id] = { ...prev, state: 'open', lastFailAt: now, okStreak: 0, detail: d, failureOutput, failures }
    // 438: one row per incident: a repeat updates its count and time in place, never a second row.
    if (prev.needsYou?.itemId && !prev.needsYou.clearedAt) x.out.push({ kind: 'needs-you-update', incidentId: id, episode: prev.episode })
    return
  }
  if (prev && prev.resolvedAt !== null && now - prev.resolvedAt < FLAP_WINDOW_MS) {
    // A flap: same episode, no new message; the persisted deadline/ack/needs-you stand. 438: a row the recovery took
    // away comes back as a new round of the episode (delivery.ts `rowGone`).
    x.r.incidents[id] = { ...prev, state: 'open', lastFailAt: now, okStreak: 0, detail: d, failureOutput, resolvedAt: null, failures }
    return
  }
  const toLead = x.m.fail.to === 'lead'
  const inc: MonitorIncident = {
    id, kind, rule, entity, episode: (prev?.episode ?? 0) + 1, state: 'open', openedAt: now, lastFailAt: now, detail: d, failureOutput,
    deadlineAt: now + (toLead ? x.m.fail.needsYouAfterMin * 60_000 : 0),
    lead: null, delivery: null, ack: null, needsYou: null, okStreak: 0, resolvedAt: null, failures: 1, needsYouRound: 0, snoozedUntil: null,
  }
  x.r.incidents[id] = inc
  if (toLead) x.out.push({ kind: 'lead-message', incidentId: id, episode: inc.episode, text: failMessage(x, inc) })
  else x.out.push({ kind: 'needs-you-raise', incidentId: id, episode: inc.episode, title: needsYouTitle(x, inc), detail: inc.detail })
}

/** 438: titled by the monitor ("Roboshop monitor 'errors' failing"), never by the script's error. */
function needsYouTitle(x: Ctx, inc: MonitorIncident): string {
  return monitorIncidentTitle({ projectName: x.c.projectName, name: x.m.name, kind: inc.kind, entity: inc.entity })
}

/** Positive evidence: count it; resolve after `need` confirming runs. */
function recover(x: Ctx, id: string, need: number): void {
  const prev = x.r.incidents[id]
  if (!prev || prev.state === 'resolved') return
  const okStreak = prev.okStreak + 1
  if (okStreak < need) { x.r.incidents[id] = { ...prev, state: 'recovering', okStreak }; return }
  x.r.incidents[id] = { ...prev, state: 'resolved', okStreak, resolvedAt: x.c.now }
  // The lead was messaged when this episode opened; delivery no-ops if that message never landed.
  if (x.m.fail.to === 'lead') x.out.push({ kind: 'lead-resolved', incidentId: id, episode: prev.episode, text: `${x.c.projectName} monitor ${x.m.name}: resolved (${prev.detail}).` })
  // 438: the row goes with this run, not after the lead's settling window.
  if (prev.needsYou && !prev.needsYou.clearedAt) x.out.push({ kind: 'needs-you-clear', incidentId: id, episode: prev.episode })
}

function failCard(error: string): MonitorCard {
  return { status: 'FAIL', periodOf: null, summary: error, kpis: [], tables: [], series: [], anomalies: [], events: [], conditions: [], nextCursor: null, complete: false }
}

function firstLine(s: string): string {
  return s.split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? ''
}

function pruneSeen(seen: Record<string, number>, now: number): Record<string, number> {
  const horizon = now - MONITOR_LIMITS.seenRetentionDays * 86_400_000
  let entries = Object.entries(seen).filter(([, at]) => at >= horizon)
  if (entries.length > MONITOR_LIMITS.seenMax) entries = entries.sort((a, b) => b[1] - a[1]).slice(0, MONITOR_LIMITS.seenMax)
  return Object.fromEntries(entries)
}

/** Apply one finished run. The returned record must be saved before any intent is performed. */
export function applyRun(record: MonitorRecord, m: MonitorManifest, o: RunOutcome, c: EngineContext): EngineResult {
  const x: Ctx = { r: clone(record), m, c, out: [] }
  const run: MonitorRunRecord = { runId: o.runId, generation: o.generation, scheduledFor: o.scheduledFor, startedAt: o.startedAt, durationMs: o.durationMs, outcome: 'ok', events: 0, arrivals: 0 }
  const keep = () => { x.r.runs = [...x.r.runs, run].slice(-RUNS_KEPT); x.r.lastScheduledFor = Math.max(x.r.lastScheduledFor ?? 0, o.scheduledFor) }

  // A run started under an older approval/pause generation never touches state.
  if (!x.r.approval || x.r.approval.state !== 'approved' || o.generation !== x.r.approval.generation) {
    run.outcome = 'dropped-stale'
    x.r.runs = [...x.r.runs, run].slice(-RUNS_KEPT)
    x.out.push({ kind: 'health', monitorKey: x.r.key, code: 'stale-generation', detail: `run ${o.runId} (generation ${o.generation}) finished after the monitor changed or paused; dropped` })
    return { record: x.r, intents: x.out }
  }

  if (!o.result.ok) {
    run.outcome = 'run-error'
    run.error = o.result.error
    const step = firstLine(o.result.stderrTail)
    fail(x, runIncidentId(x.r.key), 'run', null, null, step ? `${step} (${o.result.error})` : o.result.error)
    x.r.incidents[runIncidentId(x.r.key)].failureOutput = `${o.result.error}\n${o.result.stderrTail}`.slice(0, 8000)
    x.out.unshift({ kind: 'publish-report', monitorKey: x.r.key, status: 'FAIL', card: failCard(step || o.result.error), runId: o.runId, scheduledFor: o.scheduledFor })
    keep()
    return { record: x.r, intents: x.out }
  }

  const card = o.result.card
  const status: MonitorStatus = card.status
  run.outcome = status === 'FAIL' ? 'fail' : status === 'WARN' ? 'warn' : 'ok'
  if (o.result.truncated.length) x.out.push({ kind: 'health', monitorKey: x.r.key, code: 'truncated', detail: o.result.truncated.join('; ') })

  // Run health: a printed FAIL is a failure; any valid non-FAIL run is evidence of recovery.
  if (status === 'FAIL') {
    fail(x, runIncidentId(x.r.key), 'run', null, null, card.anomalies[0] ?? card.summary ?? 'the monitor reported FAIL')
    x.r.incidents[runIncidentId(x.r.key)].failureOutput = JSON.stringify(card).slice(0, 8000)
  }
  else recover(x, runIncidentId(x.r.key), RECOVERY_CONFIRM_RUNS)

  // Entity conditions: evaluated on every valid run, baseline or not (a pre-existing FAIL is still a FAIL).
  for (const cond of card.conditions) {
    const id = conditionIncidentId(x.r.key, cond.rule, cond.entity)
    if (cond.state === 'fail') fail(x, id, 'condition', cond.rule, cond.entity, cond.note ?? `${cond.rule} failed`)
    else if (cond.state === 'ok') recover(x, id, CONDITION_CONFIRM_RUNS)
    // 'unknown' (and absence) is not recovery.
  }

  // Events + cursor: only a complete batch is consumed.
  run.events = card.events.length
  if (!card.complete) {
    x.out.push({ kind: 'health', monitorKey: x.r.key, code: 'incomplete', detail: `run ${o.runId} returned a partial batch (complete: false); the cursor stays at ${x.r.cursor ?? 'start'} and no event is consumed` })
  } else {
    const fresh = new Map<string, Array<{ id: string; fields: MonitorCard['events'][number]['fields'] }>>()
    for (const e of card.events) {
      const seen = (x.r.seen[e.rule] ??= {})
      if (seen[e.id] !== undefined) continue
      seen[e.id] = c.now
      if (x.r.baselined) (fresh.get(e.rule) ?? fresh.set(e.rule, []).get(e.rule)!).push(e)
    }
    for (const rule of m.events) {
      const list = fresh.get(rule.id)
      if (!list?.length) continue
      const lines = list.map((e) => [renderTemplate(rule.title, e), rule.detail ? renderTemplate(rule.detail, e) : ''].filter(Boolean).join(' · '))
      x.out.push({ kind: 'arrive', monitorKey: x.r.key, rule: rule.id, eventIds: list.map((e) => e.id), title: list.length === 1 ? renderTemplate(rule.title, list[0]) : `${list.length} new · ${m.title}`, lines })
      run.arrivals += list.length
    }
    for (const rule of Object.keys(x.r.seen)) x.r.seen[rule] = pruneSeen(x.r.seen[rule], c.now)
    if (card.nextCursor !== null) x.r.cursor = card.nextCursor
    x.r.baselined = true
  }

  for (const [id, inc] of Object.entries(x.r.incidents)) if (inc.state === 'resolved' && inc.resolvedAt !== null && c.now - inc.resolvedAt > RESOLVED_KEPT_MS) delete x.r.incidents[id]
  x.out.unshift({ kind: 'publish-report', monitorKey: x.r.key, status, card, runId: o.runId, scheduledFor: o.scheduledFor })
  keep()
  return { record: x.r, intents: x.out }
}
