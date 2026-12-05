import { randomBytes } from 'crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { basename, dirname, join, resolve, sep } from 'path'
import { laneBaseRef, type LaneBranch, type LaneRecord } from './schema'
import type { GitRun } from '../worker-trees/host'
import { moveTreeToTrash } from '../worker-trees/sweep'
import type { PaneIsolationRecord } from '../../../shared/pane-isolation'

/**
 * 435 S4: lanes delivered as a BRANCH (PLAN.md §2). An isolated worker commits on its own branch; `lanes.deliver({ id,
 * branch, report })` pins the branch's HEAD commit, and the lane's gate is the MERGE CHECK against the base branch's
 * CURRENT tip, in a temporary integration worktree of Workspace's own (never the human's checkout, never the worker's
 * tree):
 *   - it does not merge (a conflict, or git refusing): `branch does not merge on <base> at <tip>: conflicts in …`, which
 *     the machine reads as a rebase (APPLY_FAILURE): back to the owner with the files, no review round spent;
 *   - it merges: the lane's gate command (if any) runs on the MERGED tree, with node_modules cloned like a worker tree's;
 *     the reviewer is briefed with the result and the diff command.
 * The integration tree is Workspace's scratch: r4 (ruling 1) it goes only right after a final proof that it is still
 * exactly the merge (that path only, guarded to the integration root), and r7 it goes to the Trash, never deleted;
 * anything else keeps it, said and listed for the suggest-only cleanup. A red gate's stays for the reviewer until the
 * lane's next check.
 * r2 (Quill Z.'s REJECT (4); the agent's rulings):
 *   - cleanup never acts through a path: the tree's realpath, its dev/inode and its gitdir's dev/inode are recorded at
 *     creation, with the merge Workspace started. Before every git call inside it, and before an abort or a remove,
 *     they are checked again (a symlink is refused), and an abort needs MERGE_HEAD in that gitdir to be our merge.
 *     Otherwise the tree is kept and the result says "integration tree changed; kept";
 *   - the tree starts clean and proven: HEAD is the base sha read before `worktree add`, with no tracked change; after
 *     the merge its tree is the expected merge result (`merge-tree --write-tree` of the same two commits), with no
 *     tracked change on top, before the gate and again right after it. Ignored files (the prepared dependencies) are
 *     allowed; anything else fails closed with the reason;
 *   - no shell command is generated: the summary says in words what to compare (branch, short sha, base branch).
 */

export interface ResolveInput {
  /** The lane's base: for a branch lane, any folder of the repository (its main checkout or a tree of it). */
  laneBase: string
  branch: string
  /** The owner pane's isolation record (its tree, branch and base branch), when it has one. */
  ownerIsolation: PaneIsolationRecord | null | undefined
  git: GitRun
  /** `repoFacts` (worker-trees/host): the main checkout and its branch. */
  facts: (dir: string) => Promise<{ main: string | null; plain: boolean; branch: string | null }>
  /** 449: the lane's target (`lanes.create` / `lanes.repoint`): a local branch or a remote-tracking one. */
  target?: string | null
}

export type ResolveResult = { ok: true; branch: LaneBranch; note?: string } | { ok: false; error: string }

/**
 * 449 (BirdBite release/impersonation-stop, 20 Oct): the branch a delivery merges into is, in order,
 *   1. the lane's own `target` (named by the lead: `lanes.create` / `lanes.repoint`), local or remote-tracking;
 *   2. the owner's tree's base branch, when the delivery is that tree's branch;
 *   3. the lane base folder's OWN branch (a linked worktree's, not its main checkout's), unless it is the delivered
 *      branch itself;
 *   4. the repository's default branch (`origin/HEAD`), said in the note.
 * Never the main checkout's branch for a base that is another worktree: that check failed a branch that merged clean on
 * its release target as a rebase, again and again.
 */
export async function resolveLaneBranch(i: ResolveInput): Promise<ResolveResult> {
  const iso = i.ownerIsolation?.mode === 'tree' ? i.ownerIsolation : null
  const target = i.target?.trim() || null
  let main: string
  let baseBranch: string
  let baseRef: string | undefined
  let why: string | undefined
  if (iso && iso.branch === i.branch && !target) {
    main = iso.main
    baseBranch = iso.baseBranch
  } else {
    let baseIsMain = false
    if (iso && iso.branch === i.branch) main = iso.main
    else {
      const f = await i.facts(i.laneBase)
      if (!f.main || !f.plain) return { ok: false, error: `(base-not-repo) the lane's base is not a git repository with a main checkout: deliver a patch instead` }
      main = f.main
      baseIsMain = samePath(i.laneBase, f.main)
    }
    if (target) {
      const ref = await branchRef(i.git, main, target)
      if (!ref) return { ok: false, error: `(no-target-branch) the lane's target ${target} is not a branch in the lane's repository: your lead sets it with workspace.lanes.repoint({ id, target })` }
      baseBranch = target
      if (ref !== `refs/heads/${target}`) baseRef = ref
    } else {
      const own = await i.git(i.laneBase, ['symbolic-ref', '--short', '--quiet', 'HEAD'], 10_000)
      const ownBranch = own.ok ? own.out.trim() : ''
      // The main checkout on the delivered branch: the work was committed on the checkout's own branch.
      if (ownBranch && (ownBranch !== i.branch || baseIsMain)) baseBranch = ownBranch
      else {
        const d = await i.git(main, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], 10_000)
        const ref = d.ok ? d.out.trim() : ''
        const where = ownBranch ? `on ${i.branch} itself` : 'on no branch'
        if (!/^refs\/remotes\/[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(ref)) return { ok: false, error: ownBranch ? `(no-target) the lane's base is ${where}, so it names no branch to merge into: your lead sets one with workspace.lanes.repoint({ id, target })` : `(base-detached) the lane's base is ${where}, so it names none to merge into: your lead sets one with workspace.lanes.repoint({ id, target })` }
        baseBranch = ref.slice('refs/remotes/'.length)
        baseRef = ref
        why = `${i.branch} merges into ${baseBranch}, the repository's default branch: the lane's base is ${where}. Your lead can name another target with workspace.lanes.repoint({ id, target }).`
      }
    }
  }
  const into = baseRef ?? `refs/heads/${baseBranch}`
  const head = await i.git(main, ['rev-parse', '--verify', '--quiet', `refs/heads/${i.branch}^{commit}`], 10_000)
  const sha = head.ok ? head.out.trim() : ''
  if (!/^[0-9a-f]{40,64}$/.test(sha)) return { ok: false, error: `(no-branch) branch ${i.branch} does not exist in the lane's repository` }
  if (i.branch === baseBranch && !baseRef) return { ok: false, error: `${i.branch} is the branch it would merge into: deliver your own branch` }
  const base = await i.git(main, ['rev-parse', '--verify', '--quiet', `${into}^{commit}`], 10_000)
  if (!base.ok || !base.out.trim()) return { ok: false, error: `(no-base-branch) the base branch ${baseBranch} does not exist in the lane's repository` }
  const anc = await i.git(main, ['merge-base', '--is-ancestor', sha, into], 10_000)
  if (anc.ok) return { ok: false, error: `${i.branch} has no commit beyond ${baseBranch}: commit your work on it first` }
  const notes: string[] = why ? [why] : []
  if (iso && iso.branch === i.branch && existsSync(iso.tree)) {
    const st = await i.git(iso.tree, ['status', '--porcelain', '--untracked-files=all'], 30_000)
    if (st.ok && st.out.trim()) notes.push(`Your tree has uncommitted changes: only the commits up to ${sha.slice(0, 9)} are delivered.`)
  }
  return { ok: true, branch: { name: i.branch, head: sha, main, baseBranch, ...(baseRef ? { baseRef } : {}) }, ...(notes.length ? { note: notes.join(' ') } : {}) }
}

