/** 275 r3 (VERDICT F2; founder, 163.png "this is terrible"): the map's Layout ▾ menu says each thing once.
 *  - One action, one row: no two rows run the same layout call (with a selection, "Arrange ‹scope›" IS the selection's
 *    arrange or tidy, so the old "Arrange N selected · moves N" / "Tidy up 1 selected" rows repeated it).
 *  - No disabled row plus a row explaining it: with no single container selected the fit rows are absent, not three rows
 *    of "Select one project…" + two greyed radios; with nothing selected there are no greyed selection rows either.
 *  - The app's menu scale (the map menus, map-tools.css): 11 px text, 24 px rows — measured in Chromium with the app's CSS
 *    in the app's order. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { HomeLayoutMenu, type HomeLayoutTarget } from './HomeLayoutMenu'
import { appCss, chromiumBinary, inChromium } from './home/chromium-page.testutil'
import { kbd } from '../lib/platform'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const containers: HomeLayoutTarget[] = [
  { key: 'project:birdbite', title: 'BirdBite', kind: 'project' },
  { key: 'group:marketing', title: 'Marketing', kind: 'group' },
]
const area = { width: 1200, height: 800 } as never
const api = (selected: string[]) => {
  const calls: string[] = []
  const rec = (name: string) => (...args: unknown[]) => { calls.push(`${name}(${args.filter(a => typeof a === 'string').join(',')})`) }
  const layout = {
    autoArrange: rec('autoArrange'), arrangement: undefined, undoArrange: rec('undoArrange'), selectedKeys: new Set(selected),
    fitMode: () => 'fit-content' as const, setFitMode: rec('setFitMode'), arrangeSelection: rec('arrangeSelection'),
    resetScope: rec('resetScope'), rearrangeAll: rec('rearrangeAll'), canUndo: true, undoMessage: 'Arranged map',
    arrangeScope: (a: unknown) => { if (!selected.length) layout.autoArrange(a); else layout.arrangeSelection(selected.length >= 2 ? 'arrange' : 'tidy', a) },
  }
  return { layout, calls }
}
const open = (selected: string[]) => {
  vi.stubGlobal('PointerEvent', MouseEvent)
  const a = api(selected)
  render(<HomeLayoutMenu layout={a.layout as never} area={area} containers={containers} />)
  fireEvent.click(screen.getByRole('button', { name: /Layout/ }))
  return { ...a, menu: screen.getByRole('menu', { name: 'Layout' }) }
}
const rows = (menu: HTMLElement) => [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemradio"]')]
/** The layout call each enabled row makes, one fresh menu per row. */
const actionsOf = (selected: string[]) => {
  const n = rows(open(selected).menu).length; cleanup()
  const out: { label: string; call: string }[] = []
  for (let i = 0; i < n; i++) {
    const { menu, calls } = open(selected), row = rows(menu)[i]
    if (!row.disabled) { fireEvent.click(row); out.push({ label: row.textContent ?? '', call: calls.join(' ') }) }
    cleanup()
  }
  return out
}
const SCOPES: [string, string[]][] = [['nothing selected', []], ['one container selected', ['project:birdbite']], ['two selected', ['project:birdbite', 'group:marketing']]]

