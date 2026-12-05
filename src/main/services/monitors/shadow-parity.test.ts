// 338 r3: the Codex final review (the agent, REVIEW-codex.md) #3 — shadow mode records what live delivery would do, when
// it would do it: the same settling window, deadline, lease and dedupe, across a restart. Live runs here over inert
// recording ports (a durable ledger like delivery.json); shadow runs over its own simulated state. The two must match.
import { describe, expect, it } from 'vitest'
import { emptyRecord, type RunResult } from './engine'
import { MonitorDelivery, type DeliveryPorts, type LeadLookup } from './delivery'
import { MonitorsService, type MonitorsPorts, type MonitorsState } from './service'

const MIN = 60_000
const T0 = Date.UTC(2026, 9, 7, 9, 0)
const leads: LeadLookup = {
  permas: () => [{ projectId: 'p', id: 'lead', displayName: 'PM Roboshop', role: 'lead', enabled: true }],
  panes: () => [], paneForPerma: () => 'lead-pane', projectName: () => 'Roboshop',
}
type Effect = { kind: string; at: number }

function world(shadow: boolean) {
  let state: MonitorsState = { records: {}, previews: {} }
  let now = T0
  let status: 'OK' | 'FAIL' = 'FAIL'
  const effects: Effect[] = []
  const ledger = new Set<string>() // live: durable across restarts, like userData/monitors/delivery.json
  const once = (key: string, kind: string) => { if (!ledger.has(key)) { ledger.add(key); effects.push({ kind, at: (now - T0) / MIN }) } }
  const inert: DeliveryPorts = {
    ...leads, now: () => now,
    sendLead: async (_l, _t, meta) => { once(meta.key, 'lead-message'); return { id: meta.key, status: 'delivered' } },
    resolved: async (_l, _t, key) => { once(key, 'lead-resolved') },
    raise: ({ incidentId }) => { once(`${incidentId}:needs-you-raise`, 'needs-you-raise'); return `att:${incidentId}` },
    clear: (identity) => { once(`${identity}:needs-you-clear`, 'needs-you-clear') },
  }
  const ports = (): MonitorsPorts => {
    const live = new MonitorDelivery(inert) // a new process: a fresh in-memory delivery over the same ledger
    return {
      roots: () => [{ projectId: 'p', projectName: 'Roboshop', root: '/p' }],
      listManifests: () => [{ stem: 'sales', raw: { name: 'sales', title: 'Roboshop · vânzări', script: 's.sh', schedule: { every: '15m' }, tz: 'UTC', shadow } }],
      readBundle: () => ({ ok: true, hash: 'h', files: [], notPinned: [], totalBytes: 0 }),
      snapshot: () => '/snap', verifySnapshot: () => true, cronValid: () => null,
      run: async () => ({ startedAt: now, durationMs: 1, result: { ok: true, truncated: [], card: {
        status, summary: status, periodOf: null, kpis: [], tables: [], series: [], anomalies: status === 'FAIL' ? ['db down'] : [], events: [], conditions: [], nextCursor: null, complete: true,
      } } as RunResult }),
      requestApproval: async () => ({ ok: false, error: 'unused' }),
      approvalOf: async () => ({ state: 'approved', bundleHash: 'h' }), awaitApproval: () => new Promise(() => {}),
      publish: () => {}, arrive: () => 'reports-only', health: () => {},
      shadowLog: (e) => { effects.push({ kind: e.intent.kind, at: (e.at - T0) / MIN }) },
      scheduler: { occurrencesBetween: () => [], dueOccurrence: () => null, offer: () => {} },
      delivery: { dispatch: (r, i, u) => live.dispatch(r, i, u), tick: (r, m, n) => live.tick(r, m, n), ack: (r, m, id, ep, by, n) => live.ack(r, m, id, ep, by, n), leads: async () => leads },
      load: () => JSON.parse(JSON.stringify(state)), save: (s) => { state = JSON.parse(JSON.stringify(s)) },
      now: () => now, newId: () => String(now), clock: () => '09:00', periodOf: () => '2026-10-07', log: { info: () => {}, warn: () => {} },
    }
  }
  state.records['p:sales'] = { ...emptyRecord('p:sales', 'p', 'sales'), approval: { bundleHash: 'h', state: 'approved', cardId: 'card', at: T0, generation: 1 } }
  const flush = () => new Promise((r) => setTimeout(r, 0))
  return {
    effects, get state() { return state },
    /** Minute by minute: a tick every minute, a run where `runs` says, a restart at `restartAt`. */
    async play(runs: Record<number, 'OK' | 'FAIL'>, until: number, restartAt: number, acts: Record<number, (svc: MonitorsService) => void> = {}) {
      let svc = new MonitorsService(ports())
      for (let m = 0; m <= until; m++) {
        now = T0 + m * MIN
        if (m === restartAt) svc = new MonitorsService(ports())
        if (runs[m]) { status = runs[m]; await svc.execute({ key: 'p:sales', scheduledFor: now, generation: 1 }) }
        acts[m]?.(svc)
        svc.tick(); await flush(); await flush()
      }
      return svc
    },
  }
}

async function both(runs: Record<number, 'OK' | 'FAIL'>, until: number, restartAt: number) {
  const live = world(false), shadow = world(true)
  await live.play(runs, until, restartAt)
  await shadow.play(runs, until, restartAt)
  return { live: live.effects, shadow: shadow.effects, shadowState: shadow.state }
}

