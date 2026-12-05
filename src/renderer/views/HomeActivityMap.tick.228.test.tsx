/** 228 map-perf: a status tick re-renders only the card it changed. The map is one component; before 228 a poll that changed
 *  one agent re-rendered every card (all 89 on the founder layout). Card elements are now cached on a signature
 *  (home/card-cache.ts); in tests every cache hit is also rebuilt and compared, so these renders check the signature too. */
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Domain } from '../../shared/types'
import { useDomainStore } from '../stores/domainStore'
import type { HomeAgent } from './home-map-model'
import { ENTER_MS, STAGGER_MS } from './home/readiness'

const renders: string[] = []
vi.mock('./home/LodAgent', async importOriginal => {
  const m = await importOriginal<typeof import('./home/LodAgent')>()
  // Counts every render of a card's LodAgent (called as a function inside this wrapper, so its hooks are this component's).
  const Counted = (p: Parameters<typeof m.LodAgent>[0]) => { renders.push(p.title); return m.LodAgent(p) }
  return { ...m, LodAgent: Counted }
})
const { HomeActivityMap } = await import('./HomeActivityMap')

const NOW = 1_800_000_000_000
const domain = (id: string, name: string) => ({ id, name, createdAt: '2026-05-01', parentId: null, icon: null, iconDataUrl: null, colorId: null, isActive: true, trashedAt: null, pinOrder: 0 }) as unknown as Domain
const agent = (i: number, group: string, state = 'idle'): HomeAgent => ({ paneId: `pane-${i}`, sessionId: `pane-${i}`, tabId: `t-${i}`, title: `Agent ${i}`, state, projectId: 'project', projectName: 'HormesisWorkspace', group, lastOutputAt: NOW - i * 60_000 }) as HomeAgent
const FLEET = 12
const fleet = (changed?: { i: number; state: string }) => [...Array(FLEET)].map((_, k) => k + 1).map(i => agent(i, i <= 6 ? 'Backend' : 'Testing', changed?.i === i ? changed.state : i % 5 === 0 ? 'working' : 'idle'))
const props = { runs: [], receipts: [], query: '', now: NOW, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const tile = (i: number) => document.querySelector(`g.home-agent-tile[aria-label^="Agent ${i} "]`)

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  useDomainStore.setState({ domains: [domain('project', 'HormesisWorkspace')] })
  renders.length = 0
})
afterEach(() => { vi.useRealTimers(); cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useDomainStore.setState({ domains: [] }) })

describe('228: a status tick re-renders only the affected card', () => {
  // The whole describe runs on a pinned clock (Date only; timers stay real). A card mid-entrance is drawn uncached, and the
  // entrance is read from Date.now(): the last of the fleet ends (FLEET − 1) × STAGGER_MS + ENTER_MS after the first render
  // (440 ms). A real 400 ms wait did not always cover that, and a card still entering on the measured render counted as a
  // rebuild ('Agent 12' under load). Now every entrance has ended by the clock before anything is measured.
  const ENTRANCE_END_MS = (FLEET - 1) * STAGGER_MS + ENTER_MS
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }) })
  const settle = async () => {
    vi.setSystemTime(Date.now() + ENTRANCE_END_MS + 1)
    await act(async () => { await new Promise(r => setTimeout(r, 50)) }) // effects and real timers of the first render
  }
  // What the measurement rests on: no card is still entering (an entering card is never the cached element).
  const settled = () => expect(document.querySelectorAll('g.home-agent-tile [data-enter]').length).toBe(0)
  it('one agent idle → working: its card re-renders, and no other card does', async () => {
    const view = render(<HomeActivityMap {...props} agents={fleet()} />)
    await settle(); view.rerender(<HomeActivityMap {...props} agents={fleet()} />)
    expect(tile(3)?.getAttribute('data-work')).toBe('idle')
    expect(document.querySelectorAll('g.home-agent-tile').length).toBe(FLEET)
    settled(); renders.length = 0
    // A poll with the change: a fresh array of fresh row objects, as main's agentPanes reply is.
    view.rerender(<HomeActivityMap {...props} agents={fleet({ i: 3, state: 'working' })} />)
    expect(tile(3)?.getAttribute('data-work')).toBe('working')
    expect(renders).toEqual(['Agent 3'])
  })
  it('a poll that changes nothing re-renders no card', async () => {
    const view = render(<HomeActivityMap {...props} agents={fleet()} />)
    await settle(); view.rerender(<HomeActivityMap {...props} agents={fleet()} />)
    settled(); renders.length = 0
    view.rerender(<HomeActivityMap {...props} agents={fleet()} />)
    expect(Date.now()).toBe(NOW + ENTRANCE_END_MS + 1) // the clock did not move between the two polls
    expect(renders).toEqual([])
  })
  it('a poll that only advances the clock: each card whose "since" changed is rebuilt with it (nothing stale)', async () => {
    const view = render(<HomeActivityMap {...props} agents={fleet()} />)
    await settle(); view.rerender(<HomeActivityMap {...props} agents={fleet()} />)
    const since = () => tile(4)?.querySelector('.home-tile-since')?.textContent
    const before = since()
    expect(before).toBeTruthy()
    view.rerender(<HomeActivityMap {...props} now={NOW + 3 * 3_600_000} agents={fleet()} />)
    expect(since()).not.toBe(before)
  })
  it('pan frames (middle-button drag) re-render no card: the camera moves, the cards are the same elements', async () => {
    const view = render(<HomeActivityMap {...props} agents={fleet()} />)
    await settle(); view.rerender(<HomeActivityMap {...props} agents={fleet()} />)
    settled()
    const svg = document.querySelector('svg[aria-label="Workspace activity map"]')!, vb = svg.getAttribute('viewBox')
    fireEvent.pointerDown(svg, { pointerId: 1, button: 1, clientX: 300, clientY: 300 })
    fireEvent.pointerMove(svg, { pointerId: 1, clientX: 290, clientY: 296 })
    // The press sets the grab cursor on every card (one rebuild each, once per gesture); the frames after it rebuild none.
    renders.length = 0
    for (let i = 2; i <= 9; i++) fireEvent.pointerMove(svg, { pointerId: 1, clientX: 300 - i * 12, clientY: 300 - i * 5 })
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
    expect(svg.getAttribute('viewBox')).not.toBe(vb)
    expect(renders).toEqual([])
    fireEvent.pointerUp(svg, { pointerId: 1 })
  })
  it('the next tick still reaches the card (the cache follows the data, both ways)', async () => {
    const view = render(<HomeActivityMap {...props} agents={fleet()} />)
    await settle()
    view.rerender(<HomeActivityMap {...props} agents={fleet({ i: 3, state: 'working' })} />)
    view.rerender(<HomeActivityMap {...props} agents={fleet({ i: 3, state: 'idle' })} />)
    expect(tile(3)?.getAttribute('data-work')).toBe('idle')
    // A changed card pulses for 8 s and draws on every render meanwhile (not cached mid-animation); let it end.
    vi.setSystemTime(Date.now() + 9000)
    view.rerender(<HomeActivityMap {...props} agents={fleet({ i: 3, state: 'idle' })} />)
    renders.length = 0
    view.rerender(<HomeActivityMap {...props} agents={fleet({ i: 7, state: 'working' })} />)
    expect(tile(7)?.getAttribute('data-work')).toBe('working')
    expect(renders).toEqual(['Agent 7'])
  })
})