describe('275 r3 Layout menu: one action, one row', () => {
  it.each(SCOPES)('%s: no two rows make the same layout call', (_, selected) => {
    const actions = actionsOf(selected)
    expect(actions.length).toBeGreaterThan(0)
    const byCall = new Map<string, string[]>()
    for (const a of actions) byCall.set(a.call, [...(byCall.get(a.call) ?? []), a.label])
    const dupes = [...byCall.entries()].filter(([, labels]) => labels.length > 1)
    expect(dupes, JSON.stringify(dupes)).toEqual([])
  })
  it('nothing selected: no greyed selection rows, no fit rows, no explanation row', () => {
    const { menu } = open([])
    expect(rows(menu).map(r => r.textContent)).not.toContainEqual(expect.stringMatching(/selection|selected/i))
    expect(menu.querySelectorAll('[role="menuitemradio"]')).toHaveLength(0)
    expect(menu.textContent).not.toMatch(/Select one/)
    expect(menu.querySelectorAll('p')).toHaveLength(0)
  })
  it('nothing selected: the only greyed row is one with nothing to act on yet (Undo), and it says so on its own row', () => {
    vi.stubGlobal('PointerEvent', MouseEvent)
    const a = api([]); (a.layout as { canUndo: boolean }).canUndo = false
    render(<HomeLayoutMenu layout={a.layout as never} area={area} containers={containers} />)
    fireEvent.click(screen.getByRole('button', { name: /Layout/ }))
    const disabled = rows(screen.getByRole('menu')).filter(r => r.disabled)
    expect(disabled.map(r => r.textContent?.replace(kbd('⌘Z'), ''))).toEqual(['Undo arranged map'])
  })
  it('one container selected: its fit is two radio rows, enabled, one line each (the detail is the tooltip)', () => {
    const { menu } = open(['group:marketing'])
    const radios = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
    expect(radios.map(r => r.textContent)).toEqual(['Fit container to content', 'Fit content to container'])
    for (const r of radios) { expect(r).toBeEnabled(); expect(r.title).toMatch(/\.$/) }
  })
  it('two selected: Arrange and Tidy up each appear once, each with its shortcut', () => {
    const { menu } = open(['project:birdbite', 'group:marketing'])
    const labels = rows(menu).map(r => r.textContent)
    expect(labels.filter(l => /^Arrange 2 selected/.test(l ?? ''))).toEqual([`Arrange 2 selected${kbd('⌃⌥A')}`])
    expect(labels.filter(l => /^Tidy up 2 selected/.test(l ?? ''))).toEqual([`Tidy up 2 selected${kbd('⌃⌥T')}`])
  })
})

type Measured = { scope: string; theme: string; menuFont: string; rows: { text: string; h: number; font: string }[] }
let measured: Measured[] = []
describe.skipIf(!chromiumBinary)('275 r3 Layout menu in Chromium (app CSS, app order): the menu scale', () => {
  beforeAll(async () => {
    const pages: { scope: string; html: string }[] = []
    for (const [scope, selected] of SCOPES) {
      const { menu } = open(selected); await act(async () => {})
      menu.setAttribute('data-placed', ''); menu.style.cssText = 'top:8px;left:8px'
      pages.push({ scope, html: menu.outerHTML }); cleanup()
    }
    const css = await appCss(pages.map(p => p.html).join('\n'))
    measured = inChromium<Measured>(pages.flatMap(p => ['dark', 'light'].map(theme => ({ ...p, theme, css, width: 600, height: 500 }))), `
      await page.setContent('<html data-theme="'+input.theme+'"><head><style>'+input.css+'</style></head><body style="margin:0;background:rgb(var(--bg));font-family:system-ui">'+input.html+'</body></html>')
      return await page.evaluate(([scope, theme]) => {
        const menu = document.querySelector('[role="menu"]')
        return { scope, theme, menuFont: getComputedStyle(menu).fontSize,
          rows: [...menu.querySelectorAll('[role="menuitem"], [role="menuitemradio"]')].map(b => ({ text: b.textContent, h: b.getBoundingClientRect().height, font: getComputedStyle(b).fontSize })) }
      }, [input.scope, input.theme])`)
  }, 150000)

  it.each(SCOPES.flatMap(([s]) => [[s, 'dark'], [s, 'light']]))('%s, %s: 11 px type and 24 px rows', (scope, theme) => {
    const m = measured.find(m => m.scope === scope && m.theme === theme)!
    expect(m.menuFont).toBe('11px')
    expect(m.rows.length).toBeGreaterThan(0)
    for (const r of m.rows) { expect(r.font, r.text).toBe('11px'); expect(r.h, r.text).toBe(24) }
  })
})
