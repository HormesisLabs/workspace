import { describe, expect, it } from 'vitest'
import {
  admitLaneCommand, classifyEntries, isCandidateRoot, isInsideCandidate, isToolchainStoreRoot, laneCopyTarget, laneSlug,
  normalize, planLaneCopy, storeLinkFor, storeRootFor, tmpRootFor, toolchainStoreRootFor, type LaneCopyRequest,
} from './plan'

/**
 * The lane-copy planner (BRIEF-janitor.md item 1). The rules under test are
 * the ones the founder's 97 % disk and the agent's release train bought:
 * `node_modules` never comes out of a candidate, a build lane never shares the
 * store, and a copy takes source and configs rather than a whole tree.
 */

// The fixtures below are the macOS layout (/private/tmp, the /tmp alias); the platform is injected, never the host's.
const CANDIDATE = '/private/tmp/hormesis-founder-177-x2n7nyb7'
const SHA = 'a'.repeat(64)
/** What `readdir` returns on a real 177 candidate. */
const ENTRIES = [
  '.gitignore', '.hormesis', '.candidate-checks', 'dist', 'dist-pack', 'docs', 'electron-builder.yml',
  'electron.vite.config.ts', 'mcp-server', 'node_modules', 'package-lock.json', 'package.json',
  'playwright.config.ts', 'postcss.config.js', 'resources', 'scripts', 'smoke-evidence', 'src',
  'tailwind.config.js', 'tests', 'tools', 'tsconfig.json', 'tsconfig.node.json', 'vitest.config.ts',
]

const req = (over: Partial<LaneCopyRequest> = {}): LaneCopyRequest => ({
  base: CANDIDATE, lane: 'janitor', laneClass: 'test', entries: ENTRIES, lockfileSha: SHA, at: Date.parse('2026-09-20T18:14:30Z'), platform: 'darwin', ...over,
})

const okPlan = (over: Partial<LaneCopyRequest> = {}) => {
  const r = planLaneCopy(req(over))
  if (!r.ok) throw new Error(`expected a plan, got: ${r.error}`)
  return r.plan
}

describe('what a lane copy takes', () => {
  it('takes source and config, never build output or the tree it was cut from', () => {
    const plan = okPlan()
    expect(plan.copy).toContain('src')
    expect(plan.copy).toContain('package-lock.json')
    expect(plan.copy).toContain('tsconfig.node.json')
    expect(plan.copy).toContain('electron-builder.yml')
    // dist-pack alone is 457 MB on a 177 candidate; node_modules is 780 MB.
    // `.hormesis` is 8 KB of checked-in graph definitions the suite reads — a copy without it fails
    // a test the candidate passes, which is exactly the kind of "cheap copy" that costs an hour.
    expect(plan.copy).toContain('.hormesis')
    for (const out of ['node_modules', 'dist', 'dist-pack', 'smoke-evidence', '.candidate-checks']) {
      expect(plan.copy, `${out} must not be copied`).not.toContain(out)
    }
  })

  it('says why each entry is in or out, so a lane can see what it got', () => {
    const why = new Map(classifyEntries(ENTRIES).map((e) => [e.name, e]))
    expect(why.get('src')).toMatchObject({ copied: true, why: 'source' })
    expect(why.get('vitest.config.ts')).toMatchObject({ copied: true, why: 'config' })
    expect(why.get('node_modules')?.copied).toBe(false)
    expect(why.get('node_modules')?.why).toMatch(/store link or its own clone/)
    expect(why.get('dist-pack')).toMatchObject({ copied: false, why: 'build output, VCS or integrator metadata' })
  })

  it('names the copy /private/tmp/hw-<lane>-<HHMMSS> and refuses a lane with no name', () => {
    expect(laneCopyTarget('janitor', Date.parse('2026-09-20T18:14:30'), 'darwin')).toBe('/private/tmp/hw-janitor-181430')
    expect(laneSlug('Janitor / disk r2')).toBe('janitor-disk-r2')
    expect(planLaneCopy(req({ lane: '   ' }))).toMatchObject({ ok: false })
  })

  it('refuses a base that is not an installed tree', () => {
    expect(planLaneCopy(req({ entries: ENTRIES.filter((e) => e !== 'node_modules') }))).toMatchObject({ ok: false, error: expect.stringMatching(/no node_modules/) })
    expect(planLaneCopy(req({ entries: ENTRIES.filter((e) => e !== 'package-lock.json') }))).toMatchObject({ ok: false, error: expect.stringMatching(/no package-lock\.json/) })
    expect(planLaneCopy(req({ entries: ENTRIES.filter((e) => e !== 'src') }))).toMatchObject({ ok: false, error: expect.stringMatching(/no src/) })
    expect(planLaneCopy(req({ base: 'tmp/relative' }))).toMatchObject({ ok: false, error: expect.stringMatching(/absolute/) })
  })
})

