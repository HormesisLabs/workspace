import { describe, expect, it } from 'vitest'
import type { JudgeCard } from '../../../shared/judge'
import { cardHeadline, cardKey, deckCards, deckCounter, deckKey, deckSummary, nextPending, openPlan } from './judge-deck-model'

const card = (id: string, over: Partial<JudgeCard> = {}, prov: Partial<JudgeCard['provenance']> = {}): JudgeCard => ({
  id, key: null, version: 1, supersedes: null, supersededBy: null, title: id, question: `${id}?`, artifacts: [],
  choices: { approve: true, reject: true, pick: [] }, commentRequired: false, blocking: true, expiresAt: null, createdAt: `2026-09-17T06:0${id.slice(-1)}:00.000Z`,
  provenance: { paneId: 'p1', sessionId: 's1', tabId: 't1', agentName: 'Omar A.', provider: 'claude', group: null, projectId: 'hw', projectName: 'HormesisWorkspace', runId: null, nodeId: null, cwd: null, git: null, ...prov },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [], ...over,
})

// The founder's three (06:30): ghost selection (Amira), card icons and cockpit (Omar).
const ghost = card('c1', {}, { paneId: 'amira' })
const icons = card('c2')
const cockpit = card('c3')
const done = card('c0', { state: 'approved' })
const bb = card('c4', {}, { projectId: 'bb', paneId: 'bb-1' })
const all = [done, cockpit, ghost, icons, bb]

describe('openPlan: one click from any surface', () => {
  it('several pending → the deck, oldest first', () => {
    expect(openPlan(all, { projectId: 'hw' })).toEqual({ kind: 'deck', ids: ['c1', 'c2', 'c3'], start: 0 })
    expect(openPlan(all, {})).toEqual({ kind: 'deck', ids: ['c1', 'c2', 'c3', 'c4'], start: 0 })
  })
  it('one pending → that card', () => {
    expect(openPlan(all, { projectId: 'bb' })).toEqual({ kind: 'card', id: 'c4' })
    expect(openPlan(all, { paneId: 'amira' })).toEqual({ kind: 'card', id: 'c1' })
  })
  it('a toast for one card still opens the deck when others wait, starting on that card', () => {
    expect(openPlan(all, { cardId: 'c3', projectId: 'hw' })).toEqual({ kind: 'deck', ids: ['c1', 'c2', 'c3'], start: 2 })
    expect(openPlan(all, { cardId: 'c4' })).toEqual({ kind: 'deck', ids: ['c1', 'c2', 'c3', 'c4'], start: 3 })
  })
  it('a badge passes its items: only those cards', () => {
    expect(openPlan(all, { cardIds: ['c2', 'c3'] })).toEqual({ kind: 'deck', ids: ['c2', 'c3'], start: 0 })
    expect(openPlan(all, { cardIds: ['c2', 'c0'] })).toEqual({ kind: 'card', id: 'c2' })
  })
  it('a decided card named directly opens its outcome; nothing pending and nothing named opens nothing', () => {
    expect(openPlan(all, { cardId: 'c0' })).toEqual({ kind: 'card', id: 'c0' })
    expect(openPlan([done], {})).toEqual({ kind: 'none' })
    expect(openPlan([], { cardId: 'gone' })).toEqual({ kind: 'card', id: 'gone' })
  })
  it('deckCards drops anything not pending', () => {
    expect(deckCards(all, { cardIds: ['c0', 'c1'] }).map(c => c.id)).toEqual(['c1'])
  })
})

describe('deckKey', () => {
  const d = { index: 1, total: 3 }
  it('←/→ step between cards and stop at the ends', () => {
    expect(deckKey(icons, { highlighted: -1 }, { key: 'ArrowLeft', inComment: false }, d)).toEqual({ kind: 'prev' })
    expect(deckKey(icons, { highlighted: -1 }, { key: 'ArrowRight', inComment: false }, d)).toEqual({ kind: 'next' })
    expect(deckKey(icons, { highlighted: -1 }, { key: 'ArrowLeft', inComment: false }, { index: 0, total: 3 })).toEqual({ kind: 'none' })
    expect(deckKey(icons, { highlighted: -1 }, { key: 'ArrowRight', inComment: false }, { index: 2, total: 3 })).toEqual({ kind: 'none' })
  })
  it('↵ approves, Esc closes, R focuses the comment (the viewer contract)', () => {
    expect(deckKey(icons, { highlighted: -1 }, { key: 'Enter', inComment: false }, d)).toEqual({ kind: 'decide', intent: { choice: 'approve' } })
    expect(deckKey(icons, { highlighted: -1 }, { key: 'Enter', inComment: false, commentTyped: true }, d)).toEqual({ kind: 'none' })
    expect(deckKey(icons, { highlighted: -1 }, { key: 'Escape', inComment: true }, d)).toEqual({ kind: 'close' })
    expect(deckKey(icons, { highlighted: -1 }, { key: 'r', inComment: false }, d)).toEqual({ kind: 'focus-comment' })
  })
  it('arrows inside the comment box never move the deck', () => {
    expect(deckKey(icons, { highlighted: -1 }, { key: 'ArrowLeft', inComment: true }, d)).toEqual({ kind: 'none' })
  })
  it('picks: 1–9 highlight, ↵ confirms', () => {
    const ab = card('c5', { choices: { approve: false, reject: true, pick: ['A', 'B'] } })
    expect(deckKey(ab, { highlighted: -1 }, { key: '2', inComment: false }, d)).toEqual({ kind: 'highlight', highlighted: 1 })
    expect(deckKey(ab, { highlighted: -1 }, { key: '3', inComment: false }, d)).toEqual({ kind: 'none' })
    expect(deckKey(ab, { highlighted: 1 }, { key: 'Enter', inComment: false }, d)).toEqual({ kind: 'decide', intent: { choice: 'pick', pick: 'B' } })
  })
})

