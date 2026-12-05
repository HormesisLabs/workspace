/** hr-containers (founder.149): one container primitive (Addendum 9) and selected / related / dimmed (Addendum 10), rendered. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { HomeActivityMap } from '../HomeActivityMap'
import { headerLayoutKey } from '../home-layout'
import { CONTAINER_RADIUS } from './selection-states'

const agent = (paneId: string, title: string, group: string, projectId = 'p') => ({ paneId, sessionId: `s-${paneId}`, title, state: 'working', projectId, projectName: projectId === 'p' ? 'Project' : 'Other', group })
const agents = [agent('pm', 'PM', 'Leads'), agent('big', 'Big', 'Leads'), agent('sam', 'Sam', 'Backend'), agent('kip', 'Kip', 'Backend')]
const now = Date.now()
const message = (id: string, from: typeof agents[number], to: typeof agents[number], i = 0) => ({ id, kind: 'message', source: from, target: to, status: 'delivered', text: 'Recorded', at: now - i, updatedAt: now - i })
const props = { agents, runs: [] as never, query: '', now, onAgent: vi.fn(), onRun: vi.fn() }
const svg = () => screen.getByLabelText('Workspace activity map')
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const stub = () => vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })

describe('one container primitive', () => {
  it('draws every project and group as one rounded shape at its level radius, with the header as its first row', () => {
    stub(); render(<HomeActivityMap {...props} receipts={[]} />)
    const rects = [...svg().querySelectorAll('.home-container-boundary[data-container-key]')]
    expect(rects.length).toBeGreaterThan(1)
    for (const r of rects) expect(Number(r.getAttribute('rx'))).toBe(CONTAINER_RADIUS[r.getAttribute('data-level') as 'project' | 'group'])
    // The project now has a separate title line; its move grip remains the last slot of that line.
    for (const h of svg().querySelectorAll('[data-container-header]')) expect((h.querySelector('.home-header-title-line') ?? h).lastElementChild).toHaveClass('home-header-grip')
    expect(svg().querySelector('.home-map-project-header .home-map-chevron')).toBeNull()
  })
})

describe('selected vs related vs everything else (Addendum 10)', () => {
  const receipts = [message('m1', agents[1], agents[0], 0), message('m2', agents[1], agents[0], 1), message('m3', agents[2], agents[0], 2)] as never

  it('selecting a card rings it, marks each related card with a relation icon and a plain sentence, counts related members on containers, and dims the rest', () => {
    stub(); render(<HomeActivityMap {...props} receipts={receipts} />)
    fireEvent.click(screen.getByRole('button', { name: /^PM ·/ }))
    expect(svg().querySelectorAll('.home-selection-ring')).toHaveLength(1)
    // This packed fixture leaves no clearance for the corner mark, so it is tucked inside the ring's corner (424 r2: the
    // tick is drawn at every zoom, never dropped).
    expect(svg().querySelector('.home-selection-mark')?.getAttribute('data-mark')).toBe('tucked')
    const icons = [...svg().querySelectorAll('.home-relation-row-icon')]
    expect(icons.map(i => i.getAttribute('aria-label'))).toEqual(expect.arrayContaining(['Big sent 2 messages to PM', 'Sam sent 1 message to PM']))
    expect(svg().querySelector('[data-related-key*="kip"]')).toBeNull()
    // Containers holding related members show a count, not an outline or an amber strip.
    const backend = svg().querySelector(`foreignObject[data-layout-key='${headerLayoutKey('group', 'p::Backend')}'] .home-related-count`)
    expect(backend).toHaveAttribute('aria-label', '1 member related to the selection')
    expect(svg().querySelectorAll('[data-selection-dim="true"]').length).toBeGreaterThan(0)
    expect(svg().textContent).not.toContain('?')
  })

  it('keeps selection frames below cards but relation glyphs above opaque compact surfaces', () => {
    stub(); render(<HomeActivityMap {...props} receipts={receipts} />)
    fireEvent.click(screen.getByRole('button', { name: /^PM ·/ }))
    const frame = svg().querySelector('.home-selection-frames')!
    const relation = svg().querySelector('.home-relation-row-icon')!
    const cards = [...svg().querySelectorAll('[data-home-agent]')]
    expect(cards.length).toBeGreaterThan(0)
    expect(relation).not.toBeNull()
    expect(relation.closest('.home-map-name')).not.toBeNull()
    expect(cards.some(card => card.contains(relation))).toBe(true)
    for (const card of cards) {
      expect(frame.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      // A puts the glyph in its card's name row, above that card's surface.
      if (card.contains(relation)) expect(card.querySelector('.home-map-name')?.contains(relation)).toBe(true)
    }
  })

  it('a click on empty canvas clears the selection and every related and dimmed state together, without writing layout', () => {
    stub(); render(<HomeActivityMap {...props} receipts={receipts} />)
    fireEvent.click(screen.getByRole('button', { name: /^PM ·/ }))
    const writes = vi.spyOn(localStorage, 'setItem')
    fireEvent.click(svg())
    expect(svg().querySelector('.home-selection-ring')).toBeNull()
    expect(svg().querySelector('.home-relation-row-icon')).toBeNull()
    expect(svg().querySelector('.home-related-count')).toBeNull()
    expect(svg().querySelector('[data-selection-dim="true"]')).toBeNull()
    expect(writes.mock.calls.filter(([k]) => k === 'hw.home.layout.v1')).toHaveLength(0)
  })

  it('a click that lands on a card or header never counts as an empty-canvas click', () => {
    stub(); render(<HomeActivityMap {...props} receipts={receipts} />)
    fireEvent.click(screen.getByRole('button', { name: /^PM ·/ }))
    fireEvent.click(svg().querySelector('.home-map-group-name')!)
    expect(svg().querySelector('.home-selection-ring')).not.toBeNull()
  })
})

describe('§11a addendum: the relation mark is a name-row glyph, never a tile bigger than the chip', () => {
  it('relationGlyphPx: .6 × the object height on screen, floored at 10, capped at 16', async () => {
    const { relationGlyphPx } = await import('./SelectionLayer')
    expect(relationGlyphPx(20)).toBe(12)
    expect(relationGlyphPx(88)).toBe(16)
    expect(relationGlyphPx(12)).toBe(10)
  })
  it('the mark has no tile rect, sits inside the object, and keeps its sentence', () => {
    const receipts = [message('m1', agents[1], agents[0], 0), message('m2', agents[1], agents[0], 1)] as never
    stub(); render(<HomeActivityMap {...props} receipts={receipts} />)
    fireEvent.click(screen.getByRole('button', { name: /^PM ·/ }))
    const icon = svg().querySelector('.home-relation-row-icon')!
    expect(icon.querySelector('rect')).toBeNull()
    expect(icon.querySelector('path')).not.toBeNull()
    expect(Number(icon.getAttribute('width'))).toBeLessThanOrEqual(16)
    expect(icon.getAttribute('aria-label')).toMatch(/sent \d message/)
  })
})
