import { expect, it, vi } from 'vitest'
// 435 S8 r3 (the agent): every caller of the settings writer gets a promise that resolves only once a write including
// its change reached disk, and rejects if that write fails.
const disk = vi.hoisted(() => ({ data: '{}', calls: 0, fail: new Set<number>(), hold: null as null | (() => void), held: new Set<number>() }))
vi.mock('./logger', () => ({ getLogger: () => ({ warn: vi.fn(), info: vi.fn() }) }))
vi.mock('electron', () => ({ app: { getPath: () => '/virtual' }, safeStorage: {} }))
vi.mock('fs', () => { const api = { existsSync: () => true }; return { ...api, default: api } })
vi.mock('fs/promises', () => { const api = { readFile: async () => disk.data, mkdir: vi.fn(), writeFile: async (_: string, data: string) => {
  const n = ++disk.calls
  if (disk.held.has(n)) await new Promise<void>((resolve) => { disk.hold = resolve })
  if (disk.fail.has(n)) throw Error('simulated ENOSPC')
  disk.data = data
} }; return { ...api, default: api } })
const ticks = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
const reset = () => { disk.data = '{}'; disk.calls = 0; disk.fail.clear(); disk.held.clear(); disk.hold = null; vi.resetModules() }

it('a failed write rejects its caller, and the next save writes again', async () => {
  reset(); disk.fail.add(1)
  const s = await import('./settings'); await s.warmSettingsCache()
  await expect(s.setWorkerTreesMode('a', 'shared')).rejects.toThrow('simulated ENOSPC')
  await s.setWorkerTreesMode('b', 'shared')
  expect(JSON.parse(disk.data).workerTrees.projects).toEqual({ a: 'shared', b: 'shared' })
})

it('a change made while a failing write is on its way waits for the next write, and resolves once that is on disk', async () => {
  reset(); disk.held.add(1); disk.fail.add(1)
  const s = await import('./settings'); await s.warmSettingsCache()
  const first = s.setWorkerTreesMode('a', 'shared').then(() => 'ok', () => 'refused')
  await ticks(); expect(disk.hold).not.toBeNull()
  let onDiskAtResolve: string | null = null
  const second = s.setWorkerTreesMode('b', 'shared').then(() => { onDiskAtResolve = disk.data })
  await ticks(); expect(onDiskAtResolve).toBeNull()
  disk.hold!()
  expect(await first).toBe('refused')
  await second
  expect(JSON.parse(onDiskAtResolve!).workerTrees.projects.b).toBe('shared')
  expect(disk.calls).toBe(2)
})

it('three overlapping saves: two writes, every caller resolves after its change is on disk', async () => {
  reset(); disk.held.add(1)
  const s = await import('./settings'); await s.warmSettingsCache()
  const seen: string[] = []
  const save = (p: string) => s.setWorkerTreesMode(p, 'shared').then(() => { seen.push(`${p}:${JSON.parse(disk.data).workerTrees.projects[p] ?? 'absent'}`) })
  const all = [save('a')]
  await ticks()
  all.push(save('b'), save('c'))
  await ticks(); expect(seen).toEqual([])
  disk.hold!(); await Promise.all(all)
  expect(seen.sort()).toEqual(['a:shared', 'b:shared', 'c:shared'])
  expect(disk.calls).toBe(2)
})

// S8 r4 (the agent): a save whose value a later save replaced before any write is "superseded", never "written".
it('only the overwritten save is superseded: a different key in the same write is written', async () => {
  reset(); disk.held.add(1)
  const s = await import('./settings'); await s.warmSettingsCache()
  const held = s.setWorkerTreesMode('x', 'shared')
  await ticks()
  const a = s.setWorkerTreesMode('a', 'shared'), b = s.setWorkerTreesMode('b', 'shared'), a2 = s.setWorkerTreesMode('a', 'worktree')
  disk.hold!()
  expect(await held).toEqual({ ok: true })
  expect(await a).toEqual({ ok: true, superseded: true, by: 4 })
  expect(await b).toEqual({ ok: true })
  expect(await a2).toEqual({ ok: true })
  expect(JSON.parse(disk.data).workerTrees.projects).toEqual({ x: 'shared', a: 'worktree', b: 'shared' })
})

it('a value set, changed and set back before the write is on disk as asked: written, not superseded', async () => {
  reset(); disk.held.add(1)
  const s = await import('./settings'); await s.warmSettingsCache()
  const held = s.setWorkerTreesMode('x', 'shared')
  await ticks()
  const a = s.setWorkerTreesMode('a', 'shared'), mid = s.setWorkerTreesMode('a', 'worktree'), back = s.setWorkerTreesMode('a', 'shared')
  disk.hold!(); await held
  expect(await a).toEqual({ ok: true })
  expect(await mid).toEqual({ ok: true, superseded: true, by: 4 })
  expect(await back).toEqual({ ok: true })
})

it('a superseded save resolves and never rejects; the setting is the later value', async () => {
  reset()
  const s = await import('./settings'); await s.warmSettingsCache()
  // A later save of the same key resolves first-written; nothing here rejects.
  await expect(Promise.all([s.setWorkerTreesMode('p', 'shared'), s.setWorkerTreesMode('p', 'worktree')])).resolves.toBeDefined()
  expect(s.getWorkerTreesModeSync('p')).toBe('worktree')
})
