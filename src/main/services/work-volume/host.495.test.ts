import { beforeEach, expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ choice: 'internal' as 'internal' | 'ssd', projects: ['billy'], facts: { mounted: true, writable: true, safe: true, freeBytes: 30e9 }, probe: vi.fn(), toast: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => '/user-data' } }))
vi.mock('../settings', () => ({ getWorkVolumeSync: (id: string) => id === 'billy' ? f.choice : 'internal', getWorkVolumeProjectsSync: () => f.projects }))
vi.mock('./disk', () => ({ ssdFacts: async () => { f.probe(); return f.facts }, safeWorkPath: () => f.facts.mounted }))
vi.mock('../toast', () => ({ pushToast: f.toast }))
import { workRootFor, availableExternalScratchRoots, internalWorkFallback } from './host'
import { SSD_ROOT } from './core'
beforeEach(() => { f.choice = 'internal'; f.facts = { mounted: true, writable: true, safe: true, freeBytes: 30e9 }; f.probe.mockClear(); f.toast.mockClear() })
it('495 internal default never probes the SSD; another project does not inherit the preference', async () => {
  expect(await workRootFor('billy')).toEqual({ root: '/user-data/worker-trees' })
  f.choice = 'ssd'
  expect(await workRootFor('other')).toEqual({ root: '/user-data/worker-trees' })
  expect(f.probe).not.toHaveBeenCalled()
})
it('495 selected project uses the SSD and both old/new cleanup roots survive opting back to internal', async () => {
  f.choice = 'ssd'
  expect(await workRootFor('billy')).toEqual({ root: SSD_ROOT })
  f.choice = 'internal'
  expect(availableExternalScratchRoots()).toEqual([SSD_ROOT + '/billy/scratch'])
})
it.each([{ mounted: false }, { writable: false }, { safe: false }, { freeBytes: 1e9 }])('495 fallback is returned and surfaced persistently in Health: %j', async (bad) => {
  f.choice = 'ssd'; Object.assign(f.facts, bad)
  expect(await workRootFor('billy')).toMatchObject({ root: '/user-data/worker-trees', warning: expect.stringContaining('internal') })
  expect(f.toast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'warn', attentionClass: 'health', ttlMs: 0 }))
})

it('495 creation failure forces internal storage once and emits a persistent warning even after reconnection', () => {
  f.choice = 'ssd'
  expect(internalWorkFallback('billy', 'mount changed')).toEqual({ root: '/user-data/worker-trees', warning: expect.stringContaining('mount changed') })
  expect(f.toast).toHaveBeenCalledWith(expect.objectContaining({ attentionClass: 'health', ttlMs: 0, detail: expect.stringContaining('internal storage') }))
})
