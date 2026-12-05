import { render, screen, act } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { ToastContainer } from './ToastContainer'
import { notificationCenter } from '../../stores/notificationCenter'
import { workRows, type WorkPrompt } from '../../views/home-work-model'

/**
 * 222: an explicit escalation is the founder's until HE acts on it. Opening the
 * tab it came from is not acting on it — the escalation is not "on screen" in
 * the pane the way a native prompt is (the agent has already moved on) — so
 * that sweep must leave it in the bell and on Home. Clicking or clearing it
 * must take it off Home too, not only out of the bell.
 */

beforeEach(() => {
  notificationCenter.reset()
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    onToast: vi.fn(() => () => {}),
    settings: { get: vi.fn(async () => ({ notifications: { muteAll: false, minSeverity: 'info', nativeEnabled: true } })) },
    toastAction: vi.fn(async () => {}),
  }
})

const receive = () => vi.mocked((window as any).workspace.onToast).mock.calls.at(-1)![0] as (n: any) => void
const base = { severity: 'warn', ttlMs: 0, quiet: false, createdAt: Date.now(), source: { tabId: 'lead-tab', domainId: 'birdbite' } }
const ESCALATION = {
  ...base, id: 'toast-esc', title: 'BirdBite BigLead · Needs your answer', detail: 'Approve the v41 UI',
  attentionKey: '["pane:lead-pane","escalation:edcd75c1"]',
  intendedResponder: { kind: 'human', basis: 'explicit-escalation', reason: 'Approve the v41 UI' },
  agentNotice: { kind: 'question', paneId: 'lead-pane', sessionId: 'lead-live', incidentId: 'escalation:edcd75c1', humanRequest: { basis: 'explicit-escalation', reason: 'Approve the v41 UI' } },
}
const homeNeedsYou = () => workRows({ runs: [], agents: [], receipts: [], prompts: [
  ...(notificationCenter.getState().history ?? []), ...notificationCenter.getState().pending] as WorkPrompt[], now: Date.now() })
  .rows.filter(r => r.group === 'Needs you').map(r => r.task)

function focusWindow() {
  act(() => { window.dispatchEvent(new Event('focus')) })
}

it('opening the source tab leaves an escalation in the bell and on Home', async () => {
  const view = render(<ToastContainer currentTabId="elsewhere" />)
  await act(async () => {})
  act(() => receive()(ESCALATION))
  expect(notificationCenter.getState().pending.map(n => n.id)).toEqual(['toast-esc'])
  expect(homeNeedsYou()).toEqual(['Approve the v41 UI'])
  focusWindow()
  view.rerender(<ToastContainer currentTabId="lead-tab" />)
  await act(async () => {})
  expect(notificationCenter.getState().pending.map(n => n.id)).toEqual(['toast-esc'])
  expect(homeNeedsYou()).toEqual(['Approve the v41 UI'])
})

it('a plain "Claude needs you" from that tab is still cleared by opening it (unchanged)', async () => {
  const view = render(<ToastContainer currentTabId="elsewhere" />)
  await act(async () => {})
  act(() => receive()({ ...base, id: 'toast-plain', title: 'Claude needs you' }))
  expect(notificationCenter.getState().pending.map(n => n.id)).toEqual(['toast-plain'])
  focusWindow()
  view.rerender(<ToastContainer currentTabId="lead-tab" />)
  await act(async () => {})
  expect(notificationCenter.getState().pending).toEqual([])
})

it('clicking the escalation closes it everywhere, Home included', async () => {
  render(<ToastContainer currentTabId="elsewhere" />)
  await act(async () => {})
  act(() => receive()(ESCALATION))
  act(() => { screen.getByText('BirdBite BigLead · Needs your answer').click() })
  expect(notificationCenter.getState().pending).toEqual([])
  expect(homeNeedsYou()).toEqual([])
})

it('an escalation raised while the founder is on its tab is still recorded (the lead case: he was typing there)', async () => {
  render(<ToastContainer currentTabId="lead-tab" />)
  await act(async () => {})
  focusWindow()
  act(() => receive()(ESCALATION))
  expect(notificationCenter.getState().pending.map(n => n.id)).toEqual(['toast-esc'])
  expect(homeNeedsYou()).toEqual(['Approve the v41 UI'])
})

it('a component opened for him clears once its tab is on screen (seeing it is the answer); a click lands on its pane', async () => {
  const COMPONENT = { ...base, id: 'toast-comp', title: 'Look at: v41 UI approval', detail: 'Jules D. opened “v41 UI approval” for you to look at',
    source: { tabId: 'jules-tab', paneId: 'comp-pane', domainId: 'birdbite' }, attentionKey: '["pane:jules-pane","component:birdbite:v41 ui approval"]',
    intendedResponder: { kind: 'human', basis: 'explicit-escalation', reason: 'x' },
    agentNotice: { kind: 'question', paneId: 'jules-pane', incidentId: 'component:birdbite:v41 ui approval', sourceEvent: 'component-for-human', humanRequest: { basis: 'explicit-escalation', reason: 'x' } } }
  const nav = vi.fn()
  window.addEventListener('workspace-navigate', nav as EventListener)
  const view = render(<ToastContainer currentTabId="elsewhere" />)
  await act(async () => {})
  act(() => receive()(COMPONENT))
  act(() => { screen.getByText('Look at: v41 UI approval').click() })
  expect((nav.mock.calls[0][0] as CustomEvent).detail).toMatchObject({ tabId: 'jules-tab', paneId: 'comp-pane', origin: 'notification' })
  window.removeEventListener('workspace-navigate', nav as EventListener)
  act(() => receive()({ ...COMPONENT, id: 'toast-comp-2', attentionKey: 'k2' }))
  expect(notificationCenter.getState().pending.map(n => n.id)).toEqual(['toast-comp-2'])
  focusWindow()
  view.rerender(<ToastContainer currentTabId="jules-tab" />)
  await act(async () => {})
  expect(notificationCenter.getState().pending).toEqual([])
})
