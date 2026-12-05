import { expect, it } from 'vitest'
import { judgeAttentionKey, type JudgeCard } from '../../../shared/judge'
import { judgeCardsToReplay } from '../../components/judge/judge-model'
import { deckCards } from '../../components/judge/judge-deck-model'
import { judgeWorkRows } from '../home-work-model'
import { needsYouCount } from './needs-you'

/**
 * 389: a pending judge card whose agent was archived is held by that agent's lead (`heldBy`). It is still `pending`
 * for the agent, but no founder surface shows it: not the Needs-you row, not the count, not the deck, and not the
 * notice rebuilt at start-up. Without `heldBy` (the lead re-raised it, or there was no lead) it shows as before.
 */
const card = (extra: Partial<JudgeCard> = {}): JudgeCard => ({
  id: 'c1', key: null, version: 1, title: 'Export menu', question: 'Approve the new export menu?', state: 'pending', decision: null,
  createdAt: '2026-10-09T08:00:00.000Z', choices: { approve: true, reject: true, pick: [] }, artifacts: [],
  provenance: { agentName: 'Felix D.', paneId: 'felix', sessionId: 'felix-s', projectId: 'birdbite' },
  delivery: { state: 'none' }, audit: [], ...extra,
} as unknown as JudgeCard)
const held = card({ heldBy: { paneId: 'lead', name: 'Ada Z.', at: '2026-10-09T09:00:00.000Z' } })

it('Needs-you row: a held card has none; the same card not held has one', () => {
  expect(judgeWorkRows([held], () => undefined)).toEqual([])
  expect(judgeWorkRows([card()], () => undefined).map(r => r.id)).toEqual(['judge:c1'])
})

it('Needs-you count, the decision deck and the start-up replay skip it', () => {
  const count = (c: JudgeCard) => needsYouCount({ prompts: [], judgeCards: [c], obligations: [], inbox: {}, lanes: [], now: Date.parse('2026-10-09T10:00:00.000Z') } as never)
  expect(count(held)).toBe(0)
  expect(count(card())).toBe(1)
  expect(deckCards([held], {})).toEqual([])
  expect(deckCards([card()], {}).map(c => c.id)).toEqual(['c1'])
  expect(judgeCardsToReplay([held], [])).toEqual([])
  expect(judgeCardsToReplay([card()], []).map(c => c.id)).toEqual(['c1'])
  expect(judgeAttentionKey(held)).toBe(judgeAttentionKey(card()))
})
