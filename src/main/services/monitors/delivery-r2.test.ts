// 338 r2: regressions from the Claude review of the Codex half (the agent, VERDICT-claude.md), adopted as tests.
import { describe, expect, it, vi } from 'vitest'
import type { MonitorIntent, MonitorManifest, MonitorRecord } from '../../../shared/monitors'
import { applyRun, emptyRecord, type RunOutcome } from './engine'
import { leadRetryDelayMs } from '../../../shared/monitors'
import { MonitorDelivery, tick as deliveryTick, type DeliveryPorts, type DeliveryReceipt } from './delivery'
import { MonitorsService, type MonitorsPorts, type MonitorsState } from './service'

const MIN = 60_000
const manifest = {
  name: 'sales', title: 'Roboshop · vânzări', shadow: false, events: [], conditions: [],
  fail: { to: 'lead', needsYouAfterMin: 20, ackLeaseMin: 120 },
} as unknown as MonitorManifest
const approved = (): MonitorRecord => ({ ...emptyRecord('p:sales', 'p', 'sales'), approval: { bundleHash: 'h', state: 'approved', cardId: null, at: 0, generation: 1 } })
const card = (status: 'OK' | 'FAIL') => ({ status, periodOf: null, summary: status, kpis: [], tables: [], series: [], anomalies: status === 'FAIL' ? ['db down'] : [], events: [], conditions: [], nextCursor: null, complete: true })
const run = (at: number, status: 'OK' | 'FAIL'): RunOutcome => ({ runId: `r${at}`, generation: 1, scheduledFor: at, startedAt: at, durationMs: 1, result: { ok: true, card: card(status) as never, truncated: [] } })

function ports(now: () => number) {
  const raised: string[] = [], cleared: string[] = [], sent: string[] = [], resolved: string[] = []
  const p: DeliveryPorts = {
    now, permas: () => [{ projectId: 'p', id: 'lead', displayName: 'PM', role: 'lead', enabled: true }], panes: () => [],
    paneForPerma: () => 'lead-pane', projectName: () => 'Roboshop',
    sendLead: vi.fn(async (_l, _t, meta) => { sent.push(meta.key); return { id: meta.key, status: 'delivered' } as DeliveryReceipt }),
    resolved: vi.fn(async (_l, _t, key) => { resolved.push(key) }),
    raise: vi.fn((x) => { raised.push(x.incidentId); return `att:${x.incidentId}` }),
    clear: vi.fn((k) => { cleared.push(k) }),
  }
  return { p, raised, cleared, sent, resolved }
}

