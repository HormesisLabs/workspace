import { cloneElement } from 'react'
/** 334 (founder, 5 Oct: "the graph and the whole Workspace freeze", mostly when he switches to another agent). Budgets for
 *  the map at fleet scale (400 agents here; the founder had 772 panes), on the real HomeActivityMap.
 *
 *  Measured cause (tmp/next191/334-perf/PROFILE.md): on release269 one card click (select + dock) rebuilt EVERY card on the
 *  map, because the card cache's signature held the selection's attributes (muted / related / multiselected); the work
 *  model (agentWaits: a linear pane resolution and a regex per hand-off) was re-derived on every render; and every card was
 *  a DOM subtree, wherever the camera was. These are counted, not timed: a count fails for the right reason on any host,
 *  where a millisecond budget under the build's load would not. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY } from '../home-layout'
import { captured140 } from '../home-captured-140.data'
import { NOW } from '../home-layout-invariants.fixtures'
import { cardCacheStats } from './card-cache'
import * as humanActions from './human-actions'
import { CULL_MIN_CARDS } from './viewport-cull'

vi.mock('./human-actions', async (original) => {
  const m = await original<typeof import('./human-actions')>()
  return { ...m, agentWaits: vi.fn(m.agentWaits) }
})

// Independent observation at React's actual LodAgent render boundary, outside cache bookkeeping.
const rendered = vi.hoisted(() => new Map<string, number>())
vi.mock('./LodAgent', async original => {
  const m = await original<typeof import('./LodAgent')>()
  return { ...m, LodAgent: (props: Parameters<typeof m.LodAgent>[0]) => {
    rendered.set(props.id, (rendered.get(props.id) ?? 0) + 1)
    return m.LodAgent(props)
  } }
})
const FLEET = 400

/** The captured founder fleet cloned to FLEET agents (own panes, same projects and groups), and a lead that has messaged
 *  five of its project's agents, so a selection has related neighbours. */
function fleet() {
  const base = structuredClone(captured140.agents)
  const agents = Array.from({ length: FLEET }, (_, i) => {
    const a = base[i % base.length], n = Math.floor(i / base.length)
    return n === 0 ? { ...a, lastOutputAt: NOW - 20_000 - i * 61_000 } : { ...a, paneId: `${a.paneId}-c${n}`, sessionId: `${a.sessionId}-c${n}`, tabId: `${a.tabId}-c${n}`, title: `${a.title} ${n}`, displayName: a.displayName ? `${a.displayName} ${n}` : undefined, group: a.group === 'Lead' ? 'Clones' : a.group, lastOutputAt: NOW - 20_000 - i * 61_000 }
  })
  const lead = agents.find(a => a.group === 'Lead')!, mates = agents.filter(a => a.projectId === lead.projectId && a !== lead).slice(0, 5)
  const receipts = mates.map((m, i) => ({ id: `m${i}`, kind: 'message', status: 'delivered', source: lead, target: m, text: 'Please review docs/REPORT.md', at: NOW - (i + 2) * 30_000, updatedAt: NOW - (i + 2) * 30_000 }))
  return { agents, receipts }
}

