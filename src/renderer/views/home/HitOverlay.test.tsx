/** BRIEF §6 "what you see is what you click" (founder, 16 Sep). The `?hit` overlay lists every pointer-taking rect
 *  from the geometry the paint uses. On the captured-140 fixture at Near / Mid / Far (and with every group shrunk, so
 *  the resize squeeze is on): no hittable rect without a painted element behind it, no two hittable rects overlap
 *  except parent/child nesting, and every member the model draws nothing for is non-hittable in the DOM. */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from '../home-layout'
import { captured140 } from '../home-captured-140.data'
import { NOW } from '../home-layout-invariants.fixtures'
import { hitConflicts, type HitRect } from './hit-model'
import { withoutReactOwnerStacksInThisFile } from '../../lib/react-owner-stacks.testutil'
// The map's DEV-only owner stacks were most of these tests' time (src/renderer/lib/react-owner-stacks.testutil.ts).
withoutReactOwnerStacksInThisFile()

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  window.history.replaceState({}, '', '/?fixture&hit')
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState({}, '', '/') })

const num = (e: Element, a: string) => Number(e.getAttribute(a))

function mount(zoom: number, shrink = 0, farStyle: 'neutral' | 'mock' = 'neutral', expandAll = false) {
  const layout = readLayout(JSON.stringify(captured140.layout)); layout.viewport = { x: 0, y: 0, zoom }
  localStorage.setItem('hw.home.lod.far-style', farStyle)
  localStorage.setItem('home-collapsed-groups', JSON.stringify(expandAll ? [] : captured140.collapsedGroups))
  localStorage.setItem('home-expanded-agent-groups', JSON.stringify(captured140.expandedGroups))
  const agents = structuredClone(captured140.agents).map(a => a.group === 'Lead' ? { ...a, state: 'working' } : a)
  const show = () => render(<HomeActivityMap runs={[]} agents={agents as never} receipts={[]} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
  if (shrink) {
    // Every expanded group saved at `shrink` of its natural size (read from a first render): the 141 resize squeeze
    // compresses members at Near; below Near hr-lod steps them down its ladder and folds what doesn't fit into a count.
    localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(layout))
    const first = show()
    const sizes = { ...(layout.sizes ?? {}) }, fit = { ...(layout.fit ?? {}) }
    for (const grip of document.querySelectorAll<SVGGElement>('.home-container-grip[data-container-kind="group"]')) {
      sizes[grip.getAttribute('data-size-key')!] = { width: Math.round(Number(grip.getAttribute('data-width')) * shrink), height: Math.round(Number(grip.getAttribute('data-height')) * shrink) }
      fit[grip.getAttribute('data-layout-key')!] = 'content-to-container'
    }
    first.unmount()
    layout.sizes = sizes; layout.fit = fit
  }
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(layout))
  return show()
}

const overlayRects = (): HitRect[] => [...document.querySelectorAll<SVGRectElement>('[data-home-hit-overlay] [data-hit-rect]')].map(r => ({
  key: r.getAttribute('data-hit-key')!, kind: r.getAttribute('data-hit-kind') as HitRect['kind'], parent: r.getAttribute('data-hit-parent') ?? undefined,
  painted: r.getAttribute('data-hit-painted') === 'true', label: r.querySelector('title')?.textContent ?? undefined,
  rect: { left: num(r, 'x'), top: num(r, 'y'), right: num(r, 'x') + num(r, 'width'), bottom: num(r, 'y') + num(r, 'height') },
}))