describe('node_modules never comes out of a candidate', () => {
  it('points a test lane at the shared toolchain store, keyed by the lockfile', () => {
    const plan = okPlan()
    expect(plan.nodeModules).toEqual({
      mode: 'store', sha: SHA,
      link: `/private/tmp/hw-nm/${SHA}/node_modules`,
      storeRoot: `/private/tmp/hw-nm/${SHA}`,
      materialiseFrom: `${CANDIDATE}/node_modules`,
    })
    // The whole point of the design change: the link target is outside every candidate.
    expect(isInsideCandidate(plan.nodeModules.mode === 'store' ? plan.nodeModules.link : '', 'darwin')).toBe(false)
  })

  it('gives a build lane its own clone, because a native rebuild writes into node_modules', () => {
    const plan = okPlan({ laneClass: 'build' })
    expect(plan.nodeModules).toEqual({ mode: 'clone', from: `${CANDIDATE}/node_modules` })
    expect(plan.notes.join(' ')).toMatch(/rebuild natives in place/)
  })

  it('refuses a test lane with no lockfile hash rather than falling back to the candidate', () => {
    expect(planLaneCopy(req({ lockfileSha: null }))).toMatchObject({ ok: false, error: expect.stringMatching(/no key/) })
    expect(planLaneCopy(req({ lockfileSha: 'not-a-digest' }))).toMatchObject({ ok: false, error: expect.stringMatching(/sha256/) })
  })

  it('recognises a path inside a candidate at any depth, and only a real store root', () => {
    expect(isInsideCandidate(CANDIDATE, 'darwin')).toBe(true)
    expect(isInsideCandidate(`${CANDIDATE}/node_modules/node-pty/build/Release/pty.node`, 'darwin')).toBe(true)
    expect(isInsideCandidate('/private/tmp/hw-janitor-181430/node_modules', 'darwin')).toBe(false)
    expect(isInsideCandidate(storeLinkFor(SHA, 'darwin'), 'darwin')).toBe(false)
    expect(isToolchainStoreRoot(`/private/tmp/hw-nm/${SHA}`, 'darwin')).toBe(true)
    expect(isToolchainStoreRoot(`/private/tmp/hw-nm/${SHA}/node_modules`, 'darwin')).toBe(false)
    expect(isToolchainStoreRoot('/private/tmp/hw-nm', 'darwin')).toBe(false)
    expect(isToolchainStoreRoot('/private/tmp/hw-nm/../hormesis-founder-177', 'darwin')).toBe(false)
  })

  /**
   * r2, the agent's note 1: r1 normalised trailing slashes only, so a `..`
   * segment walked straight out of both guards, and the `/tmp` spelling of the
   * same tree read as "outside". Unreachable through today's callers — the
   * store link is built from a `^[0-9a-f]{64}$` sha — but it is the same class
   * as the §3 bug, so both guards now resolve before they compare.
   */
  it('resolves .. segments and the /tmp spelling before it decides', () => {
    expect(isInsideCandidate('/tmp/hormesis-founder-177-x2n7nyb7', 'darwin')).toBe(true)
    expect(isInsideCandidate('/tmp/hormesis-founder-177-x2n7nyb7/node_modules', 'darwin')).toBe(true)
    expect(isInsideCandidate('/private/tmp/hw-nm/../hormesis-founder-177-x/node_modules', 'darwin')).toBe(true)
    expect(isInsideCandidate('/private/tmp/./hormesis-founder-177-x/', 'darwin')).toBe(true)
    // …and still says no to what really is outside.
    expect(isInsideCandidate('/private/tmp/hormesis-founder-177-x/../hw-lane-1', 'darwin')).toBe(false)
    expect(isInsideCandidate('/private/tmp/hw-nm', 'darwin')).toBe(false)
    // A store root reached through `..` is not a store root.
    expect(isToolchainStoreRoot(`/private/tmp/hw-nm/${SHA}/..`, 'darwin')).toBe(false)
    expect(isToolchainStoreRoot(`/tmp/hw-nm/${SHA}`, 'darwin')).toBe(true)
    expect(isToolchainStoreRoot(`/private/tmp/hw-nm/./${SHA}/`, 'darwin')).toBe(true)
  })

  it('a candidate named by its /tmp spelling is still recognised as the base', () => {
    const plan = okPlan({ base: '/tmp/hormesis-founder-177-x2n7nyb7' })
    expect(plan.notes.join(' ')).toMatch(/cut from the candidate/)
    // The source paths it hands the host are the resolved spelling, not the caller's.
    expect(plan.nodeModules).toMatchObject({ materialiseFrom: '/private/tmp/hormesis-founder-177-x2n7nyb7/node_modules' })
  })
})

