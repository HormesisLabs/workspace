import { useHomeWorkSlot } from '../lib/home-work-slot'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'

// 511 S4: the account badge answers "why this account" in its hover and accessible name (§32.3: what, who, since when).
vi.mock('../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../shared/feature-flags')>()
  return { ...m, FEATURES: { ...m.FEATURES, founderTools: false, accounts: true } }
})

beforeEach(() => { const slot = document.createElement('div'); document.body.appendChild(slot); useHomeWorkSlot.setState({ element: slot }) })
afterEach(() => { useHomeWorkSlot.getState().element?.remove(); useHomeWorkSlot.setState({ element: null }); cleanup(); vi.unstubAllGlobals(); localStorage.clear() })

const now = Date.now()
const agent = (over: Record<string, unknown>) => ({ paneId: 'w1', sessionId: 's', title: 'Worker', state: 'working', group: 'Backend', projectId: 'a', accountLabel: 'Second', ...over })

function badge(a: Record<string, unknown>) {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  render(<HomeActivityMap runs={[]} agents={[a] as any} receipts={[]} query="" now={now} onAgent={vi.fn()} onRun={vi.fn()} />)
  const card = screen.getByRole('button', { name: /Worker · Working/ })
  fireEvent.click(card)
  fireEvent.click(card.querySelector('.home-card-more')!)
  return card.querySelector('.home-card-actions-panel .home-inline-account')!
}

it('a spread worker’s badge says why it is on this account', () => {
  const why = 'spread: 80 % of its 5-hour window left, 0 busy here · Main: 40 % of its 5-hour window left, 3 busy'
  const acct = badge(agent({ accountPlacement: { via: 'spread', why } }))
  expect(acct.textContent).toBe('Second')
  expect(acct.getAttribute('title')).toBe('Account Second\nSpread: 80\u00a0% of its 5-hour window left, 0 busy here · Main: 40\u00a0% of its 5-hour window left, 3 busy')
  expect(acct.getAttribute('aria-label')).toBe('Account Second. Spread: 80\u00a0% of its 5-hour window left, 0 busy here · Main: 40\u00a0% of its 5-hour window left, 3 busy')
})

it('a pane placed by another rule names the rule; one started before 511 says nothing extra', () => {
  expect(badge(agent({ accountPlacement: { via: 'lineage' } })).getAttribute('title')).toBe('Account Second\nSame account as the agent that started it')
  cleanup()
  expect(badge(agent({})).getAttribute('title')).toBe('Account Second')
})
