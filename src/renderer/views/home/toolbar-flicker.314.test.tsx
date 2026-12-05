/** 314 (founder, 3 Oct, on release265): the map toolbar's count chips flickered. Measured on a founder-scale rig (62 agents,
 *  44 past runs, 15 open; tmp/next191/314-toolbar-flicker): the counters' target was always the fleet's count, but the
 *  NUMBER drawn was a second, animated copy of it. Its count-up loop restarted on every host render (a fresh `counts`
 *  object each time) and the loops it failed to cancel kept chasing stale targets, so a 9 → 8 change drew 9 → 10 → 9 → 8
 *  and a 7 → 9 change drew 7 → 5 → 7 → 8 → 9; every change also replayed a 1.1 s glow (lit 34 % of the minute), and the
 *  chip grew 4.4 px between 9 and 10, shifting every chip after it. Now: the chip draws the count itself (one source),
 *  nothing animates on a change, and digits sit in a fixed tabular box, so a count that changes just changes. */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DrawerChip, type HomeDrawerSpec } from './HomeDrawer'
import { ResourceStrip } from './ResourceStrip'
import type { Counts } from './resource-strip-model'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'

afterEach(() => cleanup())
const counts = (working: number, rest: Partial<Counts> = {}): Counts => ({ working, waiting: 0, needs: 0, shipped: 0, ...rest })

describe('314 the counters draw the count, not an animated copy of it', () => {
  // Frames are stepped by hand (16 ms each): jsdom's own first frame arrives ~1 s late, which hides any per-frame drawing.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setTimeout', 'clearTimeout', 'Date'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('over host re-renders every frame, the working chip only ever shows the counts it was given, in order, in one element', () => {
    // The host (HomeActivityMap) hands the strip a NEW counts object on every render; a working fleet re-renders it
    // every pane poll and more. Re-render every frame while the count moves 9 → 8 → 10 → 3.
    const targets = [9, 8, 10, 3]
    const view = render(<ResourceStrip counts={counts(9)} onPick={() => {}} />)
    const chip = view.container.querySelector<HTMLElement>('.rts-counter[data-k="working"]')!
    const num = () => chip.querySelector('.rts-num')?.textContent ?? ''
    const seen: string[] = [num()], marks: string[] = []
    const sample = () => {
      if (seen.at(-1) !== num()) seen.push(num())
      // data-menu-label (432b) is the counter's fixed name in the "⋯" menu, not a state mark.
      for (const a of chip.getAttributeNames()) if (a.startsWith('data-') && !['data-k', 'data-zero', 'data-lit', 'data-menu-label'].includes(a) && !marks.includes(a)) marks.push(a)
    }
    for (const target of targets) {
      for (let i = 0; i < 40; i++) {
        act(() => { view.rerender(<ResourceStrip counts={counts(target)} onPick={() => {}} />) }); sample()
        act(() => { vi.advanceTimersByTime(16) }); sample()
      }
      expect(num(), `settled on ${target}`).toBe(String(target))
    }
    expect(seen, 'every number the chip drew').toEqual(targets.map(String))
    expect(marks, 'no glow / changed state on the chip').toEqual([])
    expect(view.container.querySelector('.rts-counter[data-k="working"]'), 'the same element throughout (no remount)').toBe(chip)
  })

  it('a change is drawn on the same commit: the number equals the aria-label count right after the update', () => {
    const view = render(<ResourceStrip counts={counts(9)} onPick={() => {}} />)
    act(() => { view.rerender(<ResourceStrip counts={counts(13, { needs: 2 })} onPick={() => {}} />) })
    for (const chip of view.container.querySelectorAll<HTMLElement>('.rts-counter'))
      expect(chip.querySelector('.rts-num')?.textContent, chip.dataset.k).toBe(String(parseInt(chip.getAttribute('aria-label')!)))
  })
})

// Chromium with the app's CSS: geometry and animation of the real chips, in the toolbar row's own markup.
type Probe = { case: string; boxes: { k: string; x: number; w: number; tabular: boolean }[]; motion: { k: string; anim: string; afterAnim: string; transition: string }[] }
let probes: Probe[] = []
const runs = (n: number): HomeDrawerSpec => ({ id: 'runs', title: 'Past runs', unit: 'past runs', icon: 'schedule', count: n, hint: 'past runs', empty: 'None.', groups: [] })
const open = (n: number): HomeDrawerSpec => ({ id: 'requests', title: 'Open requests', unit: 'open', icon: 'sends-to', count: n, hint: 'open requests', empty: 'None.', groups: [] })
const tasks = (n: number): HomeDrawerSpec => ({ id: 'tasks', title: 'Tasks', unit: 'tasks', icon: 'running', count: n, hint: 'tasks', empty: 'None.', groups: [] })

