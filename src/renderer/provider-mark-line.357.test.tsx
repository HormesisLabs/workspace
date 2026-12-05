/**
 * 357 Part 3 (founder, 4 Dec, founder-needsyou-row-0547Z.png: "the codex/claude icons in needs you and also in projects panel
 * are not always aligned properly with the text either"). A provider mark sits on the INK midline of the name it precedes
 * (half a cap height above the baseline), like the map's header items (header-optical.420), and a Needs-you row leads with
 * THE hand (12 px, gold), not a larger red one. The real rows (a Needs-you item, the Work rail's row, a sidebar agent row, a
 * Recent row, a tab-strip chip, the Home dock's header), both providers, the neutral glyphs and the official marks, in headless Chromium with the app's CSS.
 * `HW_357_SHOTS=<dir>` writes the rows.
 */
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appCss, chromiumBinary, inChromium } from './views/home/chromium-page.testutil'
import { HAND_PATHS } from './components/icons/home-icons'
import { __resetAgentPaneStates, type AgentPaneRow } from './stores/agentPaneStates'
import { useTerminalStore, type TerminalTab } from './stores/terminalStore'
import { notificationCenter } from './stores/notificationCenter'
import type { LeafNode, SplitNode } from './utils/splitTree'
import type { WorkRow } from './views/home-work-model'

const marks = vi.hoisted(() => ({ official: false }))
vi.mock('../shared/feature-flags', async orig => { const real = (await orig()) as { FEATURES: Record<string, boolean> }; return { ...real, FEATURES: new Proxy(real.FEATURES, { get: (t, k) => k === 'officialProviderMarks' ? marks.official : t[k as string] }) } })
vi.mock('./lib/agent-availability', () => ({ useAgentAvailable: () => true }))
const { SidebarTabRow } = await import('./layouts/WorkspaceLayout')
const { RecentAgents } = await import('./components/sidebar/RecentAgents')
const { NeedsYouItem } = await import('./views/home/NeedsYouItem')
const { NeedsYouRow } = await import('./components/workpanel/NeedsYouRow')
const { TerminalTabs } = await import('./components/terminal/TerminalTabs')
const { HomeDockHeader } = await import('./layouts/HomeDockHeader')
const { useHome } = await import('./lib/open-home')

type P = 'claude' | 'codex'
let paneRows: Partial<AgentPaneRow>[] = []
const paneRow = (paneId: string, provider: P, title: string): Partial<AgentPaneRow> => ({ sessionId: `s-${paneId}`, tabId: `t-${paneId}`, paneId, projectId: 'd1', projectName: 'Roboshop', title, state: 'working', provider })
const leaf = (id: string, paneKind: LeafNode['paneKind'], title?: string): LeafNode => ({ kind: 'leaf', id, sessionId: `s-${id}`, paneKind, ...(title ? { title } : {}) } as LeafNode)
const tabOf = (id: string, tree: SplitNode, title: string): TerminalTab => ({ id, domainId: 'd1', cwd: '/w', title, tree, activePaneId: tree.kind === 'leaf' ? tree.id : 'x' })
const NAME = 'Felix G. (2) — Builder'

beforeEach(() => {
  try { localStorage.clear() } catch { /* private mode */ }
  __resetAgentPaneStates(); notificationCenter.reset(); paneRows = []
  useTerminalStore.setState({ tabs: {}, tabsByDomain: {}, activeTabByDomain: {} })
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    agentPanes: vi.fn(async () => paneRows), onToast: vi.fn(() => () => {}),
    settings: { get: vi.fn(async () => ({ notifications: { muteAll: false, minSeverity: 'info', nativeEnabled: true }, ui: {} })), setUi: vi.fn(async () => ({ ok: true })) },
    toastAction: vi.fn(async () => {}), tabs: { onChange: vi.fn(() => () => {}), archivePane: vi.fn(), unarchivePane: vi.fn(), setKeepAlive: vi.fn(), renamePane: vi.fn() },
    archive: { counts: vi.fn(async () => null) }, onTerminalOutput: vi.fn(() => () => {}), readScrollback: vi.fn(async () => ({ data: '' })),
    recentAgentTabs: vi.fn(async () => [{ tabId: 't1', domainId: 'd1', title: NAME, lastInteractionAt: 1000, sessionIds: ['s-p1'] }]),
  }
})
afterEach(cleanup)

