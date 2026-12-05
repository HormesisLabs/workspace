/** N9 guard (founder, 5 Dec ~07:12Z: "project status bar still seems to get cut on the bottom, icons and everything side text is
 *  cut on the bottom"). A project header is drawn in a <foreignObject> exactly as tall as its band (HomeActivityMap
 *  `projectHeaderSlot`: the project's top to its first group's top, inset 4 + 4), and a foreignObject clips at its box. So
 *  every painted part of the row (the title, every count and word, every icon, every chip frame and button) must lie inside
 *  the band, at every zoom the map allows (home-camera ZOOM_MIN .1 to ZOOM_MAX 3) and every band height a layout can give.
 *
 *  The real map (jsdom → markup, 332's gallery: the project header with every chip) in headless Chromium with the app's CSS.
 *  The band is the header's own (26) and, for the sweep, set to 14 to 40 world px with the header's plan from the real
 *  `headerPresentation` (the same vars ContainerHeader sets). Measured on c553db753 before the fix: band 18 at 70 % put the title
 *  and the counts 0.7 screen px under the band (3.8 world), band 22 the ⧗ pill and "+ Agent" frames 1.3 px.
 *  A part's box is what it may paint: a text run's box (the face's ascent + descent, more than its ink), an icon's box, a framed
 *  chip's border box, each cut by any clipping box inside the header (a Git part that wraps away is not drawn). */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'
import { snapshot } from './card-polish.332.testutil'
import { headerPresentation } from './header-content'

vi.mock('../../stores/gitStatus', async orig => ({ ...(await orig<object>()),
  useGitStatus: (p: string | null | undefined) => (p === '/w/hw' ? { root: '/w/hw', state: 'dirty', branch: 'docs/master-plan-v33', dirtyCount: 6, ahead: 1, behind: 0, worktree: false } : null) }))

const ZOOMS = [3, 2, 1.5, 1.25, 1, .85, .75, .7, .6, .5, .4, .3, .2, .1]
/** World px; 0 = the fixture's own band (26). */
const BANDS = [0, 14, 18, 22, 26, 30, 40]
type Part = { cls: string; text: string; below: number; above: number }
type Fit = { z: number; band: number; fo: number; parts: Part[] }

const FIT = `
  const { z, html, css, band, plan } = input
  await page.setViewportSize({ width: 2400, height: 1800 })
  await page.setContent('<html data-theme="dark"><head><style>'+css+'</style><style>*,*::before,*::after{animation:none!important;transition:none!important} .home-map-shell,.home-work-layout,.home-map-surface{height:auto!important;overflow:visible!important}</style></head><body>'+html+'</body></html>')
  await page.evaluate(() => document.fonts.ready)
  { const vb = await page.evaluate(() => document.querySelector('svg[aria-label="Workspace activity map"]').getAttribute('viewBox').split(/\\s+/).map(Number)); await page.addStyleTag({ content: 'svg[aria-label="Workspace activity map"]{width:' + vb[2] * z + 'px!important;height:' + vb[3] * z + 'px!important}' }) }
  return { z, band, ...(await page.evaluate(({ band, plan }) => {
    const h = document.querySelector('.home-map-project-header[data-container-header]'), fo = h.closest('foreignObject')
    if (band) { fo.setAttribute('height', String(band)); h.style.height = band + 'px'
      for (const [k, v] of Object.entries({ '--header-height': band, '--header-font': plan.font, '--header-icon': plan.icon, '--header-control': plan.control, '--header-line': plan.titleLine, '--header-meta': plan.meta })) h.style.setProperty(k, v + 'px') }
    const f = fo.getBoundingClientRect(), parts = []
    const clip = (el, r) => { let t = r.top, b = r.bottom; for (let c = el.parentElement; c && c !== fo; c = c.parentElement) { const s = getComputedStyle(c); if (s.overflowX !== 'visible' || s.overflowY !== 'visible') { const q = c.getBoundingClientRect(); t = Math.max(t, q.top); b = Math.min(b, q.bottom) } } return b - t > .25 ? { top: t, bottom: b } : null }
    const add = (el, r0, text) => { if (r0.width <= .1 || r0.height <= .1) return
      const s = getComputedStyle(el.nodeType === 1 ? el : el.parentElement); if (s.display === 'none' || s.visibility === 'hidden') return
      // a plain html box paints nothing of its own unless it has a frame or a fill
      if (!text && el.namespaceURI === 'http://www.w3.org/1999/xhtml' && !['IMG', 'I'].includes(el.tagName) && s.borderTopWidth === '0px' && /^(rgba\\(0, 0, 0, 0\\)|transparent)$/.test(s.backgroundColor)) return
      const r = clip(el, r0); if (!r) return
      parts.push({ cls: String((el.getAttribute && el.getAttribute('class')) || el.tagName || el.parentElement.getAttribute('class') || 'text').split(' ')[0], text: (text || '').slice(0, 20), below: +(r.bottom - f.bottom).toFixed(2), above: +(f.top - r.top).toFixed(2) }) }
    const w = document.createTreeWalker(h, NodeFilter.SHOW_TEXT)
    for (let n = w.nextNode(); n; n = w.nextNode()) { if (!n.textContent.trim()) continue; const rg = document.createRange(); rg.selectNodeContents(n); add(n, rg.getBoundingClientRect(), n.textContent.trim()) }
    for (const e of h.querySelectorAll('*')) add(e, e.getBoundingClientRect(), '')
    return { fo: +f.height.toFixed(2), parts }
  }, { band, plan })) }`

let fits: Fit[] = []
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe.skipIf(!chromiumBinary)('N9 guard · every painted part of a project header lies inside its band (zoom .1 → 3, band 14 → 40)', () => {
  beforeAll(async () => {
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    vi.stubGlobal('workspace', {})
    const snaps = ZOOMS.map(z => ({ z, html: snapshot(z) }))
    vi.restoreAllMocks(); vi.unstubAllGlobals()
    const css = await appCss(snaps.map(s => s.html).join('\n'))
    fits = inChromium<Fit>(snaps.flatMap(s => BANDS.map(band => ({ ...s, css, band, plan: headerPresentation(1000, band || 26, s.z, true) }))), FIT)
    if (process.env.N9_OUT) (await import('node:fs')).writeFileSync(process.env.N9_OUT, JSON.stringify(fits, null, 1))
  }, 600_000)

  it('measures the header in every case', () => {
    expect(fits).toHaveLength(ZOOMS.length * BANDS.length)
    for (const f of fits) expect(f.parts.length, `z ${f.z} band ${f.band}`).toBeGreaterThan(3)
  })

  it.each(BANDS.flatMap(b => ZOOMS.map(z => [b, z] as const)))('band %s at %s: nothing is painted past the band\'s top or bottom', (band, z) => {
    const f = fits.find(x => x.z === z && x.band === band)!
    expect(f.parts.filter(p => p.below > .01 || p.above > .01), `band box ${f.fo} screen px`).toEqual([])
  })
})
