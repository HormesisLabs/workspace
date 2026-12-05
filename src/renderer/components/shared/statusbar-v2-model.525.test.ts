import { describe, expect, it } from 'vitest'
import { chipTooltip } from './statusbar-v2-model'
import type { AccountChip } from '../../../shared/accounts'

/** 525: a tight account's hold counts the fleet, so when another account covers new lanes the hover must not say
 *  "no new lane starts on it" (the agent, 28 Oct: make the copy true). */
const now = 1_800_000_000_000
const week = { observedAt: now, stale: false, windows: [{ kind: 'seven_day' as const, usedPercent: 70, leftPercent: 30, resetsAt: Math.floor((now + 17.7 * 3600_000) / 1000), expired: false }], binding: null }
const chip = (capacityLevel: AccountChip['capacityLevel']): AccountChip => ({ id: 'a', label: 'alexmo', email: 'alexmo@example.com', isDefault: false, identity: 'verified', fpShort: 'ab', sameAs: null, quota: week, workers: { live: 2, working: 1 }, capacityLevel })
const WHY = '141 % of what is left would be used before the reset in 17.7 h'

describe('525 · the chip hover for a tight account', () => {
  it('another account covers: new lanes still start, naming it', () => {
    const t = chipTooltip(chip({ level: 'tight', why: WHY, rotated: 0, paused: false, laneHold: false, laneCover: 'fixture-inbox' }), now)
    expect(t).toContain(`tight — new lanes still start: fixture-inbox has room until this account resets; running lanes finish; idle agents move to accounts with headroom (${WHY})`)
    expect(t).not.toMatch(/no new lane starts on it/)
  })
  it('held: the words stay as they were', () => {
    expect(chipTooltip(chip({ level: 'tight', why: WHY, rotated: 0, paused: false, laneHold: true, laneCover: null }), now)).toContain(`tight — no new lane starts on it, running lanes finish; idle agents move to accounts with headroom (${WHY})`)
  })
})
