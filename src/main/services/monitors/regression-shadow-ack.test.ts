// Independent the agent probe (338 r3 delta re-review, verify-codex-r3/regression-shadow-ack.test.ts), kept unchanged as a
// regression in r4: the lead shadow delivery recorded may acknowledge through the service.
import { expect, it } from 'vitest'
import { emptyRecord, type RunResult } from './engine'
import { tick as deliveryTick, ack as deliveryAck } from './delivery'
import { shadowView, MonitorsService, type MonitorsPorts, type MonitorsState } from './service'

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

it('the simulated recorded lead can acknowledge a shadow incident through the service', async () => {
  const r = rig(true)
  r.seedApproved()
  r.p.delivery.ack = (record, manifest, id, episode, by, now) =>
    deliveryAck(record, manifest, id, episode, by, now, () => 'lead-pane')
  const svc = new MonitorsService(r.p)
  await r.run(svc, 'FAIL')
  const rec = svc.recordOf('review:check')!
  expect(shadowView(rec).incidents['review:check|run'].lead).toMatchObject({ kind: 'perma', definitionId: 'lead' })
  const by = { paneId: 'lead-pane', human: false }
  // Positive control: delivery accepts this exact lead against the simulated state.
  expect(deliveryAck(shadowView(rec), { fail: { ackLeaseMin: 120 } } as never,
    'review:check|run', 1, by, r.p.now(), () => 'lead-pane')).toMatchObject({ ok: true })
  expect(svc.ack('review', 'check', 'review:check|run', 1, by),
    'The recorded shadow lead must be allowed to hold the same acknowledgement lease as live').toMatchObject({ ok: true })
})
