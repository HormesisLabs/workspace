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

it('reports both identical pending requests as superseded when neither value reaches disk', async () => {
  reset(); disk.held.add(1)
  const s = await import('./settings'); await s.warmSettingsCache()
  const first = s.setWorkerTreesMode('other', 'shared')
  await ticks(); expect(disk.hold).not.toBeNull()
  const second = s.setWorkerTreesMode('same', 'shared')
  const duplicate = s.setWorkerTreesMode('same', 'shared')
  const last = s.setWorkerTreesMode('same', 'worktree')
  await ticks(); disk.hold!()
  const results = await Promise.all([first, second, duplicate, last])
  expect(disk.written.some(data => JSON.parse(data).workerTrees?.projects?.same === 'shared'), JSON.stringify(disk.written)).toBe(false)
  expect(results[1]).toEqual({ok:true, superseded:true, by:4})
  expect(results[2], 'the duplicate caller must not be told its never-written shared value reached disk').toEqual({ok:true, superseded:true, by:4})
  expect(results[3]).toEqual({ok:true})
})

it('acknowledges identical saves when the shared value actually reaches disk', async () => {
  reset()
  const s = await import('./settings'); await s.warmSettingsCache()
  const a = s.setWorkerTreesMode('same', 'shared')
  const b = s.setWorkerTreesMode('same', 'shared')
  expect(await Promise.all([a,b])).toEqual([{ok:true},{ok:true}])
  expect(disk.written.some(data => JSON.parse(data).workerTrees?.projects?.same === 'shared')).toBe(true)
})
