/** 674 · the one age rule (lib/asleep-age.ts), table form. */
import { describe, expect, it } from 'vitest'
import { ASLEEP_FOLD_MS, foldedByAge, laneCardPanes } from './asleep-age'
import type { LaneRecord } from '../../shared/lanes'

const now = 1_800_000_000_000, H = 3_600_000, D = 24 * H
const f = (o: Partial<Parameters<typeof foldedByAge>[0]> = {}) => ({ now, archivedAt: now - 2 * D, lead: false, projectLive: true, open: false, ...o })

describe('674 · foldedByAge', () => {
  it('under a day: never folded by age; a day or more: folded', () => {
    expect(foldedByAge(f({ archivedAt: now - ASLEEP_FOLD_MS + 1 }))).toBe(false)
    expect(foldedByAge(f({ archivedAt: now - ASLEEP_FOLD_MS }))).toBe(true)
    expect(foldedByAge(f({ archivedAt: undefined }))).toBe(false)
  })
  it('a real lead folds when its project has no live agent; the main lead, perma and open work never', () => {
    // The PM's first rule (no age for leads): a lead in a live project stays, however long asleep.
    expect(foldedByAge(f({ lead: true, archivedAt: now - 60 * D }), null)).toBe(false)
    expect(foldedByAge(f({ lead: true, projectLive: false }))).toBe(true)
    for (const keep of [{ isMainLead: true }, { perma: true }, { open: true }]) expect(foldedByAge(f({ lead: true, projectLive: false, ...keep })), JSON.stringify(keep)).toBe(false)
  })
  it("the founder's pick (card c759faa9, the default): a real lead asleep a week folds even in a live project", () => {
    expect(foldedByAge(f({ lead: true, archivedAt: now - 8 * D }))).toBe(true)
    expect(foldedByAge(f({ lead: true, archivedAt: now - 6 * D }))).toBe(false)
    expect(foldedByAge(f({ lead: true, archivedAt: now - 8 * D }), 7 * D)).toBe(true)
    expect(foldedByAge(f({ lead: true, archivedAt: now - 6 * D }), 7 * D)).toBe(false)
    expect(foldedByAge(f({ lead: true, archivedAt: now - 8 * D, isMainLead: true }), 7 * D)).toBe(false)
  })
  it("an in-flight lane keeps its owner and its assigned reviewers (r2: a working lane's reviewer too); a passed or shipped lane keeps neither", () => {
    const lane = (state: string): LaneRecord => ({ id: state, state, owner: { paneId: `o-${state}` }, reviewer: { paneId: `r-${state}` }, additionalReviewer: { paneId: `x-${state}` } }) as unknown as LaneRecord
    expect(laneCardPanes(['working', 'reviewing', 'passed', 'shipped'].map(lane), now).sort()).toEqual(['o-reviewing', 'o-working', 'r-reviewing', 'r-working', 'x-reviewing', 'x-working'].sort())
    expect(laneCardPanes([{ ...lane('assigned'), reviewer: { paneId: 'pending:reviewer' }, additionalReviewer: null } as unknown as LaneRecord], now)).toEqual(['o-assigned'])
  })
})