const samePath = (a: string, b: string): boolean => {
  try { return realpathSync(a) === realpathSync(b) } catch { return resolve(a) === resolve(b) }
}

/** 449: a target name as a ref: the local branch first, else the remote-tracking one; null when neither exists. */
/** 527: whether `target` is a branch (local or remote-tracking) in the repository of the lane's base; null when that
 *  folder is not a git repository with a main checkout (unknown: the delivery says why). */
export async function laneTargetExists(laneBase: string, target: string, git: GitRun, facts: ResolveInput['facts']): Promise<boolean | null> {
  const f = await facts(laneBase)
  if (!f.main || !f.plain) return null
  return (await branchRef(git, f.main, target)) !== null
}

async function branchRef(git: GitRun, main: string, name: string): Promise<string | null> {
  for (const ref of [`refs/heads/${name}`, `refs/remotes/${name}`]) {
    const r = await git(main, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], 10_000)
    if (r.ok && HEX.test(r.out.trim())) return ref
  }
  return null
}

export interface BranchGateInput {
  r: LaneRecord
  /** `<userData>`; integration trees go under `<userData>/lane-integration/`. */
  base: string
  git: GitRun
  /** Dependencies for the merged tree (worker-trees/deps `prepareTree`), before the gate command. */
  prepare?: (main: string, tree: string) => Promise<unknown>
  /** Runs the lane's gate command in `cwd`. */
  runGate: (cwd: string) => Promise<{ ok: boolean; output: string; /** r6 (ruling 1): false when a process the gate
   *  started would not stop (its process group outlived it). Absent = the runner started nothing that can outlive it. */ settled?: boolean }>
  now?: () => number
  /** r3 (ruling E): raw detail (paths, git's own words) goes here, to the main log, never into a result. */
  log?: (line: string) => void
  /** r7: the Trash a proven integration tree is moved to (the app passes `~/.Trash`). Absent: `<base>/lane-integration-trash`. */
  trash?: string
}

export interface BranchGateRun {
  ok: boolean
  summary: string
  durationMs: number
  clone?: string
  /** r3: the reason code of a refusal. */
  code?: string
  /** 449: the base tip the check read (a rebase is told once per tip and head). */
  baseTip?: string
  /** r4 (ruling 2): the gate command's raw output, for the delivery's gate log; never part of `summary`. */
  gateLog?: string
}

export const INTEGRATION_DIR = 'lane-integration'
/** A kept (red-gate) integration tree, by its recorded identity and the merge it must still be, per lane. */
const kept = new Map<string, { t: IntegrationTree; m: { commit: string; tree: string } }>()

const stemOf = (id: string) => id.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80)
const HEX = /^[0-9a-f]{40,64}$/
const firstOf = (s: string) => s.trim().split('\n')[0] ?? ''

/** r3 (ruling E): what a result says: a reason code and a plain sentence, never a path or git's stderr. */
export interface Refusal { code: string; sentence: string }
const refusal = (code: string, sentence: string): Refusal => ({ code, sentence })
const isRefusal = (x: unknown): x is Refusal => !!x && typeof (x as Refusal).code === 'string' && typeof (x as Refusal).sentence === 'string'

// ── A: the merge is built from objects (r3, the agent's design ruling) ─────────────────────────────────────────────

export type ObjectMerge =
  | { ok: true; commit: string; tree: string }
  | { ok: false; code: 'conflict'; sentence: string; files: string[] }
  | { ok: false; code: string; sentence: string }

/**
 * r3 (ruling A): the merge of base tip `base` and the pinned commit `head`, made from objects in the main repository:
 * `merge-tree --write-tree` gives its tree (a conflict = not mergeable, with the files), and `commit-tree <tree> -p base
 * -p head` makes the commit. Its parents and tree are right by construction: nothing is read back from any worktree,
 * and no worktree is touched. Needs git 2.38 or later (said in words when git cannot).
 */
export async function mergeFromObjects(git: GitRun, main: string, base: string, head: string, message: string, log?: (line: string) => void): Promise<ObjectMerge> {
  if (!HEX.test(base) || !HEX.test(head)) return { ok: false, code: 'bad-commit', sentence: 'the commits to merge are not full commit ids' }
  const mt = await git(main, ['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', base, head], 60_000)
  const parts = mt.out.split('\0').filter((x) => x.length > 0)
  const tree = parts[0] ?? ''
  if (!mt.ok && HEX.test(tree) && parts.length > 1) return { ok: false, code: 'conflict', sentence: 'the branch does not merge', files: [...new Set(parts.slice(1))] }
  if (!mt.ok || !HEX.test(tree)) {
    log?.(`merge-tree ${base.slice(0, 9)} ${head.slice(0, 9)} failed: ${firstOf(mt.err)}`)
    return { ok: false, code: 'merge-tree-failed', sentence: 'git could not compute the merge (git 2.38 or later is needed)' }
  }
  const ct = await git(main, ['-c', 'user.name=Workspace', '-c', 'user.email=workspace@localhost', 'commit-tree', tree, '-p', base, '-p', head, '-m', message], 30_000)
  const commit = ct.out.trim()
  if (!ct.ok || !HEX.test(commit)) {
    log?.(`commit-tree failed: ${firstOf(ct.err)}`)
    return { ok: false, code: 'commit-tree-failed', sentence: 'git could not make the merge commit' }
  }
  return { ok: true, commit, tree }
}

// ── B: the integration worktree, only to run the gate on M ──────────────────────────────────────────────────────

/** What Workspace made, recorded when it made it and proven from the main repository's side. */
export interface IntegrationTree {
  dir: string
  real: string
  dev: number
  ino: number
  /** Its admin folder (`<common dir>/worktrees/<name>`). */
  gitdir: string
  gitdirDev: number
  gitdirIno: number
}

/** The worktree's admin folder as its `.git` file names it (a regular file, never a link). */
function pointerOf(dir: string): string {
  const dotgit = join(dir, '.git')
  if (!lstatSync(dotgit).isFile()) throw new Error('its .git is not a file')
  const m = /^gitdir: (.+)$/m.exec(readFileSync(dotgit, 'utf8'))
  if (!m) throw new Error('its .git names no gitdir')
  return realpathSync(resolve(dir, m[1].trim()))
}

/** The admin folder's `gitdir` file must point back to this tree's `.git`. */
function pointsBack(admin: string, dir: string): boolean {
  const back = readFileSync(join(admin, 'gitdir'), 'utf8').trim()
  return realpathSync(resolve(admin, back)) === realpathSync(join(dir, '.git'))
}

/**
 * r3 (ruling B): ownership is proven from the MAIN repository's side, not from the tree's own pointer: `worktree list
 * --porcelain` of the main repository lists this path; the pointer's admin folder is a direct child of the main
 * repository's `worktrees/` folder; and that folder's `gitdir` file points back to this tree. Then the identities are
 * recorded (the folder's and the admin folder's dev/inode).
 */
