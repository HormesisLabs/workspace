import { expect, it, vi } from 'vitest'
const disk = vi.hoisted(() => ({ data: JSON.stringify({ general: {} }) }))
// The work drive is a founder surface (B-8); founder-build.mjs flips founderTools on.
vi.mock('../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../shared/feature-flags')>()
  return { ...m, FEATURES: { ...m.FEATURES, founderTools: true } }
})
vi.mock('./logger', () => ({ getLogger: () => ({ warn: vi.fn() }) }))
vi.mock('electron', () => ({ app: { getPath: () => '/virtual' }, safeStorage: {} }))
vi.mock('fs', () => { const api = { existsSync: () => true }; return { ...api, default: api } })
vi.mock('fs/promises', () => { const api = { readFile: async () => disk.data, writeFile: async (_: string, data: string) => { disk.data = data }, mkdir: vi.fn() }; return { ...api, default: api } })


it('495 work volume defaults internal without writes, persists per project and retains opted-out roots', async () => {
  const settings = await import('./settings')
  await settings.warmSettingsCache()
  const before = disk.data
  expect(settings.getWorkVolumeSync('billy')).toBe('internal')
  expect(disk.data).toBe(before)
  await settings.setWorkVolume('billy', 'ssd')
  expect(settings.getWorkVolumeSync('other')).toBe('internal')
  vi.resetModules()
  const again = await import('./settings')
  await again.warmSettingsCache()
  expect(again.getWorkVolumeSync('billy')).toBe('ssd')
  await again.setWorkVolume('billy', 'internal')
  expect(again.getWorkVolumeProjectsSync()).toContain('billy')
  await expect(again.setWorkVolume('../escape', 'ssd')).rejects.toThrow()
})