describe('a build in a shared-store lane is refused', () => {
  it.each(['npm run dist:founder', 'npm i', 'npx electron-builder --mac', 'node-gyp rebuild'])('%s', (command) => {
    expect(admitLaneCommand('test', command)).toMatchObject({ ok: false })
    // The same command in a build lane is exactly what that class is for.
    expect(admitLaneCommand('build', command)).toEqual({ ok: true })
  })

  it('lets a test lane run the things it was cut for', () => {
    for (const command of ['npx vitest run src/main', 'npx tsc -p tsconfig.node.json --noEmit', 'npm test', undefined]) {
      expect(admitLaneCommand('test', command)).toEqual({ ok: true })
    }
  })

  it('says what to do instead, not just no', () => {
    const r = admitLaneCommand('test', 'npm run dist:founder')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/Cut a build lane/)
  })
})

/**
 * Issue #7: the temp root is a function of the platform. macOS keeps `/private/tmp` (and the `/tmp` alias);
 * Linux has no `/private/tmp` and no alias, so its root is `/tmp` and nothing is rewritten. The platform is
 * injected, never read from the machine running the test.
 */
describe('the temp root follows the platform', () => {
  const LINUX_CANDIDATE = '/tmp/hormesis-founder-177-x2n7nyb7'

  it('is /private/tmp on darwin and /tmp on linux', () => {
    expect(tmpRootFor('darwin')).toBe('/private/tmp')
    expect(tmpRootFor('linux')).toBe('/tmp')
    expect(toolchainStoreRootFor('darwin')).toBe('/private/tmp/hw-nm')
    expect(toolchainStoreRootFor('linux')).toBe('/tmp/hw-nm')
    expect(storeRootFor(SHA, 'linux')).toBe(`/tmp/hw-nm/${SHA}`)
    expect(storeLinkFor(SHA, 'linux')).toBe(`/tmp/hw-nm/${SHA}/node_modules`)
    expect(storeLinkFor(SHA, 'darwin')).toBe(`/private/tmp/hw-nm/${SHA}/node_modules`)
  })

  it('names the copy under the platform root', () => {
    const at = Date.parse('2026-09-20T18:14:30')
    expect(laneCopyTarget('janitor', at, 'linux')).toBe('/tmp/hw-janitor-181430')
    expect(laneCopyTarget('janitor', at, 'darwin')).toBe('/private/tmp/hw-janitor-181430')
  })

  it('plans a linux copy and its store link under /tmp, never /private/tmp', () => {
    const r = planLaneCopy(req({ base: LINUX_CANDIDATE, platform: 'linux' }))
    if (!r.ok) throw new Error(r.error)
    expect(r.plan.target).toMatch(/^\/tmp\/hw-janitor-\d{6}$/)
    expect(r.plan.nodeModules).toMatchObject({ mode: 'store', link: `/tmp/hw-nm/${SHA}/node_modules`, storeRoot: `/tmp/hw-nm/${SHA}`, materialiseFrom: `${LINUX_CANDIDATE}/node_modules` })
    expect(JSON.stringify(r.plan)).not.toContain('/private')
  })

  it('still plans a darwin copy under /private/tmp, and reads /tmp as the same tree there', () => {
    const r = planLaneCopy(req({ base: '/tmp/hormesis-founder-177-x2n7nyb7', platform: 'darwin' }))
    if (!r.ok) throw new Error(r.error)
    expect(r.plan.target).toMatch(/^\/private\/tmp\/hw-janitor-\d{6}$/)
    expect(r.plan.nodeModules).toMatchObject({ link: `/private/tmp/hw-nm/${SHA}/node_modules`, materialiseFrom: '/private/tmp/hormesis-founder-177-x2n7nyb7/node_modules' })
  })

  it('does not rewrite /tmp on linux, and does not treat /private/tmp as the same place', () => {
    expect(normalize('/tmp/hw-nm/x', 'linux')).toBe('/tmp/hw-nm/x')
    expect(normalize('/private/tmp/hw-nm/x', 'linux')).toBe('/private/tmp/hw-nm/x')
    expect(normalize('/tmp/hw-nm/x', 'darwin')).toBe('/private/tmp/hw-nm/x')
    expect(normalize('/tmp', 'darwin')).toBe('/private/tmp')
    // A directory that merely starts with "tmp" is not the alias on either platform.
    expect(normalize('/tmpfoo/x', 'darwin')).toBe('/tmpfoo/x')
  })

  describe('the store-root guard (what the janitor may delete) stays exactly as strict', () => {
    it.each([['linux', '/tmp'], ['darwin', '/private/tmp']] as const)('%s: only <root>/hw-nm/<64 hex>', (platform, root) => {
      expect(isToolchainStoreRoot(`${root}/hw-nm/${SHA}`, platform)).toBe(true)
      expect(isToolchainStoreRoot(`${root}/hw-nm/./${SHA}/`, platform)).toBe(true)
      expect(isToolchainStoreRoot(`${root}/hw-nm/${SHA}/node_modules`, platform)).toBe(false)
      expect(isToolchainStoreRoot(`${root}/hw-nm`, platform)).toBe(false)
      expect(isToolchainStoreRoot(`${root}/hw-nm/${'a'.repeat(63)}`, platform)).toBe(false)
      expect(isToolchainStoreRoot(`${root}/hw-nm/${'A'.repeat(64)}`, platform)).toBe(false)
      expect(isToolchainStoreRoot(`${root}/hw-nm/${'a'.repeat(65)}`, platform)).toBe(false)
      expect(isToolchainStoreRoot(`${root}/hw-nmx/${SHA}`, platform)).toBe(false)
      expect(isToolchainStoreRoot(`${root}/other/hw-nm/${SHA}`, platform)).toBe(false)
      expect(isToolchainStoreRoot('', platform)).toBe(false)
    })

    it.each([['linux', '/tmp'], ['darwin', '/private/tmp']] as const)('%s: a .. escape is not a store root', (platform, root) => {
      expect(isToolchainStoreRoot(`${root}/hw-nm/${SHA}/..`, platform)).toBe(false)
      expect(isToolchainStoreRoot(`${root}/hw-nm/../hw-nm/${SHA}/../..`, platform)).toBe(false)
      expect(isToolchainStoreRoot(`${root}/hw-nm/../hormesis-founder-177`, platform)).toBe(false)
      expect(isToolchainStoreRoot(`${root}/hw-nm/${SHA}/../${'b'.repeat(64)}/../..`, platform)).toBe(false)
      expect(isToolchainStoreRoot(`/etc/../${root.slice(1)}/hw-nm/${SHA}`, platform)).toBe(true) // resolves to a real store root
      expect(isToolchainStoreRoot(`${root}/x/../../etc/hw-nm/${SHA}`, platform)).toBe(false)
    })

    it('linux: the macOS spelling is not a store root, and nothing is aliased', () => {
      expect(isToolchainStoreRoot(`/private/tmp/hw-nm/${SHA}`, 'linux')).toBe(false)
    })

    it('darwin: /tmp is still the same store as /private/tmp', () => {
      expect(isToolchainStoreRoot(`/tmp/hw-nm/${SHA}`, 'darwin')).toBe(true)
    })

    it('linux: a bare /tmp/<sha> or a store outside the root is refused', () => {
      expect(isToolchainStoreRoot(`/tmp/${SHA}`, 'linux')).toBe(false)
      expect(isToolchainStoreRoot(`/var/tmp/hw-nm/${SHA}`, 'linux')).toBe(false)
      expect(isToolchainStoreRoot(`/home/user/hw-nm/${SHA}`, 'linux')).toBe(false)
    })
  })

  it('the candidate guards follow the platform root too', () => {
    expect(isInsideCandidate(LINUX_CANDIDATE, 'linux')).toBe(true)
    expect(isInsideCandidate(`${LINUX_CANDIDATE}/node_modules`, 'linux')).toBe(true)
    expect(isInsideCandidate('/tmp/hw-nm/../hormesis-founder-177-x/node_modules', 'linux')).toBe(true)
    expect(isInsideCandidate('/tmp/hormesis-founder-177-x/../hw-lane-1', 'linux')).toBe(false)
    expect(isInsideCandidate('/private/tmp/hormesis-founder-177-x', 'linux')).toBe(false)
    expect(isCandidateRoot(LINUX_CANDIDATE, 'linux')).toBe(true)
    expect(isCandidateRoot(`${LINUX_CANDIDATE}/src`, 'linux')).toBe(false)
    expect(isInsideCandidate(`/tmp/hw-nm/${SHA}/node_modules`, 'linux')).toBe(false)
  })
})