export async function ownedIntegrationTree(git: GitRun, main: string, root: string, dir: string, log?: (line: string) => void): Promise<IntegrationTree | Refusal> {
  const notOwned = (why: string): Refusal => { log?.(`integration tree ${dir} not owned: ${why}`); return refusal('tree-not-owned', 'the integration tree is not provably the one Workspace made') }
  try {
    const l = lstatSync(dir)
    if (l.isSymbolicLink() || !l.isDirectory()) return notOwned('not a plain folder')
    const real = realpathSync(dir)
    if (!real.startsWith(realpathSync(root) + sep)) return notOwned('outside the integration folder')
    const cd = await git(main, ['rev-parse', '--path-format=absolute', '--git-common-dir'], 10_000)
    if (!cd.ok || !cd.out.trim()) return notOwned(`common dir unreadable: ${firstOf(cd.err)}`)
    const worktrees = realpathSync(join(cd.out.trim(), 'worktrees'))
    const list = await git(main, ['worktree', 'list', '--porcelain'], 10_000)
    if (!list.ok) return notOwned(`worktree list failed: ${firstOf(list.err)}`)
    const listed = list.out.split('\n').filter((x) => x.startsWith('worktree ')).map((x) => x.slice(9))
    if (!listed.some((p) => { try { return realpathSync(p) === real } catch { return false } })) return notOwned('not in the main repository\'s worktree list')
    const admin = pointerOf(dir)
    if (dirname(admin) !== worktrees) return notOwned(`its gitdir ${admin} is not under ${worktrees}`)
    if (!pointsBack(admin, dir)) return notOwned('its admin folder does not point back to it')
    const g = statSync(admin)
    return { dir, real, dev: l.dev, ino: l.ino, gitdir: admin, gitdirDev: g.dev, gitdirIno: g.ino }
  } catch (err) {
    return notOwned(err instanceof Error ? err.message : String(err))
  }
}

/** Null when the tree is still the one recorded; else what changed (for the log). Synchronous: nothing runs between it
 *  and the git call it guards. */
export function integrationTreeChanged(t: IntegrationTree): string | null {
  try {
    const l = lstatSync(t.dir)
    if (l.isSymbolicLink()) return 'it is now a symlink'
    if (!l.isDirectory() || l.dev !== t.dev || l.ino !== t.ino) return 'it is another folder now'
    if (realpathSync(t.dir) !== t.real) return 'it resolves elsewhere now'
    if (pointerOf(t.dir) !== t.gitdir) return 'it points to another gitdir now'
    const g = statSync(t.gitdir)
    if (g.dev !== t.gitdirDev || g.ino !== t.gitdirIno) return 'its gitdir is another folder now'
    if (!pointsBack(t.gitdir, t.dir)) return 'its admin folder no longer points back to it'
    return null
  } catch (err) {
    return `it could not be read (${err instanceof Error ? err.message : String(err)})`
  }
}

/** git inside the integration tree, only right after its identity is checked again (cwd = its recorded realpath). */
async function inTree(git: GitRun, t: IntegrationTree, args: string[], timeoutMs?: number): Promise<{ ok: boolean; out: string; err: string; changed?: string }> {
  const changed = integrationTreeChanged(t)
  if (changed) return { ok: false, out: '', err: changed, changed }
  return git(t.real, args, timeoutMs)
}

/** r6: every tracked file's identity (inode, size, mtime, ctime in ns; "-" when missing), as one string. Synchronous. */
function filesId(t: IntegrationTree, paths: string[]): string {
  return paths.map((p) => {
    try { const s = lstatSync(join(t.real, p), { bigint: true }); return `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}` } catch { return '-' }
  }).join('|')
}

