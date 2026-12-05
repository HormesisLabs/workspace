import { describe, expect, it } from 'vitest'
import { FLAP_WINDOW_MS, RECOVERY_CONFIRM_RUNS, type MonitorCard, type MonitorManifest, type MonitorRecord } from '../../../shared/monitors'
import { applyRun, conditionIncidentId, emptyRecord, pendingEntities, runIncidentId, type RunOutcome } from './engine'

const T0 = Date.UTC(2026, 9, 5, 6, 0) // 09:00 Bucharest
const MIN = 60_000
const KEY = 'proj-r:sales'

const M: MonitorManifest = {
  name: 'sales', title: 'Roboshop · vânzări', script: 'sales.sh', interpreter: 'sh', bundle: [], external: [], schedule: { kind: 'every', minutes: 15 },
  tz: 'Europe/Bucharest', timeoutSec: 120, maxOutputKB: 64, env: [], period: 'day',
  events: [{ id: 'new-sale', kind: 'new', title: '{lei} lei · {product}', detail: '#{id} · {source} · acces {access}' }],
  conditions: [{ id: 'access', entity: 'payment', recheck: true }],
  fail: { to: 'lead', needsYouAfterMin: 20, ackLeaseMin: 120 }, resourceLock: null, shadow: false,
}

function approved(): MonitorRecord {
  return { ...emptyRecord(KEY, 'proj-r', 'sales'), approval: { bundleHash: 'h', state: 'approved', cardId: 'c', at: 0, generation: 3 } }
}

const sale = (id: number, lei = 49) => ({ rule: 'new-sale', id: `pay:${id}`, fields: { lei, product: 'Lectura lunii', source: 'tiktok', access: '✅' } })
function card(over: Partial<MonitorCard> = {}): MonitorCard {
  return { status: 'OK', periodOf: '2026-10-05', summary: null, kpis: [], tables: [], series: [], anomalies: [], events: [], conditions: [], nextCursor: null, complete: true, ...over }
}
let n = 0
function outcome(c: MonitorCard | { error: string; stderrTail?: string }, at: number, generation = 3): RunOutcome {
  n++
  return { runId: `r${n}`, generation, scheduledFor: at, startedAt: at, durationMs: 900,
    result: 'error' in c ? { ok: false, error: c.error, stderrTail: c.stderrTail ?? '' } : { ok: true, card: c, truncated: [] } }
}
const ctx = (now: number) => ({ now, projectName: 'Roboshop', clock: (ms: number) => new Date(ms).toISOString().slice(11, 16) })
function run(r: MonitorRecord, c: Parameters<typeof outcome>[0], at: number, generation = 3) {
  return applyRun(r, M, outcome(c, at, generation), ctx(at))
}
const kinds = (intents: { kind: string }[]) => intents.map((i) => i.kind)

