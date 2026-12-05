/** 275 (founder, 1 Oct, the bar read "the agent — Agent needs your answer: needs a decision: Ship 284? …"): needs-you items
 *  never appear as text in the status bar — no item text, no agent names, no ticker. The bar shows at most one small
 *  count chip ("2 need you") that opens Needs you (Home's Work rail). A transient notice ("Build finished") still shows. */
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StatusBar } from './StatusBar'
import { backlogCount, notificationCenter, pickBarLine, NOTIFICATION_STALE_AFTER_MS, type NotificationState, type WorkspaceNotification } from '../../stores/notificationCenter'
import { promptNeedsYou } from '../../views/home-work-model'
import { useHome } from '../../lib/open-home'
import { HOME_WORK_REVEAL_EVENT } from '../../lib/home-work-slot'
import { __resetAgentPaneStates } from '../../stores/agentPaneStates'

const NOW = Date.now()
// 275 r3: a needs-you item is a human request (the Needs-you rule, home-work-model `promptNeedsYou`).
const human = { kind: 'human', basis: 'question', reason: 'asked the human' } as never
const uma: WorkspaceNotification = { id: 'n-uma', attentionKey: 'k-uma', intendedResponder: human, severity: 'warn', title: 'Uma H. — Agent needs your answer: needs a decision: Ship 284?', detail: 'release284 candidate · v1 · Approve · Reject', pending: true, createdAt: NOW - 60_000,
  source: { domainName: 'HormesisWorkspace', tabId: 'tab-uma' }}
const hana: WorkspaceNotification = { id: 'n-hana', attentionKey: 'k-hana', intendedResponder: human, severity: 'error', title: 'Hana J. — Agent needs approval', pending: true, createdAt: NOW - 300_000, source: { domainName: 'HormesisWorkspace' } }
const built: WorkspaceNotification = { id: 'n-build', severity: 'info', title: 'Build finished', pending: false, createdAt: NOW - 30_000 }

beforeEach(() => {
  __resetAgentPaneStates?.()
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = { agentPanes: vi.fn(async () => []) }
})
afterEach(() => { cleanup(); act(() => { for (const n of notificationCenter.getState().pending) notificationCenter.resolve(n.id) }) })
const footer = () => screen.getByLabelText('Workspace status')

describe('the bar carries no needs-you text (275)', () => {
  it('two needs-you items: no item text, no agent name, no project prefix, no line — one "2 need you" chip', () => {
    act(() => { notificationCenter.record(hana); notificationCenter.record(uma) })
    render(<StatusBar />)
    const text = footer().textContent ?? ''
    expect(text).not.toMatch(/Uma H\.|Hana J\.|Ship 284|needs your answer|needs approval|HormesisWorkspace/)
    expect(screen.queryByTestId('statusbar-notice')).toBeNull()
    const chip = screen.getByRole('button', { name: '2 need you — open Needs you' })
    expect(chip.textContent).toBe('2 need you')
    // One count, one place: the backlog opener (275 r3) counts only sticky notices that are NOT Needs-you items — none here.
    expect(footer().querySelector('[data-notification-bell]')).toBeNull()
  })
  it('the chip opens Needs you: Home, with the Work rail revealed', () => {
    act(() => { notificationCenter.record(uma) })
    const reveal = vi.fn(); window.addEventListener(HOME_WORK_REVEAL_EVENT, reveal)
    const show = vi.spyOn(useHome.getState(), 'show')
    render(<StatusBar />)
    act(() => screen.getByRole('button', { name: '1 need you — open Needs you' }).click())
    expect(show).toHaveBeenCalled()
    expect(reveal).toHaveBeenCalledTimes(1)
    window.removeEventListener(HOME_WORK_REVEAL_EVENT, reveal)
  })
  it('nothing waiting: no chip at all', () => {
    render(<StatusBar />)
    expect(screen.queryByRole('button', { name: /need you/ })).toBeNull()
  })
  it('a transient notice still reads on the line; a needs-you item never does, even as the newest', () => {
    act(() => { notificationCenter.record(built) })
    const r = render(<StatusBar />)
    expect(screen.getByTestId('statusbar-notice').textContent).toMatch(/^Build finished/)
    r.unmount()
    act(() => { notificationCenter.record(uma) })
    render(<StatusBar />)
    expect(screen.queryByTestId('statusbar-notice')).toBeNull()
    expect(footer().textContent).not.toMatch(/Uma H\./)
  })
})

describe('the rule, pure (275)', () => {
  const state = (pending: WorkspaceNotification[], latest: WorkspaceNotification | null): NotificationState => ({ pending, latest, expanded: false })
  it('275 r3: backlogCount counts the fresh sticky items that are not Needs-you items', () => {
    const update: WorkspaceNotification = { id: 'n-up', severity: 'info', title: 'Update ready', pending: true, createdAt: NOW - 1000 }
    expect(backlogCount(state([uma, hana, update], uma), promptNeedsYou, NOW)).toBe(1)
    expect(backlogCount(state([{ ...update, createdAt: NOW - NOTIFICATION_STALE_AFTER_MS - 1 }], null), promptNeedsYou, NOW)).toBe(0)
  })
  it('pickBarLine never returns a sticky item: not a pending one, not the latest one, not a resolved one', () => {
    expect(pickBarLine(state([uma], uma), NOW)).toBeNull()
    expect(pickBarLine(state([], { ...uma, resolvedAt: NOW }), NOW)).toBeNull()
    expect(pickBarLine(state([uma], built), NOW)).toBe(built)
    expect(pickBarLine(state([], null), NOW)).toBeNull()
  })
})
