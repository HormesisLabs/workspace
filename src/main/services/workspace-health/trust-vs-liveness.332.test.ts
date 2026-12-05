import { expect, it } from 'vitest'
import { evaluateInvariants, blockedOnHuman, stuckStates, type HealthPane, type HealthSnapshot } from './invariants'

// release332 interaction review (Opus, the agent): 577 trust prompt x 571 liveness. A pane waiting at a folder-trust
// prompt gets the Trust finding only, never also "agent not running → Restart" (Restart brings the same prompt back).
const MIN = 60_000, NOW = Date.UTC(2026, 10, 9, 12, 0, 0), BOOT = NOW - 3 * 60 * MIN
const pane = (over: Partial<HealthPane> = {}): HealthPane => ({
  paneId: 'p1', sessionId: 's1', tabId: 't1', projectId: 'proj', group: 'Backend', title: 'Ada', kind: 'codex',
  state: 'blocked', suspended: false, conversationId: null,
  spawnedAt: NOW - 15 * MIN, agentStartedAt: NOW - 15 * MIN,
  lastAgentOutputAt: NOW - 14 * MIN, lastHumanInputAt: 0, blockedSince: NOW - 14 * MIN, stateSince: NOW - 14 * MIN,
  ...over,
})
const snap = (panes: HealthPane[]): HealthSnapshot => ({ now: NOW, bootAt: BOOT, panes, runs: [], interactions: [], terminals: null, notifications: null })

it('one pane waiting 14 min at a folder-trust prompt raises ONE finding, not trust + agent-not-running', () => {
  // What the liveness sweep says of a live agent with no conversation after STUCK_AFTER_MS (agent-liveness.ts: "a picker, a trust prompt").
  const p = pane({ trustPrompt: { answerable: true, folder: '/Users/me/Work/P' },
    liveness: { liveness: 'stuck', cause: 'no-session', detail: 'its agent is up but owns no conversation', relaunchable: true } as never })
  const all = [...blockedOnHuman(snap([p])), ...stuckStates(snap([p]))].map((d) => d.code)
  expect(all).toEqual(['folder-trust-prompt'])
})

it('the same through evaluateInvariants (what Health shows)', () => {
  const p = pane({ trustPrompt: { answerable: true, folder: '/Users/me/Work/P' },
    liveness: { liveness: 'stuck', cause: 'no-session', detail: 'its agent is up but owns no conversation', relaunchable: true } as never })
  const out = evaluateInvariants(snap([p]) as never) as unknown
  const list = (Array.isArray(out) ? out : (out as { findings?: unknown[] }).findings ?? []) as Array<{ code: string; subject?: { sessionId?: string } }>
  const forPane = list.filter((f) => f.subject?.sessionId === 's1' || JSON.stringify(f).includes('"s1"')).map((f) => f.code)
  expect(forPane.filter((c) => c === 'folder-trust-prompt' || c === 'agent-not-running')).toEqual(['folder-trust-prompt'])
})
