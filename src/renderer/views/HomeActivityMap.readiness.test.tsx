/** hr-live-2 §2 on the map: `data-readiness` on the canvas, skeleton slots and headers with no counts while agents are
 *  still to arrive, staggered entry in layout order, reverse exit, reduced-motion crossfade. Renderer only. */
import { cleanup, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Domain } from '../../shared/types'
import { useDomainStore } from '../stores/domainStore'
import { HomeActivityMap } from './HomeActivityMap'
import type { HomeAgent } from './home-map-model'

const NOW = 1_800_000_000_000
const domain = (id: string, name: string) => ({ id, name, createdAt: '2026-05-01', parentId: null, icon: null, iconDataUrl: null, colorId: null, isActive: true, trashedAt: null, pinOrder: 0 }) as unknown as Domain
const agent = (i: number, extra: Partial<HomeAgent> = {}): HomeAgent => ({ paneId: `pane-${i}`, sessionId: `pane-${i}`, tabId: `t-${i}`, title: `Agent ${i}`, state: 'working', projectId: 'project', group: i % 2 ? 'Frontend' : 'Backend', ...extra })
const pending = (i: number) => agent(i, { state: 'pending', pending: true })
const props = { runs: [], receipts: [], query: '', now: NOW, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const svg = () => screen.getByLabelText('Workspace activity map')
const tiles = () => [...document.querySelectorAll('g.home-agent-tile[data-home-agent]')]
const slots = () => document.querySelectorAll('g.home-skeleton-slot').length
const header = (title: string) => screen.getByTitle(title).closest('.home-map-group-header')!

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  useDomainStore.setState({ domains: [domain('project', 'BirdBite')] })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useDomainStore.setState({ domains: [] }) })

