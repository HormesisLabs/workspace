import { describe, expect, it } from 'vitest'
import { enrichmentPlan, handoffs, stuckStates, type HealthPane, type HealthSnapshot } from './workspace-health/invariants'
const now = 10_000_000, at = now - 40 * 60_000
const pane: HealthPane = { paneId: 'worker', sessionId: 'pty-worker', tabId: 'tab-worker', projectId: 'project', group: 'Backend', title: 'Worker', kind: 'codex', state: 'idle', suspended: false, conversationId: 'root-worker', spawnedAt: 1, agentStartedAt: 1, lastAgentOutputAt: at + 1000, lastHumanInputAt: 0, blockedSince: null, stateSince: 1, ownsForeground: true }
const base = (): HealthSnapshot => ({ now, bootAt: 1, panes: [structuredClone(pane)], runs: [], interactions: [{ id: 'assignment', at, updatedAt: at, kind: 'delegation', status: 'delivered', confirmation: 'unconfirmed', sourceTitle: 'Coordinator', sourceKey: 'lead', target: { paneId: 'worker', sessionId: 'pty-worker', title: 'Worker' }, answered: false }], terminals: null, notifications: null })
describe('coordination failed-transition replays', () => {
  it('generic terminal output does not turn an unconfirmed assignment into progress', () => {
    const s = base()
    s.panes[0].transcript = { turnEnded: true, lastAt: at - 2000, promptAt: at - 5000, mtime: at + 1000 }
    expect(handoffs(s).filter(f => f.subject.interactionId === 'assignment')).toHaveLength(1)
  })
  it('a live CLI with verified unavailable execution remains distinct from healthy idle', () => {
    const s = base(); s.interactions = []
    Object.assign(s.panes[0], { capability: { state: 'runtime-unavailable', checkedAt: now, reason: 'missing-host', hostPath: '/fixture/codex-code-mode-host' } })
    expect(stuckStates(s).some(f => f.code === 'runtime-unavailable')).toBe(true)
    delete (s.panes[0] as any).capability
    expect(stuckStates(s).some(f => f.code === 'runtime-unavailable')).toBe(false)
  })
  it('a recorded finished turn returns ownership to the coordinator, without claiming successful delivery', () => {
    const s = base(); s.interactions[0].confirmation = 'transcript'
    s.panes[0].transcript = { turnEnded: true, promptAt: at, lastAt: at + 1000, mtime: at + 1000 }
    const findings = handoffs(s)
    expect(findings).toHaveLength(1)
    expect(findings[0].subject.paneId).toBe('lead')
    expect(findings[0].detail).toContain('outcome')
  })
  it('an actual long-running turn is not dead because it emits no output', () => {
    const s = base(); s.interactions[0].confirmation = 'transcript'; s.panes[0].state = 'working'; s.panes[0].lastAgentOutputAt = at - 1000
    s.panes[0].transcript = { turnEnded: false, promptAt: at, lastAt: at, mtime: at }
    expect(handoffs(s)).toEqual([])
  })
})

it('plans native evidence for received working assignments without treating an unread turn as failure', () => {
  const s = base(); s.interactions[0].confirmation = 'transcript'; s.panes[0].state = 'working'
  s.interactions[0].at = s.interactions[0].updatedAt = now - 4 * 60_000
  expect(enrichmentPlan(s).transcript).toContain('pty-worker')
  expect(handoffs(s)[0].title).toContain('awaiting-native-turn-evidence')
  expect(handoffs(s)[0].title).not.toContain('not-acknowledged')
})
