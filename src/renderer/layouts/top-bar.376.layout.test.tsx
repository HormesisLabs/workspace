import { act, cleanup, render } from '@testing-library/react'
import { writeFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Domain } from '../../shared/types'
import type { SplitNode } from '../../shared/splitTree'
import { TOP_ROW_H, TRAFFIC_LIGHT_D, trafficLightPosition } from '../../shared/title-bar'
import { RENDERER, appCss, chromiumBinary, inChromium } from '../views/home/chromium-page.testutil'

/**
 * 376 (founder, 8 Oct: "alignment between upper parts here could look better and hormesis workspace part could look a
 * bit better too, it kinda looks misaligned there"; and "we need a bit more padding here … on projects in sidebar").
 *
 * Measured on release281:
 *   - the traffic lights' centre at y 19 (trafficLightPosition y 12 + 14/2), the title, its toggle and every row at 22;
 *   - the title a 30 px gold pill (accent fill, accent ring, accent name) with a 3 px accent bar 6 px left of it, between
 *     the lights and the pill;
 *   - in full screen (no lights) the 96 px inset for the lights kept;
 *   - the project tree's chevrons 2 px from the sidebar's edge (every other sidebar row starts at 12).
 * The founder kept the title's look (judge card 4510859b: "I liked the old one better … it's just alignment"), so only
 * its height and centre change.
 *
 * The real WorkspaceLayout (macOS, Home open) is rendered here, laid out in headless Chromium with the app's CSS, light
 * and dark, windowed and full screen. Founder mode is the build's flag flip; this test reads no feature flag.
 */

vi.mock('../lib/platform', async (orig) => ({ ...(await orig<typeof import('../lib/platform')>()), isMac: true }))
vi.mock('../components/terminal/TerminalGrid', () => ({ TerminalGrid: () => <div data-testid="grid" /> }))
vi.mock('../components/terminal/PreviewPanel', () => ({ PreviewPanel: () => null }))
vi.mock('../views/AgentInteractions', () => ({ AgentInteractions: () => <div data-testid="home" /> }))
vi.mock('react-resizable-panels', async () => {
  const React = await import('react')
  const Panel = React.forwardRef((p: { children?: React.ReactNode }, ref) => {
    React.useImperativeHandle(ref, () => ({ isCollapsed: () => false, expand() {}, collapse() {}, resize() {}, getSize: () => 30 }))
    return <div>{p.children}</div>
  })
  return { Panel, PanelGroup: (p: { children?: React.ReactNode }) => <div>{p.children}</div>, PanelResizeHandle: () => <div /> }
})
vi.mock('../components/shared/ActiveAgentsPill', () => ({ ActiveAgentsPill: () => null, useAgentCounts: () => ({ total: 0, workspace: 0, external: 0, firstScanDone: true }) }))

/** window.workspace: every call resolves (undefined unless `data` answers), `on*` returns an unsubscribe. */
function workspaceApi(data: Record<string, (...args: never[]) => unknown>, path: string[] = []): unknown {
  return new Proxy(() => {}, {
    get: (_t, p) => (p === 'then' || typeof p === 'symbol' || p === 'agentPanesPoll' ? undefined : workspaceApi(data, [...path, p])),
    apply: (_t, _this, args) => {
      const key = path.join('.')
      if (/^on[A-Z]/.test(path[path.length - 1] ?? '')) return () => {}
      return Promise.resolve(data[key]?.(...(args as never[])))
    },
  })
}

const { WorkspaceLayout } = await import('./WorkspaceLayout')
const { useHome } = await import('../lib/open-home')
const { useTerminalStore } = await import('../stores/terminalStore')
type TerminalTab = import('../stores/terminalStore').TerminalTab

