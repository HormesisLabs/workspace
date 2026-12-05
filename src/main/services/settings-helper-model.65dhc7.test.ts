import { expect, it, vi } from 'vitest'
const disk = vi.hoisted(() => ({ data: JSON.stringify({ general: {} }) }))
vi.mock('./logger', () => ({ getLogger: () => ({ warn: vi.fn() }) }))
vi.mock('electron', () => ({ app: { getPath: () => '/virtual' }, safeStorage: {} }))
vi.mock('fs', () => { const api = { existsSync: () => true }; return { ...api, default: api } })
vi.mock('fs/promises', () => { const api = { readFile: async () => disk.data, writeFile: async (_: string, data: string) => { disk.data = data }, mkdir: vi.fn() }; return { ...api, default: api } })

// T-65DHC7 (founder: "could be even sonnet for permissions"): the approvals helper's model is a setting, Sonnet by default.
it('the helper model defaults to Sonnet without a write; a project override wins over the default and can be cleared', async () => {
  const settings = await import('./settings')
  await settings.warmSettingsCache()
  const before = disk.data
  expect(settings.getHelperModelSync(null)).toBe('sonnet')
  expect(settings.getHelperModelSync('billy')).toBe('sonnet')
  expect(settings.getHelperModelSettings('billy')).toEqual({ model: 'sonnet', project: null })
  expect(disk.data).toBe(before)

  await settings.setHelperModel('opus', 'billy')
  expect(settings.getHelperModelSync('billy')).toBe('opus')
  expect(settings.getHelperModelSync('other')).toBe('sonnet')
  await settings.setHelperModel('opus')
  await settings.setHelperModel('sonnet', 'hw')
  expect(settings.getHelperModelSync('other')).toBe('opus')
  expect(settings.getHelperModelSync('hw')).toBe('sonnet') // the override beats the default either way

  vi.resetModules()
  const again = await import('./settings')
  await again.warmSettingsCache()
  expect(again.getHelperModelSettings('billy')).toEqual({ model: 'opus', project: 'opus' })
  await again.setHelperModel(null, 'billy')
  expect(again.getHelperModelSettings('billy')).toEqual({ model: 'opus', project: null })
  expect(JSON.parse(disk.data).approvalHelper.projects).toEqual({ hw: 'sonnet' })
})

it('refuses anything but sonnet or opus (never Fable, never a free-form id) and a bad project id', async () => {
  const settings = await import('./settings')
  await settings.warmSettingsCache()
  for (const bad of ['fable', 'claude-fable-5-1', 'haiku', '', null] as never[]) await expect(settings.setHelperModel(bad)).rejects.toThrow()
  await expect(settings.setHelperModel('fable' as never, 'billy')).rejects.toThrow()
  await expect(settings.setHelperModel('opus', '../escape')).rejects.toThrow()
})
