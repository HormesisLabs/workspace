import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { WorkPanel } from './WorkPanel'
import { judgeWorkRows, type WorkRow } from '../../views/home-work-model'
import { judgeAttentionKey, type JudgeCard } from '../../../shared/judge'
import { parseNotAQuestion } from '../../../shared/needs-you-class'

/**
 * 341 r2 (verdict P2, the agent): "Not a question" on any item, judge rows included. WorkPanel returned the Decide button
 * for a judge row before the feedback action was rendered. The judge store's rows now carry the action too, keyed as
 * main keys the card's notice (agent × `judge:judge-card`, closing the card's attention key).
 */
const NOW = 10_000_000
const card = (over: Partial<JudgeCard> = {}): JudgeCard => ({
  id: 'card-7', title: 'Pick the export layout', question: 'Which export layout ships?', state: 'pending', version: 1,
  createdAt: new Date(NOW - 60_000).toISOString(), choices: { approve: false, reject: false, pick: true }, artifacts: [],
  provenance: { paneId: 'p-nora', sessionId: 's-nora', agentName: 'Nora', projectId: 'birdbite' },
  ...over,
} as unknown as JudgeCard)
const owner = (paneId?: string) => paneId ? { paneId, sessionId: 's-nora', title: 'Nora' } as never : undefined
const panel = (rows: WorkRow[], onNeedsYou = vi.fn()) => {
  render(<WorkPanel rows={rows} now={NOW} open closedGroups={[]} sort="newest" onToggleOpen={vi.fn()} onToggleGroup={vi.fn()} onSort={vi.fn()}
    onSelect={vi.fn()} onOpen={vi.fn()} onShow={vi.fn()} canShow={() => true} onNeedsYou={onNeedsYou} />)
  return onNeedsYou
}
afterEach(cleanup)

describe('341 r2 (P2): Not a question on judge rows', () => {
  it("a judge store row carries main's action: this agent, the judge kind, the card's attention key", () => {
    const [row] = judgeWorkRows([card()], owner, () => true)
    const rule = parseNotAQuestion(row.notAsk!.action)
    // 489: a judge card is an explicit ask: the click retires that card and learns nothing.
    expect(rule).toEqual({ agentKey: 'pane:p-nora', kindKey: 'judge:judge-card', attentionKey: judgeAttentionKey(card()), learn: false })
  })

  it('a card with no recorded agent offers none (nothing to learn)', () => {
    const [row] = judgeWorkRows([card({ provenance: { agentName: 'Nora' } as never })], owner, () => true)
    expect(row.notAsk).toBeUndefined()
  })

  it('the real panel shows Decide and Not a question on a judge row; the click dispatches not-ask', () => {
    const rows = judgeWorkRows([card()], owner, () => true)
    const onNeedsYou = panel(rows)
    const article = screen.getByText(/Pick the export layout/).closest('article')!
    expect(within(article).getByRole('button', { name: /Decide/ })).toBeTruthy()
    fireEvent.click(within(article).getByRole('button', { name: 'Not a question' }))
    expect(onNeedsYou).toHaveBeenCalledWith(rows[0], 'not-ask')
  })

  it('a judge row without the action shows Decide alone', () => {
    const [row] = judgeWorkRows([card()], owner, () => true)
    panel([{ ...row, notAsk: undefined }])
    const article = screen.getByText(/Pick the export layout/).closest('article')!
    expect(within(article).queryByRole('button', { name: 'Not a question' })).toBeNull()
    expect(within(article).getByRole('button', { name: /Decide/ })).toBeTruthy()
  })
})
