import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useHomeWorkSlot } from '../../lib/home-work-slot'
import { HomeActivityMap } from '../HomeActivityMap'
import { contentBox } from '../home-traffic'
import type { HomeMapNode } from '../home-map-model'
import { CARD_BASE_H, CARD_VARIANT_H, cardVariantH } from './card-width'

/**
 * K13 (PM, 25 Sep; Kip C., RED-208 Z2 / Z3): class order is measured by card HEIGHT, and one role is one height.
 * Founder on judge 9d896b35: "… and agents is too big".
 * Measured on release208 (live-1215, z 1): leads painted 136 or 108 world px, every worker 120, so a lead could be drawn
 * SHORTER than every worker. The painted height was the class box + `detailHeight`, the inline-summary reserve,
 * min(32, free room below the card on the saved layout): a neighbour's fact, not the card's.
 */
beforeEach(() => { const slot = document.createElement('div'); document.body.appendChild(slot); useHomeWorkSlot.setState({ element: slot }) })
afterEach(() => { useHomeWorkSlot.getState().element?.remove(); useHomeWorkSlot.setState({ element: null }); cleanup(); vi.unstubAllGlobals(); localStorage.clear() })

/** Every painted agent card on the real map: its surface rect height and the world height it reports. */
function paintedCards() {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const lead = { paneId: 'lead', sessionId: 's0', tabId: 't', title: 'Orchestrator', state: 'idle', group: 'Lead', projectId: 'a' }
  const workers = ['Alpha worker', 'Beta worker', 'Gamma worker'].map((title, i) => ({ paneId: `w${i}`, sessionId: `s${i + 1}`, tabId: 't', title, state: i ? 'idle' : 'working', group: 'Workers', projectId: 'a' }))
  render(<HomeActivityMap runs={[]} agents={[lead, ...workers] as any} receipts={[]} query="" now={Date.now()} onAgent={vi.fn()} onRun={vi.fn()} />)
  const svg = screen.getByLabelText('Workspace activity map')
  return [...svg.querySelectorAll<SVGGElement>('[data-home-agent]')].map(g => ({
    lead: /Orchestrator/.test(g.getAttribute('aria-label') ?? g.textContent ?? ''),
    working: g.getAttribute('data-work') === 'working',
    surface: +g.querySelector('.home-map-halo.home-worker-surface')!.getAttribute('height')!,
    world: +g.getAttribute('data-world-h')!,
  }))
}

describe('209 · one height per role, leads taller than workers (K13)', () => {
  // 281 (founder-approved card system): the paint is the card's VARIANT height — lead 104, Active 88, Quiet 64 — inside its class
  // slot. Still never a neighbour's fact: the reserve below a card is not part of it.
  it('every card is painted at its variant height, whatever room its neighbours left below it (Z3)', () => {
    const cards = paintedCards()
    expect(cards.filter(c => c.lead)).toHaveLength(1)
    expect(cards.filter(c => !c.lead)).toHaveLength(3)
    for (const c of cards) {
      expect(c.surface).toBe(c.lead ? cardVariantH('lead') : c.working ? CARD_VARIANT_H.active : CARD_VARIANT_H.quiet)
      expect(c.surface).toBeLessThanOrEqual(c.lead ? CARD_BASE_H.lead : CARD_BASE_H.worker)
      expect(c.world).toBe(c.surface)
    }
  })
  it('471: the bare lead follows its rows, and every card is smaller than release208 painted it', () => {
    const cards = paintedCards(), lead = cards.find(c => c.lead)!.surface, workers = cards.filter(c => !c.lead).map(c => c.surface)
    expect(lead).toBe(84)
    expect(lead).toBeLessThan(136)
    expect(Math.max(...workers)).toBeLessThan(120)
  })
  it('209 r2: the slot a card takes in pack and hug (contentBox) is its class box; the reserve below it is not part of it', () => {
    for (const lead of [true, false]) for (const d of [0, 4, 17, 32]) {
      const b = contentBox({ id: 'a', kind: 'agent', x: 500, y: 300, title: 'Agent', leadership: lead || undefined, detailHeight: d } as unknown as HomeMapNode)
      expect(b.bottom - b.top).toBe(lead ? CARD_BASE_H.lead : CARD_BASE_H.worker)
    }
  })

})
