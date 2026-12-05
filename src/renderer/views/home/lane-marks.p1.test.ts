/** P1 (358, the founder's 4 Dec capture, `laneChipFor` 0.94 s of 30 s): a card's lane chip reads only its own pane's lanes.
 *  The map asks for every card's chip several times a render (paint, wire ends, obstacle boxes); each ask used to filter the
 *  whole lane list twice. The answers must be exactly the full scan's, for every pane, in list order. */
import { describe, expect, it } from 'vitest'
import { MERGED_CHIP_MS, laneChipFor, mergedChip, reviewingChip, type LaneChip } from './lane-marks'
import type { LaneRecord, LaneState } from '../../../shared/lanes'

const NOW = 1_800_000_000_000
const STATES: LaneState[] = ['assigned', 'working', 'delivered', 'reviewing', 'failed', 'passed', 'staged', 'merged', 'escalated', 'dropped'] as LaneState[]
function prng(seed: number) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 0x100000000 } }
const party = (paneId: string) => ({ paneId, sessionId: paneId, name: `Agent ${paneId}` })

/** A founder-sized lane list: 1,500 lanes over 300 panes, most finished, some merged within the chip's window. */
function fleet(seed = 7): { lanes: LaneRecord[]; panes: string[] } {
  const r = prng(seed), panes = Array.from({ length: 300 }, (_, i) => `p${i}`), pick = () => panes[Math.floor(r() * panes.length)]
  const lanes = Array.from({ length: 1_500 }, (_, i) => {
    const state = STATES[Math.floor(r() * STATES.length)], at = NOW - Math.floor(r() * 4 * MERGED_CHIP_MS)
    return {
      id: `lane-${i}`, title: `Lane ${i}`, state, stateSince: at, updatedAt: at, owner: party(pick()), reviewer: party(pick()),
      lead: r() < .9 ? party(pick()) : null, integrator: null, events: [],
      artifacts: r() < .4 ? { merged: { at, into: 'main', commit: `${i}`.padStart(40, 'c') } } : {},
    } as unknown as LaneRecord
  })
  return { lanes, panes }
}

/** The chip rule as written before P1: two full scans per ask. */
function fullScan(paneId: string, lanes: readonly LaneRecord[], now: number): LaneChip | null {
  const recent = lanes.filter(l => l.lead?.paneId === paneId && l.artifacts.merged && now - l.artifacts.merged.at < MERGED_CHIP_MS).sort((a, b) => b.artifacts.merged!.at - a.artifacts.merged!.at)
  const m = recent[0]?.artifacts.merged
  if (m) return { tone: 'merged', text: `merged → ${m.into} · ${m.commit.slice(0, 7)}`, full: `Merged ${recent[0].title} into ${m.into} at ${m.commit.slice(0, 7)}` }
  const mine = lanes.filter(l => l.reviewer.paneId === paneId && (l.state === 'delivered' || l.state === 'reviewing' || l.state === 'failed') && l.owner.paneId !== paneId).sort((a, b) => a.stateSince - b.stateSince)
  if (!mine.length) return null
  const more = mine.length - 1
  return { tone: 'reviewing', text: `reviewing ${mine[0].owner.name}${more ? ` +${more}` : ''}`, full: `Reviewing ${mine.map(l => `${l.owner.name}'s ${l.title}`).join(', ')}` }
}

/** The list as the map holds it, counting every record read through it. */
function counted(lanes: LaneRecord[]): { list: readonly LaneRecord[]; reads: () => number } {
  let reads = 0
  const list = new Proxy(lanes, { get(t, k, rcv) { if (typeof k === 'string' && /^\d+$/.test(k)) reads++; return Reflect.get(t, k, rcv) } })
  return { list, reads: () => reads }
}

describe('P1 · laneChipFor reads only the pane\'s own lanes', () => {
  it('says exactly what the full scan says, for every pane, at three clocks', () => {
    const { lanes, panes } = fleet()
    for (const now of [NOW, NOW + MERGED_CHIP_MS / 2, NOW + 2 * MERGED_CHIP_MS]) for (const p of [...panes, 'nobody']) {
      expect(laneChipFor({ paneId: p, isolation: null }, lanes, now), `${p} @ ${now}`).toEqual(fullScan(p, lanes, now))
    }
    // The halves keep their own contracts too.
    expect(panes.some(p => mergedChip(p, lanes, NOW))).toBe(true)
    expect(panes.some(p => reviewingChip(p, lanes))).toBe(true)
  })

  it('a render\'s worth of chips (300 cards × 3 asks) reads the lane list once, not 1,800 times', () => {
    const { lanes, panes } = fleet(11)
    const { list, reads } = counted(lanes)
    for (let ask = 0; ask < 3; ask++) for (const p of panes) laneChipFor({ paneId: p, isolation: null }, list, NOW)
    // One pass to index it (1,500 reads); the base read it twice per ask: 2 × 900 × 1,500 = 2.7 M.
    expect(reads()).toBeLessThanOrEqual(lanes.length)
  })

  it('a new lane list (the store replaces it on every change) is read afresh: a lane that appears is seen at once', () => {
    const { lanes } = fleet(3)
    const before = laneChipFor({ paneId: 'p-new', isolation: null }, lanes, NOW)
    const next = [...lanes, { id: 'lane-new', title: 'New', state: 'delivered', stateSince: NOW - 1, updatedAt: NOW - 1, owner: party('w'), reviewer: party('p-new'), lead: null, integrator: null, events: [], artifacts: {} } as unknown as LaneRecord]
    expect(before).toBeNull()
    expect(laneChipFor({ paneId: 'p-new', isolation: null }, next, NOW)?.text).toBe('reviewing Agent w')
  })
})
