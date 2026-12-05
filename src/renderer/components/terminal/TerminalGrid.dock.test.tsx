import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useEffect } from 'react'
import type { Domain } from '../../../shared/types'
import type { SplitNode } from '../../../shared/splitTree'
import { useTerminalStore, type TerminalTab } from '../../stores/terminalStore'

/**
 * WS-017 — a draft typed into an agent in Home's dock must survive switching
 * the dock to another agent and back. The draft lives in the agent's own TUI,
 * so the renderer can only lose it by disposing the xterm (remount), writing to
 * the PTY, or letting keystrokes land in a pane that has left the screen.
 */

const lifecycle: string[] = []
vi.mock('./TerminalPane', () => ({
  TerminalPane: ({ paneId, sessionId, visible }: { paneId: string; sessionId: string; visible: boolean }) => {
    useEffect(() => {
      lifecycle.push(`mount:${paneId}`)
      return () => { lifecycle.push(`unmount:${paneId}`) }
    }, [sessionId])
    return <textarea data-pane={paneId} data-visible={String(visible)} />
  },
}))

const { TerminalGrid } = await import('./TerminalGrid')

const agent = (id: string) => ({ kind: 'leaf', id, sessionId: `${id}-s`, paneKind: 'claude' }) as SplitNode
const tab = (id: string, domainId: string, tree: SplitNode, activePaneId: string): TerminalTab => ({ id, domainId, cwd: '/w', title: id, tree, activePaneId })
const billy = { id: 'd-billy', name: 'BirdBite', isActive: true } as Domain

beforeEach(() => {
  lifecycle.length = 0
  Object.assign(window.workspace, {
    listAgentAdapters: vi.fn(async () => []),
    tabs: { setActivePane: vi.fn(async () => {}) },
  })
  useTerminalStore.getState().hydrate({
    tabs: {
      a: tab('a', 'd-billy', agent('pa'), 'pa'),
      b: tab('b', 'd-robo', agent('pb'), 'pb'),
      pair: tab('pair', 'd-robo', { kind: 'branch', id: 'br', direction: 'right', a: agent('left'), b: agent('right') } as SplitNode, 'left'),
    },
    tabsByDomain: { 'd-billy': ['a'], 'd-robo': ['b', 'pair'] },
    activeTabByDomain: { 'd-billy': 'a', 'd-robo': 'b' },
  })
})
afterEach(() => cleanup())

const dock = (focusTabId?: string, focusPaneId?: string, visible = true) =>
  <TerminalGrid domain={billy} visible={visible} focusTabId={focusTabId} focusPaneId={focusPaneId} />
const pane = (id: string) => document.querySelector<HTMLTextAreaElement>(`[data-pane="${id}"]`)!

describe('Home dock switching', () => {
  it('A → B → A (across projects) keeps every terminal mounted and writes nothing to a PTY', () => {
    const view = render(dock('a', 'pa'))
    const mounted = [...lifecycle]
    view.rerender(dock('b', 'pb'))
    view.rerender(dock('a', 'pa'))
    expect(lifecycle).toEqual(mounted)
    expect(lifecycle.some(e => e.startsWith('unmount'))).toBe(false)
    expect(pane('pa').dataset.visible).toBe('true')
    expect(pane('pb').dataset.visible).toBe('false')
    expect(window.workspace.writeTerminal).not.toHaveBeenCalled()
    expect(window.workspace.resizeTerminal).not.toHaveBeenCalled()
  })

  it('closing the dock, leaving Home and switching panes within a split never remounts', () => {
    const view = render(dock('pair', 'right'))
    const mounted = [...lifecycle]
    view.rerender(dock('pair', 'left'))
    view.rerender(dock(undefined, undefined, false)) // dock closed
    view.rerender(dock()) // Home left: ordinary grid
    view.rerender(dock('pair', 'right'))
    expect(lifecycle).toEqual(mounted)
    expect(pane('right').dataset.visible).toBe('true')
    expect(pane('left').dataset.visible).toBe('false')
  })

  it('keystrokes cannot go to the agent that just left the dock', () => {
    const view = render(dock('a', 'pa'))
    pane('pa').focus()
    expect(document.activeElement).toBe(pane('pa'))
    act(() => view.rerender(dock('b', 'pb')))
    expect(document.activeElement).not.toBe(pane('pa'))
  })

  it('leaves focus alone in the pane that stays on screen', () => {
    const view = render(dock('a', 'pa'))
    pane('pa').focus()
    act(() => view.rerender(dock('a', 'pa', true)))
    useTerminalStore.setState({ activeTabByDomain: { 'd-billy': 'a', 'd-robo': 'pair' } })
    act(() => view.rerender(dock('a', 'pa')))
    expect(document.activeElement).toBe(pane('pa'))
  })
})
