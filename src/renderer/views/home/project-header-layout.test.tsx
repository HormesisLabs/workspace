/** 201 (founder on release200, `tmp/next191/45.png`): "projects need to have icons as well" and "text header of projects
 *  aren't always aligned the same way". Roboshop drew icon + title on one row with its tally hidden; HormesisWorkspace drew
 *  the tally on a SECOND row. The cause: the header band is the gap between the project's top and its first group, and
 *  `headerPresentation` switched to two rows when that gap was ≥ 30 screen px and hid the metadata when it was not.
 *  These tests pin ONE row whatever the band, the icon at the title's size, and an icon for every project. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Domain } from '../../../shared/types'
import { useDomainStore } from '../../stores/domainStore'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY } from '../home-layout'
import { ContainerHeader } from './ContainerHeader'
import { ProjectIdentity } from '../../components/shared/ProjectIdentity'

const vars = (h: HTMLElement) => Object.fromEntries(['--header-line', '--header-font', '--header-icon', '--header-control'].map(k => [k, h.style.getPropertyValue(k)]))
const project = (height: number, zoom: number, title: string, tally: boolean) => {
  const { container, unmount } = render(<div className="home-arrange"><ContainerHeader level="project" className="home-map-project-header" width={460} height={height} zoom={zoom}>
    <span className="home-container-grab"><ProjectIdentity project={{ name: title, icon: null, iconDataUrl: null, colorId: null }} /></span>
    {tally && <span className="home-map-tally"><span data-work="working">2</span></span>}
  </ContainerHeader></div>)
  const h = container.querySelector<HTMLElement>('.home-map-project-header')!
  return { h, v: vars(h), unmount }
}

describe('one project-header layout, whatever the band, tallies or title', () => {
  // Bands in world px as the map hands them (gap to the first group minus the 4 px insets): Roboshop-like short gaps,
  // HormesisWorkspace-like tall ones. 201c: a band of ≥ 22.5 world px (the 18 px title's line) holds the full row at every
  // zoom; the founder's saved layout has 30 for every project. 209 r3 dropped the 208 screen floor (K12), so every band
  // from the title's own line up gives the same row again.
  const bands = [23, 26, 30, 34, 48, 90]
  const titles = ['Roboshop', 'HormesisWorkspace', 'A very long project title that goes on and on across the header']

  // 273: below 11 / 12 zoom the title grows on the name's ramp (card-zoom.ts) up to 4 / 3, whose line needs a 30-px band —
  // the band Arrange gives every project in the founder's layout. A shorter band holds the title at its own line instead
  // (as bands under 22.5 always did), so the identical row is asserted for the bands that hold the grown title.
  it.each([1, .6])('every project header is ONE row with identical metrics at zoom %s', zoom => {
    const seen = new Set<string>()
    for (const band of bands.filter(b => zoom >= 11 / 12 || b >= 30)) for (const title of titles) for (const tally of [true, false]) {
      const { h, v, unmount } = project(band, zoom, title, tally)
      const where = `band ${band} · ${title} · tally ${tally}`
      expect([...h.children].map(c => c.className), where).toEqual(['home-header-title-line'])
      const row = h.firstElementChild!
      expect(row.firstElementChild, where).toHaveClass('home-container-grab')
      expect(row.lastElementChild, where).toHaveClass('home-header-grip')
      if (tally) expect(row.querySelector('.home-map-tally'), `${where}: the tally sits on the title's row, never hidden or on a row of its own`).not.toBeNull()
      expect(v['--header-icon'], `${where}: the icon is the title's size (R-TYPE-ONE)`).toBe(v['--header-font'])
      seen.add(JSON.stringify(v))
      unmount()
    }
    expect([...seen], 'line, font, icon and control are the same for every band, title and tally state').toHaveLength(1)
  })

  it('the row is the band\'s TOP line, so the title sits the same distance under the container top however tall the band', () => {
    const lines = bands.map(b => parseFloat(project(b, 1, 'Roboshop', true).v['--header-line']))
    cleanup()
    expect(new Set(lines).size).toBe(1)
    expect(lines[0]).toBeLessThanOrEqual(bands[0])
  })

  it('group headers follow the same rule at their level: one row, icon the title\'s size, same metrics expanded or collapsed', () => {
    const seen = new Set<string>()
    for (const collapsed of [false, true]) for (const zoom of [1, .6]) {
      const { container, unmount } = render(<ContainerHeader level="group" className="home-map-group-header" width={448} height={34} zoom={zoom} collapsed={collapsed}>
        <button className="home-map-chevron">▾</button><span className="home-map-group-name">Leads</span>
      </ContainerHeader>)
      const h = container.querySelector<HTMLElement>('.home-map-group-header')!, v = vars(h)
      expect(v['--header-icon'], `group z${zoom} collapsed ${collapsed}`).toBe(v['--header-font'])
      expect(h.querySelector('.home-header-metadata-line')).toBeNull()
      seen.add(JSON.stringify({ zoom, v }))
      unmount()
    }
    expect(seen.size, 'collapsed and expanded share metrics at each zoom').toBe(2)
  })
})

const domain = (id: string, name: string, extra: Partial<Domain> = {}) => ({ id, name, createdAt: '2026-05-01', parentId: null, icon: null, iconDataUrl: null, colorId: null, isActive: true, trashedAt: null, pinOrder: 0, ...extra }) as unknown as Domain
const agent = (paneId: string, projectId: string, group: string, state: string) => ({ paneId, sessionId: `s-${paneId}`, tabId: `t-${paneId}`, title: `Agent ${paneId}`, state, projectId, group })

describe('every project on the map has an icon', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    localStorage.clear()
    localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ version: 1, positions: {}, viewport: { x: 0, y: 0, zoom: 1 } }))
    useDomainStore.setState({ domains: [
      domain('hw', 'HormesisWorkspace', { iconDataUrl: 'data:image/png;base64,AAAA' }),
      domain('rs', 'Roboshop', { icon: '🔮' }),
      domain('dos', 'DomOrbit', { colorId: 'teal' }),
      domain('pr', 'Pine Research'),
    ] })
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useDomainStore.setState({ domains: [] }) })

  it('image, emoji, or a monogram of the initials — never nothing, never the bare folder glyph', () => {
    const agents = [agent('a', 'hw', 'Lead', 'working'), agent('b', 'rs', 'Lead', 'idle'), agent('c', 'dos', 'Ops', 'working'), agent('d', 'pr', 'Research', 'idle')]
    render(<HomeActivityMap runs={[]} receipts={[]} query="" now={Date.now()} onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} agents={agents as never} />)
    const headers = [...document.querySelectorAll<HTMLElement>('.home-map-project-header')]
    expect(headers).toHaveLength(4)
    const kinds = Object.fromEntries(headers.map(h => {
      const name = h.querySelector('.project-identity-name')!.getAttribute('title')!
      const icon = h.querySelector('.project-identity-icon')
      expect(icon, name).not.toBeNull()
      expect(icon!.children, name).toHaveLength(1)
      const mono = icon!.querySelector('.project-monogram')
      return [name, icon!.querySelector('img') ? 'image' : mono ? `monogram:${mono.getAttribute('data-initials')}${mono.hasAttribute('data-coloured') ? ':coloured' : ''}` : icon!.textContent]
    }))
    expect(kinds).toEqual({ HormesisWorkspace: 'image', Roboshop: '🔮', DomOrbit: 'monogram:DO:coloured', 'Pine Research': 'monogram:PR' })
    // The monogram adds no text: a monogram header's identity text is exactly its name (an emoji icon always was text).
    const monogrammed = headers.filter(h => h.querySelector('.project-monogram'))
    expect(monogrammed).toHaveLength(2)
    for (const h of monogrammed) expect(h.querySelector('.project-identity')!.textContent).toBe(h.querySelector('.project-identity-name')!.textContent)
    // …and every project header is the same one row, tallies or not.
    for (const h of headers) expect([...h.children].map(c => c.className), h.textContent ?? '').toEqual(['home-header-title-line'])
    expect(new Set(headers.map(h => JSON.stringify(vars(h)))).size).toBe(1)
  })
})

/** 201 addendum (founder on 200, `50.png`): "collapse button is hidden for groups behind other shit a lot of times, it's
 *  barely visible". The control sat inside the header strip, and port marks, packets and grips paint above headers. */
