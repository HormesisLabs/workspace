import { act, cleanup, render } from '@testing-library/react'
import { writeFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Domain } from '../../shared/types'
import { appCss, chromiumBinary, inChromium } from '../views/home/chromium-page.testutil'

/**
 * 729 (founder, 1 Dec, a screenshot of the sidebar's "Home": "I said I wanted this changed back to Hormesis Workspace").
 * 557 had made the brand "Home" because "Hormesis Workspace" was cut to "Hormesi…" at the default width (526 REPORT
 * rank 4). Measured on 354 (3049a6a34) in the shipped face (SF, 13 px / 650 / .01em): the name is 137.7 px; at the
 * 240 px default the macOS header (96 px traffic-light inset, 12 px right, 28 px toggle, 42 px of brand chrome) left it
 * 61 px. No size on the type scale fits that (11 px is still 119 px) and two lines need 72 px ("Workspace").
 *
 * Now: the macOS default is 328 px (the fit, 317, plus a --space-3 gap before the toggle), and at any width the name
 * is whole or absent (the Sigil alone, as in the collapsed rail): never an ellipsis.
 *
 * The real WorkspaceLayout (macOS, Home open, no saved width) is rendered in jsdom, then laid out in headless Chromium
 * with the app's CSS and swept across every width the sidebar allows (180–720).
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

function workspaceApi(data: Record<string, (...args: never[]) => unknown>, path: string[] = []): unknown {
  return new Proxy(() => {}, {
    get: (_t, p) => (p === 'then' || typeof p === 'symbol' || p === 'agentPanesPoll' ? undefined : workspaceApi(data, [...path, p])),
    apply: (_t, _this, args) => {
      if (/^on[A-Z]/.test(path[path.length - 1] ?? '')) return () => {}
      return Promise.resolve(data[path.join('.')]?.(...(args as never[])))
    },
  })
}

const { WorkspaceLayout } = await import('./WorkspaceLayout')
const { useHome } = await import('../lib/open-home')

const DOMAINS = [{ id: 'd-robo', name: 'Roboshop', isActive: true, parentId: null, projectPath: '/d-robo' }] as unknown as Domain[]
const SETTINGS = { ui: {}, notifications: { muteAll: false, minSeverity: 'info', nativeEnabled: true }, session: {}, general: { scanRoot: null, agentApprovals: { claude: 'auto', codex: 'auto' } }, railway: { hasToken: false, hasWebhookSecret: false } }

type Fit = { width: number; shown: boolean; text: string; scrollW: number; clientW: number; nameH: number; brandLeft: number; brandRight: number; brandW: number; brandH: number; padL: number; padR: number; toggleLeft: number }
type Run = { theme: string; fullscreen: boolean; fits: Fit[]; fonts: string[] }
let defaultWidth = ''
let label = ''
let runs: Run[] = []
const WIDTHS = Array.from({ length: 720 - 180 + 1 }, (_, i) => 180 + i)

describe.skipIf(!chromiumBinary)('729 the brand reads "Hormesis Workspace", whole or not at all (Chromium, macOS)', () => {
  beforeAll(async () => {
    localStorage.clear()
    Element.prototype.scrollIntoView = () => {}
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
    ;(window as unknown as { workspace: unknown }).workspace = workspaceApi({ 'settings.get': () => SETTINGS, 'instance.info': () => ({ secondary: false, reason: null }), listDomains: () => DOMAINS })
    useHome.setState({ open: true, terminal: undefined })
    const app = render(<WorkspaceLayout domains={DOMAINS} activeDomain={DOMAINS[0]} onSelectDomain={() => {}} />)
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    const asideEl = document.querySelector<HTMLElement>('aside.sidebar-type')!
    defaultWidth = asideEl.style.width
    label = asideEl.querySelector('.home-brand')?.getAttribute('aria-label') ?? ''
    const aside = asideEl.outerHTML
    app.unmount()
    const css = await appCss(aside)
    if (process.env.HW729_DUMP) writeFileSync(process.env.HW729_DUMP, JSON.stringify({ css, aside }))
    const inputs = ['dark', 'light'].flatMap(theme => [false, true].map(fullscreen => ({ width: 1440, height: 400, theme, fullscreen, css, aside, widths: WIDTHS })))
    runs = inChromium<Run>(inputs, `
      const { theme, fullscreen, css, aside, widths } = input
      await page.setContent('<!doctype html><html data-theme="'+theme+'"'+(fullscreen?' data-fullscreen=""':'')+'><head><style>'+css+'</style></head><body style="margin:0;background:rgb(var(--bg))"><div style="display:flex;height:400px">'+aside+'</div></body></html>')
      await page.evaluate(() => document.fonts.ready)
      const fits = await page.evaluate((widths) => {
        const aside = document.querySelector('aside'), head = aside.querySelector('[data-sidebar-header]')
        const brand = head.querySelector('.home-brand'), name = brand.querySelector('.home-brand-name'), toggle = head.querySelector(':scope > button:last-child')
        return widths.map(width => {
          aside.style.width = width + 'px'
          const b = brand.getBoundingClientRect(), n = name.getBoundingClientRect(), bs = getComputedStyle(brand)
          return { width, shown: getComputedStyle(name).display !== 'none' && n.width > 0, text: name.textContent, scrollW: name.scrollWidth, clientW: name.clientWidth, nameH: n.height,
            brandLeft: b.left, brandRight: b.right, brandW: b.width, brandH: b.height, padL: parseFloat(bs.paddingLeft), padR: parseFloat(bs.paddingRight), toggleLeft: toggle.getBoundingClientRect().left }
        })
      }, widths)
      // The face Chromium actually drew the name in (a fallback face would make every number above a different app's).
      await page.evaluate(() => { document.querySelector('aside').style.width = '480px' })
      const cdp = await page.context().newCDPSession(page)
      const { root } = await cdp.send('DOM.getDocument'); await cdp.send('CSS.enable')
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.home-brand-name' })
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
      return { theme, fullscreen, fits, fonts: fonts.map(f => f.familyName) }`)
  }, 150000)
  afterAll(() => cleanup())

  const at = (r: Run, w: number) => r.fits.find(f => f.width === w)!
  const windowed = () => runs.filter(r => !r.fullscreen)

  it('the name is drawn in the shipped system face, not a fallback', () => {
    expect(runs).toHaveLength(4)
    for (const r of runs) {
      expect(r.fonts.length, r.theme).toBeGreaterThan(0)
      for (const f of r.fonts) expect(f, `${r.theme} face`).not.toMatch(/Times|Helvetica|Arial|DejaVu|Liberation/i)
    }
  })
  it('the brand reads "Hormesis Workspace" again; its label says where it goes and contains the visible words', () => {
    expect(label).toBe('Hormesis Workspace — Home')
    for (const r of runs) for (const f of r.fits) expect(f.text, `${r.theme} ${f.width}`).toBe('Hormesis Workspace')
  })
  it('at the default macOS width (no saved width) the name is whole on one line, with room before the toggle', () => {
    expect(defaultWidth).toBe('328px')
    for (const r of windowed()) {
      const f = at(r, 328)
      expect(f.shown, r.theme).toBe(true)
      expect(f.scrollW, `${r.theme} no ellipsis: ${f.scrollW} > ${f.clientW}`).toBeLessThanOrEqual(f.clientW)
      expect(f.nameH, `${r.theme} one line`).toBeLessThan(20)
      expect(f.toggleLeft - f.brandRight, `${r.theme} gap to the toggle`).toBeGreaterThanOrEqual(8)
    }
  })
  it('at every width from 180 to 720 the name is whole or absent, never cut, and never under the toggle', () => {
    for (const r of runs) for (const f of r.fits) {
      const n = `${r.theme}${r.fullscreen ? ' full screen' : ''} ${f.width}px`
      if (f.shown) expect(f.scrollW, `${n}: an ellipsis (${f.scrollW} > ${f.clientW})`).toBeLessThanOrEqual(f.clientW)
      expect(f.brandRight, `${n}: brand over the toggle`).toBeLessThanOrEqual(f.toggleLeft + 0.5)
      expect(f.brandH, n).toBe(28)
    }
  })
  it('it steps out only where it cannot fit: whole from 317 px in a window, from 233 in full screen; hidden below', () => {
    for (const r of runs) {
      const first = r.fits.find(f => f.shown)!.width
      expect(first, `${r.theme}${r.fullscreen ? ' full screen' : ''}`).toBe(r.fullscreen ? 233 : 317)
      for (const f of r.fits) expect(f.shown, `${r.theme} ${f.width}`).toBe(f.width >= first)
    }
  })
  it('at the narrowest (180) the Sigil stands alone in an even 32 px pill, as in the collapsed rail', () => {
    for (const r of windowed()) {
      const f = at(r, 180)
      expect(f.shown, r.theme).toBe(false)
      expect([f.padL, f.padR, f.brandW], r.theme).toEqual([6, 6, 32])
      expect(f.brandLeft, `${r.theme} still clear of the traffic lights`).toBe(96)
    }
  })
  it('the founder\'s width (480) and every wider one show it whole on one line', () => {
    for (const r of runs) for (const f of r.fits.filter(f => f.width >= 480)) {
      expect(f.shown && f.scrollW <= f.clientW && f.nameH < 20, `${r.theme} ${f.width}`).toBe(true)
    }
  })
})
