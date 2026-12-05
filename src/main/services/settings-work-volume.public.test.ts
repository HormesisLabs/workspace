import { expect, it, vi } from 'vitest'
const disk = vi.hoisted(() => ({ data: JSON.stringify({ general: {}, workVolumes: { projects: { p: 'ssd' } } }) }))
vi.mock('./logger', () => ({ getLogger: () => ({ warn: vi.fn() }) }))
vi.mock('electron', () => ({ app: { getPath: () => '/virtual' }, safeStorage: {} }))
vi.mock('fs', () => { const api = { existsSync: () => true }; return { ...api, default: api } })
vi.mock('fs/promises', () => { const api = { readFile: async () => disk.data, writeFile: async () => {}, mkdir: vi.fn() }; return { ...api, default: api } })

// B-8: the shipped flags (no mock) are the public build's.
it('a public build ignores a saved external-drive choice and keeps it on disk', async () => {
  const settings = await import('./settings')
  await settings.warmSettingsCache()
  const before = disk.data
  expect(settings.getWorkVolumeSync('p')).toBe('internal')
  expect(settings.getWorkVolumeProjectsSync()).toEqual([])
  expect(disk.data).toBe(before)
})