/** The index file's identity (dev, inode, size, mtime, ctime, in ns): any write to it changes this. */
function indexId(t: IntegrationTree): string {
  try {
    const s = statSync(join(t.gitdir, 'index'), { bigint: true })
    return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`
  } catch (err) {
    return `unreadable:${(err as NodeJS.ErrnoException)?.code ?? 'error'}`
  }
}

/** r4 (ruling 3): every git call of the proof runs without fsmonitor: its answers are git's own reads of the files. */
const NO_FSMONITOR = ['-c', 'core.fsmonitor=false']
/** git's `-z` entries, exactly as git has them. */
const zEntries = (s: string) => s.split('\0').filter((x) => x.length > 0)

/**
 * r3 (ruling C): one consistent proof that the tree is exactly M: the index file's identity is read before and after,
 * and in between `write-tree` must be M's tree, HEAD must be M and no tracked file may differ from the index. Any change
 * across the proof (the index rewritten, the tree replaced) refuses.
 * r4 (ruling 3, Quill Z.'s r3 F3): the proof trusts no index flag. An entry marked assume-unchanged or skip-worktree
 * (`ls-files -v`) hides its file from git's comparisons, so it refuses (`index-flags`); `update-index --really-refresh`
 * re-reads every file's stat whatever the index holds, and every call runs with fsmonitor off. The tracked status
 * (`status --untracked-files=no`, with no optional index write) must be empty too (ruling 1).
 * r5 (Quill Z.'s r4 F1; the agent's ruling 1): ONE bracket holds every read. The refresh comes first; then the index
 * identity is taken, the flags are read, the tree, HEAD, diff and status are read, the flags are read again, and the
 * identity is taken again. It refuses unless both identities are equal and both flag reads are clean, so a flag set
 * (or any index write) anywhere between them is seen. No check leans on a snapshot taken after an earlier read.
 */
async function proveIsMerge(git: GitRun, t: IntegrationTree, m: { commit: string; tree: string }, log: (line: string) => void): Promise<Refusal | null> {
  const treeChanged = (why: string) => { log(`tree changed: ${why}`); return refusal('tree-changed', 'the integration tree changed during the check') }
  const flagged = (out: string) => zEntries(out).filter((e) => e[0] === 'S' || /^[a-z]/.test(e))
  // Both may write the index, so they run BEFORE the bracket opens: the refresh (non-zero when a file needs an update;
  // that file then shows in the diff below), and one write-tree that settles the cache-tree, so the one inside the
  // bracket only reads.
  const rf = await inTree(git, t, [...NO_FSMONITOR, 'update-index', '-q', '--really-refresh'], 60_000)
  if (rf.changed) return treeChanged(rf.changed)
  const settle = await inTree(git, t, [...NO_FSMONITOR, 'write-tree'], 30_000)
  if (settle.changed) return treeChanged(settle.changed)
  const before = indexId(t)
  const f1 = await inTree(git, t, [...NO_FSMONITOR, 'ls-files', '-v', '-z'], 30_000)
  // r6: the tracked files' own identities, taken BEFORE the content reads below and again at the bracket's close: a
  // plain write to a working file (which no index read sees) between them changes its inode, size, mtime or ctime.
  const tracked = zEntries(f1.out).map((e) => e.slice(2))
  const filesBefore = filesId(t, tracked)
  const w = await inTree(git, t, [...NO_FSMONITOR, 'write-tree'], 30_000)
  const h = await inTree(git, t, [...NO_FSMONITOR, 'rev-parse', '--verify', 'HEAD^{commit}'], 10_000)
  const d = await inTree(git, t, [...NO_FSMONITOR, 'diff', '--quiet', '--no-ext-diff', '--no-textconv'], 30_000)
  const st = await inTree(git, t, ['--no-optional-locks', ...NO_FSMONITOR, 'status', '--porcelain', '-z', '--untracked-files=no'], 30_000)
  const f2 = await inTree(git, t, [...NO_FSMONITOR, 'ls-files', '-v', '-z'], 30_000)
  const after = indexId(t)
  const filesAfter = filesId(t, tracked)
  const changed = integrationTreeChanged(t) ?? f1.changed ?? w.changed ?? h.changed ?? d.changed ?? st.changed ?? f2.changed
  if (changed) return treeChanged(changed)
  if (!f1.ok || !f2.ok) { log(`ls-files -v: ${firstOf(f1.err || f2.err)}`); return refusal('index-unreadable', 'the integration tree\'s index could not be read') }
  const hidden = [...new Set([...flagged(f1.out), ...flagged(f2.out)])]
  if (hidden.length) { log(`index flags on: ${hidden.slice(0, 8).join(', ')}`); return refusal('index-flags', 'files in the integration tree are marked assume-unchanged or skip-worktree, so git cannot compare them') }
  if (before !== after) { log(`index ${before} -> ${after}`); return refusal('index-changed', 'the integration tree\'s index changed during the check') }
  if (filesBefore !== filesAfter) { log('a tracked file was written during the check'); return refusal('files-changed', 'tracked files in the integration tree were written during the check') }
  if (!w.ok || w.out.trim() !== m.tree) { log(`write-tree ${w.out.trim() || firstOf(w.err)} != ${m.tree}`); return refusal('tree-not-merge', 'the integration tree does not hold the merge') }
  if (!h.ok || h.out.trim() !== m.commit) { log(`HEAD ${h.out.trim() || firstOf(h.err)} != ${m.commit}`); return refusal('head-not-merge', 'the integration tree is not at the merge commit') }
  if (!d.ok) { log(`diff: ${firstOf(d.err) || 'tracked files differ'}`); return refusal('tracked-changes', 'tracked files in the integration tree were changed') }
  if (!st.ok) { log(`status: ${firstOf(st.err)}`); return refusal('status-unreadable', 'the integration tree\'s status could not be read') }
  if (st.out.length) { log(`status: ${zEntries(st.out).slice(0, 8).join(', ')}`); return refusal('tracked-changes', 'tracked files in the integration tree were changed') }
  return null
}

/** r6 (ruling 2): a quarantined tree's folder: `<tree>.removing-<nonce>`, beside it inside the integration root. */
export const QUARANTINE = /\.removing-[0-9a-f]{12}$/
/** r7: where a proven tree goes when the host names no Trash (tests): `<userData>/lane-integration-trash/`. The app
 *  passes the human's Trash (`~/.Trash`), as S3 does for worker trees. */
export const INTEGRATION_TRASH_DIR = 'lane-integration-trash'

/** Why a tree was kept, and where it actually is (r7: never assumed from a git exit code). */
export interface KeptAt { code: string; at: string }

/** The folder at `p` is the recorded tree (the same dev and inode; a rename keeps both), not a link. */
const isTreeAt = (p: string, t: IntegrationTree): boolean => {
  try { const l = lstatSync(p); return l.isDirectory() && !l.isSymbolicLink() && l.dev === t.dev && l.ino === t.ino } catch { return false }
}

/**
 * r3 (ruling D); r4 (ruling 1: keep by default); r6 (ruling 2: quarantine); r7 (Quill Z.'s r6 REJECT (2); the agent's
 * rulings: CLEANUP NEVER DELETES, the worker trees' rule). The tree is first moved with `git worktree move <tree>
 * <tree>.removing-<nonce>` (git's own rename, admin data updated), so a writer by the old path can no longer reach it.
 * Then the FULL bracketed proof runs on the quarantined path, and a proven tree is MOVED TO THE TRASH with S3's mover
 * (`moveTreeToTrash`: recovery refs pinned, one rename on the same volume, its admin folder beside it). Nothing is
 * deleted, so a writer holding an open file descriptor writes into the Trash copy. There is no `worktree remove`.
 * A failed proof or Trash move rolls back only into a destination that does not exist (lstat first), and the result is
 * verified: the tree must then be at its old path by identity. Anything else keeps it where it ACTUALLY is (found by its
 * inode). Null = in the Trash; otherwise the reason and the tree's actual path.
 */
export async function trashIntegrationTree(git: GitRun, main: string, root: string, trash: string, t: IntegrationTree, m: { commit: string; tree: string }, log?: (line: string) => void, now: () => number = Date.now): Promise<KeptAt | null> {
  const say = log ?? (() => {})
  const keep = (code: string, at = t.dir): KeptAt => ({ code, at })
  if (!resolve(t.dir).startsWith(resolve(root) + sep)) { say(`not moved to the Trash: ${t.dir} is outside ${root}`); return keep('outside-root') }
  const first = integrationTreeChanged(t)
  if (first) { say(`not moved to the Trash: ${t.dir}: ${first}`); return keep('tree-changed') }
  const qdir = `${t.real}.removing-${randomBytes(6).toString('hex')}`
  let mv: { ok: boolean; err: string }
  try { mv = await git(main, ['worktree', 'move', t.real, qdir], 60_000) } catch (err) { mv = { ok: false, err: err instanceof Error ? err.message : String(err) } }
  if (!mv.ok) {
    say(`not moved to the Trash: worktree move ${t.real} failed: ${firstOf(mv.err)}`)
    return isTreeAt(qdir, t) ? keep('quarantined', qdir) : keep('move-failed')
  }
  // The same folder (a rename keeps its inode) and admin folder, now at the quarantined path, pointing back to it.
  const q: IntegrationTree = { ...t, dir: qdir, real: qdir }
  // r7 (ruling 2): roll back only into a destination that does not exist, and verify where the tree landed.
  const back = async (code: string): Promise<KeptAt> => {
    let free = false
    try { lstatSync(t.real) } catch (err) { free = (err as NodeJS.ErrnoException)?.code === 'ENOENT' }
    if (!free) { say(`kept at ${qdir} (${code}): ${t.real} exists again, so it is not moved back`); return keep('quarantined', qdir) }
    let mb: { ok: boolean; err: string }
    try { mb = await git(main, ['worktree', 'move', qdir, t.real], 60_000) } catch (err) { mb = { ok: false, err: err instanceof Error ? err.message : String(err) } }
    if (integrationTreeChanged(t) === null) { say(`not moved to the Trash: ${t.dir}: ${code}; moved back`); return keep(code) }
    // Not at the intended path, whatever git's exit said: find it by its identity.
    const at = [qdir, join(t.real, basename(qdir))].find((p) => isTreeAt(p, t))
    say(`kept (${code}); moving it back ${mb.ok ? 'did not land at' : 'failed for'} ${t.real}${mb.ok ? '' : ` (${firstOf(mb.err)})`}; it is at ${at ?? 'an unknown path'}`)
    return keep('quarantined', at ?? qdir)
  }
  const moved = integrationTreeChanged(q)
  if (moved) { say(`quarantined tree ${qdir}: ${moved}`); return back('tree-changed') }
  const unproven = await proveIsMerge(git, q, m, say)
  if (unproven) return back(unproven.code)
  // S3's mover; its last synchronous check (`ready`) is the identity once more, in the same tick as the rename.
  const out = await moveTreeToTrash(git, { main, tree: qdir, gitdirIno: t.gitdirIno, trash, now: now(), ready: () => integrationTreeChanged(q) })
  if (out.ok) { say(`moved to the Trash: ${t.dir} at ${out.movedTo} (admin folder ${out.adminMovedTo}; refs ${out.pinnedRefs.join(', ')})`); return null }
  say(`not moved to the Trash (${out.code}): ${out.reason}`)
  if (out.code === 'stranded') return keep('trash-stranded', out.movedTo ?? qdir)
  return back(out.code === 'no-trash' ? 'no-trash' : 'trash-failed')
}

// ── r4 (ruling 1): a kept tree is listed for the suggest-only cleanup (beside the S3 trees), never removed on its own ──

export const KEPT_RECORD_SUFFIX = '.hw-kept.json'
export interface KeptIntegrationTree { tree: string; lane: string; round: number; code: string; sentence: string; keptAt: number }
/** r8: a record naming its tree outside the integration root also holds the tree's identity (a rename keeps both). */
type KeptRecord = KeptIntegrationTree & { dev?: number; ino?: number }

const KEPT_SENTENCE: Record<string, string> = {
  'red-gate': 'the gate failed on it; kept for the reviewer until the next check',
  'tree-changed': 'it changed during the check',
  'index-changed': 'its index changed during the check',
  'index-flags': 'files in it are marked assume-unchanged or skip-worktree',
  'tree-not-merge': 'it no longer holds the merge',
  'head-not-merge': 'it is no longer at the merge commit',
  'tracked-changes': 'tracked files in it were changed',
  unproven: 'Workspace could not prove it is the tree it made; listed only, Workspace never removes it',
  'files-changed': 'tracked files in it were written during the check',
  'move-failed': 'git could not move it aside for the Trash',
  quarantined: 'it was moved aside for the Trash, then could not be proven unchanged or put back where it was; it is kept where it is',
  'gate-alive': 'a process the gate started would not stop',
  'no-trash': 'there is no Trash folder on its volume to move it to',
  'trash-failed': 'it could not be moved to the Trash',
  'trash-stranded': 'it was moved to the Trash, but its git admin folder could not follow it; it is kept in the Trash where it is',
}
const keptSentence = (code: string) => KEPT_SENTENCE[code] ?? 'it could not be proven unchanged'

/**
 * `dir` is the folder Workspace asked git to make (under the integration root), proven or not; its record is
 * `<dir>.hw-kept.json`. r7 (ruling 2): `tree` is where the tree actually is, when that is elsewhere (a quarantined
 * path, or inside a folder recreated at the old path); the record stays in the integration root and names it.
 */
function recordKept(dir: string, r: LaneRecord, code: string, at: number, log: (line: string) => void, tree = dir, id?: { dev: number; ino: number }): void {
  const rec: KeptRecord = { tree, lane: r.id, round: r.round, code, sentence: keptSentence(code), keptAt: at, ...(id ? { dev: id.dev, ino: id.ino } : {}) }
  try { writeFileSync(dir + KEPT_RECORD_SUFFIX, JSON.stringify(rec, null, 2)) } catch (err) { log(`kept-tree record for ${tree} not written: ${err instanceof Error ? err.message : String(err)}`) }
}

/** r7: a kept tree's record, in the integration root, named after the folder it was made as or quarantined at. */
function keepAt(t: IntegrationTree, k: KeptAt, r: LaneRecord, when: number, log: (line: string) => void): void {
  dropKeptRecord(t)
  recordKept(dirname(k.at) === dirname(t.dir) ? k.at : t.dir, r, k.code, when, log, k.at, { dev: t.dev, ino: t.ino })
}

const dropKeptRecord = (t: IntegrationTree): void => { try { rmSync(t.dir + KEPT_RECORD_SUFFIX, { force: true }) } catch { /* listed only while its folder exists */ } }

/** r7: a record may name its tree elsewhere, but only inside the integration root (resolved), never outside it. */
const insideRoot = (root: string, p: string): boolean => { try { return realpathSync(p).startsWith(realpathSync(root) + sep) } catch { return false } }

/** r8 (Quill Z.'s r7 REJECT (1); the agent's ruling 1): a record may also name its tree in a Trash (a `trash-stranded`
 *  tree: moved there, its admin folder not), listed at that actual path, only when the path resolves under one of the
 *  Trashes Workspace moves to (the human's `~/.Trash`, or `<userData>/lane-integration-trash` when the host names
 *  none) and the folder there is the one recorded (the same dev and inode). Listed only; nothing removes it. */
const inTrash = (trashes: readonly string[], p: string, rec: { dev?: unknown; ino?: unknown }): boolean => {
  if (typeof rec.dev !== 'number' || typeof rec.ino !== 'number') return false
  try {
    const real = realpathSync(p)
    if (!trashes.some((t) => { try { return real.startsWith(realpathSync(t) + sep) } catch { return false } })) return false
    const l = lstatSync(p)
    return l.isDirectory() && !l.isSymbolicLink() && l.dev === rec.dev && l.ino === rec.ino
  } catch { return false }
}

/** Every kept integration tree under `<userData>/lane-integration/` whose folder is still there, with why. Read-only. */
export function listKeptIntegrationTrees(base: string, trashes: readonly string[] = [join(base, INTEGRATION_TRASH_DIR), join(homedir(), '.Trash')]): KeptIntegrationTree[] {
  const root = join(base, INTEGRATION_DIR)
  if (!existsSync(root)) return []
  const out: KeptIntegrationTree[] = []
  for (const nm of readdirSync(root)) {
    if (!nm.endsWith(KEPT_RECORD_SUFFIX)) continue
    const own = join(root, nm.slice(0, -KEPT_RECORD_SUFFIX.length))
    try {
      const rec = JSON.parse(readFileSync(join(root, nm), 'utf8')) as Partial<KeptRecord>
      const tree = rec.tree === own || (typeof rec.tree === 'string' && (insideRoot(root, rec.tree) || inTrash(trashes, rec.tree, rec))) ? rec.tree : null
      if (!tree || !existsSync(tree) || typeof rec.code !== 'string' || out.some((k) => k.tree === tree)) continue
      out.push({ tree, lane: String(rec.lane ?? ''), round: Number(rec.round ?? 0), code: rec.code, sentence: keptSentence(rec.code), keptAt: Number(rec.keptAt ?? 0) })
    } catch { /* an unreadable record lists nothing */ }
  }
  // r6: a tree left at its quarantined path (moving it back failed) has no record there: discovered by its name.
  for (const nm of readdirSync(root)) {
    const tree = join(root, nm)
    if (!QUARANTINE.test(nm) || out.some((k) => k.tree === tree)) continue
    try { if (!lstatSync(tree).isDirectory()) continue } catch { continue }
    out.push({ tree, lane: '', round: 0, code: 'quarantined', sentence: keptSentence('quarantined'), keptAt: 0 })
  }
  return out.sort((a, b) => a.keptAt - b.keptAt)
}

/**
 * The merge check (r3, the agent's design ruling): the base tip B and the pinned commit W are captured; M is built from
 * objects (A); a conflict is the branch's (a rebase for the machine). Without a gate command nothing else is needed.
 * With one, a detached worktree is made AT M only to run it (B), proven to be M before the gate, after prepare and right
 * after it (C). Results carry a reason code and a plain sentence; raw detail goes to the log (E).
 * r4 (Quill Z.'s REJECT (3); the agent's rulings):
 *   - 1, keep by default: the tree is removed only right after a final proof passes (r7: moved to the Trash). A
 *     refusal keeps it without trying; a thrown gate or prepare tries the final proof and keeps it when that refuses.
 *     A kept tree is said ("integration tree kept: <code>") and listed for the suggest-only cleanup;
 *   - 2, the gate's output is never in the result: it is returned as `gateLog` (the host stores it as the delivery's
 *     gate log, read through the API by lane id), and the summary says "tests passed" or "tests failed".
 * r5 (Quill Z.'s REJECT (2) on r4; the agent's rulings): every proof, the final cleanup proof included, is one bracket
 * (`proveIsMerge`); a tree whose ownership cannot be proven is kept as "unproven" and listed, never removed.
 * r6 (Quill Z.'s REJECT (1) on r5; the agent's rulings): the gate's process group is ended before any later proof
 * (`settled`); removal goes through quarantine; the bracket also holds the tracked files' own identities. What a green
 * result certifies: the gate ran on M, proven by the proof before it and by a proof right after it whose content reads
 * were clean. A write after that proof's close does not change what was tested; it is caught by the quarantine proof,
 * and that tree is kept.
 * r7 (Quill Z.'s REJECT (2) on r6; the agent's rulings): cleanup never deletes. A proven tree moves to the Trash
 * (`trashIntegrationTree`, S3's mover), so even a writer holding an open file keeps its bytes there; a rollback goes
 * only into a free path and is verified, and a kept tree is recorded at its actual path.
 */
export async function runBranchGate(i: BranchGateInput): Promise<BranchGateRun> {
  const now = i.now ?? Date.now
  const started = now()
  const log = (line: string) => i.log?.(`[lanes] ${i.r.id}: ${line}`)
  const b = i.r.artifacts.branch
  if (!b) return { ok: false, summary: 'no branch on this lane', durationMs: 0 }
  const root = join(i.base, INTEGRATION_DIR)
  const notes: string[] = []
  const trash = i.trash ?? join(i.base, INTEGRATION_TRASH_DIR)
  if (!i.trash) mkdirSync(trash, { recursive: true })
  const prev = kept.get(i.r.id)
  if (prev) {
    kept.delete(i.r.id)
    const left = await trashIntegrationTree(i.git, b.main, root, trash, prev.t, prev.m, log, now)
    if (left) { keepAt(prev.t, left, i.r, now(), log); notes.push(`the previous check's integration tree kept: ${left.code}`) } else dropKeptRecord(prev.t)
  }
  let baseTip: string | undefined
  const done = (ok: boolean, summary: string, extra: Partial<BranchGateRun> = {}): BranchGateRun =>
    ({ ok, summary: [summary, ...notes].join('\n').slice(0, 2_000), durationMs: now() - started, ...(baseTip ? { baseTip } : {}), ...extra })
  const refuse = (r: Refusal, prefix = 'merge check refused', extra: Partial<BranchGateRun> = {}, keptAs?: string): BranchGateRun =>
    done(false, `${prefix} (${r.code}): ${r.sentence}.${keptAs ? `\nintegration tree kept: ${keptAs}` : ''}`, { code: r.code, ...extra })
  // 449: the lane's target may be a remote-tracking branch (`refs/remotes/origin/main`): checked like any other.
  const bt = await i.git(b.main, ['rev-parse', '--verify', `${laneBaseRef(b)}^{commit}`], 10_000)
  const baseSha = bt.out.trim()
  if (!bt.ok || !HEX.test(baseSha)) { log(`base unreadable: ${firstOf(bt.err)}`); return refuse(refusal('base-unreadable', `Workspace could not read ${b.baseBranch}`), 'merge check could not start') }
  baseTip = baseSha
  const tip = baseSha.slice(0, 9)
  const m = await mergeFromObjects(i.git, b.main, baseSha, b.head, `Workspace merge check: ${b.name} into ${b.baseBranch} (lane ${i.r.id})`, log)
  if (!m.ok && m.code === 'conflict' && 'files' in m) {
    const files = m.files
    return done(false, `branch does not merge on ${b.baseBranch} at ${tip}: conflicts in ${files.slice(0, 8).join(', ')}${files.length > 8 ? ` and ${files.length - 8} more` : ''}`, { code: 'conflict' })
  }
  if (!m.ok) return refuse(m, 'merge check could not start')
  const head = `merges clean on ${b.baseBranch} at ${tip} (${b.name} @${b.head.slice(0, 9)}). To read it: compare branch ${b.name} at ${b.head.slice(0, 12)} with ${b.baseBranch}.`
  if (!i.r.gate) return done(true, head)
  mkdirSync(root, { recursive: true })
  const dir = join(root, `${stemOf(i.r.id)}-r${i.r.round}-${started}`)
  const add = await i.git(b.main, ['worktree', 'add', '--detach', dir, m.commit])
  if (!add.ok) { log(`worktree add failed: ${firstOf(add.err)}`); return refuse(refusal('worktree-add-failed', 'git could not make the integration tree'), 'merge check could not start') }
  const t = await ownedIntegrationTree(i.git, b.main, root, dir, log)
  // r5 (Quill Z.'s r4 F2; the agent's ruling 2): a tree whose ownership cannot be proven (tree-not-owned, a worktree
  // list that cannot be read) is kept as "unproven" and listed, with no removal authority.
  if (isRefusal(t)) { if (existsSync(dir)) recordKept(dir, i.r, 'unproven', now(), log); return refuse(t, 'merge check refused', {}, 'unproven') }
  // r4 (ruling 1): why the tree stays without even trying the final proof (a refusal, a red gate); null = try it.
  let keepFor: string | null = null
  let result: BranchGateRun | null = null
  try {
    const before = await proveIsMerge(i.git, t, m, log)
    if (before) { keepFor = before.code; return (result = refuse(before)) }
    if (i.prepare) await i.prepare(b.main, t.real).catch((err) => log(`prepare failed: ${err instanceof Error ? err.message : String(err)}`))
    const prepared = await proveIsMerge(i.git, t, m, log)
    if (prepared) { keepFor = prepared.code; return (result = refuse(prepared)) }
    const gate = await i.runGate(t.real)
    const gateLog = gate.output
    // r6 (ruling 1): no process the gate started may outlive it. The runner ends its whole process group before it
    // returns; one that would not die refuses the result and keeps the tree (it may still be writing there).
    if (gate.settled === false) { keepFor = 'gate-alive'; return (result = refuse(refusal('gate-alive', 'a process the gate started would not stop'), 'merge check refused right after the gate', { gateLog })) }
    const after = await proveIsMerge(i.git, t, m, log)
    if (after) { keepFor = after.code; return (result = refuse(after, 'merge check refused right after the gate', { gateLog })) }
    if (gate.ok) return (result = done(true, `${head}\ntests passed on the merged tree (their output is the lane's gate log).`, { gateLog }))
    keepFor = 'red-gate'
    kept.set(i.r.id, { t, m })
    return (result = done(false, `${head}\ntests failed on the merged tree (their output is the lane's gate log).`, { clone: t.real, gateLog }))
  } finally {
    // r4 (ruling 1): on EVERY exit, a thrown gate included. r7: moved to the Trash only right after a final proof
    // passes; otherwise kept where it actually is, said, and listed. A red gate's tree stays for the reviewer until the
    // next check.
    const k = keepFor ? { code: keepFor, at: t.dir } : await trashIntegrationTree(i.git, b.main, root, trash, t, m, log, now)
    if (k) {
      keepAt(t, k, i.r, now(), log)
      if (result && k.code !== 'red-gate') result.summary = `${result.summary}\nintegration tree kept: ${k.code}`.slice(0, 2_000)
    }
  }
}

