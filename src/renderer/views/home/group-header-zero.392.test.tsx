/** 392 (founder, release287: "showing 0 next to groups that do have members"). A group once expanded from collapsed is in
 *  the stored list `home-expanded-agent-groups`; with no idle member its header drew a bare "0" (the "Show idle on map"
 *  button's `idle && …` guard printed the number). A header never draws a number that is not a count of its members.
 *  B1 (the agent's sweep, new in 287): after the compact Arrange most groups are one column wide; their header (257 world px)
 *  was under the 260 px rule for a group's counts, so counts AND the Needs-you badge were hidden. A one-column header shows
 *  its counts at every zoom, and a group's badges are drawn beside its counts, never inside that optional element.
 *  r2 (the agent, REVIEW r1 P1): the header's text buttons keep the old 260 px rule; with the counts' new rule "Show idle on
 *  map" took a one-column header's row, the counts went to 0 px and the name was cut. Measured in Chromium with the app's CSS. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { type HomeAgent } from '../home-map-model'
import { GROUP_REVEAL_MIN_W, headerPresentation } from './header-content'
import { HOME_LAYOUT_KEY } from '../home-layout'
import { notificationCenter } from '../../stores/notificationCenter'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'

vi.setConfig({ testTimeout: 60_000 })
const a = (paneId: string, group: string, state: string): HomeAgent => ({ paneId, sessionId: `s-${paneId}`, tabId: `t-${paneId}`, title: paneId, projectId: 'hw', projectName: 'HormesisWorkspace', group, state } as HomeAgent)
const FLEET: HomeAgent[] = [
  a('hw-pm', 'Lead', 'idle'), a('design-1', 'Design', 'working'), a('fe-1', 'Frontend', 'awaiting'),
  a('test-1', 'Testing', 'idle'), a('test-2', 'Testing', 'working'), a('res-1', 'Research', 'idle'),
]
const prresearch = { runs: [], receipts: [], query: '', now: Date.now(), onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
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
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); notificationCenter.reset() })

// 416: fe-1 needs you because it asked a real question (its awaiting state alone is no hand, no badge, no count).
const askFrontend = () => {
  notificationCenter.reset()
  notificationCenter.record({ id: 'ask-fe-1', attentionKey: 'ask-fe-1', severity: 'warn', title: 'Which shop?', detail: 'Which shop is the export for?', createdAt: Date.now() - 60_000, pending: true,
    source: { paneId: 'fe-1', tabId: 't-fe-1', domainId: 'hw' }, intendedResponder: { kind: 'human', basis: 'question', reason: 'asked the founder' },
    agentNotice: { kind: 'question', paneId: 'fe-1', sessionId: 's-fe-1' } } as never)
}
const mount = () => {
  askFrontend()
  const view = render(<HomeActivityMap {...prresearch} agents={FLEET} />)
  act(() => { for (const cb of observers) cb([{ contentRect: { width: W, height: H } }]) })
  view.rerender(<HomeActivityMap {...prresearch} agents={FLEET} />)
  return view
}
/** Every bare "0" text node inside a project's or group's header that is not one of its icon counts (`hi-num`), with the
 *  element it sits in. A number React printed from a `count && <…/>` guard has no count element around it. */
const strayZeros = (root: HTMLElement) => {
  const out: string[] = []
  for (const header of root.querySelectorAll('[data-container-header]')) {
    const walk = document.createTreeWalker(header, NodeFilter.SHOW_TEXT)
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.textContent?.trim() === '0' && !n.parentElement?.closest('.hi-num')) out.push(`${header.textContent} / ${n.parentElement?.className?.toString() || n.parentElement?.tagName}`)
  }
  return out
}
const expandFromCollapsed = (group: string) => {
  fireEvent.click(screen.getByRole('button', { name: `${group} · Collapse group` }))
  fireEvent.click(screen.getByRole('button', { name: `Expand ${group}` }))
}
const counts = (group: string) => [...document.querySelectorAll('.home-map-group-counts .hi-row')].map(e => e.getAttribute('aria-label') ?? '').find(l => l.startsWith(`${group}:`))

// 357: a group's Needs you is its hand chip (the items, with their list); the counts beside it no longer repeat it as a second mark.
const hand = (group: string) => document.querySelector(`.home-map-group-header .home-dep-pill[data-which="human"][aria-label^="${group}, 1 thing needs you"]`)

it.each([['Design', 'working', 'Design: 1 working'], ['Frontend', 'needing you', undefined]])('a group expanded from collapsed with no idle member (%s: one %s) draws no bare "0"; its count is its member', (group, _state, sentence) => {
  const view = mount()
  expandFromCollapsed(group)
  expect(JSON.parse(localStorage.getItem('home-expanded-agent-groups') ?? '[]').some((k: string) => k.endsWith(`::${group}`)), 'the group is in the stored expanded list').toBe(true)
  expect(strayZeros(view.container)).toEqual([])
  expect(counts(group)).toBe(sentence)
  if (!sentence) expect(hand(group), 'its hand chip says it').not.toBeNull()
  expect(screen.queryByRole('button', { name: `Show idle agents in ${group} on map` })).toBeNull()
})

