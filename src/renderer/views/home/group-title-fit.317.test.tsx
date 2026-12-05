/** 317 r2 (VERDICT-268): 317 drew a group's name as a caps caption (uppercase, .08em tracking), 1.27–1.49× the mixed-case
 *  width. The name's size comes from the header ramp (`--header-font`), so nothing refits it, and short names that fit
 *  before were cut ("OTHER AGENTS", "INFRASTRUCTURE" at 60 % and below, "BIRDBITE FRONTEND" at 100 %), against GAPS 18 r2
 *  ("a short name is never cut"). r2 keeps the caption colour and drops the caps.
 *
 *  Geometry: the real map on the founder's captured layout, its groups renamed to the verifier's probe names (Backend,
 *  Leads, Other agents, Infrastructure, Design system, QA), once as captured and once with every group collapsed, at
 *  100 / 60 / 38 / 25 %, measured in headless Chromium with the app's CSS: no probe name is cut, and the label is not caps.
 *  (A long name, "BirdBite Frontend", is cut at 60 % and below on release266 too; that is the long-name rule, not this one.) */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from '../home-layout'
import { captured140 } from '../home-captured-140.data'
import { NOW } from '../home-layout-invariants.fixtures'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'

const RENAME: Record<string, string> = { Backend: 'Backend', Research: 'Infrastructure', Testing: 'Design system', Frontend: 'Other agents', Ops: 'QA' }
const NAMES = ['Backend', 'Leads', 'Other agents', 'Infrastructure', 'Design system', 'QA']
const ZOOMS = [1, .6, .38, .25]
const renameKey = (k: string) => { const [p, g] = k.split('::'); return `${p}::${RENAME[g] ?? g}` }
type Cut = { name: string; z: number; mode: string; scroll: number; client: number }
type Step = { z: number; mode: string; names: string[]; cuts: Cut[]; transforms: string[] }

function markup(zoom: number, mode: 'captured' | 'collapsed'): string {
  localStorage.clear()
  const layout = readLayout(JSON.stringify(captured140.layout)); layout.viewport = { x: 0, y: 0, zoom }
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(layout))
  const agents = structuredClone(captured140.agents).map(a => ({ ...a, group: a.group && RENAME[a.group] ? RENAME[a.group] : a.group }))
  const collapsed = mode === 'collapsed'
    ? [...new Set([...captured140.collapsedGroups, ...captured140.expandedGroups].map(renameKey))]
    : captured140.collapsedGroups.map(renameKey)
  localStorage.setItem('home-collapsed-groups', JSON.stringify(collapsed))
  localStorage.setItem('home-expanded-agent-groups', JSON.stringify(mode === 'collapsed' ? [] : captured140.expandedGroups.map(renameKey)))
  render(<HomeActivityMap runs={[]} agents={agents as never} receipts={[]} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
  const html = screen.getByLabelText('Workspace activity map').closest('.home-arrange')?.outerHTML ?? document.body.innerHTML
  cleanup()
  return html
}

describe.skipIf(!chromiumBinary)('317 r2 · a group label is never cut where it fit before', () => {
  let steps: Step[] = []
  const setup = () => {
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    vi.stubGlobal('workspace', {}) // the stores subscribe through the preload bridge; none of them is under test here
  }
  beforeEach(() => { localStorage.clear(); setup() })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
  beforeAll(async () => {
    setup()
    const inputs = ZOOMS.flatMap(z => (['captured', 'collapsed'] as const).map(mode => ({ z, mode, html: markup(z, mode) })))
    vi.restoreAllMocks(); vi.unstubAllGlobals()
    const css = await appCss(inputs.map(i => i.html).join('\n'))
    steps = inChromium<Step>(inputs.map(i => ({ ...i, css })), `
      const { z, mode, html, css } = input
      await page.setContent('<html data-theme="dark"><head><style>'+css+'</style><style>*,*::before,*::after{animation:none!important;transition:none!important}</style></head><body style="margin:0;background:rgb(var(--bg))"><div style="width:1600px;height:1000px;position:relative">'+html+'</div></body></html>')
      await page.evaluate(() => document.fonts.ready)
      return await page.evaluate(({ z, mode }) => {
        const names = [], cuts = [], transforms = []
        for (const el of document.querySelectorAll('.home-map-group-header[data-level="group"] .home-map-group-name')) {
          const s = getComputedStyle(el); if (s.display === 'none' || s.visibility === 'hidden') continue
          const name = (el.textContent || '').trim(); names.push(name); transforms.push(s.textTransform + ' ' + s.letterSpacing)
          if (el.scrollWidth > el.clientWidth + .5) cuts.push({ name, z, mode, scroll: el.scrollWidth, client: el.clientWidth })
        }
        return { z, mode, names, cuts, transforms }
      }, { z, mode })`)
  }, 300_000)

  it('the fixture draws the probe names, as captured and all collapsed, at every zoom', () => {
    for (const s of steps) for (const n of ['Backend', 'Leads', 'Design system', 'Other agents'])
      expect(s.names, `${s.mode} ${s.z}`).toContain(n)
    expect(steps.some(s => s.names.includes('Infrastructure'))).toBe(true)
  })

  it('the group label is drawn as written: no caps, no tracking', () => {
    for (const s of steps) for (const t of s.transforms) expect(t, `${s.mode} ${s.z}`).toBe('none normal')
  })

  it.each(ZOOMS)('at %s: no probe name is cut, as captured or collapsed', z => {
    expect(steps.filter(s => s.z === z).flatMap(s => s.cuts).filter(c => NAMES.includes(c.name))).toEqual([])
  })
})
