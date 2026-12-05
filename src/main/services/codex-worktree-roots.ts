import { lstatSync, readFileSync, readdirSync, realpathSync } from 'fs'
import { homedir } from 'os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'path'
import { BRANCH_PREFIX } from './worker-trees/plan'
import { splitRefName } from './worker-trees/git-ref'
import { laneScratchPath, makeLaneScratch } from './codex-lane-scratch'

export { laneScratchPath } from './codex-lane-scratch'

/**
 * 727: the fewest extra writable roots a Codex pane in a linked git worktree needs to `git add` and `git commit` on its
 * own `hw/` branch, plus one scratch folder of its own. Measured with real codex-cli 0.172.0 and git 2.49 on a throwaway
 * repo (no sign-in; `codex sandbox` with an isolated CODEX_HOME, and `codex --approve-for-me --add-dir … debug
 * prompt-input` for the roots the interactive CLI takes): tmp/next191/727-codex-friction/DELIVERY.md §2.
 *  - Codex makes the worktree's gitdir (`<repo>/.git/worktrees/<name>`, where its `.git` file points) read-only, so even
 *    `git add` fails on `index.lock`.
 *  - A commit writes, and needs, exactly these files and nothing else in that gitdir: `index` (through `index.lock`),
 *    `HEAD.lock` (git locks HEAD to update the branch through it; HEAD itself is never written, and a rename onto it stays
 *    refused), `AUTO_MERGE.lock` (git clears that ref after a commit), `COMMIT_EDITMSG`, `logs/HEAD` (r2, review F2: the
 *    whole gitdir was granted, `config.worktree` and `HEAD` with it). Outside it: `<repo>/.git/objects`, the branch's
 *    loose ref and its `.lock`, and the branch's reflog.
 *  - Each is a separate root: a file root lets that file be written and nothing beside it. Refused, probed: another
 *    lane's branch, `main`, `.git/config`, `.git/hooks`, `config.worktree`, the tree's `HEAD` (no switch, no detach).
 *  - git also tries `packed-refs.lock` and is refused; the commit still succeeds (exit 0). Refused on purpose: packed-refs
 *    holds every branch.
 *  - The branch is only ever the TRUSTED one (r2, review F1): the one Workspace recorded for this pane (its tree's
 *    `isolation.branch`, else the branch a fresh spawn found, `LeafNode.codexTrustedBranch`), never whatever HEAD says
 *    at a later start. A tree on any other branch gets no ref roots and Codex asks.
 * Never added: the main checkout's working tree, $HOME, the agents' settings folders, any other repository. Everything is
 * read from disk and checked: the gitdir must be a direct child of `<common>/worktrees` whose back-link names this folder,
 * and no root may be a symlink. Anything odd gives no roots at all, which is today's behaviour (Codex asks).
 */

export interface CodexWorktreeRoots {
  /** The worktree (Codex's cwd and its own root). */
  tree: string
  /** `<common>/worktrees/<name>`. */
  gitdir: string
  /** The repository's `.git`. */
  common: string
  /** The branch the tree has checked out (null: detached or unreadable). */
  head: string | null
  /** The branch whose ref may be written: `head` when it is the trusted branch, `hw/…` and checked out nowhere else. */
  branch: string | null
  /** This pane's scratch folder (created). */
  scratch: string
  /** What `--add-dir` gets, in this order. */
  roots: string[]
}

export type CodexWorktreeRootsResult = { ok: true; value: CodexWorktreeRoots } | { ok: false; reason: string }

function realOr(path: string): string { try { return realpathSync(path) } catch { return path } }
const isLink = (path: string): boolean => { try { return lstatSync(path).isSymbolicLink() } catch { return false } }
const exists = (path: string): boolean => { try { lstatSync(path); return true } catch { return false } }
/** `child` strictly inside `parent` (both real paths). */
const inside = (parent: string, child: string): boolean => { const r = relative(parent, child); return !!r && !r.startsWith('..') && !isAbsolute(r) }
const firstLine = (file: string): string => readFileSync(file, 'utf8').split(/\r?\n/, 1)[0].trim()

/** git's own refname rules that matter here, plus Workspace's `hw/` namespace. */
export function laneBranchOk(branch: string): boolean {
  if (!branch.startsWith(BRANCH_PREFIX) || branch.length > 200 || branch === BRANCH_PREFIX) return false
  if (!/^[A-Za-z0-9._/-]+$/.test(branch)) return false
  return splitRefName(branch).every((part) => !!part && !part.startsWith('.') && !part.endsWith('.lock') && part !== '..') && !branch.includes('..') && !branch.endsWith('.')
}

