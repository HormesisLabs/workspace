/** 733 · the owner of an escalated lane stays visible while its Needs-you row exists (Codex RC355 interaction review,
 *  required 2). 732 let a lane that sat a day in one state keep no party; an escalated lane still waiting on the founder
 *  keeps producing its Needs-you row (`views/home/lane-rows.ts` `laneNeedsYou`), and that row names its owner. Home's open
 *  set and the sidebar's never-fold set both read `laneCardPanes`, so the owner stays in both however stale the lane is. */
import { describe, expect, it } from 'vitest'
import { LANE_KEEPS_MS, laneCardPanes } from './asleep-age'
import { laneNeedsYou, laneWorkRows } from '../views/home/lane-rows'
import type { LaneRecord } from '../../shared/lanes'

const now = 1_800_000_000_000, D = 24 * 3_600_000
const lane = (id: string, state: string, movedAgo: number, o: Partial<LaneRecord> = {}): LaneRecord => ({
  id, project: 'p', title: id, brief: '/b', round: 1, required: [], stalled: null, artifacts: { patch: null, sha: null, report: null, review: null },
  state, owner: { paneId: `o-${id}`, sessionId: null, name: `Owner ${id}` }, reviewer: { paneId: `r-${id}`, sessionId: null, name: `Reviewer ${id}` }, additionalReviewer: null,
  integrator: null, lead: { paneId: 'lead', sessionId: null, name: 'Lead' }, stateSince: now - movedAgo, updatedAt: now - movedAgo, ...o,
}) as unknown as LaneRecord

describe('733 · a stale escalated lane keeps the owner its Needs-you row names', () => {
  it('escalated to the founder 8 days ago: its row is in Needs you, and its owner (only) is kept', () => {
    const l = lane('esc', 'escalated', 8 * D)
    expect(laneNeedsYou(l)).toBe(true)
    expect(laneWorkRows([l], now).map(r => [r.group, r.owner?.paneId])).toEqual([['Needs you', 'o-esc']])
    expect(laneCardPanes([l], now)).toEqual(['o-esc'])
  })
  it('at the keep boundary and beyond: always the owner; within the day: owner and reviewer, as 732', () => {
    expect(laneCardPanes([lane('a', 'escalated', LANE_KEEPS_MS)], now)).toEqual(['o-a'])
    expect(laneCardPanes([lane('b', 'escalated', 41 * D)], now)).toEqual(['o-b'])
    expect(laneCardPanes([lane('c', 'escalated', 2 * 3_600_000)], now).sort()).toEqual(['o-c', 'r-c'])
  })
  it('no Needs-you row, no keep: an automatic lane (its lead has the ask), an ask its lead holds, a docs lane', () => {
    const auto = lane('auto', 'escalated', 8 * D, { auto: true })
    const held = lane('held', 'escalated', 8 * D, { ask: { heldBy: { paneId: 'lead', name: 'Lead' } } })
    const docs = lane('docs', 'escalated', 8 * D, { target: 'docs/guide' })
    for (const l of [auto, held, docs]) {
      expect(laneNeedsYou(l), l.id).toBe(false)
      expect(laneCardPanes([l], now), l.id).toEqual([])
    }
  })
  it('ordinary stale lanes still fold: working, failed, reviewing a day or more with nobody moving them keep nobody', () => {
    for (const state of ['assigned', 'working', 'delivered', 'reviewing', 'failed']) expect(laneCardPanes([lane(state, state, 8 * D)], now), state).toEqual([])
  })
  it('an owner not yet assigned is no pane', () => {
    expect(laneCardPanes([lane('p', 'escalated', 8 * D, { owner: { paneId: 'pending:owner', sessionId: null } } as never)], now)).toEqual([])
  })
})
