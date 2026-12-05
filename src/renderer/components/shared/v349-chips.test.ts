// 349 verifier (Claude): what the status bar chip says for an idle account's persisted reading.
import { describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent' } }))
import { chipPercentText, chipTooltip, chipDashWhy } from './statusbar-v2-model'
import type { AccountChip, AccountProfile } from '../../../shared/accounts'

const NOW = 1_800_000_000_000, H = 3600_000
const A: AccountProfile = { id: 'acct_idle', label: 'Idle', provider: 'claude', configDir: '/idle', createdAt: 0 }
const reading = (observedAt: number, stale: boolean) => ({ observedAt, stale, windows: [
  { kind: 'seven_day' as const, windowMinutes: 10080, usedPercent: 98, resetsAt: NOW / 1000 + 3 * 86400, expired: false },
] })
// UI fixture; backend idle/history isolation is exercised by v349-idle-routing.test.ts.
const chipFor = (q: ReturnType<typeof reading>): AccountChip => ({
 id:A.id,label:A.label,isDefault:true,identity:'verified',fpShort:'fp-i',sameAs:null,workers:{live:0,working:0},
 quota:{observedAt:q.observedAt,stale:q.stale,binding:null,windows:q.windows.map(w=>({...w,leftPercent:100-w.usedPercent}))},
})

describe('v349 status-bar chip for an idle account', () => {
  it('a fresh idle reading shows its percent', () => {
    const chip = chipFor(reading(NOW - 10 * 60_000, false))
    expect(chipPercentText(chip)).toBe('2% left')
  })
  it('F3: a reading older than 1 h is never shown as a bare current percent (marked stale / aged, or not shown)', () => {
    vi.useFakeTimers(); vi.setSystemTime(NOW)
    try {
      const chip = chipFor(reading(NOW - 5 * H, true))
      const text = chipPercentText(chip)
      const hover = chipTooltip(chip, NOW)
      const why = chipDashWhy(chip)
      // record what the founder would see
      process.stdout.write(`F3 chip text=${JSON.stringify(text)} dashWhy=${JSON.stringify(why)} tooltip=${JSON.stringify(hover)}\n`)
      expect(`${text} | ${hover}`).toMatch(/^—|stale| ago|old reading/)
    } finally { vi.useRealTimers() }
  })
})