describe('monitor engine · events and cursor', () => {
  it('the first complete run sets the baseline: no arrivals, cursor and seen recorded', () => {
    const { record, intents } = run(approved(), card({ events: [sale(4817), sale(4818)], nextCursor: 'seq:10' }), T0)
    expect(kinds(intents)).toEqual(['publish-report'])
    expect(record.baselined).toBe(true)
    expect(record.cursor).toBe('seq:10')
    expect(Object.keys(record.seen['new-sale']).sort()).toEqual(['pay:4817', 'pay:4818'])
  })

  it('two new sales in one run → ONE arrival with two lines (dedupe by rule + id, not by day bucket)', () => {
    const a = run(approved(), card({ events: [sale(4816)], nextCursor: 'seq:9' }), T0).record
    const { record, intents } = run(a, card({ events: [sale(4816), sale(4817), sale(4818)], nextCursor: 'seq:11' }), T0 + 15 * MIN)
    const arrivals = intents.filter((i) => i.kind === 'arrive')
    expect(arrivals).toHaveLength(1)
    expect(arrivals[0]).toMatchObject({ eventIds: ['pay:4817', 'pay:4818'], title: '2 new · Roboshop · vânzări' })
    expect((arrivals[0] as { lines: string[] }).lines[0]).toBe('49 lei · Lectura lunii · #pay:4817 · tiktok · acces ✅')
    // A later same-day sale still arrives (a day-bucket flag would have swallowed it).
    const third = run(record, card({ events: [sale(4819)], nextCursor: 'seq:12' }), T0 + 30 * MIN)
    expect(third.intents.filter((i) => i.kind === 'arrive')).toHaveLength(1)
  })

  it('an out-of-order id (260 completes after 262) still arrives — ids are not commit order', () => {
    const a = run(approved(), card({ events: [sale(262)], nextCursor: 'seq:5' }), T0).record
    const { intents } = run(a, card({ events: [sale(260)], nextCursor: 'seq:6' }), T0 + 15 * MIN)
    expect(intents.filter((i) => i.kind === 'arrive').map((i) => (i as { eventIds: string[] }).eventIds)).toEqual([['pay:260']])
  })

  it('an incomplete batch consumes nothing and keeps the cursor; the same events arrive once it completes', () => {
    const a = run(approved(), card({ nextCursor: 'seq:1' }), T0).record
    const partial = run(a, card({ events: [sale(1)], nextCursor: 'seq:9', complete: false }), T0 + 15 * MIN)
    expect(partial.record.cursor).toBe('seq:1')
    expect(partial.record.seen['new-sale']?.['pay:1']).toBeUndefined()
    expect(kinds(partial.intents)).toContain('health')
    expect(kinds(partial.intents)).not.toContain('arrive')
    const full = run(partial.record, card({ events: [sale(1)], nextCursor: 'seq:9' }), T0 + 30 * MIN)
    expect(full.intents.filter((i) => i.kind === 'arrive')).toHaveLength(1)
    expect(full.record.cursor).toBe('seq:9')
  })

  it('a run from an older generation (changed or paused since it started) never touches state', () => {
    const r = approved()
    const { record, intents } = run(r, card({ events: [sale(1)], nextCursor: 'x' }), T0, 2)
    expect(record.cursor).toBeNull()
    expect(record.baselined).toBe(false)
    expect(record.runs.at(-1)?.outcome).toBe('dropped-stale')
    expect(kinds(intents)).toEqual(['health'])
  })
})

