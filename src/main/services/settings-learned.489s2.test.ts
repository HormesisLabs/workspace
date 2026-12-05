import { expect, it, vi } from 'vitest'
const disk = vi.hoisted(() => ({ data: JSON.stringify({ general: {} }) }))
vi.mock('./logger', () => ({ getLogger: () => ({ warn: vi.fn() }) }))
vi.mock('electron', () => ({ app: { getPath: () => '/virtual' }, safeStorage: {} }))
vi.mock('fs', () => { const api = { existsSync: () => true }; return { ...api, default: api } })
vi.mock('fs/promises', () => { const api = { readFile: async () => disk.data, writeFile: async (_: string, data: string) => { disk.data = data }, mkdir: vi.fn() }; return { ...api, default: api } })

/** 489 s2 (c): the founder's Undo removes exactly one learned (agent, kind) rule and persists; nothing else changes. */
it('removes exactly the rule named, persists, and answers false for one that is not there', async () => {
  const settings = await import('./settings')
  await settings.warmSettingsCache()
  await settings.addNeedsYouLearned({ agent: 'pane:a', kind: 'question:claude-hook:stop' }, 1)
  await settings.addNeedsYouLearned({ agent: 'pane:a', kind: 'judge:judge-card' }, 2)
  await settings.addNeedsYouLearned({ agent: 'pane:b', kind: 'question:claude-hook:stop' }, 3)
  expect(await settings.removeNeedsYouLearned({ agent: 'pane:a', kind: 'question:claude-hook:stop' })).toBe(true)
  expect(JSON.parse(disk.data).needsYou.learned).toEqual([{ agent: 'pane:a', kind: 'judge:judge-card', at: 2 }, { agent: 'pane:b', kind: 'question:claude-hook:stop', at: 3 }])
  expect(await settings.removeNeedsYouLearned({ agent: 'pane:a', kind: 'question:claude-hook:stop' })).toBe(false)
  vi.resetModules()
  const reloaded = await import('./settings')
  await reloaded.warmSettingsCache()
  expect(reloaded.getNeedsYouLearnedSync().map(r => `${r.agent} ${r.kind}`)).toEqual(['pane:a judge:judge-card', 'pane:b question:claude-hook:stop'])
})