describe.each([
  [1, 'Near', 0, 'neutral', false], [0.6, 'Mid', 0, 'neutral', false], [0.3, 'Far', 0, 'neutral', false],
  [1, 'Near · every group open (83 members)', 0, 'neutral', true], [0.6, 'Mid · every group open', 0, 'neutral', true], [0.3, 'Far · every group open', 0, 'neutral', true],
  [0.3, 'Far · mock style, every group open (idle mass)', 0, 'mock', true], [0.15, 'Overview · mock style, every group open', 0, 'mock', true],
  [1, 'Near · groups at 55 % (squeeze)', .55, 'neutral', true], [0.6, 'Mid · groups at 55 %', .55, 'neutral', true], [0.6, 'Mid · groups at 25 % (fold into count)', .25, 'neutral', true], [0.3, 'Far · groups at 25 %', .25, 'neutral', true],
] as const)('hit rects at zoom %s (%s)', (zoom, _label, shrink, farStyle, expandAll) => {
  it('every hittable rect is painted, hittable rects never overlap except parent/child, unpainted members take no pointer', () => {
    mount(zoom, shrink, farStyle, expandAll)
    screen.getByLabelText('Workspace activity map')
    const rects = overlayRects()
    expect(rects.length, 'the ?hit overlay lists the hit rects').toBeGreaterThan(10)
    const members = rects.filter(r => r.kind === 'member')
    expect(members.length).toBeGreaterThan(5)
    // Every member on the map has a hit rect, and each DOM tile agrees with the model about being hittable.
    for (const tile of document.querySelectorAll<SVGGElement>('.home-agent-tile')) {
      const key = tile.getAttribute('data-layout-key')!, r = members.find(m => m.key === key)
      expect(r, `hit rect for ${key}`).toBeDefined()
      expect(tile.getAttribute('data-hittable'), `${key} hittable flag`).toBe(String(r!.painted))
      if (!r!.painted) expect(tile.getAttribute('pointer-events'), `${key} draws nothing here, so it must not take a pointer`).toBe('none')
      else expect(tile.getAttribute('pointer-events')).not.toBe('none')
      // Painted ⇔ something of the tile is shown: a card, a small rep, or (at Near) the compression pill.
      const shown = tile.querySelector('.home-lod-card[data-shown="true"], .home-lod-rep[data-shown="true"]:not(:empty)')
      if (r!.painted) expect(shown, `${key} is hittable so it must draw a rep`).not.toBeNull()
    }
    // A member's rect is its group's (or run's) child; a header's is its container's.
    for (const r of rects.filter(r => r.kind !== 'container' || r.parent)) if (r.kind === 'member') expect(r.parent, `${r.key} has a container`).toBeTruthy()
    const { overlaps } = hitConflicts(rects)
    // L2 (founder decision, 17 Sep: keep the importance sizes, draw at the anchor): an EMPHASISED card — drawn larger than
    // its own slot — may overhang a neighbour or its container's edge. It is drawn after (on top of) what it overhangs, so
    // it takes the pointer. It never overlaps a header. Everything else keeps the rule.
    const tileOf = (key: string) => document.querySelector<SVGGElement>(`.home-agent-tile[data-layout-key='${CSS.escape(key)}']`)
    const emphasised = (r: HitRect) => { const g = tileOf(r.key)?.querySelector('.home-lod-card[data-shown="true"] > g'); return r.kind === 'member' && Number(/translate\(0 (-?[\d.]+)\)/.exec(g?.getAttribute('transform') ?? '')?.[1] ?? 0) > 0 }
    const order = [...document.querySelectorAll('.home-agent-tile[data-layout-key]')].map(e => e.getAttribute('data-layout-key'))
    const onTop = (top: HitRect, under: HitRect) => under.kind !== 'member' || order.indexOf(top.key) > order.indexOf(under.key)
    // 368: a project's persistent resize corner (its last 12 px, in the grips layer) is drawn above the edge bands of that
    // project's own groups and takes the pointer there, as a selected container's handles do.
    const corner = (h: HitRect, under: HitRect) => h.kind === 'handle' && h.key.endsWith('#corner') && under.kind === 'container' && under.parent === h.parent
    const allowed = ([a, b]: [HitRect, HitRect]) => a.kind !== 'group-header' && a.kind !== 'project-header' && b.kind !== 'group-header' && b.kind !== 'project-header'
      && ((emphasised(a) && onTop(a, b)) || (emphasised(b) && onTop(b, a))) || corner(a, b) || corner(b, a)
    expect(overlaps.filter(o => !allowed(o)).map(([a, b]) => `${a.kind} ${a.label ?? a.key} × ${b.kind} ${b.label ?? b.key}`), 'no two hittable rects overlap (parent/child and emphasised overhang on top excepted)').toEqual([])
  })
})

it('the overlay is off without ?hit', () => {
  window.history.replaceState({}, '', '/?fixture')
  mount(1)
  expect(document.querySelector('[data-home-hit-overlay]')).toBeNull()
})
