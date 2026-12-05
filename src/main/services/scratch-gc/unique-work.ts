import { execFile } from './children'
import { createHash } from 'crypto'
import { copyFile, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, join, relative } from 'path'
import { isUnder } from './selector'
import { TOOLCHAIN_STORE_ROOT } from '../lane-copy/plan'

/**
 * 231-r2: "make sure we don't lose any work" (founder, binding). Before a pass may delete a lane copy it
 * must PROVE the copy holds nothing that exists nowhere else. Verifier D (26 Sep) showed the gap: a copy
 * whose lane had STAGED was deleted whatever it held — a git worktree with uncommitted + untracked edits,
 * and a clone with an unpushed commit, both went.
 *
 * The proof, for a copy at `copy`:
 *  1. Every git repo or worktree inside it (a `.git` dir or file, at any depth — 231-r3):
 *     - `git status --porcelain --untracked-files=all` is clean, and every git-IGNORED non-empty file is byte-equal
 *       to the base's same path — node_modules included (231-r3/r4: a dir name is not proof);
 *     - a clone: no commit that lives only in the reflog (231-r4);
 *     - its commits survive the delete: a repo whose object store is INSIDE the copy (a clone) needs every
 *       branch, tag and HEAD commit on a remote-tracking ref and an empty stash; a worktree of a repo
 *       elsewhere needs its HEAD on some branch/tag/remote of that repo (branches are never deleted).
 *  2. Everything else (when the copy root is not itself a repo; `.git` and node_modules included): byte-equal to its registered `base` plus
 *     the lane's delivered patch (sha checked). No base, no patch where one is needed, a patch that does not
 *     apply, a changed file the patch does not explain → not proven.
 * Anything unproven is `unknown`. 231-r4: the result only WORDS the report line — no verdict makes an hw copy deletable
 * by a pass (PM ruling); the human decides from the list.
 */

export type WorkVerdict = 'none' | 'found' | 'unknown'
export interface WorkProof { verdict: WorkVerdict; why: string }
export interface LaneDelivery { patch: string; sha: string | null }
export interface ProveInput { copy: string; base?: string | null; delivery?: LaneDelivery | null }

