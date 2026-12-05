import { expect, it, vi } from 'vitest'
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
const drive = vi.hoisted(() => ({ root: '', connected: true }))
vi.mock('../work-volume/disk', () => ({ isSsdWorkPath: (p: string) => p.startsWith(drive.root), safeWorkPath: () => drive.connected }))
import { listDirs, remove, type OpsContext } from './ops'
it('495 stale cleanup context cannot remove a disconnected or replaced external root', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-495-disconnect-test-')))
  try {
    drive.root = join(root, 'external'); drive.connected = true
    const copy = join(drive.root, 'hw-copy')
    mkdirSync(copy, { recursive: true }); writeFileSync(join(copy, 'unique'), 'keep')
    const ctx: OpsContext = { tmp: join(root, 'internal'), copyRoots: [drive.root], scratchpadRoot: join(root, 'scratchpad'), trashRoot: join(root, 'trash'), toolchainStoreRoot: join(root, 'nm'), projectRoots: [], referencedStoreShas: [], installedVersion: null, protectedRoots: [] }
    expect((await listDirs(ctx)).some((r) => r.path === copy)).toBe(true)
    drive.connected = false
    expect((await listDirs(ctx)).some((r) => r.path === copy)).toBe(false)
    await expect(remove(copy, ctx)).rejects.toThrow()
    expect(existsSync(join(copy, 'unique'))).toBe(true)
  } finally { rmSync(root, { recursive: true, force: true }); drive.connected = true }
})