it('the same group on the next start (the stored list read back) draws no bare "0"', () => {
  const first = mount()
  expandFromCollapsed('Design'); expandFromCollapsed('Frontend')
  const stored = localStorage.getItem('home-expanded-agent-groups')!
  first.unmount(); cleanup()
  localStorage.setItem('home-expanded-agent-groups', stored)
  const view = mount()
  expect(strayZeros(view.container)).toEqual([])
})

it('control: a group with an idle member, expanded from collapsed, keeps "Show idle on map"', () => {
  const view = mount()
  expandFromCollapsed('Testing')
  expect(screen.getByRole('button', { name: 'Show idle agents in Testing on map' })).toBeTruthy()
  expect(strayZeros(view.container)).toEqual([])
  expect(counts('Testing')).toBe('Testing: 1 working, 1 idle')
})

/** A one-column group's header as the compact Arrange draws it (the agent's measurement on his map: 257.35 world px, 34 band). */
const ONE_COLUMN = 257.35
it.each([2, 1, .85, .7, .5, .3, .2])('B1: a one-column group header shows its counts at zoom %s', zoom => {
  expect(headerPresentation(ONE_COLUMN, 34, zoom, false).metadata).toBe(true)
})
it('B1: a header too narrow for a row of counts (half a column) still drresearch them', () => {
  for (const zoom of [1, .7, .3]) expect(headerPresentation(ONE_COLUMN / 2, 34, zoom, false).metadata).toBe(false)
})
it('B1: a group\'s Needs-you badge is not in its optional metadata (the counts hide on a narrow header; the badge never does)', () => {
  mount()
  const header = [...document.querySelectorAll<HTMLElement>('.home-map-group-header')].find(h => h.querySelector('.home-map-group-name')?.textContent === 'Frontend')!
  const pill = header.querySelector<HTMLElement>('.home-dep-pill[data-which="human"]')
  expect(pill, 'Frontend (one agent needing you) has its badge').not.toBeNull()
  expect(pill!.closest('.home-map-group-counts, .home-group-reveal, .home-header-meta'), 'never hidden with the metadata').toBeNull()
  expect(pill!.closest('[data-container-header]')).toBe(header)
  // Its place in the row is the one it had: right after the counts, in the same strip as the name, before the grip.
  expect(pill!.closest('.home-container-grab')).toBe(header.querySelector('.home-map-group-counts')!.parentElement)
  expect(header.querySelector('.home-map-group-counts')!.nextElementSibling).toBe(pill!.closest('.home-dep-badges-inline'))
  const order = [...header.querySelectorAll('.home-map-group-name, .home-dep-pill, .home-header-grip')].map(e => e.className.toString().split(' ')[0])
  expect(order).toEqual(['home-map-group-name', 'home-dep-pill', 'home-header-grip'])
})

it('r2: a group\'s text buttons keep the width rule they had (260 px at max(zoom, 70 %)); the counts have their own', () => {
  expect(GROUP_REVEAL_MIN_W).toBe(260)
  for (const zoom of [2, 1, .7, .5, .3]) for (const w of [120, 180, ONE_COLUMN, 259, 261, 372, 523]) {
    const p = headerPresentation(w, 34, zoom, false)
    expect(p.reveal, `${w} px at ${zoom}`).toBe(w * Math.max(zoom, .7) >= GROUP_REVEAL_MIN_W)
    if (p.reveal) expect(p.metadata, 'a header wide enough for a button shows its counts').toBe(true)
  }
  for (const zoom of [1, .7, .5, .3, .2]) expect(headerPresentation(ONE_COLUMN, 34, zoom, false).reveal, `one column at ${zoom}`).toBe(false)
})

