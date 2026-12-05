import { beforeEach, expect, it, vi } from 'vitest'
const disk = vi.hoisted(() => ({ connected: true, writable: true, symlink: false, free: 30e9 }))
// The work drive is a founder surface (B-8); founder-build.mjs flips founderTools on.
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...m, FEATURES: { ...m.FEATURES, founderTools: true } }
})
vi.mock('fs', async (importOriginal) => { const api = ({
  ...await importOriginal<typeof import('fs')>(),
  constants: { W_OK: 2 }, existsSync: () => true,
  lstatSync: (p: string) => ({ isDirectory: () => !disk.symlink || !p.endsWith('hormesis-worktrees') }),
  realpathSync: (p: string) => p,
  statSync: (p: string) => ({ dev: p === '/Volumes' || !disk.connected ? 1 : 2 }),
  accessSync: () => { if (!disk.writable) throw new Error('readonly') },
}); return { ...api, default: api } })
vi.mock('fs/promises', async (importOriginal) => { const api = { ...await importOriginal<typeof import('fs/promises')>(), statfs: async () => ({ bavail: disk.free, bsize: 1 }) }; return { ...api, default: api } })
import { ssdFacts, safeWorkPath, assertWorkDriveConnected } from './disk'
beforeEach(() => { disk.connected = true; disk.writable = true; disk.symlink = false; disk.free = 30e9 })
it('495 empty mountpoint on internal disk is disconnected and cannot receive work', async () => {
  disk.connected = false
  expect((await ssdFacts()).mounted).toBe(false)
  expect(() => assertWorkDriveConnected('/Volumes/HormesisSSD0/hormesis-worktrees/p/tree')).toThrow(/Drive not connected/)
})
it('495 readonly and symlinked work roots cannot receive work', async () => {
  disk.writable = false
  expect((await ssdFacts()).writable).toBe(false)
  disk.writable = true; disk.symlink = true
  expect(safeWorkPath('/Volumes/HormesisSSD0/hormesis-worktrees/p')).toBe(false)
})
it('495 mounted writable drive reports its own free bytes and existing pane can retry', async () => {
  expect(await ssdFacts()).toMatchObject({ mounted: true, writable: true, safe: true, freeBytes: 30e9 })
  expect(() => assertWorkDriveConnected('/Volumes/HormesisSSD0/hormesis-worktrees/p/tree')).not.toThrow()
})
