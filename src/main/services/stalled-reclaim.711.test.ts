/** 711 (founder, 26 Nov: "no room"): stuck panes give up their slot on positive proof only. Every 709 reviewer probe
 *  (tmp/reviews/709-18dc088e/REVIEW*.md) is a never-act case here. */
import { describe, expect, it } from 'vitest'
import { CODEX_FAILED_START_RECLAIM, FAILED_START_QUIET_MS, PERMISSION_WAIT_MS, STUCK_STARTING_MS, __resetReclaimed, nextStuckRun, STUCK_SAMPLE_GAP_MS, noteReclaimed, reclaimedStillAsleep, stalledProof, type StalledFacts, type StuckRun } from './stalled-reclaim'
import type { AgentPaneState } from '../../shared/agent-busy'
import type { GcPane, GcSnapshot } from './agent-gc'
import { evaluateAgentForArchive, type ArchiveRules, type ArchiveSignals, type ArchiveSnapshot } from './pane-archive'

const NOW = 1_800_000_000_000
const H = 3_600_000
const MIN = 60_000

const base: StalledFacts = {
  kind: 'claude', state: 'idle', visible: false, suspended: false, composerDraft: false, dialog: undefined, blockedSince: null,
  startedAt: NOW - 20 * H, lastAgentOutputAt: NOW - 10 * H, activityAt: NOW - 10 * H, stuckSince: null, neverHadTurn: false,
  hasConversation: true, noSessionVerdict: false, permissionCardOpen: false,
}
const permission: StalledFacts = { ...base, state: 'blocked', blockedSince: NOW - 7 * H, permissionCardOpen: true }
const failedStart: StalledFacts = { ...base, kind: 'codex', state: 'blocked', dialog: 'trust', hasConversation: false, noSessionVerdict: true, neverHadTurn: true }
const stuck: StalledFacts = { ...base, kind: 'codex', state: 'starting', stuckSince: NOW - 7 * H }

describe('711: the three proofs', () => {
  it('an unanswered permission prompt past 2 h with its card raised', () => {
    expect(stalledProof(permission, NOW)?.rule).toBe('permission')
  })
  it('release348: the Codex failed-start rule is OFF (a retained dialog is not proof the startup screen is up)', () => {
    expect(CODEX_FAILED_START_RECLAIM).toBe(false)
    expect(stalledProof(failedStart, NOW)).toBeNull()
    expect(stalledProof({ ...failedStart, dialog: 'codex-restricted' }, NOW)).toBeNull()
  })
  it('"Starting" or unreadable past 6 h, with a conversation, silent 6 h', () => {
    expect(stalledProof(stuck, NOW)?.rule).toBe('stuck-starting')
    expect(stalledProof({ ...stuck, state: 'unknown' }, NOW)?.rule).toBe('stuck-starting')
  })
  it('each waits its full time: 1 ms short is no proof', () => {
    expect(stalledProof({ ...permission, blockedSince: NOW - PERMISSION_WAIT_MS + 1 }, NOW)).toBeNull()
    expect(stalledProof({ ...permission, activityAt: NOW - PERMISSION_WAIT_MS + 1 }, NOW)).toBeNull()
    expect(stalledProof({ ...failedStart, lastAgentOutputAt: NOW - FAILED_START_QUIET_MS + 1 }, NOW)).toBeNull()
    expect(stalledProof({ ...failedStart, lastAgentOutputAt: 0, startedAt: NOW - FAILED_START_QUIET_MS + 1 }, NOW)).toBeNull()
    expect(stalledProof({ ...stuck, activityAt: NOW - STUCK_STARTING_MS + 1 }, NOW)).toBeNull()
    expect(stalledProof({ ...stuck, stuckSince: NOW - STUCK_STARTING_MS + 1 }, NOW)).toBeNull()
  })
  it('review r1: an old quiet pane first seen Unknown now has not been stuck 6 h', () => {
    expect(stalledProof({ ...stuck, state: 'unknown', stuckSince: NOW }, NOW)).toBeNull()
    expect(stalledProof({ ...stuck, state: 'unknown', stuckSince: null }, NOW)).toBeNull()
  })
})

describe('711: the continuous Starting/Unknown clock', () => {
  const run = (samples: Array<[number, AgentPaneState]>) => samples.reduce<StuckRun | undefined>((r, [at, state]) => nextStuckRun(r, state, at), undefined)
  it('starts at the first such reading and carries across Starting and Unknown', () => {
    expect(run([[0, 'starting'], [MIN, 'unknown'], [2 * MIN, 'unknown']])).toEqual({ since: 0, seenAt: 2 * MIN })
  })
  it('any other reading ends it; the next one starts again', () => {
    expect(run([[0, 'unknown'], [MIN, 'idle']])).toBeUndefined()
    expect(run([[0, 'unknown'], [MIN, 'working'], [2 * MIN, 'unknown']])).toEqual({ since: 2 * MIN, seenAt: 2 * MIN })
  })
  it('a gap in the readings proves nothing about the time between: it starts again', () => {
    expect(run([[0, 'unknown'], [STUCK_SAMPLE_GAP_MS + 1, 'unknown']])).toEqual({ since: STUCK_SAMPLE_GAP_MS + 1, seenAt: STUCK_SAMPLE_GAP_MS + 1 })
  })
})