export type MergeOutcome =
  | { ok: true; commit: string; where: 'ref' | 'checkout'; /** r4: what the human should know (a base taken mid-merge). */ note?: string }
  | { ok: false; kind: 'moved' | 'conflict' | 'ready' | 'refused' | 'git'; error: string; checkout?: string; /** r7 (ruling E): the reason code. */ code?: string }

const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean)
/** r3 (Quill Z., S5a r2 F1): git's `-z` output, path for path, exactly as git has them (never trimmed or unquoted). */
const nulPaths = (s: string) => s.split('\0').filter((x) => x.length > 0)

/** r7 (ruling E): a result's words are a reason code and a plain sentence; no path (the checkout is in the result's
 *  `checkout` field for the app) and no git stderr (that goes to the log). */
const failed = (kind: Extract<MergeOutcome, { ok: false }>['kind'], code: string, sentence: string, checkout?: string): MergeOutcome =>
  ({ ok: false, kind, code, error: `${sentence} (${code})`, ...(checkout ? { checkout } : {}) })

/** The pinned commit still at the branch, and who holds the base branch. Fails closed: a git error is never "nobody". */
async function preflight(i: { r: LaneRecord; git: GitRun; log?: (line: string) => void }): Promise<{ ok: false; out: MergeOutcome } | { ok: true; b: LaneBranch; msg: string; holder: string | null }> {
  const b = i.r.artifacts.branch
  if (!b) return { ok: false, out: failed('git', 'no-branch', 'no branch on this lane') }
  // 449: a remote-tracking target is checked, never merged into: Workspace never pushes.
  if (laneBaseRef(b) !== `refs/heads/${b.baseBranch}`) return { ok: false, out: failed('refused', 'remote-target', `${b.baseBranch} is a remote branch: Workspace never pushes, so it never merges into one; merge the reviewed commit in your release flow, then mark the lane staged`) }
  const h = await i.git(b.main, ['rev-parse', '--verify', '--quiet', `refs/heads/${b.name}^{commit}`], 10_000)
  const head = h.out.trim()
  if (!h.ok && head) { i.log?.(`[lanes] ${i.r.id}: rev-parse ${b.name}: ${firstOf(h.err)}`); return { ok: false, out: failed('git', 'branch-unreadable', `could not read ${b.name}`) } }
  if (head !== b.head) return { ok: false, out: head ? failed('moved', 'branch-moved', `${b.name} moved after the PASS (now ${head.slice(0, 9)}, reviewed ${b.head.slice(0, 9)}): deliver again for a new review`) : failed('moved', 'branch-gone', `${b.name} no longer exists`) }
  const msg = `Merge ${b.name} (lane ${i.r.id}: ${i.r.title})\n\nReviewed: ${i.r.artifacts.review ?? '(no review path)'}\nCommit: ${b.head}`
  const holder = await holderOf(i.git, b)
  if (holder === undefined) return { ok: false, out: failed('git', 'checkouts-unreadable', `could not read where ${b.baseBranch} is checked out: nothing was changed`) }
  return { ok: true, b, msg, holder }
}

