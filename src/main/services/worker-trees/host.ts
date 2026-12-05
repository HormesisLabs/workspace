import { assertWorkDrive, captureWorkDrive, createdWorkDirectory, WorkDriveChanged } from '../work-volume/creation'
import { isSsdWorkPath, safeWorkPath } from '../work-volume/disk'
import { execFile } from 'child_process'
import { existsSync, mkdirSync } from 'fs'
import { dirname, join } from 'path'
import { locateRepo } from '../git-status'
import { isolationWanted, NOT_A_GIT_PROJECT, planTree, sharedIsolation, type IsolationRequest, type PaneIsolation, type RepoFacts } from './plan'
import type { DiskLevel } from './disk'
import { prepareTree, type PrepareInput, type TreeDeps } from './deps'
import { manifestDigest, sealTreeRecord, treeGeneration, type TreeRecord } from './sweep'

/**
 * 435 S1, the live side: read the repository with git, then `git worktree add -b <branch> <tree> <baseSha>`.
 * Never `--force`: a path or branch that exists is a refusal (shared, with git's words), never an overwrite. A failed add
 * leaves nothing behind that git does not own (git removes its own half-made tree; we only made the parent folders).
 */

export interface GitResult { ok: boolean; out: string; err: string }
export type GitRun = (cwd: string, args: string[], timeoutMs?: number) => Promise<GitResult>

export { GIT_REPO_SELECTION_ENV, gitEnv, gitHookArgs } from './git-env'
import { gitEnv, gitHookArgs } from './git-env'

export const gitRun: GitRun = (cwd, args, timeoutMs = 120_000) => new Promise((resolve) => {
  execFile('git', [...gitHookArgs(), ...args], { cwd, env: gitEnv(), timeout: timeoutMs, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }, (e, out, err) =>
    resolve({ ok: !e, out: String(out ?? ''), err: String(err ?? e ?? '') }))
})

/** 571: how long a spawn waits for origin. A slow network costs a stale base, never a slow pane. */
const FETCH_DEFAULT_MS = 5_000

/** The facts `planTree` needs, for the checkout `dir` is in. Null main when there is no repository. `spawn`: this is for
 *  a new worker: read origin too, and resolve the base a lead named. */
export async function repoFacts(dir: string, git: GitRun = gitRun, spawn?: { base?: string }): Promise<RepoFacts> {
  const none: RepoFacts = { main: null, plain: false, headSha: null, branch: null, branches: new Set(), defaultBranch: null, defaultSha: null }
  const loc = locateRepo(dir)
  if (!loc) return none
  // A linked worktree (the caller works in one): branch from its MAIN checkout's repository. A `.git` file that is not
  // a worktree's (a submodule) has no main checkout of its own.
  const main = loc.worktree ? (loc.commonDir && /[\\/]\.git$/.test(loc.commonDir) ? dirname(loc.commonDir) : null) : loc.gitDir === join(loc.root, '.git') ? loc.root : null
  if (!main) return { ...none, main: loc.root }
  const head = await git(main, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], 10_000)
  const branch = await git(main, ['symbolic-ref', '--short', '--quiet', 'HEAD'], 10_000)
  const refs = await git(main, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/'], 10_000)
  // 527: origin/HEAD names the default branch; a tree starts from its LOCAL branch (the one a lane merges into).
  const remoteHead = await git(main, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], 10_000)
  const named = remoteHead.ok ? /^refs\/remotes\/origin\/(.+)$/.exec(remoteHead.out.trim())?.[1] ?? null : null
  const local = named ? await git(main, ['rev-parse', '--verify', '--quiet', `refs/heads/${named}^{commit}`], 10_000) : null
  const localSha = local?.ok ? local.out.trim() || null : null
  // 571: a local default branch behind origin made every builder `git reset --hard origin/main`, and its lane's gate
  // compare against the stale commit. The fetch only moves the remote-tracking ref; a failed one leaves what we had.
  const fresher = spawn && named && localSha ? await originAhead(main, named, localSha, git) : null
  const defaultSha = fresher ?? localSha
  const namedBase = spawn?.base ? await resolveBase(main, spawn.base, git) : undefined
  return {
    main,
    plain: true,
    headSha: head.ok ? head.out.trim() || null : null,
    branch: branch.ok ? branch.out.trim() || null : null,
    branches: new Set(refs.ok ? refs.out.split('\n').map((s) => s.trim()).filter(Boolean) : []),
    defaultBranch: defaultSha ? (fresher ? `origin/${named}` : named) : null,
    defaultSha,
    ...(namedBase !== undefined ? { namedBaseSha: namedBase } : {}),
  }
}

