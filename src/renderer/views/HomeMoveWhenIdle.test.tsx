import { useHomeWorkSlot } from '../lib/home-work-slot'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'

// Accounts ship in the public build (302): the PUBLIC flags here (founderTools off, accounts on) still show the
// account chip and the pending move.
vi.mock('../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../shared/feature-flags')>()
  return { ...m, FEATURES: { ...m.FEATURES, founderTools: false, accounts: true } }
})

// move-when-idle (founder.148): a queued move rides on the agent's card as one
// icon chip (§18: move glyph, account glyph, the account's name) with its
// Cancel; the account the session runs on shows once selected.

beforeEach(() => { const slot=document.createElement('div');document.body.appendChild(slot);useHomeWorkSlot.setState({element:slot}) })
afterEach(() => { useHomeWorkSlot.getState().element?.remove();useHomeWorkSlot.setState({element:null});cleanup(); vi.unstubAllGlobals(); localStorage.clear() })

const now = Date.now()
const agent = (over: Record<string, unknown>) => ({ paneId: 'lead', sessionId: 's', title: 'Orchestrator', state: 'working', group: 'Lead', projectId: 'a', accountLabel: 'Default', ...over })

it('the chip is icons plus the account name — no arrows — and Cancel goes through the accounts IPC', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const cancelPendingMove = vi.fn(async () => ({ ok: true, paneId: 'lead' }))
  vi.stubGlobal('workspace', { ...(globalThis as { workspace?: object }).workspace, accounts: { cancelPendingMove } })
  const lead = agent({ pendingMove: { toId: 'max2', toLabel: 'MAX2', requestedAt: now, expiresAt: now + 3_600_000, requestedBy: 'human', status: 'pending', waitingOn: 'the agent is working; move it after its turn ends' } })
  render(<HomeActivityMap runs={[]} agents={[lead] as any} receipts={[]} query="" now={now} onAgent={vi.fn()} onRun={vi.fn()} />)
  const card = screen.getByRole('button', { name: /Orchestrator · Working/ })
  const chip = card.querySelector('.home-tile-pending-move')!
  expect(chip).toBeTruthy()
  expect(chip.querySelector('svg.home-tile-pending-move-glyph')).toBeTruthy()
  expect(chip.querySelector('svg.home-tile-pending-move-account')).toBeTruthy()
  expect(chip.querySelector('.home-tile-pending-move-name')?.textContent).toBe('MAX2')
  expect(chip.textContent).not.toMatch(/[⇄→←]|when idle/)
  expect(chip.getAttribute('aria-label')).toMatch(/Moves to MAX2 at its next idle boundary; the agent is working/)
  // 720: what it waits on is on the card, not only in the hover.
  expect(chip.querySelector('.home-tile-pending-move-why')?.textContent).toBe('the agent is working; move it after its turn ends')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel the move to MAX2' }))
  expect(cancelPendingMove).toHaveBeenCalledWith('lead')
  // Selecting the card shows its "···" pill; the account (icon + name) sits behind it (317 r2: an overlay, not a row).
  fireEvent.click(card)
  fireEvent.click(card.querySelector('.home-card-more')!)
  const acct = card.querySelector('.home-card-actions-panel .home-inline-account')!
  expect(acct.querySelector('svg')).toBeTruthy()
  expect(acct.textContent).toBe('Default')
})

it('an agent request awaiting the founder carries the hand; a MOVING record has no Cancel; too-late is said', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const cancelPendingMove = vi.fn(async () => ({ ok: false, state: 'too-late', error: 'the move is running now' }))
  vi.stubGlobal('workspace', { ...(globalThis as { workspace?: object }).workspace, accounts: { cancelPendingMove } })
  const toasts: unknown[] = []
  window.addEventListener('workspace-local-toast', (e) => toasts.push((e as CustomEvent).detail))
  const asking = agent({ paneId: 'a', sessionId: 's1', title: 'Asker', pendingMove: { toId: 'max2', toLabel: 'MAX2', requestedAt: now, expiresAt: now + 1, requestedBy: 'agent', requestedByTitle: 'Asker', status: 'awaiting-confirm' } })
  const moving = agent({ paneId: 'b', sessionId: 's2', title: 'Mover', pendingMove: { toId: 'max2', toLabel: 'MAX2', requestedAt: now, expiresAt: now + 1, requestedBy: 'human', status: 'moving' } })
  const plain = agent({ paneId: 'c', sessionId: 's3', title: 'Plain' })
  render(<HomeActivityMap runs={[]} agents={[asking, moving, plain] as any} receipts={[]} query="" now={now} onAgent={vi.fn()} onRun={vi.fn()} />)
  const chips = [...document.querySelectorAll('.home-tile-pending-move')]
  expect(chips).toHaveLength(2)
  const ask = chips.find((c) => c.getAttribute('data-status') === 'awaiting-confirm')!
  expect(ask.querySelector('svg.home-tile-pending-move-hand')).toBeTruthy()
  expect(ask.getAttribute('aria-label')).toMatch(/Asker asks to move it to MAX2; waits on your confirmation/)
  const mov = chips.find((c) => c.getAttribute('data-status') === 'moving')!
  expect(mov.querySelector('.home-tile-pending-move-cancel')).toBeNull()
  expect(mov.getAttribute('aria-label')).toBe('Moving to MAX2 now')
  // A Cancel that arrives too late (the poll had not yet flipped the chip) is said, not swallowed.
  fireEvent.click(ask.querySelector('.home-tile-pending-move-cancel')!)
  await waitFor(() => expect(toasts).toHaveLength(1))
  expect(toasts[0]).toMatchObject({ severity: 'warn', title: 'Too late to cancel: the move is running' })
})
