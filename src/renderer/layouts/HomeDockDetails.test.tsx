import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createPortal } from 'react-dom'
import { FollowUpToggle, HomeDockDetails, useDockFollowUps } from './HomeDockDetails'
import { useHomeDetailSlot } from '../lib/home-detail-slot'
import type { ObligationStatus } from '../../shared/obligations'

// 196: the provider is the Codex mark before the pane id, no longer "(codex)" text.
const nextActorCodex = (_: string, el: Element | null) => el?.tagName === 'DIV' && /^Next actor:/.test(el.textContent ?? '') && !!el.querySelector('[data-provider-mark="codex"]') && (el.textContent ?? '').endsWith('recorded-worker')

afterEach(() => { cleanup(); vi.restoreAllMocks(); useHomeDetailSlot.setState({ element: null }); useDockFollowUps.setState({ open: false, loaded: false }) })

function setup() {
  const owner = { paneId: 'recorded-worker', ptyId: 'actual-pty', provider: 'codex' as const, providerSessionId: 'conversation' }
  const state: ObligationStatus = { assignments: [{ assignmentId: 'follow-up', obligationId: 'repair-1', state: 'active', owner, nextActor: owner, kind: 'repair', candidate: 'reviewed-hash', attempt: 'repair-1', deliveryState: 'unavailable', awaited: 'ack', ackBy: 1000, checkpointBy: 2000, label: 'Supervision unavailable', capability: { state: 'unavailable', wakeAckProven: false, reason: 'Native wake is disabled' }, automaticallySupervised: false, blocker: { reason: 'No supported channel', resolver: 'human', recovery: 'Contact the recorded owner' } }], escalations: [], monitorError: null, nativeWakeEnabled: false }
  const status = vi.fn(async () => state)
  const recover = vi.fn(async () => ({ ok: true, nativeWake: false as const }))
  window.workspace.obligations = { status, recover }
  return { status, recover }
}
// 223: the disclosure is the dock header's "Follow-ups" toggle (FollowUpToggle), not a <details> row under the header.
const toggle = () => screen.getByRole('button', { name: /^Follow-ups/ })
function disclose() {
  expect(toggle()).toHaveAttribute('aria-expanded', 'false')
  fireEvent.click(toggle())
  expect(toggle()).toHaveAttribute('aria-expanded', 'true')
}
it('the header toggle names its panel and hides it again without unmounting it', () => {
  setup()
  render(<><FollowUpToggle /><HomeDockDetails active /></>)
  expect(document.getElementById('home-dock-followups')).toBeNull()
  fireEvent.click(toggle())
  expect(toggle()).toHaveAttribute('aria-controls', 'home-dock-followups')
  fireEvent.click(toggle())
  expect(document.getElementById('home-dock-followups')).not.toBeNull()
  expect(document.getElementById('home-dock-followups')).toHaveAttribute('hidden')
})
it('mounts the production panel only on disclosure and sends the exact manual recovery through production callbacks', async () => {
  const { status, recover } = setup()
  render(<><FollowUpToggle /><HomeDockDetails active /></>)
  expect(status).not.toHaveBeenCalled()
  disclose()
  expect(await screen.findByText(nextActorCodex)).toBeVisible()
  expect(screen.getByText('Supervision unavailable')).toBeVisible()
  fireEvent.change(screen.getByLabelText('Recovery note for follow-up'), { target: { value: 'Contacted the recorded owner manually' } })
  fireEvent.click(screen.getByRole('button', { name: 'Record manual recovery / extend deadline' }))
  await waitFor(() => expect(recover).toHaveBeenCalledWith({ id: 'follow-up', obligationId: 'repair-1', evidence: 'Contacted the recorded owner manually' }))
  expect(screen.getByText(/does not wake an agent/)).toBeVisible()
})
it('preserves the recovery draft, terminal DOM and focus through disclosure and dock hide/reopen', async () => {
  setup()
  const view = (active: boolean) => <><FollowUpToggle /><HomeDockDetails active={active} /><textarea aria-label="Terminal draft" defaultValue="unsent terminal input" /></>
  const r = render(view(true)); const terminal = screen.getByLabelText('Terminal draft')
  terminal.focus(); disclose()
  await screen.findByLabelText('Recovery note for follow-up')
  expect(document.activeElement).toBe(terminal)
  fireEvent.change(screen.getByLabelText('Recovery note for follow-up'), { target: { value: 'unfinished recovery note' } })
  fireEvent.click(toggle()); expect(screen.getByLabelText('Follow-up tracking', { selector: 'section' })).not.toBeVisible()
  r.rerender(view(false)); expect(useHomeDetailSlot.getState().element).toBeNull()
  r.rerender(view(true)); disclose()
  expect(screen.getByLabelText('Recovery note for follow-up')).toHaveValue('unfinished recovery note')
  expect(screen.getByLabelText('Terminal draft')).toBe(terminal)
  expect(terminal).toHaveValue('unsent terminal input')
  expect(document.activeElement).toBe(terminal)
})
it('coexists with the existing activity portal in the same dock slot', async () => {
  setup()
  function Activity() { const slot = useHomeDetailSlot(s => s.element); return slot && createPortal(<aside className="home-inspector-rail">Recorded message details</aside>, slot) }
  render(<><FollowUpToggle /><HomeDockDetails active /><Activity /></>)
  const message = screen.getByText('Recorded message details')
  disclose(); await screen.findByText(nextActorCodex)
  expect(screen.getByLabelText('Home dock details')).toContainElement(message)
  expect(screen.getByLabelText('Home dock details')).toContainElement(screen.getByLabelText('Assignment supervision'))
})
