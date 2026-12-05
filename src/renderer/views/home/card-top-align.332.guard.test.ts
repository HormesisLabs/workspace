/** 332 r4 guard (founder, 6 Oct, release272 at 59 %: "asleep and non asleep cards don't show the icon and name of agent in the
 *  same place"; "too much padding on top of active agents"). 281 centred a card's rows in its painted height, so a lead with a
 *  subject started higher than one without, and an active card's top padding differed from the asleep card beside it.
 *  Now every card's rows hang from ONE top padding (`CARD_TOP_PAD`).
 *
 *  The real map (jsdom → markup) in headless Chromium with the app's CSS, at 100 / 85 / 70 / 60 / 50 %, on the gallery fixture: a
 *  lead row that mixes working (with a subject), idle (tasks, no subject), needs you, asleep, and asleep with a subject, and
 *  workers in every state. In the card's own units:
 *  - every card's content starts `CARD_TOP_PAD` below its top edge;
 *  - every lead's project tile, LEAD tag and name row sit at one y; every worker's name row sits at one y. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'
import { snapshot } from './card-polish.332.testutil'
import * as interior from './card-interior'

/** The one top padding: the card's 10 px side inset, the most the fullest lead allows. card-interior.ts `CARD_TOP_PAD` must be it. */
const CARD_TOP_PAD = 10

vi.mock('../../stores/gitStatus', async orig => ({ ...(await orig<object>()),
  useGitStatus: (p: string | null | undefined) => (p === '/w/hw' ? { root: '/w/hw', state: 'dirty', branch: 'main', dirtyCount: 6, ahead: 2, behind: 0, worktree: false } : null) }))

const ZOOMS = [1, .85, .7, .6, .5]
type Card = { label: string; lead: boolean; work: string; top: number; tile?: number; tag?: number; nameRow?: number; name?: number }
type Row = { z: number; cards: Card[] }

const TOPS = `
  const { z, html, css } = input
  await page.setViewportSize({ width: 2400, height: 1800 })
  await page.setContent('<html data-theme="dark"><head><style>'+css+'</style><style>*,*::before,*::after{animation:none!important;transition:none!important} .home-map-shell,.home-work-layout,.home-map-surface{height:auto!important;overflow:visible!important} .home-map-surface>svg{width:900px!important;height:550px!important;overflow:visible!important} .home-minimap,.home-viewport-marker{display:none!important} .home-enter-scale{opacity:1!important}</style></head><body style="margin:0;background:rgb(var(--bg))"><div class="hormesis-home" style="width:2400px;height:1800px;position:relative">'+html+'</div></body></html>')
  await page.evaluate(() => document.fonts.ready)
  return { z, cards: await page.evaluate(() => {
    const vis = e => { if (!e) return false; const s = getComputedStyle(e), q = e.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && q.width > .1 && q.height > .1 }
    const out = []
    for (const tile of document.querySelectorAll('g.home-agent-tile')) {
      const surface = tile.querySelector('.home-worker-surface'), body = tile.querySelector('.home-tile-content')
      if (!vis(surface) || !vis(body)) continue
      const o = surface.getBoundingClientRect(), k = o.width / +surface.getAttribute('width')
      const y = e => vis(e) ? +((e.getBoundingClientRect().top - o.top) / k).toFixed(2) : undefined
      const tag = tile.querySelector('.home-lead-tag')
      out.push({ label: (tile.getAttribute('aria-label') || '').split(' · ')[0], lead: vis(tag), work: tile.getAttribute('data-work') || '', top: y(body),
        tile: y(tile.querySelector('.home-card-metadata .project-identity-icon')), tag: y(tag), nameRow: y(tile.querySelector('.home-tile-content > .home-map-name')), name: y(tile.querySelector('.home-card-name-text')) })
    }
    return out
  }) }`

let rows: Row[] = []
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const spread = (xs: Array<number | undefined>) => { const v = xs.filter((x): x is number => x != null); return v.length ? Math.max(...v) - Math.min(...v) : 0 }

describe.skipIf(!chromiumBinary)('332 r4 guard · one top padding: the tile, tag and name rows sit at one y across states and variants (100 → 50 %)', () => {
  beforeAll(async () => {
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    vi.stubGlobal('workspace', {})
    const snaps = ZOOMS.map(z => ({ z, html: snapshot(z) }))
    vi.restoreAllMocks(); vi.unstubAllGlobals()
    const css = await appCss(snaps.map(s => s.html).join('\n'))
    rows = inChromium<Row>(snaps.map(s => ({ ...s, css })), TOPS)
    if (process.env.TOPS_OUT) (await import('node:fs')).writeFileSync(process.env.TOPS_OUT, JSON.stringify(rows, null, 1))
  }, 600_000)

  it('the fixture draws a mixed lead row (working, idle, needs you, asleep, with and without a subject) and workers at every zoom', () => {
    for (const r of rows) {
      const leads = r.cards.filter(c => c.lead)
      expect(leads.length, `leads at ${r.z}`).toBeGreaterThanOrEqual(5)
      expect(new Set(leads.map(c => c.work)).size, `lead states at ${r.z}`).toBeGreaterThanOrEqual(4)
      expect(r.cards.filter(c => !c.lead).length, `workers at ${r.z}`).toBeGreaterThanOrEqual(8)
    }
  })

  it('the map uses the one top padding (card-interior.ts CARD_TOP_PAD = 10)', () => {
    expect((interior as Record<string, unknown>).CARD_TOP_PAD).toBe(CARD_TOP_PAD)
  })

  it.each(ZOOMS)('at %s: every card\'s content starts CARD_TOP_PAD below its top edge', z => {
    const r = rows.find(x => x.z === z)!
    expect(r.cards.filter(c => Math.abs(c.top - CARD_TOP_PAD) > .25).map(c => `${c.label} (${c.work}): ${c.top}`)).toEqual([])
  })

  it.each(ZOOMS)('at %s: every lead\'s project tile, LEAD tag and name row sit at one y', z => {
    const leads = rows.find(x => x.z === z)!.cards.filter(c => c.lead), at = (k: keyof Card) => leads.map(c => `${c.label} (${c.work}) ${c[k]}`).join(' · ')
    expect(spread(leads.map(c => c.tile)), at('tile')).toBeLessThanOrEqual(.5)
    expect(spread(leads.map(c => c.tag)), at('tag')).toBeLessThanOrEqual(.5)
    expect(spread(leads.map(c => c.nameRow)), at('nameRow')).toBeLessThanOrEqual(.5)
    expect(spread(leads.map(c => c.name)), at('name')).toBeLessThanOrEqual(.5)
  })

  it.each(ZOOMS)('at %s: every worker\'s name sits at one y (working, idle, needs you, waiting, error, asleep)', z => {
    const ws = rows.find(x => x.z === z)!.cards.filter(c => !c.lead)
    expect(spread(ws.map(c => c.nameRow)), ws.map(c => `${c.label} (${c.work}) row ${c.nameRow}`).join(' · ')).toBeLessThanOrEqual(.5)
    // The asleep worker draws its name inline on its one row: its text still starts at the same y as an awake worker's name.
    expect(spread(ws.map(c => c.name)), ws.map(c => `${c.label} (${c.work}) text ${c.name}`).join(' · ')).toBeLessThanOrEqual(.5)
  })
})
