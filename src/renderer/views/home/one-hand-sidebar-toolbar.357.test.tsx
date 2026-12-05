/**
 * 357 r2 (PM ruling, 4 Dec: "one icon language, and the GIF shows the sidebar and the toolbar"). The sidebar row's Needs you
 * was an amber "!" disc and its gone a bare red ring; the Home toolbar's lit Needs-you counter was red where the map's hand
 * chip is gold. Now: the sidebar draws THE hand and the bar's exited glyph, and the lit counter wears the map chip's colours.
 * The glyph rows and the real ResourceStrip in headless Chromium with the app's CSS; `HW_357_SHOTS=<dir>` writes the crops.
 * (The sidebar's own state → glyph decision, with real asks, is one-set.416 and surfaces-nils.416.)
 */
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'
import { GLOW_ROOM } from '../../glow-room.testutil'
import { NeedsGlyph, SidebarStateGlyph, SidebarAsleepGlyph } from '../../components/sidebar/SidebarStateGlyph'
import { ResourceStrip } from './ResourceStrip'
import { HAND_PATHS } from '../../components/icons/home-icons'

afterEach(cleanup)
const Row = ({ name, children }: { name: string; children: React.ReactNode }) => <div data-row={name} style={{ display: 'flex', alignItems: 'center', gap: 8, height: 26, padding: '0 10px', font: '500 13px/1 var(--font-sans, system-ui)', color: 'rgb(var(--fg))' }}>{children}<span>{name}</span></div>

type M = { theme: string; needs: string[]; gone: string | null; lit: { hand: string; num: string; bg: string }; accent: string; alert: string; fg: string; room: { cuts: string[]; seen: string[] } }
describe.skipIf(!chromiumBinary)('357 r2 · the sidebar and the Home toolbar speak the map\'s icon language', () => {
  it('the sidebar\'s Needs you is THE hand, its gone the bar\'s exited glyph; the lit toolbar counter is the map chip\'s gold, not red', async () => {
    const slot = 'w-3 h-3 flex items-center justify-center'
    const { container } = render(<div>
      <div data-shot="sidebar" style={{ width: 220, padding: '6px 0', background: 'rgb(var(--bg))' }}>
        <Row name="Nora C."><span className={`${slot} sidebar-state-glyph`} data-needs-you=""><NeedsGlyph /></span></Row>
        <Row name="Ibrahim K."><SidebarStateGlyph state="working" slotClassName={slot} /></Row>
        <Row name="Mina R."><SidebarStateGlyph state="idle" slotClassName={slot} /></Row>
        <Row name="Timo Y."><SidebarStateGlyph state="gone" slotClassName={slot} /></Row>
        <Row name="Jules D."><SidebarAsleepGlyph slotClassName={slot} /></Row>
      </div>
      <div data-shot="toolbar" className="home-map-toolbar" style={{ display: 'inline-flex', padding: 8, background: 'rgb(var(--bg))' }}><ResourceStrip counts={{ working: 3, waiting: 1, needs: 6, shipped: 2 }} onPick={vi.fn()} /></div>
    </div>)
    const html = container.innerHTML, css = await appCss(html), shots = process.env.HW_357_SHOTS ?? null, tag = process.env.HW_357_TAG ?? 'after'
    const results = inChromium<M>((['dark', 'light'] as const).map(theme => ({ html, css, theme, shots, tag, room: GLOW_ROOM })), `
      await page.setViewportSize({ width: 600, height: 400 })
      await page.setContent('<html data-theme="'+input.theme+'"><head><style>'+input.css+'</style></head><body style="margin:0;background:rgb(var(--bg))"><div style="display:flex;flex-direction:column;align-items:flex-start;gap:16px;padding:16px">'+input.html+'</div></body></html>')
      await page.evaluate(() => document.fonts.ready)
      const m = await page.evaluate(theme => {
        const cs = (e, p) => getComputedStyle(e)[p], probe = v => { const d = document.createElement('i'); d.style.color = 'rgb(var(' + v + '))'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c }
        const lit = document.querySelector('.rts-counter[data-k="needs"]')
        return { theme, needs: [...document.querySelectorAll('[data-row="Nora C."] svg path')].map(p => p.getAttribute('d')), gone: document.querySelector('[data-row="Timo Y."] svg')?.getAttribute('data-icon') ?? null,
          lit: { hand: cs(lit.querySelector('.hi'), 'color'), num: cs(lit.querySelector('.rts-num'), 'color'), bg: cs(lit, 'backgroundColor') }, accent: probe('--accent'), alert: probe('--alert'), fg: probe('--fg') }
      }, input.theme)
      m.room = await page.evaluate('(' + input.room + ')(null)') // 357 Part 5: no glow cut by a box
      if (input.shots) for (const k of ['sidebar', 'toolbar']) for (const z of [1, 2]) {
        await page.evaluate(z => { document.body.style.zoom = String(z) }, z)
        await page.locator('[data-shot="' + k + '"]').screenshot({ path: input.shots + '/' + k + '-' + input.tag + '-' + input.theme + '-' + z + 'x.png' })
      }
      return m`)
    expect(results).toHaveLength(2)
    for (const m of results) {
      expect(m.room.cuts, `${m.theme}: glows cut by a box in the sidebar and toolbar (${m.room.seen.join(', ') || 'none drawn'})`).toEqual([])
      expect(m.needs, `${m.theme}: the sidebar's Needs you`).toEqual([...HAND_PATHS])
      expect(m.gone, `${m.theme}: the sidebar's gone`).toBe('exited')
      expect(m.lit.hand, `${m.theme}: the lit counter's hand is the map chip's accent`).toBe(m.accent)
      expect(m.lit.num, `${m.theme}: the lit counter's number is text-coloured`).toBe(m.fg)
      expect([m.lit.hand, m.lit.num], `${m.theme}: nothing on the lit counter is the error red`).not.toContain(m.alert)
    }
  }, 120_000)
})