describe('readiness on the map', () => {
  it('loading: the canvas carries data-readiness, every saved pane is a skeleton slot, no tile and no counts', () => {
    render(<HomeActivityMap {...props} readiness="loading" agents={[1, 2, 3, 4].map(pending)} />)
    expect(svg().getAttribute('data-readiness')).toBe('loading')
    expect(slots()).toBe(4); expect(tiles()).toHaveLength(0)
    for (const g of ['Frontend', 'Backend']) { expect(header(g).getAttribute('data-skeleton')).toBe(''); expect(header(g).getAttribute('data-pending')).toBe('2') }
    // Never a header count of 0 while agents are arriving.
    expect(document.body.textContent).not.toMatch(/\b0 agents\b/)
  })

  // 368 (founder, 8 Oct: "start up could look a bit better"): a restored agent fades in where its skeleton stood — no scale,
  // no stagger (was: a 20 ms staggered scale-in per agent). Only an agent new to the live map pops in, in layout order.
  it('hydrating: arrived agents are tiles that fade in place (quiet, no stagger); their group leaves the skeleton, others keep it', () => {
    const arrived = [agent(1), agent(2)], still = [pending(3), pending(4)]
    const { rerender } = render(<HomeActivityMap {...props} readiness="loading" agents={[1, 2, 3, 4].map(pending)} />)
    rerender(<HomeActivityMap {...props} readiness="hydrating" agents={[...arrived, ...still]} />)
    expect(svg().getAttribute('data-readiness')).toBe('hydrating')
    expect(slots()).toBe(2); expect(tiles()).toHaveLength(2)
    const entering = tiles().map(t => t.querySelector('.home-enter-scale[data-enter]') as HTMLElement | null)
    expect(entering.every(Boolean)).toBe(true)
    const byOrder = tiles().map(t => ({ y: Number(t.getAttribute('data-world-y')), x: Number(t.getAttribute('data-world-x')), delay: parseInt((t.querySelector('.home-enter-scale') as HTMLElement).style.getPropertyValue('--enter-delay')) }))
      .sort((a, b) => a.y - b.y || a.x - b.x)
    expect(byOrder.map(t => t.delay)).toEqual([0, 0])
    expect(entering.map(e => e!.getAttribute('data-enter'))).toEqual(['quiet', 'quiet'])
    for (const g of ['Frontend', 'Backend']) { expect(header(g).hasAttribute('data-skeleton')).toBe(false); expect(header(g).getAttribute('data-pending')).toBe('1') }
    rerender(<HomeActivityMap {...props} readiness="hydrating" agents={[agent(1), pending(2), pending(3), pending(4)]} />)
    expect(header('Frontend').hasAttribute('data-skeleton')).toBe(false); expect(header('Backend').getAttribute('data-skeleton')).toBe('')
  })

  it('live: agents new to the map pop in, staggered in layout order (not quiet)', () => {
    // J4 (an earlier contributor’s 3b04503d6): the clock stands still (useArrivals reads Date.now). Agent 1 must still be inside its 220 ms
    // enter when the others arrive; with a real clock, a render slower than that on a loaded host ended it first.
    vi.spyOn(Date, 'now').mockReturnValue(NOW)
    const { rerender } = render(<HomeActivityMap {...props} readiness="live" agents={[agent(1)]} />)
    rerender(<HomeActivityMap {...props} readiness="live" agents={[agent(1), agent(2), agent(3)]} />)
    const fresh = tiles().map(t => t.querySelector('.home-enter-scale[data-enter]') as HTMLElement | null).filter(Boolean) as HTMLElement[]
    // The first agent is still in its own enter (a batch of one); the two newcomers are one batch, staggered.
    expect(fresh.map(e => e.getAttribute('data-enter'))).toEqual(['', '', ''])
    expect(fresh.map(e => parseInt(e.style.getPropertyValue('--enter-delay'))).sort((a, b) => a - b)).toEqual([0, 0, 20])
  })

  it('live: no slots, no data-pending, and a removed agent leaves a ghost for the exit', () => {
    const all = [1, 2, 3, 4].map(i => agent(i))
    const { rerender } = render(<HomeActivityMap {...props} readiness="live" agents={all} />)
    expect(svg().getAttribute('data-readiness')).toBe('live'); expect(slots()).toBe(0); expect(tiles()).toHaveLength(4)
    expect(document.querySelector('.home-map-group-header[data-pending]')).toBeNull()
    rerender(<HomeActivityMap {...props} readiness="live" agents={all.slice(0, 3)} />)
    expect(tiles()).toHaveLength(3)
    expect(document.querySelectorAll('g.home-leave-ghost')).toHaveLength(1)
  })

  it('a late agent after live enters with the same animation and no delay', () => {
    // 329: the enter window is 220 ms of wall clock (readiness.ts useArrivals); a slow render under a loaded full run closed it
    // before the card was read. The clock is held still, so the test asserts the animation's parameters, not render speed.
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const all = [1, 2].map(i => agent(i))
      const { rerender } = render(<HomeActivityMap {...props} readiness="live" agents={all} />)
      rerender(<HomeActivityMap {...props} readiness="live" agents={[...all, agent(9)]} />)
      const late = tiles().find(t => t.getAttribute('data-layout-key')?.includes('pane-9'))!
      const scale = late.querySelector('.home-enter-scale') as HTMLElement
      expect(scale.hasAttribute('data-enter')).toBe(true); expect(scale.style.getPropertyValue('--enter-delay')).toBe('0ms')
    } finally {
      vi.useRealTimers()
    }
  })

  it('the stylesheet: 220 ms enter/leave keyframes on an inner group about the card centre, 30 % loading skeleton, reduced-motion crossfade only', () => {
    const css = readFileSync(resolve(__dirname, 'home/readiness.css'), 'utf8')
    expect(css).toMatch(/\.home-enter-scale\[data-enter\]\s*\{[^}]*animation:\s*home-agent-enter 220ms/)
    expect(css).toMatch(/animation-delay:\s*var\(--enter-delay/)
    expect(css).toMatch(/\.home-enter-scale\s*\{[^}]*transform-box:\s*fill-box;[^}]*transform-origin:\s*center/)
    expect(css).toMatch(/\.home-leave-ghost \.home-enter-scale\s*\{[^}]*animation:\s*home-agent-leave 220ms/)
    expect(css).toMatch(/svg\[data-readiness='loading'\] \.home-container-boundary[^{]*\{\s*opacity:\s*\.3/)
    expect(css).toMatch(/\[data-skeleton\] \.home-map-group-counts[^{]*\{\s*visibility:\s*hidden/)
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reduced).toMatch(/@keyframes home-agent-enter \{ from \{ opacity: 0; \} to \{ opacity: 1; \} \}/)
    expect(reduced).not.toMatch(/scale\(/)
  })
})
