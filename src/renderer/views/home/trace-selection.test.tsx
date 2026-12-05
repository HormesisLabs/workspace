/** pcb-routing r2 (founder on 170: "selected traces are too white/loud"): on the founder's real layout, selecting the lead
 *  keeps every trace's own colour and dash (no inline stroke, no white), marks its traces picked (+1 px, 35 % same-colour
 *  glow through the user-space filter), dims the rest to 40 %, and the emphasis still reads at Far without white:
 *  contrast of picked vs dimmed ≥ 1.6 for every trace colour the map uses, in both themes. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from '../home-layout'
import { captured140 } from '../home-captured-140.data'
import { NOW } from '../home-layout-invariants.fixtures'
import { TRACE_DIM, TRACE_GLOW } from './trace-routing'

beforeEach(() => { localStorage.clear(); vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null) })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const svg = () => screen.getByLabelText('Workspace activity map')

function mount(zoom: number) {
  const layout = readLayout(JSON.stringify(captured140.layout)); layout.viewport = { x: 0, y: 0, zoom }
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(layout))
  localStorage.setItem('home-collapsed-groups', JSON.stringify(captured140.collapsedGroups))
  localStorage.setItem('home-expanded-agent-groups', JSON.stringify(captured140.expandedGroups))
  const agents = structuredClone(captured140.agents).map(a => a.group === 'Lead' ? { ...a, state: 'working' } : a)
  const lead = agents.find(a => a.group === 'Lead')!, mates = agents.filter(a => a.projectId === lead.projectId && a !== lead)
  const receipts = mates.map((m, i) => ({ id: `d${i}`, kind: 'delegation', status: 'delivered', source: lead, target: m, text: 'd', at: NOW - (i + 1) * 60_000, updatedAt: NOW - (i + 1) * 60_000, truncated: false }))
  render(<HomeActivityMap runs={[]} agents={agents as never} receipts={receipts as never} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
}
const leadTile = () => [...svg().querySelectorAll<SVGGElement>('g.home-agent-tile')].find(t => t.getAttribute('data-role') === 'lead')!

describe('pcb-routing r2: selection keeps colour', () => {
  for (const zoom of [1, 0.3]) it(`z${zoom}: picked traces keep their colour and dash, glow through the filter; the rest dim to 40 %`, () => {
    mount(zoom)
    const inlineStrokes = () => [...svg().querySelectorAll<SVGPathElement>('.home-map-traces path.home-map-link')].map(p => p.style.stroke).filter(Boolean)
    const dashes = () => [...svg().querySelectorAll<SVGPathElement>('.home-map-traces path.home-map-link')].map(p => `${p.getAttribute('stroke-dasharray')}|${p.style.strokeDasharray}`)
    const before = dashes()
    fireEvent.click(leadTile())
    const layer = svg().querySelector('.home-map-traces')!
    expect(layer.getAttribute('data-trace-select')).toBe('true')
    const picked = [...layer.querySelectorAll('.home-map-trace[data-picked="true"]')]
    expect(picked.length).toBeGreaterThan(0)
    expect(inlineStrokes(), 'no inline recolour on selection').toEqual([])
    expect(dashes(), 'dash patterns unchanged by selection').toEqual(before)
    // The filters: +1 px (dilate 0.5 screen px each side) and a 35 % glow; hover is half. Lengths are screen-constant.
    const pick = layer.querySelector('filter[id$="-pick"]')!, hover = layer.querySelector('filter[id$="-hover"]')!
    expect(Number(pick.querySelector('feMorphology')!.getAttribute('radius')) * zoom).toBeCloseTo(0.5, 5)
    expect(Number(pick.querySelector('feFuncA')!.getAttribute('slope'))).toBeCloseTo(TRACE_GLOW, 5)
    expect(TRACE_GLOW).toBeLessThanOrEqual(0.35)
    expect(Number(hover.querySelector('feMorphology')!.getAttribute('radius')) * zoom).toBeCloseTo(0.25, 5)
    expect(Number(hover.querySelector('feFuncA')!.getAttribute('slope'))).toBeCloseTo(TRACE_GLOW / 2, 5)
    expect(pick.getAttribute('filterUnits')).toBe('userSpaceOnUse')
    expect((layer as SVGGElement).style.getPropertyValue('--trace-pick')).toBe(`url(#${pick.id})`)
  })

  it('the endpoint is one 12 px glyph on a card; a card does not grow its container to make room', () => {
    // HomeRelationship's case: a review request on recorded lead → worker traffic with no reply is unconfirmed.
    const agents = [{ paneId: 'lead', sessionId: 'l', title: 'Lead', group: 'Lead', projectId: 'p', state: 'working' }, { paneId: 'worker', sessionId: 'w', title: 'Worker', projectId: 'p', state: 'working' }]
    const rec = (id: string, kind = 'message') => ({ id, at: NOW - 1000, updatedAt: NOW, source: agents[0], target: agents[1], kind, status: 'delivered', text: id, truncated: false })
    const receipts = [rec('request', 'review'), rec('2'), rec('3')]
    let worldBoxes: string[][] | undefined
    for (const zoom of [1, 0.4]) {
      const layout = { version: 1, positions: {}, viewport: { x: 0, y: 0, zoom } }
      localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(layout))
      render(<HomeActivityMap runs={[]} agents={agents as never} receipts={receipts as never} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
      const ports = [...svg().querySelectorAll('[data-port-glyph]')]
      const boxes = [...svg().querySelectorAll('.home-container-boundary')].map(e => ['x','y','width','height'].map(k => e.getAttribute(k)!))
      worldBoxes ??= boxes
      expect(boxes).toEqual(worldBoxes)
      // R-FLOOR (24 Sep): both agents are working, so both keep their own slots, with no container growth, and the
      // endpoint keeps its one glyph. 316 r2 (founder picked "A · scaled card", judge 316-compact-essentials): the full card at
      // every zoom again, scaled as one picture below 70 % (273's compact variant is gone). The glyph keeps 281's port handling:
      // 12 screen px, centred on the border, at every zoom (273 r2 F5).
      expect([...svg().querySelectorAll('.home-lod-agent')].map(e => e.getAttribute('data-lod-rep'))).toEqual(['card', 'card'])
      expect(ports).toHaveLength(1)
      for (const g of ports) {
        const scale = Number(/scale\(([\d.e-]+)\)/.exec(g.getAttribute('transform')!)![1]), disc = 2 * Number(g.querySelector('circle')!.getAttribute('r'))
        expect(disc * scale * zoom, 'the disc is 12 screen px').toBeCloseTo(12, 5)
        expect(g.querySelectorAll(':scope > g')).toHaveLength(1)
      }
      cleanup(); localStorage.clear()
    }
  })

  it('§32 at Far without white: picked vs dimmed contrast ≥ 1.6 for every trace colour, both themes; no rule paints a picked trace white', () => {
    const css = ['../../index.css', './traces.css', '../home-layout.css'].map(f => readFileSync(join(__dirname, f), 'utf8')).join('\n')
    expect(css).not.toMatch(/data-(selected|picked|hovered)[^{]*\{[^}]*stroke:\s*(#fff|white|rgb\(var\(--fg\)\))/)
    expect(css).toMatch(/:not\(\[data-picked='true'\], \[data-hovered='true'\]\) \{ opacity: \.4; \}/)
    const lum = (c: number[]) => { const l = c.map(v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }); return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2] }
    const over = (c: number[], a: number, bg: number[]) => c.map((v, i) => v * a + bg[i] * (1 - a))
    const ratio = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
    // The trace colours the map paints (fg-faint/-muted, accent, ok, warn from index.css; in/out from home-layout.css) on
    // each theme's canvas, read from the stylesheets: dark = the first block, light = the second.
    const index = readFileSync(join(__dirname, '../../index.css'), 'utf8'), layoutCss = readFileSync(join(__dirname, '../home-layout.css'), 'utf8')
    const vars = (name: string) => [...index.matchAll(new RegExp(`--${name}:\\s*(\\d+) (\\d+) (\\d+);`, 'g'))].map(m => [+m[1], +m[2], +m[3]])
    const dir = (name: string) => [...layoutCss.matchAll(new RegExp(`--home-${name}: (\\d+) (\\d+) (\\d+)`, 'g'))].map(m => [+m[1], +m[2], +m[3]])
    const names = ['fg-faint', 'fg-muted', 'accent', 'ok', 'warn']
    for (const [t, theme] of (['dark', 'light'] as const).entries()) {
      const bg = vars('bg')[t], colours = [...names.map(n => vars(n)[t]), dir('incoming').at(t === 0 ? -2 : -1)!, dir('outgoing')[t]]
      expect(bg, `${theme} --bg`).toBeDefined()
      for (const c of colours) expect(ratio(over(c, 1, bg), over(c, TRACE_DIM, bg)), `${theme} rgb(${c})`).toBeGreaterThanOrEqual(1.6)
    }
  })
})