function headBranch(headFile: string): string | null {
  try {
    const m = /^ref: refs\/heads\/(.+)$/.exec(firstLine(headFile))
    return m ? m[1] : null
  } catch { return null }
}

/** Branches checked out anywhere in this repository but `gitdir`: the main checkout and every other linked tree. */
function checkedOutElsewhere(common: string, gitdir: string): Set<string> {
  const out = new Set<string>()
  const main = headBranch(join(common, 'HEAD'))
  if (main) out.add(main)
  let names: string[] = []
  try { names = readdirSync(join(common, 'worktrees')) } catch { /* none */ }
  for (const name of names) {
    const dir = join(common, 'worktrees', name)
    if (realOr(dir) === gitdir) continue
    const b = headBranch(join(dir, 'HEAD'))
    if (b) out.add(b)
  }
  return out
}

/** The files a commit writes in the tree's own gitdir (measured; see the header). */
export const GITDIR_COMMIT_FILES = ['index', 'index.lock', 'HEAD.lock', 'AUTO_MERGE.lock', 'COMMIT_EDITMSG', join('logs', 'HEAD')]

/** Each file plain (a regular file, or not there yet) and no folder between it and `base` a link. */
function plainFiles(base: string, files: string[]): boolean {
  return files.every((f) => inside(base, f) && !isLink(f) && (!exists(f) || lstatSync(f).isFile())) &&
    files.every((f) => { for (let d = dirname(f); d !== base && inside(base, d); d = dirname(d)) { if (isLink(d)) return false } return true })
}

interface LinkedWorktree { tree: string; gitdir: string; common: string; head: string | null }

/** `cwd` as a linked worktree whose every link git follows checks out, or why not. Reads only. */
function linkedWorktree(cwd: string, homeIn?: string): { ok: true; value: LinkedWorktree } | { ok: false; reason: string } {
  const tree = realpathSync(cwd)
  const dotGit = join(tree, '.git')
  const st = lstatSync(dotGit)
  if (!st.isFile()) return { ok: false, reason: st.isDirectory() ? 'not a linked worktree (a main checkout)' : 'its .git is not a plain file' }
  const m = /^gitdir: (.+)$/.exec(firstLine(dotGit))
  if (!m) return { ok: false, reason: 'its .git file names no gitdir' }
  const gitdir = realpathSync(resolve(tree, m[1]))
  const worktrees = dirname(gitdir)
  const common = dirname(worktrees)
  if (basename(worktrees) !== 'worktrees' || basename(common) !== '.git') return { ok: false, reason: 'its gitdir is not <repo>/.git/worktrees/<name>' }
  if (isLink(worktrees) || isLink(common) || realOr(common) !== common) return { ok: false, reason: 'its repository path holds a link' }
  // The back-link and the common dir, as git itself reads them: a forged `.git` file cannot borrow another tree's gitdir.
  if (realOr(resolve(gitdir, firstLine(join(gitdir, 'gitdir')))) !== realOr(dotGit)) return { ok: false, reason: "its gitdir's back-link names another folder" }
  if (realOr(resolve(gitdir, firstLine(join(gitdir, 'commondir')))) !== common) return { ok: false, reason: "its gitdir's commondir names another repository" }
  if (!lstatSync(join(common, 'objects')).isDirectory() || !lstatSync(join(common, 'refs', 'heads')).isDirectory()) return { ok: false, reason: 'the repository has no objects or refs' }
  // Never a root at or around the human's own folders, whatever the repository is.
  const home = realOr(homeIn ?? homedir())
  const main = dirname(common)
  if (main === home || main === '/' || inside(main, home)) return { ok: false, reason: 'the repository is the home folder or holds it' }
  for (const forbidden of ['.codex', '.claude', '.agents'].map((d) => join(home, d))) {
    if (common === forbidden || inside(forbidden, common)) return { ok: false, reason: 'the repository is inside an agent settings folder' }
  }
  return { ok: true, value: { tree, gitdir, common, head: headBranch(join(gitdir, 'HEAD')) } }
}

/** The trusted branch for a pane in `tree`: its isolation record's (a tree Workspace made), else what its fresh spawn
 *  recorded. Never read from the tree itself. */
