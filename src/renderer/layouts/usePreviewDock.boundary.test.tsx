import ts from 'typescript'
import { readFileSync } from 'node:fs'
import { useRef } from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { ImperativePanelHandle } from 'react-resizable-panels'
// The real BROWSER build: its initial layout calls onExpand, which hook-only tests cannot see.
import { Panel, PanelGroup, PanelResizeHandle } from '../../../node_modules/react-resizable-panels/dist/react-resizable-panels.browser.development.esm.js'
import type { TerminalTab } from '../stores/terminalStore'
import { PREVIEW_HOME_KEY, PREVIEW_REVEAL_EVENT, previewNow, usePreviewDock, usePreviewPanelSync } from './usePreviewDock'

const original = window.workspace
afterEach(() => { cleanup(); localStorage.clear(); Object.assign(window, { workspace: original }) })
const saved = () => JSON.parse(localStorage.getItem('hw.preview.open') ?? '{}') as Record<string, boolean>
const tabs = (owner: string) => ({ [owner]: { id: owner, region: 'main' }, [`pv-${owner}`]: { id: `pv-${owner}`, region: 'right', ownerTabId: owner } }) as unknown as Record<string, TerminalTab>

let exposed: { ref: { current: ImperativePanelHandle | null } | null; sync: ReturnType<typeof usePreviewPanelSync> | null; readonly panel: ImperativePanelHandle | null } = { ref: null, sync: null, get panel() { return this.ref?.current ?? null } }
/** The same wiring WorkspaceLayout uses: hook + panel sync + real PanelGroup/Panel/handle. */
function Dock({ homeOpen = true, domainId = 'p', owner = 'agent' }: { homeOpen?: boolean; domainId?: string; owner?: string }) {
  const { previewOpen, setPreviewOpen, setPreviewOpenUser } = usePreviewDock({ tabs: tabs(owner), ownerTabId: owner, domainId, homeOpen })
  const ref = useRef<ImperativePanelHandle>(null)
  const sync = usePreviewPanelSync(ref, previewOpen, setPreviewOpen, setPreviewOpenUser)
  exposed.ref = ref; exposed.sync = sync
  return <>
    <output data-testid="open">{String(previewOpen)}</output>
    <button onClick={() => setPreviewOpenUser(false)}>Hide</button>
    <button onClick={() => setPreviewOpenUser(true)}>Show</button>
    <PanelGroup direction="horizontal" autoSaveId="workspace-main-preview">
      <Panel id="main" order={1} minSize={30}>Main</Panel>
      <PanelResizeHandle {...sync.handleProps} />
      <Panel id="preview" order={2} ref={ref} collapsible collapsedSize={0} defaultSize={30} minSize={15} maxSize={50} onCollapse={sync.onCollapse} onExpand={sync.onExpand}>Preview</Panel>
    </PanelGroup>
  </>
}
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

it('P1: the real panel initial layout (defaultSize 30) neither saves nor shows a Home dock the human closed', async () => {
  localStorage.setItem('hw.preview.open', JSON.stringify({ [PREVIEW_HOME_KEY]: false }))
  render(<Dock />)
  await flush()
  expect(screen.getByTestId('open').textContent).toBe('false')
  expect(saved()[PREVIEW_HOME_KEY]).toBe(false)
  expect(exposed.panel?.isCollapsed()).toBe(true)
})

it('P1: with no saved choice the initial layout does not invent an open preference', async () => {
  render(<Dock />)
  await flush()
  expect(screen.getByTestId('open').textContent).toBe('false')
  expect(saved()[PREVIEW_HOME_KEY]).toBeUndefined()
})

it('a remembered open dock with content mounts open and stays saved open', async () => {
  localStorage.setItem('hw.preview.open', JSON.stringify({ p: true }))
  render(<Dock homeOpen={false} />)
  await flush()
  expect(screen.getByTestId('open').textContent).toBe('true')
  expect(exposed.panel?.isCollapsed()).toBe(false)
  expect(saved().p).toBe(true)
})

it('Hide and Show persist through a full panel remount', async () => {
  const first = render(<Dock />)
  fireEvent.click(screen.getByText('Show'))
  await flush()
  expect(exposed.panel?.isCollapsed()).toBe(false)
  fireEvent.click(screen.getByText('Hide'))
  await flush()
  expect(exposed.panel?.isCollapsed()).toBe(true)
  first.unmount()
  render(<Dock />)
  await flush()
  expect(screen.getByTestId('open').textContent).toBe('false')
  expect(saved()[PREVIEW_HOME_KEY]).toBe(false)
})

