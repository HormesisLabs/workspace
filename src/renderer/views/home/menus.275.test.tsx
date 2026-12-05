/** 275 (founder, 163.png "this is terrible"; 160.png): the map's right-click menus.
 *  - One action, one row: an action that cannot apply is ONE disabled row with its short reason on the same row, never a
 *    disabled row plus a second row explaining it (and every reason the map can give is short).
 *  - Like a native menu it opens with nothing lit: the menu takes focus, not its first item; ↓/↑ walk the enabled items.
 *  - No focus ring on a menu item, measured in Chromium with the app's CSS in the app's order (index.css last — the order
 *    that let `.hormesis-home button:focus-visible` draw 160's gold ring).
 *  - The app's context-menu type: the same font size as the sidebar tab menu. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AgentMenu, CanvasMenu } from './AddAgentPopover'
import { RENDERER, appCss, chromiumBinary, inChromium } from './chromium-page.testutil'

afterEach(() => cleanup())
const noop = () => {}

describe('the agent menu: one action, one row', () => {
  it('a blocked action is ONE disabled menu row carrying its reason; nothing else in the menu', () => {
    render(<AgentMenu at={{ x: 10, y: 10 }} name="Ada P." project="AudioPolis" blocked="already lead" onMakeLead={noop} onClose={noop} />)
    const menu = screen.getByRole('menu', { name: 'Agent Ada P.' })
    expect(menu.children).toHaveLength(1)
    const item = within(menu).getByRole('menuitem', { name: 'Make lead of AudioPolis' })
    expect(item).toBeDisabled()
    expect(item.textContent).toBe('Make lead of AudioPolisalready lead')
    expect(item.querySelector('.map-menu-why')?.textContent).toBe('already lead')
    expect(item.getAttribute('aria-describedby')).toBe(item.querySelector('.map-menu-why')?.id)
  })
  it('the reasons the map passes are short and never repeat the project the row already names', () => {
    // 335: the reasons moved into lead-and-wake `agentMenuBlocked` (the lead row toggles Make / Remove as lead).
    const src = readFileSync(join(RENDERER, 'views/home/lead-and-wake.ts'), 'utf8')
    const call = src.match(/export function agentMenuBlocked[\s\S]*?\n\}\n/)?.[0].split('\n').slice(1).join('\n') ?? ''
    const reasons = [...call.matchAll(/'([^']+)'|`([^`]+)`/g)].map(m => m[1] ?? m[2])
    expect(reasons.length).toBeGreaterThanOrEqual(3)
    for (const r of reasons) { expect(r.length, r).toBeLessThanOrEqual(24); expect(r, r).not.toMatch(/\$\{|project/i) }
  })
  it('an action that applies is one enabled row with no reason', () => {
    render(<AgentMenu at={{ x: 10, y: 10 }} name="Ada P." project="AudioPolis" onMakeLead={noop} onClose={noop} />)
    const menu = screen.getByRole('menu')
    expect(menu.children).toHaveLength(1)
    expect(within(menu).getByRole('menuitem', { name: 'Make lead of AudioPolis' })).toBeEnabled()
    expect(menu.querySelector('.map-menu-why')).toBeNull()
  })
})

describe('the map menus open with nothing lit', () => {
  it('the menu, not its first item, takes focus; ↓/↑/Home/End walk the enabled items', () => {
    render(<CanvasMenu at={{ x: 10, y: 10 }} onAddAgent={noop} onSelectAll={noop} onFit={noop} onClose={noop} />)
    const menu = screen.getByRole('menu', { name: 'Map' })
    expect(document.activeElement).toBe(menu)
    const items = within(menu).getAllByRole('menuitem')
    fireEvent.keyDown(menu, { key: 'ArrowDown' }); expect(document.activeElement).toBe(items[0])
    fireEvent.keyDown(menu, { key: 'ArrowDown' }); expect(document.activeElement).toBe(items[1])
    fireEvent.keyDown(menu, { key: 'ArrowUp' }); expect(document.activeElement).toBe(items[0])
    fireEvent.keyDown(menu, { key: 'ArrowUp' }); expect(document.activeElement).toBe(items[2])
    fireEvent.keyDown(menu, { key: 'Home' }); expect(document.activeElement).toBe(items[0])
    fireEvent.keyDown(menu, { key: 'End' }); expect(document.activeElement).toBe(items[2])
  })
  it('a menu whose only item is disabled still takes focus and Escape still closes it', () => {
    let closed = 0
    render(<AgentMenu at={{ x: 10, y: 10 }} name="Ada P." project="AudioPolis" blocked="already lead" onMakeLead={noop} onClose={() => { closed++ }} />)
    const menu = screen.getByRole('menu')
    expect(document.activeElement).toBe(menu)
    fireEvent.keyDown(menu, { key: 'ArrowDown' }); expect(document.activeElement).toBe(menu)
    fireEvent.keyDown(menu, { key: 'Escape' }); expect(closed).toBe(1)
  })
})

type Measured = { theme: string; font: string; refFont: string; rowFonts: string[]; outline: string; shadow: string; focusVisible: boolean; menuOutline: string; rows: number }
let measured: Measured[] = []
describe.skipIf(!chromiumBinary)('275 map menus in Chromium (app CSS, app order)', () => {
  beforeAll(async () => {
    const canvas = render(<CanvasMenu at={{ x: 10, y: 10 }} onAddAgent={noop} onSelectAll={noop} onFit={noop} onClose={noop} />)
    await act(async () => {})
    const canvasHtml = canvas.container.innerHTML; canvas.unmount()
    const agent = render(<AgentMenu at={{ x: 260, y: 10 }} name="Ada P." project="AudioPolis" blocked="already lead" onMakeLead={noop} onClose={noop} />)
    const agentHtml = agent.container.innerHTML; agent.unmount()
    // The sidebar tab menu's own container and item classes (SidebarTabMenu.tsx) — the app's context-menu type.
    const sidebarSrc = readFileSync(join(RENDERER, 'components/sidebar/SidebarTabMenu.tsx'), 'utf8')
    const refClass = sidebarSrc.match(/className="(fixed z-\[60\][^"]*)"/)?.[1] ?? ''
    expect(refClass).toMatch(/text-\[\d+px\]/)
    const ref = `<div data-ref class="${refClass.replace('fixed', 'absolute')}" style="left:600px;top:10px"><button class="w-full text-left px-2.5 py-1">Rename…</button></div>`
    // Home's real ancestors: the Home section (its focus-ring rule is scoped to it) > the map shell > the surface.
    const page = (menus: string) => `<section class="hormesis-home h-full flex flex-col min-h-0 px-3 pb-3 pt-0 gap-2 text-sm"><div class="home-map-shell home-arrange"><div class="home-map-surface" style="position:relative;height:300px">${menus}${ref}</div></div></section>`
    const html = page(canvasHtml + agentHtml)
    const css = await appCss(html)
    measured = inChromium<Measured>(['dark', 'light'].map(theme => ({ theme, css, html, width: 900, height: 320 })), `
      await page.setContent('<html data-theme="'+input.theme+'"><head><style>'+input.css+'</style></head><body style="margin:0;background:rgb(var(--bg));font-family:system-ui">'+input.html+'</body></html>')
      // Keyboard modality (a Tab), then the first item focused — the case where :focus-visible matches and a ring would draw.
      await page.keyboard.press('Tab')
      await page.evaluate(() => document.querySelector('[aria-label="Map"] [role="menuitem"]').focus())
      return await page.evaluate((theme) => {
        const menu = document.querySelector('[aria-label="Map"]'), first = menu.querySelector('[role="menuitem"]'), cs = getComputedStyle(first)
        menu.focus()
        return { theme, font: getComputedStyle(menu).fontSize, refFont: getComputedStyle(document.querySelector('[data-ref] button')).fontSize,
          rowFonts: [...document.querySelectorAll('.map-canvas-menu [role="menuitem"]')].map(b => getComputedStyle(b).fontSize),
          outline: cs.outlineStyle, shadow: cs.boxShadow, focusVisible: first.matches(':focus-visible') || false, menuOutline: getComputedStyle(menu).outlineStyle,
          rows: document.querySelector('[aria-label="Agent Ada P."]').children.length }
      }, input.theme)`)
  }, 150000)

  it.each(['dark', 'light'])('%s: a keyboard-focused item draws no ring; the open menu draws no ring either', theme => {
    const m = measured.find(m => m.theme === theme)!
    expect(m.outline).toBe('none')
    expect(m.shadow).toBe('none')
    expect(m.menuOutline).toBe('none')
  })
  it.each(['dark', 'light'])('%s: the map menus use the app\'s context-menu font size', theme => {
    const m = measured.find(m => m.theme === theme)!
    expect(m.font).toBe(m.refFont)
    for (const f of m.rowFonts) expect(f).toBe(m.refFont)
  })
  it.each(['dark', 'light'])('%s: the blocked agent menu is one row', theme => {
    expect(measured.find(m => m.theme === theme)!.rows).toBe(1)
  })
})
