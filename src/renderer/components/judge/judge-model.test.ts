import { describe, expect, it } from 'vitest'
import type { JudgeCard } from '../../../shared/judge'
import { judgeCardsToReplay, judgeDeliveryLabel, judgeFileUrl, judgeGitLabel, judgeKey, judgeOutcomeLabel, judgeReplayNotification } from './judge-model'
import { judgeAttentionKey } from '../../../shared/judge'

const card = (over: Partial<JudgeCard> = {}): JudgeCard => ({
  id: 'c1', key: null, version: 1, supersedes: null, supersededBy: null, title: 't', question: 'q', artifacts: [],
  choices: { approve: true, reject: true, pick: [] }, commentRequired: false, blocking: false, expiresAt: null, createdAt: '2026-09-15T10:00:00.000Z',
  provenance: { paneId: 'p1', sessionId: 's1', tabId: 't1', agentName: 'Ada F.', provider: 'claude', group: null, projectId: 'bb', projectName: 'BirdBite', runId: null, nodeId: null, cwd: null, git: { branch: 'main', head: 'abcdef1234', dirty: true } },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [], ...over,
})

describe('judgeKey (keyboard contract: ←/→ pick, ↵ approve, R reject, Esc close)', () => {
  it('Enter approves an open card', () => {
    expect(judgeKey(card(), { highlighted: -1 }, { key: 'Enter', inComment: false })).toEqual({ kind: 'decide', intent: { choice: 'approve' } })
  })
  it('Escape closes, even from the comment box', () => {
    expect(judgeKey(card(), { highlighted: -1 }, { key: 'Escape', inComment: true })).toEqual({ kind: 'close' })
  })
  it('U2: nothing typed in the comment box ever approves — ⌘/Ctrl+↵ there submits only a highlighted pick', () => {
    expect(judgeKey(card(), { highlighted: -1 }, { key: 'r', inComment: true })).toEqual({ kind: 'none' })
    expect(judgeKey(card(), { highlighted: -1 }, { key: 'Enter', inComment: true })).toEqual({ kind: 'none' })
    expect(judgeKey(card(), { highlighted: -1 }, { key: 'Enter', metaKey: true, inComment: true })).toEqual({ kind: 'none' })
    expect(judgeKey(card(), { highlighted: -1 }, { key: 'Enter', ctrlKey: true, inComment: true, commentTyped: true })).toEqual({ kind: 'none' })
    const ab = card({ choices: { approve: true, reject: true, pick: ['A', 'B'] } })
    expect(judgeKey(ab, { highlighted: 1 }, { key: 'Enter', metaKey: true, inComment: true, commentTyped: true })).toEqual({ kind: 'decide', intent: { choice: 'pick', pick: 'B' } })
    expect(judgeKey(ab, { highlighted: -1 }, { key: 'Enter', metaKey: true, inComment: true })).toEqual({ kind: 'none' })
  })
  it('U2: once a comment is typed, ↵ outside the box no longer approves — the choice must be explicit', () => {
    expect(judgeKey(card(), { highlighted: -1 }, { key: 'Enter', inComment: false, commentTyped: true })).toEqual({ kind: 'none' })
    expect(judgeKey(card(), { highlighted: -1 }, { key: 'Enter', inComment: false, commentTyped: false })).toEqual({ kind: 'decide', intent: { choice: 'approve' } })
    const ab = card({ choices: { approve: true, reject: true, pick: ['A', 'B'] } })
    expect(judgeKey(ab, { highlighted: 0 }, { key: 'Enter', inComment: false, commentTyped: true })).toEqual({ kind: 'decide', intent: { choice: 'pick', pick: 'A' } })
  })
  it('R never rejects on one keystroke: it focuses the comment box; Reject is the button', () => {
    expect(judgeKey(card(), { highlighted: -1 }, { key: 'r', inComment: false })).toEqual({ kind: 'focus-comment' })
    expect(judgeKey(card({ commentRequired: true }), { highlighted: -1 }, { key: 'R', inComment: false })).toEqual({ kind: 'focus-comment' })
  })
  it('← / → pick A / B directly on a two-option card, then Enter confirms', () => {
    const ab = card({ choices: { approve: false, reject: false, pick: ['A', 'B'] } })
    expect(judgeKey(ab, { highlighted: -1 }, { key: 'ArrowLeft', inComment: false })).toEqual({ kind: 'highlight', highlighted: 0 })
    expect(judgeKey(ab, { highlighted: -1 }, { key: 'ArrowRight', inComment: false })).toEqual({ kind: 'highlight', highlighted: 1 })
    expect(judgeKey(ab, { highlighted: 1 }, { key: 'Enter', inComment: false })).toEqual({ kind: 'decide', intent: { choice: 'pick', pick: 'B' } })
    // No approve on this card: Enter with nothing highlighted does nothing.
    expect(judgeKey(ab, { highlighted: -1 }, { key: 'Enter', inComment: false })).toEqual({ kind: 'none' })
  })
  it('arrows cycle through more than two options', () => {
    const abc = card({ choices: { approve: true, reject: true, pick: ['A', 'B', 'C'] } })
    expect(judgeKey(abc, { highlighted: -1 }, { key: 'ArrowRight', inComment: false })).toEqual({ kind: 'highlight', highlighted: 0 })
    expect(judgeKey(abc, { highlighted: 2 }, { key: 'ArrowRight', inComment: false })).toEqual({ kind: 'highlight', highlighted: 0 })
    expect(judgeKey(abc, { highlighted: 0 }, { key: 'ArrowLeft', inComment: false })).toEqual({ kind: 'highlight', highlighted: 2 })
  })
  it('a closed card takes no decision keys', () => {
    expect(judgeKey(card({ state: 'approved' }), { highlighted: -1 }, { key: 'Enter', inComment: false })).toEqual({ kind: 'none' })
    expect(judgeKey(card({ state: 'superseded' }), { highlighted: -1 }, { key: 'r', inComment: false })).toEqual({ kind: 'none' })
  })
})