it('only a human handle resize is saved; a non-human panel collapse/expand is not', async () => {
  localStorage.setItem('hw.preview.open', JSON.stringify({ [PREVIEW_HOME_KEY]: true }))
  render(<Dock />)
  await flush()
  expect(exposed.panel?.isCollapsed()).toBe(false)
  // Library/constraint collapse: visible state follows, saved choice does not.
  act(() => exposed.panel!.collapse())
  await flush()
  expect(screen.getByTestId('open').textContent).toBe('false')
  expect(saved()[PREVIEW_HOME_KEY]).toBe(true)
  // Human drag on the handle that expands: saved.
  act(() => { exposed.sync!.handleProps.onDragging(true); exposed.panel!.expand() })
  act(() => exposed.sync!.handleProps.onDragging(false))
  await flush()
  expect(screen.getByTestId('open').textContent).toBe('true')
  expect(saved()[PREVIEW_HOME_KEY]).toBe(true)
  act(() => { exposed.sync!.handleProps.onDragging(true); exposed.panel!.collapse() })
  act(() => exposed.sync!.handleProps.onDragging(false))
  await flush()
  expect(saved()[PREVIEW_HOME_KEY]).toBe(false)
  // A later non-human expand is put back.
  act(() => exposed.panel!.expand())
  await flush()
  expect(exposed.panel?.isCollapsed()).toBe(true)
  expect(screen.getByTestId('open').textContent).toBe('false')
})

// P2 uses the actual App.tsx link handler, transpiled from source, so the test follows the shipped code.
const appSource = readFileSync('src/renderer/App.tsx', 'utf8')
const start = appSource.indexOf('    function onOpenPreview(e: Event)')
const handlerSource = appSource.slice(start, appSource.indexOf("    window.addEventListener('workspace-open-preview'", start))
function appLinkHandler() {
  const pending: Array<(v: { tabId: string }) => void> = []
  Object.assign(window, { workspace: { ...original, tabs: { ...(original as any)?.tabs, openPreviewInRegion: () => new Promise(r => pending.push(r as never)) } } })
  const js = ts.transpileModule(`${handlerSource}\nreturn onOpenPreview`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const handler = new Function('activeDomainRef', 'previewNow', 'PREVIEW_REVEAL_EVENT', js)({ current: { id: 'p' } }, previewNow, PREVIEW_REVEAL_EVENT) as (e: Event) => void
  const click = (tabId: string) => handler(new CustomEvent('workspace-open-preview', { detail: { path: '/x.md', tabId } }))
  return { click, resolve: async (i: number, tabId: string) => { await act(async () => { pending[i]({ tabId }); await Promise.resolve(); await Promise.resolve() }) } }
}
const dockHook = (owner: string) => renderHook((o: string) => usePreviewDock({ tabs: { ...tabs('a'), ...tabs('b') }, ownerTabId: o, domainId: 'p', homeOpen: true }), { initialProps: owner })

it('P2: a slow link result for tab A does not reopen after switching to B and closing', async () => {
  expect(start).toBeGreaterThan(0)
  const app = appLinkHandler()
  const hook = dockHook('a')
  act(() => app.click('a'))
  hook.rerender('b')
  act(() => hook.result.current.setPreviewOpenUser(false))
  await app.resolve(0, 'pv-a')
  expect(hook.result.current.previewOpen).toBe(false)
})

it('P2: a slow link result does not overrule a newer close for the same owner', async () => {
  const app = appLinkHandler()
  const hook = dockHook('a')
  act(() => app.click('a'))
  act(() => hook.result.current.setPreviewOpenUser(false))
  await app.resolve(0, 'pv-a')
  expect(hook.result.current.previewOpen).toBe(false)
})

it('P2: an explicit link open for the tab on screen opens once when it resolves', async () => {
  const app = appLinkHandler()
  const hook = dockHook('a')
  act(() => app.click('a'))
  expect(hook.result.current.previewOpen).toBe(false)
  await app.resolve(0, 'pv-a')
  expect(hook.result.current.previewOpen).toBe(true)
})

it('P2: a slow link result for tab A does not open the dock after the human moved to B (no close in between)', async () => {
  const app = appLinkHandler()
  const hook = dockHook('a')
  act(() => app.click('a'))
  hook.rerender('b')
  await app.resolve(0, 'pv-a')
  expect(hook.result.current.previewOpen).toBe(false)
})

it('a real keyboard resize on the handle reopens a closed Home dock and is saved (library keydown ordering)', async () => {
  localStorage.setItem('hw.preview.open', JSON.stringify({ [PREVIEW_HOME_KEY]: false }))
  render(<Dock />)
  await flush()
  expect(exposed.panel?.isCollapsed()).toBe(true)
  const handle = screen.getByRole('separator')
  // 'Home' on the separator expands the right panel in the library's own keydown listener.
  act(() => { fireEvent.keyDown(handle, { key: 'Home' }) })
  await flush()
  expect(screen.getByTestId('open').textContent).toBe('true')
  expect(exposed.panel?.isCollapsed()).toBe(false)
  expect(saved()[PREVIEW_HOME_KEY]).toBe(true)
  // Keyboard collapse is a human close too.
  act(() => { fireEvent.keyDown(handle, { key: 'End' }) })
  await flush()
  expect(screen.getByTestId('open').textContent).toBe('false')
  expect(saved()[PREVIEW_HOME_KEY]).toBe(false)
  // Intent does not linger: a later non-human expand is still undone.
  await act(async () => { await new Promise(r => setTimeout(r, 5)) })
  act(() => exposed.panel!.expand())
  await flush()
  expect(exposed.panel?.isCollapsed()).toBe(true)
})