/** origin's tip of the default branch, when it holds everything the local branch does and more. Diverged keeps local: the
 *  unpushed commits are the human's, and which side is fresher is not ours to guess. */
async function originAhead(main: string, name: string, localSha: string, git: GitRun): Promise<string | null> {
  const ref = `refs/remotes/origin/${name}`
  await git(main, ['fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${name}:${ref}`], FETCH_DEFAULT_MS)
  const remote = await git(main, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], 10_000)
  const sha = remote.ok ? remote.out.trim() : ''
  if (!sha || sha === localSha) return null
  return (await git(main, ['merge-base', '--is-ancestor', localSha, sha], 10_000)).ok ? sha : null
}

/** A base a lead named: a local branch, else a remote-tracking one. Null when it does not exist. */
async function resolveBase(main: string, base: string, git: GitRun): Promise<string | null> {
  for (const ref of [`refs/heads/${base}`, `refs/remotes/${base}`]) {
    const r = await git(main, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], 10_000)
    if (r.ok && r.out.trim()) return r.out.trim()
  }
  return null
}

export interface WorkerTreeInput extends IsolationRequest {
  root?: string
  resolveRoot?: () => Promise<{ root: string; warning?: string }>
  fallbackRoot?: (reason: string) => { root: string; warning: string }
  volumeNote?: string
  /** The checkout the pane would start in (the project folder, or the caller's cwd). */
  cwd: string
  projectId: string | null
  label: string
  unique: string
  /** `<userData>`. */
  base: string
  /** 571: the branch a lead named for this worker to start from (`openClaudePane({ base })`). */
  baseBranch?: string
  /** r2 (F1): the disk level for the tree's destination, read NOW (`disk.ts` `diskPressureAt`), never a cached report.
   *  Asked only once a tree is wanted and planned, before any folder or branch is made. */
  pressure: (destination: string) => DiskLevel | Promise<DiskLevel>
  now?: () => number
  git?: GitRun
  log?: { info(msg: string): void; warn(msg: string): void }
  /** S2's dependency step (tests replace it). */
  prepare?: (i: PrepareInput) => Promise<TreeDeps>
}

export interface WorkerTreeOutcome {
  /** Where the pane starts: the tree, or the checkout it would have started in. */
  cwd: string
  isolation: PaneIsolation | null
  /** The isolation was asked for (explicitly or by the default rule), so a fallback is said in the brief. */
  asked: boolean
}

