/** 332 r3 guard (the agent, VERDICT-r2, 6 Oct): the project header's chips never run past the metadata's clip. r2's one header
 *  chip gave every chip, the bare ones too, .4 × meta padding and `flex: none`, so on the founder's header (HormesisWorkspace ·
 *  main · six changes · two ahead) the Git branch was cut 20.4 px at 70 %, where 272 drew it whole. The header did not grow;
 *  the chips must fit in what they fitted before.
 *
 *  The real map (jsdom → markup) in headless Chromium with the app's CSS, at 100 / 85 / 70 / 60 / 50 %, dark and light:
 *  - every visible part of every header chip (text, glyph, the dirty dot) ends inside `.home-header-meta`'s clip (≤ .5 px);
 *  - the founder's branch "main" is drawn whole, on its chip's visible line, at every zoom;
 *  - a long branch name gives way inside the chip (ellipsis, or its part wraps out of the chip whole), never past the clip. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'
import { snapshot } from './card-polish.332.testutil'

const git = vi.hoisted(() => ({ branch: 'main' }))
vi.mock('../../stores/gitStatus', async orig => ({ ...(await orig<object>()),
  useGitStatus: (p: string | null | undefined) => (p === '/w/hw' ? { root: '/w/hw', state: 'dirty', branch: git.branch, dirtyCount: 6, ahead: 2, behind: 0, worktree: false } : null) }))

const ZOOMS = [1, .85, .7, .6, .5]
const THEMES = ['dark', 'light'] as const
const BRANCHES = ['main', 'feature/lane-332-header-chip-fit-with-a-long-name'] as const
type Part = { cls: string; text: string; right: number; over: number }
type Fit = { z: number; theme: string; branch: string; metaRight: number; parts: Part[]; branchEl: { text: string; whole: boolean; onLine: boolean; right: number } | null }

const FIT = `
  const { z, html, css, theme, branch } = input
  await page.setViewportSize({ width: 2400, height: 1800 })
  await page.setContent('<html data-theme="'+theme+'"><head><style>'+css+'</style><style>*,*::before,*::after{animation:none!important;transition:none!important} .home-map-shell,.home-work-layout,.home-map-surface{height:auto!important;overflow:visible!important} .home-map-surface>svg{width:900px!important;height:550px!important;overflow:visible!important} .home-minimap,.home-viewport-marker{display:none!important} .home-enter-scale{opacity:1!important}</style></head><body style="margin:0;background:rgb(var(--bg))"><div class="hormesis-home" style="width:2400px;height:1800px;position:relative">'+html+'</div></body></html>')
  await page.evaluate(() => document.fonts.ready)
  return { z, theme, branch, ...(await page.evaluate(() => {
    const h = document.querySelector('.home-map-project-header[data-container-header]'), meta = h && h.querySelector('.home-header-meta')
    if (!meta) return { metaRight: 0, parts: [], branchEl: null }
    const m = meta.getBoundingClientRect()
    const shown = e => { const s = getComputedStyle(e), r = e.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > .1 && r.height > .1 }
    // What a part PAINTS: its rect cut by every clipping ancestor inside the meta (the branch's own ellipsis box, the Git chip's
    // one visible line). Nothing left (a wrapped Git part) is not drawn; whatever is left must end inside the meta's clip.
    const painted = (el, r) => { let l = r.left, t = r.top, rt = r.right, b = r.bottom
      for (let c = el; c && c !== meta; c = c.parentElement) { const s = getComputedStyle(c); if (s.overflowX !== 'visible' || s.overflowY !== 'visible') { const q = c.getBoundingClientRect(); l = Math.max(l, q.left); t = Math.max(t, q.top); rt = Math.min(rt, q.right); b = Math.min(b, q.bottom) } }
      return rt - l > .5 && b - t > .5 ? { left: l, right: rt } : null }
    const parts = []
    const add = (el, r, text) => { if (r.width <= .1 || r.height <= .1 || !shown(el)) return
      const p = painted(el.tagName && el.namespaceURI === 'http://www.w3.org/1999/xhtml' && text ? el : el.parentElement, r); if (!p) return
      parts.push({ cls: (el.getAttribute('class') || el.tagName).split(' ')[0], text: text.slice(0, 24), right: +p.right.toFixed(2), over: +Math.max(0, p.right - m.right).toFixed(2) }) }
    // Every painted text run (a Range over its text node: the glyphs, not the box), every glyph and the dirty dot.
    const walk = document.createTreeWalker(meta, NodeFilter.SHOW_TEXT)
    for (let n = walk.nextNode(); n; n = walk.nextNode()) { if (!n.textContent.trim()) continue; const rg = document.createRange(); rg.selectNodeContents(n); add(n.parentElement, rg.getBoundingClientRect(), n.textContent.trim()) }
    // (an svg nested in another svg of the meta is part of that glyph; the header itself sits in the map's svg via a foreignObject)
    for (const e of meta.querySelectorAll('svg, img, .git-chip-dot')) { const outer = e.parentElement.closest('svg'); if (!outer || !meta.contains(outer)) add(e, e.getBoundingClientRect(), '') }
    const b = meta.querySelector('.git-chip-branch')
    const branchEl = b ? { text: b.textContent, whole: b.scrollWidth <= b.clientWidth + 1, onLine: shown(b) && !!painted(b.parentElement, b.getBoundingClientRect()), right: +b.getBoundingClientRect().right.toFixed(2) } : null
    return { metaRight: +m.right.toFixed(2), parts, branchEl }
  })) }`

let fits: Fit[] = []
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe.skipIf(!chromiumBinary)('332 guard · the project header\'s chips fit its metadata clip (100 → 50 %, both themes, short and long branch)', () => {
  beforeAll(async () => {
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    vi.stubGlobal('workspace', {})
    const snaps = BRANCHES.flatMap(branch => ZOOMS.map(z => { git.branch = branch; return { z, branch, html: snapshot(z) } }))
    git.branch = 'main'
    vi.restoreAllMocks(); vi.unstubAllGlobals()
    const css = await appCss(snaps.map(s => s.html).join('\n'))
    fits = inChromium<Fit>(THEMES.flatMap(theme => snaps.map(s => ({ ...s, theme, css }))), FIT)
    if (process.env.FIT_OUT) (await import('node:fs')).writeFileSync(process.env.FIT_OUT, JSON.stringify(fits, null, 1))
  }, 600_000)

  it('measures the project header in every case', () => {
    expect(fits).toHaveLength(BRANCHES.length * ZOOMS.length * THEMES.length)
    for (const f of fits) expect(f.parts.length, `${f.theme} ${f.z} ${f.branch}`).toBeGreaterThan(0)
  })

  it.each(THEMES.flatMap(t => BRANCHES.flatMap(b => ZOOMS.map(z => [t, b, z] as const))))('%s · %s at %s: no chip part ends past the metadata clip (≤ 0.5 px)', (theme, branch, z) => {
    const f = fits.find(x => x.theme === theme && x.branch === branch && x.z === z)!
    expect(f.parts.filter(p => p.over > .5), `meta right ${f.metaRight}`).toEqual([])
  })

  it.each(THEMES.flatMap(t => ZOOMS.map(z => [t, z] as const)))('%s at %s: the founder\'s branch "main" is drawn whole, on its chip\'s line, inside the clip', (theme, z) => {
    const f = fits.find(x => x.theme === theme && x.branch === 'main' && x.z === z)!
    expect(f.branchEl).toMatchObject({ text: 'main', whole: true, onLine: true })
    expect(f.branchEl!.right, `meta right ${f.metaRight}`).toBeLessThanOrEqual(f.metaRight + .5)
  })
})
