import { transition, type LaneCommand } from './lanes/machine'
import { waitingOn } from './lanes/board'
import { handoffs } from './workspace-health/invariants'
import { expect, it } from 'vitest'
import { ackStateOf } from './provider-availability'
import { interactionProgress, laneProgress } from './handoff-progression'
import { WorkspaceHealthService } from './workspace-health/service'
import type { HealthSnapshot } from './workspace-health/invariants'
import type { LaneRecord } from '../../shared/lanes'
const lane = (state: LaneRecord['state']): LaneRecord => ({ id: 'test', state, stateSince: 100, createdAt: 100, updatedAt: 100, round: 1, maxRounds: 3, project: 'project', release: 187, title: 'Repair', owner: { paneId: 'worker', sessionId: 'worker-pty' }, reviewer: { paneId: 'reviewer', sessionId: 'review-pty' }, integrator: { paneId: 'integrator', sessionId: 'integrator-pty' }, lead: { paneId: 'lead', sessionId: 'lead-pty' }, base: '/candidate', baseSha: null, brief: '/brief', artifacts: { patch: '/patch', report: '/report', sha: 'abc', review: null }, gate: '', gateResult: null, required: [], events: [], stalled: null, tokens: { owner: 0, reviewer: 0 } })
it('does not fail pending or parked human input as though it had been submitted', () => {
  const assignment = { id: 'a', at: 100, status: 'pending' as const, kind: 'delegation' as const, source: { sessionId: 'lead', title: 'Lead' }, target: { sessionId: 'worker', title: 'Worker' } }
  expect(ackStateOf(assignment, 1_000_000)).toBe('n/a')
})
it('names the next owner for delivery, failed review, PASS and release-ready artifacts', () => {
  expect(laneProgress(lane('delivered'), 1000)).toMatchObject({ stage: 'delivered-result', nextOwner: 'reviewer' })
  expect(laneProgress(lane('failed'), 1000)).toMatchObject({ stage: 'reviewed', nextOwner: 'worker' })
  expect(laneProgress(lane('passed'), 1000)).toMatchObject({ stage: 'reviewed', nextOwner: 'integrator' })
  expect(laneProgress(lane('staged'), 1000)).toMatchObject({ nextOwner: 'integrator', reason: 'release-ready-awaits-integrator' })
  // The authoritative board waits on a human when no integrator exists; silently assigning the lead hid that obligation.
  expect(laneProgress({ ...lane('passed'), integrator: null }, 1000)).toMatchObject({ nextOwner: null, nextOwnerRole: 'human' })
  expect(laneProgress(lane('working'), 9_999_999)?.actionable).toBe(false)
})
it('projects a parked draft accurately and never equates a linked reply with a reviewed result', () => {
  const i = { id: 'a', at: 1, updatedAt: 1, status: 'pending' as const, kind: 'delegation' as const, sourceTitle: 'Lead', sourceKey: 'lead', target: { paneId: 'p', title: 'Worker' }, answered: false, parked: { draft: true, reason: 'human draft' } }
  expect(interactionProgress(i, undefined, 1_000_000)).toMatchObject({ stage: 'parked', nextOwner: 'lead', reason: 'human-draft' })
  expect(interactionProgress({ ...i, status: 'delivered', parked: undefined, answered: true }, undefined, 1_000_000)).toMatchObject({ stage: 'acknowledged', nextOwner: 'lead' })
})
it('RC327 F1 (524): a withdrawn hand-off is terminal: no stage, never queued work to check or retry; a failed one still is', () => {
  const i = { id: 'w', at: 1, updatedAt: 2, status: 'withdrawn' as const, kind: 'delegation' as const, sourceTitle: 'Lead', sourceKey: 'lead', target: { paneId: 'p', title: 'Worker' }, answered: false }
  expect(interactionProgress(i, undefined, 1_000_000)).toBeNull()
  expect(interactionProgress({ ...i, status: 'failed' }, undefined, 1_000_000)).toMatchObject({ stage: 'queued', reason: 'delivery-failed', actionable: true })
})
it('deduplicates coordinator work across duplicate events and restart from durable records, with zero sends/toasts', async () => {
  const snapshot: HealthSnapshot = { now: 1_000_000, bootAt: 0, panes: [], runs: [], interactions: [], terminals: null, notifications: null, coordinationLanes: [lane('passed'), lane('passed')] }
  const notifications: unknown[] = []
  const host = () => new WorkspaceHealthService({ base: async () => ({ snapshot: structuredClone(snapshot), errors: [] }), enrich: async () => [] }, {} as any, { publish() {}, toast(f) { notifications.push(f) } }, () => snapshot.now)
  const a = host(), first = await a.evaluate(); expect(first.findings).toHaveLength(1)
  expect((await a.evaluate()).findings.map(f => f.id)).toEqual(first.findings.map(f => f.id))
  snapshot.bootAt = 999_999
  expect((await host().evaluate()).findings.map(f => f.id)).toEqual(first.findings.map(f => f.id))
  expect(notifications).toEqual([])
})

