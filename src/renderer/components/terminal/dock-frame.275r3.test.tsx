/** 275 r3 (audit 286 #17): Home's dock names its pane ONCE. The dock header says "Hormesis Workpace PM" (14 px); the
 *  pane frame under it repeated the identity twice more: its strip ("claude", 10 px mono, with the provider and project
 *  marks) and a floating badge over the terminal (the same name at 9 px). In the dock the header is the frame's title:
 *  no strip, no badge. In the terminal view (no dock header) both stay. Measured in Chromium with the app's CSS in the
 *  app's order on the real HomeDockHeader and the real TerminalGrid/TerminalSplitTree; TerminalPane is stood in for by
 *  its badge, whose classes are read from TerminalPane.tsx (xterm cannot run here). */
import { act, cleanup, render } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Domain } from '../../../shared/types'
import type { SplitNode } from '../../../shared/splitTree'
import { useTerminalStore, type TerminalTab } from '../../stores/terminalStore'
import { RENDERER, appCss, chromiumBinary, inChromium } from '../../views/home/chromium-page.testutil'

const NAME = 'Hormesis Workpace PM'
const paneSrc = readFileSync(join(RENDERER, 'components/terminal/TerminalPane.tsx'), 'utf8')
/** The floating identity badge, as TerminalPane renders it (its classes from the source). */
const badgeClass = paneSrc.match(/className="([^"]*absolute top-1\.5 left-2[^"]*text-\[9px\][^"]*)"/)?.[1] ?? ''

vi.mock('./TerminalPane', () => ({
  TerminalPane: ({ userTitle }: { userTitle: string | null }) => <div className="h-full">{userTitle && <div className={badgeClass}><span className="truncate">{userTitle}</span></div>}</div>,
}))
const { TerminalGrid } = await import('./TerminalGrid')
const { HomeDockHeader } = await import('../../layouts/HomeDockHeader')

type Seen = { where: string; theme: string; nameShown: number; kindShown: number; strip: boolean; badge: boolean }
let seen: Seen[] = []

describe.skipIf(!chromiumBinary)('275 r3 the dock frame names its pane once', () => {
  // Composed inside the first test: setup.ts installs the full workspace mock per test (beforeEach), and the grid needs it.
  it('measured the dock and the terminal view in both themes', async () => {
    const w = window as unknown as { workspace: { tabs: object } }
    Object.assign(w.workspace, { listAgentAdapters: async () => [], tabs: { ...w.workspace.tabs, setActivePane: async () => {}, renamePane: async () => {} } })
    const leaf = { kind: 'leaf', id: 'p1', sessionId: 's1', paneKind: 'claude', userTitle: NAME } as SplitNode
    const tab: TerminalTab = { id: 't1', domainId: 'd1', cwd: '/w', title: NAME, tree: leaf, activePaneId: 'p1' }
    useTerminalStore.getState().hydrate({ tabs: { t1: tab }, tabsByDomain: { d1: ['t1'] }, activeTabByDomain: { d1: 't1' } })
    const domain = { id: 'd1', name: 'HormesisWorkspace', isActive: true } as Domain
    const html = async (node: ReactElement) => { const v = render(node); await act(async () => {}); const h = v.container.innerHTML; v.unmount(); return h }
    const header = await html(<HomeDockHeader terminal={{ tabId: 't1', paneId: 'p1', title: NAME }} />)
    const docked = await html(<TerminalGrid domain={domain} visible focusTabId="t1" focusPaneId="p1" />)
    const plain = await html(<TerminalGrid domain={domain} visible />)
    expect(badgeClass, 'the badge classes were found in TerminalPane.tsx').toMatch(/text-\[9px\]/)
    expect(header).toContain('home-dock-header')
    const css = await appCss(header + docked + plain + '<div class="flex flex-col h-full w-full flex-1 min-h-0 relative border-l"></div>')
    const inputs = ['dark', 'light'].flatMap(theme => [{ where: 'dock', theme, body: `<div data-home-dock="true" class="flex flex-col border-l" style="width:560px;height:400px">${header}<div class="flex-1 min-h-0">${docked}</div></div>` },
      { where: 'terminal view', theme, body: `<div class="flex flex-col" style="width:560px;height:400px"><div class="flex-1 min-h-0">${plain}</div></div>` }])
      .map(i => ({ ...i, css, width: 700, height: 500, NAME, shots: process.env.R3_SHOTS, tag: process.env.R3_TAG ?? 'x' }))
    seen = inChromium<Seen>(inputs, `
      const { where, theme, css, body, NAME, shots, tag } = input
      await page.setContent('<html data-theme="'+theme+'"><head><style>'+css+'</style></head><body style="margin:0;background:rgb(var(--bg));font-family:system-ui">'+body+'</body></html>')
      if (shots) await page.screenshot({ path: shots + '/toprow-' + tag + '-dockframe-' + where.replace(' ', '-') + '-' + theme + '.png', clip: { x: 0, y: 0, width: 560, height: 140 } })
      return await page.evaluate(({ where, theme, NAME }) => {
        const shown = el => { for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden') return false } const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
        const leavesWith = t => [...document.body.querySelectorAll('*')].filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim() === t) && shown(e)).length
        const region = document.querySelector('[role="region"][aria-label="Terminal pane"]')
        const strip = region ? [...region.querySelectorAll('.h-7')].some(shown) : false
        const badge = [...document.querySelectorAll('[class*="text-[9px]"]')].some(shown)
        return { where, theme, nameShown: leavesWith(NAME), kindShown: leavesWith('claude'), strip, badge }
      }, { where, theme, NAME })`)
    expect(seen.map(s => `${s.where} ${s.theme}`)).toEqual(['dock dark', 'terminal view dark', 'dock light', 'terminal view light'])
  }, 150000)
  afterAll(() => cleanup())
  it('in the dock the name is shown once (the header): no pane strip, no "claude" label, no floating badge', () => {
    for (const s of seen.filter(s => s.where === 'dock')) {
      expect(s.nameShown, `${s.theme}: visible copies of the name`).toBe(1)
      expect(s.kindShown, `${s.theme}: the strip's CLI label`).toBe(0)
      expect(s.strip, `${s.theme}: pane strip`).toBe(false)
      expect(s.badge, `${s.theme}: floating badge`).toBe(false)
    }
  })
  it('in the terminal view (no dock header) the strip and the badge still identify the pane', () => {
    for (const s of seen.filter(s => s.where === 'terminal view')) {
      expect(s.strip, s.theme).toBe(true)
      expect(s.badge, s.theme).toBe(true)
      expect(s.nameShown, s.theme).toBeGreaterThanOrEqual(1)
    }
  })
})
