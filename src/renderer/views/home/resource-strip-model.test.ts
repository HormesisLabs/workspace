import { describe, expect, it } from 'vitest'
import { fleetCounts, startOfDay } from './resource-strip-model'

// Local noon, not a UTC instant: "today" starts at local midnight, and 1_800_000_000_000 is local midnight in UTC-8.
const NOW = new Date(2027, 0, 15, 12).getTime()
describe('resource strip (cockpit lane 5)', () => {
  it('counts the fleet by work state and the lanes shipped today', () => {
    const units = (['working', 'working', 'waiting', 'review', 'needs-you', 'failed', 'idle', 'unknown', 'pending'] as const).map(work => ({ work }))
    const lanes = [{ state: 'shipped' as const, updatedAt: NOW - 1000 }, { state: 'shipped' as const, updatedAt: startOfDay(NOW) - 1 }, { state: 'staged' as const, updatedAt: NOW }]
    expect(fleetCounts(units, lanes, NOW)).toEqual({ working: 2, waiting: 2, needs: 2, shipped: 1 })
  })
  // 314: the count-up (tickCounts) and change glow (changedCounters) are gone: toolbar-flicker.314.test.tsx.
})