/** The four rows for one provider, as markup. */
async function rows(p: P): Promise<string> {
  paneRows = [paneRow('pN', p, NAME)]
  useTerminalStore.getState().hydrate({ tabs: { t1: tabOf('t1', leaf('p1', p, NAME), NAME) }, tabsByDomain: { d1: ['t1'] }, activeTabByDomain: { d1: 't1' } })
  useHome.setState({ open: true, terminal: { tabId: 't1', paneId: 'p1', title: NAME } })
  Element.prototype.scrollIntoView = vi.fn()
  const row = { id: 'r1', source: 'prompt', task: 'which port should the dev server use?', group: 'Needs you', state: 'asks', glyph: 'waiting', at: Date.now() - 60_000, owner: { sessionId: 's-pN', paneId: 'pN', title: NAME } } as unknown as WorkRow
  const { container } = render(<div>
    <div data-surface="needs-you item" style={{ width: 340 }}><NeedsYouItem item={{ id: 'i', kind: 'approval', paneId: 'pN', owner: NAME, text: `${NAME} needs approval: run npm test`, verb: 'Approve in pane', projectKey: 'd1' }} /></div>
    <div data-surface="work rail row" className="work-panel" style={{ width: 340 }}><article className="home-work-row work-panel-row" data-needs-you=""><button className="work-panel-row-body"><NeedsYouRow row={row} now={Date.now()} project="Roboshop" /></button></article></div>
    <div data-surface="sidebar agent row" style={{ width: 260 }}><SidebarTabRow tab={tabOf('t1', leaf('p1', p), NAME)} active={false} onClick={() => {}} /></div>
    <div data-surface="tab strip" style={{ width: 420 }}><TerminalTabs tabs={[tabOf('t1', leaf('p1', p), NAME)]} activeId="t1" onSelect={vi.fn()} onClose={vi.fn()} /></div>
    <div data-surface="dock header" style={{ width: 420 }}><HomeDockHeader terminal={{ tabId: 't1', paneId: 'p1', title: NAME }} /></div>
    <div data-surface="recent row" style={{ width: 260 }}><RecentAgents domains={[{ id: 'd1', name: 'Roboshop', icon: '📦', iconDataUrl: null } as never]} onOpen={() => {}} /></div>
  </div>)
  await waitFor(() => expect(container.querySelectorAll('[data-provider-mark]').length).toBeGreaterThanOrEqual(6))
  const html = container.innerHTML; cleanup(); return html
}