// The founder's tree (founder-sidebar.png): projects with subtrees, followed by projects with none.
const project = (id: string, name: string) => ({ id, name, isActive: true, parentId: null, projectPath: `/${id}` }) as unknown as Domain
const DOMAINS = [project('d-labs', 'HormesisLabs'), project('d-log', 'LogRaven'), project('d-pnp', 'MathProof'), project('d-prime', 'Pine Research'), project('d-robo', 'Roboshop')]
const leaf = (domainId: string, id: string, title: string): TerminalTab => ({ id, domainId, cwd: '/', title, activePaneId: `${id}-p`, tree: { kind: 'leaf', id: `${id}-p`, sessionId: `${id}-s`, paneKind: 'claude' } as SplitNode })
const TABS = { 'labs-1': leaf('d-labs', 'labs-1', 'Amira N.'), 'labs-2': leaf('d-labs', 'labs-2', 'Isaac I.'), 'log-1': leaf('d-log', 'log-1', 'Mac App Store'), 'robo-1': leaf('d-robo', 'robo-1', 'Ravi N.'), 'robo-2': leaf('d-robo', 'robo-2', 'Ava V.') }
const SETTINGS = { ui: {}, notifications: { muteAll: false, minSeverity: 'info', nativeEnabled: true }, session: {}, general: { scanRoot: null, agentApprovals: { claude: 'auto', codex: 'auto' } }, railway: { hasToken: false, hasWebhookSecret: false } }

type Box = { top: number; bottom: number; mid: number; h: number; left: number }
type Case = {
  theme: string; fullscreen: boolean; rowH: number; controlH: number
  header: { h: number; padLeft: number; brand: Box & { bg: string; ring: string; marker: string; nameColor: string; fg: string; accent: string }; toggle: Box; ruleShadow: string; borderBottom: number }
  inset: number
  projects: { name: string; chevLeft: number; chevMid: number; tileLeft: number; tileMid: number; labelLeft: number }[]
  navIconLeft: number; navIconMid: number; navLabelLeft: number; sectionChevMid: number; sectionLabelLeft: number
  rails: { project: string; railX: number; chevX: number }[]
  agents: { depth: number; labelLeft: number }[]
}
let cases: Case[] = []
const lightsMid = trafficLightPosition().y + TRAFFIC_LIGHT_D / 2