/** The checkout holding the base branch, null when none does, undefined when git could not say. */
async function holderOf(git: GitRun, b: LaneBranch): Promise<string | null | undefined> {
  const list = await git(b.main, ['worktree', 'list', '--porcelain'], 10_000)
  if (!list.ok || !/^worktree /m.test(list.out)) return undefined
  const blocks = list.out.split('\n\n').map((blk) => ({ path: /^worktree (.+)$/m.exec(blk)?.[1] ?? '', branch: /^branch (.+)$/m.exec(blk)?.[1] ?? '' }))
  return blocks.find((x) => x.branch === `refs/heads/${b.baseBranch}`)?.path ?? null
}

/** r7 (the agent's design ruling A): the merge commit M of `tip` and the pinned head, from objects: right by construction
 *  (parents tip and head, the merged tree), with no worktree and nothing read back. A conflict is the branch's. */
async function mergeCommitOf(i: { r: LaneRecord; git: GitRun; log?: (line: string) => void }, b: LaneBranch, msg: string, tip: string, checkout?: string): Promise<{ ok: true; commit: string } | { ok: false; out: MergeOutcome }> {
  const m = await mergeFromObjects(i.git, b.main, tip, b.head, msg, (line) => i.log?.(`[lanes] ${i.r.id}: ${line}`))
  if (m.ok) return { ok: true, commit: m.commit }
  if (m.code === 'conflict' && 'files' in m) return { ok: false, out: { ...failed('conflict', 'conflict', `branch does not merge on ${b.baseBranch} at ${tip.slice(0, 9)}: conflicts in ${m.files.slice(0, 8).join(', ')}`, checkout) } }
  return { ok: false, out: failed('git', m.code, `${m.sentence}; nothing was changed`, checkout) }
}

