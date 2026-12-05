import { afterEach, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { JudgeCard } from '../../../shared/judge'
import { judgeDeliveryLabel, judgeOutcomeLabel } from '../../components/judge/judge-model'
import { judgeWorkRows } from '../home-work-model'
import { __resetFeedForTest, judgeFeedItem, pushFeed } from './event-stream'
import { EventFeed } from './EventFeed'

const now = Date.now()
const card = (extra: Partial<JudgeCard> = {}): JudgeCard => ({
  id: 'withdrawn', title: 'Allow Martin B. to run curl?', state: 'expired', decision: null,
  createdAt: new Date(now - 1000).toISOString(), provenance: { agentName: 'Martin B.', paneId: 'martin' },
  delivery: { state: 'none' }, audit: [{ event: 'expired', at: new Date(now).toISOString(), detail: 'withdrawn: interrupted by the relaunch' }],
  ...extra,
} as JudgeCard)
afterEach(() => { cleanup(); __resetFeedForTest() })

it('QA-34: the actual ticker renders withdrawal and reason, without a human or approval mark', () => {
  const item = judgeFeedItem(card(), 'pending', now)!
  expect(item.who).toBeUndefined()
  expect(item.icon).not.toBe('passed')
  pushFeed([item], now)
  render(<EventFeed now={now} onJump={() => {}} />)
  const log = screen.getByRole('log')
  expect(log.textContent).toContain('Withdrawn · interrupted by the relaunch')
  expect(log.textContent).not.toMatch(/you|✓/)
  expect(judgeFeedItem(card(), 'expired', now)).toBeNull()
})

it('QA-34: history names withdrawal, has no reply pending, and Work removes the request', () => {
  expect(judgeOutcomeLabel(card())).toBe('Withdrawn · interrupted by the relaunch')
  expect(judgeDeliveryLabel(card())).toBeNull()
  expect(judgeWorkRows([card()], () => undefined)).toEqual([])
})

it.each(['expired', 'superseded'] as const)('automatic %s is not a human approval', state => {
  const c = card({ state, audit: [] })
  const item = judgeFeedItem(c, 'pending', now)!
  expect(item.who).toBeUndefined()
  expect(item.icon).not.toBe('passed')
  expect(item.what).toContain(state === 'expired' ? 'Expired' : 'Superseded')
  expect(judgeOutcomeLabel(c)).toBe(state === 'expired' ? 'Expired' : 'Superseded')
})
