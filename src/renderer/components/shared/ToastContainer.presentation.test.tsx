import { render, screen, act, fireEvent } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { ToastContainer } from './ToastContainer'
import { notificationCenter } from '../../stores/notificationCenter'
import { useTerminalStore, type TerminalTab } from '../../stores/terminalStore'
import { useHome } from '../../lib/open-home'
import { inspectHomeNotification } from '../../lib/home-notification-navigation'
import { presentAgentNotice } from '../../../shared/agent-notice-presentation'
import type { LeafNode } from '../../utils/splitTree'

// Round 2 amendment: the card shows the origin/action headline, and "Show agent"
// drills to the ORIGIN pane through the existing Home notification navigation,
// without resolving the open request, selecting the coordinator or leaving Home.
const lior: LeafNode = { kind: 'leaf', id: 'lior-pane', sessionId: 'lior-live', paneKind: 'codex' }
const lead: LeafNode = { kind: 'leaf', id: 'pm-pane', sessionId: 'pm-live', paneKind: 'claude' }
const tab = (id: string, pane: LeafNode): TerminalTab => ({ id, domainId: 'project', cwd: '/x', title: id, activePaneId: pane.id, tree: pane })

function approvalCard(id: string, action: string) {
  const shaped = presentAgentNotice({
    notice: { kind: 'permission', paneId: 'lior-pane', sessionId: 'lior-live', incidentId: 'lior-live:call-1', humanRequest: { basis: 'native-permission', reason: 'Native Codex permission request' } },
    title: 'Codex needs approval', detail: action, project: 'Workspace', coordinator: 'Hormesis Workspace PM',
    agent: { name: 'Lior', role: 'Backend', provider: 'codex' }, source: { tabId: 'lior-tab', domainId: 'project' },
  })!
  return { id, severity: 'warn', ttlMs: 0, quiet: false, createdAt: Date.now(), attentionKey: '["pane:lior-pane","lior-live:call-1"]',
    source: { tabId: 'lior-tab', domainId: 'project', domainName: 'Workspace' }, title: shaped.title, detail: shaped.detail, presentation: shaped.presentation,
    actions: [{ label: 'Show agent', action: 'show-agent' }], intendedResponder: { kind: 'human', basis: 'native-permission', reason: shaped.presentation.explanation } }
}

beforeEach(() => {
  notificationCenter.reset()
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    onToast: vi.fn(() => () => {}),
    settings: { get: vi.fn(async () => ({ notifications: { muteAll: false, minSeverity: 'info', nativeEnabled: true } })) },
    toastAction: vi.fn(async () => {}),
  }
  useHome.setState({ open: true, terminal: undefined })
  useTerminalStore.setState({ tabs: { 'lior-tab': tab('lior-tab', lior), 'pm-tab': tab('pm-tab', lead) }, activeTabByDomain: { project: 'pm-tab' } })
})

it('Show agent drills to the origin pane in Home, keeps the request pending and never calls main or the coordinator', () => {
  render(<ToastContainer currentTabId="elsewhere" />)
  const receive = vi.mocked(window.workspace.onToast).mock.calls.at(-1)![0] as (n: unknown) => void
  act(() => receive(approvalCard('first', 'git push origin main')))
  expect(screen.getByText('Lior (Backend) needs approval: git push origin main')).toBeVisible()
  expect(screen.getByText("Requested: git push origin main · Your agent's lead couldn't approve this (lead: Hormesis Workspace PM)")).toBeVisible()

  const navigations: Record<string, unknown>[] = []
  const listener = (e: Event) => navigations.push((e as CustomEvent).detail)
  window.addEventListener('workspace-navigate', listener)
  fireEvent.click(screen.getByRole('button', { name: 'Show agent' }))
  window.removeEventListener('workspace-navigate', listener)

  expect(navigations).toEqual([{ domainId: 'project', tabId: 'lior-tab', paneId: 'lior-pane', origin: 'notification' }])
  expect(window.workspace.toastAction).not.toHaveBeenCalled()
  expect(screen.queryByText(/needs approval/)).not.toBeInTheDocument() // Banner hidden…
  expect(notificationCenter.getState().pending.map(n => n.id)).toEqual(['first']) // …request still open in the bell.

  // The existing Home route inspects the origin agent in place: Home stays open
  // (drafts survive), the active tab is not switched, the lead is not selected.
  expect(inspectHomeNotification(navigations[0] as never)).toBe(true)
  expect(useHome.getState()).toMatchObject({ open: true, terminal: { tabId: 'lior-tab', paneId: 'lior-pane' } })
  expect(useTerminalStore.getState().activeTabByDomain).toEqual({ project: 'pm-tab' })
})

it('a repeated unresolved prompt updates the one card and backlog entry, presentation included, without a new history entry', () => {
  render(<ToastContainer currentTabId="elsewhere" />)
  const receive = vi.mocked(window.workspace.onToast).mock.calls.at(-1)![0] as (n: unknown) => void
  act(() => receive(approvalCard('first', 'npm test')))
  const history = notificationCenter.getState().history?.length
  act(() => receive({ ...approvalCard('repeat', 'npm test -- --run'), quiet: true, updateOnly: true }))
  expect(screen.getAllByText(/needs approval/)).toHaveLength(1)
  expect(screen.getByText('Lior (Backend) needs approval: npm test -- --run')).toBeVisible()
  expect(notificationCenter.getState().pending).toHaveLength(1)
  expect(notificationCenter.getState().pending[0].presentation?.action).toBe('npm test -- --run')
  expect(notificationCenter.getState().history).toHaveLength(history!)
})