/**
 * 435 S5a r2 (Quill Z.'s REJECT (6); the agent's ruling: Workspace never merges into a branch the human has checked out).
 * The AGENT path (`lanes.merge`, the integrator or the lead): the PASSed branch's EXACT commit, as a merge commit,
 * never a push, and only into a base branch that NO checkout holds:
 *   - checked out nowhere: M is built from objects (r7: `merge-tree --write-tree` + `commit-tree -p <tip> -p <head>`),
 *     and the base ref moves only with a compare-and-swap `update-ref <base> M <tip>` after the checkouts are read again;
 *     nobody's checkout is touched, and no worktree is made at all;
 *   - checked out anywhere (the human's checkout, or any worktree): NOT merged. `kind: 'ready'` (the checkout is in the
 *     result's `checkout` field), and the lane is marked "ready to merge" for the human's Merge (`mergeInCheckout`).
 * Every inspection must succeed: a git error is never read as "nobody holds it" (fail closed).
 */
export async function mergeLaneBranch(i: { r: LaneRecord; base: string; git: GitRun; now?: () => number; log?: (line: string) => void }): Promise<MergeOutcome> {
  const pre = await preflight(i)
  if (!pre.ok) return pre.out
  const { b, msg } = pre
  if (pre.holder) return failed('ready', 'base-checked-out', `${b.baseBranch} is checked out: Workspace never merges into a checkout; it is ready for the human's Merge there`, pre.holder)
  const t = await i.git(b.main, ['rev-parse', '--verify', `refs/heads/${b.baseBranch}^{commit}`], 10_000)
  const tip = t.out.trim()
  if (!t.ok || !tip) { i.log?.(`[lanes] ${i.r.id}: rev-parse ${b.baseBranch}: ${firstOf(t.err)}`); return failed('git', 'base-unreadable', `could not read ${b.baseBranch}`) }
  const made = await mergeCommitOf(i, b, msg, tip)
  if (!made.ok) return made.out
  const commit = made.commit
  // A checkout that took the base branch while we merged: still not ours to move under it.
  const again = await holderOf(i.git, b)
  if (again === undefined) return failed('git', 'checkouts-unreadable', `could not read where ${b.baseBranch} is checked out: nothing was changed`)
  if (again) return failed('ready', 'base-checked-out', `${b.baseBranch} was checked out while merging; nothing was changed: it is ready for the human's Merge there`, again)
  const upd = await i.git(b.main, ['update-ref', '-m', `lane ${i.r.id}: merge ${b.name}`, `refs/heads/${b.baseBranch}`, commit, tip], 10_000)
  if (!upd.ok) return failed('git', 'base-moved', `${b.baseBranch} moved while merging; nothing was changed: merge again`)
  // r4 (Quill Z., r3 F2; the agent): a compare-and-swap guards the ref's value, not who has it checked out. If the base
  // became checked out during the call, a ref-only rollback would leave that checkout's index holding the merge
  // (staged changes the human never made). So NO reverse move: the reviewed merge stays, and the result says plainly
  // what happened and what that checkout may need.
  const after = await holderOf(i.git, b)
  if (after === null) return { ok: true, commit, where: 'ref' }
  // r5 (Quill Z., r4; the agent): no repair command is generated; r7 (ruling E): and no path. The note says what happened
  // in words; the human decides what to do with that checkout.
  return {
    ok: true, commit, where: 'ref',
    note: after
      ? `${b.baseBranch} was checked out during the merge: that checkout's branch now includes the reviewed merge ${commit.slice(0, 9)}, and its files may not show it yet. Run git status in that checkout to see the difference.`
      : `Workspace could not read whether ${b.baseBranch} became checked out during the merge; it now includes the reviewed merge ${commit.slice(0, 9)}. If a checkout holds it, run git status there to see whether its files show the merge.`,
  }
}

