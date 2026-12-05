import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeDockHeader } from './HomeDockHeader'
import { ProjectTabTree } from './WorkspaceLayout'
import { useHome, type HomeTerminal } from '../lib/open-home'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { leaves, type SplitNode } from '../../shared/splitTree'
import type { Domain } from '../../shared/types'

/**
 * Home dock header rename. The component commits through the EXISTING pane
 * rename channel (`tabs.renamePane`); main's behaviour for that channel is
 * pinned in tab-store.test.ts ("Home dock rename — …"). Here the broadcast is
 * simulated by applying main's documented single-pane rule to the real store.
 */

const agentLeaf = (id: string, extra: Partial<SplitNode> = {}) => ({ kind: 'leaf', id, sessionId: `${id}-s`, paneKind: 'claude', title: 'Provider title', ...extra }) as SplitNode
const tab = (id: string, extra: Partial<TerminalTab> = {}): TerminalTab => ({ id, domainId: 'd-robo', cwd: '/w', title: 'Provider title', tree: agentLeaf(`${id}-p`), activePaneId: `${id}-p`, ...extra })
const dock = (tabId: string, paneId = `${tabId}-p`): HomeTerminal => ({ tabId, paneId, title: 'stale' })

let renamePane: ReturnType<typeof vi.fn>
/** main's setLeafUserTitle for a single-pane tab, then its broadcast. */
function applyMainRename(tabId: string, paneId: string, title: string | null) {
  const s = useTerminalStore.getState()
  const t = s.tabs[tabId]
  const walk = (n: SplitNode): SplitNode => n.kind === 'leaf' ? (n.id === paneId ? { ...n, userTitle: title ?? undefined } : n) : { ...n, a: walk(n.a), b: walk(n.b) }
  const single = leaves(t.tree).length === 1
  useTerminalStore.setState({ tabs: { ...s.tabs, [tabId]: { ...t, tree: walk(t.tree), ...(single ? (title ? { title, userRenamed: true } : { userRenamed: false }) : {}) } } })
}
const setLeaf = (tabId: string, paneId: string, patch: Record<string, unknown>) => act(() => {
  const s = useTerminalStore.getState()
  const t = s.tabs[tabId]
  const walk = (n: SplitNode): SplitNode => n.kind === 'leaf' ? (n.id === paneId ? { ...n, ...patch } as SplitNode : n) : { ...n, a: walk(n.a), b: walk(n.b) }
  useTerminalStore.setState({ tabs: { ...s.tabs, [tabId]: { ...t, tree: walk(t.tree) } } })
})
const nameButton = () => screen.getByTitle('Rename agent')
const input = () => screen.getByRole('textbox', { name: 'Agent name' }) as HTMLInputElement
const raf = () => act(async () => { await new Promise(r => requestAnimationFrame(() => r(null))) })

beforeEach(() => {
  localStorage.clear()
  useTerminalStore.getState().hydrate({ tabs: { solo: tab('solo'), other: tab('other', { title: 'Other tab', tree: agentLeaf('other-p', { title: 'Other agent' }) }) }, tabsByDomain: { 'd-robo': ['solo', 'other'] }, activeTabByDomain: { 'd-robo': 'other' } })
  renamePane = vi.fn(async (tabId: string, paneId: string, title: string | null) => { applyMainRename(tabId, paneId, title) })
  Object.assign(window.workspace, { tabs: { renamePane } })
  useHome.setState({ open: true, terminal: dock('solo') })
})
afterEach(() => cleanup())