describe('711: never act', () => {
  const cases: Array<[string, StalledFacts]> = [
    // 709 r1 #3 / r2: a recorded or possible draft on unknown, blocked or hung.
    ['a draft on a blocked pane', { ...permission, composerDraft: true }],
    ['a touched composer (unknown) on a blocked pane', { ...permission, composerDraft: undefined }],
    ['a draft on an unknown pane', { ...stuck, state: 'unknown', composerDraft: true }],
    ['a possible draft on a "Starting" pane', { ...stuck, composerDraft: undefined }],
    ['a draft on a failed start', { ...failedStart, composerDraft: true }],
    ['a hung pane (a human decides it)', { ...stuck, state: 'hung' }],
    // 709 r1 #1: a live Codex whose rollout is not bound (two share a folder), silent for hours after its work.
    ['a live unbound Codex idle at its composer', { ...base, kind: 'codex', hasConversation: false, noSessionVerdict: true }],
    ['a live unbound Codex that reads unknown', { ...base, kind: 'codex', state: 'unknown', hasConversation: false, noSessionVerdict: true }],
    ['a live unbound Codex that reads blocked with a card', { ...permission, kind: 'codex', hasConversation: false, noSessionVerdict: true }],
    // 709 r2 #3: an earlier launch's rejection line is not read at all; only this PTY's screen and turns are.
    ['an unbound Codex with no startup screen up, whatever its journal says', { ...failedStart, dialog: undefined, state: 'idle' }],
    ['a startup screen on a Codex that had a turn, a brief or a human submit', { ...failedStart, neverHadTurn: false }],
    ['a startup screen with a recorded conversation', { ...failedStart, hasConversation: true }],
    ['a startup screen before the liveness sweep said no-session', { ...failedStart, noSessionVerdict: false }],
    ['a sign-in screen', { ...failedStart, dialog: 'login' }],
    ['a hooks screen', { ...failedStart, dialog: 'codex-hooks' }],
    ['a Claude trust screen (Claude has its id before it starts)', { ...failedStart, kind: 'claude' }],
    // 709 r1 #2: Antigravity cannot be woken.
    ['an unbound Antigravity pane', { ...failedStart, kind: 'antigravity' }],
    ['a stuck Antigravity pane', { ...stuck, kind: 'antigravity' }],
    ['a working turn', { ...base, state: 'working' }],
    ['an idle pane', base],
    ['a monitoring pane', { ...base, state: 'monitoring' }],
    ['a question waiting for an answer', { ...base, state: 'awaiting', permissionCardOpen: true }],
    ['a blocked pane whose Needs-you card is not raised', { ...permission, permissionCardOpen: false }],
    ['a blocked pane with no known start of the block', { ...permission, blockedSince: null }],
    ['a pane on screen', { ...permission, visible: true }],
    ['a pane already asleep', { ...permission, suspended: true }],
    ['"Starting" with no conversation', { ...stuck, hasConversation: false }],
  ]
  it.each(cases)('%s', (_name, f) => {
    expect(stalledProof(f, NOW)).toBeNull()
  })
})

