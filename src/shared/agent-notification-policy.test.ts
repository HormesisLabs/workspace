import { describe, expect, it } from 'vitest'
import { AgentNoticeDedup, intendedResponder, notificationContext, quietAgentNotice, type AgentNotice, type NotificationRun } from './agent-notification-policy'
const runs: NotificationRun[] = [
  { runId: 'root', nodes: { lead: { paneId: 'lead-pane', sessionId: 'lead' } } },
  { runId: 'child', parentRunId: 'root', parentNodeId: 'lead', nodes: { worker: { paneId: 'worker-pane', sessionId: 'worker' } } },
  { runId: 'nested', parentRunId: 'child', parentNodeId: 'worker', nodes: { leaf: { paneId: 'leaf-pane', sessionId: 'leaf-old', liveSessionId: 'leaf' } } },
]
describe.each(['claude', 'codex'])('%s lifecycle policy (provider-independent)', () => {
  it('keeps direct agents useful and recursively quiets delegated workers', () => {
    for (const sessionId of ['lead', 'worker', 'leaf']) {
      const notice: AgentNotice = { sessionId, kind: 'routine' }
      const context = notificationContext(notice, runs)
      expect(quietAgentNotice(notice, context)).toBe(true)
      if (sessionId === 'leaf') expect(context.coordinatorSessionId).toBe('lead')
    }
  })
  it('honors explicit follow for actionable requests without a selected-pane input', () => {
    const notice: AgentNotice = { sessionId: 'leaf', kind: 'question' }
    expect(quietAgentNotice(notice, notificationContext(notice, runs), { 'pane:leaf-pane': 'follow' })).toBe(false)
    expect(quietAgentNotice({ kind: 'routine', paneId: 'direct' }, notificationContext({ kind: 'routine', paneId: 'direct' }, []), { 'pane:direct': 'quiet' })).toBe(true)
  })
  it.each(['question', 'permission', 'failure'] as const)('surfaces unresolved %s without current responder ownership', kind => {
    const notice = { sessionId: 'leaf', kind }
    expect(quietAgentNotice(notice, notificationContext(notice, runs), { 'pane:leaf-pane': 'quiet' })).toBe(false)
    expect(intendedResponder(notice, notificationContext(notice, runs))).toEqual({ kind: 'unknown' })
    expect(intendedResponder(notice, notificationContext(notice, [runs[2]]))).toEqual({ kind: 'unknown' })
  })
  it('fails open on missing, interrupted and stale session provenance', () => {
    for (const sessionId of ['unknown', 'leaf-old']) expect(notificationContext({ sessionId, kind: 'routine' }, runs).delegated).toBe(false)
    expect(notificationContext({ sessionId: 'worker', kind: 'routine' }, [{ ...runs[0], interrupted: true }, runs[1]]).delegated).toBe(false)
    expect(notificationContext({ sessionId: 'leaf', kind: 'routine' }, [runs[2]]).delegated).toBe(false)
  })
})
it('follows recorded launcher provenance across subgraphs and tolerates cycles', () => {
  const graph = [...runs, { runId: 'launched', launchedBy: { sessionId: 'leaf' }, nodes: { x: { sessionId: 'x' } } }]
  expect(notificationContext({ sessionId: 'x', kind: 'routine' }, graph).coordinatorSessionId).toBe('lead')
  expect(() => notificationContext({ sessionId: 'leaf', kind: 'routine' }, [{ ...runs[0], parentRunId: 'nested' }, ...runs.slice(1)])).not.toThrow()
})
it('deduplicates forwarded incidents but preserves distinct decisions and expires', () => {
  const dedup = new AgentNoticeDedup()
  expect(dedup.duplicate('incident:1', 1)).toBe(false)
  expect(dedup.duplicate('incident:1', 2)).toBe(true)
  expect(dedup.duplicate('incident:2', 3)).toBe(false)
  expect(dedup.duplicate('incident:1', 20_001)).toBe(false)
})


it('human intent needs explicit evidence; follow and lead rank do not supply it', () => {
  const notice: AgentNotice = { sessionId: 'lead', kind: 'question' }
  const context = notificationContext(notice, runs)
  expect(intendedResponder(notice, context)).toEqual({ kind: 'unknown' })
  expect(quietAgentNotice(notice, context, { 'pane:lead-pane': 'follow' })).toBe(false)
  for (const basis of ['native-permission', 'explicit-escalation', 'direct-user'] as const) {
    const human = { ...notice, humanRequest: { basis, reason: 'Recorded request to the human' } }
    expect(quietAgentNotice(human, context, { 'pane:lead-pane': 'quiet' })).toBe(false)
    expect(intendedResponder(human, context).kind).toBe('human')
  }
})
it('all routine graph lifecycle states stay quiet even at root with follow enabled', () => {
  for (const state of ['start', 'stop', 'completed', 'retry', 'recovery']) {
    const notice: AgentNotice = { runId: 'root', scope: 'graph', kind: 'routine', incidentId: state }
    expect(quietAgentNotice(notice, notificationContext(notice, runs), { 'run:root': 'follow' })).toBe(true)
  }
})


describe.each(['claude', 'codex'])('%s release regression: incomplete recipient evidence', () => {
  it.each(['question', 'permission', 'failure'] as const)('surfaces direct %s without inventing human ownership', kind => {
    const notice: AgentNotice = { sessionId: 'direct-session', kind }
    const context = notificationContext(notice, runs)
    expect(context.delegated).toBe(false)
    expect(intendedResponder(notice, context)).toEqual({ kind: 'unknown' })
    expect(quietAgentNotice(notice, context)).toBe(false)
    expect(quietAgentNotice(notice, context, { 'session:direct-session': 'quiet' })).toBe(false)
  })
})
it('surfaces root and orphan graph failures but keeps their routine scheduling status quiet', () => {
  for (const runId of ['root', 'missing']) {
    const failure: AgentNotice = { scope: 'graph', runId, kind: 'failure' }
    const context = notificationContext(failure, runs)
    expect(intendedResponder(failure, context)).toEqual({ kind: 'unknown' })
    expect(quietAgentNotice(failure, context)).toBe(false)
    expect(quietAgentNotice({ ...failure, kind: 'routine' }, context)).toBe(true)
  }
})
it('follow surfaces actionable worker requests without promoting their intended responder', () => {
  for (const kind of ['question', 'permission', 'failure'] as const) {
    const notice: AgentNotice = { sessionId: 'leaf', kind }
    const context = notificationContext(notice, runs)
    expect(quietAgentNotice(notice, context)).toBe(false)
    expect(quietAgentNotice(notice, context, { 'pane:leaf-pane': 'follow' })).toBe(false)
    expect(intendedResponder(notice, context)).toEqual({ kind: 'unknown' })
  }
})
