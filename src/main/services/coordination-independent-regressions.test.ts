import { expect, it, vi } from 'vitest'
import { AgentLivenessHost } from './agent-liveness-host'
import { laneProgress } from './handoff-progression'
import { transition } from './lanes/machine'
import type { LaneRecord } from '../../shared/lanes'
vi.mock('./logger', () => ({ getLogger: () => ({ info() {}, warn() {} }) }))

it('ADA starts the acknowledgement deadline after an old parked assignment is actually delivered', async () => {
  const now = 10_000_000
  const item = { id: 'old-parked', at: now - 3_600_000, updatedAt: now - 3_600_000, status: 'pending' as 'pending' | 'delivered', kind: 'delegation' as const, confirmation: 'unconfirmed' as const, source: { sessionId: 'lead', title: 'Lead' }, target: { sessionId: 'worker', title: 'Worker' } }
  const markAcknowledgement = vi.fn(async () => {}), tellAgent = vi.fn(async () => {}), notify = vi.fn()
  const host = new AgentLivenessHost({ panes: () => [], ptyFacts: async () => null, conversationPath: async () => null, scrollbackTail: async () => '', interactions: async () => [item], markAcknowledgement, tellAgent, notify, now: () => now })
  await host.sweep()
  expect(markAcknowledgement).not.toHaveBeenCalled()
  item.status = 'delivered'; item.updatedAt = now
  await host.sweep()
  expect.soft(markAcknowledgement).not.toHaveBeenCalled()
  expect.soft(notify).not.toHaveBeenCalled()
})

it('ADA next owner agrees with the authoritative visible-PASS transition when a card must be posted', () => {
  const lane: LaneRecord = { id: 'visible', state: 'reviewing', stateSince: 1, createdAt: 1, updatedAt: 1, round: 1, maxRounds: 3, project: 'p', release: 187, title: 'Visible change', owner: { paneId: 'owner', sessionId: 'owner-pty' }, reviewer: { paneId: 'reviewer', sessionId: 'reviewer-pty' }, integrator: { paneId: 'integrator', sessionId: 'integrator-pty' }, lead: { paneId: 'lead', sessionId: 'lead-pty' }, visible: true, base: '/candidate', baseSha: null, brief: '/brief', artifacts: { patch: '/patch', report: '/report', sha: 'abc', review: null }, gate: '', gateResult: null, required: [], events: [], stalled: null, tokens: { owner: 0, reviewer: 0 } }
  const result = transition(lane, { type: 'review', by: 'reviewer', verdict: 'PASS', reviewPath: '/review' }, 10)
  expect(result.ok).toBe(true)
  if (!result.ok) throw new Error('fixture transition refused')
  expect(result.effects).toContainEqual({ kind: 'brief-owner-judge' })
  expect.soft(laneProgress(result.record, 10)?.nextOwner).toBe('owner')
  const staged = transition(result.record, { type: 'stage', by: 'founder', human: true }, 20)
  expect(staged.ok).toBe(true)
  if (!staged.ok) throw new Error('human stage fixture refused')
  expect.soft(laneProgress(staged.record, 20)).toMatchObject({ nextOwner: 'integrator', reason: 'release-ready-awaits-integrator' })
})

