import { describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { trackTempDir } from '../../test-support/temp-dirs'
import { gitRun } from '../worker-trees/host'
import { newLane } from './machine'
import { findShipped, keepLaneWork, laneWorkFacts, releaseName, shippableDiff, workLossText } from './ship-proof'
import type { LaneRecord } from './schema'

/** 482 items 1–2 on real git: a lane closes only on PROOF that its passed work is in a shipped release commit (its
 *  commit, or the same files and content), and a close or drop never loses unreleased commits or uncommitted changes. */
const root = trackTempDir(realpathSync(mkdtempSync(join(tmpdir(), 'hw-482-ship-'))))
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', env: hermeticEnv(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' }) }).trim()
let n = 0
const T0 = Date.parse('2026-10-20T00:00:00Z')
const scratch = join(root, 'scratch')

/** main with one file; a lane branch `hw/w` in its own worktree that changes it and adds lane evidence under tmp/. */
function rig() {
  const repo = join(root, `repo${n++}`)
  mkdirSync(repo, { recursive: true })
  g(repo, 'init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'a.ts'), 'export const a = 1\n// keep\n'); writeFileSync(join(repo, 'b.ts'), 'export const b = 1\n')
  g(repo, 'add', '.'); g(repo, 'commit', '-q', '-m', 'init')
  const tree = `${repo}-wt`
  g(repo, 'worktree', 'add', '-q', '-b', 'hw/w', tree)
  writeFileSync(join(tree, 'a.ts'), 'export const a = 2\n// keep\n')
  mkdirSync(join(tree, 'tmp', 'next', 'lane'), { recursive: true }); writeFileSync(join(tree, 'tmp', 'next', 'lane', 'DELIVERY.md'), 'evidence\n')
  g(tree, 'add', '.'); g(tree, 'commit', '-q', '-m', 'lane: a = 2')
  const head = g(tree, 'rev-parse', 'HEAD')
  return { repo, tree, head }
}

function lane(r: { repo: string; head: string }, over: Partial<LaneRecord> = {}): LaneRecord {
  const l = newLane({ id: '482/t', title: 't', project: 'p', release: null, owner: { paneId: 'o', sessionId: null }, reviewer: { paneId: 'v', sessionId: null }, integrator: null, base: r.repo, baseSha: null, brief: '/B.md', gate: '' }, T0)
  return { ...l, state: 'passed', artifacts: { ...l.artifacts, sha: r.head, branch: { name: 'hw/w', head: r.head, main: r.repo, baseBranch: 'main' } }, ...over }
}

const proof = (r: { repo: string; head: string }) => findShipped({ git: gitRun, repo: r.repo, baseRef: 'refs/heads/main', head: r.head, since: T0, scratch })
const facts = (l: LaneRecord, r: { repo: string; head: string }) => laneWorkFacts(l, { git: gitRun, repoOf: async () => r.repo, shipped: () => proof(r) })

describe('482 item 1: close on ship, with proof', () => {
  it('the exact commit: a merge of the passed commit into main is proof (how: commit)', async () => {
    const r = rig()
    g(r.repo, 'merge', '-q', '--no-ff', '-m', 'Merge hw/w', 'hw/w')
    const p = await proof(r)
    expect(p).toMatchObject({ how: 'commit', release: null, sha: g(r.repo, 'rev-parse', 'HEAD') })
  })

  it('the same content: a founder release commit carrying the same files and content (its evidence left out) is proof', async () => {
    const r = rig()
    writeFileSync(join(r.repo, 'a.ts'), 'export const a = 2\n// keep\n'); writeFileSync(join(r.repo, 'c.ts'), 'another lane\n')
    g(r.repo, 'add', '.'); g(r.repo, 'commit', '-q', '-m', 'release: release999 (alpha) — two lanes')
    expect(await proof(r)).toMatchObject({ how: 'same-content', release: 'release999', sha: g(r.repo, 'rev-parse', 'HEAD') })
  })

  it('not found stays open: a release that changed the same lines differently, or an ordinary commit, is no proof', async () => {
    const r = rig()
    writeFileSync(join(r.repo, 'a.ts'), 'export const a = 3\n// keep\n')
    g(r.repo, 'add', '.'); g(r.repo, 'commit', '-q', '-m', 'release: release998 — a different edit')
    expect(await proof(r)).toBeNull()
    const s = rig()
    writeFileSync(join(s.repo, 'a.ts'), 'export const a = 2\n// keep\n')
    g(s.repo, 'add', '.'); g(s.repo, 'commit', '-q', '-m', 'wip: not a release and not a merge')
    expect(await proof(s), 'an ordinary commit on main is not a shipped release').toBeNull()
  })

  it('a release whose PARENT already had the content is not the release that shipped it; the first one is', async () => {
    const r = rig()
    writeFileSync(join(r.repo, 'a.ts'), 'export const a = 2\n// keep\n')
    g(r.repo, 'add', '.'); g(r.repo, 'commit', '-q', '-m', 'release: release900')
    const first = g(r.repo, 'rev-parse', 'HEAD')
    writeFileSync(join(r.repo, 'a.ts'), 'export const a = 2\n// keep\n// later\n')
    g(r.repo, 'add', '.'); g(r.repo, 'commit', '-q', '-m', 'release: release901')
    expect(await proof(r)).toMatchObject({ release: 'release900', sha: first })
  })

  it('names and evidence: release names come from the subject; tmp/ evidence blocks are dropped from the diff', () => {
    expect(releaseName('release: release322 (alpha RC34) — archiving')).toBe('release322')
    expect(releaseName('Merge branch x')).toBeNull()
    const diff = 'diff --git a/tmp/x/D.md b/tmp/x/D.md\n+e\ndiff --git a/src/a.ts b/src/a.ts\n+a\n'
    expect(shippableDiff(diff)).toBe('diff --git a/src/a.ts b/src/a.ts\n+a\n')
  })
})

describe('482 item 2: nothing done is lost', () => {
  it('unreleased commits and uncommitted changes are listed, and say so in words', async () => {
    const r = rig()
    writeFileSync(join(r.tree, 'b.ts'), 'export const b = 2\n'); writeFileSync(join(r.tree, 'new.ts'), 'untracked\n')
    const f = await facts(lane(r), r)
    expect(f).toMatchObject({ repo: r.repo, branch: 'hw/w', tip: r.head, baseRef: 'refs/heads/main', tree: realpathSync(r.tree) })
    expect(f.unreleased.map((c) => c.subject)).toEqual(['lane: a = 2'])
    expect(f.uncommitted.map((l) => l.trim()).sort()).toEqual(['?? new.ts', 'M b.ts'])
    expect(workLossText(f)).toMatch(/^1 unreleased commit on hw\/w \(.{9} lane: a = 2\) and 2 uncommitted changes in /)
  })

  it('a passed commit whose content shipped is released; a commit made after it still is not', async () => {
    const r = rig()
    writeFileSync(join(r.repo, 'a.ts'), 'export const a = 2\n// keep\n')
    g(r.repo, 'add', '.'); g(r.repo, 'commit', '-q', '-m', 'release: release997')
    expect(workLossText(await facts(lane(r), r)), 'shipped by content: nothing to lose').toBeNull()
    writeFileSync(join(r.tree, 'b.ts'), 'export const b = 9\n'); g(r.tree, 'commit', '-qam', 'after the pass')
    const f = await facts(lane(r), r)
    expect(f.unreleased.map((c) => c.subject)).toEqual(['after the pass'])
  })

  it('a lane with no branch or no repository has nothing to check', async () => {
    const r = rig()
    const patchLane = { ...lane(r), artifacts: { ...lane(r).artifacts, branch: null } }
    expect(await laneWorkFacts(patchLane, { git: gitRun, repoOf: async () => null })).toMatchObject({ repo: null, unreleased: [], uncommitted: [] })
  })

  it('keepWork pins the tip and the uncommitted changes and bundles them; the worktree and its index are untouched', async () => {
    const r = rig()
    writeFileSync(join(r.tree, 'b.ts'), 'export const b = 2\n'); writeFileSync(join(r.tree, 'new.ts'), 'untracked\n')
    const before = g(r.tree, 'status', '--porcelain')
    const f = await facts(lane(r), r)
    const kept = await keepLaneWork(lane(r), f, { git: gitRun, bundleDir: join(root, 'kept'), now: T0, scratch })
    expect(kept.ok).toBe(true)
    if (!kept.ok) return
    expect(kept.kept).toMatchObject({ branch: 'hw/w', head: r.head, commits: 1, uncommitted: 2 })
    expect(g(r.tree, 'status', '--porcelain'), 'the tree is exactly as it was').toBe(before)
    expect(g(r.repo, 'rev-parse', 'refs/hw-kept/482__t/head')).toBe(r.head)
    expect(g(r.repo, 'show', `${kept.kept.wip}:new.ts`)).toBe('untracked')
    expect(g(r.repo, 'show', `${kept.kept.wip}:b.ts`)).toBe('export const b = 2')
    expect(existsSync(kept.kept.bundle!)).toBe(true)
    // The bundle restores the work into a fresh clone of main.
    const restore = join(root, `restore${n++}`)
    g(root, 'clone', '-q', '-b', 'main', r.repo, restore)
    g(restore, 'fetch', '-q', kept.kept.bundle!, 'refs/hw-kept/482__t/wip:refs/heads/restored')
    expect(readFileSync(join(restore, '.git', 'HEAD'), 'utf8')).toMatch(/main/)
    expect(g(restore, 'show', 'restored:new.ts')).toBe('untracked')
  })
})

describe('482 ruling 1: evidence copied, never overwritten', () => {
  it('copies uncommitted tmp/ files into the main checkout; same bytes count as there; different bytes refuse everything', async () => {
    const { copyEvidence, evidenceOnly } = await import('./ship-proof')
    const r = rig()
    mkdirSync(join(r.tree, 'tmp', 'next', 'lane'), { recursive: true })
    writeFileSync(join(r.tree, 'tmp', 'next', 'lane', 'after.png'), 'png'); writeFileSync(join(r.tree, 'tmp', 'next', 'lane', 'NOTES.md'), 'n\n')
    const f = await laneWorkFacts(lane(r), { git: gitRun, repoOf: async () => r.repo })
    expect(evidenceOnly({ ...f, unreleased: [] })).toBe(true)
    expect(evidenceOnly({ ...f, unreleased: [], uncommitted: [...f.uncommitted, ' M a.ts'] })).toBe(false)
    mkdirSync(join(r.repo, 'tmp', 'next', 'lane'), { recursive: true })
    writeFileSync(join(r.repo, 'tmp', 'next', 'lane', 'NOTES.md'), 'n\n')
    expect(copyEvidence(f)).toMatchObject({ ok: true, copied: 1, same: 1, to: join(realpathSync(r.repo), 'tmp/next/lane') })
    expect(readFileSync(join(r.repo, 'tmp', 'next', 'lane', 'after.png'), 'utf8')).toBe('png')
    writeFileSync(join(r.tree, 'tmp', 'next', 'lane', 'after.png'), 'changed')
    expect(copyEvidence(f)).toMatchObject({ ok: false, conflicts: ['tmp/next/lane/after.png'] })
    expect(readFileSync(join(r.repo, 'tmp', 'next', 'lane', 'after.png'), 'utf8'), 'never overwritten').toBe('png')
  })
})
