import { describe, it, expect } from 'vitest'
import {
  trialIndicatorView,
  isLicenseExpiredError,
  licenseFailureMessage,
  LICENSE_EXPIRED_CODE,
  WORKSPACE_BUY_URL,
  TRIAL_URGENT_DAYS,
  type LicenseStatus,
} from './license'

const trial = (trialDaysLeft: number): LicenseStatus => ({ state: 'trial', trialDaysLeft })

describe('trialIndicatorView — the escalation curve', () => {
  it('shows NOTHING when licensed: a paying customer is never reminded they paid', () => {
    expect(
      trialIndicatorView({ state: 'licensed', trialDaysLeft: 0, email: 'buyer@example.com' }),
    ).toBeNull()
  })

  it('shows nothing before status loads, rather than guessing', () => {
    expect(trialIndicatorView(null)).toBeNull()
  })

  it('is quiet but PRESENT on day 7 — a trial nobody is told about ends as a surprise', () => {
    const v = trialIndicatorView(trial(7))
    expect(v?.tone).toBe('quiet')
    expect(v?.label).toBe('Trial · 7d')
    expect(v?.title).toContain('7 days left')
  })

  it('stays quiet while there is time (3 days)', () => {
    expect(trialIndicatorView(trial(3))?.tone).toBe('quiet')
  })

  it('escalates in the last two days', () => {
    expect(trialIndicatorView(trial(TRIAL_URGENT_DAYS))?.tone).toBe('urgent')
    expect(trialIndicatorView(trial(2))?.label).toBe('Trial · 2 days left')
  })

  it('LAST DAY reads in the singular — "1 days left" is how a product looks unfinished', () => {
    const v = trialIndicatorView(trial(1))
    expect(v?.tone).toBe('urgent')
    expect(v?.label).toBe('Trial · 1 day left')
    expect(v?.title).toContain('1 day left')
  })

  it('expired names the state and offers the exit', () => {
    const v = trialIndicatorView({ state: 'expired', trialDaysLeft: 0 })
    expect(v?.tone).toBe('ended')
    expect(v?.label).toBe('Trial ended')
    expect(v?.title).toMatch(/activate/i)
  })

  it('every visible state carries a title — the label alone is too terse to act on', () => {
    for (const s of [trial(7), trial(1), { state: 'expired', trialDaysLeft: 0 } as LicenseStatus]) {
      const v = trialIndicatorView(s)
      expect(v?.title.length ?? 0).toBeGreaterThan(v?.label.length ?? 0)
    }
  })
})

describe('isLicenseExpiredError', () => {
  it('recognises the gate THROUGH Electron IPC message wrapping', () => {
    // This is the exact shape the renderer receives — the Error class and name
    // are lost across the boundary, which is why the sentinel is a substring.
    const wrapped = new Error(
      `Error invoking remote method 'terminal:create': Error: ${LICENSE_EXPIRED_CODE}: trial expired — activate a license to open new agent panes.`,
    )
    expect(isLicenseExpiredError(wrapped)).toBe(true)
  })

  it('does NOT claim a real fault is a licensing problem', () => {
    expect(isLicenseExpiredError(new Error('spawn /bin/zsh ENOENT'))).toBe(false)
    expect(isLicenseExpiredError(new Error('pty host died'))).toBe(false)
    expect(isLicenseExpiredError(null)).toBe(false)
    expect(isLicenseExpiredError(undefined)).toBe(false)
  })

  it('handles non-Error rejections without throwing', () => {
    expect(isLicenseExpiredError(LICENSE_EXPIRED_CODE)).toBe(true)
    expect(isLicenseExpiredError({ nope: 1 })).toBe(false)
  })
})

describe('licenseFailureMessage', () => {
  it('says something DIFFERENT and specific for each failure class', () => {
    const reasons = ['empty', 'malformed', 'signature', 'product', 'version', 'payload']
    const messages = reasons.map(licenseFailureMessage)
    expect(new Set(messages).size).toBe(reasons.length)
    expect(licenseFailureMessage('malformed')).toMatch(/HW1/)
    expect(licenseFailureMessage('signature')).toMatch(/signature/i)
    expect(licenseFailureMessage('product')).toMatch(/different Hormesis product/i)
  })

  it('falls back to a readable line for an unknown reason instead of throwing', () => {
    expect(licenseFailureMessage('something-new')).toMatch(/not accepted/i)
    expect(licenseFailureMessage(undefined)).toMatch(/not accepted/i)
  })
})

describe('buy URL', () => {
  it('is the single constant every surface imports (RELEASE-CHECKLIST B3)', () => {
    expect(WORKSPACE_BUY_URL).toBe('https://hormesislabs.com/workspace/buy')
  })
})
