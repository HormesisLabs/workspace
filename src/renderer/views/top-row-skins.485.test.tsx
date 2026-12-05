/** 485 A5 (the agent (2), AUDIT.md "One chip, one counter"; still 05): the top row had three button skins — boxed counters,
 *  `Legend` / `Layout ▾` as text in two colours (Legend in --fg, the Messages label in --fg-muted) and the Messages window as a
 *  boxed select. Two skins now: the counters (boxed) and text buttons — bare, --fg-muted, one 28 px row. The Find field
 *  is 477's and stays as it is until 477 merges. The real map's toolbar (jsdom render), the app's CSS, headless Chromium. */
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import { birdBite, NOW } from './home-layout-invariants.fixtures'
import { appCss, chromiumBinary, inChromium } from './home/chromium-page.testutil'

afterEach(cleanup)
type Skin = { border: string; bg: string; color: string; height: number }
type Out = { theme: string; muted: string; legend: Skin; layout: Skin; select: Skin; label: string }

describe.skipIf(!chromiumBinary)('485 A5 · the top row: counters and text buttons, nothing else', () => {
  it('Legend, the Messages window and Layout are one text-button skin, dark and light', async () => {
    const s = birdBite()
    const v = render(<HomeActivityMap runs={s.runs} agents={s.agents} receipts={s.receipts} recent={s.options.recent ?? {}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
    const html = v.container.innerHTML
    expect(html, 'the toolbar rendered').toContain('home-map-toolbar')
    const css = await appCss(html)
    const out = inChromium<Out>(['dark', 'light'].map(theme => ({ theme, css, html, width: 1920, height: 300 })), String.raw`
      await page.setContent('<html data-theme="' + input.theme + '"><style>' + input.css + '</style><body style="margin:0;background:rgb(var(--bg));color:rgb(var(--fg))">' + input.html + '</body></html>')
      return page.evaluate(theme => {
        const skin = e => { const s = getComputedStyle(e); return { border: s.borderTopWidth, bg: s.backgroundColor, color: s.color, height: +e.getBoundingClientRect().height.toFixed(2) } }
        const probe = document.createElement('i'); probe.style.color = 'rgb(var(--fg-muted))'; document.body.append(probe)
        const legend = [...document.querySelectorAll('.home-map-toolbar button')].find(b => b.textContent.trim() === 'Legend')
        return { theme, muted: getComputedStyle(probe).color, legend: skin(legend), layout: skin(document.querySelector('.home-map-toolbar .home-layout-menu > button')),
          select: skin(document.querySelector('.home-map-toolbar .home-map-select')), label: getComputedStyle(document.querySelector('.home-map-select').parentElement).color }
      }, input.theme)`)
    for (const o of out) {
      for (const [k, s] of [['Legend', o.legend], ['Layout', o.layout], ['the Messages window', o.select]] as const)
        expect.soft({ border: s.border, bg: s.bg, color: s.color, height: s.height }, `${o.theme}: ${k} is a text button`).toEqual({ border: '0px', bg: 'rgba(0, 0, 0, 0)', color: o.muted, height: 28 })
      expect.soft(o.label, `${o.theme}: the "Messages" label in the same ink`).toBe(o.muted)
    }
  })
})
