import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { HomeWorkRail, readWorkRail } from './HomeWorkRail'
import type { WorkRow } from './home-work-model'
import { useHome } from '../lib/open-home'
import { FOCUS_TERMINAL_EVENT } from '../lib/terminal-focus'
import { isReturnToMapKey, useReturnToMap } from '../layouts/HomeDockHeader'

/**
 * 221 B · the founder, 26 Sep: "when I click 'needs me to open in a terminal', the terminal should be opened in the
 * workspace/graph view and not switch to the direct tab view." Open / Open to answer from Home's Work rail (the rail
 * the map embeds, HomeActivityMap → <HomeWorkRail embedded>) used `openWorkPane`, whose first act is useHome.hide().
 */

const PANE = 'pm-pane'
const TAB = { id: 'pm-tab', domainId: 'hw', title: 'PM', userRenamed: false, activePaneId: PANE, tree: { kind: 'leaf', id: PANE, sessionId: 'pm-live', paneKind: 'claude', userTitle: 'Hormesis Workpace PM' } }
const ask: WorkRow = { id: 'ask', source: 'prompt', group: 'Needs you', state: 'Needs your answer', glyph: 'needs-you', task: 'Open the agent to see what it wants', owner: { paneId: PANE, sessionId: 'pm-live', title: 'Hormesis Workpace PM' }, at: 900 } as WorkRow

const api = {
  snapshot: vi.fn(async () => ({ tabs: { [TAB.id]: TAB } })),
  setActivePane: vi.fn(async () => undefined),
  frame: vi.fn(async () => ({ ok: true })),
}
const navigations: unknown[] = []
const focusRequests: string[] = []
const onNavigate = (e: Event) => navigations.push((e as CustomEvent).detail)
const onFocus = (e: Event) => focusRequests.push((e as CustomEvent).detail.paneId)

beforeEach(() => {
  api.snapshot.mockClear(); api.setActivePane.mockClear(); api.frame.mockClear(); navigations.length = 0; focusRequests.length = 0
  ;(window as unknown as { workspace: unknown }).workspace = { tabs: { snapshot: api.snapshot, setActivePane: api.setActivePane }, layout: { frame: api.frame } }
  useHome.setState({ open: true, bootDefault: false, terminal: undefined, inspectionRequest: 0 })
  window.addEventListener('workspace-navigate', onNavigate)
  window.addEventListener(FOCUS_TERMINAL_EVENT, onFocus)
})
afterEach(() => {
  cleanup(); localStorage.clear()
  window.removeEventListener('workspace-navigate', onNavigate)
  window.removeEventListener(FOCUS_TERMINAL_EVENT, onFocus)
  delete (window as unknown as { workspace?: unknown }).workspace
})

const rail = () => render(<HomeWorkRail embedded rows={[ask]} now={1000} preferences={{ ...readWorkRail(null), closedGroups: [] }} update={vi.fn()} narrow={false}
  onSelect={vi.fn()} onShow={vi.fn()} canShow={() => true} onHistory={vi.fn()} onMessages={vi.fn()} onActivity={vi.fn()} />)
const settle = () => act(async () => { for (let i = 0; i < 4; i++) await new Promise<void>((r) => requestAnimationFrame(() => r())) })

// N1 polish: a Needs-you row's second "Open" duplicated "Open to answer" and is gone (card 8a51a4ff).
describe.each([['Open to answer']])('B1 · %s from Home', (label) => {
  it('stays on the map: the terminal opens in Home\'s dock, the card is selected in place (283: no camera move, no spotlight), the keyboard goes to the terminal', async () => {
    rail()
    fireEvent.click(screen.getAllByRole('button', { name: new RegExp(`^${label}$`) })[0])
    await settle()
    const home = useHome.getState()
    expect(home.open).toBe(true) // never hide(): the map stays
    expect(home.terminal).toEqual({ tabId: TAB.id, paneId: PANE, title: 'Hormesis Workpace PM' })
    expect(home.inspectionRequest).toBe(1) // reveal: the map selects the card
    expect(api.setActivePane).not.toHaveBeenCalled()
    expect(navigations).toEqual([]) // no tab-view navigation
    expect(api.frame).not.toHaveBeenCalled() // 283: no camera move, no focus spotlight
    expect(focusRequests).toEqual([PANE])
  })
})

