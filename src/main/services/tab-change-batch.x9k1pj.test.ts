// T-X9K1PJ (537's key 32–41 typing spike): the tiers channel goes out in ordered slices, never one 1,141-row message,
// and (r2, Opus S1) the slices are TIERS_SLICE_GAP_MS apart so each lands as its own commit behind useDeferredValue.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const { send } = vi.hoisted(() => ({ send: vi.fn() }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [{ webContents: { send } }] } }))
import { TIERS_SLICE, TIERS_SLICE_GAP_MS, batchTabChanges, broadcastTierChange, flushTiersNow, setTierProjector } from './tab-change-batch'
import type { TabTiers } from '../../shared/tab-tiers'

const projection = (id: string): TabTiers => ({ tabId: id, panes: [`${id}-p`], tierAt: { [`${id}-p`]: 7 }, mainLeads: [] })
beforeEach(() => { vi.useFakeTimers(); send.mockClear(); setTierProjector(projection) })
afterEach(() => { flushTiersNow(); setTierProjector(null); vi.useRealTimers() })

describe('T-X9K1PJ: tiers go out in paced slices', () => {
  it('1,141 stamps: the first slice at once, then one every TIERS_SLICE_GAP_MS, each at most TIERS_SLICE, in order', () => {
    batchTabChanges(() => { for (let i = 0; i < 1141; i++) broadcastTierChange(`tab-${i}`) })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][1]).toHaveLength(TIERS_SLICE)
    vi.advanceTimersByTime(TIERS_SLICE_GAP_MS - 1)
    expect(send).toHaveBeenCalledTimes(1)
    for (let n = 2; n <= 9; n++) { vi.advanceTimersByTime(TIERS_SLICE_GAP_MS); expect(send).toHaveBeenCalledTimes(n) }
    expect(send.mock.calls.every((c) => c[0] === 'tabs:tiers-changed' && c[1].length <= TIERS_SLICE)).toBe(true)
    const ids = send.mock.calls.flatMap((c) => (c[1] as TabTiers[]).map((p) => p.tabId))
    expect(ids).toEqual(Array.from({ length: 1141 }, (_, i) => `tab-${i}`))
    vi.advanceTimersByTime(10 * TIERS_SLICE_GAP_MS)
    expect(send).toHaveBeenCalledTimes(9)
  })
  it('a flush while slices are pending joins the same ordered stream (514: one stream)', () => {
    batchTabChanges(() => { for (let i = 0; i < 300; i++) broadcastTierChange(`a-${i}`) })
    broadcastTierChange('late')
    expect(send).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(2 * TIERS_SLICE_GAP_MS)
    expect(send).toHaveBeenCalledTimes(3)
    const ids = send.mock.calls.flatMap((c) => (c[1] as TabTiers[]).map((p) => p.tabId))
    expect(ids.at(-1)).toBe('late')
    expect(ids.slice(0, 300)).toEqual(Array.from({ length: 300 }, (_, i) => `a-${i}`))
  })
  it('a small burst is still one synchronous message', () => {
    batchTabChanges(() => { for (let i = 0; i < 50; i++) broadcastTierChange(`s-${i}`) })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][1]).toHaveLength(50)
  })
})
