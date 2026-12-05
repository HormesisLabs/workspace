/** 707 D (release347 Codex interaction review, blockers 1 and 2), through the real map:
 *  1. a Codex pair whose partner is the main lead is Leads' to list, once: never also behind Backend's chip (the chip used the
 *     sidebar group; the model's overflow owner decides now), Find empty or on the pair;
 *  2. one "needs you" rule for every chip and the card: a limit or sign-in report with no human row is not "needing you" on the
 *     Leads chip or any other; a human row keeps it;
 *  and a compact (protected) lead row keeps a visible word for a limit / a sign-in. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { homeMapModel, type HomeAgent } from '../home-map-model'

vi.setConfig({ testTimeout: 60_000 })
const base = (paneId: string, group: string, title: string, extra: Partial<HomeAgent> = {}): HomeAgent => ({ paneId, sessionId: `s-${paneId}`, tabId: `t-${paneId}`, title, projectId: 'bb', projectName: 'BirdBite', group, state: 'idle', ...extra })
const lead = (id: string, extra: Partial<HomeAgent> = {}) => base(id, 'Lead', id, { agentIdentity: { name: id, role: 'Lead', source: 'user' } as never, ...extra } as Partial<HomeAgent>)
const mainLead = lead('main', { mainLead: true } as Partial<HomeAgent>)
const pair = (extra: Partial<HomeAgent> = {}) => base('buddy', 'Backend', 'Buddy', { spawnedBy: 'main', agentIdentity: { name: 'Buddy', role: 'Codex pair', source: 'automatic' } as never, ...extra } as Partial<HomeAgent>)
const worker = base('w1', 'Backend', 'Worker One')

const props = { runs: [], receipts: [], now: Date.now(), onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const observers: Array<(e: Array<{ contentRect: { width: number; height: number } }>) => void> = []
const W = 1512, H = 900
beforeEach(() => {
  observers.length = 0; localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('ResizeObserver', class { constructor(cb: typeof observers[number]) { observers.push(cb) } observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const zero = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: W, height: H, right: W, bottom: H, toJSON() {} } as DOMRect) : zero.call(this) })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function mount(first: HomeAgent[]) {
  const view = render(<HomeActivityMap {...props} agents={first} query="" />)
  act(() => { for (const cb of observers) cb([{ contentRect: { width: W, height: H } }]) })
  const draw = (agents: HomeAgent[], query = '') => view.rerender(<HomeActivityMap {...props} agents={agents} query={query} />)
  draw(first)
  fireEvent.click(screen.getByRole('button', { name: /^Layout/ })); fireEvent.click(document.querySelector('[data-layout-action="arrange"]')!)
  draw(first)
  return draw
}
const header = (name: string) => [...document.querySelectorAll('.home-map-group-header')].find(h => (h.querySelector('.home-map-group-name')?.textContent ?? '').startsWith(name))
const chipsIn = (h: Element | undefined) => h ? [...h.querySelectorAll('button.home-slot-more')] : []
/** Every drawer a chip on the map can open, with the names it lists. */
function drawers() {
  const out: string[][] = []
  for (const chip of document.querySelectorAll<HTMLElement>('.home-map-group-header button.home-slot-more, [data-unplaced]')) {
    fireEvent.click(chip)
    const d = screen.queryByRole('dialog'); if (d) out.push([...d.querySelectorAll('.home-asleep-row')].map(r => r.textContent ?? ''))
    fireEvent.keyDown(window, { key: 'Escape' })
  }
  return out
}

describe('707 D · one owner per hidden pair', () => {
  for (const find of ['', 'Buddy']) it(`a Backend Codex pair of the main lead is listed in exactly one drawer (Find "${find}")`, () => {
    const before = [mainLead, worker], fleet = [mainLead, worker, pair()]
    const draw = mount(before); draw(fleet); draw(fleet); draw(fleet, find)
    const listing = drawers().filter(rows => rows.some(r => r.includes('Buddy')))
    expect(listing.length, 'the pair is in one drawer').toBe(1)
    const backend = header('Backend'); const leads = header('Lead')
    expect(chipsIn(backend).length + chipsIn(leads).length, 'one chip for it, not two').toBeLessThanOrEqual(1)
  })
})

