/** 275 r3 (PM rulings, 1 Oct; VERDICT F1). The status bar:
 *  - "N need you" counts exactly what Needs you lists (one rule, views/home/needs-you.ts), pending decisions included —
 *    the decisions pill is folded into it, so a judge card is counted once;
 *  - a sticky notice that is NOT a Needs-you item ("Update ready — Restart now", a digest) stays reachable after its
 *    flash folds: a quiet backlog opener (a bell and a count, no text) re-opens the toast stack;
 *  - the text line carries no agent notice at all, and no project name (those live in toasts and Work). */
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StatusBar } from './StatusBar'
import { ToastContainer } from './ToastContainer'
import { notificationCenter, pickBarLine, type WorkspaceNotification } from '../../stores/notificationCenter'
import { workRows, type WorkPrompt } from '../../views/home-work-model'
import { __resetAgentPaneStates } from '../../stores/agentPaneStates'
import { useTerminalStore } from '../../stores/terminalStore'

const NOW = Date.now()
const human = { kind: 'human', basis: 'question', reason: 'asked the human' }
// main/services/update-notifier.ts: sticky (ttlMs 0), nobody has to answer it, and it carries the only "Restart now".
const update = { id: 'n-update', severity: 'info', title: 'Update ready — v1.0.260', detail: 'Restart to install.', ttlMs: 0, createdAt: NOW - 10_000,
  actions: [{ label: 'Restart now', action: 'restart-and-install', accent: true }] }
// main/services/attention-policy-host.ts: the digest card, sticky, no responder.
const digest = { id: 'n-digest', severity: 'info', title: 'Digest 20:15 · 3 items', detail: 'a · b · c', ttlMs: 0, createdAt: NOW - 5_000 }
// A real human request: what Needs you lists.
const ask = { id: 'n-ask', severity: 'warn', title: 'Uma H. needs your answer', detail: 'Ship 284?', ttlMs: 0, createdAt: NOW - 2_000, attentionKey: 'k-ask',
  intendedResponder: human, agentNotice: { kind: 'question', paneId: 'p-uma' }, source: { domainId: 'd1', domainName: 'HormesisWorkspace', tabId: 't-uma' } }
const card = { id: 'c-284', key: null, version: 1, title: 'Ship 284?', question: 'Ship 284?', choices: ['Approve', 'Reject'], state: 'pending', createdAt: new Date(NOW - 60_000).toISOString(), provenance: { paneId: 'p-uma' } }

let receive: (n: unknown) => void = () => {}
const api = (over: Record<string, unknown> = {}) => {
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    agentPanes: vi.fn(async () => []),
    onToast: vi.fn((cb: (n: unknown) => void) => { receive = cb; return () => {} }),
    toastAction: vi.fn(async () => {}),
    ...over,
  }
}
beforeEach(() => {
  __resetAgentPaneStates?.(); notificationCenter.reset(); api()
  useTerminalStore.setState({ tabs: {}, tabsByDomain: {}, activeTabByDomain: {} })
})
afterEach(() => { cleanup(); vi.useRealTimers(); notificationCenter.reset() })
const footer = () => screen.getByLabelText('Workspace status')
const chipText = () => footer().querySelector('[data-needs-you-chip]')?.textContent ?? null
const needsYouListed = () => workRows({ runs: [], agents: [], receipts: [], prompts: [...(notificationCenter.getState().history ?? []), ...notificationCenter.getState().pending] as WorkPrompt[], now: Date.now() }).rows.filter(r => r.group === 'Needs you').length

describe('the chip counts what Needs you lists (275 r3, F1)', () => {
  it('Update ready + a digest + one real question → "1 need you", the list of 1 (it read "3 need you")', () => {
    act(() => { for (const n of [update, digest, ask]) notificationCenter.record({ ...n, pending: true } as never) })
    render(<StatusBar />)
    expect(needsYouListed()).toBe(1)
    expect(chipText()).toBe('1 need you')
  })
  it('a pending decision is ONE item: counted on the chip once (card + its notice), no second pill', async () => {
    api({ judge: { list: vi.fn(async () => ({ cards: [card] })), onUpdated: () => () => {} } })
    act(() => { notificationCenter.record({ ...ask, id: 'n-judge', attentionKey: 'k-judge', pending: true, judge: { cardId: 'c-284', version: 1, choices: ['Approve', 'Reject'] } } as never) })
    render(<StatusBar />)
    await screen.findByRole('button', { name: '1 need you — open Needs you' })
    expect(footer().querySelector('[data-decisions]')).toBeNull()
    expect(footer().querySelector('.judge-decisions-pill')).toBeNull()
  })
  it('a human-blocked assignment counts, as Needs you lists it; one blocked on an agent does not', async () => {
    const ob = (id: string, resolver: unknown) => ({ assignmentId: id, obligationId: id, state: 'active', owner: { paneId: 'p1' }, nextActor: { paneId: 'p1' }, label: id, kind: 'task', attempt: '1', awaited: 'report', deliveryState: 'delivered', blocker: { reason: 'x', resolver, recovery: '' } })
    api({ obligations: { status: vi.fn(async () => ({ assignments: [ob('o1', 'human'), ob('o2', { paneId: 'p2' })] })) } })
    render(<StatusBar />)
    expect((await screen.findByRole('button', { name: '1 need you — open Needs you' })).textContent).toBe('1 need you')
  })
})

