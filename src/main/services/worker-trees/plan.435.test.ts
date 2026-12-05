import { describe, expect, it } from 'vitest'
import { isolationBriefLine, isolationWanted, planTree, projectDirName, sharedIsolation, slugOf, SHARED_WHY, type IsolationRequest, type RepoFacts } from './plan'

/** 435 S1: who gets a tree, where it goes, and why a pane shares the checkout instead (always said, never silent). */
const req = (over: Partial<IsolationRequest> = {}): IsolationRequest => ({ kind: 'claude', lead: false, sideRole: false, resume: false, spawnedByAgent: true, ...over })
const repo = (over: Partial<RepoFacts> = {}): RepoFacts => ({ main: '/u/proj', plain: true, headSha: 'a'.repeat(40), branch: 'main', branches: new Set(['main']), ...over })
const plan = (over: Partial<RepoFacts> = {}, extra: Partial<Parameters<typeof planTree>[0]> = {}) =>
  planTree({ repo: repo(over), base: '/ud', projectId: 'p1', label: 'Ava V.', pressure: 'ok', unique: 'AbC12345', ...extra })

describe('435 S1: isolationWanted', () => {
  it('an explicit isolate:true wins for any agent, a lead included', () => {
    expect(isolationWanted(req({ isolate: true }))).toEqual({ want: true })
    expect(isolationWanted(req({ isolate: true, lead: true }))).toEqual({ want: true })
    expect(isolationWanted(req({ isolate: true, spawnedByAgent: false, kind: 'codex' }))).toEqual({ want: true })
  })
  it('never a tree for a shell, a resumed conversation, or isolate:false', () => {
    expect(isolationWanted(req({ isolate: true, kind: 'shell' }))).toEqual({ want: false, reason: 'not-an-agent' })
    expect(isolationWanted(req({ isolate: true, resume: true }))).toEqual({ want: false, reason: 'resume' })
    expect(isolationWanted(req({ isolate: false, project: 'worktree' }))).toEqual({ want: false, reason: 'not-requested' })
  })
  it('the default: a worker an agent spawns, in a project whose setting is on', () => {
    expect(isolationWanted(req({ project: 'worktree' }))).toEqual({ want: true })
    expect(isolationWanted(req({ project: 'worktree', lead: true }))).toEqual({ want: false, reason: 'lead' })
    expect(isolationWanted(req({ project: 'worktree', sideRole: true }))).toEqual({ want: false, reason: 'side-role' })
    expect(isolationWanted(req({ project: 'worktree', spawnedByAgent: false }))).toEqual({ want: false, reason: 'not-requested' })
    expect(isolationWanted(req({ project: 'shared' }))).toEqual({ want: false, reason: 'project-off' })
  })
  it('S8: the default is ON: no project choice means a tree for a worker an agent spawns (marked as by default)', () => {
    expect(isolationWanted(req())).toEqual({ want: true, byDefault: true })
    // Everything the default never isolates stays shared.
    expect(isolationWanted(req({ lead: true }))).toEqual({ want: false, reason: 'lead' })
    expect(isolationWanted(req({ sideRole: true }))).toEqual({ want: false, reason: 'side-role' })
    expect(isolationWanted(req({ spawnedByAgent: false }))).toEqual({ want: false, reason: 'not-requested' })
    expect(isolationWanted(req({ customCommand: true }))).toEqual({ want: false, reason: 'custom-command' })
    expect(isolationWanted(req({ resume: true }))).toEqual({ want: false, reason: 'resume' })
  })
})

describe('435 S1: planTree', () => {
  it('a tree in the app folder (never inside the repository), on a new hw/ branch from the current branch', () => {
    expect(plan()).toEqual({ ok: true, tree: '/ud/worker-trees/p1/ava-v-abc12345', branch: 'hw/ava-v-abc12345', baseBranch: 'main', baseSha: 'a'.repeat(40), main: '/u/proj' })
    const p = plan()
    expect(p.ok && p.tree.startsWith('/u/proj')).toBe(false)
  })
  it('an existing branch is never reused: the next free name, then a refusal', () => {
    const one = plan({ branches: new Set(['main', 'hw/ava-v-abc12345']) })
    expect(one.ok && one.branch).toBe('hw/ava-v-abc12345-2')
    const all = new Set(['hw/ava-v-abc12345', ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `hw/ava-v-abc12345-${n}`)])
    expect(plan({ branches: all })).toMatchObject({ ok: false, reason: 'git-refused' })
  })
  it.each([
    ['not a repository', { main: null }, 'not-a-repo'],
    ['a bare repository or a submodule', { plain: false }, 'not-a-plain-repo'],
    ['no commit yet', { headSha: null }, 'no-commits'],
    ['a detached HEAD', { branch: null }, 'detached-head'],
  ] as const)('%s: the shared checkout', (_l, over, reason) => {
    expect(plan(over)).toEqual({ ok: false, reason })
  })
  it('the disk at pause: shared, said; at gc a tree is still made', () => {
    expect(plan({}, { pressure: 'pause' })).toEqual({ ok: false, reason: 'disk-low' })
    expect(plan({}, { pressure: 'gc' }).ok).toBe(true)
  })
  it('a named base branch is used instead of the current one', () => {
    expect(plan({}, { baseBranch: 'release' })).toMatchObject({ ok: true, baseBranch: 'release' })
  })
})

describe('435 S1: names and words', () => {
  it('slugs are lower-case ASCII, never empty, never too long', () => {
    expect(slugOf('Ava V.')).toBe('ava-v')
    expect(slugOf('Zoë Ü — Backend')).toBe('zoe-u-backend')
    expect(slugOf('!!!')).toBe('worker')
    expect(slugOf('x'.repeat(100)).length).toBeLessThanOrEqual(40)
  })
  it('a project without a usable id hashes its repository root', () => {
    expect(projectDirName('p1', '/u/proj')).toBe('p1')
    expect(projectDirName(null, '/u/proj')).toMatch(/^repo-[0-9a-f]{12}$/)
    expect(projectDirName('../../etc', '/u/proj')).toMatch(/^repo-/)
  })
  it('the brief names the tree and the branch; a fallback that was asked for is said with its reason', () => {
    const p = plan()
    if (!p.ok) throw new Error('planned')
    expect(isolationBriefLine({ mode: 'tree', ...p, at: 1 }, true)).toBe(`You work in your own git worktree ${p.tree} on branch ${p.branch} (from main at aaaaaaaaa). Commit there. Never edit the main checkout /u/proj.`)
    expect(isolationBriefLine(sharedIsolation('no-commits', 1), true)).toBe('You work in the shared checkout (shared: the repository has no commit to branch from yet). Take care: other agents and the human may edit the same files.')
    expect(isolationBriefLine(sharedIsolation('lead', 1), false)).toBeNull()
  })
  it('every reason has words', () => {
    for (const [k, v] of Object.entries(SHARED_WHY)) expect([k, v.startsWith('shared: ')]).toEqual([k, true])
  })
})
