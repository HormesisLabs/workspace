/** 732 · finished agents leave the map and the sidebar (founder 1 Dec, on 354: "for BirdBite i see about a million past
 *  agents … they shouldn't appear in the map"). Measured on his app: 51 of 57 lanes in an in-flight state had not moved for
 *  a day or more (8 to 41 days for the BirdBite ones), and `laneCardPanes` kept every party of them a card, and out of the
 *  sidebar's Asleep row, for as long as the state said "in flight". An in-flight lane now keeps its parties for a day after
 *  it last moved (the age rule's day). The sidebar's age rule also sees panes suspended until shown (no process). */
import { describe, expect, it } from 'vitest'
import { ASLEEP_FOLD_MS, LANE_KEEPS_MS, inAsleepRow, laneCardPanes, suspendedSince } from './asleep-age'
import type { LaneRecord } from '../../shared/lanes'

const now = 1_800_000_000_000, H = 3_600_000, D = 24 * H
const lane = (state: string, movedAgo: number | null, o: Partial<Record<'stateSince' | 'updatedAt', number>> = {}): LaneRecord => ({
  id: `${state}-${movedAgo}`, state, owner: { paneId: `o-${state}-${movedAgo}` }, reviewer: { paneId: `r-${state}-${movedAgo}` }, additionalReviewer: null,
  ...(movedAgo == null ? {} : { stateSince: now - movedAgo, updatedAt: now - movedAgo }), ...o,
}) as unknown as LaneRecord

describe('732 · an in-flight lane keeps its parties only while it moves', () => {
  it('moved under a day ago: kept; a day or more in one state with nothing moving it: not kept', () => {
    expect(LANE_KEEPS_MS).toBe(ASLEEP_FOLD_MS)
    expect(laneCardPanes([lane('working', 2 * H)], now).sort()).toEqual(['o-working-7200000', 'r-working-7200000'])
    expect(laneCardPanes([lane('working', LANE_KEEPS_MS - 1)], now)).toHaveLength(2)
    for (const state of ['assigned', 'working', 'delivered', 'reviewing', 'failed']) expect(laneCardPanes([lane(state, LANE_KEEPS_MS)], now), state).toEqual([])
    // 733: an escalated lane still waiting on the founder keeps its Needs-you row, and so its owner (`asleep-age.733.test.ts`).
    expect(laneCardPanes([lane('escalated', LANE_KEEPS_MS)], now)).toEqual([`o-escalated-${LANE_KEEPS_MS}`])
  })
  it('either clock counts as a move: an old state with a fresh update (a re-brief, a new round) still keeps', () => {
    expect(laneCardPanes([lane('reviewing', null, { stateSince: now - 9 * D, updatedAt: now - 3 * H })], now)).toHaveLength(2)
    expect(laneCardPanes([lane('reviewing', null, { stateSince: now - 3 * H, updatedAt: now - 9 * D })], now)).toHaveLength(2)
  })
  it('a lane with no clock at all keeps, as before (a stale row that stays is acceptable; a live one that folds is not)', () => {
    expect(laneCardPanes([lane('working', null)], now)).toHaveLength(2)
  })
  it("the founder's 57 in-flight lanes (1 Dec 19:37Z, days since each last moved): 6 keep their parties, 51 do not", () => {
    const moved = [0, 0.2, 0.3, 0.3, 0.3, 0.4, 1.4, 1.5, 2.2, 2.6, 2.7, 2.8, 2.7, 2.9, 2.9, 2.9, 2.9, 3, 3.5, 4.1, 5, 5, 4.4, 5.3, 5.4, 5.9, 5.9, 6, 6.3, 6.3, 6.4,
      7.9, 8.2, 8.3, 6.7, 8.4, 8.4, 8.4, 8.1, 8.9, 8.2, 9.3, 9.3, 11, 13.8, 13.9, 15, 15, 15.5, 18.5, 20, 20.2, 21.3, 32.7, 34.1, 11.4, 41.5]
    expect(moved).toHaveLength(57)
    const lanes = moved.map((d, i) => ({ ...lane('working', d * D), id: `l${i}`, owner: { paneId: `o${i}` }, reviewer: { paneId: 'pending:reviewer' } }) as unknown as LaneRecord)
    expect(laneCardPanes(lanes, now)).toEqual(['o0', 'o1', 'o2', 'o3', 'o4', 'o5'])
  })
})

describe('732 · the sidebar age rule sees suspended panes (no process) too', () => {
  const leaf = (o: { lastWorkAt?: number } = {}): { id: string; sessionId: string; lastWorkAt?: number } => ({ id: 'p', sessionId: 's-p', ...o })
  const f = (suspended: string[] = ['s-p']) => ({ now, neverFold: new Set<string>(), mainLeadPick: {}, projectLive: true, suspended: new Set(suspended) })
  it('a suspended pane is asleep since its last genuine work or the human\'s last touch of its tab, whichever is later', () => {
    expect(suspendedSince(leaf({ lastWorkAt: now - 9 * D }), { lastInteractionAt: now - 3 * D })).toBe(now - 3 * D)
    expect(suspendedSince(leaf({ lastWorkAt: now - 2 * H }), { lastInteractionAt: now - 3 * D })).toBe(now - 2 * H)
    expect(suspendedSince(leaf(), {})).toBeUndefined()
  })
  it('suspended a day or more with nothing keeping it: in the Asleep row; under a day, no stamp, or not suspended: not', () => {
    expect(inAsleepRow({}, [leaf({ lastWorkAt: now - 9 * D })], f())).toBe(true)
    expect(inAsleepRow({}, [leaf({ lastWorkAt: now - 2 * H })], f())).toBe(false)
    expect(inAsleepRow({}, [leaf()], f())).toBe(false)
    // Not suspended: it has a process, whatever its work clock says.
    expect(inAsleepRow({}, [leaf({ lastWorkAt: now - 9 * D })], f([]))).toBe(false)
    // The human touched its tab an hour ago.
    expect(inAsleepRow({ lastInteractionAt: now - H }, [leaf({ lastWorkAt: now - 9 * D })], f())).toBe(false)
  })
  it('the keeps hold for a suspended pane as for an archived one: open work, the main lead, perma, a real lead under a week', () => {
    const old = leaf({ lastWorkAt: now - 3 * D })
    expect(inAsleepRow({}, [old], { ...f(), neverFold: new Set(['p']) })).toBe(false)
    expect(inAsleepRow({}, [old], { ...f(), mainLeadPick: { p: true } })).toBe(false)
    expect(inAsleepRow({}, [{ ...old, permaAgentId: 'morning-card' }], f())).toBe(false)
    expect(inAsleepRow({ group: 'Lead' }, [{ ...old, agentIdentity: { name: 'BigLead', role: 'Lead', source: 'user' as const } }], f())).toBe(false)
  })
  it('r2 (review): a suspended real lead never folds, at any age; an archived one keeps the 674 week (founder pick c759faa9)', () => {
    const lead = { agentIdentity: { name: 'UI Lead', role: 'UI Lead', source: 'user' as const } }
    expect(inAsleepRow({ group: 'Lead' }, [{ ...leaf({ lastWorkAt: now - 60 * D }), ...lead }], f())).toBe(false)
    expect(inAsleepRow({ group: 'Lead' }, [{ ...leaf({ lastWorkAt: now - 60 * D }), ...lead }], { ...f(), projectLive: false })).toBe(false)
    expect(inAsleepRow({ group: 'Lead' }, [{ id: 'p', archived: { at: now - 9 * D }, ...lead }], f())).toBe(true)
  })
})
