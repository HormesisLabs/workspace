import { expect, it } from 'vitest'
import { capacityGauge, USAGE_READ_TIMED_OUT } from './capacity-gauge'

/** 536: failures preserve provider observations; missing observations remain unknown. */
const now = 1_800_000_000_000
const reading = (minutesAgo: number) => ({ at: now - minutesAgo * 60_000, sevenDayUsed: 60, fiveHourUsed: 24 })

it('a timeout 1 min ago keeps a 29-min-old reading', () => {
  const g = capacityGauge(reading(29), now, { attemptedAt: now - 60_000, error: USAGE_READ_TIMED_OUT })
  expect([g.weekLeftPercent, g.fiveHourLeftPercent, g.gauge.error]).toEqual([40, 76, USAGE_READ_TIMED_OUT])
})

it('timeouts and other failures retain old readings; absent observations remain unknown', () => {
  const stale = capacityGauge(reading(120), now, { attemptedAt: now - 60_000, error: USAGE_READ_TIMED_OUT })
  expect([stale.weekLeftPercent, stale.fiveHourLeftPercent, stale.gauge.error]).toEqual([40, 76, USAGE_READ_TIMED_OUT])
  const failed = capacityGauge(reading(29), now, { attemptedAt: now - 60_000, error: 'Could not read usage' })
  expect([failed.weekLeftPercent, failed.gauge.error]).toEqual([40, 'Could not read usage'])
  const none = capacityGauge(null, now, { attemptedAt: now - 60_000, error: USAGE_READ_TIMED_OUT })
  expect([none.weekLeftPercent, none.fiveHourLeftPercent]).toEqual([null, null])
})