describe('every group\'s collapse control is present, on top and big enough', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    localStorage.clear()
    useDomainStore.setState({ domains: [domain('hw', 'HormesisWorkspace'), domain('rs', 'Roboshop')] })
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useDomainStore.setState({ domains: [] }) })
  const agents = [agent('pm', 'hw', 'Lead', 'working'), agent('be', 'hw', 'Backend', 'working'), agent('be2', 'hw', 'Backend', 'idle'), agent('fe', 'hw', 'Frontend', 'idle'), agent('ops', 'rs', 'Ops', 'working'), agent('mk', 'rs', 'Marketing', 'idle')]
  const map = () => render(<HomeActivityMap runs={[]} receipts={[]} query="" now={Date.now()} onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} agents={agents as never} />)

  it.each([1, .6, .3])('at zoom %s: one control per collapsible group, painted after everything (links, cards, ports, packets), a 24 px screen square that never covers the title', zoom => {
    localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify({ version: 1, positions: {}, viewport: { x: 0, y: 0, zoom } }))
    map()
    const groups = [...document.querySelectorAll<HTMLElement>('.home-map-group-header')]
    const names = groups.map(h => h.querySelector('.home-map-group-name')!.textContent!.trim())
    expect(names).toEqual(expect.arrayContaining(['Backend', 'Frontend', 'Ops', 'Marketing']))
    for (const h of groups) {
      const name = h.querySelector('.home-map-group-name')!.textContent!.trim()
      expect(h.firstElementChild, `${name}: slot 1 is the same reserved square in every group header`).toHaveClass('home-header-slot')
      if (name === 'Leads') continue
      const key = h.closest('foreignObject')!.getAttribute('data-layout-key')
      const hit = document.querySelector(`foreignObject[data-chevron-for='${key}']`)
      expect(hit, `${name}: collapse control present`).not.toBeNull()
      expect(hit!.querySelector('button[aria-expanded]'), name).not.toBeNull()
      // Cards D r2: 24 screen px tall always; 24 wide wherever that clears the title's text, narrower (never below its glyph)
      // where the square would cover the name — the title selects (header-content.test.ts, groupChevronHit).
      expect(Number(hit!.getAttribute('height')) * zoom, `${name}: hit height in screen px`).toBeCloseTo(24, 5)
      expect(Number(hit!.getAttribute('width')) * zoom, `${name}: hit width in screen px`).toBeLessThanOrEqual(24 + 1e-5)
      if (zoom === 1) expect(Number(hit!.getAttribute('width')) * zoom, `${name}: full square where the title leaves room`).toBeCloseTo(24, 5)
      expect(Number(hit!.getAttribute('height')) * zoom, name).toBeCloseTo(24, 5)
      // Paint and hit order = document order in SVG: nothing that could cover it may come after it.
      const layer = hit!.closest('g.home-group-chevrons')!
      let later = layer.nextElementSibling; const after: string[] = []
      while (later) { if (!later.matches('.home-hit-overlay')) after.push(later.getAttribute('class') ?? later.tagName); later = later.nextElementSibling }
      expect(after, `${name}: painted above links, cards, halos, port marks and packets`).toEqual([])
      expect(layer.parentElement!.querySelector(':scope > g.home-group-chevrons')).toBe(layer)
    }
  })

  it('the control still collapses and expands its group from the top layer', () => {
    map()
    fireEvent.click(screen.getByRole('button', { name: 'Backend · Collapse group' }))
    const expand = screen.getByRole('button', { name: 'Expand Backend' })
    expect(expand).toHaveAttribute('aria-expanded', 'false')
    expect(expand.closest('g.home-group-chevrons'), 'a collapsed group keeps its control on top too').not.toBeNull()
    fireEvent.click(expand)
    expect(screen.getByRole('button', { name: 'Backend · Collapse group' })).toHaveAttribute('aria-expanded', 'true')
  })
})
