import { afterAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, realpathSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { diskPressureAt, nearestExisting, statfsFree } from './disk'
import { gitEnv, GIT_REPO_SELECTION_ENV } from './host'

/** 435 S1 r2: the disk floor is read at spawn time on the tree's own volume (F1), and git never inherits a variable that
 *  picks another repository (F2). */
const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-435-disk-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const GB = 1024 ** 3

describe('435 S1 r2: diskPressureAt', () => {
  it('reads the volume NOW through the nearest existing folder of the destination (its parents are not made yet)', async () => {
    const freeBytes = vi.fn(async () => 50 * GB)
    expect(await diskPressureAt(join(root, 'worker-trees', 'p', 'x'), { freeBytes })).toBe('ok')
    expect(freeBytes).toHaveBeenCalledWith(root)
  })
  it.each([[1, 'pause'], [9.9 * GB, 'pause'], [15 * GB, 'gc'], [25 * GB, 'ok']] as const)('%s bytes free: %s', async (free, level) => {
    const kick = vi.fn()
    expect(await diskPressureAt(root, { freeBytes: async () => free, kick })).toBe(level)
    expect(kick).toHaveBeenCalledTimes(level === 'ok' ? 0 : 1)
    if (level !== 'ok') expect(kick).toHaveBeenCalledWith(level)
  })
  it('a volume that cannot be read is pause (fail closed), and a kick that throws never changes the answer', async () => {
    expect(await diskPressureAt(root, { freeBytes: async () => null })).toBe('pause')
    expect(await diskPressureAt(root, { freeBytes: async () => { throw new Error('EIO') } })).toBe('pause')
    expect(await diskPressureAt(root, { freeBytes: async () => 1, kick: () => { throw new Error('no gc') } })).toBe('pause')
  })
  it('the real statfs reads a number for an existing folder and null for none', async () => {
    expect(await statfsFree(root)).toBeGreaterThan(0)
    expect(await statfsFree(join(root, 'nope', 'nope'))).toBeNull()
    expect(nearestExisting(join(root, 'a', 'b', 'c'))).toBe(root)
  })
})

describe('435 S1 r2: gitEnv', () => {
  it('drops every repository-selection variable and keeps the rest', () => {
    const env = Object.fromEntries([...GIT_REPO_SELECTION_ENV.map((k) => [k, '/elsewhere']), ['PATH', '/usr/bin'], ['GIT_AUTHOR_NAME', 'a'], ['HOME', '/h']])
    expect(gitEnv(env)).toEqual({ PATH: '/usr/bin', GIT_AUTHOR_NAME: 'a', HOME: '/h' })
    expect(GIT_REPO_SELECTION_ENV).toEqual(expect.arrayContaining(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY']))
  })
})