describe('labels', () => {
  it('outcome, superseded history, delivery and git', () => {
    expect(judgeOutcomeLabel(card({ state: 'picked', decision: { choice: 'pick', pick: 'B', decidedAt: 't', source: 'viewer' } }))).toBe('Picked B')
    expect(judgeOutcomeLabel(card({ state: 'approved', supersededBy: 'v2' }))).toBe('Approved · superseded by a newer version')
    expect(judgeDeliveryLabel(card())).toBeNull()
    expect(judgeDeliveryLabel(card({ state: 'approved', delivery: { state: 'inbox', detail: 'waiting for the human' } }))).toContain("Ada F.'s inbox")
    expect(judgeDeliveryLabel(card({ state: 'approved', delivery: { state: 'acknowledged' } }))).toBe('Agent acknowledged')
    expect(judgeGitLabel(card())).toBe('main @ abcdef1 · dirty')
    expect(judgeGitLabel(card({ provenance: { ...card().provenance, git: null } }))).toBeNull()
  })
  it('hw-file url keeps the absolute path with a fixed host', () => {
    expect(judgeFileUrl('/Users/f/Library/judge/c1/01 after.png')).toBe('hw-file://local/Users/f/Library/judge/c1/01%20after.png')
  })
})

describe('replay (U1)', () => {
  it('rebuilds a pending notice with the live post\'s attentionKey and incidentId, quiet, pending, no native path', () => {
    const c = card()
    const n = judgeReplayNotification(c, 1_000)
    expect(n.pending).toBe(true)
    expect(n.quiet).toBe(true)
    expect(n.attentionKey).toBe(judgeAttentionKey(c))
    expect(n.attentionKey).toBe(JSON.stringify(['pane:p1', 'judge:c1']))
    expect(n.agentNotice).toMatchObject({ kind: 'question', incidentId: 'judge:c1', paneId: 'p1', delivery: 'replay', humanRequest: { basis: 'explicit-escalation' } })
    expect(n.intendedResponder).toEqual({ kind: 'human', basis: 'explicit-escalation', reason: 'q' })
    expect(n.judge).toEqual({ cardId: 'c1', version: 1, thumbnail: undefined, choices: ['Approve', 'Reject'] })
    expect(n.actions?.[0]).toEqual({ label: 'Judge…', action: 'judge:open:c1', accent: true })
  })
  it('replays only pending cards that have no notice yet', () => {
    const a = card({ id: 'a' }), b = card({ id: 'b' }), done = card({ id: 'd', state: 'approved' })
    expect(judgeCardsToReplay([a, b, done], [{ attentionKey: judgeAttentionKey(a) }]).map(c => c.id)).toEqual(['b'])
  })
})