it('measures a 387-record completed-lane projection and its stable per-record coordinator keys', async () => {
  const snapshot: HealthSnapshot = { now: 1_000_000, bootAt: 0, panes: [], runs: [], interactions: [], terminals: null, notifications: null, coordinationLanes: Array.from({ length: 387 }, (_, i) => ({ ...lane('passed'), id: `lane-${i}` })) }
  const host = new WorkspaceHealthService({ base: async () => ({ snapshot, errors: [] }), enrich: async () => [] }, {} as any, { publish() {}, toast() { throw new Error('must not notify') } }, () => snapshot.now)
  const start = performance.now(), result = await host.evaluate()
  process.stdout.write(JSON.stringify({ handoffFleet: 387, wallMs: +(performance.now() - start).toFixed(2), findings: result.findings.length, scheduledTickMs: 60_000, sends: 0 }) + '\n')
  expect(result.findings).toHaveLength(387)
  expect(new Set(result.findings.map(f => f.id)).size).toBe(387)
})

it('follows actual visible review/judge/stage transitions rather than reopening a completed gate', () => {
  const step = (r: LaneRecord, command: LaneCommand, now: number) => {
    const result = transition(r, command, now)
    if (!result.ok) throw new Error(result.error)
    return result
  }
  const passed = step({ ...lane('reviewing'), visible: true }, { type: 'review', by: 'reviewer', verdict: 'PASS', reviewPath: '/review' }, 200)
  expect(passed.effects).toContainEqual({ kind: 'brief-owner-judge' })
  expect(waitingOn(passed.record)).toBe('owner')
  expect(laneProgress(passed.record, 200)).toMatchObject({ nextOwner: 'worker', reason: 'owner-must-post-judge-card' })
  // Card publication is stored by the existing host; its presence is not approval.
  const pending = { ...passed.record, judgeCardId: 'card', judgeCardRound: 1 }
  expect(waitingOn(pending)).toBe('human')
  expect(laneProgress(pending, 201)).toMatchObject({ nextOwner: null, nextOwnerRole: 'human', reason: 'judge-card-awaits-human' })
  const snapshot: HealthSnapshot = { now: 201, bootAt: 0, panes: [], runs: [], interactions: [], terminals: null, notifications: null, coordinationLanes: [pending] }
  expect(handoffs(snapshot)[0].detail).toContain('next owner human')
  expect(handoffs(snapshot)[0].detail).not.toContain('unassigned')
  expect(transition(pending, { type: 'stage', by: 'integrator' }, 202).ok).toBe(false)
  const approved = step(pending, { type: 'judge', cardId: 'card', title: 'Review', choice: 'approve' }, 203)
  expect(approved.effects).toContainEqual({ kind: 'brief-integrator-passed' })
  expect(laneProgress(approved.record, 203)).toMatchObject({ nextOwner: 'integrator', reason: 'passed-awaits-integration' })
  const staged = step(approved.record, { type: 'stage', by: 'integrator' }, 204)
  expect(laneProgress(staged.record, 204)).toMatchObject({ nextOwner: 'integrator', reason: 'release-ready-awaits-integrator' })
  const humanStaged = step(passed.record, { type: 'stage', by: 'founder', human: true }, 205)
  expect(laneProgress(humanStaged.record, 205)).toMatchObject({ nextOwner: 'integrator', reason: 'release-ready-awaits-integrator' })
  const oldRoundApproval = step({ ...pending, round: 2 }, { type: 'judge', cardId: 'card', title: 'Old round', choice: 'approve' }, 206)
  expect(laneProgress(oldRoundApproval.record, 206)).toMatchObject({ nextOwner: 'worker', reason: 'owner-must-post-judge-card' })
})
