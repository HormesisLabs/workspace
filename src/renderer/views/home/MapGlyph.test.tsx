/** hr-live-2 §8 (founder.151): the surfaces badge's window glyph was drawn at ~1,500 world units — an inner <svg>
 *  inside the map with no width/height attributes takes 100 % of the map's viewport (its Tailwind size classes
 *  are HTML sizing). Every glyph inside the map goes through MapGlyph, which writes the attributes; this test
 *  renders the founder layout with surfaces on every lead and checks every inner <svg> under the map root. */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from '../home-layout'
import { captured140 } from '../home-captured-140.data'
import { NOW } from '../home-layout-invariants.fixtures'
import { __setSurfaceCountsForTest } from '../../components/surfaces/SurfacesHost'
import { SurfaceIcon } from '../../components/shared/Icons'
import { MAP_GLYPH_MAX, MapGlyph } from './MapGlyph'

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); __setSurfaceCountsForTest(null) })

const svg = () => screen.getByLabelText('Workspace activity map')

function mountFounder(zoom: number) {
  const layout = readLayout(JSON.stringify(captured140.layout)); layout.viewport = { x: 0, y: 0, zoom }
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(layout))
  localStorage.setItem('home-collapsed-groups', JSON.stringify(captured140.collapsedGroups))
  localStorage.setItem('home-expanded-agent-groups', JSON.stringify(captured140.expandedGroups))
  const agents = structuredClone(captured140.agents).map(a => a.group === 'Lead' ? { ...a, state: 'working' } : a)
  const total: Record<string, number> = {}, unseen: Record<string, number> = {}
  for (const a of agents) if (a.paneId) { total[a.paneId] = a.group === 'Lead' ? 3 : 1; unseen[a.paneId] = a.group === 'Lead' ? 2 : 0 }
  __setSurfaceCountsForTest({ total, unseen })
  return render(<HomeActivityMap runs={[]} agents={agents as never} receipts={[]} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
}

describe('map glyphs are sized by attribute', () => {
  it.each([[0.5], [1], [2]])('at zoom %s every inner <svg> under the map root has width/height ≤ MAP_GLYPH_MAX and sits in a badge or tile', zoom => {
    mountFounder(zoom)
    const glyphs = [...svg().querySelectorAll('svg')].filter(g => !g.closest('foreignObject'))
    expect(glyphs.length, 'surfaces badges drew their glyph').toBeGreaterThan(0)
    for (const g of glyphs) {
      const w = Number(g.getAttribute('width')), h = Number(g.getAttribute('height'))
      expect(Number.isFinite(w) && w > 0 && w <= MAP_GLYPH_MAX, `<svg class="${g.getAttribute('class')}"> width attribute ${g.getAttribute('width')}`).toBe(true)
      expect(Number.isFinite(h) && h > 0 && h <= MAP_GLYPH_MAX, `<svg class="${g.getAttribute('class')}"> height attribute ${g.getAttribute('height')}`).toBe(true)
      expect(g.hasAttribute('data-map-glyph'), 'went through MapGlyph').toBe(true)
      expect(g.closest('.home-surfaces-badge, .home-agent-tile, .home-human-badge, .home-work-badge'), 'owned by a badge or tile').not.toBeNull()
    }
  })
  it('MapGlyph clamps a runaway size and always writes both attributes', () => {
    render(<svg><MapGlyph icon={SurfaceIcon} size={4096} x={1} y={2} /><MapGlyph icon={SurfaceIcon} /></svg>)
    const [big, plain] = [...document.querySelectorAll('svg svg')]
    expect(big.getAttribute('width')).toBe(String(MAP_GLYPH_MAX)); expect(big.getAttribute('height')).toBe(String(MAP_GLYPH_MAX))
    expect(big.getAttribute('x')).toBe('1'); expect(big.getAttribute('y')).toBe('2')
    expect(plain.getAttribute('width')).toBe('12'); expect(plain.getAttribute('height')).toBe('12')
  })
})