interface Run { code: number | null; stdout: string; stderr: string }
const EXEC_MS = 30_000
function run(cmd: string, args: string[], cwd?: string, timeout = EXEC_MS): Promise<Run> {
  return new Promise((resolve) => {
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' }
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[k]
    execFile(cmd, args, { cwd, timeout, maxBuffer: 64 * 1024 * 1024, env }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: number | string; killed?: boolean }) | null
      resolve({ code: !e ? 0 : typeof e.code === 'number' && !e.killed ? e.code : null, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })
}
const git = (root: string, ...args: string[]) => run('git', ['-C', root, ...args])

/**
 * 231-r4: nothing is exempt by name any more. r3 skipped node_modules/.venv/__pycache__ unexamined and Verifier D hid an
 * in-place dependency edit and `node_modules/.notes/findings.md` there. Every file is compared with the base. The one
 * thing taken as-is is a `node_modules` that is a symlink into the app's shared toolchain store (`TOOLCHAIN_STORE_ROOT/<sha>`):
 * that store is not inside the copy and is not deleted with it.
 */
/** The whole-tree `.git` search: no depth limit, no pruning. Not finishing in time is not a proof. */
const FIND_MS = 300_000

/**
 * The automatic pass's gate: does `path` hold git history anywhere, at any depth? By CONTENT, not by name:
 *  - a `.git` entry (dir, or a gitdir-pointer file);
 *  - any directory with a `HEAD` next to `objects/` and `refs/` directories — a bare repo under any name (231-r5).
 *    231-r6: `HEAD` may be a symlink (git accepts one; Verifier D's `x.git`);
 *  - 231-r6: a git BUNDLE — a whole history in one file, whatever its name (`# v2 git bundle` / `# v3 git bundle` header).
 * Links are not followed. A walk that fails or runs past its time is `unknown`.
 */
export async function containsGit(path: string, budgetMs = FIND_MS): Promise<'yes' | 'no' | 'unknown'> {
  const st = await lstat(path).catch(() => null)
  if (!st) return 'unknown'
  if (st.isSymbolicLink()) return 'unknown'
  if (st.isFile()) return (await isGitBundle(path)) === false ? 'no' : 'yes'
  if (!st.isDirectory()) return 'no'
  const deadline = Date.now() + budgetMs
  const walk = async (dir: string): Promise<'yes' | 'no' | 'unknown'> => {
    if (Date.now() > deadline) return 'unknown'
    let names: string[]
    try { names = await readdir(dir) } catch { return 'unknown' }
    if (names.includes('.git')) return 'yes'
    if (names.includes('HEAD') && names.includes('objects') && names.includes('refs')) {
      const [head, objects, refs] = await Promise.all(['HEAD', 'objects', 'refs'].map((n) => lstat(join(dir, n)).catch(() => null)))
      if ((head?.isFile() || head?.isSymbolicLink()) && objects?.isDirectory() && refs?.isDirectory()) return 'yes'
    }
    for (const n of names) {
      const p = join(dir, n)
      const e = await lstat(p).catch(() => null)
      if (!e) return 'unknown'
      if (e.isDirectory()) { const r = await walk(p); if (r !== 'no') return r; continue }
      if (e.isFile() && e.size >= BUNDLE_MIN) { const b = await isGitBundle(p); if (b !== false) return b === null ? 'unknown' : 'yes' }
    }
    return 'no'
  }
  return walk(path)
}

const BUNDLE_MIN = 16
/** A git bundle starts with `# v2 git bundle` or `# v3 git bundle`. True / false, null when it could not be read. */
async function isGitBundle(file: string): Promise<boolean | null> {
  let fh
  try {
    fh = await open(file, 'r')
    const buf = Buffer.alloc(16)
    const { bytesRead } = await fh.read(buf, 0, 16, 0)
    return /^# v[23] git bundle/.test(buf.subarray(0, bytesRead).toString('latin1'))
  } catch { return null } finally { await fh?.close().catch(() => {}) }
}

const found = (why: string): WorkProof => ({ verdict: 'found', why })
const unknown = (why: string): WorkProof => ({ verdict: 'unknown', why })

/**
 * Every `.git` under the copy, at ANY depth (231-r3: `-maxdepth 6` hid a repo 8 levels down whose only commit then went
 * with the copy). Nothing pruned, links not followed. A search that errors or times out is null → not proven.
 */
async function findRepos(copy: string): Promise<string[] | null> {
  const r = await run('find', [copy, '-name', '.git', '-print'], undefined, FIND_MS)
  if (r.code !== 0) return null
  return r.stdout.split('\n').filter(Boolean).map((p) => dirname(p)).sort((a, b) => a.length - b.length)
}

/**
 * A git-ignored file is reproducible only if it is empty, under an exempt dir, or byte-equal to the base's same path.
 * Returns the first that is not, or null.
 */
async function unexplainedIgnored(root: string, copy: string, base: string | null | undefined, paths: string[]): Promise<WorkProof | null> {
  for (const p of paths) {
    const abs = join(root, p.replace(/\/$/, ''))
    const rel = relative(copy, abs)
    if (await isStoreLink(abs)) continue
    const st = await lstat(abs).catch(() => null)
    if (!st) return unknown(`cannot read the ignored ${rel}`)
    if (st.isDirectory()) {
      const files = await filesUnder(abs, rel)
      if (!files) return unknown(`cannot walk the ignored ${rel}`)
      for (const f of files) {
        const r = await ignoredFileProof(join(copy, f), f, base)
        if (r) return r
      }
      continue
    }
    const r = await ignoredFileProof(abs, rel, base)
    if (r) return r
  }
  return null
}

/** A `node_modules` symlink into the app's toolchain store (resolved, not by string). */
async function isStoreLink(abs: string): Promise<boolean> {
  const st = await lstat(abs).catch(() => null)
  if (!st?.isSymbolicLink()) return false
  const real = await realpath(abs).catch(() => null)
  const store = await realpath(TOOLCHAIN_STORE_ROOT).catch(() => null)
  return !!real && !!store && isUnder(real, store) && real !== store
}

async function ignoredFileProof(abs: string, rel: string, base: string | null | undefined): Promise<WorkProof | null> {
  const st = await lstat(abs).catch(() => null)
  if (!st) return unknown(`cannot read the ignored ${rel}`)
  if (st.isSymbolicLink()) return found(`a git-ignored link ${rel}`)
  if (!st.isFile()) return found(`a git-ignored special file ${rel}`)
  if (st.size === 0) return null
  if (!base) return found(`git-ignored ${rel} and no base to show it is reproducible`)
  if (!(await sameBytes(abs, join(base, rel)))) return found(`git-ignored ${rel} is not in its base as-is`)
  return null
}

async function proveRepo(root: string, copy: string, base: string | null | undefined): Promise<WorkProof | null> {
  // `traditional` + `-uall` lists every ignored FILE (not just the ignored dir), so nothing hides under a dir name.
  const st = await git(root, 'status', '--porcelain=v1', '--untracked-files=all', '--ignored=traditional')
  if (st.code !== 0) return unknown(`git status failed in ${root}: ${st.stderr.trim().split('\n')[0] ?? ''}`)
  const lines = st.stdout.split('\n').filter(Boolean)
  const changed = lines.filter((l) => !l.startsWith('!! '))
  if (changed.length) return found(`${changed.length} uncommitted/untracked in ${relative(copy, root) || '.'} (${changed[0].slice(3)})`)
  const ign = await unexplainedIgnored(root, copy, base, lines.filter((l) => l.startsWith('!! ')).map((l) => unquote(l.slice(3))))
  if (ign) return ign
  const common = await git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir')
  if (common.code !== 0) return unknown(`git rev-parse failed in ${root}`)
  const commonReal = await realpath(common.stdout.trim()).catch(() => null)
  if (!commonReal) return unknown(`cannot resolve the git dir of ${root}`)
  const copyReal = await realpath(copy).catch(() => copy)
  if (isUnder(commonReal, copyReal)) {
    // The object store dies with the copy: every local commit must be on a remote-tracking ref.
    const head = await git(root, 'rev-parse', '-q', '--verify', 'HEAD')
    const lost = await git(root, 'rev-list', '--max-count=1', '--branches', '--tags', ...(head.code === 0 ? ['HEAD'] : []), '--not', '--remotes')
    if (lost.code !== 0) return unknown(`git rev-list failed in ${root}`)
    if (lost.stdout.trim()) return found(`commit ${lost.stdout.trim().slice(0, 9)} in ${relative(copy, root) || '.'} is on no remote`)
    const stash = await git(root, 'stash', 'list')
    if (stash.code !== 0) return unknown(`git stash list failed in ${root}`)
    if (stash.stdout.trim()) return found(`a stash in ${relative(copy, root) || '.'}`)
    // 231-r4: a commit reset/amended/rebased away (or on a deleted branch) lives only in the reflog, which dies with the copy.
    const reflog = await git(root, 'rev-list', '--max-count=1', '--reflog', '--not', '--remotes')
    if (reflog.code !== 0) return unknown(`git rev-list --reflog failed in ${root}`)
    if (reflog.stdout.trim()) return found(`commit ${reflog.stdout.trim().slice(0, 9)} in ${relative(copy, root) || '.'} survives only in the reflog`)
  } else {
    // A worktree of a repo elsewhere: its branch and the repo stay; only a HEAD on no ref would be lost.
    const lost = await git(root, 'rev-list', '--max-count=1', 'HEAD', '--not', '--branches', '--tags', '--remotes')
    if (lost.code !== 0) return unknown(`git rev-list failed in ${root}`)
    if (lost.stdout.trim()) return found(`HEAD ${lost.stdout.trim().slice(0, 9)} of the worktree ${relative(copy, root) || '.'} is on no branch`)
  }
  return null
}

/** `git status` quotes paths with unusual characters ("a b.txt"); undo the simple cases, else keep it (lstat fails → unknown). */
function unquote(p: string): string {
  if (!p.startsWith('"')) return p
  try { return JSON.parse(p) as string } catch { return p }
}

async function sha256(file: string): Promise<string | null> {
  try { return createHash('sha256').update(await readFile(file)).digest('hex') } catch { return null }
}

/** Files a unified diff creates or changes (`+++ b/<path>`), -p1. */
export function patchTargets(text: string): string[] {
  const out = new Set<string>()
  for (const line of text.split('\n')) {
    const m = /^\+\+\+ (\S+)/.exec(line)
    if (m && m[1] !== '/dev/null') out.add(m[1].replace(/^[^/]+\//, ''))
  }
  return [...out]
}

async function filesUnder(dir: string, rel: string): Promise<string[] | null> {
  const out: string[] = []
  const walk = async (d: string, r: string): Promise<boolean> => {
    let names: string[]
    try { names = await readdir(d) } catch { return false }
    for (const n of names) {
      const p = join(d, n), q = r ? `${r}/${n}` : n
      const st = await lstat(p).catch(() => null)
      if (!st) return false
      if (st.isDirectory()) { if (!(await walk(p, q))) return false } else out.push(q)
    }
    return true
  }
  return (await walk(dir, rel)) ? out : null
}

/** Relative paths in `copy` that are not byte-equal to `base` (changed, or only in the copy). Null = diff failed. */
async function divergence(base: string, copy: string): Promise<string[] | null> {
  // 231-r3: only the exempt dirs are skipped. `.git` is compared too: a repo in the copy that the base lacks is divergence.
  // 231-r4: nothing skipped — node_modules too (an in-place dependency edit is work). `.git` included (r3).
  const args = ['-rq', base, copy]
  const r = await run('diff', args, undefined, 120_000)
  if (r.code !== 0 && r.code !== 1) return null
  const out: string[] = []
  for (const line of r.stdout.split('\n').filter(Boolean)) {
    let m = /^Files (.+) and (.+) differ$/.exec(line)
    if (m) { out.push(relative(copy, m[2])); continue }
    m = /^Only in (.+): (.+)$/.exec(line)
    if (m) {
      if (!isUnder(m[1], copy)) continue // only in the base: the copy lost it, nothing unique
      const p = join(m[1], m[2])
      const st = await lstat(p).catch(() => null)
      if (!st) return null
      if (st.isDirectory()) { const fs = await filesUnder(p, relative(copy, p)); if (!fs) return null; out.push(...fs) } else out.push(relative(copy, p))
      continue
    }
    return null // "File x is a directory while …", special files: not something to reason about
  }
  return out
}

async function sameBytes(a: string, b: string): Promise<boolean> {
  try { const [x, y] = await Promise.all([readFile(a), readFile(b)]); return x.equals(y) } catch { return false }
}

export async function proveNoUniqueWork(input: ProveInput): Promise<WorkProof> {
  const { copy } = input
  const st = await lstat(copy).catch(() => null)
  if (!st) return unknown('cannot lstat the copy')
  if (st.isSymbolicLink() || !st.isDirectory()) return unknown('not a real directory (a link or a file)')
  const repos = await findRepos(copy)
  if (!repos) return unknown('could not search the copy for git repositories')
  for (const root of repos) {
    const p = await proveRepo(root, copy, input.base)
    if (p) return p
  }
  // The copy root is a repo: git accounted for every file in it (tracked, untracked, ignored).
  if (repos.includes(copy)) return { verdict: 'none', why: `clean: ${repos.length} git repo${repos.length === 1 ? '' : 's'}, every commit on another ref` }
  if (repos.length) return unknown(`${repos.length} git repo(s) inside a non-repo copy: the files around them are not proven`)
  if (!input.base) return unknown('no registered base to compare with')
  const baseSt = await lstat(input.base).catch(() => null)
  if (!baseSt?.isDirectory()) return unknown(`its base ${input.base} is gone`)
  const diverged = await divergence(input.base, copy)
  if (!diverged) return unknown(`could not compare with ${input.base}`)
  if (!diverged.length) return { verdict: 'none', why: `byte-equal to its base ${input.base}` }
  if (!input.delivery) return found(`${diverged.length} file(s) differ from its base and the lane delivered no patch (${diverged[0]})`)
  const { patch, sha } = input.delivery
  const actual = await sha256(patch)
  if (!actual) return unknown(`cannot read the delivered patch ${patch}`)
  if (sha && actual.toLowerCase() !== sha.toLowerCase()) return unknown(`the delivered patch changed since delivery (sha ${actual.slice(0, 12)}…)`)
  const targets = new Set(patchTargets(await readFile(patch, 'utf8')))
  const unexplained = diverged.filter((f) => !targets.has(f))
  if (unexplained.length) return found(`${unexplained.length} file(s) differ from base + the lane patch (${unexplained.slice(0, 3).join(', ')})`)
  // Rebuild base + patch for the files it touches, in a private temp dir, and compare byte for byte.
  const work = await mkdtemp(join(tmpdir(), 'hw-janitor-proof-'))
  try {
    for (const f of targets) {
      const from = join(input.base, f)
      if (await lstat(from).then((s) => s.isFile()).catch(() => false)) { await mkdir(dirname(join(work, f)), { recursive: true }); await copyFile(from, join(work, f)) }
    }
    const applied = await run('patch', ['-p1', '-s', '-f', '-d', work, '-i', patch])
    if (applied.code !== 0) return unknown(`the lane patch does not apply to its base (${applied.stdout.trim().split('\n')[0] ?? ''})`)
    for (const f of diverged) if (!(await sameBytes(join(copy, f), join(work, f)))) return found(`${f} differs from base + the lane patch`)
    return { verdict: 'none', why: `equals its base + the delivered patch (${diverged.length} file(s))` }
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {})
  }
}
