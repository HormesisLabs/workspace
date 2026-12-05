import { afterEach, beforeEach, expect, it, vi } from 'vitest'
// 508 (498 review follow-up): a newer copy of a conversation that appears in another account root by any route other than
// copyConversation/restore was served stale for up to the 30 s positive TTL. A warm hit now checks the same file in every
// root (one stat per root, still no folder search) and serves the newest, the discovery's own "newest copy wins" policy.
const disk = vi.hoisted(() => ({ roots: [] as string[], files: new Map<string, number>(), folders: ['project-1', 'project-2'], stat: vi.fn(), readdir: vi.fn() }))
vi.mock('fs/promises', () => { const fs = { stat: disk.stat, readdir: disk.readdir, open: vi.fn(), readFile: vi.fn() }; return { ...fs, default: fs } })
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({ claudeProjectsRoots: () => disk.roots }) }))
vi.mock('./logger', () => ({ getLogger: () => ({ debug(...args: unknown[]) { void args } }) }))
vi.mock('./history-scope', () => ({ historyIsScoped: () => false, inHistoryScope: () => true }))
vi.mock('./transcript-archive/core', () => ({ restoreSessionInRootSync: vi.fn() }))
const A = '/acct-a/projects', B = '/acct-b/projects', C = '/acct-c/projects'
beforeEach(() => {
  vi.resetModules(); disk.files.clear(); disk.roots = [A, B, C]; disk.stat.mockReset(); disk.readdir.mockReset()
  disk.stat.mockImplementation(async (path: string) => { if (!disk.files.has(path)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return { mtimeMs: disk.files.get(path), isFile: () => true } })
  // A root lists its folders; a folder lists the transcripts in it (558: cold discovery reads one listing of both).
  disk.readdir.mockImplementation(async (path: string) => disk.roots.includes(path) ? disk.folders
    : [...disk.files.keys()].filter((f) => f.startsWith(`${path}/`) && !f.slice(path.length + 1).includes('/')).map((f) => f.slice(path.length + 1)))
  vi.spyOn(Date, 'now').mockReturnValue(1000) // the positive TTL never expires inside these tests
})
afterEach(() => vi.restoreAllMocks())

it('a newer copy appearing in another root outside move/restore is served on the next warm lookup', async () => {
  const { resolveConversationPath } = await import('./conversation-tail')
  const original = `${A}/project-1/session.jsonl`, copy = `${B}/project-1/session.jsonl`
  disk.files.set(original, 1)
  expect(await resolveConversationPath({ sessionId: 'session' })).toBe(original)
  disk.files.set(copy, 2) // e.g. Claude resumed under another account by hand: the original is now frozen
  expect(await resolveConversationPath({ sessionId: 'session' })).toBe(copy)
  disk.files.set(original, 3) // and back: whichever copy is written last wins, as in discovery
  expect(await resolveConversationPath({ sessionId: 'session' })).toBe(original)
})

it('a warm lookup costs one stat per root and no folder search', async () => {
  const { resolveConversationPath } = await import('./conversation-tail')
  disk.files.set(`${C}/project-2/session.jsonl`, 1)
  await resolveConversationPath({ sessionId: 'session' })
  disk.stat.mockClear(); disk.readdir.mockClear()
  for (let i = 0; i < 10; i++) expect(await resolveConversationPath({ sessionId: 'session' })).toBe(`${C}/project-2/session.jsonl`)
  expect(disk.readdir).not.toHaveBeenCalled()
  expect(disk.stat).toHaveBeenCalledTimes(10 * 3)
})

it('equal mtimes keep the first root, as discovery does; a vanished cached copy falls back to a surviving one', async () => {
  const { resolveConversationPath } = await import('./conversation-tail')
  const a = `${A}/project-1/session.jsonl`, b = `${B}/project-1/session.jsonl`
  disk.files.set(a, 5); disk.files.set(b, 5)
  expect(await resolveConversationPath({ sessionId: 'session' })).toBe(a)
  expect(await resolveConversationPath({ sessionId: 'session' })).toBe(a)
  disk.files.delete(a)
  expect(await resolveConversationPath({ sessionId: 'session' })).toBe(b)
})
