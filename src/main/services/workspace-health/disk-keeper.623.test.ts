import { expect, it } from 'vitest'
import { scratchDisk, type HealthSnapshot } from './invariants'
import { GIB } from '../disk-keeper'

it('623: one stable plain low-disk finding below 15 GiB, clears at the boundary', () => {
  const snap = { now: 1000, panes: [], diskKeeper: { at: 1000, freeBytes: 14 * GIB, thinnedBytes: 2 * GIB, errors: [] } } as unknown as HealthSnapshot
  const first = scratchDisk(snap)
  expect(first).toHaveLength(1)
  expect(first[0]).toMatchObject({ code: 'disk-keeper-low', severity: 'red', title: 'Disk low: 14.0 GB free; thinned 2.0 GB', plain: { detail: expect.stringContaining('New heavy jobs wait below 15 GB') } })
  expect(scratchDisk({ ...snap, now: 2000 })[0].id).toBe(first[0].id)
  expect(scratchDisk({ ...snap, diskKeeper: { ...snap.diskKeeper!, freeBytes: 15 * GIB } })).toEqual([])
  const withScratch = { ...snap, scratch: { freeBytes: 14 * GIB, totalBytes: 500 * GIB, pressure: 'gc', autoEnabled: true, deletableBytes: 0, reclaimableBytes: 0, reportBytes: 0, sessions: 0, unregistered: 0, incomplete: false, scannedAt: 1000 } } as HealthSnapshot
  expect(scratchDisk(withScratch).filter(f => f.code === 'disk-low' || f.code === 'disk-keeper-low')).toHaveLength(1)
})
