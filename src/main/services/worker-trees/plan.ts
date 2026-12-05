import { createHash } from 'crypto'
import { join } from 'path'

/**
 * 435 S1: a worker's own git worktree, on its own branch (tmp/next191/435-isolated-workers/PLAN.md §1).
 *
 * Pure. Two questions, answered in order:
 *   1. `isolationWanted`: should THIS spawn get a tree at all? An explicit `isolate` wins; otherwise only a worker an
 *      agent spawns, in a project whose setting is on (S8: on unless the human turned it off for the project). Leads, side roles (a Codex pair, an inspector) and resumed
 *      conversations stay where they are: they coordinate or continue, they do not edit a lane of their own.
 *   2. `planTree`: given the repository's facts, where the tree goes and on which branch, or why it falls back to the
 *      shared checkout. Every fallback has a reason the card and the brief say in words (`SHARED_WHY`): never a silent
 *      shared pane that looks isolated.
 *
 * Trees live in the app's folder, never inside the repository (S0, MEASURE.md: vitest collects a tree nested at
 * `<repo>/.hormesis/trees/`, and Claude's trust follows the repository wherever the tree is).
 */

import { SHARED_WHY, type PaneIsolationRecord, type SharedReason, type TreeDepsRecord } from '../../../shared/pane-isolation'

export { SHARED_WHY, type SharedReason }

export type ProjectIsolation = 'worktree' | 'shared'

export interface IsolationRequest {
  /** The caller's explicit choice (`openClaudePane({ isolate })`); undefined = the default rule. */
  isolate?: boolean
  kind: string
  lead: boolean
  sideRole: boolean
  resume: boolean
  /** The pane is spawned by another agent pane (the worker case), not by the human. */
  spawnedByAgent: boolean
  /** r2 (F3): the pane starts with a custom command, which carries its own prompt: no first brief can tell it where it
   *  works, so the default rule never isolates it (the route refuses an explicit `isolate: true` with one). */
  customCommand?: boolean
  /** 516 D: the sidebar group it is filed under (`openClaudePane({ group })`). A non-code group stays shared by default. */
  group?: string | null
  /** The project's setting (S8: settings `workerTrees.projects`). Undefined = no choice made: S8 turns the default ON
   *  (the founder's pick, 435-defaults), now that dependencies (S2), cleanup (S3) and the merge path (S4/S5) exist. */
  project?: ProjectIsolation
}

/** `byDefault`: wanted only by the default rule (no explicit `isolate`, no project choice). A project that cannot have a
 *  tree because it is not a git repository then stays quietly shared (host.ts): there is nothing to isolate. */
export type Wanted = { want: true; byDefault?: boolean } | { want: false; reason: SharedReason }

/** 516 D: sidebar groups whose workers write notes, not code. */
export const NON_CODE_GROUPS: ReadonlySet<string> = new Set(['marketing', 'research', 'docs', 'ops', 'design'])

export function isolationWanted(r: IsolationRequest): Wanted {
  if (r.kind !== 'claude' && r.kind !== 'codex') return { want: false, reason: 'not-an-agent' }
  if (r.resume) return { want: false, reason: 'resume' }
  if (r.isolate === false) return { want: false, reason: 'not-requested' }
  if (r.isolate === true) return { want: true }
  if (r.customCommand) return { want: false, reason: 'custom-command' }
  if (r.lead) return { want: false, reason: 'lead' }
  if (r.sideRole) return { want: false, reason: 'side-role' }
  if (!r.spawnedByAgent) return { want: false, reason: 'not-requested' }
  // 516 D: their work is the project's notes (tmp/, .claude, skills), which a tree lacks and 435 S2 r3 never copies in;
  // a note written in a tree is one nobody else reads. Before the project switch: it is a code isolation switch.
  if (r.group && NON_CODE_GROUPS.has(r.group.toLowerCase())) return { want: false, reason: 'non-code-group' }
  if (r.project === 'shared') return { want: false, reason: 'project-off' }
  if (r.project === 'worktree') return { want: true }
  return { want: true, byDefault: true }
}

/** S8: the reasons a project cannot have a tree at all (not a git repository, no own checkout, nothing committed). With
 *  the default rule they are no fallback worth saying: the pane is shared as it always was. */
export const NOT_A_GIT_PROJECT: ReadonlySet<SharedReason> = new Set<SharedReason>(['not-a-repo', 'not-a-plain-repo', 'no-commits'])

/** The repository as git reports it for the project's checkout (host.ts gathers it). */
export interface RepoFacts {
  /** The main checkout's root (for a linked worktree: its main checkout), or null when there is no repository. */
  main: string | null
  /** False for a bare repository's worktree or a submodule: there is no main checkout of their own to branch from. */
  plain: boolean
  /** HEAD's commit, or null when the repository has no commit yet. */
  headSha: string | null
  /** The main checkout's branch, or null on a detached HEAD. */
  branch: string | null
  /** Branch names that already exist (so the new one never collides). */
  branches: ReadonlySet<string>
  /** 527: the project's default branch (origin/HEAD's name) when it exists as a LOCAL branch, and its commit. */
  defaultBranch?: string | null
  defaultSha?: string | null
  /** 571: the commit of the base a lead named; null when it does not exist. */
  namedBaseSha?: string | null
}