async function rowMarkup(c: Counts, d: [number, number, number], change?: Counts): Promise<string> {
  const row = (k: Counts) => <div className="home-map-shell"><div className="home-map-toolbar">
    <div className="home-toolbar-item" data-toolbar-item="counts"><ResourceStrip counts={k} onPick={() => {}} /></div>
    <div className="home-toolbar-item" data-toolbar-item="drawer-tasks"><DrawerChip spec={tasks(d[0])} open={false} onToggle={() => {}} /></div>
    <div className="home-toolbar-item" data-toolbar-item="drawer-requests"><DrawerChip spec={open(d[1])} open={false} onToggle={() => {}} /></div>
    <div className="home-toolbar-item" data-toolbar-item="drawer-runs"><DrawerChip spec={runs(d[2])} open={false} onToggle={() => {}} /></div>
  </div></div>
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setTimeout', 'clearTimeout', 'Date'] })
  try {
    const view = render(row(c))
    // A live change, as the host makes it; the markup is taken one frame later (the strip has reacted to it).
    if (change) { act(() => { view.rerender(row(change)) }); act(() => { vi.advanceTimersByTime(16) }) }
    const html = view.container.innerHTML
    view.unmount()
    return html
  } finally { vi.useRealTimers() }
}

describe.skipIf(!chromiumBinary)('314 the chips in Chromium with the app CSS', () => {
  beforeAll(async () => {
    const cases: [string, string][] = [
      ['one digit', await rowMarkup(counts(9), [9, 9, 9])],
      ['two digits', await rowMarkup(counts(10, { waiting: 10, needs: 10, shipped: 10 }), [11, 15, 44])],
      ['founder max', await rowMarkup(counts(60, { waiting: 60, needs: 60, shipped: 60 }), [99, 99, 99])],
      ['three-digit lists', await rowMarkup(counts(9), [100, 250, 999])],
      ['right after a change', await rowMarkup(counts(9), [11, 15, 44], counts(10, { needs: 1 }))],
    ]
    const css = await appCss(cases.map(c => c[1]).join(''))
    probes = inChromium<Probe>(cases.map(([name, html]) => ({ name, html, css, width: 1512, height: 120 })), `
      await page.setContent('<html data-theme="dark"><head><style>'+input.css+'</style></head><body style="margin:0;background:rgb(var(--bg));font-family:system-ui"><div style="width:1512px">'+input.html+'</div></body></html>')
      await page.waitForTimeout(50)
      return await page.evaluate(name => {
        const chips = [...document.querySelectorAll('.rts-counter, .home-drawer-chip')]
        const key = el => el.dataset.k ? 'counter:' + el.dataset.k : 'drawer:' + el.dataset.drawer
        const boxes = chips.map(el => { const r = el.getBoundingClientRect(), n = el.querySelector('.rts-num, .home-drawer-chip-n'); return { k: key(el), x: r.x, w: r.width, tabular: getComputedStyle(n).fontVariantNumeric.includes('tabular-nums') } })
        const motion = chips.flatMap(el => [el, el.querySelector('.rts-num, .home-drawer-chip-n')].map((e, i) => ({ k: key(el) + (i ? ' number' : ''), anim: getComputedStyle(e).animationName, afterAnim: getComputedStyle(e, '::after').animationName, transition: getComputedStyle(e).transitionDuration })))
        return { case: name, boxes, motion }
      }, input.name)`)
  }, 150000)

  it('digits never move the layout: every chip has the same width and x at 1, 2 (and, for lists, 3) digits', () => {
    expect(probes).toHaveLength(5)
    // Exact (to 0.01 px): the number box has 1 px headroom over the glyph advances. Before 314 the jump was 4.34 px.
    const [base, ...rest] = probes, TOL = 0.01
    for (const p of rest) for (const b of p.boxes) {
      const o = base.boxes.find(x => x.k === b.k)!
      expect(Math.abs(b.w - o.w), `${p.case}: ${b.k} width ${o.w} → ${b.w}`).toBeLessThan(TOL)
      expect(Math.abs(b.x - o.x), `${p.case}: ${b.k} x ${o.x} → ${b.x}`).toBeLessThan(TOL)
    }
  })
  it('every count is tabular figures', () => {
    for (const p of probes) for (const b of p.boxes) expect(b.tabular, `${p.case}: ${b.k}`).toBe(true)
  })
  it('nothing animates or transitions on a value change (right after one, too)', () => {
    for (const p of probes) for (const m of p.motion) {
      expect(m.anim, `${p.case}: ${m.k} animation`).toBe('none')
      expect(m.afterAnim, `${p.case}: ${m.k} ::after animation`).toBe('none')
      expect(m.transition, `${p.case}: ${m.k} transition`).toBe('0s')
    }
  })
})
