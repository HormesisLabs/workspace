import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { TerminalTab } from '../stores/terminalStore'
import { PREVIEW_HOME_KEY, PREVIEW_REVEAL_EVENT, usePreviewDock } from './usePreviewDock'

afterEach(() => localStorage.clear())
const main = (id: string, domainId = 'p') => ({ id, domainId, region: 'main', title: id }) as unknown as TerminalTab
const preview = (id: string, owner: string, domainId = 'p') => ({ id, domainId, region: 'right', ownerTabId: owner, title: id }) as unknown as TerminalTab
const map = (...tabs: TerminalTab[]) => Object.fromEntries(tabs.map(t => [t.id, t]))
type Props = Parameters<typeof usePreviewDock>[0]
const mount = (props: Props) => renderHook((p: Props) => usePreviewDock(p), { initialProps: props })

it('stays closed in Home after the human closes it: polling, flicker, background agent previews and remounts', () => {
  localStorage.setItem('hw.preview.open', JSON.stringify({ [PREVIEW_HOME_KEY]: true }))
  const tabs = map(main('agent'), preview('pv1', 'agent'))
  const props: Props = { tabs, ownerTabId: 'agent', domainId: 'p', homeOpen: true }
  const { result, rerender, unmount } = mount(props)
  expect(result.current.previewOpen).toBe(true)
  act(() => result.current.setPreviewOpenUser(false))
  // Passive refresh: a new tabs object with the same content.
  rerender({ ...props, tabs: { ...tabs } })
  // A broadcast that briefly drops the preview and then restores it.
  rerender({ ...props, tabs: map(main('agent')) })
  rerender({ ...props, tabs: map(main('agent'), preview('pv1', 'agent')) })
  // A background agent opens a brand-new preview for the inspected tab.
  rerender({ ...props, tabs: map(main('agent'), preview('pv1', 'agent'), preview('pv2', 'agent')) })
  expect(result.current.previewOpen).toBe(false)
  unmount()
  expect(mount({ ...props, tabs: map(main('agent'), preview('pv1', 'agent'), preview('pv2', 'agent')) }).result.current.previewOpen).toBe(false)
})

it('an explicit human open reveals the dock once, in Home too, and is remembered', () => {
  const props: Props = { tabs: map(main('agent'), preview('pv1', 'agent')), ownerTabId: 'agent', domainId: 'p', homeOpen: true }
  const { result, rerender } = mount(props)
  expect(result.current.previewOpen).toBe(false)
  act(() => { window.dispatchEvent(new CustomEvent(PREVIEW_REVEAL_EVENT)) })
  expect(result.current.previewOpen).toBe(true)
  rerender({ ...props, tabs: { ...props.tabs } })
  expect(result.current.previewOpen).toBe(true)
  expect(JSON.parse(localStorage.getItem('hw.preview.open')!)[PREVIEW_HOME_KEY]).toBe(true)
})

it('keeps Home and project choices separate, and switching the inspected agent restores rather than forces', () => {
  localStorage.setItem('hw.preview.open', JSON.stringify({ p: true }))
  const tabs = map(main('a'), main('b'), preview('pa', 'a'), preview('pb', 'b'))
  const { result, rerender } = mount({ tabs, ownerTabId: 'a', domainId: 'p', homeOpen: false })
  expect(result.current.previewOpen).toBe(true)
  // Entering Home (never opened there) does not bring the project's dock along.
  rerender({ tabs, ownerTabId: 'a', domainId: 'p', homeOpen: true })
  expect(result.current.previewOpen).toBe(false)
  // Selecting another agent in Home: still the Home choice, not reopened.
  rerender({ tabs, ownerTabId: 'b', domainId: 'p', homeOpen: true })
  expect(result.current.previewOpen).toBe(false)
  // Leaving Home restores the project's remembered open dock.
  rerender({ tabs, ownerTabId: 'a', domainId: 'p', homeOpen: false })
  expect(result.current.previewOpen).toBe(true)
})

it('outside Home a genuinely new preview for the tab on screen still reveals (agent openPreview beside your terminal)', () => {
  const props: Props = { tabs: map(main('t')), ownerTabId: 't', domainId: 'p', homeOpen: false }
  const { result, rerender } = mount(props)
  expect(result.current.previewOpen).toBe(false)
  rerender({ ...props, tabs: map(main('t'), preview('new', 't')) })
  expect(result.current.previewOpen).toBe(true)
  // Closed by the human, then the same preview is re-activated/re-broadcast: stays closed.
  act(() => result.current.setPreviewOpenUser(false))
  rerender({ ...props, tabs: map(main('t'), preview('new', 't')) })
  expect(result.current.previewOpen).toBe(false)
  // Another tab's new preview does not open this tab's dock.
  rerender({ ...props, tabs: map(main('t'), main('u'), preview('new', 't'), preview('other', 'u')) })
  expect(result.current.previewOpen).toBe(false)
})

it('never changes the inspected agent or the active tab while the dock opens, closes or refreshes', async () => {
  const { useHome } = await import('../lib/open-home')
  const { useTerminalStore } = await import('../stores/terminalStore')
  useHome.setState({ open: true, terminal: { tabId: 'agent', paneId: 'agent-p', title: 'Agent' } })
  const beforeHome = useHome.getState().terminal
  const beforeActive = useTerminalStore.getState().activeTabByDomain
  const props: Props = { tabs: map(main('agent'), preview('pv1', 'agent')), ownerTabId: 'agent', domainId: 'p', homeOpen: true }
  const { result, rerender } = mount(props)
  act(() => { window.dispatchEvent(new CustomEvent(PREVIEW_REVEAL_EVENT)) })
  act(() => result.current.setPreviewOpenUser(false))
  rerender({ ...props, tabs: map(main('agent'), preview('pv1', 'agent'), preview('pv2', 'agent')) })
  expect(useHome.getState().terminal).toBe(beforeHome)
  expect(useTerminalStore.getState().activeTabByDomain).toBe(beforeActive)
  useHome.setState({ open: false, terminal: undefined })
})
