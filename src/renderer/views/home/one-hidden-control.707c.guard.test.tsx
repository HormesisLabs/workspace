/** 707 C r3, a guard: every kind of group draws AT MOST ONE control for the members it holds back (the "+N more" / paging chip
 *  in its header, the project's "+N new group" chip, or a reserve-strip row), never a second one (a cell chip, a Leads-only
 *  button, "Show N idle"), and every list that offers "Show all on map" moves the camera onto the place that holds it.
 *  Kinds walked: Leads (loose 2x1, a pair held back), worker (loose multi-cell), Ungrouped, strict 1x1 (paging), project chip
 *  (unplaced new groups), reserve strip (pre-368). Through the real map. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import type { HomeAgent } from '../home-map-model'
import { agent, birdBite, saveLooseMap, type Scene } from '../home-layout-invariants.fixtures'
import { arrangeBefore368 } from './legacy-slots.331.fixture'
import { layoutDocument } from './layout-store'
import { placement } from './group-slots'

vi.setConfig({ testTimeout: 60_000 })
const observers: Array<(e: Array<{ contentRect: { width: number; height: number } }>) => void> = []
const W = 1512, H = 900
const props = { runs: [], receipts: [], now: Date.now(), onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const surface = () => {
  observers.length = 0; localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('ResizeObserver', class { constructor(cb: typeof observers[number]) { observers.push(cb) } observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const zero = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: W, height: H, right: W, bottom: H, toJSON() {} } as DOMRect) : zero.call(this) })
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function mount(first: HomeAgent[], extra: Record<string, unknown> = {}) {
  const view = render(<HomeActivityMap {...props} agents={first} query="" {...extra} />)
  act(() => { for (const cb of observers) cb([{ contentRect: { width: W, height: H } }]) })
  return (agents: HomeAgent[]) => view.rerender(<HomeActivityMap {...props} agents={agents} query="" {...extra} />)
}
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 600)) })
const svg = () => screen.getByLabelText('Workspace activity map')
const viewBox = () => svg().getAttribute('viewBox')!
/** Hidden-members controls in one header: the "+N" chips (slot / paging / list), never "Show N idle". */
const controls = (h: Element) => [...h.querySelectorAll('button')].filter(b => b.matches('.home-slot-more') || (b.matches('.home-group-reveal') && /^Show \d+/.test(b.textContent ?? '')))
const groupHeader = (name: string | RegExp) => [...document.querySelectorAll('.home-map-group-header')].find(h => { const t = h.querySelector('.home-map-group-name')?.textContent ?? ''; return typeof name === 'string' ? t === name : name.test(t) })!
const everyHeaderAtMostOne = (why: string) => {
  for (const h of document.querySelectorAll('.home-map-group-header, .home-map-project-header')) {
    const n = controls(h).length, kinds = [...h.querySelectorAll('[data-unplaced]')].length
    expect(n + (h.matches('.home-map-project-header') ? 0 : kinds), `${why}: ${h.querySelector('.home-map-group-name, .project-identity')?.textContent}: at most one hidden-members control`).toBeLessThanOrEqual(1)
  }
}
/** Pan away, open the list with `open`, press Show all on map: the camera must move and land on `target`'s vertical centre. */
async function showAllMoves(open: () => void, target: () => SVGRectElement | null) {
  const s = svg()
  fireEvent.pointerDown(s, { button: 0, clientX: 800, clientY: 700, pointerId: 1 }); fireEvent.pointerMove(s, { clientX: 200, clientY: 200, pointerId: 1, buttons: 1 }); fireEvent.pointerMove(s, { clientX: 100, clientY: 100, pointerId: 1, buttons: 1 }); fireEvent.pointerUp(s, { clientX: 100, clientY: 100, pointerId: 1 })
  await settle()
  open()
  const d = screen.getByRole('dialog'), before = viewBox()
  fireEvent.click(within(d).getByRole('button', { name: 'Show all on map' }))
  await settle()
  const after = viewBox()
  expect(screen.queryByRole('dialog'), 'the list closes').toBeNull()
  expect(after, 'the camera moved').not.toBe(before)
  const [, y, , h] = after.split(/\s+/).map(Number), box = target()!
  expect(box, 'the place that holds the list is on the map').toBeTruthy()
  expect(Math.abs(y + h / 2 - (+box.getAttribute('y')! + +box.getAttribute('height')! / 2)), 'centred on it').toBeLessThan(2)
}
const container = (needle: string) => [...document.querySelectorAll<SVGRectElement>('rect.home-container-boundary[data-container-key]')].find(r => r.getAttribute('data-container-key')!.includes(needle)) ?? null
const w = (i: number, group: string | null, p = 'bb', st = 'idle', extra: Partial<HomeAgent> = {}) => agent(`${p}-${group ?? 'u'}-${i}`, p, group, st, extra)

