import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { removalRefusal, type OpsContext } from './ops'
import { janitorRootsFor } from './roots'

/**
 * 34: the janitor's scan root came from its own `const TMP = '/private/tmp'`, while lane copies (7) were already made in
 * `/tmp` on Linux: the janitor never saw them. The platform is injected everywhere here, so both answers run on any CI.
 */
const SHA = 'a'.repeat(64)

const ctxFor = (platform: NodeJS.Platform): OpsContext => {
  const r = janitorRootsFor(platform, 501)
  return { tmp: r.tmp, scratchpadRoot: r.scratchpadRoot, trashRoot: '/home/sam/trash', toolchainStoreRoot: r.toolchainStoreRoot, projectRoots: [], referencedStoreShas: [], installedVersion: null, protectedRoots: ['/home/sam'] }
}

describe('34 the janitor scan root follows the platform', () => {
  it('macOS keeps /private/tmp for every root', () => {
    expect(janitorRootsFor('darwin', 501, ['/Volumes/work'])).toEqual({
      tmp: '/private/tmp', scratchpadRoot: '/private/tmp/claude-501', toolchainStoreRoot: '/private/tmp/hw-nm',
      copyRoots: ['/private/tmp', '/Volumes/work'], scratchRoots: ['/private/tmp/claude-501', '/private/tmp', '/Volumes/work'],
    })
  })

  it('Linux scans /tmp for every root', () => {
    expect(janitorRootsFor('linux', 1000, ['/mnt/work'])).toEqual({
      tmp: '/tmp', scratchpadRoot: '/tmp/claude-1000', toolchainStoreRoot: '/tmp/hw-nm',
      copyRoots: ['/tmp', '/mnt/work'], scratchRoots: ['/tmp/claude-1000', '/tmp', '/mnt/work'],
    })
  })

  it('anything else is unchanged: the macOS root', () => {
    expect(janitorRootsFor('win32', 501).tmp).toBe('/private/tmp')
  })

  it.each(['darwin', 'linux'] as const)('%s: the shapes the janitor may remove are still accepted under its own root', (platform) => {
    const ctx = ctxFor(platform), tmp = ctx.tmp
    expect(removalRefusal(`${tmp}/hw-lane-101010`, ctx, platform)).toBeNull()
    expect(removalRefusal(`${tmp}/hw-nm/${SHA}`, ctx, platform)).toBeNull()
    expect(removalRefusal(`${tmp}/claude-501/proj/session-1`, ctx, platform)).toBeNull()
    expect(removalRefusal(`${tmp}/hw-lane-101010/test-results`, ctx, platform)).toBeNull()
  })

  it.each(['darwin', 'linux'] as const)('%s: a ".." escape is refused, whatever it ends in', (platform) => {
    const ctx = ctxFor(platform), tmp = ctx.tmp
    // The first looks like a Playwright artifact from both ends and walks into the home folder in the middle.
    for (const escape of [`${tmp}/hw-a/../../home/sam/test-results`, `${tmp}/hw-a/../../home/sam`, `${tmp}/../etc`, `${tmp}/hw-a/..`, `${tmp}/hw-nm/${SHA}/../..`]) {
      expect(removalRefusal(escape, ctx, platform), escape).not.toBeNull()
    }
    expect(removalRefusal(`${tmp}/hw-a/../../home/sam/test-results`, ctx, platform)).toMatch(/"\.\." segment/)
  })

  it.each([['darwin', '/tmp'], ['linux', '/private/tmp']] as const)('%s: the other platform\'s root is not this one\'s', (platform, other) => {
    const ctx = ctxFor(platform)
    expect(removalRefusal(`${other}/hw-lane-101010`, ctx, platform)).toMatch(/outside scratch/)
    expect(removalRefusal(`${other}/claude-501/proj/session-1`, ctx, platform)).toMatch(/outside scratch/)
  })

  it('the home folder and everything outside the root stay refused on Linux', () => {
    const ctx = ctxFor('linux')
    for (const p of ['/', '/tmp', '/home/sam', '/home/sam/hw-lane-101010', '/var/tmp/hw-lane-101010', '/tmp/other-tool', '/tmp/hw-lane/sub', '/tmp/hw-lane-release']) {
      expect(removalRefusal(p, ctx, 'linux'), p).not.toBeNull()
    }
  })
})

describe('34 no second spelling of the root in the janitor', () => {
  const dir = __dirname
  const code = (file: string): string => readFileSync(join(dir, file), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  const sources = readdirSync(dir).filter((f) => f.endsWith('.ts') && !/\.test\.ts$/.test(f))

  it('host.ts takes its root from janitorRootsFor, not a literal', () => {
    expect(code('host.ts')).toContain('janitorRootsFor(process.platform')
    expect(code('host.ts')).not.toMatch(/['"`]\/private\/tmp/)
  })

  it('no scratch-gc source carries a /private/tmp string outside comments', () => {
    const hits = sources.filter((f) => /['"`]\/private\/tmp|['"`]\/tmp['"`\/]/.test(code(f)))
    expect(hits).toEqual([])
  })
})
