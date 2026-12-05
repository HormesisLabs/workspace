/** 273 A (founder, 1 Oct 19:05: "NO reflow across zoom … at most ONE clean switch to a compact variant at a fixed
 *  threshold, with the same anchor positions"; A picked on judge 59c77dae; r2 rulings, the agent, 2 Oct). Rendered on the
 *  founder's captured layout with open requests, so cards carry ⋯ port marks (on 259 their screen-px insets ÷ zoom made the
 *  interior drift). At every zoom each card's box, interior and port-mark centres are the SAME world geometry; below 70 %
 *  the card keeps its 70 % layout and is scaled as one picture (F4; 316 r2: no compact variant swaps in, judge
 *  316-compact-essentials picked "A · scaled card"); only text spans grow, so counters, badges and "since" keep their places (F2). */
import fs from 'node:fs'
import path from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from '../home-layout'
import { captured140 } from '../home-captured-140.data'
import { NOW } from '../home-layout-invariants.fixtures'

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const svg = () => screen.getByLabelText('Workspace activity map')
function mount(zoom: number) {
  const layout = readLayout(JSON.stringify(captured140.layout)); layout.viewport = { x: 0, y: 0, zoom }
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(layout))
  localStorage.setItem('home-collapsed-groups', JSON.stringify(captured140.collapsedGroups))
  localStorage.setItem('home-expanded-agent-groups', JSON.stringify(captured140.expandedGroups))
  // r3 (V2): the leads carry a "since", so the frozen-layout check below compares a row with text that grew.
  const agents = structuredClone(captured140.agents).map(a => a.group === 'Lead' ? { ...a, state: 'working', lastOutputAt: NOW - 12 * 60_000 } : a)
  const lead = agents.find(a => a.group === 'Lead')!, mates = agents.filter(a => a.projectId === lead.projectId && a !== lead)
  const rc = (id: string, kind: string, s: unknown, t: unknown, ago: number, status = 'delivered') =>
    ({ id, kind, status, source: s, target: t, text: `${kind} ${id}`, at: NOW - ago, updatedAt: NOW - ago, truncated: false })
  const receipts = [
    ...mates.slice(0, 4).map((m, i) => rc(`d${i}`, 'delegation', lead, m, (i + 1) * 60_000)),
    ...mates.slice(0, 4).map((m, i) => rc(`r${i}`, 'review', lead, m, (i + 2) * 30_000, 'pending')),
    ...mates.slice(0, 5).map((m, i) => rc(`b${i}`, 'message', m, lead, (i + 3) * 20_000)),
  ]
  render(<HomeActivityMap runs={[]} agents={agents as never} receipts={receipts as never} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
}
const num = (e: Element | null | undefined, a: string) => Number(e?.getAttribute(a))
const rectOf = (e: Element | null | undefined) => e ? ['x', 'y', 'width', 'height'].map(a => +num(e, a).toFixed(3)).join(',') : 'none'
/** Per card (by layout key): its box, interior and the world centres of the port marks on it. */
function snapshot() {
  const out = new Map<string, { box: string; interior: string; row: string }>()
  for (const g of svg().querySelectorAll('g.home-agent-tile')) {
    const key = g.getAttribute('data-layout-key')!
    const box = g.querySelector('rect.home-map-halo')
    // The row layout the card was given: its status text step, its tail reserve and which row elements it draws.
    const content = g.querySelector<HTMLElement>('.home-tile-content'), state = g.querySelector('.home-tile-state')
    const row = content ? `${content.style.getPropertyValue('--k-state')}|${content.style.getPropertyValue('--trailing-pad')}|${[...(state?.children ?? [])].map(c => c.className).join(',')}` : 'none'
    out.set(key, { box: rectOf(box), interior: rectOf(g.querySelector('foreignObject.home-tile-body')), row })
  }
  // 281's marks are screen-size, centred ON the border: their centre (the translate) is the anchor; their scale is not.
  const marks = [...svg().querySelectorAll('[data-port-mark] .home-port-mark-roll')].map(m => /translate\([^)]*\)/.exec(m.getAttribute('transform') ?? '')?.[0] ?? '').sort()
  return { cards: out, marks, compactRows: svg().querySelectorAll('.home-compact-frame, [data-lod-rep="compact"]').length }
}

describe('273 A: no reflow across zoom, same anchors; 316 r2: one picture below 70 %', () => {
  it('a full card has the same box, interior and port-mark centres at 70 %, 80 %, 100 % and 140 %', () => {
    const at = new Map<number, ReturnType<typeof snapshot>>()
    for (const z of [.7, .8, 1, 1.4]) { mount(z); at.set(z, snapshot()); cleanup() }
    const ref = at.get(1)!
    expect(ref.cards.size).toBeGreaterThan(5)
    expect(ref.marks.length, 'the fixture draws ⋯ port marks').toBeGreaterThan(0)
    for (const [z, s] of at) {
      for (const [key, c] of ref.cards) {
        expect(s.cards.get(key)?.box, `${key} box at z ${z}`).toBe(c.box)
        expect(s.cards.get(key)?.interior, `${key} interior at z ${z}`).toBe(c.interior)
      }
      expect(s.marks, `port-mark centres at z ${z}`).toEqual(ref.marks)
    }
  })
  it('below 70 % every card draws its FULL card in the same box with its 70 % row layout (F4: frozen, scaled as one picture), at 69 %, 60 % and 40 %; nothing swaps in', () => {
    mount(.7); const at70 = snapshot(); cleanup()
    expect([...at70.cards.values()].some(c => Number(c.row.split('|')[0]) > 1), 'some card grows its status text at 70 %, so "frozen" compares a grown row').toBe(true)
    for (const z of [.69, .6, .4]) {
      mount(z); const s = snapshot(); cleanup()
      expect(s.compactRows, `no compact variant at z ${z}`).toBe(0)
      for (const [key, c] of at70.cards) {
        expect(s.cards.get(key)?.box, `${key} box at z ${z}`).toBe(c.box)
        expect(s.cards.get(key)?.interior, `${key} interior at z ${z}`).toBe(c.interior)
        expect(s.cards.get(key)?.row, `${key} row layout at z ${z}`).toBe(c.row)
      }
    }
  }, 20_000) // four full-map mounts; at load 35 it took over 5 s
  it('F2: only TEXT spans grow — no rule scales a row, and "since" sits with the right-aligned counters at every zoom', () => {
    const css = fs.readFileSync(path.join(__dirname, 'working.css'), 'utf8')
    const grow = css.split('\n').filter(l => l.includes('[data-text-grow]'))
    expect(grow.length).toBeGreaterThan(0)
    for (const l of grow) {
      expect(l, 'a growing rule only sets font-size').toMatch(/\{ font-size: calc\([^}]*var\(--k-(name|subject|state), 1\)\); \}$/)
      expect(l).not.toMatch(/transform|width|margin|padding/)
      expect(l, 'never a counter, badge or glyph').not.toMatch(/home-work-badge|home-tasks-chip|hi-provider|home-glyph-inline|home-run-glyph/)
    }
    expect(css).toMatch(/\.home-tile-state > \.home-tile-since \{ margin-left: auto; \}/)
    mount(.8)
    const grown = svg().querySelector<HTMLElement>('.home-tile-content[data-text-grow]')!
    expect(grown, 'a card grows its text at 80 %').not.toBeNull()
    expect(Number(grown.style.getPropertyValue('--k-state'))).toBeGreaterThan(1)
  })
})