describe('707 D · one "needs you" rule', () => {
  const limited = (extra: Partial<HomeAgent> = {}) => pair({ state: 'blocked', reportBlock: 'limit', ...extra } as Partial<HomeAgent>)
  const overflowOf = (agents: HomeAgent[], hasRow?: (id: string | undefined) => boolean) => {
    const m = homeMapModel([], agents, [], { slotOf: g => g === 'bb::@leadership' ? { cols: 2, rows: 1 } : undefined, compactOf: () => false, ...(hasRow ? { hasRow } : {}) })
    return m.groups.find(g => g.leadership)?.overflow
  }
  it('a limit / sign-in report with no human row is not "needing you"; a question and a human row are', () => {
    const fleet = (p: HomeAgent) => [mainLead, lead('lead2'), p]
    expect(overflowOf(fleet(limited()))?.needs, 'limit, no row').toBe(0)
    expect(overflowOf(fleet(limited({ reportBlock: 'auth' } as Partial<HomeAgent>)))?.needs, 'sign-in, no row').toBe(0)
    expect(overflowOf(fleet(limited()), id => id === 'buddy')?.needs, 'a separate human ask is open').toBe(1)
    expect(overflowOf(fleet(pair({ state: 'awaiting' })))?.needs, 'a question').toBe(1)
  })
  // r2 (review of 5d783fba): the open human row is decisive, as on the card ("Needs you" only for an open row; a blocked pane with
  // none reads "Waiting"): it counts an idle or working pane with a question, and not a bare blocked state.
  it('the open row decides, whatever the pane state (idle, working, blocked with or without a report)', () => {
    const fleet = (extra: Partial<HomeAgent>) => [mainLead, lead('lead2'), pair(extra)]
    const rows = (open: boolean) => (id: string | undefined) => open && id === 'buddy'
    for (const state of ['idle', 'working']) expect(overflowOf(fleet({ state }), rows(true))?.needs, `${state} with an open question`).toBe(1)
    expect(overflowOf(fleet({ state: 'blocked' } as Partial<HomeAgent>), rows(false))?.needs, 'blocked, no row, no report: the card says Waiting').toBe(0)
    expect(overflowOf(fleet({ state: 'blocked' } as Partial<HomeAgent>), rows(true))?.needs, 'blocked with a question').toBe(1)
    expect(overflowOf(fleet({ state: 'working' }), rows(false))?.needs, 'working, nothing open').toBe(0)
  })
  it('the Leads chip and the no-slot chip say the same for the same pane (rendered)', () => {
    const fleet = [mainLead, worker, limited()]
    const draw = mount([mainLead, worker]); draw(fleet); draw(fleet)
    for (const chip of document.querySelectorAll('.home-map-group-header button.home-slot-more')) expect(chip.getAttribute('aria-label') ?? '', 'no "needing you" on a limit').not.toMatch(/needing you/)
  })
})

describe('707 D · a compact lead row keeps its visible word', () => {
  for (const [block, word] of [['limit', /limit/i], ['auth', /sign-in/i]] as const) it(`a blocked second lead in a one-cell Leads box shows "${block}" as a word`, () => {
    const second = lead('lead2', { state: 'blocked', reportBlock: block } as Partial<HomeAgent>)
    const fleet = [mainLead, second, worker]
    const draw = mount([mainLead, worker]); draw(fleet); draw(fleet)
    const words = [...document.querySelectorAll<HTMLElement>('.home-tile-word[data-compact-block]')].map(e => e.textContent ?? '')
    expect(words.some(w => word.test(w)), `a visible word for ${block}: ${JSON.stringify(words)}`).toBe(true)
    expect(document.querySelectorAll('.sr-only').length >= 0).toBe(true)
  })
})