describe('707 C r3 · one hidden-members control per group, Show all moves the camera (pre-368 layouts)', () => {
  beforeEach(arrangeBefore368)
  beforeEach(surface)
  // A2 (358): a fresh map opens arranged; "Arrange now" is offered to a map saved before slots (`saveLooseMap`).
  const legacy = (s: Scene, more: HomeAgent[] = []) => { saveLooseMap({ runs: s.runs, agents: [...s.agents, ...more], receipts: s.receipts, options: s.options }, { width: W, height: H }); const draw = mount([...s.agents, ...more], { runs: s.runs, receipts: s.receipts, recent: s.options.recent ?? {} }); fireEvent.click(screen.getByRole('button', { name: 'Arrange now' })); return draw }

  it('worker group (Marketing, 32 in a slot): one header control; Show all lands on its box', async () => {
    const s = birdBite(); legacy(s)
    const h = groupHeader('Marketing'); expect(controls(h)).toHaveLength(1)
    expect(document.querySelectorAll('foreignObject[data-slot-more]').length, 'no chip in a grid cell').toBe(0)
    everyHeaderAtMostOne('worker')
    await showAllMoves(() => fireEvent.click(controls(groupHeader('Marketing'))[0]), () => container('birdbite::Marketing'))
  })

  it('Ungrouped (loose slot, held back): one header control', async () => {
    const s = birdBite(), first = Array.from({ length: 2 }, (_, i) => agent(`bb-un-${i}`, 'birdbite', null, 'idle')), draw = legacy(s, first)
    const extra = [...first, ...Array.from({ length: 6 }, (_, i) => agent(`bb-un-x${i}`, 'birdbite', null, 'idle'))]
    draw([...s.agents, ...extra]); draw([...s.agents, ...extra])
    const h = groupHeader('Other agents') // an Ungrouped group's title
    expect(h, 'an Ungrouped header').toBeTruthy()
    expect(controls(h).length, 'Ungrouped: exactly one control for its hidden members').toBe(1)
    everyHeaderAtMostOne('Ungrouped')
  })

  it('Leads (loose box with a pair held back): ONE control, one row in its list; Show all lands on the Leads box', async () => {
    const s = birdBite(), draw = legacy(s)
    const lead2 = agent('bb-lead-2', 'birdbite', 'Lead', 'idle'), pair = agent('bb-pair', 'birdbite', 'Lead', 'idle', { spawnedBy: 'bb-lead', agentIdentity: { name: 'pair', role: 'Codex pair', source: 'automatic' } as never } as Partial<HomeAgent>)
    // A loose 2 x 1 Leads box.
    const key = Object.keys(layoutDocument.current.slots ?? {}).find(k => k.includes('@leadership'))!
    layoutDocument.current.slots = { ...layoutDocument.current.slots, [key]: { ...layoutDocument.current.slots![key], cols: 2, rows: 1 } }
    const fleet = [...s.agents, lead2, pair]; draw(fleet); draw([...fleet]); draw([...fleet])
    const h = groupHeader('Leads') ?? [...document.querySelectorAll('.home-map-group-header')].find(x => x.textContent?.includes('Leads'))!
    expect(h, 'a Leads header').toBeTruthy()
    expect(controls(h).length, 'Leads: exactly one control for the held-back pair').toBe(1)
    everyHeaderAtMostOne('Leads')
    fireEvent.click(controls(h)[0]); const d = screen.getByRole('dialog')
    expect(d.querySelectorAll('.home-asleep-row').length, 'one row for the pair').toBe(1)
    fireEvent.keyDown(window, { key: 'Escape' })
    await showAllMoves(() => fireEvent.click(controls(groupHeader('Leads') ?? h)[0]), () => container('@leadership'))
  })

  it('reserve strip: a row lists its group; Show all moves the camera onto the reserved cell', async () => {
    const s = birdBite(), draw = legacy(s)
    const fleet = [...s.agents, agent('bb-infra-0', 'birdbite', 'Infra', 'working'), agent('bb-docs-0', 'birdbite', 'Docs', 'awaiting')]; draw(fleet); draw([...fleet])
    const strip = document.querySelector('[data-slot-strip="birdbite::@reserve"]')!; expect(strip).toBeTruthy()
    everyHeaderAtMostOne('strip')
    await showAllMoves(() => fireEvent.click(screen.getByRole('button', { name: /^Docs: / })), () => container('birdbite::@reserve') ?? container('"birdbite"'))
  })
  it('reserve strip with a protected lead that has its own box: the pair\'s strip row centres on the STRIP, not the lead', async () => {
    const s = birdBite(), draw = legacy(s)
    // No saved Leads slot: the lead keeps a box (protected), its Codex pair has none and is listed in the strip with Docs.
    layoutDocument.current.slots = Object.fromEntries(Object.entries(layoutDocument.current.slots ?? {}).filter(([k]) => !k.includes('@leadership')))
    const pair = agent('bb-pair', 'birdbite', 'Lead', 'idle', { spawnedBy: 'bb-lead', agentIdentity: { name: 'pair', role: 'Codex pair', source: 'automatic' } as never } as Partial<HomeAgent>)
    const fleet = [...s.agents, pair, agent('bb-docs-0', 'birdbite', 'Docs', 'awaiting')]; draw(fleet); draw([...fleet]); draw([...fleet])
    expect(document.querySelector('[data-slot-strip="birdbite::@reserve"]'), 'the strip').toBeTruthy()
    const row = screen.getAllByRole('button').find(b => b.classList.contains('home-slot-strip-row') && /^Leadership|^Leads/.test(b.querySelector('.home-slot-strip-name')?.textContent ?? ''))
    expect(row, 'a strip row for the pair').toBeTruthy()
    everyHeaderAtMostOne('strip with a protected lead')
    await showAllMoves(() => fireEvent.click(row!), () => container('birdbite::@reserve'))
  })
})

