import { describe, expect, it } from 'vitest'
import {
  admitLaneCommand, classifyEntries, isInsideCandidate, isToolchainStoreRoot, laneCopyTarget, laneSlug,
  planLaneCopy, storeLinkFor, type LaneCopyRequest,
} from './plan'

/**
 * The lane-copy planner (BRIEF-janitor.md item 1). The rules under test are
 * the ones the founder's 97 % disk and the agent's release train bought:
 * `node_modules` never comes out of a candidate, a build lane never shares the
 * store, and a copy takes source and configs rather than a whole tree.
 */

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
  base: CANDIDATE, lane: 'janitor', laneClass: 'test', entries: ENTRIES, lockfileSha: SHA, at: Date.parse('2026-09-20T18:14:30Z'), ...over,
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
    expect(laneCopyTarget('janitor', Date.parse('2026-09-20T18:14:30'))).toBe('/private/tmp/hw-janitor-181430')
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
    expect(isInsideCandidate(plan.nodeModules.mode === 'store' ? plan.nodeModules.link : '')).toBe(false)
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
    expect(isInsideCandidate(CANDIDATE)).toBe(true)
    expect(isInsideCandidate(`${CANDIDATE}/node_modules/node-pty/build/Release/pty.node`)).toBe(true)
    expect(isInsideCandidate('/private/tmp/hw-janitor-181430/node_modules')).toBe(false)
    expect(isInsideCandidate(storeLinkFor(SHA))).toBe(false)
    expect(isToolchainStoreRoot(`/private/tmp/hw-nm/${SHA}`)).toBe(true)
    expect(isToolchainStoreRoot(`/private/tmp/hw-nm/${SHA}/node_modules`)).toBe(false)
    expect(isToolchainStoreRoot('/private/tmp/hw-nm')).toBe(false)
    expect(isToolchainStoreRoot('/private/tmp/hw-nm/../hormesis-founder-177')).toBe(false)
  })

  /**
   * r2, the agent's note 1: r1 normalised trailing slashes only, so a `..`
   * segment walked straight out of both guards, and the `/tmp` spelling of the
   * same tree read as "outside". Unreachable through today's callers — the
   * store link is built from a `^[0-9a-f]{64}$` sha — but it is the same class
   * as the §3 bug, so both guards now resolve before they compare.
   */
  it('resolves .. segments and the /tmp spelling before it decides', () => {
    expect(isInsideCandidate('/tmp/hormesis-founder-177-x2n7nyb7')).toBe(true)
    expect(isInsideCandidate('/tmp/hormesis-founder-177-x2n7nyb7/node_modules')).toBe(true)
    expect(isInsideCandidate('/private/tmp/hw-nm/../hormesis-founder-177-x/node_modules')).toBe(true)
    expect(isInsideCandidate('/private/tmp/./hormesis-founder-177-x/')).toBe(true)
    // …and still says no to what really is outside.
    expect(isInsideCandidate('/private/tmp/hormesis-founder-177-x/../hw-lane-1')).toBe(false)
    expect(isInsideCandidate('/private/tmp/hw-nm')).toBe(false)
    // A store root reached through `..` is not a store root.
    expect(isToolchainStoreRoot(`/private/tmp/hw-nm/${SHA}/..`)).toBe(false)
    expect(isToolchainStoreRoot(`/tmp/hw-nm/${SHA}`)).toBe(true)
    expect(isToolchainStoreRoot(`/private/tmp/hw-nm/./${SHA}/`)).toBe(true)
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