it('B2 · 283: opening, answering in and closing the dock never touch the camera', async () => {
  rail()
  fireEvent.click(screen.getByRole('button', { name: 'Open to answer' }))
  await settle()
  act(() => useHome.getState().inspect(undefined))
  await settle()
  expect(api.frame).not.toHaveBeenCalled()
})

// 359 N1 (PM ruling 5 Dec: anything that opens an AGENT opens it docked beside the map; the full view is only the dock's
// own button). Was 'B3 · outside Home, Open keeps today's path to the tab'.
it('B3 · outside Home (the tab view is showing), Open shows Home with the agent docked beside the map', async () => {
  useHome.setState({ open: false })
  rail()
  fireEvent.click(screen.getByRole('button', { name: 'Open to answer' }))
  await settle()
  expect(useHome.getState()).toMatchObject({ open: true, terminal: { tabId: TAB.id, paneId: PANE } })
  expect(api.setActivePane).not.toHaveBeenCalled()
  expect(navigations).toEqual([])
})

// 283 (founder, 1 Oct) replaced 233's idle rule: plain Esc in the terminal always reaches the agent (dock-esc.283.test.tsx
// proves it against a real xterm). The way back is ⌘Esc (Ctrl+Esc off the Mac) or ×. B4 keeps the hand-back to the map.
describe('B4 · the way back to the map (221 B; 283: only the explicit chord)', () => {
  function dock() {
    const root = document.createElement('div'); root.setAttribute('data-home-dock', 'true')
    const xterm = document.createElement('div'); xterm.className = 'xterm'
    const helper = document.createElement('textarea'); xterm.appendChild(helper)
    const close = document.createElement('button'); const field = document.createElement('input')
    root.append(xterm, close, field); document.body.appendChild(root)
    return { root, helper, close, field }
  }
  const mac = /Mac/i.test(navigator.platform || navigator.userAgent)
  const chord = mac ? { metaKey: true } : { ctrlKey: true }
  const key = (target: Element, mods: Partial<KeyboardEvent> = {}) => ({ key: 'Escape', metaKey: false, ctrlKey: false, altKey: false, target, ...mods })
  it('only the chord returns: plain Esc in the terminal, on a dock button or in the rename field does not; outside the dock is not ours', () => {
    const d = dock()
    try {
      for (const t of [d.helper, d.close, d.field]) expect(isReturnToMapKey(key(t, chord))).toBe(true)
      for (const t of [d.helper, d.close, d.field]) expect(isReturnToMapKey(key(t))).toBe(false)
      expect(isReturnToMapKey(key(d.helper, { altKey: true }))).toBe(false) // a chord is someone else's shortcut
      expect(isReturnToMapKey(key(document.body, chord))).toBe(false)
    } finally { d.root.remove() }
  })

  it('the chord in the terminal closes the dock before xterm sees it, and hands the keyboard to the map', async () => {
    const d = dock()
    const map = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); map.setAttribute('aria-label', 'Workspace activity map'); map.setAttribute('tabindex', '-1'); document.body.appendChild(map)
    const xtermSaw = vi.fn(); d.helper.addEventListener('keydown', xtermSaw)
    function Hook() { useReturnToMap(); return null }
    render(<Hook />)
    useHome.setState({ terminal: { tabId: TAB.id, paneId: PANE, title: 'PM' } })
    await settle()
    try {
      d.helper.focus()
      fireEvent.keyDown(d.helper, { key: 'Escape' })
      expect(xtermSaw).toHaveBeenCalledTimes(1) // plain Esc: the agent's
      expect(useHome.getState().terminal?.paneId).toBe(PANE)
      fireEvent.keyDown(d.helper, { key: 'Escape', ...chord })
      expect(xtermSaw).toHaveBeenCalledTimes(1) // the chord never reached the agent
      expect(useHome.getState().terminal).toBeUndefined()
      expect(useHome.getState().open).toBe(true)
      await settle()
      expect(document.activeElement).toBe(map)
    } finally { d.root.remove(); map.remove() }
  })
})
