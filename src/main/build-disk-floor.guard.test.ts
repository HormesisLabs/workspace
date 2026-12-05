import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { BUILD_DISK_FLOOR_GB, checkDiskFloor } from '../../scripts/disk-floor.mjs'

/**
 * 311 item 4: builds refuse below 15 GB free with a clear message. Until 311 that floor was a LANE-RULES sentence only
 * (26 Sep "builds need >= 15 GB free"); nothing in founder-build.mjs or public-build.mjs checked it.
 */

const GB = 1024 ** 3
const statfsWith = (free: number) => () => ({ bavail: free / 4096, bsize: 4096 })
const SCRIPTS = join(__dirname, '..', '..', 'scripts')

describe('311 build disk floor', () => {
  it('is 15 GB', () => { expect(BUILD_DISK_FLOOR_GB).toBe(15) })

  it('refuses below 15 GB with a message that says how much is free, what is needed and how to free it', () => {
    const r = checkDiskFloor({ path: '/x', statfs: statfsWith(14.9 * GB), env: {}, what: 'founder build' })
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/^Refusing to start the founder build: 14\.9 GB free on the disk, and a founder build needs at least 15 GB/)
    expect(r.message).toMatch(/Health/)
    expect(r.message).toMatch(/HW_BUILD_ALLOW_LOW_DISK=1/)
  })

  it('goes ahead at 15 GB and above, or with the explicit override', () => {
    expect(checkDiskFloor({ path: '/x', statfs: statfsWith(15 * GB), env: {} }).ok).toBe(true)
    expect(checkDiskFloor({ path: '/x', statfs: statfsWith(3 * GB), env: { HW_BUILD_ALLOW_LOW_DISK: '1' } }).ok).toBe(true)
  })

  it('528: an unreadable disk refuses the build (Lena T., 528 brief: unreadable storage fails closed); the override says it did not check', () => {
    const r = checkDiskFloor({ path: '/x', statfs: () => { throw new Error('EPERM') }, env: {} })
    expect(r).toMatchObject({ ok: false, freeGB: null })
    expect(r.message).toMatch(/could not read free space at \/x \(EPERM\)/)
    const over = checkDiskFloor({ path: '/x', statfs: () => { throw new Error('EPERM') }, env: { HW_BUILD_ALLOW_LOW_DISK: '1' } })
    expect(over).toMatchObject({ ok: true, freeGB: null })
    expect(over.message).toMatch(/not checked/)
  })

  it.each(['founder-build.mjs', 'public-build.mjs'])('%s enforces the floor before it patches, builds or packs anything', (name) => {
    const src = readFileSync(join(SCRIPTS, name), 'utf8')
    const at = src.indexOf('enforceDiskFloor({')
    expect(at).toBeGreaterThan(0)
    // Nothing that writes runs above it: the founder build patches package.json / feature-flags right after.
    for (const writer of ['writeFileSync(', 'execSync(', 'spawnSync(', 'execFileSync(', 'runGate(']) {
      const first = src.search(new RegExp(`^(?!import).*\\b${writer.replace('(', '\\(')}`, 'm'))
      if (first >= 0) expect(first, `${writer} in ${name} runs before the disk floor`).toBeGreaterThan(at)
    }
  })
})