describe('338 r3 · shadow matches live delivery', () => {
  // 438 (PM ruling 4): one valid run closes the incident and its Needs-you row goes with that run; the lead's "resolved"
  // still waits out the settling window. A flap inside it brings the row back (a new round), never a second lead message.
  it('a flap inside the settling window: neither claims "resolved"; the lead heard of the failure once; the row came back (restart in between)', async () => {
    const r = await both({ 0: 'FAIL', 30: 'OK', 45: 'FAIL', 60: 'FAIL', 75: 'FAIL', 90: 'FAIL', 105: 'FAIL' }, 150, 50)
    expect(r.live).toEqual([{ kind: 'lead-message', at: 0 }, { kind: 'needs-you-raise', at: 20 }, { kind: 'needs-you-clear', at: 30 }, { kind: 'needs-you-raise', at: 45 }])
    expect(r.shadow).toEqual(r.live)
  })

  it('a sustained recovery: the Needs-you row goes with the first valid run; "resolved" once the window has passed — after a restart inside it', async () => {
    const r = await both({ 0: 'FAIL', 30: 'OK', 45: 'OK', 60: 'OK', 75: 'OK', 90: 'OK' }, 120, 50)
    expect(r.live).toEqual([{ kind: 'lead-message', at: 0 }, { kind: 'needs-you-raise', at: 20 }, { kind: 'needs-you-clear', at: 30 }, { kind: 'lead-resolved', at: 60 }])
    expect(r.shadow).toEqual(r.live)
    // Shadow's simulated delivery is persisted apart from the real incident, so a cut-over starts live delivery clean.
    const rec = r.shadowState.records['p:sales']
    expect(rec.incidents['p:sales|run']).toMatchObject({ lead: null, delivery: null, needsYou: null })
    expect(rec.shadowDelivery?.['p:sales|run']).toMatchObject({ episode: 1, lead: { name: 'PM Roboshop' }, delivery: { status: 'delivered' }, needsYou: { itemId: 'shadow:p:sales|run#1' } })
  })

  it('a restart after "resolved" went out: neither repeats it (live: the durable ledger; shadow: the persisted marker)', async () => {
    const r = await both({ 0: 'FAIL', 30: 'OK', 45: 'OK', 60: 'OK', 75: 'OK', 90: 'OK' }, 120, 90)
    expect(r.live).toEqual([{ kind: 'lead-message', at: 0 }, { kind: 'needs-you-raise', at: 20 }, { kind: 'needs-you-clear', at: 30 }, { kind: 'lead-resolved', at: 60 }])
    expect(r.shadow).toEqual(r.live)
  })

  it('the recorded LEAD acknowledges before the deadline: the lease holds across a restart, then expires the same way', async () => {
    const lead = { paneId: 'lead-pane', human: false }
    const acts = { 5: (svc: MonitorsService) => { expect(svc.ack('p', 'sales', 'p:sales|run', 1, lead)).toMatchObject({ ok: true, leaseUntil: T0 + 125 * MIN }) } }
    const runs = { 0: 'FAIL', 15: 'FAIL', 30: 'FAIL', 45: 'FAIL', 60: 'FAIL', 90: 'FAIL', 120: 'FAIL', 135: 'FAIL' } as const
    const live = world(false), shadow = world(true)
    await live.play(runs, 140, 60, acts)
    await shadow.play(runs, 140, 60, acts)
    // Held past the 20-minute deadline by the 2 h lease (restart at 60 inside it); raised when it lapses at 125.
    expect(live.effects).toEqual([{ kind: 'lead-message', at: 0 }, { kind: 'needs-you-raise', at: 125 }])
    expect(shadow.effects).toEqual(live.effects)
    // The lease is on the real incident; shadow's simulated lead/receipt never are.
    const inc = shadow.state.records['p:sales'].incidents['p:sales|run']
    expect(inc.ack).toMatchObject({ by: 'perma:p:lead', leaseUntil: T0 + 125 * MIN })
    expect(inc).toMatchObject({ lead: null, delivery: null, needsYou: null })
  })

  it('another pane cannot acknowledge in either mode', async () => {
    const acts = { 5: (svc: MonitorsService) => { expect(svc.ack('p', 'sales', 'p:sales|run', 1, { paneId: 'other-pane', human: false })).toEqual({ ok: false, error: 'only the recorded lead or the human may acknowledge' }) } }
    const live = world(false), shadow = world(true)
    await live.play({ 0: 'FAIL', 15: 'FAIL' }, 30, -1, acts)
    await shadow.play({ 0: 'FAIL', 15: 'FAIL' }, 30, -1, acts)
    expect(live.effects).toEqual([{ kind: 'lead-message', at: 0 }, { kind: 'needs-you-raise', at: 20 }])
    expect(shadow.effects).toEqual(live.effects)
  })

  it('an ack holds the deadline in both: acked before it, Needs you is never raised', async () => {
    const acts = { 5: (svc: MonitorsService) => { expect(svc.ack('p', 'sales', 'p:sales|run', 1, { paneId: null, human: true })).toMatchObject({ ok: true }) } }
    const live = world(false), shadow = world(true)
    await live.play({ 0: 'FAIL', 15: 'FAIL', 30: 'FAIL', 45: 'FAIL' }, 60, -1, acts)
    await shadow.play({ 0: 'FAIL', 15: 'FAIL', 30: 'FAIL', 45: 'FAIL' }, 60, -1, acts)
    expect(live.effects).toEqual([{ kind: 'lead-message', at: 0 }])
    expect(shadow.effects).toEqual(live.effects)
  })
})