describe('707 C r3 · strict (post-368) layouts', () => {
  beforeEach(surface)
  const lead = (id: string, p: string) => agent(id, p, 'Lead', 'idle', { agentIdentity: { name: id, role: 'Lead', source: 'user' } as never } as Partial<HomeAgent>)
  const arrange = (draw: (a: HomeAgent[]) => void, agents: HomeAgent[]) => { fireEvent.click(screen.getByRole('button', { name: /^Layout/ })); fireEvent.click(document.querySelector('[data-layout-action="arrange"]')!); draw(agents) }

  it('strict 1 x 1 worker box: one paging chip, nothing else', () => {
    const base = [lead('lr-lead', 'lr'), w(0, 'Backend', 'lr')], draw = mount(base); draw(base); arrange(draw, base)
    const crowd = [...base, w(1, 'Backend', 'lr'), w(2, 'Backend', 'lr')]; draw(crowd); draw([...crowd])
    expect(controls(groupHeader('Backend'))).toHaveLength(1)
    everyHeaderAtMostOne('strict')
  })

  it('project chip (new groups with no room): one control per project header; Show all lands on the project', async () => {
    // A2 r2: a project grows for its new groups where it can (`placement.grow`); the chip is the fallback where it cannot, here
    // reached with growth off.
    placement.grow = false
    onTestFinished(() => { placement.grow = true })
    const base = [lead('lr-lead', 'lr')], draw = mount(base); draw(base); arrange(draw, base)
    const news = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Eps', 'Zeta'].map((g, i) => agent(`lr-new-${i}`, 'lr', g, 'working'))
    const fleet = [...base, ...news]; draw(fleet); draw([...fleet]); draw([...fleet])
    const chip = document.querySelector<HTMLElement>('[data-unplaced="lr"]'); expect(chip, 'the project chip').toBeTruthy()
    expect(document.querySelectorAll('[data-unplaced="lr"]').length, 'one project chip').toBe(1)
    everyHeaderAtMostOne('project')
    await showAllMoves(() => fireEvent.click(document.querySelector<HTMLElement>('[data-unplaced="lr"]')!), () => container('"project","lr"'))
  })
})
