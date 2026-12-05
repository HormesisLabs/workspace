import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const disk = vi.hoisted(() => ({ roots: ['/synthetic/projects'], files: new Map<string, number>(), folders: Array.from({ length: 2265 }, (_, i) => `project-${i}`), stat: vi.fn(), readdir: vi.fn() }))
vi.mock('fs/promises', () => { const fs = { stat: disk.stat, readdir: disk.readdir, open: vi.fn(), readFile: vi.fn() }; return { ...fs, default: fs } })
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({ claudeProjectsRoots: () => disk.roots }) }))
vi.mock('./logger', () => ({ getLogger: () => ({ debug(...args: unknown[]) { void args } }) }))
vi.mock('./history-scope', () => ({ historyIsScoped: () => false, inHistoryScope: () => true }))
vi.mock('./transcript-archive/core', () => ({ restoreSessionInRootSync: vi.fn() }))
beforeEach(() => {
  vi.resetModules(); disk.files.clear(); disk.roots = ['/synthetic/projects']; disk.stat.mockReset(); disk.readdir.mockReset()
  disk.stat.mockImplementation(async (path: string) => { if (!disk.files.has(path)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return { mtimeMs: disk.files.get(path), isFile: () => true } })
  // A root lists its folders; a folder lists the transcripts in it (558: cold discovery reads one listing of both).
  disk.readdir.mockImplementation(async (path: string) => disk.roots.includes(path) ? disk.folders
    : [...disk.files.keys()].filter((f) => f.startsWith(`${path}/`) && !f.slice(path.length + 1).includes('/')).map((f) => f.slice(path.length + 1)))
})
afterEach(() => vi.restoreAllMocks())

it('does one stat per warm lookup, not a 2265-folder search for every poll', async () => {
  const { resolveConversationPath } = await import('./conversation-tail')
  const file = '/synthetic/projects/project-1670/session.jsonl'; disk.files.set(file, 1)
  const got = await resolveConversationPath({ sessionId: 'session' }); expect(got).toBe(file)
  disk.stat.mockClear(); disk.readdir.mockClear()
  for (let i = 0; i < 40; i++) expect(await resolveConversationPath({ sessionId: 'session' })).toBe(file)
  expect(disk.readdir).not.toHaveBeenCalled()
  expect(disk.stat).toHaveBeenCalledTimes(40)
})

it('coalesces concurrent cold lookups of the same conversation', async () => {
  const { resolveConversationPath } = await import('./conversation-tail')
  const file = '/synthetic/projects/project-1670/session.jsonl'; disk.files.set(file, 1)
  expect(await Promise.all(Array.from({ length: 10 }, () => resolveConversationPath({ sessionId: 'session' })))).toEqual(Array(10).fill(file))
  // 558: one listing (the root, then each folder) shared by all ten, and one stat for the copy it lists, where each cold
  // search used to stat every folder.
  expect(disk.readdir).toHaveBeenCalledTimes(1 + 2265)
  expect(disk.stat).toHaveBeenCalledTimes(1)
})

it('rediscovers a removed path and a changed account root set', async () => {
  const { resolveConversationPath } = await import('./conversation-tail')
  const first = '/synthetic/projects/project-1/session.jsonl'
  const moved = '/synthetic/projects/project-2/session.jsonl'
  disk.files.set(first, 1)
  expect(await resolveConversationPath({ sessionId: 'session' })).toBe(first)
  disk.files.delete(first); disk.files.set(moved, 2)
  expect(await resolveConversationPath({ sessionId: 'session' })).toBe(moved)
  disk.roots = ['/other/projects']; const other = '/other/projects/project-3/session.jsonl'; disk.files.set(other, 3)
  expect(await resolveConversationPath({ sessionId: 'session' })).toBe(other)
})

it('invalidates a move immediately and eventually sees external newer copies', async () => {
  const { resolveConversationPath } = await import('./conversation-tail')
  const { invalidateConversationPathCache } = await import('./conversation-path-cache')
  const first = '/synthetic/projects/project-1/session.jsonl', second = '/synthetic/projects/project-2/session.jsonl'
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
  disk.files.set(first, 1)
  expect(await resolveConversationPath({ sessionId: 'session' })).toBe(first)
  disk.files.set(second, 2); invalidateConversationPathCache('session')
  expect(await resolveConversationPath({ sessionId: 'session' })).toBe(second)
  disk.files.set(first, 3); clock.mockReturnValue(32000)
  expect(await resolveConversationPath({ sessionId: 'session' })).toBe(first)
})

it('558: a missing session lists the roots once per listing lifetime, not once per second; restore lists again at once', async () => {
  const { resolveConversationPath } = await import('./conversation-tail')
  const { TRANSCRIPT_INDEX_MS } = await import('./transcript-index')
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
  expect(await resolveConversationPath({ sessionId: 'session' })).toBeNull()
  for (let i = 0; i < 20; i++) expect(await resolveConversationPath({ sessionId: 'session' })).toBeNull()
  expect(disk.readdir).toHaveBeenCalledTimes(1 + 2265)
  clock.mockReturnValue(2001) // the 1 s miss is over: the resolver asks again, the listing answers (no file call)
  expect(await resolveConversationPath({ sessionId: 'session' })).toBeNull()
  expect(disk.readdir).toHaveBeenCalledTimes(1 + 2265)
  clock.mockReturnValue(1000 + TRANSCRIPT_INDEX_MS)
  expect(await resolveConversationPath({ sessionId: 'session' })).toBeNull()
  expect(disk.readdir).toHaveBeenCalledTimes(2 * (1 + 2265))
  const file = '/synthetic/projects/project-1/session.jsonl'; disk.files.set(file, 1)
  expect(await resolveConversationPath({ sessionId: 'session', restore: true })).toBe(file)
})
