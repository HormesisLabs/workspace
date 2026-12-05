import { describe, expect, it } from 'vitest'
import { evaluateInvariants, wakeHooksMissing, WAKE_HOOK_MISSING_MS, type HealthPane, type HealthSnapshot } from './invariants'

// 320: messages waiting for a Claude agent that nothing can wake (its wake poll ended) are a Health finding that says
// what happens and what the human can do.

const NOW = 10_000_000
const pane = (over: Partial<HealthPane> = {}): HealthPane => ({
  paneId: 'leaf-1', sessionId: 'pty-1', tabId: 't', projectId: 'hw', group: null, title: 'Maya A.', kind: 'claude', state: 'idle',
  suspended: false, conversationId: 'c', spawnedAt: 0, agentStartedAt: 0, lastAgentOutputAt: 0, lastHumanInputAt: 0, blockedSince: null,
  stateSince: null, ...over,
})
const snap = (panes: HealthPane[]): HealthSnapshot => ({ now: NOW, bootAt: 0, panes, runs: [], interactions: [], terminals: null, notifications: null })

describe('Health: wake-hook-missing (320)', () => {
  it('raises one amber finding per pane, after the grace, naming the count, when the poll ended, and the way out', () => {
    const since = NOW - WAKE_HOOK_MISSING_MS - 1
    const [f] = wakeHooksMissing(snap([pane({ wakeHookMissing: { waiting: 6, since, how: 'closed' } })]))
    expect(f).toMatchObject({ id: 'handoff:wake-hook-missing:pty-1', severity: 'amber', since })
    expect(f.title).toBe('6 messages for Maya A. cannot wake it: no wake hook is listening')
    expect(f.detail).toMatch(/Deliver now/)
    expect(f.evidence[0]).toMatch(/ended unanswered/)
    expect(f.actions.map((a) => a.kind)).toEqual(['deliver-waiting', 'open-pane']) // 452: the one-click delivery first
    expect(evaluateInvariants(snap([pane({ wakeHookMissing: { waiting: 6, since, how: 'closed' } })])).some((d) => d.code === 'wake-hook-missing')).toBe(true)
  })

  it('nothing for a fresh episode, a pane without the field, an asleep pane, or a Codex pane', () => {
    expect(wakeHooksMissing(snap([
      pane({ wakeHookMissing: { waiting: 1, since: NOW - 1_000, how: 'released' } }),
      pane({ sessionId: 'pty-2' }),
      pane({ sessionId: 'pty-3', suspended: true, wakeHookMissing: { waiting: 1, since: 0, how: 'closed' } }),
      pane({ sessionId: 'pty-4', kind: 'codex', wakeHookMissing: { waiting: 1, since: 0, how: 'closed' } }),
    ]))).toEqual([])
  })
})