describe('376 the title bar numbers are one', () => {
  it('main puts the traffic lights on the top row\'s centre line, and the row height main uses is the CSS one', () => {
    expect(lightsMid).toBe(TOP_ROW_H / 2)
    const css = readFileSync(join(RENDERER, 'index.css'), 'utf8')
    expect(Number(css.match(/--hw-top-row-h:\s*(\d+)px/)?.[1])).toBe(TOP_ROW_H)
    const main = readFileSync(join(RENDERER, '../main/index.ts'), 'utf8')
    // The lights' position now comes from windowChromeOptions (services/window-chrome.ts), still derived from title-bar.ts.
    const chrome = readFileSync(join(RENDERER, '../main/services/window-chrome.ts'), 'utf8')
    expect(main).toMatch(/\.\.\.windowChromeOptions\(process\.platform\)/)
    expect(chrome).toMatch(/trafficLightPosition: trafficLightPosition\(\)/)
    expect(chrome).not.toMatch(/trafficLightPosition: \{/)
    expect(main).toMatch(/trackFullScreen\(mainWindow\)/)
  })
})

/** 376 (founder: "why do we have that interruption in the graph top bar … it's not continuing the line from left side to
 *  right side"): the top row is one bar. The Home section's real classes (AgentInteractions.tsx), the drag cap's
 *  (WorkspaceLayout.tsx) and the dock header's (HomeDockHeader.tsx) are read from their sources and laid out as the app
 *  composes them: sidebar | cap | Home section > overview > map shell > toolbar | dock header. */
describe.skipIf(!chromiumBinary)('376 the top row is one continuous bar in Chromium', () => {
  type Bar = { theme: string; column: { left: number; right: number }; toolbar: { left: number; right: number; bottom: number; bg: string; rule: string }; cap: { bg: string; rule: string; bottom: number; left: number; asideRight: number; asideBorder: string }; dock: { left: number; bg: string; rule: string; bottom: number; divider: string; dividerW: number }; head: { bg: string; rule: string; bottom: number } }
  let bars: Bar[] = []
  beforeAll(async () => {
    const src = (f: string) => readFileSync(join(RENDERER, f), 'utf8')
    const section = src('views/AgentInteractions.tsx').match(/<section className="(hormesis-home[^"]*)"/)?.[1] ?? ''
    const overview = src('views/AgentInteractions.tsx').match(/<div className="(home-overview[^"]*)"/)?.[1] ?? ''
    const cap = src('layouts/WorkspaceLayout.tsx').match(/<div className="([^"]*-ml-px w-\[7px\][^"]*)" aria-hidden \/>/)?.[1] ?? ''
    const dock = src('layouts/HomeDockHeader.tsx').match(/className="(home-dock-header[^"]*)"/)?.[1] ?? ''
    const head = src('components/sidebar/SidebarHeader.tsx').match(/className="(sidebar-head[^"]*)"/)?.[1] ?? ''
    for (const c of [section, overview, cap, dock, head]) expect(c).not.toBe('')
    const body = `<div class="h-screen w-screen flex"><aside style="width:240px" class="sidebar-type h-full bg-[rgb(var(--bg-panel))] flex flex-col border-r border-[rgb(var(--border))]"><div data-head class="${head}"></div></aside>`
      + `<div class="w-1.5 flex-shrink-0 flex flex-col"><div data-cap class="${cap}"></div><div class="flex-1"></div></div>`
      + `<main class="flex flex-col bg-[rgb(var(--bg))] h-full min-w-0 flex-1"><div class="flex flex-1 min-h-0 min-w-0">`
      + `<div data-home-dock style="width:400px" class="relative h-full min-h-0 min-w-0 order-2 shrink-0 flex flex-col border-l border-[rgb(var(--border))]"><header data-dock class="${dock}"></header></div>`
      + `<div data-column class="h-full min-h-0 min-w-0 order-1 flex-1"><section class="${section}"><div class="${overview}"><div class="home-map-shell home-arrange"><div class="home-map-toolbar"><button>x</button></div><div style="height:200px"></div></div></div></section></div>`
      + `</div></main></div>`
    const css = await appCss(body)
    bars = inChromium<Bar>(['light', 'dark'].map(theme => ({ width: 1440, height: 400, theme, css, body })), `
      const { theme, css, body } = input
      await page.setContent('<!doctype html><html data-theme="'+theme+'"><head><style>'+css+'</style></head><body style="margin:0;background:rgb(var(--bg));font-family:system-ui">'+body+'</body></html>')
      return await page.evaluate(() => {
        const q = (s) => document.querySelector(s), st = (e) => getComputedStyle(e), r = (e) => e.getBoundingClientRect()
        const col = r(q('[data-column]')), tb = q('.home-map-toolbar'), cap = q('[data-cap]'), dock = q('[data-dock]'), head = q('[data-head]')
        return { column: { left: col.left, right: col.right }, toolbar: { left: r(tb).left, right: r(tb).right, bottom: r(tb).bottom, bg: st(tb).backgroundColor, rule: st(tb).boxShadow },
          cap: { bg: st(cap).backgroundColor, rule: st(cap).boxShadow, bottom: r(cap).bottom, left: r(cap).left, asideRight: r(q('aside')).right, asideBorder: st(q('aside')).borderRightColor }, dock: { left: r(dock).left, bg: st(dock).backgroundColor, rule: st(dock).boxShadow, bottom: r(dock).bottom, divider: st(q('[data-home-dock]')).borderLeftColor, dividerW: parseFloat(st(q('[data-home-dock]')).borderLeftWidth) },
          head: { bg: st(head.parentElement).backgroundColor, rule: st(head).boxShadow, bottom: r(head).bottom } }
      }).then(d => ({ theme, ...d }))`)
  }, 150000)

  it('the toolbar runs edge to edge in its column: no gap before it or after it (it sat 12 px in on both sides)', () => {
    expect(bars).toHaveLength(2)
    for (const b of bars) {
      expect(b.toolbar.left, `${b.theme} left`).toBe(b.column.left)
      expect(b.toolbar.right, `${b.theme} right`).toBe(b.column.right)
      expect(b.dock.left - b.toolbar.right, `${b.theme} the dock's 1 px border is all that separates them`).toBeLessThanOrEqual(1)
    }
  })
  it('one fill and one rule: sidebar header, drag cap, toolbar and dock header share the bar\'s background, bottom edge and line', () => {
    for (const b of bars) {
      expect(b.toolbar.bg, b.theme).not.toBe('rgba(0, 0, 0, 0)')
      for (const k of ['head', 'cap', 'dock'] as const) {
        expect(b[k].bg, `${b.theme} ${k} fill`).toBe(b.toolbar.bg)
        if (k === 'cap') expect(b[k].rule, `${b.theme} cap rule`).toContain(b.toolbar.rule)
        else expect(b[k].rule, `${b.theme} ${k} rule`).toBe(b.toolbar.rule)
        expect(b[k].bottom, `${b.theme} ${k} bottom`).toBe(b.toolbar.bottom)
      }
      expect(b.toolbar.rule, b.theme).toMatch(/inset/)
    }
  })
  it('a vertical divider on BOTH sides of the toolbar: the dock\'s left border on the right, and on the left the cap redraws the sidebar border it covers', () => {
    for (const b of bars) {
      expect(b.dock.dividerW, `${b.theme} right divider`).toBe(1)
      // The cap starts on the sidebar's border pixel (-ml-px) and is filled, so that pixel must be drawn by the cap.
      expect(b.cap.left, `${b.theme} cap covers the sidebar border`).toBe(b.cap.asideRight - 1)
      expect(b.cap.rule, `${b.theme} left divider`).toContain(`${b.cap.asideBorder} 1px 0px 0px 0px inset`)
      expect(b.cap.asideBorder, `${b.theme} one divider colour`).toBe(b.dock.divider)
    }
  })
})