describe('334 · the map at fleet scale (400 agents)', () => {
  beforeEach(() => {
    localStorage.clear()
    // A fresh layout at 100 %, camera at the origin: the map is far larger than the 1600×1000 surface.
    localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ version: 1, positions: {}, viewport: { x: 0, y: 0, zoom: 1 } }))
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    vi.stubGlobal('workspace', {})
    // The map's surface is measured (as in the app): 1600 × 1000.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 1600, bottom: 1000, width: 1600, height: 1000, toJSON() {} } as DOMRect)
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

  let settle: () => void
  const mount = () => {
    const { agents, receipts } = fleet()
    const element = <HomeActivityMap runs={[]} agents={agents as never} receipts={receipts as never} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />
    const root=render(element); settle=()=>root.rerender(cloneElement(element,{recent:{}}))
    return screen.getByLabelText('Workspace activity map')
  }
  const tiles = (map: Element) => [...map.querySelectorAll<SVGGElement>('g.home-agent-tile')].filter(t => t.getAttribute('data-hittable') !== 'false')
  /** The drawn cards whose body shows a relation to the selection (CardRelation: the relation mark and its sentence, in the
   *  card's signature as `relations`, HomeActivityMap.tsx:2381). A switch changes theirs by design, so each is a body the budget
   *  allows on top of the 3 (the card left, the card taken, one spare).
   *  Measured (T-C1R4XM, 5 Dec): A2 r3 (f0398624d) fits Arrange's slots to the room, so the first frame here now holds the lead's
   *  project (147 cards drawn, 12 slots paging; 110 drawn before). Selecting there re-draws the relation mark on the lead's 4 drawn
   *  mates: 5 bodies rebuilt (6 renders) where the budget said 3, every extra one a related card. Cost, jsdom + React dev build at
   *  400 agents: the switch that rebuilt those 4 took 33.9 ms of React render, switches that rebuilt none 24.6 to 29.2 ms (a slower mode, about 400 ms, comes with or without rebuilds, on the parent too); the four
   *  elements built in 0.2 to 11 ms. The 334 failure this guards (every drawn card rebuilt) stays far over 3 + related. */
  const relatedKeys = (map: Element) => new Set([...map.querySelectorAll('g.home-agent-tile')].filter(t => t.querySelector('.home-card-relation-slot[data-related-key]')).map(t => t.getAttribute('data-layout-key')))

  it('only the cards near the camera are elements: well under the fleet, never none', { timeout: 120_000 }, () => {
    expect(FLEET).toBeGreaterThan(CULL_MIN_CARDS)
    const map = mount()
    const drawn = map.querySelectorAll('g.home-agent-tile').length
    expect(drawn, 'cards drawn at 100 % with the camera at the origin').toBeGreaterThan(0)
    expect(drawn, `cards drawn of ${FLEET}`).toBeLessThanOrEqual(FLEET / 2)
  })

  it('a switch (a card click) rebuilds at most 3 card bodies and never re-derives the work model', { timeout: 120_000 }, () => {
    // Timers the mount arms (packet and hold expiries) must not land inside a click: they re-render for their own reasons.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'] })
    try {
      vi.setSystemTime(NOW)
      const map = mount()
      vi.setSystemTime(NOW + 30000)
      act(() => { vi.runOnlyPendingTimers() }); act(() => { vi.runOnlyPendingTimers() })
      act(() => { settle() }); act(() => { settle() })
      const shown = tiles(map)
      expect(shown.length).toBeGreaterThan(6)
      const waits = vi.mocked(humanActions.agentWaits)
      // Three switches in a row: A, then B, then C (each also un-selects the previous card).
      for (const tile of [shown[0], shown[3], shown[6]]) {
        const key = tile.getAttribute('data-layout-key')
        const priorIds = new Set(tiles(map).map(t => JSON.parse(t.getAttribute('data-layout-key')!.slice(5))[1] as string)); rendered.clear(); cardCacheStats.rebuilt = 0; waits.mockClear()
        const relatedBefore = relatedKeys(map)
        act(() => { fireEvent.click(tile) })
        const related = new Set([...relatedBefore, ...relatedKeys(map)])
        expect(map.querySelector(`g.home-agent-tile[data-layout-key='${key}']`)?.getAttribute('data-selected'), `${key} selected`).toBe('true')
        expect(waits, 'agentWaits calls during the switch').not.toHaveBeenCalled()
        const repeatRenders = [...rendered].filter(([id]) => priorIds.has(id)); console.log('independent actual renders', { key, examples: repeatRenders.slice(0,3), actual: repeatRenders.reduce((sum,[,n])=>sum+n,0), built: cardCacheStats.built, counted: cardCacheStats.rebuilt }); expect(repeatRenders.reduce((sum, [,n])=>sum+n,0), `actual previously drawn card renders (${related.size} cards related before or after)`).toBeLessThanOrEqual(3 + related.size)
      }
    } finally { vi.useRealTimers() }
  })

  it('a selection still mutes, relates and marks cards (the outer element carries it)', { timeout: 120_000 }, () => {
    const map = mount()
    const shown = tiles(map)
    act(() => { fireEvent.click(shown[0]) })
    const others = tiles(map).filter(t => t.getAttribute('data-selected') !== 'true')
    expect(others.some(t => t.getAttribute('data-muted') === 'true'), 'some unrelated card is muted').toBe(true)
    act(() => { fireEvent.keyDown(map, { key: 'Escape' }) })
    expect(tiles(map).every(t => t.getAttribute('data-muted') !== 'true'), 'nothing muted once the selection is cleared').toBe(true)
  })
})