export function trustedCodexBranch(leaf: { isolation?: { mode: string; tree?: string; branch?: string }; codexTrustedBranch?: { tree: string; branch: string } } | null | undefined, tree: string): string | null {
  if (!leaf) return null
  const same = (p: string | undefined) => !!p && realOr(p) === realOr(tree)
  if (leaf.isolation?.mode === 'tree' && same(leaf.isolation.tree) && leaf.isolation.branch) return leaf.isolation.branch
  return leaf.codexTrustedBranch && same(leaf.codexTrustedBranch.tree) ? leaf.codexTrustedBranch.branch : null
}

/** What a FRESH Codex spawn in `cwd` records as its trusted branch (before its agent runs), or null. */
export function codexSpawnBranch(cwd: string, now = Date.now()): { tree: string; branch: string; at: number } | null {
  try {
    const w = linkedWorktree(cwd)
    if (!w.ok || !w.value.head || !laneBranchOk(w.value.head) || checkedOutElsewhere(w.value.common, w.value.gitdir).has(w.value.head)) return null
    return { tree: w.value.tree, branch: w.value.head, at: now }
  } catch { return null }
}

/**
 * The roots for a Codex started in `cwd`, or why there are none. Reads only; creates the scratch folder when `create`.
 * `trustedBranch` (`trustedCodexBranch`) is the only branch whose ref may become writable. `home` and `tmp` are for tests.
 */
export function codexWorktreeRoots(cwd: string, opts: { trustedBranch?: string | null; create?: boolean; home?: string; tmp?: string } = {}): CodexWorktreeRootsResult {
  try {
    const w = linkedWorktree(cwd, opts.home)
    if (!w.ok) return w
    const { tree, gitdir, common, head } = w.value
    const home = realOr(opts.home ?? homedir())
    const gitdirFiles = GITDIR_COMMIT_FILES.map((f) => join(gitdir, f))
    if (!plainFiles(gitdir, gitdirFiles)) return { ok: false, reason: 'a file git writes in its gitdir is not a plain file' }
    const roots = [...gitdirFiles, join(common, 'objects')]
    let branch = head && head === opts.trustedBranch && laneBranchOk(head) && !checkedOutElsewhere(common, gitdir).has(head) ? head : null
    if (branch) {
      const ref = join(common, 'refs', 'heads', ...splitRefName(branch))
      const files = [ref, `${ref}.lock`, join(common, 'logs', 'refs', 'heads', ...splitRefName(branch))]
      if (plainFiles(common, files)) roots.push(...files)
      else branch = null
    }
    const scratch = laneScratchPath(tree, opts.tmp)
    if (opts.create) makeLaneScratch(scratch)
    // The scratch folder must be exactly where we put it, a real folder: never a link the agent swapped in.
    if (exists(scratch) && (isLink(scratch) || !lstatSync(scratch).isDirectory() || realOr(scratch) !== scratch)) return { ok: false, reason: 'its scratch folder is not a plain folder' }
    roots.push(scratch)
    for (const r of roots) {
      if (r === home || inside(r, home)) return { ok: false, reason: `a root would hold the home folder: ${r}` }
      if (r !== scratch && !inside(common, r)) return { ok: false, reason: `a root left the repository: ${r}` }
    }
    return { ok: true, value: { tree, gitdir, common, head, branch, scratch, roots } }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message.split('\n')[0] : String(err) }
  }
}

const CONTROL = /[\x00-\x1f\x7f]/

/** ` --add-dir '<root>'` for each root, quoted for the POSIX shell it is typed into; null when a root can't be typed safely. */
export function codexAddDirFlags(roots: string[], platform: NodeJS.Platform): string | null {
  if (platform === 'win32' || !roots.length || roots.some((r) => CONTROL.test(r))) return null
  return roots.map((r) => ` --add-dir '${r.replace(/'/g, `'\\''`)}'`).join('')
}

/** The first brief's line: where scratch goes and that commits work. */
export function codexScratchBriefLine(cwd: string): string | null {
  const r = codexWorktreeRoots(cwd, { trustedBranch: codexSpawnBranch(cwd)?.branch })
  if (!r.ok) return null
  const commit = r.value.branch ? `git add and git commit on ${r.value.branch} work without asking (another branch, a switch or a detach still asks)` : 'git add works without asking; a commit asks, because this tree is not on its own hw/ branch'
  return `Codex can write this tree, its git metadata and one scratch folder: ${commit}. Put scratch files (logs, scripts, test data) in ${r.value.scratch}, never in the tree or /tmp.`
}