describe('sticky notices that are not Needs-you items stay reachable (275 r3, F1)', () => {
  it('"Update ready": after its flash folds, the bar\'s backlog opener (a bell + count, no text) brings back Restart now', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    render(<><ToastContainer currentTabId={null} /><StatusBar /></>)
    act(() => receive(update))
    expect(screen.getByText('Restart now')).toBeTruthy() // the flash
    act(() => { vi.advanceTimersByTime(6000) })          // FOLD_FLASH_MS: the card folds out of the stack
    expect(screen.queryByText('Restart now')).toBeNull()
    // Not a Needs-you item: no chip, and not text on the bar…
    expect(chipText()).toBeNull()
    expect(footer().textContent).not.toMatch(/Update ready|Restart/)
    // …but one quiet opener: an icon and its count, no words.
    const opener = footer().querySelector<HTMLButtonElement>('[data-notification-bell]')!
    expect(opener).toBeTruthy()
    expect(opener.textContent).toBe('1')
    expect(opener.getAttribute('aria-label')).toBe('Show 1 other notifications')
    act(() => opener.click())
    const restart = await screen.findByText('Restart now')
    await act(async () => { restart.click() })
    expect(window.workspace.toastAction).toHaveBeenCalledWith({ toastId: 'n-update', action: 'restart-and-install' })
  })
  it('the opener counts only what is not a Needs-you item, and is absent when there is none', () => {
    const r = render(<StatusBar />)
    expect(footer().querySelector('[data-notification-bell]')).toBeNull()
    r.unmount()
    act(() => { for (const n of [update, digest, ask]) notificationCenter.record({ ...n, pending: true } as never) })
    render(<StatusBar />)
    expect(within(footer()).getByRole('button', { name: 'Show 2 other notifications' }).textContent).toBe('2')
    expect(chipText()).toBe('1 need you')
  })
})

describe('the bar line carries no agent notice and no project name (275 r3)', () => {
  const done: WorkspaceNotification = { id: 'n-done', severity: 'info', title: 'Zoe D. — Agent finished', pending: false, createdAt: NOW - 10_000, source: { domainName: 'BirdBite', tabId: 'tab-zoe' }, agentNotice: { kind: 'routine', paneId: 'p-zoe' } as never }
  const built: WorkspaceNotification = { id: 'n-build', severity: 'info', title: 'Build finished', pending: false, createdAt: NOW - 5_000, source: { domainName: 'BirdBite', tabId: 'tab-1' } }
  it('"Zoe D. — Agent finished" (a transient agent notice) is not on the bar', () => {
    act(() => { notificationCenter.record(done) })
    render(<StatusBar />)
    expect(screen.queryByTestId('statusbar-notice')).toBeNull()
    expect(footer().textContent).not.toMatch(/Zoe|BirdBite|finished/)
  })
  it('a system notice reads as its title alone — no project prefix', () => {
    act(() => { notificationCenter.record(built) })
    render(<StatusBar />)
    expect(screen.getByTestId('statusbar-notice').textContent).toMatch(/^Build finished\d/)
    expect(footer().textContent).not.toMatch(/BirdBite/)
  })
  it('pure: pickBarLine drops agent notices (agentNotice, presentation, a pane source)', () => {
    const state = (latest: WorkspaceNotification) => ({ pending: [], latest, expanded: false })
    expect(pickBarLine(state(done), NOW)).toBeNull()
    expect(pickBarLine(state({ ...built, presentation: { summary: 'x' } as never }), NOW)).toBeNull()
    expect(pickBarLine(state({ ...built, source: { paneId: 'p1' } }), NOW)).toBeNull()
    expect(pickBarLine(state(built), NOW)).toBe(built)
  })
})
