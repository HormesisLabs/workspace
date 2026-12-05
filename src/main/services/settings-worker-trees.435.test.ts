import { expect, it, vi } from 'vitest'
const disk = vi.hoisted(() => ({ data: JSON.stringify({ general: {} }) }))
vi.mock('./logger', () => ({ getLogger: () => ({ warn: vi.fn() }) }))
vi.mock('electron', () => ({ app: { getPath: () => '/virtual' }, safeStorage: {} }))
vi.mock('fs', () => { const api = { existsSync: () => true }; return { ...api, default: api } })
vi.mock('fs/promises', () => { const api = { readFile: async () => disk.data, writeFile: async (_: string, data: string) => { disk.data = data }, mkdir: vi.fn() }; return { ...api, default: api } })

/** 435 S8: worker trees per project. No choice = on by default (undefined here; plan.ts reads it as on). A choice
 *  persists per project; the one-time notice is recorded once, and a cold cache never shows it again. */
it('no choice by default; a per-project choice persists and leaves the others alone', async () => {
  const settings = await import('./settings')
  expect(settings.getWorkerTreesModeSync('billy')).toBeUndefined()
  expect(settings.getWorkerTreesNoticeShownSync()).toBe(true) // cold cache: never shows the notice
  await settings.warmSettingsCache()
  expect(settings.getWorkerTreesNoticeShownSync()).toBe(false)
  await settings.setWorkerTreesMode('lab', 'shared')
  expect(JSON.parse(disk.data).workerTrees).toEqual({ projects: { lab: 'shared' } })
  vi.resetModules()
  const reloaded = await import('./settings')
  await reloaded.warmSettingsCache()
  expect(reloaded.getWorkerTreesModeSync('lab')).toBe('shared')
  expect(reloaded.getWorkerTreesModeSync('billy')).toBeUndefined()
  expect(reloaded.getWorkerTreesModeSync(null)).toBeUndefined()
  await reloaded.setWorkerTreesMode('lab', 'worktree')
  expect(reloaded.getWorkerTreesModeSync('lab')).toBe('worktree')
  await reloaded.markWorkerTreesNoticeShown(123)
  expect(reloaded.getWorkerTreesNoticeShownSync()).toBe(true)
  expect(JSON.parse(disk.data).workerTrees).toEqual({ projects: { lab: 'worktree' }, noticeShownAt: 123 })
  await expect(reloaded.setWorkerTreesMode('', 'shared')).rejects.toThrow(/projectId/)
  await expect(reloaded.setWorkerTreesMode('lab', 'nope' as 'shared')).rejects.toThrow(/mode/)
})
