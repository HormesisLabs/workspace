/** 201 (founder on 200, 43.png: "when I pull BirdBite lead, it shows me as target a smaller contour, sometimes outside
 *  the group"): during a card drag, every container the drop grows is DRAWN where it lands — its outline, the drop-target
 *  highlight and its selection handles come from the one plan the release commits (CAD: nothing reflows on release). */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import { HOME_LAYOUT_KEY } from './home-layout'

const now = Date.now()
const agent = (group: string, i: number) => ({ paneId: `billy-${group}-${i}`, tabId: `tab-billy-${group}-${i}`, sessionId: `s-billy-${group}-${i}`, title: `BirdBite ${group} ${i}`, state: 'working', projectId: 'billy', projectName: 'BirdBite', group })
const agents = [agent('Lead', 0), ...['Testing', 'Design'].flatMap(g => [0, 1].map(i => agent(g, i)))]
const props = { runs: [] as never, agents: agents as never, receipts: [], query: '', now, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const svg = () => screen.getByLabelText('Workspace activity map')
const zoomOf = () => 900 / Number(svg().getAttribute('viewBox')!.split(' ')[2])
type Box = { left: number; top: number; right: number; bottom: number }
const px = (v: string | undefined) => parseFloat(v ?? '') || 0
const offset = (el: Element | null) => { const [x, y] = (((el as SVGElement | null)?.style.translate) || '0px 0px').split(' '); return { x: px(x), y: px(y) } }
/** A container's outline AS DISPLAYED: its attributes, a live width/height, and the live move's offset. */
const outline = (key: string): Box => {
  const r = [...svg().querySelectorAll<SVGRectElement>('rect.home-container-boundary')].find(e => e.getAttribute('data-container-key') === key)!
  const o = offset(r), w = r.style.width ? px(r.style.width) : Number(r.getAttribute('width')), h = r.style.height ? px(r.style.height) : Number(r.getAttribute('height'))
  const x = Number(r.getAttribute('x')) + o.x, y = Number(r.getAttribute('y')) + o.y
  return { left: x, top: y, right: x + w, bottom: y + h }
}
/** The handle centres of a container's selection handles AS DISPLAYED, as the box they span. */
const handles = (key: string): Box | undefined => {
  const grip = [...svg().querySelectorAll('.home-container-grip')].find(g => g.getAttribute('data-container-key') === key)
  const pts = [...(grip?.querySelectorAll('.home-container-grip-glyph') ?? [])].map(el => { const [x, y] = el.getAttribute('transform')!.match(/translate\(([^,]+),([^)]+)\)/)!.slice(1).map(Number), a = offset(grip!), b = offset(el); return { x: x + a.x + b.x, y: y + a.y + b.y } })
  if (!pts.length) return undefined
  return { left: Math.min(...pts.map(p => p.x)), top: Math.min(...pts.map(p => p.y)), right: Math.max(...pts.map(p => p.x)), bottom: Math.max(...pts.map(p => p.y)) }
}
const expectBox = (a: Box, b: Box, what: string, digits = 3) => { for (const k of ['left', 'top', 'right', 'bottom'] as const) expect(a[k], `${what}.${k}`).toBeCloseTo(b[k], digits) }
const overlap = (a: Box, b: Box) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > .5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > .5
const G = (name: string) => `header:["group","billy::${name}"]`
const LEADS = G('@leadership')
const client = (p: { x: number; y: number }) => { const [vx, vy] = svg().getAttribute('viewBox')!.split(' ').map(Number); return { x: (p.x - vx) * zoomOf(), y: (p.y - vy) * zoomOf() } }
const anchorOf = (name: RegExp) => { const card = screen.getAllByRole('button', { name }).find(e => e.hasAttribute('data-world-x'))!; return { card, at: { x: Number(card.getAttribute('data-world-x')), y: Number(card.getAttribute('data-world-y')) } } }
const selectGroup = (key: string) => { const edge = [...svg().querySelectorAll('[data-home-move]')].find(e => e.getAttribute('data-home-move') === key); if (edge) fireEvent.click(edge) }
const groupBoxes = () => [...svg().querySelectorAll('rect.home-container-boundary[data-container-kind="group"]')].map(e => ({ key: e.getAttribute('data-container-key')!, box: outline(e.getAttribute('data-container-key')!) }))

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  localStorage.clear()
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = { ...(window as unknown as { workspace?: Record<string, unknown> }).workspace, tabs: { setGroup: vi.fn(async () => ({ ok: true })) } }
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('201 a card drag draws its target where it lands', () => {
  for (const zoom of [0.3, 0.6, 1, 1.25]) {
    it(`z${zoom}: the lead dragged past its group's edge — outline == handles == the committed group box; no overlap after`, () => {
      localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ version: 1, positions: {}, viewport: { x: -40, y: -40, zoom } }))
      render(<HomeActivityMap {...props} />)
      selectGroup(LEADS)
      const pressed = outline(LEADS), { card, at } = anchorOf(/BirdBite Lead 0/)
      const from = client(at), to = { x: from.x + (pressed.right - pressed.left) * zoomOf() + 120, y: from.y + 30 }
      fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: from.x, clientY: from.y })
      for (let i = 1; i <= 6; i++) fireEvent.pointerMove(svg(), { pointerId: 1, clientX: from.x + (to.x - from.x) * i / 6, clientY: from.y + (to.y - from.y) * i / 6, metaKey: true })
      const shown = outline(LEADS), grips = handles(LEADS), o = 11 / zoomOf(), shownAll = groupBoxes()
      // The group grows to take the card: the outline mid-drag is already the grown box (it used to stay at the press size).
      expect(shown.right - shown.left).toBeGreaterThan(pressed.right - pressed.left + 1)
      if (grips) expectBox(grips, { left: shown.left - o, top: shown.top - o, right: shown.right + o, bottom: shown.bottom + o }, 'handles')
      fireEvent.pointerUp(svg(), { pointerId: 1 })
      const landed = outline(LEADS)
      expectBox(shown, landed, 'mid-drag outline vs committed')
      // Everything the drop pushes is drawn where it lands too (Design and Testing step down live, not on release).
      for (const g of shownAll) expectBox(g.box, outline(g.key), `${g.key} mid-drag vs committed`)
      const others = groupBoxes().filter(g => g.key !== LEADS)
      for (const g of others) expect(overlap(g.box, landed), `${g.key} overlaps Leads after the drop`).toBe(false)
    })

    it(`z${zoom}: a card dragged into another group — the drop-target outline is that group as it lands; nothing overlaps it after`, () => {
      localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ version: 1, positions: {}, viewport: { x: -40, y: -40, zoom } }))
      render(<HomeActivityMap {...props} />)
      const { card, at } = anchorOf(/BirdBite Testing 0/), target = outline(G('Design'))
      const from = client(at), to = client({ x: target.right - 10, y: target.bottom - 10 })
      fireEvent.pointerDown(card, { pointerId: 1, button: 0, clientX: from.x, clientY: from.y })
      for (let i = 1; i <= 6; i++) fireEvent.pointerMove(svg(), { pointerId: 1, clientX: from.x + (to.x - from.x) * i / 6, clientY: from.y + (to.y - from.y) * i / 6, metaKey: true })
      const hl = svg().querySelector('rect.home-container-boundary[data-drop-target]')
      expect(hl?.getAttribute('data-container-key')).toBe(G('Design'))
      const shown = outline(G('Design')), shownAll = groupBoxes()
      for (const g of shownAll.filter(g => g.key !== G('Design'))) expect(overlap(g.box, shown), `${g.key} overlaps the target mid-drag`).toBe(false)
      fireEvent.pointerUp(svg(), { pointerId: 1 })
      // The committed target group (before the membership poll lands) is where the highlight was drawn.
      expectBox(shown, outline(G('Design')), 'drop target vs committed group')
      for (const g of groupBoxes().filter(g => g.key !== G('Design'))) expect(overlap(g.box, outline(G('Design'))), `${g.key} overlaps Design after the drop`).toBe(false)
    })
  }
})