type Mark = { surface: string; provider: string; off: number; font: number; gap: number | null }
type M = { theme: string; marks: Mark[]; hands: Array<{ surface: string; d: string[]; w: number; color: string; off: number }>; warn: string }
describe.skipIf(!chromiumBinary)('357 Part 3 · provider marks and the Needs-you hand sit on their text\'s ink midline', () => {
  it.each([false, true])('official marks %s: Claude and Codex, four rows, dark and light', async official => {
    marks.official = official
    const html = `<section data-p="claude">${await rows('claude')}</section><section data-p="codex">${await rows('codex')}</section>`
    const css = await appCss(html), shots = process.env.HW_357_SHOTS ?? null, tag = process.env.HW_357_TAG ?? 'after'
    const results = inChromium<M>((['dark', 'light'] as const).map(theme => ({ html, css, theme, shots, tag, official })), `
      await page.setViewportSize({ width: 900, height: 700 })
      await page.setContent('<html data-theme="'+input.theme+'"><head><style>'+input.css+'</style><style>*,*::before,*::after{animation:none!important;transition:none!important}</style></head><body style="margin:0;background:rgb(var(--bg))"><div id="shot" style="display:grid;grid-template-columns:auto auto;gap:14px 24px;padding:14px;width:max-content;background:rgb(var(--bg-elev, var(--bg)))">'+input.html+'</div></body></html>')
      await page.addStyleTag({ content: '#shot > section { display: grid; gap: 10px; align-content: start }' })
      await page.evaluate(() => document.fonts.ready)
      const m = await page.evaluate(theme => {
        const g = document.createElement('canvas').getContext('2d')
        // The ink midline of the text an element stands in: a zero-size probe on its baseline, half the face's cap height up.
        const inkMid = (host, before) => { const cs = getComputedStyle(host), px = parseFloat(cs.fontSize); g.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily; const p = document.createElement('span'); p.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline'; host.insertBefore(p, before); const y = p.getBoundingClientRect().top; p.remove(); return { y: y - g.measureText('H').actualBoundingBoxAscent / 2, px } }
        const cy = e => { const r = e.getBoundingClientRect(); return (r.top + r.bottom) / 2 }
        const marks = [...document.querySelectorAll('[data-surface] [data-provider-mark]')].map(e => { const art = [...e.querySelectorAll('svg, img')].find(a => a.getBoundingClientRect().width > 0) || e, flex = getComputedStyle(e.parentElement).display.includes('flex'), t = flex ? inkMid(e.nextElementSibling, e.nextElementSibling.firstChild) /* a flex line: the name is the next item */ : inkMid(e.parentElement, e.nextSibling); const ar = art.getBoundingClientRect(), inset = e.hasAttribute('data-official') && e.getAttribute('data-provider-mark') === 'codex' ? ar.width / 6 : 0 /* the Blossom file's own clear space */
          // The gap to the name: from the mark's drawn edge to the first letter after it.
          const tw = document.createTreeWalker(e.closest('[data-surface]'), NodeFilter.SHOW_TEXT); let n, after = null; while ((n = tw.nextNode())) { if (e.contains(n) || !n.textContent.trim()) continue; if (e.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING) { after = n; break } }
          const rg = document.createRange(); let gap = null; if (after) { const i = after.textContent.search(/\\S/); rg.setStart(after, i); rg.setEnd(after, i + 1); gap = +((rg.getBoundingClientRect().left - (ar.right - inset)) / t.px).toFixed(3) }
          return { surface: e.closest('[data-surface]').getAttribute('data-surface'), provider: e.getAttribute('data-provider-mark'), off: +(cy(art) - t.y).toFixed(2), font: t.px, gap } })
        const hands = [...document.querySelectorAll('[data-surface^="needs-you"], [data-surface^="work rail"]')].map(s => { const h = s.querySelector('.hi'), text = s.querySelector('.needs-you-text, .work-panel-headline'), host = getComputedStyle(text).display.includes('flex') ? text.querySelector('span:not(.provider-mark)') : text, t = inkMid(host, host.firstChild); return { surface: s.getAttribute('data-surface'), d: [...h.querySelectorAll('path')].map(p => p.getAttribute('d')), w: h.getBoundingClientRect().width, color: getComputedStyle(h).color, off: +(cy(h) - t.y).toFixed(2) } })
        const d = document.createElement('i'); d.style.color = 'rgb(var(--warn))'; document.body.append(d); const warn = getComputedStyle(d).color; d.remove()
        return { theme, marks, hands, warn }
      }, input.theme)
      if (input.shots) for (const z of [1, 2]) { await page.evaluate(z => { document.body.style.zoom = String(z) }, z); await page.locator('#shot').screenshot({ path: input.shots + '/rows-' + (input.official ? 'official' : 'neutral') + '-' + input.tag + '-' + input.theme + '-' + z + 'x.png' }) }
      return m`)
    for (const m of results) {
      expect(m.marks.length, `${m.theme}: marks measured`).toBeGreaterThanOrEqual(12)
      expect(m.marks.filter(k => Math.abs(k.off) > .5).map(k => `${m.theme} ${k.surface} ${k.provider} (${k.font} px text): ${k.off} px`), 'marks off their text\'s ink midline').toEqual([])
      if (process.env.HW_357_GAPS) (await import('node:fs')).appendFileSync(process.env.HW_357_GAPS, m.theme + ' ' + official + ' ' + JSON.stringify(m.marks.map(k => [k.surface, k.provider, k.font, k.gap])) + '\n')
      // ONE gap from a mark to its name, 0.3em. The Home dock's header is the exception, on purpose: its name is an editable
      // field with a 6 px inset for its hover and edit box, after the header's own 8 px gap; closing it would put the mark inside
      // that box (and with the neutral glyph the mark is followed by its own label, at 0.28em).
      expect(m.marks.filter(k => k.surface !== 'dock header' && Math.abs(k.gap! - .3) > .03).map(k => `${m.theme} ${k.surface} ${k.provider}: ${k.gap} em`), 'mark-to-name gaps').toEqual([])
      for (const h of m.hands) {
        expect(h.d, `${m.theme} ${h.surface}: THE hand`).toEqual([...HAND_PATHS])
        expect([h.w, h.color], `${m.theme} ${h.surface}: 12 px, gold`).toEqual([12, m.warn])
        expect(Math.abs(h.off), `${m.theme} ${h.surface}: the hand on the first line's ink midline (${h.off})`).toBeLessThanOrEqual(.5)
      }
    }
  }, 180_000)
})