describe.skipIf(!chromiumBinary)('376 sidebar header and project tree in Chromium (macOS, Home open)', () => {
  beforeAll(async () => {
    localStorage.clear()
    for (const d of ['d-labs', 'd-log', 'd-robo']) localStorage.setItem(`hw.sidebar.expanded.${d}`, '1')
    Element.prototype.scrollIntoView = () => {}
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
    useTerminalStore.getState().hydrate({ tabs: TABS, tabsByDomain: { 'd-labs': ['labs-1', 'labs-2'], 'd-log': ['log-1'], 'd-robo': ['robo-1', 'robo-2'] }, activeTabByDomain: { 'd-robo': 'robo-1' } })
    ;(window as unknown as { workspace: unknown }).workspace = workspaceApi({ 'settings.get': () => SETTINGS, 'instance.info': () => ({ secondary: false, reason: null }), listDomains: () => DOMAINS })
    useHome.setState({ open: true, terminal: undefined })
    const app = render(<WorkspaceLayout domains={DOMAINS} activeDomain={DOMAINS[4]} onSelectDomain={() => {}} />)
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    const aside = document.querySelector('aside.sidebar-type')!.outerHTML
    app.unmount()
    expect(aside).toContain('data-sidebar-header')
    const css = await appCss(aside)
    if (process.env.HW376_DUMP) writeFileSync(process.env.HW376_DUMP, JSON.stringify({ css, aside }))
    const inputs = ['light', 'dark'].flatMap(theme => [false, true].map(fullscreen => ({ width: 1440, height: 900, theme, fullscreen, css, aside })))
    cases = inChromium<Case>(inputs, `
      const { theme, fullscreen, css, aside } = input
      await page.setContent('<!doctype html><html data-theme="'+theme+'"'+(fullscreen?' data-fullscreen=""':'')+'><head><style>'+css+'</style></head><body style="margin:0;background:rgb(var(--bg));font-family:system-ui"><div style="display:flex;height:900px">'+aside+'</div></body></html>')
      return await page.evaluate(() => {
        const box = (e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, mid: (r.top + r.bottom) / 2, h: r.height, left: r.left } }
        const root = getComputedStyle(document.documentElement), tok = (n) => 'rgb(' + root.getPropertyValue(n).trim().split(/\\s+/).join(', ') + ')'
        const head = document.querySelector('[data-sidebar-header]'), hs = getComputedStyle(head)
        const brand = head.querySelector('.home-brand'), bs = getComputedStyle(brand)
        const header = { h: head.getBoundingClientRect().height, padLeft: parseFloat(hs.paddingLeft), ruleShadow: hs.boxShadow, borderBottom: parseFloat(hs.borderBottomWidth),
          brand: { ...box(brand), bg: bs.backgroundColor, ring: bs.boxShadow, marker: getComputedStyle(brand, '::after').content, nameColor: getComputedStyle(brand.querySelector('.home-brand-name')).color, fg: tok('--fg'), accent: tok('--accent') },
          toggle: box(head.querySelector(':scope > button:last-child')) }
        const aside = document.querySelector('aside'), ax = aside.getBoundingClientRect().left
        const rows = [...document.querySelectorAll('[data-project-row]')].filter(r => r.getBoundingClientRect().height > 0)
        const projects = rows.filter(r => !r.parentElement.parentElement.closest('.sb-level')).map(r => { const c = r.querySelector('.sb-chev').getBoundingClientRect(), t = r.querySelector('.sb-icon').getBoundingClientRect(), l = r.querySelector('.sb-label'), rg = document.createRange(); rg.selectNodeContents(l); return { name: l.textContent.trim(), chevLeft: c.left - ax, chevMid: (c.left + c.right) / 2 - ax, tileLeft: t.left + parseFloat(getComputedStyle(r.querySelector('.sb-icon')).paddingLeft) - ax, tileMid: (t.left + t.right) / 2 - ax, labelLeft: rg.getBoundingClientRect().left - ax } })
        const nav = [...document.querySelectorAll('.sb-nav-row .sb-nav-icon')][0]
        const textLeft = (e) => { const rg = document.createRange(); rg.selectNodeContents(e); return rg.getBoundingClientRect().left }
        // Indent guides: each subtree's rail runs down the centre of its project row's chevron slot.
        const rails = rows.filter(r => r.parentElement.querySelector(':scope > .sb-level')).map(r => { const lv = r.parentElement.querySelector(':scope > .sb-level'), b = getComputedStyle(lv, '::before'); const chev = r.querySelector('.sb-chev').getBoundingClientRect(); return { project: r.querySelector('.sb-label').textContent.trim(), railX: lv.getBoundingClientRect().left + parseFloat(b.left) + parseFloat(b.width) / 2, chevX: (chev.left + chev.right) / 2 } })
        const agents = [...document.querySelectorAll('.sb-row')].filter(r => r.querySelector('.sb-type-agent') || r.classList.contains('sb-type-agent')).map(r => { const l = r.querySelector('.sb-label'); return { depth: Math.round((parseFloat(getComputedStyle(r).getPropertyValue('--sb-indent')) || 0) / 16), labelLeft: l.getBoundingClientRect().left - ax } })
        const inset = parseFloat(root.getPropertyValue('--space-inset'))
        return { rowH: parseFloat(root.getPropertyValue('--hw-top-row-h')), controlH: parseFloat(root.getPropertyValue('--hw-top-control-h')), header, inset, projects, navIconLeft: nav.getBoundingClientRect().left - ax, navIconMid: (nav.getBoundingClientRect().left + nav.getBoundingClientRect().right) / 2 - ax, navLabelLeft: textLeft(document.querySelector('.sb-nav-row .sb-nav-label')) - ax, sectionChevMid: (() => { const v = document.querySelector('.sidebar-section-head > button > svg').getBoundingClientRect(); return (v.left + v.right) / 2 - ax })(), sectionLabelLeft: textLeft(document.querySelector('.sidebar-section-head > button > span')) - ax, rails, agents }
      }).then(d => ({ theme, fullscreen, ...d }))`)
  }, 150000)
  afterAll(() => cleanup())

  const each = (f: (c: Case, name: string) => void) => { expect(cases).toHaveLength(4); for (const c of cases) f(c, `${c.theme}${c.fullscreen ? ' full screen' : ''}`) }

  it('one centre line: the title, the toggle and the traffic lights all centre on the row\'s middle', () => each((c, n) => {
    expect(c.header.h, n).toBe(c.rowH)
    expect(c.header.brand.mid, `${n} title`).toBeCloseTo(c.rowH / 2, 1)
    expect(c.header.toggle.mid, `${n} toggle`).toBeCloseTo(c.rowH / 2, 1)
    expect(lightsMid, `${n} lights`).toBeCloseTo(c.header.brand.mid, 1)
  }))
  it('the title is the row\'s control height, and the toggle too', () => each((c, n) => {
    expect(c.header.brand.h, n).toBe(c.controlH)
    expect(c.header.toggle.h, n).toBe(c.controlH)
  }))
  it('the title keeps its look (the founder\'s pick): accent fill, ring and name, and the marker beside it (Home open)', () => each((c, n) => {
    const accentRgb = c.header.brand.accent.slice(4, -1)
    expect(c.header.brand.bg, n).toContain(accentRgb)
    expect(c.header.brand.ring, n).toContain(accentRgb)
    expect(c.header.brand.nameColor, n).toBe(c.header.brand.accent)
    expect(c.header.brand.marker, n).not.toBe('none')
  }))
  it('the header\'s bottom rule is drawn, not laid out, so its content box is the whole row', () => each((c, n) => {
    expect(c.header.borderBottom, n).toBe(0)
    expect(c.header.ruleShadow, n).toMatch(/inset/)
  }))
  it('the inset clears the traffic lights in a window and is given back in full screen', () => each((c, n) => {
    expect(c.header.padLeft, n).toBe(c.fullscreen ? 12 : 96)
    expect(c.header.brand.left, n).toBe(c.fullscreen ? 12 : 96)
  }))
  it('two left edges, no third: the ICON edge at the panel inset (Search icon, section chevron, every depth-0 project chevron: x 12, centred 22)', () => each((c, n) => {
    expect(c.inset, 'the --space-inset token').toBe(12)
    expect(c.navIconLeft, `${n} Search icon`).toBe(c.inset)
    expect(c.sectionChevMid, `${n} PROJECTS chevron`).toBe(c.navIconMid)
    expect(c.projects.map(p => p.name)).toEqual(['HormesisLabs', 'LogRaven', 'MathProof', 'Pine Research', 'Roboshop'])
    for (const p of c.projects) { expect(p.chevLeft, `${n} ${p.name} chevron (was 2)`).toBe(c.inset); expect(p.chevMid, `${n} ${p.name} chevron centre`).toBe(c.navIconMid) }
  }))
  it('the TEXT edge one icon column in: "Search", "PROJECTS" and every depth-0 project\'s identity (tile, then name) start at the same x', () => each((c, n) => {
    expect(c.sectionLabelLeft, `${n} PROJECTS`).toBeCloseTo(c.navLabelLeft, 0)
    for (const p of c.projects) expect(p.tileLeft, `${n} ${p.name} tile`).toBeCloseTo(c.navLabelLeft, 0)
  }))
  it('chevrons, tiles, labels and guide lines move together: one tile column, one label edge, rails on the chevron centre, +16 a depth', () => each((c, n) => {
    expect(new Set(c.projects.map(p => p.tileMid)), n).toEqual(new Set([c.projects[0].tileMid]))
    expect(new Set(c.projects.map(p => p.labelLeft)), n).toEqual(new Set([c.projects[0].labelLeft]))
    expect(c.rails.length, 'subtrees with rails were measured').toBeGreaterThanOrEqual(3)
    for (const r of c.rails) expect(Math.abs(r.railX - r.chevX), `${n} ${r.project} rail ${r.railX} chev ${r.chevX}`).toBeLessThanOrEqual(0.5)
    expect(c.agents.length, 'agent rows are on screen').toBeGreaterThan(0)
    for (const a of c.agents) expect(a.labelLeft, `${n} agent depth ${a.depth}`).toBe(c.projects[0].labelLeft + 16 * a.depth)
  }))
})