/** The 260 px rule as a number, so these cases mean the same on code that has no such constant (RED on r1). */
const OLD_RULE = 260
type Row = { name: string; width: number; reveal: string | null; metadata: string | null; nameCut: boolean; counts: number; countsWhole: boolean; button: boolean; buttonShown: boolean; pills: number; pillsShown: number }
type Shot = { zoom: number; rows: Row[] }
describe.skipIf(!chromiumBinary)('r2 · one-column headers after Arrange, measured in Chromium with the app\'s CSS', () => {
  let shots: Shot[] = []
  const setup = () => {
    observers.length = 0
    vi.stubGlobal('PointerEvent', MouseEvent)
    vi.stubGlobal('ResizeObserver', class { constructor(cb: typeof observers[number]) { observers.push(cb) } observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    const zero = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: W, height: H, right: W, bottom: H, toJSON() {} } as DOMRect) : zero.call(this) })
  }
  beforeAll(async () => {
    localStorage.clear(); setup()
    // A person's steps: Layout → Arrange, then Research (one idle member), Design and Frontend each collapsed and expanded by
    // the chevron (no stored expanded list before that).
    const first = mount()
    fireEvent.click(screen.getByRole('button', { name: /^Layout/ })); fireEvent.click(document.querySelector('[data-layout-action="arrange"]')!)
    first.rerender(<HomeActivityMap {...prresearch} agents={FLEET} />)
    for (const g of ['Research', 'Design', 'Frontend']) expandFromCollapsed(g)
    first.rerender(<HomeActivityMap {...prresearch} agents={FLEET} />)
    const saved = JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY)!)
    first.unmount(); cleanup()
    const inputs = [1, .53, .26].map(zoom => {
      localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ ...saved, viewport: { ...(saved.viewport ?? { x: 0, y: 0 }), zoom } }))
      const view = mount()
      const html = view.container.querySelector('.home-arrange')?.outerHTML ?? view.container.innerHTML
      view.unmount(); cleanup()
      return { zoom, html, width: 1600, height: 1000 }
    })
    vi.restoreAllMocks(); vi.unstubAllGlobals()
    const css = await appCss(inputs.map(i => i.html).join('\n'))
    shots = inChromium<Shot>(inputs.map(i => ({ ...i, css })), `
      const { zoom, html, css } = input
      await page.setContent('<html data-theme="dark"><head><style>'+css+'</style><style>*,*::before,*::after{animation:none!important;transition:none!important}</style></head><body style="margin:0;background:rgb(var(--bg))"><div style="width:1600px;height:1000px;position:relative">'+html+'</div></body></html>')
      await page.evaluate(() => document.fonts.ready)
      return await page.evaluate(zoom => ({ zoom, rows: [...document.querySelectorAll('.home-map-group-header[data-level="group"]')].map(h => {
        const name = h.querySelector('.home-map-group-name'), counts = h.querySelector('.home-map-group-counts'), items = [...(counts ? counts.querySelectorAll('.hi-count') : [])]
        const button = h.querySelector('.home-group-reveal'), pills = [...h.querySelectorAll('.home-dep-pill')], hr = h.getBoundingClientRect(), cr = counts ? counts.getBoundingClientRect() : hr
        const shown = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'
        const whole = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= cr.left - .5 && r.right <= cr.right + .5 && r.right <= hr.right + .5 }
        return { name: (name ? name.textContent : '') || '', width: +h.parentElement.getAttribute('width'), reveal: h.getAttribute('data-header-reveal'), metadata: h.getAttribute('data-header-metadata'),
          nameCut: !!name && name.scrollWidth > name.clientWidth + .5, counts: items.length, countsWhole: items.length > 0 && items.every(e => shown(e) && whole(e)),
          button: !!button, buttonShown: shown(button), pills: pills.length, pillsShown: pills.filter(p => shown(p) && p.getBoundingClientRect().right <= hr.right + .5).length }
      }) }), zoom)`)
  }, 300_000)
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
  const row = (s: Shot, name: string) => s.rows.find(r => r.name === name)!

  it('the fixture: after Arrange, Research is one column (its header under the buttons\' 260 px) and has the idle button in its markup', () => {
    expect(shots.map(s => s.zoom)).toEqual([1, .53, .26])
    for (const s of shots) { const research = row(s, 'Research'); expect(research, `Research at ${s.zoom}`).toBeTruthy(); expect(research.width).toBeLessThan(OLD_RULE); expect(research.button, 'expanded from collapsed, one idle member').toBe(true) }
  })
  it.each([1, .53, .26])('at %s: Research (expanded, one idle member) keeps its whole count and its whole name; the button does not take the row', zoom => {
    const research = row(shots.find(s => s.zoom === zoom)!, 'Research')
    expect({ nameCut: research.nameCut, countsWhole: research.countsWhole, buttonShown: research.buttonShown }).toEqual({ nameCut: false, countsWhole: true, buttonShown: false })
  })
  it.each([1, .53, .26])('at %s: every one-column header shows whole counts and an uncut name, and Frontend its Needs-you badge', zoom => {
    const s = shots.find(x => x.zoom === zoom)!
    const narrow = s.rows.filter(r => r.width < OLD_RULE && r.counts > 0)
    expect(narrow.length).toBeGreaterThan(2)
    expect(narrow.filter(r => !r.countsWhole || r.nameCut).map(r => r.name)).toEqual([])
    const fe = row(s, 'Frontend'); expect({ pills: fe.pills, shown: fe.pillsShown }).toEqual({ pills: 1, shown: 1 })
  })
})
