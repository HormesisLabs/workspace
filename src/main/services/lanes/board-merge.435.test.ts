import { describe, expect, it } from 'vitest'
import { buildStatusBoard, rowState, trainStrip } from './board'
import { newLane } from './machine'
import type { LaneRecord } from './schema'
const MERGE_ORDER = ['lanes', 'delivered', 'reviewed', 'merged'], TRAIN_ORDER = ['lanes', 'review', 'staged', 'gate', 'dmg']

// 435 S6 (the founder's pick; the agent's rulings): a project's branch lane ends in a MERGE, so the lead's board reads
// building → delivered → reviewed → merged for it, in its rows and its strip. Release lanes keep stage and ship.
const NOW = 1_800_000_000_000
const BRANCH = { name: 'hw/settings-writer', head: 'b'.repeat(40), main: '/repo', baseBranch: 'main' }
const mk = (id: string, over: Partial<LaneRecord> = {}): LaneRecord => ({ ...newLane({
  id, title: `Lane ${id}`, project: 'hw', release: null,
  owner: { paneId: 'p-o', sessionId: 's', name: 'Leo K.' }, reviewer: { paneId: 'p-r', sessionId: 's', name: 'Quill Z.' }, integrator: null,
  lead: { paneId: 'p-lead', sessionId: 's', name: 'Lena T.' }, base: '/repo', baseSha: null, brief: '/B.md', gate: '',
}, NOW), ...over })
const branchLane = (id: string, state: LaneRecord['state'], extra: Partial<LaneRecord['artifacts']> = {}) => {
  const l = mk(id, { state })
  return { ...l, artifacts: { ...l.artifacts, sha: BRANCH.head, branch: BRANCH, ...extra } }
}
const MERGED = { commit: '4f2a9c1' + 'd'.repeat(33), into: 'main', at: NOW, by: 'p-lead' }

describe('435 S6: the board\'s merge step for branch lanes', () => {
  it('each row: building (1) → delivered (2) → reviewed (3) → merged (4)', () => {
    expect(rowState(branchLane('a', 'working'))).toMatchObject({ glyph: 'building', label: 'building', progress: { step: 1 } })
    expect(rowState(branchLane('b', 'delivered'))).toMatchObject({ glyph: 'review', label: 'delivered', progress: { step: 2 } })
    expect(rowState(branchLane('c', 'reviewing'))).toMatchObject({ label: 'in review', progress: { step: 2 } })
    expect(rowState(branchLane('d', 'passed'))).toMatchObject({ glyph: 'reviewed', label: 'reviewed', progress: { step: 3 } })
    expect(rowState(branchLane('e', 'passed', { readyToMerge: { checkout: '/repo', at: NOW, by: 'p-lead' } }))).toMatchObject({ glyph: 'reviewed', label: 'ready to merge', progress: { step: 3 } })
    expect(rowState(branchLane('f', 'staged', { merged: MERGED }))).toMatchObject({ glyph: 'merged', label: 'merged 4f2a9c1', progress: { step: 4 }, tone: 'done' })
  })
  it('the strip of a project board of branch lanes is lanes → delivered → reviewed → merged, with counts', () => {
    const lanes = [branchLane('a', 'working'), branchLane('b', 'delivered'), branchLane('d', 'passed'), branchLane('f', 'staged', { merged: MERGED })]
    const strip = trainStrip(lanes, {})
    expect(strip.map((s) => [s.stage, s.count, s.state])).toEqual([['lanes', 1, 'active'], ['delivered', 1, 'active'], ['reviewed', 1, 'active'], ['merged', 1, 'done']])
    const board = buildStatusBoard({ lanes, lead: { paneId: 'p-lead', name: 'Lena T.' }, project: 'hw', release: null, now: NOW })
    expect(board.header?.train.map((s) => s.stage)).toEqual(MERGE_ORDER)
  })
  it('release lanes keep stage, gate and ship', () => {
    const release = { ...mk('r', { state: 'staged', release: 153 }) }
    expect(rowState(release)).toMatchObject({ glyph: 'staged', label: 'staged' })
    const strip = trainStrip([release], {})
    expect(strip.map((s) => s.stage)).toEqual(TRAIN_ORDER)
  })

})