describe('Home dock header rename', () => {
  it('shows the live name (not the stale inspect label) and opens an editor with it, selected', () => {
    render(<HomeDockHeader terminal={dock('solo')} />)
    expect(nameButton()).toHaveTextContent('Provider title')
    fireEvent.click(nameButton())
    expect(input().value).toBe('Provider title')
    expect(document.activeElement).toBe(input())
    expect(input().selectionStart).toBe(0)
    expect(input().selectionEnd).toBe('Provider title'.length)
  })

  it('Enter commits the trimmed name through the pane rename API; Home and the sidebar row agree', async () => {
    const navigate = vi.fn()
    window.addEventListener('workspace-navigate', navigate)
    const setActiveTab = vi.fn(async () => {})
    useTerminalStore.setState({ setActiveTab })
    render(<>
      <HomeDockHeader terminal={dock('solo')} />
      <ProjectTabTree domain={{ id: 'd-robo', name: 'Roboshop', isActive: true } as Domain} isActiveProject={false} onSelectProject={() => {}} />
    </>)
    fireEvent.click(nameButton())
    fireEvent.change(input(), { target: { value: '  Reviewer  ' } })
    await act(async () => { fireEvent.keyDown(input(), { key: 'Enter' }) })
    expect(renamePane).toHaveBeenCalledTimes(1)
    expect(renamePane).toHaveBeenCalledWith('solo', 'solo-p', 'Reviewer')
    expect(nameButton()).toHaveTextContent('Reviewer')
    expect(useHome.getState().terminal).toEqual({ tabId: 'solo', paneId: 'solo-p', title: 'Reviewer' })
    expect(document.querySelector('[data-tab-row="solo"]')).toHaveTextContent('Reviewer')
    // Same pane, same session; nothing navigated.
    expect(leaves(useTerminalStore.getState().tabs.solo.tree)[0]).toMatchObject({ id: 'solo-p', sessionId: 'solo-p-s' })
    expect(navigate).not.toHaveBeenCalled()
    expect(setActiveTab).not.toHaveBeenCalled()
    window.removeEventListener('workspace-navigate', navigate)
    await raf()
    expect(document.activeElement).toBe(nameButton())
  })

  it('Escape cancels: nothing is written and the name is unchanged', () => {
    render(<HomeDockHeader terminal={dock('solo')} />)
    fireEvent.click(nameButton())
    fireEvent.change(input(), { target: { value: 'Something else' } })
    fireEvent.keyDown(input(), { key: 'Escape' })
    expect(renamePane).not.toHaveBeenCalled()
    expect(nameButton()).toHaveTextContent('Provider title')
  })

  it('confirming the current name writes nothing (an automatic name is not frozen into a manual one)', () => {
    render(<HomeDockHeader terminal={dock('solo')} />)
    fireEvent.click(nameButton())
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(renamePane).not.toHaveBeenCalled()
  })

  it('empty clears a manual name back to the automatic one; empty without a manual name writes nothing', async () => {
    setLeaf('solo', 'solo-p', { userTitle: 'Reviewer' })
    render(<HomeDockHeader terminal={dock('solo')} />)
    expect(nameButton()).toHaveTextContent('Reviewer')
    fireEvent.click(nameButton())
    expect(input().value).toBe('Reviewer')
    fireEvent.change(input(), { target: { value: '   ' } })
    await act(async () => { fireEvent.keyDown(input(), { key: 'Enter' }) })
    expect(renamePane).toHaveBeenCalledWith('solo', 'solo-p', null)
    expect(nameButton()).toHaveTextContent('Provider title')
    renamePane.mockClear()
    fireEvent.click(nameButton())
    fireEvent.change(input(), { target: { value: '' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(renamePane).not.toHaveBeenCalled()
  })

  it('provider title updates never overwrite the text being typed, nor a committed manual name', async () => {
    render(<HomeDockHeader terminal={dock('solo')} />)
    fireEvent.click(nameButton())
    fireEvent.change(input(), { target: { value: 'Revie' } })
    setLeaf('solo', 'solo-p', { title: '⠙ provider working' })
    act(() => { const s = useTerminalStore.getState(); useTerminalStore.setState({ tabs: { ...s.tabs, solo: { ...s.tabs.solo, title: 'Provider renamed tab' } } }) })
    expect(input().value).toBe('Revie')
    expect(document.activeElement).toBe(input())
    fireEvent.change(input(), { target: { value: 'Reviewer' } })
    await act(async () => { fireEvent.keyDown(input(), { key: 'Enter' }) })
    setLeaf('solo', 'solo-p', { title: '✳ provider again' })
    expect(nameButton()).toHaveTextContent('Reviewer')
  })

  it('restart (new PTY session, same pane) keeps the name; switching the dock mid-edit abandons without writing', () => {
    setLeaf('solo', 'solo-p', { userTitle: 'Reviewer' })
    const view = render(<HomeDockHeader terminal={dock('solo')} />)
    setLeaf('solo', 'solo-p', { sessionId: 'fresh-session', title: 'claude' })
    expect(nameButton()).toHaveTextContent('Reviewer')
    fireEvent.click(nameButton())
    fireEvent.change(input(), { target: { value: 'Half typed' } })
    view.rerender(<HomeDockHeader terminal={dock('other')} />)
    expect(renamePane).not.toHaveBeenCalled()
    expect(nameButton()).toHaveTextContent('Other agent')
  })

  it('split pane: renames that pane only and shows its own name', async () => {
    const split = tab('pair', { title: 'Pair tab', tree: { kind: 'branch', id: 'b', direction: 'right', a: agentLeaf('left', { title: 'left provider' }), b: agentLeaf('right', { title: 'right provider' }) } as SplitNode, activePaneId: 'left' })
    act(() => useTerminalStore.setState(s => ({ tabs: { ...s.tabs, pair: split } })))
    render(<HomeDockHeader terminal={dock('pair', 'right')} />)
    expect(nameButton()).toHaveTextContent('right provider')
    fireEvent.click(nameButton())
    fireEvent.change(input(), { target: { value: 'Right reviewer' } })
    await act(async () => { fireEvent.keyDown(input(), { key: 'Enter' }) })
    expect(renamePane).toHaveBeenCalledWith('pair', 'right', 'Right reviewer')
    expect(useTerminalStore.getState().tabs.pair.title).toBe('Pair tab')
  })

  it('never steals focus: output/title churn leaves focus where it is, and a click-away commit keeps the click target focused', async () => {
    render(<><textarea aria-label="terminal input" /><HomeDockHeader terminal={dock('solo')} /></>)
    const terminalInput = screen.getByLabelText('terminal input')
    terminalInput.focus()
    setLeaf('solo', 'solo-p', { title: '⠙ busy' })
    await raf()
    expect(document.activeElement).toBe(terminalInput)
    fireEvent.click(nameButton())
    fireEvent.change(input(), { target: { value: 'Reviewer' } })
    await act(async () => { terminalInput.focus() }) // human clicks back into the terminal
    await raf()
    expect(renamePane).toHaveBeenCalledWith('solo', 'solo-p', 'Reviewer')
    expect(document.activeElement).toBe(terminalInput)
  })

  it('keys typed in the name field do not reach the terminal or global shortcuts', () => {
    const windowKeys = vi.fn()
    window.addEventListener('keydown', windowKeys)
    render(<HomeDockHeader terminal={dock('solo')} />)
    fireEvent.click(nameButton())
    fireEvent.keyDown(input(), { key: 'k', metaKey: true })
    fireEvent.keyDown(input(), { key: 'Escape' })
    expect(windowKeys).not.toHaveBeenCalled()
    window.removeEventListener('keydown', windowKeys)
  })

  it('name button and field opt out of window dragging', () => {
    render(<HomeDockHeader terminal={dock('solo')} />)
    expect(nameButton()).toHaveClass('no-drag')
    expect(nameButton()).toHaveAttribute('data-no-drag')
    fireEvent.click(nameButton())
    expect(input()).toHaveClass('no-drag')
    expect(input()).toHaveAttribute('data-no-drag')
  })
})

describe('untouched draft across provider title churn (review b22cb175)', () => {
  it('Enter on an untouched automatic name after the provider title changed writes nothing and shows the new title', async () => {
    render(<HomeDockHeader terminal={dock('solo')} />)
    fireEvent.click(nameButton())
    setLeaf('solo', 'solo-p', { title: 'Provider next task' })
    expect(input().value).toBe('Provider title')
    await act(async () => { fireEvent.keyDown(input(), { key: 'Enter' }) })
    expect(renamePane).not.toHaveBeenCalled()
    expect(nameButton()).toHaveTextContent('Provider next task')
  })

  it('blur of an untouched automatic name after the provider title changed writes nothing', async () => {
    render(<><textarea aria-label="terminal input" /><HomeDockHeader terminal={dock('solo')} /></>)
    fireEvent.click(nameButton())
    setLeaf('solo', 'solo-p', { title: 'Provider next task' })
    await act(async () => { screen.getByLabelText('terminal input').focus() })
    expect(renamePane).not.toHaveBeenCalled()
    expect(nameButton()).toHaveTextContent('Provider next task')
  })

  it('an edited draft still commits across churn, and emptying a manual name still clears it', async () => {
    const view = render(<HomeDockHeader terminal={dock('solo')} />)
    fireEvent.click(nameButton())
    fireEvent.change(input(), { target: { value: 'Reviewer' } })
    setLeaf('solo', 'solo-p', { title: 'Provider next task' })
    await act(async () => { fireEvent.keyDown(input(), { key: 'Enter' }) })
    expect(renamePane).toHaveBeenLastCalledWith('solo', 'solo-p', 'Reviewer')
    fireEvent.click(nameButton())
    expect(input().value).toBe('Reviewer')
    fireEvent.change(input(), { target: { value: '' } })
    setLeaf('solo', 'solo-p', { title: 'Provider third task' })
    await act(async () => { fireEvent.keyDown(input(), { key: 'Enter' }) })
    expect(renamePane).toHaveBeenLastCalledWith('solo', 'solo-p', null)
    expect(nameButton()).toHaveTextContent('Provider third task')
    view.unmount()
  })
})