describe('158: outcomes with a recommended default and disabled options', () => {
  const login = card('c6', { choices: { approve: false, reject: false, pick: ['Use new · 95 % left (recommended)', 'Go back to old · 0 % left, agents will stall', 'Keep both'], disabled: { 'Go back to old · 0 % left, agents will stall': 'old has 0 % left' }, defaultPick: 'Use new · 95 % left (recommended)' } })
  it('↵ picks the recommended outcome on a pick-only card', () => {
    expect(cardKey(login, 'idle', { key: 'Enter', inComment: false })).toEqual({ kind: 'decide', intent: { choice: 'pick', pick: 'Use new · 95 % left (recommended)' } })
  })
  it('a number key on a disabled option does nothing; the others still pick', () => {
    expect(cardKey(login, 'idle', { key: '2', inComment: false })).toEqual({ kind: 'none' })
    expect(cardKey(login, 'idle', { key: '3', inComment: false })).toEqual({ kind: 'decide', intent: { choice: 'pick', pick: 'Keep both' } })
  })
  it('no default → ↵ does nothing on a pick-only card', () => {
    expect(cardKey(card('c7', { choices: { approve: false, reject: false, pick: ['A', 'B'] } }), 'idle', { key: 'Enter', inComment: false })).toEqual({ kind: 'none' })
  })
})

describe('deck flow', () => {
  it('nextPending skips decided cards and wraps; -1 when nothing is left', () => {
    const states: Record<string, JudgeCard['state']> = { a: 'approved', b: 'pending', c: 'rejected' }
    expect(nextPending(['a', 'b', 'c'], id => states[id], 2)).toBe(1)
    expect(nextPending(['a', 'c'], id => states[id], 0)).toBe(-1)
  })
  it('summary and counter', () => {
    expect(deckSummary(['approved', 'approved', 'rejected'])).toBe('3 decided · 2 approved · 1 rejected')
    expect(deckSummary(['picked', 'pending', 'superseded'])).toBe('1 decided · 1 picked · 1 still waiting · 1 replaced')
    expect(deckCounter(1, 3)).toBe('2 / 3')
  })
})

describe('cardKey (redesigned card)', () => {
  const ab = { state: 'pending' as const, choices: { approve: false, reject: true, pick: ['A', 'B'] } }
  const ok = { state: 'pending' as const, choices: { approve: true, reject: true, pick: [] } }
  it('↵ approves; ⌫ opens the reject comment, ↵ there sends the reject; Esc backs out of the comment first', () => {
    expect(cardKey(ok, 'idle', { key: 'Enter', inComment: false })).toEqual({ kind: 'decide', intent: { choice: 'approve' } })
    expect(cardKey(ok, 'idle', { key: 'Backspace', inComment: false })).toEqual({ kind: 'reject-mode' })
    expect(cardKey(ok, 'reject', { key: 'Enter', inComment: true })).toEqual({ kind: 'decide', intent: { choice: 'reject' } })
    expect(cardKey(ok, 'reject', { key: 'Enter', shiftKey: true, inComment: true })).toEqual({ kind: 'none' })
    expect(cardKey(ok, 'reject', { key: 'Enter', inComment: false })).toEqual({ kind: 'none' })
    expect(cardKey(ok, 'reject', { key: 'Escape', inComment: true })).toEqual({ kind: 'cancel-mode' })
    expect(cardKey(ok, 'idle', { key: 'Escape', inComment: false })).toEqual({ kind: 'close' })
    expect(cardKey(ok, 'comment', { key: 'Enter', inComment: true })).toEqual({ kind: 'decide', intent: { choice: 'approve' } })
  })
  it('1 · 2 pick A · B; ←/→ only move a deck; [ ] and Z drive the media', () => {
    expect(cardKey(ab, 'idle', { key: '2', inComment: false })).toEqual({ kind: 'decide', intent: { choice: 'pick', pick: 'B' } })
    expect(cardKey(ab, 'idle', { key: '3', inComment: false })).toEqual({ kind: 'none' })
    expect(cardKey(ab, 'idle', { key: 'Enter', inComment: false })).toEqual({ kind: 'none' })
    expect(cardKey(ok, 'idle', { key: 'ArrowRight', inComment: false })).toEqual({ kind: 'none' })
    expect(cardKey(ok, 'idle', { key: 'ArrowRight', inComment: false }, { index: 0, total: 3 })).toEqual({ kind: 'next' })
    expect(cardKey(ok, 'idle', { key: ']', inComment: false })).toEqual({ kind: 'media', delta: 1 })
    expect(cardKey(ok, 'idle', { key: 'z', inComment: false })).toEqual({ kind: 'zoom' })
  })
  it('a decided card takes no decision keys', () => {
    expect(cardKey({ ...ok, state: 'approved' }, 'idle', { key: 'Enter', inComment: false })).toEqual({ kind: 'none' })
  })
  it('headline: one sentence; why: the title or 1–2 lines, never the wall', () => {
    expect(cardHeadline({ title: 'Map: agents drawn in place (L2)', question: 'Three map changes, one lane (L2). Please approve or reject; a comment helps.\n\n1) Agents are drawn where they are…' }))
      .toEqual({ headline: 'Three map changes, one lane (L2).', why: 'Map: agents drawn in place (L2)' })
    expect(cardHeadline({ title: 'Approve the selection change?', question: 'Approve the selection change?' })).toEqual({ headline: 'Approve the selection change?', why: null })
  })
})
