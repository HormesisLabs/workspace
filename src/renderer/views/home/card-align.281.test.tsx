/**
 * 281 · agent card alignment pass (ALIGN-BRIEF, founder 1 Oct, judge e072aa4c approved). Measured on release259 by the 286
 * audit rig (real App, 100 %): the name indented 16 px past the icon/subject/status edge; a card with a port mark pushed its
 * content 7.1 px in; chips 14 / 16 / 18 px tall on two rows (the lead's ⧗ on its project row); ports inset by half a disc,
 * straddling the frame; content hanging from the top with 8 px above it and 26–29 px below; the status glyph's box 12.9 /
 * 16.1 / 17.2 px by state.
 *
 * jsdom has no layout, but every number asserted here is one React WRITES — the card's painted rect, its content box
 * (foreignObject), a port's translate, a pill's rect — plus the CSS row heights the model is pinned to. So each test reads
 * the same geometry the browser paints from, and each was proved RED on release259 (tmp/next191/281-card-system/RED-align.log).
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { CARD_CONTENT_INSETS, CARD_TOP_PAD } from './card-interior'
import { CARD_PX } from './card-layout'
import { CARD_VARIANT_H, cardVariantH } from './card-width'
import { CARD_CHIP_H } from './Badges'
import { STATUS_GLYPH_BOX_PX } from './icon-floor'
import { markCentre, type PortSide } from './port-marks'

const NOW = 1_800_000_000_000
const P = { projectId: 'hw', projectName: 'HormesisWorkspace' }
const latest = (provider: 'claude' | 'codex') => ({ latest: { provider, toolName: 'Edit', observedAt: NOW - 30_000 }, active: [] })
const agents = [
  { ...P, paneId: 'lead', sessionId: 's-lead', tabId: 't-lead', title: 'Hormesis Workpace PM', state: 'working', group: 'Lead', activity: latest('claude') },
  { ...P, paneId: 'w1', sessionId: 's-w1', tabId: 't-w1', title: 'Grace G. — Agent', state: 'working', group: 'Lanes', activity: latest('claude') },
  { ...P, paneId: 'n1', sessionId: 's-n1', tabId: 't-n1', title: 'Uma E. — Agent', state: 'blocked', group: 'Lanes', activity: latest('claude') },
  { ...P, paneId: 'c1', sessionId: 's-c1', tabId: 't-c1', title: 'Elena P. — Agent', state: 'working', group: 'Lanes', activity: latest('codex') },
  { ...P, paneId: 'i1', sessionId: 's-i1', tabId: 't-i1', title: 'Alex C. — Agent', state: 'idle', group: 'Lanes', activity: latest('claude') },
  { ...P, paneId: 'z1', sessionId: 's-z1', tabId: 't-z1', title: 'Jules D. — Agent', state: 'asleep', asleep: true, group: 'Lanes' },
]
const who = (a: typeof agents[number]) => ({ sessionId: a.sessionId, paneId: a.paneId, tabId: a.tabId, projectId: 'hw', title: a.title, cwd: '/w' })
// Open delegations from the lead: the links a ⋯ port mark stands for, and the waits its ⧗ pill counts.
const receipts = agents.slice(1, 4).map((a, i) => ({ id: `d${i}`, kind: 'delegation', status: 'delivered', source: who(agents[0]), target: who(a), text: `lane ${i}`, at: NOW - (i + 1) * 60_000, updatedAt: NOW - (i + 1) * 60_000, truncated: false }))

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const num = (e: Element, a: string) => Number(e.getAttribute(a))
const boxOf = (e: Element) => ({ x: num(e, 'x'), y: num(e, 'y'), w: num(e, 'width'), h: num(e, 'height') })
const translate = (e: Element) => { const m = /translate\((-?[\d.e-]+)[ ,]+(-?[\d.e-]+)\)/.exec(e.getAttribute('transform') ?? ''); return m ? { x: +m[1], y: +m[2] } : undefined }
function mount() {
  render(<HomeActivityMap runs={[]} agents={agents as never} receipts={receipts as never} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
  const svg = screen.getByLabelText('Workspace activity map')
  const cards = [...svg.querySelectorAll<SVGGElement>('g.home-agent-tile')].map(g => {
    const surface = g.querySelector('rect.home-worker-surface')!, body = g.querySelector('foreignObject.home-tile-body')!, content = g.querySelector<HTMLElement>('.home-tile-content')!
    return { g, name: g.querySelector('.home-card-name-text')?.textContent ?? '', key: g.getAttribute('data-layout-key') ?? '', variant: content.dataset.variant, card: boxOf(surface), body: boxOf(body), content }
  })
  return { svg, cards }
}
// An agent node's id is its pane id, and its card's layout key is `node:["pane",<id>]` (home-layout.ts `nodeLayoutKey`).
const ownerOf = (cards: ReturnType<typeof mount>['cards'], mark: Element) => cards.find(c => c.key === `node:${JSON.stringify(['pane', mark.getAttribute('data-owner')])}`)

describe('281 #3/#2: one left edge per card — icon row, name, subject and status', () => {
  it('every card\'s content starts at the one inner inset, a card with a port mark included', () => {
    const { svg, cards } = mount()
    const ported = new Set([...svg.querySelectorAll('[data-port-mark]')].map(m => ownerOf(cards, m)?.key).filter(Boolean))
    expect(ported.size, 'the fixture must draw port marks, or this proves nothing about them').toBeGreaterThan(0)
    expect(cards.length).toBe(agents.length)
    for (const c of cards) expect(c.body.x - c.card.x, `${c.name}: content inset`).toBeCloseTo(CARD_CONTENT_INSETS.left, 6)
  })
  it('nothing is drawn before the name: the run-glyph slot follows it', () => {
    const { cards } = mount()
    for (const c of cards) {
      const row = c.content.querySelector('.home-map-name')!
      const first = row.firstElementChild!
      // Asleep: the name rides the status row, after its glyph (one row); everywhere else it opens its own row.
      if (c.variant === 'asleep') expect(row.previousElementSibling?.matches('svg.home-glyph-inline'), c.name).toBe(true)
      else expect(first.classList.contains('home-card-name-text'), `${c.name}: first child is ${first.className}`).toBe(true)
    }
  })
})

describe('281 #4: one chip height, one centre line — the status row\'s', () => {
  it('the dependency pills on a card are CARD_CHIP_H tall and centred on the status row, the lead\'s included', () => {
    const { svg, cards } = mount()
    const pills = cards.flatMap(c => [...c.g.querySelectorAll('.home-dep-badges')].map(p => ({ c, p })))
    expect(pills.some(({ c }) => c.variant === 'lead'), 'the lead must carry a pill (its ⧗ for the open delegations)').toBe(true)
    for (const { c, p } of pills) {
      for (const r of p.querySelectorAll('.home-dep-badge rect')) expect(num(r, 'height'), c.name).toBe(CARD_CHIP_H)
      // The content box is exactly the rows (see #5), and the status row is its last row when nothing is selected.
      expect(translate(p)!.y, `${c.name}: pill centre vs status row centre`).toBeCloseTo(c.body.y + c.body.h - CARD_PX.statusRow / 2, 6)
    }
    expect(svg.querySelectorAll('.home-tile-content > .home-tasks-chip').length, 'no tasks chip on a row of its own').toBe(0)
  })
  it('every HTML chip on a card is drawn CARD_CHIP_H tall by one rule, in the row the model gives them', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/renderer/views/home/card-align.css'), 'utf8')
    const rule = /:is\(([^)]*)\)\s*\{[^}]*height:\s*([\d.]+)px/.exec(css)
    expect(rule, 'the chip rule in card-align.css').toBeTruthy()
    for (const chip of ['.hi-provider', '.home-work-badge', '.home-tasks-chip', '.home-tile-wake']) expect(rule![1]).toContain(chip)
    expect(Number(rule![2])).toBe(CARD_CHIP_H)
    expect(CARD_PX.statusRow).toBe(CARD_CHIP_H)
    expect(CARD_PX.name).toBe(CARD_CHIP_H)
  })
})

describe('281 #1/#6: a port is centred ON the border line, where its wire ends', () => {
  it('every drawn port mark sits on its card\'s painted edge', () => {
    const { svg, cards } = mount()
    const marks = [...svg.querySelectorAll('[data-port-mark]')]
    expect(marks.length).toBeGreaterThan(0)
    for (const m of marks) {
      const c = ownerOf(cards, m)!, at = translate(m.querySelector('.home-port-mark-roll')!)!, side = m.getAttribute('data-side')
      const edge = side === 'left' ? [at.x, c.card.x] : side === 'right' ? [at.x, c.card.x + c.card.w] : side === 'top' ? [at.y, c.card.y] : [at.y, c.card.y + c.card.h]
      expect(edge[0], `${c.name} ${side}`).toBeCloseTo(edge[1], 6)
    }
  })
  it('markCentre puts the centre on the border on every side, at every zoom and mark size', () => {
    const box = { left: 100, top: 50, right: 324, bottom: 138 }
    for (const zoom of [0.35, 0.6, 1, 1.5, 3]) for (const size of [8, 12]) for (const side of ['left', 'right', 'top', 'bottom'] as PortSide[]) {
      const c = markCentre(box, side, zoom, side === 'left' || side === 'right' ? 94 : 212, size)
      const across = side === 'left' ? c.x - box.left : side === 'right' ? c.x - box.right : side === 'top' ? c.y - box.top : c.y - box.bottom
      expect(across, `${side} z${zoom} ${size}px`).toBeCloseTo(0, 9)
    }
  })
  it('a port is hidden until its card or link is hovered or selected (it stays hit-testable)', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/renderer/views/home/port-marks.css'), 'utf8')
    expect(css).toMatch(/\.home-port-mark:not\(\[data-hot\], \[data-hover\], \[data-expanded\], \[data-pinned\], :hover, :focus-within\) \.home-port-mark-roll \{ opacity: 0; \}/)
    expect(css).not.toMatch(/home-port-mark-roll[^{]*\{[^}]*(display:\s*none|pointer-events:\s*none)/)
  })
})

// 332 r4 (founder, 6 Oct) replaces #5's centring: a card's rows hang from ONE top padding in every state and variant, so the
// tile, tag and name rows sit at one y in a row of cards; the spare height goes to the bottom (card-top-align.332.guard.test.ts).
describe('281 #5 / 332 r4: a card is its variant\'s height and its rows hang from one top padding — spare space at the bottom', () => {
  const ROW: Record<string, number> = { 'home-map-name': CARD_PX.name, 'home-tile-subject': CARD_PX.subject, 'home-tile-state': CARD_PX.statusRow }
  it('each variant paints at its height', () => {
    const { cards } = mount()
    const by = (n: string) => cards.find(c => c.name === n)!
    expect(by('Grace G.').card.h).toBe(CARD_VARIANT_H.active)
    expect(by('Uma E.').card.h).toBe(CARD_VARIANT_H.active)
    expect(by('Alex C.').card.h).toBe(CARD_VARIANT_H.quiet)
    expect(by('Jules D.').card.h).toBe(CARD_VARIANT_H.asleep)
    expect(by('Hormesis Workpace PM').card.h).toBe(cardVariantH('lead'))
  })
  it('a selected Quiet card keeps its height (317 r2: selecting never moves a row); its actions are the "···" overlay', () => {
    const { svg, cards } = mount()
    const idle = () => [...svg.querySelectorAll<SVGGElement>('g.home-agent-tile')].find(g => g.querySelector('.home-card-name-text')?.textContent === 'Alex C.')!
    expect(cards.find(c => c.name === 'Alex C.')!.card.h).toBe(CARD_VARIANT_H.quiet)
    fireEvent.click(idle())
    expect(num(idle().querySelector('rect.home-worker-surface')!, 'height')).toBe(CARD_VARIANT_H.quiet)
    expect(idle().querySelector('.home-card-actions .home-card-more'), 'the "···" pill').not.toBeNull()
  })
  it('the content box is exactly the rows it holds, CARD_TOP_PAD below the top edge, with the spare space below', () => {
    const { cards } = mount()
    let measured = 0
    for (const c of cards) {
      const top = c.body.y - c.card.y, bottom = c.card.y + c.card.h - (c.body.y + c.body.h)
      expect(top, `${c.name}: top padding`).toBeCloseTo(CARD_TOP_PAD, 6)
      // The card keeps its height: what the rows leave is below them, never less than the card's bottom inset.
      expect(bottom, `${c.name}: bottom ${bottom} vs inset ${CARD_CONTENT_INSETS.bottom}`).toBeGreaterThanOrEqual(CARD_CONTENT_INSETS.bottom - 1e-6)
      const rows = [...c.content.children].filter(e => !e.hasAttribute('hidden') && getComputedStyle(e).display !== 'none')
      const known = rows.map(e => { const k = Object.keys(ROW).find(cls => e.classList.contains(cls)); return k ? ROW[k] : e.classList.contains('home-card-metadata') ? parseFloat((e.parentElement as HTMLElement).style.getPropertyValue('--meta-h')) : NaN })
      if (known.some(Number.isNaN)) continue
      measured++
      expect(c.body.h, `${c.name}: rows ${known.join('+')} + gaps`).toBeCloseTo(known.reduce((a, b) => a + b, 0) + CARD_PX.gap * (known.length - 1), 6)
    }
    expect(measured, 'most cards must be fully measured, or the sum proves little').toBeGreaterThanOrEqual(cards.length - 1)
  })
  it('the CSS draws the rows the model counts', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/renderer/views/home/card-align.css'), 'utf8')
    const px = (sel: string, prop: string) => Number(new RegExp(`${sel.replace(/[.[\]'>]/g, m => `\\${m}`)}\\s*\\{[^}]*${prop}:\\s*([\\d.]+)px`).exec(css)?.[1])
    expect(px(".home-tile-content[data-variant] > .home-map-name", 'height')).toBe(CARD_PX.name)
    expect(px(".home-tile-content[data-variant] > .home-tile-subject", 'height')).toBe(CARD_PX.subject)
    expect(px(".home-tile-content[data-variant] > .home-tile-state", 'height')).toBe(CARD_PX.statusRow)
    expect(px(".home-tile-content[data-variant]", 'gap')).toBe(CARD_PX.gap)
  })
})

describe('286 #4: the status glyph is one box in every state, so the status word starts at one x', () => {
  it('every card\'s status glyph is STATUS_GLYPH_BOX_PX square, with no per-state floor', () => {
    const { cards } = mount()
    const works = new Set<string>()
    for (const c of cards) {
      const glyph = c.content.querySelector('.home-tile-state > svg.home-glyph-inline')
      if (!glyph) continue
      works.add(glyph.getAttribute('data-work')!)
      expect([num(glyph, 'width'), num(glyph, 'height')], c.name).toEqual([STATUS_GLYPH_BOX_PX, STATUS_GLYPH_BOX_PX])
      expect(glyph.getAttribute('style') ?? '', c.name).not.toMatch(/glyph-floor/)
    }
    expect(works.size, `states seen: ${[...works]}`).toBeGreaterThanOrEqual(3)
  })
})