describe('711: the archive keeps under the stuck-pane rules', () => {
  const pane = (o: Partial<GcPane> = {}): GcPane => ({
    paneId: 'w', sessionId: 's-w', tabId: 't', kind: 'codex', title: 'Worker', projectId: 'hw', group: 'Testing', state: 'blocked', suspended: false, archived: false, visible: false, pinned: false,
    conversationId: 'conv', lastAgentOutputAt: NOW - 7 * H, lastHumanInputAt: 0, lastOutputAt: NOW - 7 * H, ...o,
  } as GcPane)
  const clear: ArchiveSignals = { monitor: { active: false, evidence: [] } }
  const keeps = (rules: ArchiveRules, sig: ArchiveSignals = clear, o: Partial<GcPane> = {}, gc: Partial<GcSnapshot> = {}, extra: Partial<ArchiveSnapshot> = {}) => {
    const p = pane(o)
    const snap: ArchiveSnapshot = {
      gc: { now: NOW, panes: [p], runs: [], interactions: [], assignments: [], lanes: [], isResumable: () => true, hasUnstagedWork: () => false, unstagedWorkSharers: () => 1, ...gc },
      signals: new Map([['w', sig]]), shells: [], archived: [], ...extra,
    }
    return evaluateAgentForArchive(snap, p, { olderThanMs: 0, rules }).keeps.map((k) => k.code)
  }
  const never = { conversationId: null }

  it('the founder\'s case: the budget\'s own pass keeps a blocked pane; the stalled rules take it', () => {
    expect(keeps('slot')).toContain('live-state')
    expect(keeps('stalled')).toEqual([])
    expect(keeps('stalled', clear, { state: 'unknown' })).toEqual([])
  })
  it('a failed start with no conversation goes under failed-start only', () => {
    const gc = { isResumable: () => false }
    expect(keeps('stalled', clear, never, gc)).toContain('not-resumable')
    expect(keeps('failed-start', clear, never, gc)).toEqual([])
  })
  const owed = { assignments: [{ id: 'a', state: 'active' as const, leadPaneId: 'x', next: { id: 'o', ownerPaneId: 'w', kind: 'review', state: 'open', capability: 'live' } }] }
  it.each<ArchiveRules>(['stalled', 'failed-start'])('%s keeps owed work, a lane, uncommitted work, a last-used tab, a fresh wake and a typed composer', (rules) => {
    expect(keeps(rules, clear, {}, owed)).toContain('open-obligation')
    expect(keeps(rules, clear, {}, { lanes: [{ id: 'l', state: 'assigned', ownerPaneId: 'w' }] as never })).toContain('open-lane')
    expect(keeps(rules, clear, {}, { hasUnstagedWork: () => true })).toContain('unstaged-work')
    expect(keeps(rules, { ...clear, lastUsedInProject: true })).toContain('last-used-in-project')
    expect(keeps(rules, { ...clear, wokeAt: NOW - MIN })).toContain('recent-wake')
    expect(keeps(rules, clear, { draft: true })).toContain('human-input')
    expect(keeps(rules, { ...clear, delivered: true, lanesDone: true, lastTypedAt: NOW - 30 * MIN })).toContain('recent-human-input')
  })
  const sent = { interactions: [{ id: 'i', at: NOW - 3 * H, updatedAt: NOW - 3 * H, kind: 'delegation', status: 'delivered', source: { paneId: 'w', title: 'W' }, target: { paneId: 'gone', title: 'X' } }] as never }
  it.each<ArchiveRules>(['stalled', 'failed-start'])('%s keeps a pane that waits on its own hand-off', (rules) => {
    expect(keeps(rules, clear, {}, sent).some((k) => k === 'waiting-on-others' || k === 'needs-attention')).toBe(true)
  })
  it.each<ArchiveRules>(['stalled', 'failed-start'])('%s keeps a lead, a carded pane, unread cards, a monitor, keep-alive and recent typing', (rules) => {
    expect(keeps(rules, clear, { group: 'Lead' })).toContain('lead')
    expect(keeps(rules, { ...clear, decisionPending: 'judge card' })).toContain('needs-you')
    expect(keeps(rules, { ...clear, needsYou: 1 })).toContain('needs-you')
    expect(keeps(rules, clear, {}, {}, { cardsUnverified: 'EIO' })).toContain('needs-you')
    expect(keeps(rules, { monitor: { active: true, evidence: ['loop'] } })).toContain('monitor-or-loop')
    expect(keeps(rules, {})).toContain('monitor-or-loop')
    expect(keeps(rules, { ...clear, keepAlive: { reason: 'r', at: NOW, by: 'human' } })).toContain('keep-alive')
    expect(keeps(rules, { ...clear, lastTypedAt: NOW - 30 * MIN })).toContain('recent-human-input')
    expect(keeps(rules, clear, { visible: true })).toContain('visible')
  })
  it('uncommitted work is asked again after the failed start sets its unread brief aside', () => {
    const briefed = { interactions: [{ id: 'i', at: NOW - 3 * H, updatedAt: NOW - 3 * H, kind: 'delegation', status: 'delivered', source: { paneId: 'x', title: 'Lead' }, target: { paneId: 'w', title: 'W' } }] as never }
    expect(keeps('failed-start', clear, never, { ...briefed, isResumable: () => false })).toEqual([])
    expect(keeps('failed-start', clear, never, { ...briefed, isResumable: () => false, hasUnstagedWork: () => true })).toContain('unstaged-work')
  })
  it('only the failed start sets aside the brief it never got', () => {
    expect(keeps('stalled', { ...clear, pendingMessages: 1 })).toContain('pending-messages')
    expect(keeps('failed-start', { ...clear, pendingMessages: 1 })).toEqual([])
  })
})

describe('711: the freed list', () => {
  it('names a pane only while it is still asleep from that act', () => {
    __resetReclaimed()
    noteReclaimed({ paneId: 'a', tabId: 't', projectId: null, name: 'A', rule: 'permission', why: 'w', at: 1, archivedAt: 10 })
    noteReclaimed({ paneId: 'b', tabId: 't', projectId: null, name: 'B', rule: 'permission', why: 'w', at: 1, archivedAt: 20 })
    expect(reclaimedStillAsleep((id) => (id === 'a' ? 10 : undefined)).map((r) => r.name)).toEqual(['A'])
    expect(reclaimedStillAsleep(() => 99)).toEqual([])
  })
})
