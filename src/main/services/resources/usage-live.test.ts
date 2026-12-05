import { describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ events: vi.fn(), list: vi.fn(() => []), record: vi.fn(), capacity: vi.fn(() => null) }))
vi.mock('./wake-usage', () => ({ wakeUsage: async () => [] }))
vi.mock('./ledger-live', () => ({ resourceLedger: () => ({ usageEventsSince: mocks.events }) }))
vi.mock('../lanes/host', () => ({ lanes: () => ({ list: mocks.list, recordUsage: mocks.record }) }))
vi.mock('../accounts/capacity-host', () => ({ lastCapacitySnapshot: mocks.capacity }))
import { usageQuery, usageReport } from './usage-live'

describe('600 usage API validation and wiring', () => {
  it('rejects bad grouping, invalid and future dates before scanning', async () => {
    expect(usageQuery({ by: '__proto__' }, 100)).toHaveProperty('error')
    expect(usageQuery({ since: 'not-a-date' }, 100)).toHaveProperty('error')
    expect(usageQuery({ since: '2100-01-01T00:00:00Z' }, 100)).toHaveProperty('error')
    expect(await usageReport({ by: 'nope' })).toHaveProperty('error')
    expect(mocks.events).not.toHaveBeenCalled()
  })
  it('provides a counts report and keeps missing capacity unknown', async () => {
    mocks.events.mockResolvedValue([])
    const r = await usageReport({ by: 'day', since: '2026-11-01T00:00:00Z' })
    expect(r).toMatchObject({ by: 'day', label: 'estimate (list price)', accounts: [], totals: { usd: null } })
    expect(mocks.events).toHaveBeenCalledWith(Date.parse('2026-11-01T00:00:00Z'))
    expect(mocks.record).not.toHaveBeenCalled()
  })
})
