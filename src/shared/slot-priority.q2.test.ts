import { describe, expect, it } from 'vitest'
import { levelOfRank, parseSlotPriority, slotRank, SLOT_AGE_STEP_MS } from './slot-priority'
import { availabilityLabel, availabilityTitle, queuePlaceText } from './agent-visible-status'

describe('Q2: parseSlotPriority', () => {
  it('none asked is none; a reason without a level is refused', () => {
    expect(parseSlotPriority(undefined, undefined, 'Lena T.', 5)).toEqual({ ok: true, priority: null })
    expect(parseSlotPriority(undefined, 'deadline', 'Lena T.', 5)).toMatchObject({ ok: false })
  })
  it('urgent needs a reason; who and why are recorded, the reason trimmed to one short line', () => {
    expect(parseSlotPriority('urgent', '  ', 'Lena T.', 5)).toMatchObject({ ok: false, error: expect.stringContaining('priorityReason') })
    expect(parseSlotPriority('urgent', ' deadline\n14:00Z ', 'Lena T.', 5)).toEqual({ ok: true, priority: { level: 'urgent', by: 'Lena T.', why: 'deadline 14:00Z', at: 5 } })
    expect(parseSlotPriority('urgent', 'x'.repeat(500), 'Lena T.', 5)).toMatchObject({ ok: true, priority: { why: 'x'.repeat(120) } })
  })
  it('normal and background need no reason; anything else is refused', () => {
    expect(parseSlotPriority('background', undefined, 'Lena T.', 5)).toEqual({ ok: true, priority: { level: 'background', by: 'Lena T.', at: 5 } })
    for (const bad of ['high', 3, true, {}]) expect(parseSlotPriority(bad, undefined, 'x', 5)).toMatchObject({ ok: false })
    expect(parseSlotPriority('normal', 7, 'x', 5)).toMatchObject({ ok: false })
  })
})

describe('Q2: ageing ranks', () => {
  it('one level per step waited, uncapped; a rank above urgent still reads urgent', () => {
    expect(slotRank('background', SLOT_AGE_STEP_MS - 1)).toBe(0)
    expect(slotRank('background', SLOT_AGE_STEP_MS)).toBe(1)
    expect(slotRank('normal', 3 * SLOT_AGE_STEP_MS)).toBe(4)
    expect(slotRank('urgent', -5)).toBe(2)
    expect([0, 1, 2, 7].map(levelOfRank)).toEqual(['background', 'normal', 'urgent', 'urgent'])
  })
})

describe('Q2: a queued pane says its place, level, why and who', () => {
  const at = (budget: Record<string, unknown>) => availabilityLabel({ availability: 'launch-deferred', budget: { live: 30, budget: 30, ...budget } as never })
  it('the brief\'s example', () => {
    expect(at({ position: 2, level: 'urgent', why: 'deadline 14:00Z', by: 'PM', priority: 'fifo' })).toBe('Queued · 2nd · urgent')
    expect(availabilityTitle({ availability: 'launch-deferred', budget: { live: 30, budget: 30, position: 2, level: 'urgent', why: 'deadline 14:00Z', by: 'PM', priority: 'fifo' } })).toBe('Queued · 2nd in line · urgent · deadline 14:00Z (PM)')
    expect(availabilityTitle({ availability: 'launch-deferred', budget: { live: 30, budget: 30, position: 2, priority: 'fifo' } }), 'an older row: the card word says it all').toBeUndefined()
  })
  it('the human, a reviewer, a raised wait, memory red; an older row keeps 538\'s words', () => {
    expect(queuePlaceText({ live: 1, budget: 1, position: 1, level: 'normal', priority: 'human' })).toBe('1st in line · requested by you')
    expect(queuePlaceText({ live: 1, budget: 1, position: 3, level: 'normal', priority: 'reviewer' })).toBe('3rd in line · normal · reviewer')
    expect(queuePlaceText({ live: 1, budget: 1, position: 11, level: 'normal', priority: 'aged', raised: 1, waitedMs: 14 * 60_000 })).toBe('11th in line · normal · waited 14 min')
    expect(queuePlaceText({ live: 1, budget: 1, position: 4, level: 'background', why: 'permanent agent', memory: true })).toBe('4th in line · background · permanent agent · memory red')
    expect(queuePlaceText({ live: 1, budget: 1, position: 3, priority: 'reviewer' })).toBe('3rd · reviewer priority')
  })
})
