import { expect, it, vi } from 'vitest'
const disk = vi.hoisted(() => ({ data: JSON.stringify({ general: {} }) }))
vi.mock('./logger', () => ({ getLogger: () => ({ warn: vi.fn() }) }))
vi.mock('electron', () => ({ app: { getPath: () => '/virtual' }, safeStorage: {} }))
vi.mock('fs', () => { const api = { existsSync: () => true }; return { ...api, default: api } })
vi.mock('fs/promises', () => { const api = { readFile: async () => disk.data, writeFile: async (_: string, data: string) => { disk.data = data }, mkdir: vi.fn() }; return { ...api, default: api } })

/** 366: the per-project escape hatch for built-in subagents. Default OFF (= the hook denies); on per project; persists. */
it('no project is allowed by default; allowing one persists, leaves the others denied, and can be undone', async () => {
  const settings = await import('./settings')
  expect(settings.getSubagentsAllowedSync('billy')).toBe(false) // cold cache: fails closed
  await settings.warmSettingsCache()
  expect(settings.getSubagentsAllowedSync('billy')).toBe(false)
  await settings.setSubagentsAllowed('lab', true)
  await settings.setSubagentsAllowed('lab', true) // idempotent
  expect(JSON.parse(disk.data).subagents).toEqual({ allowProjects: ['lab'] })
  vi.resetModules()
  const reloaded = await import('./settings')
  await reloaded.warmSettingsCache()
  expect(reloaded.getSubagentsAllowedSync('lab')).toBe(true)
  expect(reloaded.getSubagentsAllowedSync('billy')).toBe(false)
  await reloaded.setSubagentsAllowed('lab', false)
  expect(reloaded.getSubagentsAllowedSync('lab')).toBe(false)
  await expect(reloaded.setSubagentsAllowed('', true)).rejects.toThrow(/projectId/)
})
