import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LICENSE_EXPIRED_EVENT,
  OPEN_LICENSE_SETTINGS_EVENT,
  type LicenseStatus,
} from '../../../shared/license'

/**
 * The status-bar trial item. What matters, in order:
 *   1. It never appears for a licensed user or a flag-off build.
 *   2. It appears from day 7 — silence would make expiry a surprise.
 *   3. It escalates in the last two days.
 *   4. It routes: expired → the explanation screen, trialing → Settings.
 *
 * THE FLAG IS MOCKED, NOT INHERITED. Every test states the licensing flag it
 * needs. Reading the real feature-flags.ts would make this suite pass or fail
 * depending on a value someone else edits: the founder build flips
 * `licensing` to false before running `npm run dist:mac`, and a suite that
 * assumed `true` aborted that build. A test that silently depends on a
 * constant it doesn't control is not testing what it claims to.
 */
const flags = vi.hoisted(() => ({ licensing: true, fleet: false, tasks: false, daily: false }))
vi.mock('../../../shared/feature-flags', () => ({ FEATURES: flags }))

const { TrialIndicator } = await import('./TrialIndicator')

let status: LicenseStatus | null = { state: 'trial', trialDaysLeft: 7 }
let statusThrows = false
const statusFn = vi.fn(async () => {
  if (statusThrows) throw new Error('main is not answering')
  return status
})

beforeEach(() => {
  flags.licensing = true
  status = { state: 'trial', trialDaysLeft: 7 }
  statusThrows = false
  statusFn.mockClear()
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    license: { status: statusFn },
  }
})

async function mount() {
  render(<TrialIndicator />)
  // The status is fetched on mount; wait for the paint that follows it.
  await waitFor(() => expect(statusFn).toHaveBeenCalled())
}

describe('TrialIndicator with licensing ON', () => {
  it('renders nothing for a licensed user', async () => {
    status = { state: 'licensed', trialDaysLeft: 0, email: 'buyer@example.com' }
    await mount()
    await waitFor(() => expect(document.querySelector('[data-trial-indicator]')).toBeNull())
  })

  it('shows a quiet countdown on day 7', async () => {
    await mount()
    expect(await screen.findByText('Trial · 7d')).toBeTruthy()
  })

  it('escalates on the last day, in the singular', async () => {
    status = { state: 'trial', trialDaysLeft: 1 }
    await mount()
    expect(await screen.findByText('Trial · 1 day left')).toBeTruthy()
  })

  it('shows the ended state when the trial is over', async () => {
    status = { state: 'expired', trialDaysLeft: 0 }
    await mount()
    expect(await screen.findByText('Trial ended')).toBeTruthy()
  })

  it('an expired click opens the explanation screen, not settings', async () => {
    status = { state: 'expired', trialDaysLeft: 0 }
    await mount()
    const expired = vi.fn()
    const settings = vi.fn()
    window.addEventListener(LICENSE_EXPIRED_EVENT, expired)
    window.addEventListener(OPEN_LICENSE_SETTINGS_EVENT, settings)
    await userEvent.click(await screen.findByText('Trial ended'))
    expect(expired).toHaveBeenCalled()
    expect(settings).not.toHaveBeenCalled()
    window.removeEventListener(LICENSE_EXPIRED_EVENT, expired)
    window.removeEventListener(OPEN_LICENSE_SETTINGS_EVENT, settings)
  })

  it('a mid-trial click goes to Settings → License', async () => {
    status = { state: 'trial', trialDaysLeft: 4 }
    await mount()
    const settings = vi.fn()
    window.addEventListener(OPEN_LICENSE_SETTINGS_EVENT, settings)
    await userEvent.click(await screen.findByText('Trial · 4d'))
    expect(settings).toHaveBeenCalled()
    window.removeEventListener(OPEN_LICENSE_SETTINGS_EVENT, settings)
  })

  it('renders nothing rather than a guess when main cannot be reached', async () => {
    statusThrows = true
    await mount()
    await waitFor(() => expect(document.querySelector('[data-trial-indicator]')).toBeNull())
  })

  it('survives the license bridge being absent entirely', async () => {
    // The bar also carries the agent tallies and the bell. A missing bridge
    // throws SYNCHRONOUSLY — if that escaped, this widget would take the whole
    // status bar down with it.
    ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {}
    const { container } = render(<TrialIndicator />)
    await waitFor(() => expect(container.querySelector('[data-trial-indicator]')).toBeNull())
  })
})

describe('TrialIndicator with licensing OFF (founder build)', () => {
  beforeEach(() => {
    flags.licensing = false
  })

  it('renders NOTHING even when the trial has expired', async () => {
    // The stakes are asymmetric: a founder build that showed "Trial ended"
    // would lock out the one person who cannot be locked out (checklist B6).
    status = { state: 'expired', trialDaysLeft: 0 }
    const { container } = render(<TrialIndicator />)
    expect(container.innerHTML).toBe('')
  })

  it('renders nothing mid-trial either', () => {
    status = { state: 'trial', trialDaysLeft: 3 }
    const { container } = render(<TrialIndicator />)
    expect(container.innerHTML).toBe('')
  })

  it('never even ASKS main for a license status', async () => {
    render(<TrialIndicator />)
    // Give the mount effect a chance to have run before asserting a negative.
    await waitFor(() => expect(statusFn).not.toHaveBeenCalled())
    expect(statusFn).not.toHaveBeenCalled()
  })
})