describe('monitor engine · incidents', () => {
  it('a run FAIL → one lead message (no founder arrival); repeats send nothing; a valid run alone does not close it', () => {
    const r1 = run(approved(), { error: 'exit 1', stderrTail: 'fetching DATABASE_URL\nrailway: not logged in' }, T0)
    expect(kinds(r1.intents)).toEqual(['publish-report', 'lead-message'])
    const inc = r1.record.incidents[runIncidentId(KEY)]
    expect(inc).toMatchObject({ state: 'open', episode: 1, detail: 'railway: not logged in (exit 1)', deadlineAt: T0 + 20 * MIN })
    const r2 = run(r1.record, { error: 'exit 1', stderrTail: 'railway: not logged in' }, T0 + 15 * MIN)
    expect(kinds(r2.intents)).toEqual(['publish-report'])
    expect(r2.record.incidents[runIncidentId(KEY)].deadlineAt).toBe(T0 + 20 * MIN) // persisted, never reset
    const r3 = run(r2.record, card({ status: 'WARN' }), T0 + 30 * MIN)
    expect(r3.record.incidents[runIncidentId(KEY)].state).toBe(RECOVERY_CONFIRM_RUNS > 1 ? 'recovering' : 'resolved')
  })

  it('recovery needs the confirming runs, then tells the lead and clears Needs you once', () => {
    let r = run(approved(), { error: 'timeout after 120 s' }, T0).record
    r = { ...r, incidents: { ...r.incidents, [runIncidentId(KEY)]: { ...r.incidents[runIncidentId(KEY)], delivery: { id: 'd1', status: 'delivered', at: T0, attempts: 1 }, needsYou: { itemId: 'ny1', raisedAt: T0 + 20 * MIN } } } }
    let out = run(r, card(), T0 + 25 * MIN)
    for (let i = 1; i < RECOVERY_CONFIRM_RUNS; i++) { expect(kinds(out.intents)).toEqual(['publish-report']); out = run(out.record, card(), T0 + (25 + 15 * i) * MIN) }
    expect(kinds(out.intents)).toEqual(['publish-report', 'lead-resolved', 'needs-you-clear'])
    expect(out.record.incidents[runIncidentId(KEY)].state).toBe('resolved')
  })

  it('a flap (fail again within 30 min of resolving) keeps the episode and sends no new message', () => {
    let r = run(approved(), { error: 'exit 1' }, T0).record
    for (let i = 0; i < RECOVERY_CONFIRM_RUNS; i++) r = run(r, card(), T0 + (15 + 15 * i) * MIN).record
    const resolvedAt = r.incidents[runIncidentId(KEY)].resolvedAt!
    const flap = run(r, { error: 'exit 1' }, resolvedAt + FLAP_WINDOW_MS - MIN)
    expect(kinds(flap.intents)).toEqual(['publish-report'])
    expect(flap.record.incidents[runIncidentId(KEY)]).toMatchObject({ state: 'open', episode: 1 })
    const later = run(r, { error: 'exit 1' }, resolvedAt + FLAP_WINDOW_MS + MIN)
    expect(kinds(later.intents)).toEqual(['publish-report', 'lead-message'])
    expect(later.record.incidents[runIncidentId(KEY)].episode).toBe(2)
  })

  it('an entity incident survives OK runs that do not mention it; it is re-checked; only fresh positive evidence closes it', () => {
    const a = run(approved(), card({ conditions: [{ rule: 'access', entity: 'pay:4818', state: 'fail', note: 'acces ❌ după 20 min' }] }), T0)
    const id = conditionIncidentId(KEY, 'access', 'pay:4818')
    expect(a.record.incidents[id]).toMatchObject({ kind: 'condition', state: 'open' })
    expect(kinds(a.intents)).toEqual(['publish-report', 'lead-message'])
    expect(pendingEntities(a.record, M)).toEqual({ access: ['pay:4818'] })
    const silent = run(a.record, card(), T0 + 15 * MIN) // the sale left the script's window: not recovery
    expect(silent.record.incidents[id].state).toBe('open')
    const unknown = run(silent.record, card({ conditions: [{ rule: 'access', entity: 'pay:4818', state: 'unknown' }] }), T0 + 30 * MIN)
    expect(unknown.record.incidents[id].state).toBe('open')
    const fixed = run(unknown.record, card({ conditions: [{ rule: 'access', entity: 'pay:4818', state: 'ok' }] }), T0 + 45 * MIN)
    expect(fixed.record.incidents[id].state).toBe('resolved')
    expect(pendingEntities(fixed.record, M)).toEqual({})
  })

  it('the baseline run still evaluates an existing FAIL (no arrivals, but the incident opens)', () => {
    const { intents, record } = run(approved(), card({ events: [sale(1)], conditions: [{ rule: 'access', entity: 'pay:1', state: 'fail' }] }), T0)
    expect(kinds(intents)).toEqual(['publish-report', 'lead-message'])
    expect(record.baselined).toBe(true)
  })

  it('fail.to "needs-you" raises at once (no lead step)', () => {
    const m = { ...M, fail: { ...M.fail, to: 'needs-you' as const } }
    const { intents } = applyRun(approved(), m, outcome({ error: 'exit 2' }, T0), ctx(T0))
    expect(kinds(intents)).toEqual(['publish-report', 'needs-you-raise'])
  })
})
