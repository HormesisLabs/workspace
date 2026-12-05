/** 424 (founder, 13 Oct on release290: "Selection of agents also is imo still not obvious enough, its hard to seee";
 *  his pick on card 608b0c82: "Gold ring, others dimmed").
 *  Measured before (tmp/next191/424-selection-visible/FACTS.md): a 1.5 px ring in the working colour, the corner tick gone
 *  at 51 % and below, every other card at 85 %.
 *  Rule: the ring is 2.5 screen px at every zoom step, in --selection, and its tick is drawn at every zoom step (tucked
 *  inside the ring's corner where the corner badge would touch a neighbour); everything unselected steps back to
 *  --selection-dim (.52 on dark, .7 on cream) while something is selected, a card already stepped back (asleep, no agent)
 *  only to --selection-dim-rested (.8 / .9), and every dimmed card's name still reads 4.5:1 on its card, in every state and
 *  both themes; a card that needs you is never dimmed; several selected are all full; the sidebar rail, the Work row and
 *  the docked terminal's header carry the same colour.
 *  Three kinds of proof: the stylesheet read as text (tokens, rules); the real map in jsdom (geometry, marks, the tick);
 *  the real map's markup in Chromium under the app's CSS (the per-state contrast: r2, after the agent's review). */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import type { HomeAgent } from '../home-map-model'
import { ACCENT_RAIL } from '../../layouts/sidebarSlots'
import { MARK_TUCKED_HALF_PX, RING_OUTSET_PX, RING_STROKE_PX } from './SelectionLayer'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'
import { useDependencyBadges } from './dependency-badges-store'

