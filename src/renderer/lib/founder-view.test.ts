import { describe, expect, it } from 'vitest'
import { viewedPane } from './founder-view'
import type { TerminalTab } from '../stores/terminalStore'

/** 362: what the renderer tells main is on the founder's screen. */
const leaf = (id: string) => ({ kind: 'leaf', id, sessionId: `s-${id}`, paneKind: 'claude' })
const tab = (id: string, panes: string[], active?: string): TerminalTab => ({
  id, title: id, activePaneId: active ?? panes[0],
  tree: panes.length === 1 ? leaf(panes[0]) : { kind: 'branch', id: `${id}-b`, direction: 'horizontal', a: leaf(panes[0]), b: leaf(panes[1]) },
} as unknown as TerminalTab)
const tabs = { t1: tab('t1', ['a']), t2: tab('t2', ['b', 'c'], 'c') }

describe('362 viewedPane', () => {
  it('a project tab: its focused pane', () => {
    expect(viewedPane(tabs, false, undefined, 't2')).toEqual({ paneId: 'c', tabId: 't2' })
    expect(viewedPane(tabs, false, undefined, 't1')).toEqual({ paneId: 'a', tabId: 't1' })
  })
  it('Home with an agent docked: that agent (found by pane, even after a move)', () => {
    expect(viewedPane(tabs, true, { tabId: 'gone', paneId: 'b', title: 'B' }, 't1')).toEqual({ paneId: 'b', tabId: 't2' })
  })
  it('Home with nothing docked, or a docked pane that no longer exists: none', () => {
    expect(viewedPane(tabs, true, undefined, 't1')).toBeNull()
    expect(viewedPane(tabs, true, { tabId: 't1', paneId: 'zz', title: 'Z' }, 't1')).toBeNull()
  })
  it('no active tab: none', () => {
    expect(viewedPane(tabs, false, undefined, null)).toBeNull()
  })
})
