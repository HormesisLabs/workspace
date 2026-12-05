import { beforeEach, describe, expect, it } from 'vitest'
import { inspectHomeNotification } from './home-notification-navigation'
import { useHome } from './open-home'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import type { LeafNode } from '../utils/splitTree'

const agent: LeafNode = { kind: 'leaf', id: 'agent', sessionId: 'existing-session', paneKind: 'codex' }
const shell: LeafNode = { kind: 'leaf', id: 'shell', sessionId: 'shell-session', paneKind: 'shell' }
const tab: TerminalTab = {
  id: 'tab', domainId: 'project', cwd: '/x', title: 'Agent task', activePaneId: shell.id,
  tree: { kind: 'branch', id: 'split', direction: 'right', a: shell, b: agent },
}

beforeEach(() => {
  useHome.setState({ open: true, terminal: undefined })
  useTerminalStore.setState({ tabs: { tab }, activeTabByDomain: { project: 'other-tab' } })
})

describe('Home notification navigation', () => {
  it('opens the existing agent in the dock without switching tabs or closing Home', () => {
    const terminalState = useTerminalStore.getState()
    expect(inspectHomeNotification({ origin: 'notification', tabId: 'tab' })).toBe(true)
    expect(useHome.getState().open).toBe(true)
    expect(useHome.getState().terminal).toEqual({ tabId: 'tab', paneId: 'agent', title: 'Agent task' })
    expect(useTerminalStore.getState()).toBe(terminalState)
  })

  it('targets the notified pane even after it has moved to another tab', () => {
    expect(inspectHomeNotification({ origin: 'notification', tabId: 'old-tab', paneId: 'agent' })).toBe(true)
    expect(useHome.getState().terminal?.tabId).toBe('tab')
    expect(useHome.getState().terminal?.paneId).toBe('agent')
  })

  it('keeps ordinary notification navigation when Home is closed', () => {
    useHome.getState().hide()
    expect(inspectHomeNotification({ origin: 'notification', tabId: 'tab' })).toBe(false)
    expect(useHome.getState().terminal).toBeUndefined()
  })

  it('does not intercept Full terminal or other explicit navigation', () => {
    expect(inspectHomeNotification({ tabId: 'tab', paneId: 'agent' })).toBe(false)
    expect(useHome.getState().terminal).toBeUndefined()
  })

  it('also inspects in the Home fallback when no project is selected', () => {
    useHome.getState().hide()
    expect(inspectHomeNotification({ origin: 'notification', tabId: 'tab' }, true)).toBe(true)
    expect(useHome.getState().terminal?.paneId).toBe('agent')
  })

  it('leaves missing targets and shell notifications to ordinary navigation', () => {
    for (const detail of [{ tabId: 'missing' }, { paneId: 'missing' }, { tabId: 'tab', paneId: 'shell' }]) {
      expect(inspectHomeNotification({ origin: 'notification', ...detail })).toBe(false)
    }
    expect(useHome.getState().terminal).toBeUndefined()
  })

  it('requests map selection again for another toast from the same docked agent', () => {
    inspectHomeNotification({ origin: 'notification', tabId: 'tab' })
    const state = useHome.getState()
    inspectHomeNotification({ origin: 'notification', tabId: 'tab' })
    expect(useHome.getState().terminal).toEqual(state.terminal)
    expect(useHome.getState().inspectionRequest).toBe(state.inspectionRequest + 1)
  })
})