/** Decide, and make the tree when one is wanted. Never throws: any failure is a shared pane with its reason. */
export async function workerTree(input: WorkerTreeInput): Promise<WorkerTreeOutcome> {
  const now = input.now ?? Date.now
  const git = input.git ?? gitRun
  const wanted = isolationWanted(input)
  // Not asked: nothing is recorded, as before 435, unless the caller said `isolate: false` (recorded, so the card can say why).
  if (!wanted.want) return { cwd: input.cwd, isolation: input.isolate === false ? sharedIsolation(wanted.reason, now()) : null, asked: false }
  try {
    const volume = await input.resolveRoot?.()
    if (volume) input = { ...input, root: volume.root, volumeNote: volume.warning }
    const drive = input.root ? captureWorkDrive(input.root) : null
    const repo = await repoFacts(input.cwd, git, { base: input.baseBranch })
    const planned = planTree({ repo, base: input.base, root: input.root, projectId: input.projectId, label: input.label, pressure: 'ok', unique: input.unique, baseBranch: input.baseBranch })
    // S8: on by default, but a project that is not a git repository has nothing to isolate: shared, unsaid, as before.
    if (!planned.ok && wanted.byDefault && NOT_A_GIT_PROJECT.has(planned.reason)) return { cwd: input.cwd, isolation: null, asked: false }
    if (!planned.ok) return { cwd: input.cwd, isolation: sharedIsolation(planned.reason, now(), planned.detail), asked: true }
    // r2 (F1): the destination volume's free space, read now; at pause nothing is made (no folder, no branch).
    const level = await input.pressure(dirname(planned.tree))
    assertWorkDrive(drive, planned.tree)
    const plan = level === 'pause' ? planTree({ repo, base: input.base, root: input.root, projectId: input.projectId, label: input.label, pressure: 'pause', baseBranch: input.baseBranch, unique: input.unique }) : planned
    if (!plan.ok) return { cwd: input.cwd, isolation: sharedIsolation(plan.reason, now(), plan.detail), asked: true }
    if (existsSync(plan.tree)) return { cwd: input.cwd, isolation: sharedIsolation('git-refused', now(), `${plan.tree} already exists`), asked: true }
    if (isSsdWorkPath(plan.tree) && !safeWorkPath(plan.tree)) throw new WorkDriveChanged()
    try { mkdirSync(dirname(plan.tree), { recursive: true }) }
    catch (error) { assertWorkDrive(drive, dirname(plan.tree)); throw error }
    assertWorkDrive(drive, dirname(plan.tree))
    const add = await git(plan.main, ['worktree', 'add', '-b', plan.branch, plan.tree, plan.baseSha])
    assertWorkDrive(drive, plan.tree)
    if (!add.ok) {
      input.log?.warn(`worker tree refused for ${input.label}: ${add.err.trim().slice(0, 300)}`)
      return { cwd: input.cwd, isolation: sharedIsolation('git-refused', now(), add.err.trim()), asked: true }
    }
    const made = drive ? createdWorkDirectory(drive, plan.tree) : undefined
    input.log?.info(`worker tree ${plan.tree} on ${plan.branch} from ${plan.baseBranch}@${plan.baseSha.slice(0, 9)} for ${input.label}`)
    // S3: the record the sweep reads, beside the tree (the pane may be closed long before the tree goes). r2: sealed
    // with this install's key, so only a record Workspace wrote can ever make a tree eligible for the human's removal.
    // r3 (F3): the seal is bound to this tree's generation (its folder, gitdir and branch reflog), read right after the add.
    const gen = treeGeneration(plan.tree, plan.branch)
    const record: TreeRecord = { tree: plan.tree, branch: plan.branch, baseBranch: plan.baseBranch, baseSha: plan.baseSha, main: plan.main, createdAt: now(), label: input.label, owned: [], ...(gen ? { gen } : {}) }
    try {
      sealTreeRecord(input.base, record)
    } catch (e) {
      input.log?.warn(`worker tree ${plan.tree}: its record could not be written (${e instanceof Error ? e.message : String(e)}); it is listed, never offered for removal`)
    }
    // S2: node_modules (fixed path, equal lockfile) and the "lacks" line; never fails the tree (each problem is a note).
    const deps = await (input.prepare ?? prepareTree)({ main: plan.main, tree: plan.tree, git, pressure: () => input.pressure(plan.tree) })
      .catch((e: unknown): TreeDeps => ({ cloned: [], copied: [], lacks: [], lacksMore: 0, setup: null, notes: [`The tree's dependencies could not be prepared (${e instanceof Error ? e.message : String(e)}).`] }))
    assertWorkDrive(drive, plan.tree, made)
    if (input.volumeNote) deps.notes.push(input.volumeNote)
    if (deps.cloned.length || deps.copied.length) input.log?.info(`worker tree ${plan.tree}: cloned ${deps.cloned.join(', ') || 'nothing'}, copied ${deps.copied.join(', ') || 'nothing'}`)
    // r2: Workspace's own ignored paths in the tree. r3 (F1): with the manifest of each, taken now, before the worker's
    // PTY starts; a tree whose node_modules no longer matches it is never offered for removal.
    if (deps.cloned.length) {
      const ownedDigest: Record<string, string> = {}
      for (const o of deps.cloned) { const d = await manifestDigest(join(plan.tree, o)); if (d) ownedDigest[o] = d }
      try { sealTreeRecord(input.base, { ...record, owned: [...deps.cloned], ownedDigest }) } catch (e) { input.log?.warn(`worker tree ${plan.tree}: its record could not be resealed (${e instanceof Error ? e.message : String(e)})`) }
    }
    assertWorkDrive(drive, plan.tree, made)
    return { cwd: plan.tree, isolation: { mode: 'tree', tree: plan.tree, branch: plan.branch, baseBranch: plan.baseBranch, baseSha: plan.baseSha, main: plan.main, at: now(), deps }, asked: true }
  } catch (err) {
    if (err instanceof WorkDriveChanged && input.fallbackRoot) {
      const fallback = input.fallbackRoot(err.message)
      // Never force-remove an unverified/dirty tree or drop its branch. Retry with a distinct branch.
      input.log?.warn(`${err.message}; unverified SSD work retained`)
      return workerTree({ ...input, root: fallback.root, volumeNote: fallback.warning,
        resolveRoot: undefined, fallbackRoot: undefined, unique: input.unique + '-internal' })
    }
    return { cwd: input.cwd, isolation: sharedIsolation('git-refused', now(), err instanceof Error ? err.message : String(err)), asked: true }
  }
}
