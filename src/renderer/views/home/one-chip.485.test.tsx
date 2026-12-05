/** 485 batch A (the agent (2), AUDIT.md "One chip, one counter"), in Chromium under the app's CSS:
 *  A1 (the agent's ruling, 24 Oct): the ⧗ waits pill KEEPS its outline. The audit had it bare like ● 1 ○ 6, but in a project
 *     header the waiting tally "⧗ 1" and the waits pill "⧗ 6" then read as the same thing, and the pill is a different
 *     kind of thing: a button that opens the waits list. The counts stay bare; ✋ keeps its needs-you fill;
 *  A2 a header's text buttons ("Show 1 idle", "+1 more") are one button: one height, radius, border, fill and type size;
 *  A3 a project header reads in three clusters — the state counters, the capacity (☾), the Git chip — with twice the gap
 *     between two clusters as inside one (it ran on: eight items at one gap); the Pulse chip takes A2's button skin;
 *  A4 the top bar's numbers are in the UI face with tabular figures, not monospace (a slashed zero read as another font). */
import { describe, expect, it, vi } from 'vitest'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'
import { GIT_PROJECT_PATH, gitReading, snapshot } from './card-polish.332.testutil'

vi.mock('../../stores/gitStatus', async orig => ({ ...(await orig<object>()), useGitStatus: (p: string | null | undefined) => (p === GIT_PROJECT_PATH ? gitReading() : null) }))

const ICON = '<svg class="hi" viewBox="0 0 16 16"><circle cx="8" cy="8" r="5"/></svg>'
const HEADER = `<div class="home-arrange" style="--map-zoom: 1">
  <div class="home-map-group-header" data-container-header data-polish style="display: flex; width: 640px; --header-meta: 10px; --header-font: 11px; --header-line: 13.75px; --header-height: 24px; --header-control: 16px; --header-icon: 12px">
    <span class="home-header-slot"></span>
    <span class="home-container-grab">
      <span class="home-map-group-name">Backend</span>
      <span class="home-map-group-counts"><span class="hi-row"><span class="hi-count" data-k="idle">${ICON}<span class="hi-num">6</span></span></span></span>
      <span class="home-dep-badges-inline"><button class="home-dep-pill" data-which="agent">${ICON}<span>1</span></button><button class="home-dep-pill" data-which="human">${ICON}<span>2</span></button></span>
    </span>
    <button class="home-group-reveal">Show 1 idle</button>
    <button class="home-slot-more home-slot-more-inline home-slot-always"><span class="home-slot-more-n">+1</span> more</button>
    <button class="pulse-map-chip"><i class="pulse-map-dot"></i>Pulse · <span data-k="you">2 for you</span></button>
  </div>
</div>`
const TOP = `<div class="rts-strip"><div class="rts-counters"><button class="rts-counter" data-k="working">${ICON}<span class="rts-num">0</span></button></div></div>
<div class="home-map-toolbar"><span class="home-toolbar-item"><button class="home-drawer-chip">${ICON}<span class="home-drawer-chip-n">0</span><span>open</span></button></span></div>`

type Skin = { border: string; borderColor: string; bg: string; pad: string; font: string; weight: string; height: number; radius: string; family: string; numeric: string }
type Out = { theme: string; count: Skin; agent: Skin; human: Skin; reveal: Skin; more: Skin; pulse: Skin; moreN: string; moreText: string; rts: Skin; drawer: Skin }

