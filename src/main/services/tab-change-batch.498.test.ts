import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const { send } = vi.hoisted(() => ({ send: vi.fn() }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [{ webContents: { send } }] } }))
import { batchTabChanges, broadcastTabChange, broadcastTierChange, flushTiersNow, setTierProjector } from './tab-change-batch'
import type { TabTiers } from '../../shared/tab-tiers'
beforeEach(() => send.mockClear())
it('publishes 1161 archive mutations as one complete batch', () => {
  batchTabChanges(() => { for (let i = 0; i < 1161; i++) broadcastTabChange(`tab-${i}`, 'updated') })
  expect(send).toHaveBeenCalledTimes(1)
  expect(send.mock.calls[0][0]).toBe('tabs:changed')
  expect(send.mock.calls[0][1]).toHaveLength(1161)
})
it('nested scopes coalesce duplicate IDs and publish completed mutations on error', () => {
  expect(() => batchTabChanges(() => {
    broadcastTabChange('a', 'added')
    batchTabChanges(() => { broadcastTabChange('a', 'updated'); broadcastTabChange('b', 'removed') })
    throw new Error('partial failure')
  })).toThrow('partial failure')
  expect(send).toHaveBeenCalledTimes(1)
  expect(send.mock.calls[0][1]).toEqual([{ id: 'a', kind: 'added' }, { id: 'b', kind: 'removed' }])
})
it('keeps individual change notifications compatible', () => {
  broadcastTabChange('a', 'updated')
  expect(send).toHaveBeenCalledWith('tab:changed', { id: 'a', kind: 'updated' })
})

describe('514: the tiers channel', () => {
  const projection = (id: string): TabTiers => ({ tabId: id, panes: [`${id}-p`], tierAt: { [`${id}-p`]: 7 }, mainLeads: [] })
  beforeEach(() => setTierProjector(projection))
  afterEach(() => setTierProjector(null))
  it('a tier-only burst sends tiers messages only, no tab change (no row refetch); T-X9K1PJ: in slices of 128', () => {
    batchTabChanges(() => { for (let i = 0; i < 1161; i++) broadcastTierChange(`tab-${i}`) })
    flushTiersNow()
    expect(send.mock.calls.every((c) => c[0] === 'tabs:tiers-changed')).toBe(true)
    expect(send).toHaveBeenCalledTimes(10)
    expect(send.mock.calls.flatMap((c) => c[1])).toHaveLength(1161)
    expect(send.mock.calls[0][1][0]).toEqual(projection('tab-0'))
  })
  it('every row change also carries its tab projection (a wake clears the stamp there), after the rows', () => {
    batchTabChanges(() => { broadcastTabChange('a', 'updated'); broadcastTierChange('b'); broadcastTierChange('a') })
    expect(send.mock.calls.map((c) => c[0])).toEqual(['tabs:changed', 'tabs:tiers-changed'])
    expect(send.mock.calls[0][1]).toEqual([{ id: 'a', kind: 'updated' }])
    expect(send.mock.calls[1][1]).toEqual([projection('a'), projection('b')])
    send.mockClear()
    broadcastTabChange('c', 'updated')
    expect(send.mock.calls).toEqual([['tab:changed', { id: 'c', kind: 'updated' }], ['tabs:tiers-changed', [projection('c')]]])
  })
  it('the projection is taken at flush, after the whole batch', () => {
    let at = 1
    setTierProjector((id) => ({ tabId: id, panes: ['p'], tierAt: { p: at }, mainLeads: [] }))
    batchTabChanges(() => { broadcastTierChange('a'); at = 2 })
    expect(send.mock.calls[0][1]).toEqual([{ tabId: 'a', panes: ['p'], tierAt: { p: 2 }, mainLeads: [] }])
  })
})
