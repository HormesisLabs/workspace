// Independent the agent probes (338 r2 Codex final review, verify-codex/regression-review.test.ts), kept as regressions in r3.
// Adapted only by the ports r3 adds (approvalOf/awaitApproval: the judge card read back; delivery.leads: shadow's lead
// lookup) and one positive control (shadow did log the failure). Her assertions are unchanged.
import { expect, it } from 'vitest'
import { emptyRecord, type RunResult } from './engine'
import { tick as deliveryTick } from './delivery'
import { MonitorsService, type MonitorsPorts, type MonitorsState } from './service'

function rig(shadow: boolean) {
  let now = 1_800_000_000_000
  let state: MonitorsState = { records: {}, previews: {} }
  let status: 'OK' | 'FAIL' = 'FAIL'
  let approvalAvailable = false
  const effects: Array<{ kind: string; at: number }> = []
  const p: MonitorsPorts = {
    roots: () => [{ projectId: 'review', projectName: 'Review', root: '/review' }],
    listManifests: () => [{ stem: 'check', raw: {
      name: 'check', title: 'Review check', script: 'check.sh', tz: 'UTC',
      schedule: { every: '15m' }, shadow,
    } }],
    readBundle: () => ({ ok: true, hash: 'approved-bytes', files: [], notPinned: [], totalBytes: 0 }),
    snapshot: () => '/snapshot', verifySnapshot: () => true, cronValid: () => null,
    run: async () => ({ startedAt: now, durationMs: 1, result: {
      ok: true, truncated: [], card: {
        status, summary: status, periodOf: null, kpis: [], tables: [], series: [],
        anomalies: [], events: [], conditions: [], nextCursor: null, complete: true,
      },
    } as RunResult }),
    requestApproval: async () => ({ ok: true, cardId: 'persisted-card',
      decided: approvalAvailable ? Promise.resolve('approved' as const) : new Promise(() => {}),
    }),
    approvalOf: async () => ({ state: approvalAvailable ? 'approved' as const : 'pending' as const, bundleHash: 'approved-bytes' }),
    awaitApproval: () => new Promise(() => {}),
    publish: () => {}, arrive: () => 'reports-only', health: () => {},
    shadowLog: ({ intent }) => { effects.push({ kind: intent.kind, at: now }) },
    scheduler: { occurrencesBetween: () => [], dueOccurrence: () => null, offer: () => {} },
    delivery: { dispatch: async () => {}, tick: deliveryTick,
      ack: () => ({ ok: false, error: 'unused' }),
      leads: async () => ({ permas: () => [{ projectId: 'review', id: 'lead', displayName: 'Lead', role: 'lead', enabled: true }], panes: () => [], paneForPerma: () => null, projectName: () => 'Review' }) },
    load: () => JSON.parse(JSON.stringify(state)),
    save: (next) => { state = JSON.parse(JSON.stringify(next)) },
    now: () => now, newId: () => String(now), clock: () => '09:00', periodOf: () => '2026-10-07',
    log: { info: () => {}, warn: () => {} },
  }
  return {
    p, effects,
    seedApproved() { state.records['review:check'] = {
      ...emptyRecord('review:check', 'review', 'check'),
      approval: { bundleHash: 'approved-bytes', state: 'approved', cardId: 'persisted-card', at: now, generation: 1 },
    } },
    decideAfterRestart() { approvalAvailable = true },
    advance(minutes: number) { now += minutes * 60_000 },
    async run(svc: MonitorsService, next: 'OK' | 'FAIL') {
      status = next
      await svc.execute({ key: 'review:check', scheduledFor: now, generation: 1 })
    },
  }
}

it('restart reconciles a persisted pending approval instead of returning an inert card id', async () => {
  const r = rig(false)
  const before = new MonitorsService(r.p)
  await before.submit('review', 'check')
  expect(before.recordOf('review:check')?.approval?.state).toBe('pending')
  // Old process and its unresolved Promise are gone. Judge now has a decision.
  r.decideAfterRestart()
  const after = new MonitorsService(r.p)
  after.tick()
  await after.submit('review', 'check')
  await Promise.resolve()
  await Promise.resolve()
  expect(after.recordOf('review:check')?.approval?.state,
    'Persisted pending card must be reconciled after restart').toBe('approved')
})

it('shadow recovery waits for the same settling window as live delivery', async () => {
  const r = rig(true)
  r.seedApproved()
  const svc = new MonitorsService(r.p)
  await r.run(svc, 'FAIL')
  r.advance(20); svc.tick()
  // 438 (PM ruling 4): ONE valid run closes it, and its Needs-you row goes at once; the lead's "resolved" still waits.
  r.advance(10); await r.run(svc, 'OK')
  svc.tick() // shadow simulates the row's clear from its own state, on the delivery timer
  expect(svc.recordOf('review:check')?.incidents['review:check|run'].state).toBe('resolved')
  expect(r.effects.filter(e => e.kind === 'lead-resolved'),
    'Shadow must not claim a resolution that live delivery suppresses during the flap window').toEqual([])
  r.advance(15); await r.run(svc, 'FAIL')
  expect(svc.recordOf('review:check')?.incidents['review:check|run'].episode).toBe(1)
  // r3 positive control: the shadow path did run (the failure and the deadline escalation were logged, and the row's
  // clear at the recovery).
  expect(r.effects.map(e => e.kind)).toEqual(['lead-message', 'needs-you-raise', 'needs-you-clear'])
})