describe.skipIf(!chromiumBinary)('485 A · one chip, one counter', () => {
  it('A1 one counter skin (⧗ bare, ✋ filled) · A2 one header-button skin · A4 UI-face tabular numbers, dark and light', async () => {
    const css = await appCss(HEADER + TOP)
    const out = inChromium<Out>(['dark', 'light'].map(theme => ({ theme, css, html: HEADER + TOP })), String.raw`
      await page.setContent('<html data-theme="' + input.theme + '"><style>' + input.css + '</style><body>' + input.html + '</body></html>')
      return page.evaluate(theme => {
        const skin = sel => { const e = document.querySelector(sel), s = getComputedStyle(e); return { border: s.borderTopWidth + ' ' + s.borderTopStyle, borderColor: s.borderTopColor, bg: s.backgroundColor, pad: s.paddingLeft, font: s.fontSize, weight: s.fontWeight, height: +e.getBoundingClientRect().height.toFixed(2), radius: s.borderTopLeftRadius, family: s.fontFamily, numeric: s.fontVariantNumeric } }
        return { theme, count: skin('.hi-count'), agent: skin('.home-dep-pill[data-which="agent"]'), human: skin('.home-dep-pill[data-which="human"]'), reveal: skin('.home-group-reveal'), more: skin('.home-slot-more-inline'), pulse: skin('.pulse-map-chip'),
          moreN: getComputedStyle(document.querySelector('.home-slot-more-n')).fontWeight, moreText: document.querySelector('.home-slot-more-inline').innerText, rts: skin('.rts-num'), drawer: skin('.home-drawer-chip-n') }
      }, input.theme)`)
    for (const o of out) {
      expect.soft(o.count.border, `${o.theme} A1: the counts are bare`).toBe('0px none')
      expect.soft(o.agent.border, `${o.theme} A1: the ⧗ waits pill keeps its outline (it opens the waits list)`).toBe('1px solid')
      expect.soft(o.human.bg, `${o.theme} A1: ✋ keeps its fill`).not.toBe('rgba(0, 0, 0, 0)')
      const button = (s: Skin) => ({ border: s.border, borderColor: s.borderColor, bg: s.bg, pad: s.pad, font: s.font, weight: s.weight, height: s.height, radius: s.radius })
      expect.soft(button(o.reveal), `${o.theme} A2: "Show 1 idle" and "+1 more" are one button skin`).toEqual(button(o.more))
      expect.soft(button(o.pulse), `${o.theme} A3: the Pulse chip is a header button`).toEqual(button(o.more))
      expect.soft([o.more.height, o.more.radius, o.more.pad, o.more.font], `${o.theme} A2: the card chip's box`).toEqual([18, '5px', '5px', '10.5px'])
      expect.soft(o.more.border, `${o.theme} A2: one hairline`).toBe('1px solid')
      expect.soft(+o.moreN, `${o.theme} A2: the count bold, the words regular`).toBeGreaterThan(+o.more.weight)
      expect.soft(o.moreText, `${o.theme} A2: the words keep their space after the bold count`).toBe('+1 more')
      for (const [k, s] of [['rts', o.rts], ['drawer', o.drawer]] as const) {
        expect.soft(s.family, `${o.theme} A4: ${k} numbers in the UI face`).not.toMatch(/mono|Menlo|SF Mono/i)
        expect.soft(s.numeric, `${o.theme} A4: ${k} tabular figures`).toContain('tabular-nums')
      }
    }
  })

  it('A3 the project header in three clusters (counters, capacity, Git), twice the gap between them', async () => {
    const html = snapshot(1), css = await appCss(html)
    const [o] = inChromium<{ order: string[]; gaps: Array<{ a: string; b: string; gap: number }> }>([{ html, css, width: 1600, height: 900 }], String.raw`
      await page.setContent('<html data-theme="dark"><head><style>' + input.css + '</style><style>*,*::before,*::after{animation:none!important;transition:none!important} .home-map-shell,.home-work-layout,.home-map-surface{height:auto!important;overflow:visible!important} .home-map-surface>svg{overflow:visible!important}</style></head><body style="margin:0;background:rgb(var(--bg))"><div class="hormesis-home" style="width:2400px;height:1800px;position:relative">' + input.html + '</div></body></html>')
      await page.evaluate(() => document.fonts.ready)
      const vb = await page.evaluate(() => document.querySelector('svg[aria-label="Workspace activity map"]').getAttribute('viewBox').split(/\s+/).map(Number))
      await page.addStyleTag({ content: 'svg[aria-label="Workspace activity map"]{width:' + vb[2] + 'px!important;height:' + vb[3] + 'px!important;overflow:visible!important}' })
      return page.evaluate(() => {
        const meta = document.querySelector('.home-map-project-header .home-header-meta')
        const kids = [...meta.children].filter(e => e.getClientRects().length && e.getBoundingClientRect().width > 0), name = e => e.classList[0]
        return { order: kids.map(name), gaps: kids.slice(1).map((e, i) => ({ a: name(kids[i]), b: name(e), gap: +(e.getBoundingClientRect().left - kids[i].getBoundingClientRect().right).toFixed(2) })) }
      })`)
    const at = (c: string) => o.order.indexOf(c)
    expect(['home-map-tally', 'home-dep-badges-inline', 'home-asleep-chip', 'git-chip'].map(at).every(i => i >= 0), `the gallery header has every cluster: ${o.order.join(' ')}`).toBe(true)
    expect(at('home-map-tally') < at('home-asleep-chip') && at('home-dep-badges-inline') < at('home-asleep-chip') && at('home-asleep-chip') < at('git-chip'), `reading order: ${o.order.join(' ')}`).toBe(true)
    const gap = (a: string, b: string) => o.gaps.find(g => g.a === a && g.b === b)?.gap
    const inside = gap('home-map-tally', 'home-dep-badges-inline')!, between = [gap('home-dep-badges-inline', 'home-asleep-chip'), gap('home-asleep-chip', 'git-chip')]
    expect(inside, 'a gap inside the counters').toBeGreaterThan(0)
    for (const b of between) expect(b, `between two clusters: twice the gap inside one (${inside})`).toBeCloseTo(inside * 2, 0)
  })
})
