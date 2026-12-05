import { expect, it, vi } from 'vitest'
const disk = vi.hoisted(() => ({ data: '{}', calls: 0, release: null as null | (() => void) }))
vi.mock('./logger', () => ({ getLogger: () => ({ warn: vi.fn() }) }))
vi.mock('electron', () => ({ app: { getPath: () => '/virtual' }, safeStorage: {} }))
vi.mock('fs', () => { const api = { existsSync: () => true }; return { ...api, default: api } })
vi.mock('fs/promises', () => { const api = { readFile: async () => disk.data, writeFile: async (_: string, data: string) => {
  if (++disk.calls === 1) await new Promise<void>(resolve => { disk.release = resolve })
  disk.data = data
}, mkdir: vi.fn() }; return { ...api, default: api } })
it('acknowledged project opt-outs both survive overlapping saves and a restart', async () => {
 const s = await import('./settings'); await s.warmSettingsCache()
 const first = s.setWorkerTreesMode('project-a', 'shared')
 for(let i=0;i<20 && !disk.release;i++) await Promise.resolve()
 expect(disk.release, 'first write is in flight').not.toBeNull()
 // S8 r3 (the agent: no early resolve for a coalesced caller; Quill Z.: releasing A before awaiting B is a fair
 // adaptation): start both, release the first write, then await both. B resolves only once a write with B is on disk.
 let secondDone = false
 const second = s.setWorkerTreesMode('project-b','shared').then(() => { secondDone = true; return disk.data })
 for(let i=0;i<20;i++) await Promise.resolve()
 expect(secondDone, 'a coalesced save does not resolve before a write including it reaches disk').toBe(false)
 disk.release!(); await first
 expect(JSON.parse(await second).workerTrees?.projects?.['project-b'], 'B resolved with B on disk').toBeDefined()
 expect(s.getWorkerTreesModeSync('project-b')).toBe('shared')
 vi.resetModules(); const restarted = await import('./settings'); await restarted.warmSettingsCache()
 expect(restarted.getWorkerTreesModeSync('project-a')).toBe('shared')
 expect(restarted.getWorkerTreesModeSync('project-b'), 'acknowledged opt-out lost on restart').toBe('shared')
})
