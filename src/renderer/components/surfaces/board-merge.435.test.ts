import { describe, expect, it } from 'vitest'
import { MERGE_ORDER, TRAIN_ORDER, TRAIN_LABEL, rowGlyph, rowLabel, rowTone, trainOrder } from './board-model'
import type { BoardRow, BoardTrainStage } from '../../../shared/lanes'

// 435 S6: the board viewer draws a branch lane's merge step (main: lanes/board-merge.435.test.ts builds it).
describe('435 S6: the viewer\'s merge step', () => {
  const row = (glyph: BoardRow['glyph']) => ({ id: 'a', title: 'a', state: 'staged', round: 1, glyph } as BoardRow)
  it('reviewed reads ok, merged reads done, with their own words', () => {
    expect([rowGlyph(row('merged')), rowLabel(row('merged')), rowTone(row('merged'))]).toEqual(['merged', 'merged', 'done'])
    expect([rowLabel(row('reviewed')), rowTone(row('reviewed'))]).toEqual(['reviewed', 'ok'])
  })
  it('a strip that carries the merged stage is drawn lanes → delivered → reviewed → merged; any other is the release train', () => {
    const stage = (s: BoardTrainStage['stage']): BoardTrainStage => ({ stage: s, count: 0, state: 'idle' })
    expect(trainOrder(MERGE_ORDER.map(stage))).toEqual(['lanes', 'delivered', 'reviewed', 'merged'])
    expect(trainOrder(TRAIN_ORDER.map(stage))).toEqual(TRAIN_ORDER)
    expect(MERGE_ORDER.map((s) => TRAIN_LABEL[s])).toEqual(['lanes', 'delivered', 'reviewed', 'merged'])
  })
})