describe('338 r2 · flap, shadow, retry', () => {
  it('P1 flap after a cleared Needs-you item: a re-failure must reach someone again', async () => {
    let now = 0
    const f = ports(() => now)
    const d = new MonitorDelivery(f.p)
    let rec = approved()
    const update = (fn: (r: MonitorRecord) => MonitorRecord) => (rec = fn(rec))
    const step = async (status: 'OK' | 'FAIL') => {
      const r = applyRun(rec, manifest, run(now, status), { now, projectName: 'Roboshop', clock: () => '09:00' })
      rec = r.record
      for (const i of r.intents) if ('incidentId' in i) await d.dispatch(rec, i, update)
    }
    const tickAll = async () => { for (const i of d.tick(rec, manifest, now)) await d.dispatch(rec, i, update) }
    await step('FAIL')                    // t=0: lead message
    now = 20 * MIN; await tickAll()       // deadline: Needs you raised
    expect(f.raised).toHaveLength(1)
    now = 30 * MIN; await step('OK')
    now = 45 * MIN; await step('OK')      // 2 confirming runs: resolved → lead told "resolved", item cleared
    now = 60 * MIN; await step('FAIL')    // fails again 15 min after the resolution (inside FLAP_WINDOW)
    // It keeps failing for a day; nobody hears again.
    for (let t = 61; t <= 24 * 60; t += 15) { now = t * MIN; await step('FAIL'); await tickAll() }
    const inc = rec.incidents['p:sales|run']
    expect(inc.state).toBe('open')
    // Expected: the founder (or the lead) hears about the re-failure after "resolved" + "cleared" went out.
    // Invariant: an open, unacked incident is never left behind a "resolved" signal: if the item was cleared it is
    // raised again, and if the lead was told "resolved" it is messaged again.
    expect(f.cleared.length === 0 || f.raised.length > 1).toBe(true)
    expect(f.resolved.length === 0 || f.sent.length > 1).toBe(true)
  })

  it('P1 shadow mode: an open incident is logged once, not on every 15 s tick', async () => {
    let state: MonitorsState = { records: {}, previews: {} }
    let now = Date.UTC(2026, 9, 7, 9, 0)
    const shadow: MonitorIntent['kind'][] = []
    const raw = { name: 'sales', title: 'Roboshop', script: 's.sh', schedule: { every: '15m' }, tz: 'Europe/Bucharest', shadow: true }
    const p: MonitorsPorts = {
      roots: () => [{ projectId: 'p', projectName: 'Roboshop', root: '/p' }],
      listManifests: () => [{ stem: 'sales', raw }],
      readBundle: () => ({ ok: true, hash: 'h', files: [], notPinned: [], totalBytes: 0 }),
      snapshot: () => '/snap', verifySnapshot: () => true, cronValid: () => null,
      run: async () => ({ result: { ok: false, error: 'exit 1', stderrTail: 'db down' }, startedAt: now, durationMs: 1 }),
      requestApproval: async () => ({ ok: true, cardId: 'c', decided: Promise.resolve('approved' as const) }),
      approvalOf: async () => ({ state: 'approved', bundleHash: 'h' }), awaitApproval: () => new Promise(() => {}),
      publish: () => {}, arrive: () => 'reports-only', health: () => {},
      shadowLog: (e) => { shadow.push(e.intent.kind) },
      scheduler: { occurrencesBetween: () => [], dueOccurrence: () => null, offer: () => {} },
      delivery: { dispatch: async () => {}, tick: (r, m, n) => deliveryTick(r, m, n), ack: () => ({ ok: false, error: 'x' }),
        leads: async () => ({ permas: () => [{ projectId: 'p', id: 'lead', displayName: 'PM', role: 'lead', enabled: true }], panes: () => [], paneForPerma: () => null, projectName: () => 'Roboshop' }) },
      load: () => state, save: (s) => { state = JSON.parse(JSON.stringify(s)) },
      now: () => now, newId: () => 'x', clock: () => '09:00', periodOf: () => '2026-10-07', log: { info: () => {}, warn: () => {} },
    }
    const svc = new MonitorsService(p)
    await svc.submit('p', 'sales'); await new Promise((r) => setTimeout(r, 0))
    const gen = svc.recordOf('p:sales')!.approval!.generation
    await svc.execute({ key: 'p:sales', scheduledFor: now, generation: gen })
    const afterRun = shadow.length
    const flush = () => new Promise((r) => setTimeout(r, 0))
    for (let i = 0; i < 4 * 60; i++) { now += 15_000; svc.tick(); await flush() } // one hour of 15 s ticks (r3: shadow dispatch awaits the lead lookup)
    const perHour = shadow.length - afterRun
    // Exactly once per would-be effect: the run's lead message, then the Needs-you raise at the deadline.
    expect(shadow.filter((k) => k === 'lead-message')).toHaveLength(1)
    expect(shadow.filter((k) => k === 'needs-you-raise')).toHaveLength(1)
    expect(perHour).toBe(1)
    // A restart (a new service over the saved state) logs nothing again: the marker is persisted, not in memory.
    const before = shadow.length
    const restarted = new MonitorsService(p)
    for (let i = 0; i < 40; i++) { now += 15_000; restarted.tick(); await flush() }
    expect(shadow.length).toBe(before)
    expect(Object.keys(state.records['p:sales'].shadowLogged ?? {}).sort()).toEqual(['p:sales|run#1:lead-message', 'p:sales|run#1:needs-you-raise'])
  })

  it('P2 ticks during a slow lead send join it: one transport attempt, never one queued per tick', async () => {
    let now = 0
    const f = ports(() => now)
    let release: (r: DeliveryReceipt) => void = () => {}
    let calls = 0
    f.p.sendLead = vi.fn(async (_l, _t, meta) => {
      calls++
      if (calls === 1) return new Promise<DeliveryReceipt>((res) => { release = res })
      return { id: meta.key, status: 'pending' } as DeliveryReceipt
    })
    const d = new MonitorDelivery(f.p)
    let rec = approved()
    const update = (fn: (r: MonitorRecord) => MonitorRecord) => (rec = fn(rec))
    const r = applyRun(rec, manifest, run(0, 'FAIL'), { now: 0, projectName: 'Roboshop', clock: () => '09:00' }); rec = r.record
    const first = d.dispatch(rec, r.intents.find((i) => i.kind === 'lead-message')!, update)
    await Promise.resolve(); await Promise.resolve()
    const joined: Promise<void>[] = []
    for (let i = 1; i <= 8; i++) { now = i * 15_000; for (const x of d.tick(rec, manifest, now)) if (x.kind === 'lead-message') joined.push(d.dispatch(rec, x, update)) } // 2 min of ticks
    expect(joined).toHaveLength(8)
    // Each tick got the in-flight send itself, not an attempt chained behind it.
    for (const j of joined) expect(j).toBe(first)
    // The send ends uncertain ('pending': no backoff applies), so a chained attempt would now type the message again.
    release({ id: 'k', status: 'pending' })
    await first; await Promise.all(joined)
    expect(calls).toBe(1)
  })

  it('a failed lead send backs off 15 s, 30 s, 1 min … (capped at 15 min) instead of retrying every tick forever', async () => {
    let now = 0
    const f = ports(() => now)
    let calls = 0
    f.p.sendLead = vi.fn(async (_l, _t, meta) => { calls++; return { id: meta.key, status: 'failed' } as DeliveryReceipt })
    const d = new MonitorDelivery(f.p)
    let rec = approved()
    const update = (fn: (r: MonitorRecord) => MonitorRecord) => (rec = fn(rec))
    const r = applyRun(rec, manifest, run(0, 'FAIL'), { now: 0, projectName: 'Roboshop', clock: () => '09:00' }); rec = r.record
    await d.dispatch(rec, r.intents.find((i) => i.kind === 'lead-message')!, update)
    for (let t = 15_000; t <= 10 * MIN; t += 15_000) { now = t; for (const x of d.tick(rec, manifest, now)) if (x.kind === 'lead-message') await d.dispatch(rec, x, update) }
    // Attempts at 0, 15 s, 45 s, 1:45, 3:45, 7:45 → 6 in 10 min, not 41.
    expect(calls).toBe(6)
    expect([1, 2, 3, 6, 7, 99].map(leadRetryDelayMs)).toEqual([15_000, 30_000, 60_000, 480_000, 900_000, 900_000])
  })
})
