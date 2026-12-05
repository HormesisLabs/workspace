import { render, screen, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LICENSE_EXPIRED_EVENT,
  WORKSPACE_BUY_URL,
  type LicenseStatus,
} from '../../../shared/license'

/**
 * The kind expiry screen (RELEASE-CHECKLIST S6). Its job is to replace a raw
 * "Error invoking remote method" toast with something a person can act on —
 * and, just as importantly, to say that their open work is untouched.
 */

/** Mocked, never inherited — see TrialIndicator.test.tsx for why the ambient
 *  flag value must not decide whether this suite passes. */
const flags = vi.hoisted(() => ({ licensing: true, fleet: false, tasks: false, daily: false }))
vi.mock('../../../shared/feature-flags', () => ({ FEATURES: flags }))

const { TrialEndedOverlay } = await import('./TrialEndedOverlay')

let status: LicenseStatus = { state: 'expired', trialDaysLeft: 0 }
let activateResult: unknown = { ok: false, error: 'Invalid license key', reason: 'signature' }
const openExternalUrl = vi.fn()

beforeEach(() => {
  flags.licensing = true
  status = { state: 'expired', trialDaysLeft: 0 }
  activateResult = { ok: false, error: 'Invalid license key', reason: 'signature' }
  openExternalUrl.mockClear()
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    openExternalUrl,
    license: {
      status: vi.fn(async () => status),
      activate: vi.fn(async () => activateResult),
    },
  }
})

async function openScreen() {
  render(<TrialEndedOverlay />)
  // Closed until the gate fires — it must not greet anyone on launch.
  expect(screen.queryByRole('dialog')).toBeNull()
  act(() => {
    window.dispatchEvent(new CustomEvent(LICENSE_EXPIRED_EVENT))
  })
  await screen.findByRole('dialog')
}

describe('TrialEndedOverlay with licensing ON', () => {
  it('stays closed until the gate actually fires', () => {
    render(<TrialEndedOverlay />)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('explains what happened and scopes it to NEW panes', async () => {
    await openScreen()
    expect(screen.getByText(/trial has ended/i)).toBeTruthy()
    expect(screen.getByText(/panes is paused/i)).toBeTruthy()
  })

  it('promises the open work is untouched — nobody is stranded mid-conversation', async () => {
    await openScreen()
    // The label is its own span; the promise is the paragraph around it.
    const reassurance = screen.getByText(/Still working:/i).closest('p')?.textContent ?? ''
    expect(reassurance).toMatch(/already have open/i)
    expect(reassurance).toMatch(/scrollback/i)
    expect(reassurance).toMatch(/shells/i)
    expect(reassurance).toMatch(/nothing has been closed/i)
  })

  it('states the price and links to the one buy URL', async () => {
    await openScreen()
    expect(screen.getByText(/€79 one-time · founding price €59/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: /Buy a license/ }))
    expect(openExternalUrl).toHaveBeenCalledWith(WORKSPACE_BUY_URL)
  })

  it('IS DISMISSIBLE — it is a screen, not a wall', async () => {
    await openScreen()
    await userEvent.click(screen.getByText('Back to my work'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('closes on Escape too', async () => {
    await openScreen()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('explains a REJECTED key specifically rather than just failing', async () => {
    await openScreen()
    await userEvent.type(screen.getByLabelText('License key'), 'HW1.aaaa.bbbb')
    await userEvent.click(screen.getByText('Activate'))
    // The 'signature' reason, in words — not "Invalid license key".
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringMatching(/signature/i),
    )
  })

  it('confirms success by name and says the panes are unlocked', async () => {
    await openScreen()
    activateResult = { ok: true, status: { state: 'licensed', trialDaysLeft: 0 } }
    status = { state: 'licensed', trialDaysLeft: 0, email: 'buyer@example.com' }
    await userEvent.type(screen.getByLabelText('License key'), 'HW1.good.key')
    await userEvent.click(screen.getByText('Activate'))
    expect(await screen.findByText(/Activated — thank you/i)).toBeTruthy()
    expect(screen.getByText(/buyer@example.com/)).toBeTruthy()
    expect(screen.getByText(/unlocked/i)).toBeTruthy()
  })

  it('does not lecture someone who is already licensed', async () => {
    status = { state: 'licensed', trialDaysLeft: 0, email: 'buyer@example.com' }
    await openScreen()
    await waitFor(() => expect(screen.getByText(/You're licensed/i)).toBeTruthy())
    expect(screen.queryByText(/trial has ended/i)).toBeNull()
  })
})

describe('TrialEndedOverlay with licensing OFF (founder build)', () => {
  beforeEach(() => {
    flags.licensing = false
  })

  it('cannot be opened at all, even by the event that normally opens it', () => {
    render(<TrialEndedOverlay />)
    act(() => {
      window.dispatchEvent(new CustomEvent(LICENSE_EXPIRED_EVENT))
    })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('never asks main for a license status', () => {
    render(<TrialEndedOverlay />)
    act(() => {
      window.dispatchEvent(new CustomEvent(LICENSE_EXPIRED_EVENT))
    })
    expect(window.workspace.license.status).not.toHaveBeenCalled()
  })
})