vi.setConfig({ testTimeout: 60_000 })
const VIEWS = join(__dirname, '..'), RENDERER = join(VIEWS, '..')
const index = readFileSync(join(RENDERER, 'index.css'), 'utf8')
const read = (f: string) => readFileSync(join(VIEWS, f), 'utf8')
type RGB = [number, number, number]
type Theme = 'dark' | 'light'
const lightAt = index.indexOf(":root[data-theme='light']")
const BLOCKS = { dark: index.slice(0, lightAt), light: index.slice(lightAt, index.indexOf('@layer base')) }
const token = (theme: Theme, name: string): RGB => {
  const m = BLOCKS[theme].match(new RegExp(`--${name}:\\s*(\\d+) (\\d+) (\\d+)`))
  if (!m) throw new Error(`--${name} missing in ${theme}`)
  return [+m[1], +m[2], +m[3]]
}
/** The two 424 declarations: the base one and the cream override. */
const BASE = index.match(/^:root \{ --selection: ([^;]+); --selection-dim: ([\d.]+); --selection-dim-rested: ([\d.]+); \}$/m), CREAM = index.match(/^:root\[data-theme='light'\] \{ --selection: (\d+) (\d+) (\d+); --selection-dim: ([\d.]+); --selection-dim-rested: ([\d.]+); \}$/m)
const selection = (theme: Theme): RGB => theme === 'dark' ? token('dark', 'accent') : CREAM ? [+CREAM[1], +CREAM[2], +CREAM[3]] : token('light', 'accent')
/** NaN when the declaration is missing, so every figure that depends on it fails its own assertion. */
const dim = (theme: Theme) => +((theme === 'light' ? CREAM?.[4] : BASE?.[2]) ?? NaN)
/** r2: the gentler step for a card that is already stepped back (asleep, no agent). */
const dimRested = (theme: Theme) => +((theme === 'light' ? CREAM?.[5] : BASE?.[3]) ?? NaN)
const mix = (a: RGB, pct: number, b: RGB): RGB => a.map((v, i) => v * pct / 100 + b[i] * (1 - pct / 100)) as RGB
const lum = (c: RGB) => c.map(v => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }).reduce((acc, v, i) => acc + v * [0.2126, 0.7152, 0.0722][i], 0)
const ratio = (a: RGB, b: RGB) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
const rules = (css: string, selector: RegExp) => css.replace(/\/\*[\s\S]*?\*\//g, '').split('}').filter(r => selector.test(r)).join('}')

const selectionCss = read('home/selection.css'), layoutCss = read('home-layout.css')
const RING = rules(selectionCss, /\.home-selection-ring \{/), SET = rules(selectionCss, /\.home-selection-set \{/), FRAMES = rules(selectionCss, /\.home-selection-frames rect \{/)
const MARK = rules(read('home/container.css'), /\.home-selection-mark rect \{/)
/** The group box a card sits in: the text colour at 2.7 % on the map ground (computed style in the 424 render). */
const GROUP_WASH = 2.7

describe('424 · the selected mark', () => {
  it('one colour, declared once: the accent on dark, the ring brown on cream', () => {
    expect(BASE, 'the base declaration').toBeTruthy(); expect(CREAM, 'the cream override').toBeTruthy()
    expect(BASE?.[1]).toBe('var(--accent)')
    expect(selection('light')).toEqual([122, 71, 25])
  })
  it('the map ring, its tick and the set box use it, with no per-theme override of their own', () => {
    expect(RING).toMatch(/stroke: rgb\(var\(--selection\)\)/)
    expect(SET).toMatch(/stroke: rgb\(var\(--selection\) \/ \.7\)/)
    expect(MARK).toMatch(/fill: rgb\(var\(--selection\)\)/)
    expect(selectionCss).not.toMatch(/\[data-theme='light'\][^{]*\.home-selection-ring/)
  })
  it('the sidebar rail, the Work row and the docked terminal header carry the same colour', () => {
    expect(ACCENT_RAIL).toContain('bg-[rgb(var(--selection))]')
    const work = readFileSync(join(RENDERER, 'components/workpanel/work-panel.css'), 'utf8')
    expect(rules(work, /\.work-panel-row\[data-related='true'\]:not\(\[data-needs-you\]\)::before \{/)).toMatch(/width: 3px;.*background: rgb\(var\(--selection\)\)/)
    const dock = rules(index, /^\s*\.home-dock-header \{/)
    expect(dock).toMatch(/background-image: linear-gradient\(rgb\(var\(--selection\)\), rgb\(var\(--selection\)\)\)/)
    expect(dock).toMatch(/background-size: 3px 100%/)
  })
  it('the ring is 2.5 screen px whatever the zoom: a non-scaling stroke, never under 2 px', () => {
    expect(FRAMES).toMatch(/vector-effect: non-scaling-stroke/)
    const width = +(RING.match(/stroke-width: ([\d.]+)/)?.[1] ?? 0)
    expect(width).toBeGreaterThanOrEqual(2); expect(width).toBe(2.5)
  })
  it('everything unselected steps back to --selection-dim, with priority; a card that needs you does not', () => {
    const dimRule = rules(layoutCss, /^\s*\.home-arrange \[data-selection-dim='true'\] \{/m)
    expect(dimRule).toMatch(/opacity: var\(--selection-dim\) !important/)
    expect(rules(layoutCss, /\.home-agent-tile\[data-selection-dim='true'\]\[data-work='needs-you'\] \{/)).toMatch(/opacity: 1 !important/)
    // After the general rule, so at equal priority it wins by order as well as by specificity.
    expect(layoutCss.indexOf("[data-selection-dim='true'][data-work='needs-you']")).toBeGreaterThan(layoutCss.indexOf("[data-selection-dim='true'] { opacity: var(--selection-dim)"))
    // .52, not his "50 %" to the digit: at .5 a working card's name measured 4.45:1 on its tinted sheet (the agent's probe).
    expect(dim('dark')).toBe(.52); expect(dim('light')).toBe(.7)
  })
  it('r2: the dim does not stack on a card that is already stepped back (asleep, no agent): a gentler token, declared after the general rule', () => {
    expect(rules(layoutCss, /\.home-agent-tile\[data-selection-dim='true'\]:is\(\[data-asleep\], \[data-no-agent\]\) \{/)).toMatch(/opacity: var\(--selection-dim-rested\) !important/)
    expect(layoutCss.indexOf("[data-selection-dim='true']:is([data-asleep], [data-no-agent])")).toBeGreaterThan(layoutCss.indexOf("[data-selection-dim='true'] { opacity: var(--selection-dim)"))
    for (const theme of ['dark', 'light'] as const) { expect(dimRested(theme), theme).toBeGreaterThan(dim(theme)); expect(dimRested(theme), theme).toBeLessThan(1) }
  })

  describe.each(['dark', 'light'] as const)('%s: stated contrast', theme => {
    const ring = selection(theme), bg = token(theme, 'bg'), panel = token(theme, 'bg-panel'), fg = token(theme, 'fg')
    const ground = mix(fg, GROUP_WASH, bg), a = dim(theme) * 100
    it('the ring: 6.5:1 against the map ground and 6:1 against the group box', () => {
      expect(ratio(ring, bg)).toBeGreaterThanOrEqual(6.5)
      expect(ratio(ring, ground)).toBeGreaterThanOrEqual(6)
    })
    it('the ring: 5.5:1 against the selected card (accent 14 % on the panel)', () => {
      expect(ratio(ring, mix(token(theme, 'accent'), 14, panel))).toBeGreaterThanOrEqual(5.5)
    })
    it('arithmetic, idle card only (every state is measured in Chromium below): a dimmed name reads 4.5:1 on its card, and is really dimmed', () => {
      const name = ratio(mix(fg, a, ground), mix(panel, a, ground))
      expect(name).toBeGreaterThanOrEqual(4.5)
      expect(name, 'a real step back: under half of the undimmed contrast').toBeLessThan(ratio(fg, panel) / 2)
      // The control: cream at dark's .5 would not be readable, which is why the token is per theme.
      if (theme === 'light') expect(ratio(mix(fg, 50, ground), mix(panel, 50, ground))).toBeLessThan(3)
    })
  })
})

const a = (paneId: string, group: string, extra: Partial<HomeAgent> = {}): HomeAgent => ({ paneId, sessionId: `s-${paneId}`, tabId: `t-${paneId}`, title: paneId, projectId: 'p', projectName: 'Project', group, state: 'working', ...extra })
const AGENTS = [a('lead', 'Lead', { agentIdentity: { name: 'lead', role: 'Lead', source: 'user' } as never }), a('alpha', 'Frontend'), a('beta', 'Frontend'), a('gamma', 'Frontend', { state: 'blocked' }), a('delta', 'Backend', { state: 'idle' })]
const base = { runs: [], receipts: [], query: '', now: Date.now(), onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const observers: Array<(e: Array<{ contentRect: { width: number; height: number } }>) => void> = []
const W = 1440, H = 900
beforeEach(() => {
  observers.length = 0; localStorage.clear()
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('ResizeObserver', class { constructor(cb: typeof observers[number]) { observers.push(cb) } observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const zero = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: W, height: H, right: W, bottom: H, toJSON() {} } as DOMRect) : zero.call(this) })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const K = (pane: string) => `node:${JSON.stringify(['pane', pane])}`
const tile = (pane: string) => document.querySelector<SVGGElement>(`[data-home-agent][data-layout-key='${K(pane)}']`)!
function mount() {
  const view = render(<HomeActivityMap {...base} agents={AGENTS} />)
  act(() => { for (const cb of observers) cb([{ contentRect: { width: W, height: H } }]) })
  view.rerender(<HomeActivityMap {...base} agents={AGENTS} />)
}

describe('424 · through the real map', () => {
  it('the ring keeps its screen size from the largest zoom step to the smallest: one ring, 4 screen px outside its card', () => {
    mount()
    fireEvent.click(tile('alpha'))
    const zoom = () => parseInt(document.querySelector('.map-tool-zoom')!.textContent!, 10) / 100
    const outsetPx = () => (Number(document.querySelector(`[data-selection-key='${K('alpha')}'] .home-selection-ring`)!.getAttribute('width')) - Number(tile('alpha').getAttribute('data-world-w'))) / 2 * zoom()
    const seen: number[] = []
    const check = () => { expect(document.querySelectorAll('.home-selection-ring'), `one ring at ${zoom()}`).toHaveLength(1); expect(Math.abs(outsetPx() - RING_OUTSET_PX), `outset at ${zoom()}`).toBeLessThan(.35); seen.push(zoom()) }
    for (let i = 0; i < 12; i++) fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    check()
    for (let i = 0; i < 20; i++) { const before = zoom(); fireEvent.click(screen.getByRole('button', { name: 'Zoom out' })); if (zoom() === before) break; check() }
    expect(Math.max(...seen), 'reached the largest zoom').toBeGreaterThanOrEqual(2.5)
    expect(Math.min(...seen), 'reached the smallest zoom').toBeLessThanOrEqual(.11)
    expect(seen.length).toBeGreaterThanOrEqual(14)
  })

  it('one selected: every other card carries the dim mark, and the one that needs you carries the state that exempts it', () => {
    mount()
    // 416: a card needs you when its pane owns an open Needs-you item (the hand set), not from its state word alone.
    const hand = { id: 'h1', kind: 'approval', paneId: 'gamma', owner: 'gamma', text: 'gamma asks to approve', verb: 'approve', at: Date.now() } as never
    act(() => { useDependencyBadges.setState({ human: new Map([['pane:gamma', [hand]]]), hands: [hand], at: Date.now() }) })
    fireEvent.click(tile('alpha'))
    expect(tile('alpha').getAttribute('data-selection-dim')).toBe('false')
    for (const p of ['beta', 'delta', 'gamma']) expect(tile(p).getAttribute('data-selection-dim'), p).toBe('true')
    expect(tile('gamma').getAttribute('data-work'), 'the exemption in home-layout.css keys on this').toBe('needs-you')
    expect(tile('gamma').classList.contains('home-agent-tile')).toBe(true)
  })

  it('several selected: the whole set is full, the rest is dimmed', () => {
    mount()
    fireEvent.click(tile('alpha')); fireEvent.click(tile('delta'), { shiftKey: true })
    expect(document.querySelectorAll('.home-selection-ring')).toHaveLength(2)
    for (const p of ['alpha', 'delta']) expect(tile(p).getAttribute('data-selection-dim'), p).toBe('false')
    expect(tile('beta').getAttribute('data-selection-dim')).toBe('true')
  })

  // r2 (the agent's probe 1): the tick was dropped wherever the 14 px corner badge would touch a neighbour: 56 % and every
  // zoom below. It is now drawn at every stop: on the corner where it fits, else tucked inside the ring's own corner.
  it('r2: the selected card has its tick at every zoom stop; a tucked tick never reaches past the ring\'s outer edge', () => {
    mount()
    fireEvent.click(tile('alpha'))
    const zoom = () => parseInt(document.querySelector('.map-tool-zoom')!.textContent!, 10) / 100
    const seen: Array<{ zoom: number; ticks: number; mark: string | null }> = []
    const look = () => {
      const marks = document.querySelectorAll('.home-selection-mark'), mark = marks[0]
      seen.push({ zoom: zoom(), ticks: marks.length, mark: mark?.getAttribute('data-mark') ?? null })
      if (mark?.getAttribute('data-mark') !== 'tucked') return
      const [, tx, ty, scale] = mark.getAttribute('transform')!.match(/translate\(([-\d.e]+),([-\d.e]+)\) scale\(([-\d.e]+)\)/)!.map(Number)
      const ring = document.querySelector(`[data-selection-key='${K('alpha')}'] .home-selection-ring`)!
      // World units per screen px, from the ring's own outset (the palette's zoom label is rounded).
      const world = (Number(ring.getAttribute('width')) - Number(tile('alpha').getAttribute('data-world-w'))) / 2 / RING_OUTSET_PX
      const half = 7 * scale / world // the badge is a 14-unit square in its own space
      for (const [centre, line] of [[tx, Number(ring.getAttribute('x'))], [ty, Number(ring.getAttribute('y'))]]) {
        const outer = (centre - line) / world - half // screen px from the ring's line to the tick's outer edge; negative = outside
        expect(outer, `tucked tick's outer edge at ${zoom()}`).toBeCloseTo(-RING_STROKE_PX / 2, 5)
      }
      expect(half, `tucked tick's half-size at ${zoom()}`).toBeCloseTo(MARK_TUCKED_HALF_PX, 5)
    }
    for (let i = 0; i < 12; i++) fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    look()
    for (let i = 0; i < 20; i++) { const before = zoom(); fireEvent.click(screen.getByRole('button', { name: 'Zoom out' })); if (zoom() === before) break; look() }
    expect(seen.filter(s => s.ticks !== 1), 'a tick at every stop').toEqual([])
    expect(seen.length).toBeGreaterThanOrEqual(14)
    // Both forms really occur on this map, so neither branch is untested.
    expect(new Set(seen.map(s => s.mark))).toEqual(new Set(['corner', 'tucked']))
    expect(seen.at(-1), 'tucked at the smallest zoom').toMatchObject({ mark: 'tucked' })
  })
})

/** r3 (the agent): the tick must PAINT. selection.css's `.home-selection-frames rect { fill: none }` tied container.css's
 *  badge fill and, loaded after it, won: the check (--bg) sat on no badge. The real map's markup at a corner stop and at
 *  the smallest (tucked) stop, under the app's CSS in its production order (chromium-page.testutil), both themes: the
 *  badge's computed fill is the selection colour, and both the check on the badge
 *  and the badge on the map ground read at least 3:1 (WCAG 1.4.11, graphics). */
describe('424 r3 · the tick\'s badge paints, at both sizes, in both themes (Chromium, the app\'s CSS)', () => {
  it.skipIf(!chromiumBinary)('the badge is filled with the selection colour; check on badge and badge on ground ≥ 3:1, at the corner and tucked', async () => {
    mount()
    fireEvent.click(tile('alpha'))
    const markup = () => screen.getByLabelText('Workspace activity map').closest('.home-arrange')!.outerHTML
    const kind = () => document.querySelector('.home-selection-mark')?.getAttribute('data-mark')
    for (let i = 0; i < 12; i++) fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(kind()).toBe('corner')
    const corner = markup()
    for (let i = 0; i < 20; i++) fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
    expect(kind()).toBe('tucked')
    const tucked = markup(), css = await appCss(corner + tucked)
    type Out = { theme: Theme; size: string; marks: number; fill: string; check: string; selection: string; width: number; onBadge: number; onGround: number }
    const inputs = (['dark', 'light'] as const).flatMap(theme => [{ theme, size: 'corner', html: corner }, { theme, size: 'tucked', html: tucked }].map(x => ({ ...x, css, wash: GROUP_WASH / 100, width: 1600, height: 1200 })))
    const out = inChromium<Out>(inputs, String.raw`
      await page.setContent('<html data-theme="' + input.theme + '"><style>' + input.css + '</style><style>*,*::before,*::after{animation:none!important;transition:none!important}</style><body><div class="hormesis-home">' + input.html + '</div></body></html>')
      return page.evaluate(({ wash, theme, size }) => {
        const root = getComputedStyle(document.documentElement)
        const rgb = s => { const c = document.createElement('canvas'); c.width = c.height = 1; const x = c.getContext('2d'); x.fillStyle = s; x.fillRect(0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3) }
        const token = k => rgb('rgb(' + root.getPropertyValue(k) + ')'), mix = (a, b, t) => a.map((x, i) => x * t + b[i] * (1 - t))
        const lum = c => c.map(v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4 }).reduce((a, v, i) => a + v * [.2126, .7152, .0722][i], 0)
        const ratio = (a, b) => { const x = [lum(a), lum(b)].sort((p, q) => q - p); return (x[0] + .05) / (x[1] + .05) }
        const marks = document.querySelectorAll('.home-selection-mark'), rect = marks[0].querySelector('rect'), path = marks[0].querySelector('path')
        const fill = getComputedStyle(rect).fill, check = getComputedStyle(path).stroke
        const selection = 'rgb(' + root.getPropertyValue('--selection').trim().split(/\s+/).join(', ') + ')'
        const badge = fill === 'none' ? null : rgb(fill), ground = mix(token('--fg'), token('--bg'), wash)
        return { theme, size, marks: marks.length, fill, check, selection, width: +rect.getBoundingClientRect().width.toFixed(2),
          onBadge: badge ? ratio(rgb(check), badge) : 0, onGround: badge ? ratio(badge, ground) : 0 }
      }, input)`)
    expect(out.map(o => `${o.theme} ${o.size}`)).toEqual(['dark corner', 'dark tucked', 'light corner', 'light tucked'])
    for (const o of out) {
      const at = `${o.theme} ${o.size}`
      expect(o.marks, at).toBe(1)
      expect(o.fill, `${at}: the badge paints`).not.toBe('none')
      expect(o.fill, `${at}: in the selection colour`).toBe(o.selection)
      // Its screen size is asserted on the live map above (this static page does not keep the map's viewport scale).
      expect(o.width, `${at}: the badge is drawn`).toBeGreaterThan(0)
      expect(o.onBadge, `${at}: check on badge`).toBeGreaterThanOrEqual(3)
      expect(o.onGround, `${at}: badge on the map ground`).toBeGreaterThanOrEqual(3)
    }
    if (process.env.SEL424_TICK_OUT) writeFileSync(process.env.SEL424_TICK_OUT, JSON.stringify(out, null, 1))
  }, 120_000)
  it('the badge rule out-ranks the layer\'s blanket `rect { fill: none }`, so load order cannot undo it', () => {
    const css = readFileSync(join(RENDERER, 'views/home/selection.css'), 'utf8')
    expect(css).toMatch(/\.home-arrange \.home-selection-frames rect \{ fill: none;/)
    expect(css).toMatch(/\.home-arrange \.home-selection-frames \.home-selection-mark rect \{ fill: rgb\(var\(--selection\)\); stroke: none; \}/)
  })
})

/** r2 (the agent's probe 2): every card state, under the app's real CSS, in Chromium, both themes. A dimmed card's NAME on
 *  its own card, composited as the browser does it: the sheet at its own opacity over the group box, then the whole tile
 *  at its dim over the group box. `SEL424_OUT=<file>` writes the table. */
describe('424 r2 · every card state stays readable when something else is selected (Chromium, the app\'s CSS)', () => {
  const STATES: HomeAgent[] = [...AGENTS, a('mon', 'Backend', { state: 'monitoring' }), a('sleep', 'Backend', { state: 'asleep', asleep: true } as never),
    a('queued', 'Backend', { state: 'idle', availability: 'launch-deferred' } as never), a('nobody', 'Backend', { state: 'no-agent', noAgent: true })]
  it.skipIf(!chromiumBinary)('working, idle, monitoring, asleep, queued and no-agent names read 4.5:1 or better; needs-you is not dimmed; one tick', async () => {
    const view = render(<HomeActivityMap {...base} agents={STATES} />)
    act(() => { for (const cb of observers) cb([{ contentRect: { width: W, height: H } }]) })
    view.rerender(<HomeActivityMap {...base} agents={STATES} />)
    const hand = { id: 'h1', kind: 'approval', paneId: 'gamma', owner: 'gamma', text: 'gamma asks to approve', verb: 'approve', at: Date.now() } as never
    act(() => { useDependencyBadges.setState({ human: new Map([['pane:gamma', [hand]]]), hands: [hand], at: Date.now() }) })
    fireEvent.click(tile('alpha'))
    const html = screen.getByLabelText('Workspace activity map').closest('.home-arrange')!.outerHTML, css = await appCss(html)
    type Row = { pane: string; work: string; asleep: boolean; noAgent: boolean; dim: string; opacity: number; name: string; fill: string; sheet: number; ratio: number }
    const out = inChromium<{ theme: Theme; rows: Row[]; ring: string; ticks: number }>((['dark', 'light'] as const).map(theme => ({ theme, html, css, wash: GROUP_WASH / 100, width: 1600, height: 1200 })), String.raw`
      await page.setContent('<html data-theme="' + input.theme + '"><style>' + input.css + '</style><style>*,*::before,*::after{animation:none!important;transition:none!important}.home-map-shell,.home-work-layout,.home-map-surface{height:auto!important;overflow:visible!important}</style><body><div class="hormesis-home">' + input.html + '</div></body></html>')
      return page.evaluate(wash => {
        const root = getComputedStyle(document.documentElement)
        const rgb = s => { const c = document.createElement('canvas'); c.width = c.height = 1; const x = c.getContext('2d'); x.fillStyle = s; x.fillRect(0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3) }
        const token = k => rgb('rgb(' + root.getPropertyValue(k) + ')'), mix = (a, b, t) => a.map((x, i) => x * t + b[i] * (1 - t))
        const ground = mix(token('--fg'), token('--bg'), wash)
        const lum = c => c.map(v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4 }).reduce((a, v, i) => a + v * [.2126, .7152, .0722][i], 0)
        const ratio = (a, b) => { const x = [lum(a), lum(b)].sort((p, q) => q - p); return (x[0] + .05) / (x[1] + .05) }
        const rows = [...document.querySelectorAll('[data-home-agent]')].map(t => {
          const name = t.querySelector('.home-card-name-text') || t.querySelector('.home-map-name'), surface = t.querySelector('.home-worker-surface')
          const n = getComputedStyle(name), s = getComputedStyle(surface), opacity = +getComputedStyle(t).opacity, fill = mix(rgb(s.fill), ground, +s.opacity)
          return { pane: JSON.parse(t.getAttribute('data-layout-key').slice(5))[1], work: t.getAttribute('data-work'), asleep: t.hasAttribute('data-asleep'), noAgent: t.hasAttribute('data-no-agent'), dim: t.getAttribute('data-selection-dim'), opacity, name: n.color, fill: s.fill, sheet: +s.opacity, ratio: ratio(mix(rgb(n.color), ground, opacity), mix(fill, ground, opacity)) }
        })
        return { theme: document.documentElement.dataset.theme, rows, ring: getComputedStyle(document.querySelector('.home-selection-ring')).strokeWidth, ticks: document.querySelectorAll('.home-selection-mark').length }
      }, input.wash)`)
    if (process.env.SEL424_OUT) writeFileSync(process.env.SEL424_OUT, JSON.stringify(out, null, 1))
    for (const { theme, rows, ring, ticks } of out) {
      expect(ring, theme).toBe('2.5px'); expect(ticks, theme).toBe(1)
      const row = (pane: string) => rows.find(r => r.pane === pane)!
      // The fixture really holds each state, so no bound below is vacuous.
      expect(rows.map(r => r.pane).sort(), theme).toEqual(STATES.map(s => s.paneId).sort())
      expect(row('alpha'), theme).toMatchObject({ dim: 'false', opacity: 1 })
      expect(row('gamma'), `${theme}: needs you is marked dim and drawn full`).toMatchObject({ work: 'needs-you', dim: 'true', opacity: 1 })
      expect(row('sleep').asleep, theme).toBe(true); expect(row('nobody').noAgent, theme).toBe(true)
      for (const r of rows.filter(r => r.dim === 'true' && r.work !== 'needs-you')) {
        expect(r.opacity, `${theme} ${r.pane}: its step back`).toBeCloseTo(r.asleep || r.noAgent ? dimRested(theme) : dim(theme), 5)
        expect(r.ratio, `${theme} ${r.pane} (${r.work}): name on its card`).toBeGreaterThanOrEqual(4.5)
      }
      // Every state is in the dimmed set that was just measured.
      for (const pane of ['lead', 'beta', 'delta', 'mon', 'sleep', 'queued', 'nobody']) expect(row(pane).dim, `${theme} ${pane}`).toBe('true')
    }
  }, 120_000)
})
