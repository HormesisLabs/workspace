import { describe, expect, it } from 'vitest'
import { cardReason, ownMoveVerdict, ownMoveWhy, type OwnMoveFacts } from './own-move'

/** 652 (card 47ecd39f): the pure rule. Every fact comes from Workspace's records; any doubt is the founder's card. */
const own: OwnMoveFacts = { callerPaneId: 'lead', callerProven: true, paneId: 'w1', spawnedByPaneId: 'lead', delegatedByCaller: false, targetWeekLeft: 40 }

describe('652: ownMoveVerdict', () => {
  it('a proven caller moving the agent it started, to an account with > 10 % of its week: no card', () => {
    expect(ownMoveVerdict(own)).toEqual({ ok: true, via: 'spawned', weekLeft: 40 })
    expect(ownMoveVerdict({ ...own, spawnedByPaneId: null, delegatedByCaller: true })).toEqual({ ok: true, via: 'delegated', weekLeft: 40 })
    expect(ownMoveVerdict({ ...own, targetWeekLeft: 10.5 })).toMatchObject({ ok: true })
  })

  it.each([
    ['unidentified caller', { callerPaneId: null }, 'unidentified'],
    ["spoof: the owner's pane named, not proven by its token", { callerProven: false }, 'unproven'],
    ['the caller moving itself (even if it were its own spawn)', { paneId: 'lead', spawnedByPaneId: 'lead' }, 'self'],
    ['another lead: no spawn record, no delegation', { callerPaneId: 'other' }, 'not-owner'],
    ['a non-owner claiming ownership: someone else started it', { spawnedByPaneId: 'someone-else' }, 'not-owner'],
    ['no fresh reading of the target', { targetWeekLeft: null }, 'unknown-quota'],
    ['target at exactly 10 %', { targetWeekLeft: 10 }, 'low-quota'],
    ['target under 10 %', { targetWeekLeft: 3 }, 'low-quota'],
  ] as const)('%s → the founder is asked', (_n, change, why) => {
    const v = ownMoveVerdict({ ...own, ...change })
    expect(v).toMatchObject({ ok: false, why })
    if (!v.ok) expect(cardReason(v, 'MAX2')).toMatch(/\w/)
  })

  it('the card says why, and a card-free move names its lead on the agent', () => {
    expect(cardReason({ ok: false, why: 'low-quota', weekLeft: 6 }, 'MAX2')).toBe('MAX2 has 6 % of its week left (10 % or less)')
    expect(ownMoveWhy('Lena T.', { ok: true, via: 'delegated', weekLeft: 37.6 })).toBe('moved here by Lena T., which delegated to it (no card: 38 % of the week left)')
  })
})
