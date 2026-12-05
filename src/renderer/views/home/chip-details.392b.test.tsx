/** 392b (the agent's sweep of release287, B5): small things on the map's chips and the asleep drawer.
 *  · A full group's chip said "1 more are awake" in its tooltip: one is, several are.
 *  · The asleep drawer's title was cut ("BirdBite · 5 asleep · 333 ar…") while the hint beside it ("double-click opens") kept
 *    its full width. The title is the drawer's subject: it keeps the row, and the hint takes its own line when both do not
 *    fit. Measured in Chromium with the app's CSS (jsdom has no layout). */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import type { HomeAgent } from '../home-map-model'
import { SLOT_COPY } from './home-copy'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'

vi.setConfig({ testTimeout: 60_000 })

describe('392b · a full group\'s chip tooltip counts in English', () => {
  it('one more is awake; several are', () => {
    expect(SLOT_COPY.pageTitle('Leads', 1)).toContain('1 more is awake; click to show the next ones here.')
    expect(SLOT_COPY.pageTitle('Leads', 2)).toContain('2 more are awake; click to show the next ones here.')
    expect(SLOT_COPY.moreTitle(1, 'Leads')).toContain('; 1 more is awake. Click to list them')
    expect(SLOT_COPY.moreTitle(4, 'Leads')).toContain('; 4 more are awake. Click to list them')
  })
  it('the rest of both tooltips is unchanged', () => {
    expect(SLOT_COPY.pageTitle('Backend', 3)).toBe('Backend keeps its size: nothing on the map moves when agents arrive. 3 more are awake; click to show the next ones here. Arrange gives the group room for all of them.')
    expect(SLOT_COPY.moreTitle(3, 'Backend')).toBe('Backend shows as many agents as its place holds; 3 more are awake. Click to list them: a click previews one, a double-click opens it. Arrange gives the group room for all of them.')
  })
})

const sleeper = (id: string, group: string, o: Partial<HomeAgent> = {}): HomeAgent =>
  ({ paneId: id, sessionId: `pty-${id}`, tabId: `tab-${id}`, title: `task ${id}`, displayName: `Agent ${id}`, state: 'asleep', asleep: true, projectId: 'bb', projectName: 'BirdBite', group, ...o })
const awake: HomeAgent = { paneId: 'w1', sessionId: 'pty-w1', tabId: 'tab-w1', title: 'prod-queue-watch', displayName: 'Yara Q.', state: 'working', projectId: 'bb', projectName: 'BirdBite', group: 'Ops' }
type Head = { title: string; titleCut: boolean; hintWhole: boolean; sameLine: boolean; drawer: number }

describe.skipIf(!chromiumBinary)('392b · the asleep drawer\'s title, measured in Chromium with the app\'s CSS', () => {
  let heads: Head[] = []
  // The drawer as the app draws it: the project's moon chip is clicked on a mounted map and the portal's markup is taken.
  const drawerHtml = (asleep: number, archived: number) => {
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear()
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    const w = window as unknown as { workspace?: Record<string, unknown> }
    w.workspace = { ...(w.workspace ?? {}), archive: { counts: async () => ({ total: 0 }) } }
    const folded = Array.from({ length: asleep }, (_, i) => sleeper(`s${i}`, 'Ops')), old = Array.from({ length: archived }, (_, i) => sleeper(`a${i}`, 'Ops', { archivedTier: true }))
    const view = render(<HomeActivityMap runs={[]} receipts={[]} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} agents={[awake]} foldedAgents={folded} archivedTier={old} asleepFolded={{ 'bb::Ops': asleep }} asleepShown={() => false} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${asleep} asleep${archived ? `, ${archived} archived` : ''} in BirdBite`) }))
    const html = document.querySelector('.home-asleep-drawer')!.outerHTML
    view.unmount(); cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals()
    return html
  }
  beforeAll(async () => {
    const inputs = [[5, 333], [3, 1], [3, 0]].map(([asleep, archived]) => ({ html: drawerHtml(asleep, archived), width: 900, height: 700 }))
    const css = await appCss(inputs.map(i => i.html).join('\n'))
    heads = inChromium<Head>(inputs.map(i => ({ ...i, css })), `
      const { html, css } = input
      await page.setContent('<html data-theme="dark"><head><style>'+css+'</style><style>*,*::before,*::after{animation:none!important;transition:none!important}</style></head><body style="margin:0;background:rgb(var(--bg))">'+html+'</body></html>')
      await page.evaluate(() => document.fonts.ready)
      return await page.evaluate(() => {
        const drawer = document.querySelector('.home-asleep-drawer'); drawer.style.visibility = 'visible'; drawer.style.left = '20px'; drawer.style.top = '20px'; drawer.style.bottom = ''; drawer.style.maxHeight = '600px'
        const title = drawer.querySelector('.home-asleep-head strong'), hint = drawer.querySelector('.home-asleep-hint'), d = drawer.getBoundingClientRect(), t = title.getBoundingClientRect(), h = hint.getBoundingClientRect()
        return { title: title.textContent, titleCut: title.scrollWidth > title.clientWidth + .5, hintWhole: h.width > 0 && hint.scrollWidth <= hint.clientWidth + .5 && h.left >= d.left && h.right <= d.right + .5,
          sameLine: Math.abs((t.top + t.bottom) / 2 - (h.top + h.bottom) / 2) < 3, drawer: Math.round(d.width) }
      })`)
  }, 300_000)

  it('his BirdBite ("BirdBite · 5 asleep · 333 archived"): the title is whole; the hint is whole too, on its own line', () => {
    expect(heads[0]).toEqual({ title: 'BirdBite · 5 asleep · 333 archived', titleCut: false, hintWhole: true, sameLine: false, drawer: 320 })
  })
  it('a title with one archived count ("BirdBite · 3 asleep · 1 archived") was cut too: whole, the hint on its own line', () => {
    expect(heads[1]).toEqual({ title: 'BirdBite · 3 asleep · 1 archived', titleCut: false, hintWhole: true, sameLine: false, drawer: 320 })
  })
  it('control: a title that fits beside the hint keeps it there, as before', () => {
    expect(heads[2]).toEqual({ title: 'BirdBite · 3 asleep', titleCut: false, hintWhole: true, sameLine: true, drawer: 320 })
  })
})