/** 376 r3 (Codex review of r2, F1 + F2): the collapsed rail. The expanded-only tests above missed that, in full screen,
 *  (F1) the toolbar's traffic-lights override answered with a hard-coded 8 px (8 left against 12 right), and (F2) the
 *  rail's header stayed 44 px with its control at y 22 and no rule, beside the 38 px toolbar at y 19.
 *  The REAL collapsed rail (WorkspaceLayout, macOS) beside the Home section's real classes, as the app composes them:
 *  rail | main[data-traffic-lights] > Home section > overview > map shell > toolbar. Wide and ≤ 320 px map widths. */
describe.skipIf(!chromiumBinary)('376 r3 the collapsed rail and the toolbar beside it in Chromium (macOS)', () => {
  type Rail = { theme: string; mode: string; mapWidth: number; rowH: number; inset: number; space2: number; container: number
    spacer: number; head: { top: number; h: number; bottom: number; rule: string }; toggleMid: number
    toolbar: { h: number; bottom: number; padLeft: number; padRight: number; rule: string; firstLeft: number; firstMid: number; left: number } }
  let rails: Rail[] = []
  beforeAll(async () => {
    localStorage.clear(); localStorage.setItem('hw.sidebar.collapsed', '1')
    Element.prototype.scrollIntoView = () => {}
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
    ;(window as unknown as { workspace: unknown }).workspace = workspaceApi({ 'settings.get': () => SETTINGS, 'instance.info': () => ({ secondary: false, reason: null }), listDomains: () => DOMAINS })
    useHome.setState({ open: true, terminal: undefined })
    const app = render(<WorkspaceLayout domains={DOMAINS} activeDomain={DOMAINS[4]} onSelectDomain={() => {}} />)
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    const aside = document.querySelector('aside')!.outerHTML
    const trafficLights = document.querySelector('main')!.hasAttribute('data-traffic-lights')
    app.unmount(); localStorage.clear()
    expect(aside, 'the collapsed rail rendered').toContain('data-rail-head')
    expect(aside).toContain('rail-lights-spacer')
    expect(trafficLights, 'main says the lights sit over it (macOS, rail collapsed)').toBe(true)
    const src = (f: string) => readFileSync(join(RENDERER, f), 'utf8')
    const section = src('views/AgentInteractions.tsx').match(/<section className="(hormesis-home[^"]*)"/)?.[1] ?? ''
    const overview = src('views/AgentInteractions.tsx').match(/<div className="(home-overview[^"]*)"/)?.[1] ?? ''
    expect(section).not.toBe(''); expect(overview).not.toBe('')
    // No traffic lights at all (Win/Linux): WorkspaceLayout renders no spacer, no data-traffic-lights, and marks the head data-top.
    const noLights = aside.replace(/<div class="rail-lights-spacer[^>]*><\/div>/, '').replace(/data-rail-head="[^"]*"/, (m) => `${m} data-top="true"`)
    expect(noLights).not.toContain('rail-lights-spacer'); expect(noLights).toContain('data-top')
    const page = (rail: string, lights: boolean) => `<div class="h-screen w-screen flex">${rail}<main class="flex flex-col bg-[rgb(var(--bg))] h-full min-w-0 flex-1"${lights ? ' data-traffic-lights=""' : ''}><div class="flex flex-1 min-h-0 min-w-0"><div class="h-full min-h-0 min-w-0 order-1 flex-1">`
      + `<section class="${section}"><div class="${overview}"><div class="home-map-shell home-arrange"><div class="home-map-toolbar"><div class="home-toolbar-item"><button>x</button></div></div><div style="height:200px"></div></div></div></section></div></div></main></div>`
    const css = await appCss(page(aside, true))
    const inputs = ['light', 'dark'].flatMap(theme => [1440, 340].flatMap(width => [
      { mode: 'windowed', body: page(aside, true), fullscreen: false }, { mode: 'fullscreen', body: page(aside, true), fullscreen: true }, { mode: 'no-lights', body: page(noLights, false), fullscreen: false },
    ].map(c => ({ ...c, width, height: 400, theme, css }))))
    rails = inChromium<Rail>(inputs, `
      const { theme, mode, body, fullscreen, css } = input
      await page.setContent('<!doctype html><html data-theme="'+theme+'"'+(fullscreen?' data-fullscreen=""':'')+'><head><style>'+css+'</style></head><body style="margin:0;background:rgb(var(--bg));font-family:system-ui">'+body+'</body></html>')
      return await page.evaluate(() => {
        const q = (s) => document.querySelector(s), st = (e) => getComputedStyle(e), r = (e) => e.getBoundingClientRect(), root = st(document.documentElement)
        const px = (n) => parseFloat(root.getPropertyValue(n)), mid = (e) => (r(e).top + r(e).bottom) / 2
        const head = q('[data-rail-head]'), sp = q('.rail-lights-spacer'), tb = q('.home-map-toolbar'), first = tb.querySelector('button')
        return { rowH: px('--hw-top-row-h'), inset: px('--space-3'), space2: px('--space-2'), container: r(q('.hormesis-home')).width, mapWidth: r(tb).width,
          spacer: sp ? r(sp).height : 0, head: { top: r(head).top, h: r(head).height, bottom: r(head).bottom, rule: st(head).boxShadow }, toggleMid: mid(head.querySelector('button')),
          toolbar: { h: r(tb).height, bottom: r(tb).bottom, left: r(tb).left, padLeft: parseFloat(st(tb).paddingLeft), padRight: parseFloat(st(tb).paddingRight), rule: st(tb).boxShadow, firstLeft: r(first).left, firstMid: mid(first) } }
      }).then(d => ({ theme, mode, ...d }))`)
  }, 150000)
  afterAll(() => cleanup())

  const of = (mode: string) => { const xs = rails.filter(c => c.mode === mode); expect(xs, mode).toHaveLength(4); return xs.map(c => [`${c.theme} ${mode} map ${Math.round(c.mapWidth)}`, c] as const) }
  it('measured wide and ≤ 320 px maps in every mode', () => {
    expect(rails).toHaveLength(12)
    expect(rails.filter(c => c.container <= 320).length, 'narrow container cases').toBe(6)
    expect(rails.filter(c => c.container > 1000).length, 'wide cases').toBe(6)
  })
  it('F2 full screen and no-lights: the rail header is the top row (its height, its control on the row\'s centre, its rule, one bottom edge with the toolbar)', () => {
    for (const mode of ['fullscreen', 'no-lights']) for (const [n, c] of of(mode)) {
      expect(c.spacer, `${n} spacer`).toBe(0)
      expect(c.head.top, n).toBe(0)
      expect(c.head.h, `${n} head height (was 44)`).toBe(c.rowH)
      expect(c.toggleMid, `${n} expand control centre (was 22)`).toBeCloseTo(c.rowH / 2, 1)
      expect(c.toggleMid, `${n} rail and toolbar controls on one line`).toBeCloseTo(c.toolbar.firstMid, 1)
      expect(c.head.rule, `${n} rule`).toBe(c.toolbar.rule)
      expect(c.head.rule, n).toMatch(/inset/)
      expect(c.head.bottom, `${n} one bottom edge`).toBe(c.toolbar.bottom)
    }
  })
  it('F2 windowed (macOS): the rail keeps its traffic-light clearance — the 28 px spacer, then its own 44 px header, no rule', () => {
    for (const [n, c] of of('windowed')) {
      expect(c.spacer, n).toBe(28)
      expect(c.head.top, n).toBe(28)
      expect(c.head.h, n).toBe(44)
      expect(c.head.rule, n).toBe('none')
    }
  })
  it('F1 full screen and no-lights: the toolbar\'s start is the standard inset, equal to its end (was 8 against 12), and --space-2 in a ≤ 320 px map', () => {
    for (const mode of ['fullscreen', 'no-lights']) for (const [n, c] of of(mode)) {
      const want = c.container <= 320 ? c.space2 : c.inset
      expect(c.toolbar.padLeft, `${n} start`).toBe(want)
      expect(c.toolbar.padRight, `${n} end`).toBe(want)
      expect(c.toolbar.firstLeft - c.toolbar.left, `${n} first control`).toBe(want)
    }
  })
  it('F1 windowed (macOS): the first control still starts past the traffic lights (44 px), at every width', () => {
    for (const [n, c] of of('windowed')) { expect(c.toolbar.padLeft, n).toBe(44); expect(c.toolbar.firstLeft - c.toolbar.left, n).toBeGreaterThanOrEqual(44) }
  })
})