export interface TreeRequest {
  root?: string
  repo: RepoFacts
  /** `<userData>` of the app; trees go under `<userData>/worker-trees/`. */
  base: string
  /** The project's id; the repository root hashes in when there is none. */
  projectId: string | null
  /** A name to read in the branch and folder ("the agent", "backend"). */
  label: string
  /** scratch-gc's disk level. */
  pressure: 'ok' | 'gc' | 'pause'
  /** A short unique suffix (the host passes part of the new pane id). */
  unique: string
  /** 571: the base a lead named (`repo.namedBaseSha` is its commit), instead of the default branch. */
  baseBranch?: string
}

export type TreePlan =
  | { ok: true; tree: string; branch: string; baseBranch: string; baseSha: string; main: string }
  | { ok: false; reason: SharedReason; detail?: string }

export const WORKER_TREES_DIR = 'worker-trees'
export const BRANCH_PREFIX = 'hw/'
const MAX_SLUG = 40

/** Lower-case words joined by dashes, ASCII only, never empty. */
export function slugOf(label: string): string {
  const s = label
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG)
    .replace(/-+$/g, '')
  return s || 'worker'
}

/** A folder name for the project, stable and filesystem-safe. */
export function projectDirName(projectId: string | null, main: string): string {
  if (projectId && /^[A-Za-z0-9_-]{1,64}$/.test(projectId)) return projectId
  return 'repo-' + createHash('sha256').update(main).digest('hex').slice(0, 12)
}

export function planTree(r: TreeRequest): TreePlan {
  const { repo } = r
  if (!repo.main) return { ok: false, reason: 'not-a-repo' }
  if (!repo.plain) return { ok: false, reason: 'not-a-plain-repo' }
  if (!repo.headSha) return { ok: false, reason: 'no-commits' }
  // 527: from the default branch when the repository has one, never whatever the main checkout has checked out
  // (BirdBite's lanes merged into docs/master-plan-v33 and failed on its conflicts); else the checkout's branch at HEAD.
  const fromDefault = !r.baseBranch && !!repo.defaultBranch && !!repo.defaultSha
  const baseBranch = r.baseBranch ?? (fromDefault ? repo.defaultBranch! : repo.branch)
  if (!baseBranch) return { ok: false, reason: 'detached-head' }
  if (r.baseBranch && repo.namedBaseSha === null) return { ok: false, reason: 'git-refused', detail: `base ${r.baseBranch} does not exist` }
  if (r.pressure === 'pause') return { ok: false, reason: 'disk-low' }
  const unique = r.unique.replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toLowerCase() || 'x'
  const slug = `${slugOf(r.label)}-${unique}`
  let branch = `${BRANCH_PREFIX}${slug}`
  for (let n = 2; repo.branches.has(branch); n++) {
    if (n > 9) return { ok: false, reason: 'git-refused', detail: `branch ${BRANCH_PREFIX}${slug} and its variants exist` }
    branch = `${BRANCH_PREFIX}${slug}-${n}`
  }
  const tree = join(r.root ?? join(r.base, WORKER_TREES_DIR), projectDirName(r.projectId, repo.main), branch.slice(BRANCH_PREFIX.length))
  return { ok: true, tree, branch, baseBranch, baseSha: r.baseBranch && repo.namedBaseSha ? repo.namedBaseSha : fromDefault ? repo.defaultSha! : repo.headSha, main: repo.main }
}

/** What the pane records (LeafNode.isolation) and the spawn answers. */
export type PaneIsolation = PaneIsolationRecord

export const sharedIsolation = (reason: SharedReason, at: number, detail?: string): PaneIsolation =>
  ({ mode: 'shared', reason, why: SHARED_WHY[reason], ...(detail ? { detail: detail.slice(0, 300) } : {}), at })

/** S2: the brief's dependency sentence, or null when there is nothing to say. */
export function depsBriefLine(d: TreeDepsRecord): string | null {
  const parts: string[] = []
  if (d.cloned.length) parts.push(`Workspace cloned ${d.cloned.join(', ')} from the main checkout (your own copy).`)
  if (d.copied.length) parts.push(`Copied in as the project asks: ${d.copied.join(', ')}.`)
  if (d.lacks.length) parts.push(`This tree lacks: ${d.lacks.join(', ')}${d.lacksMore ? ` and ${d.lacksMore} more` : ''} (ignored files the main checkout has; ask your lead before copying any).`)
  if (d.setup) parts.push(`Before anything else, run this project's setup for a new tree: ${d.setup}`)
  for (const n of d.notes) parts.push(n)
  return parts.length ? parts.join(' ') : null
}

/** The brief's first line for a pane that got a tree, or that asked for one and fell back (said, never silent). */
export function isolationBriefLine(iso: PaneIsolation, asked: boolean): string | null {
  if (iso.mode === 'tree') {
    const deps = iso.deps ? depsBriefLine(iso.deps) : null
    return `You work in your own git worktree ${iso.tree} on branch ${iso.branch} (from ${iso.baseBranch} at ${iso.baseSha.slice(0, 9)}). Commit there. Never edit the main checkout ${iso.main}.${deps ? ` ${deps}` : ''}`
  }
  if (!asked) return null
  return `You work in the shared checkout (${iso.why}${iso.detail ? `: ${iso.detail}` : ''}). Take care: other agents and the human may edit the same files.`
}