/**
 * 435 S5a r2: the HUMAN's Merge, in the checkout that holds the base branch (reached only from the app window, never
 * from an agent's route). It brings that checkout to exactly M, and only when every one of these holds (each
 * inspection must succeed; any doubt refuses, with nothing changed):
 *   - no merge, rebase, cherry-pick or revert is in progress (MERGE_HEAD, rebase-merge, rebase-apply,
 *     CHERRY_PICK_HEAD, REVERT_HEAD, sequencer);
 *   - the checkout is fully clean, untracked files included;
 *   - no file (an ignored one: the checkout is otherwise clean) sits at a path the commit adds;
 *   - HEAD is the base branch, read again right before the merge.
 * r3/r4: paths are git's own (`-z`); the whole clean check runs again right before the fast-forward; the checkout only
 * FAST-FORWARDS (`merge --ff-only --no-autostash --no-overwrite-ignore`), so no merge is ever started or aborted there.
 * r7 (the agent's design ruling A): M is built from objects on the checkout's HEAD (parents HEAD and the pinned head), and
 * the checkout fast-forwards to exactly M: HEAD must then be M. r8: right before the fast-forward HEAD must still be
 * exactly the HEAD M was built on (`base-moved` otherwise). A known limit: the human switching branches at the
 * instant of their own click cannot be made atomic with git; it is detected afterwards and said, never undone.
 */
export async function mergeInCheckout(i: { r: LaneRecord; git: GitRun; base?: string; now?: () => number; log?: (line: string) => void }): Promise<MergeOutcome> {
  const pre = await preflight(i)
  if (!pre.ok) return pre.out
  const { b, msg } = pre
  if (!pre.holder) return failed('refused', 'base-not-checked-out', `${b.baseBranch} is not checked out anywhere: lanes.merge merges it without a checkout`)
  const dir = pre.holder
  const log = (line: string) => i.log?.(`[lanes] ${i.r.id}: ${line}`)
  const refuse = (code: string, sentence: string): MergeOutcome => failed('refused', code, sentence, dir)
  const paths = await i.git(dir, ['rev-parse', '--git-path', 'MERGE_HEAD', '--git-path', 'rebase-merge', '--git-path', 'rebase-apply', '--git-path', 'CHERRY_PICK_HEAD', '--git-path', 'REVERT_HEAD', '--git-path', 'sequencer'], 10_000)
  const ops = lines(paths.out).map((p) => resolve(dir, p))
  if (!paths.ok || ops.length !== 6) { log(`git-path in ${dir}: ${firstOf(paths.err)}`); return refuse('checkout-unreadable', "could not read the checkout's state") }
  const busy = () => ops.filter((p) => existsSync(p)).map((p) => p.split(sep).pop())
  const inProgress = () => `a ${busy().join(', ')} is in progress in that checkout: finish or abort it yourself first (Workspace never aborts a merge it did not start)`
  if (busy().length) return refuse('operation-in-progress', inProgress())
  // r4 (Quill Z., r3 F3): the whole clean-checkout precondition is one function, read before the merge is built AND
  // again right before the fast-forward: an edit made meanwhile refuses too.
  const headRef = async (): Promise<string | null> => { const h = await i.git(dir, ['symbolic-ref', '--quiet', 'HEAD'], 10_000); return h.ok ? h.out.trim() : null }
  const unclean = async (): Promise<{ code: string; sentence: string } | null> => {
    if (busy().length) return { code: 'operation-in-progress', sentence: inProgress() }
    const st = await i.git(dir, ['status', '--porcelain', '-z', '--untracked-files=all', '--ignored=no'], 30_000)
    if (!st.ok) { log(`status in ${dir}: ${firstOf(st.err)}`); return { code: 'status-unreadable', sentence: "could not read the checkout's status" } }
    const dirty = nulPaths(st.out).filter((e) => e.length > 3 && e[2] === ' ').map((e) => e.slice(3))
    if (nulPaths(st.out).length) return { code: 'unsaved-changes', sentence: `the checkout has unsaved changes (${dirty.slice(0, 6).map((p) => JSON.stringify(p)).join(', ') || 'see git status'}${dirty.length > 6 ? ` and ${dirty.length - 6} more` : ''}): commit or stash them yourself, then merge (Workspace never stashes your work)` }
    const added = await i.git(dir, ['diff', '-z', '--name-only', '--no-renames', '--diff-filter=A', `refs/heads/${b.baseBranch}...${b.head}`], 30_000)
    if (!added.ok) { log(`diff in ${dir}: ${firstOf(added.err)}`); return { code: 'added-unreadable', sentence: 'could not read what the branch adds' } }
    const present = nulPaths(added.out).filter((p) => { try { lstatSync(join(dir, p)); return true } catch (e) { return (e as NodeJS.ErrnoException)?.code !== 'ENOENT' } })
    if (present.length) return { code: 'ignored-files-in-the-way', sentence: `${present.slice(0, 6).map((p) => JSON.stringify(p)).join(', ')} already exist in the checkout (ignored files), and the branch adds them: move them aside yourself, then merge` }
    if ((await headRef()) !== `refs/heads/${b.baseBranch}`) return { code: 'checkout-switched', sentence: `the checkout is no longer on ${b.baseBranch}: nothing was changed` }
    return null
  }
  const before = await unclean()
  if (before) return refuse(before.code, before.sentence)
  const hd = await i.git(dir, ['rev-parse', '--verify', 'HEAD^{commit}'], 10_000)
  const tip = hd.out.trim()
  if (!hd.ok || !tip) { log(`HEAD in ${dir}: ${firstOf(hd.err)}`); return refuse('head-unreadable', "could not read the checkout's HEAD") }
  const made = await mergeCommitOf(i, b, msg, tip, dir)
  if (!made.ok) return made.out
  // r4 (F3): everything again, right before the fast-forward (dirty, untracked, in progress, added paths, HEAD).
  const after = await unclean()
  if (after) return refuse(after.code, `${after.sentence} (found right before the merge; nothing was changed)`)
  // r8 (Quill Z.'s r7 F1; the agent's ruling 4): HEAD must still be EXACTLY the captured tip M was built on, not only an
  // ancestor of M: a clean rewind (`reset --hard` to an older commit) would otherwise fast-forward back over the
  // history the human just removed. Anything else refuses, and the human's tip is left as it is.
  const now = await i.git(dir, ['rev-parse', '--verify', 'HEAD^{commit}'], 10_000)
  if (!now.ok || now.out.trim() !== tip) {
    log(`HEAD in ${dir} is ${now.out.trim() || firstOf(now.err)}, captured ${tip}`)
    return refuse('base-moved', `${b.baseBranch} moved while the merge was being built (from ${tip.slice(0, 9)}): nothing was changed; merge again`)
  }
  const ff = await i.git(dir, ['-c', 'merge.autostash=false', 'merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', made.commit])
  if (!ff.ok) { log(`ff-only in ${dir}: ${firstOf(ff.err || ff.out)}`); return refuse('fast-forward-refused', 'git refused to bring the checkout to the merge: nothing was changed there; Workspace aborted nothing') }
  // r3 (F2, the agent: a known limit): where did the fast-forward land? Not on the base: stop, say what happened.
  const landed = await headRef()
  if (landed !== `refs/heads/${b.baseBranch}`) {
    const on = landed?.replace(/^refs\/heads\//, '') ?? '(a detached HEAD)'
    return failed('git', 'landed-elsewhere', `the merge landed on ${on}, not on ${b.baseBranch}: the checkout was switched to ${on} while you merged. Workspace did not undo it and ${b.baseBranch} is unchanged. To undo it, reset that checkout's merge to ORIG_HEAD while ${on} is still checked out there (git reset --merge ORIG_HEAD)`, dir)
  }
  // r7: a fast-forward to exactly M (whose parents are right by construction): HEAD must be M.
  const c = await i.git(dir, ['rev-parse', '--verify', 'HEAD^{commit}'], 10_000)
  const commit = c.out.trim()
  if (!c.ok || commit !== made.commit) return failed('git', 'not-at-merge', `the checkout did not end on ${b.baseBranch} at ${made.commit.slice(0, 9)}: look at it before going on`, dir)
  return { ok: true, commit, where: 'checkout' }
}
