import { expect, it, vi } from 'vitest'
// Quill Z.'s probe on S8 r3 (435 S8 r4). 435 S8 r3 (the agent): every caller of the settings writer gets a promise that resolves only once a write including
// its change reached disk, and rejects if that write fails.
const disk = vi.hoisted(() => ({ data: '{}', written: [] as string[], calls: 0, fail: new Set<number>(), hold: null as null | (() => void), held: new Set<number>() }))
vi.mock('./logger', () => ({ getLogger: () => ({ warn: vi.fn(), info: vi.fn() }) }))
vi.mock('electron', () => ({ app: { getPath: () => '/virtual' }, safeStorage: {} }))
vi.mock('fs', () => { const api = { existsSync: () => true }; return { ...api, default: api } })
vi.mock('fs/promises', () => { const api = { readFile: async () => disk.data, mkdir: vi.fn(), writeFile: async (_: string, data: string) => {
  const n = ++disk.calls
  if (disk.held.has(n)) await new Promise<void>((resolve) => { disk.hold = resolve })
  if (disk.fail.has(n)) throw Error('simulated ENOSPC')
  disk.data = data; disk.written.push(data)
} }; return { ...api, default: api } })
const ticks = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
const reset = () => { disk.data = '{}'; disk.written.length = 0; disk.calls = 0; disk.fail.clear(); disk.held.clear(); disk.hold = null; vi.resetModules() }

it('does not acknowledge a superseded value that never reached disk', async () => {
  reset(); disk.held.add(1)
  const s = await import('./settings'); await s.warmSettingsCache()
  const first = s.setWorkerTreesMode('other', 'shared')
  await ticks(); expect(disk.hold).not.toBeNull()
  let observed: string | null = null
  const second = s.setWorkerTreesMode('same', 'shared').then((r) => { observed = r.superseded ? `superseded by ${r.by}` : JSON.parse(disk.data).workerTrees.projects.same }, () => { observed = 'refused' })
  const third = s.setWorkerTreesMode('same', 'worktree')
  await ticks(); disk.hold!(); const [, , last] = await Promise.all([first, second, third])
  // S8 r4 (the agent): re-expressed to the ruled signal. same=shared never reached disk (same=worktree replaced it before
  // any write), so its save says superseded, by the third save's generation; it is never claimed as written.
  expect(disk.written.some(data => JSON.parse(data).workerTrees?.projects?.same === 'shared'), 'snapshots='+JSON.stringify(disk.written)).toBe(false)
  expect(observed, 'a save must persist its value or say it was superseded, not acknowledge a value never written').toBe('superseded by 3')
  expect(last).toEqual({ ok: true })
})
