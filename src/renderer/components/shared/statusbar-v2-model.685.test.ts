import { describe, it, expect } from 'vitest'
import type { AccountChip } from '../../../shared/accounts'
import { chipLoginLine, chipTooltip } from './statusbar-v2-model'

/** 685: Claude keeps one sign-in per profile folder; the account's chip says which folder's ran out and which works. */
const T = Date.parse('2026-11-23T06:50:57Z')
describe('685: the chip says which folder ran out', () => {
  const chip = (dirs: AccountChip['dirs']) => ({ id: 'a', label: 'alexmo', isDefault: false, identity: 'verified', fpShort: null, sameAs: null, quota: null, workers: { live: 2, working: 0 }, dirs } as AccountChip)
  it('names the expired folder and the working one; the hover carries the same line', () => {
    expect(chipTooltip(chip([{ id: 'd', label: 'Default Claude', loginExpired: { at: T, reason: 'time-limit' } }, { id: 'p', label: 'Default Claude (previous account)' }]))).toContain('Sign-in ran out in Default Claude')
    expect(chipLoginLine(chip([{ id: 'd', label: 'Default Claude', loginExpired: { at: T, reason: 'time-limit' } }, { id: 'p', label: 'Default Claude (previous account)' }])))
      .toBe('Sign-in ran out in Default Claude: agents there stop at /login. Default Claude (previous account) is the same account and still works.')
    expect(chipLoginLine(chip([{ id: 'd', label: 'Default Claude', loginExpired: { at: T } }]))).toBe('Sign-in ran out in Default Claude: agents there stop at /login until you sign in again.')
    expect(chipLoginLine(chip([{ id: 'd', label: 'Default Claude' }]))).toBeNull()
  })
})
