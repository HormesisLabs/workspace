import { execFile } from 'child_process'
import { randomBytes } from 'crypto'
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join, posix, relative, resolve, sep } from 'path'
import { laneBaseRef, type LaneKeptWork, type LaneShippedIn } from '../../../shared/lanes'
import { gitEnv, gitHookArgs } from '../worker-trees/git-env'
import type { GitRun } from '../worker-trees/host'
import { laneFileStem, type LaneRecord } from './schema'

/**
 * 482: what a lane's work is, in git, and whether it shipped. Read-only except `keepLaneWork` (refs under
 * `refs/hw-kept/` and a bundle file). Every answer comes from git objects; nothing here guesses:
 *
 *  - `findShipped`: the lane's PASSED commit is in a release commit on the base branch (`release: release322 …`) or a
 *    merge into it (`commit`), or a patch with the same files and content is (`same-content`: the delivery's diff
 *    reverse-applies on that commit's tree and not on its first parent's, and the commit changed every file of it).
 *    Not found → null, and the lane stays open.
 *  - `laneWorkFacts`: the branch tip's commits that no base branch, tag or release branch reaches, and the uncommitted
 *    changes in its worktree. A close or a drop is refused while either exists (unless the drop keeps them).
 *  - `keepLaneWork`: pins the tip (and a commit of the uncommitted changes) under `refs/hw-kept/<lane>/` and writes a
 *    bundle of everything the base does not have.
 */

export interface LaneWorkFacts {
  /** The repository's main checkout (null: no repository found, nothing to check). */
  repo: string | null
  branch: string | null
  /** The branch's CURRENT tip (work committed after the delivery counts). */
  tip: string | null
  baseRef: string | null
  /** The worktree holding the branch, when one does. */
  tree: string | null
  /** Commits on the tip that nothing released reaches, newest first (short sha + subject). */
  unreleased: Array<{ sha: string; subject: string }>
  /** `git status --porcelain` lines of the worktree, untracked files included. */
  uncommitted: string[]
  /** The lane's shipped proof when it is already known (its passed commit's content), used to discount its commits. */
  shipped: LaneShippedIn | null
  /** git could not be read: fail closed (no close, no drop without keepWork). */
  error?: string
}

export interface ShipProofInput {
  git: GitRun
  repo: string
  /** The branch the work ships on (`refs/heads/main`). */
  baseRef: string
  /** The passed commit, for a branch lane. */
  head?: string | null
  /** The delivered diff, for a patch lane (or computed from `head`). */
  patchText?: string | null
  /** Only commits after this (epoch ms) are candidates; a day of slack is added. */
  since: number
  /** Temp folder for the index and the patch file. */
  scratch?: string
  /** A git with an extra environment (the temp index); the live one is `gitWithEnv`. */
  gitEnvRun?: GitEnvRun
}

export type GitEnvRun = (cwd: string, args: string[], env: Record<string, string>, timeoutMs?: number) => Promise<{ ok: boolean; out: string; err: string }>

export const gitWithEnv: GitEnvRun = (cwd, args, env, timeoutMs = 60_000) => new Promise((resolve) => {
  execFile('git', [...gitHookArgs(), ...args], { cwd, env: { ...gitEnv(), ...env }, timeout: timeoutMs, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }, (e, out, err) =>
    resolve({ ok: !e, out: String(out ?? ''), err: String(err ?? e ?? '') }))
})

const DAY = 86_400_000
const CANDIDATE_CAP = 400

/** A release commit's name, from its subject (`release: release322 (alpha RC34) — …` → `release322`). */
export function releaseName(subject: string): string | null {
  const m = /^release:\s*([A-Za-z0-9._-]+)/i.exec(subject.trim())
  return m ? m[1] : null
}

/** The files a unified diff touches (both sides of a rename). */
export function patchFiles(patch: string): string[] {
  const out = new Set<string>()
  for (const m of patch.matchAll(/^diff --git a\/(.*?) b\/(.*?)$/gm)) { out.add(m[1]); out.add(m[2]) }
  return [...out]
}

/** Lane evidence (`tmp/<train>/<lane>/`: BRIEF, PROGRESS, DELIVERY, logs) is committed on a lane's branch but never
 *  ships: a release commit stages only source. These paths are left out of the file set and the content check. */
export const EVIDENCE_PATH = /^tmp\//

/** The diff without its evidence files (whole `diff --git` blocks). */
export function shippableDiff(patch: string): string {
  const blocks = patch.split(/^(?=diff --git )/m)
  return blocks.filter((b) => {
    const m = /^diff --git a\/(.*?) b\/(.*?)$/m.exec(b)
    return !m || !(EVIDENCE_PATH.test(m[1]) && EVIDENCE_PATH.test(m[2]))
  }).join('')
}

interface Candidate { sha: string; parents: string[]; at: number; subject: string }

async function candidates(git: GitRun, repo: string, baseRef: string, since: number): Promise<Candidate[] | null> {
  const sinceIso = new Date(Math.max(0, since - DAY)).toISOString()
  const log = await git(repo, ['log', '--first-parent', `--max-count=${CANDIDATE_CAP}`, `--since=${sinceIso}`, '--format=%H%x1f%P%x1f%ct%x1f%s%x1e', baseRef, '--'], 30_000)
  if (!log.ok) return null
  return log.out.split('\x1e').map((s) => s.trim()).filter(Boolean).map((row) => {
    const [sha, parents, ct, subject] = row.split('\x1f')
    return { sha, parents: parents ? parents.split(' ').filter(Boolean) : [], at: Number(ct) * 1000, subject: subject ?? '' }
  }).filter((c) => /^[0-9a-f]{40,64}$/.test(c.sha) && (c.parents.length >= 2 || releaseName(c.subject) !== null)).reverse()
}

/** Does `patch` reverse-apply on `commit`'s tree (its content is there)? Run on a temp index, never a worktree. */
async function contentIn(run: GitEnvRun, repo: string, commit: string, patchFile: string, scratch: string): Promise<boolean | null> {
  const index = join(scratch, `idx-${randomBytes(6).toString('hex')}`)
  try {
    const env = { GIT_INDEX_FILE: index }
    const read = await run(repo, ['read-tree', commit], env)
    if (!read.ok) return null
    const check = await run(repo, ['apply', '--cached', '--check', '--reverse', '--whitespace=nowarn', patchFile], env)
    return check.ok
  } finally { try { rmSync(index, { force: true }) } catch { /* scratch */ } }
}

/** 482: where the lane's passed work shipped, or null (not found: the lane stays open). */
export async function findShipped(i: ShipProofInput): Promise<LaneShippedIn | null> {
  const list = await candidates(i.git, i.repo, i.baseRef, i.since)
  if (!list?.length) return null
  if (i.head) {
    for (const c of list) {
      const anc = await i.git(i.repo, ['merge-base', '--is-ancestor', i.head, c.sha], 10_000)
      if (anc.ok) return { release: releaseName(c.subject), sha: c.sha, at: c.at, how: 'commit' }
    }
  }
  let patch = i.patchText ?? null
  if (!patch && i.head) {
    const mb = await i.git(i.repo, ['merge-base', i.baseRef, i.head], 10_000)
    if (!mb.ok || !mb.out.trim()) return null
    const diff = await i.git(i.repo, ['diff', '--binary', '--no-color', '--no-ext-diff', mb.out.trim(), i.head, '--'], 30_000)
    if (!diff.ok) return null
    patch = diff.out
  }
  patch = patch ? shippableDiff(patch) : null
  if (!patch || !patch.trim()) return null
  const files = patchFiles(patch)
  if (!files.length) return null
  const scratch = i.scratch ?? join(tmpdir(), 'hw-ship-proof')
  mkdirSync(scratch, { recursive: true })
  const patchFile = join(scratch, `p-${randomBytes(6).toString('hex')}.diff`)
  writeFileSync(patchFile, patch.endsWith('\n') ? patch : `${patch}\n`)
  const run = i.gitEnvRun ?? gitWithEnv
  try {
    for (const c of list) {
      const changed = await i.git(i.repo, ['diff', '--name-only', '-z', '--no-renames', c.parents[0], c.sha, '--'], 30_000)
      if (!changed.ok) continue
      const set = new Set(changed.out.split('\0').filter(Boolean))
      // The same file set: every file the delivery touched changed in this commit.
      if (!files.every((f) => set.has(f))) continue
      if (await contentIn(run, i.repo, c.sha, patchFile, scratch) !== true) continue
      // ... and this commit brought it (its first parent does not already hold it).
      if (await contentIn(run, i.repo, c.parents[0], patchFile, scratch) !== false) continue
      return { release: releaseName(c.subject), sha: c.sha, at: c.at, how: 'same-content' }
    }
    return null
  } finally { try { rmSync(patchFile, { force: true }) } catch { /* scratch */ } }
}

// ── 694 5a r4/r5: the read-only merged report's check (`service.mergedReport`). It closes nothing; the work check
//    and `findShipped` above and below are base 482's, unchanged. ─────────────────────────────────────────────

/** 694 5a: a named release that holds a commit: a founder or public build tag (`founder.347`, `release347`,
 *  `public-1.0.5`, `v1.0.5`, `release/…`). A merge into the base is not one: merged is not released. */
export const RELEASE_TAG = /^(?:founder[.-]?\d[\w.-]*|public[.-]?\d[\w.-]*|v\d+\.\d+\.\d+[\w.-]*|release[-/.][\w./-]+)$/i

/** The oldest release tag that holds `sha`, else null. */
export async function releaseTagOf(git: GitRun, repo: string, sha: string): Promise<string | null> {
  const tags = await git(repo, ['tag', '--contains', sha, '--sort=creatordate'], 10_000)
  if (!tags.ok) return null
  return tags.out.split('\n').map((t) => t.trim()).find((t) => RELEASE_TAG.test(t)) ?? null
}

/** 694 5a: the merged check's answer, or why there is none. */
export type MergedProof = { proof: LaneShippedIn; why?: undefined } | { proof: null; why: string }

/** The commit a ref points at now, or null. */
async function tipOf(git: GitRun, repo: string, ref: string): Promise<string | null> {
  const t = await git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], 10_000)
  return t.ok ? t.out.trim() || null : null
}

/** 694 5a: the remote-tracking counterpart of a local base branch (`refs/heads/main` → `refs/remotes/origin/main`) when
 *  it is strictly NEWER: it exists, is another commit, and the local base is its ancestor. An older or diverged one
 *  never overrules the local base. Measured on 24 Nov: BirdBite's local `main` had not moved since 22 Aug (1 515
 *  commits behind `origin/main`), so its lanes merged on the remote read as never merged. */
export async function remoteBaseOf(git: GitRun, repo: string, baseRef: string): Promise<string | null> {
  const m = /^refs\/heads\/(.+)$/.exec(baseRef)
  if (!m) return null
  const remote = `refs/remotes/origin/${m[1]}`
  const [local, far] = await Promise.all([tipOf(git, repo, baseRef), tipOf(git, repo, remote)])
  if (!far || far === local) return null
  if (local && !(await git(repo, ['merge-base', '--is-ancestor', local, far], 10_000)).ok) return null
  return remote
}

const shortRef = (ref: string) => ref.replace(/^refs\/(heads|remotes)\//, '')

/**
 * 694 5a: the merged report's check (it closes nothing): the lane's delivered commit is an ANCESTOR of the target tip,
 * the base branch's tip or its `origin/` counterpart when that is strictly newer (merged and pushed, local not pulled
 * yet). A squash, a cherry-pick or the same content is not merged here.
 *  - Read on still tips: both tips are read first and again last; a tip that moved meanwhile is no answer this time.
 *  - It names the commit that BROUGHT the commit in: the first merge or release commit on the target's first-parent
 *    line that holds it and whose first parent does not (else the commit itself: a fast-forward). `release` is that
 *    commit's release name or a release tag that holds it, else null: merged is not released.
 */
export async function proveMerged(i: ShipProofInput): Promise<MergedProof> {
  if (!i.head) return { proof: null, why: 'no delivered commit (a patch lane)' }
  const head = i.head
  const m = /^refs\/heads\/(.+)$/.exec(i.baseRef)
  const remoteRef = m ? `refs/remotes/origin/${m[1]}` : null
  const tips = async () => ({ local: await tipOf(i.git, i.repo, i.baseRef), remote: remoteRef ? await tipOf(i.git, i.repo, remoteRef) : null })
  const holds = async (a: string, b: string) => (await i.git(i.repo, ['merge-base', '--is-ancestor', a, b], 10_000)).ok
  const before = await tips()
  if (!before.local) return { proof: null, why: `${shortRef(i.baseRef)} could not be read` }
  const newer = !!before.remote && before.remote !== before.local && await holds(before.local, before.remote)
  const target = newer ? before.remote! : before.local
  const on = shortRef(newer ? remoteRef! : i.baseRef)
  if (!(await holds(head, target))) return { proof: null, why: `${head.slice(0, 9)} is not in ${on}` }
  let by: { sha: string; at: number; subject: string } | null = null
  for (const c of await candidates(i.git, i.repo, target, i.since) ?? []) {
    if (await holds(head, c.sha) && !(c.parents[0] && await holds(head, c.parents[0]))) { by = c; break }
  }
  if (!by) {
    const meta = await i.git(i.repo, ['log', '-1', '--format=%ct%x1f%s', head, '--'], 10_000)
    const [ct, subject] = meta.ok ? meta.out.trim().split('\x1f') : ['0', '']
    by = { sha: head, at: Number(ct) * 1000, subject: subject ?? '' }
  }
  const release = releaseName(by.subject) ?? await releaseTagOf(i.git, i.repo, by.sha)
  const after = await tips()
  if (after.local !== before.local || after.remote !== before.remote) return { proof: null, why: `${on} moved while it was checked; asked again next time` }
  return { proof: { release, sha: by.sha, at: by.at, how: 'commit', on } }
}

/**
 * 694 5a r4: the merged check for a lane's CURRENT delivery, as the read-only report asks it: its delivered commit
 * (`artifacts.branch.head`, which a branch delivery also records as `artifacts.sha`) in its repository, against its
 * base. A patch lane has no commit to look for: never reported merged. Nothing is cached.
 */
export async function laneMergedCheck(r: LaneRecord, git: GitRun): Promise<MergedProof> {
  const b = r.artifacts.branch
  if (!b) return { proof: null, why: 'a patch lane: no commit to look for' }
  if (!b.head || r.artifacts.sha !== b.head) return { proof: null, why: 'its delivery is not one commit' }
  if (!b.main || !existsSync(b.main)) return { proof: null, why: `its repository ${b.main ?? '?'} is not on this machine` }
  return proveMerged({ git, repo: b.main, baseRef: laneBaseRef(b), head: b.head, since: r.createdAt })
}

/** 717: an open lane the installed build holds: its delivered commit and its branch tip. */
export interface InstalledWork { sha: string; tip: string }

/**
 * 717: is the lane's work in the installed build (`commit`)? Both the delivered commit AND the branch's current tip
 * (work committed after the delivery counts) must be its ancestors. A patch lane, another repository (the commit is
 * not in it) or any unreadable answer: null. Read only.
 */
export async function installedCheck(r: LaneRecord, git: GitRun, commit: string): Promise<InstalledWork | null> {
  const b = r.artifacts.branch
  if (!b?.head || r.artifacts.sha !== b.head || !b.main || !existsSync(b.main)) return null
  const held = async (sha: string) => (await git(b.main, ['merge-base', '--is-ancestor', sha, commit], 10_000)).ok
  const tip = await tipOf(git, b.main, `refs/heads/${b.name}`)
  return tip && await held(b.head) && await held(tip) ? { sha: b.head, tip } : null
}

export interface LaneWorkInput {
  git: GitRun
  /** The owner pane's tree record, when it has one. */
  isolation?: { branch?: string; main?: string; tree?: string } | null
  /** The repository of a folder (`repoFacts(dir).main`). */
  repoOf(dir: string): Promise<string | null>
  /** The lane's shipped proof (`findShipped`), asked only when there are unreleased commits. */
  shipped?(repo: string, baseRef: string): Promise<LaneShippedIn | null>
}

/** The branch a lane's work is on: the delivered one, else its owner's tree's, else an automatic lane's own name. */
export function laneBranchName(r: LaneRecord, isolation?: { branch?: string } | null): string | null {
  return r.artifacts.branch?.name ?? isolation?.branch ?? (r.auto && r.id.startsWith('auto/') ? `hw/${r.id.slice('auto/'.length)}` : null)
}

async function defaultBaseRef(git: GitRun, repo: string, r: LaneRecord): Promise<string | null> {
  if (r.artifacts.branch) return laneBaseRef(r.artifacts.branch)
  const tries = [r.target ? (r.target.startsWith('origin/') ? `refs/remotes/${r.target}` : `refs/heads/${r.target}`) : null, 'refs/heads/main', 'refs/heads/master'].filter((x): x is string => !!x)
  for (const ref of tries) if ((await git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], 10_000)).ok) return ref
  return null
}

/** 482: the lane's unreleased commits and uncommitted changes. A repository or branch that does not exist holds nothing. */
export async function laneWorkFacts(r: LaneRecord, i: LaneWorkInput): Promise<LaneWorkFacts> {
  const none = (repo: string | null, extra: Partial<LaneWorkFacts> = {}): LaneWorkFacts => ({ repo, branch: null, tip: null, baseRef: null, tree: null, unreleased: [], uncommitted: [], shipped: null, ...extra })
  const branch = laneBranchName(r, i.isolation)
  if (!branch) return none(null)
  const repo = r.artifacts.branch?.main ?? i.isolation?.main ?? await i.repoOf(r.base).catch(() => null)
  if (!repo) return none(null, { branch })
  const tipRead = await i.git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], 10_000)
  const tip = tipRead.ok ? tipRead.out.trim() || null : null
  const baseRef = await defaultBaseRef(i.git, repo, r)
  if (!baseRef) return none(repo, { branch, tip, error: 'the base branch could not be read' })
  // The worktree that has the branch checked out (git's own list), else the owner's recorded tree.
  const list = await i.git(repo, ['worktree', 'list', '--porcelain'], 10_000)
  if (!list.ok) return none(repo, { branch, tip, baseRef, error: 'the worktree list could not be read' })
  let tree: string | null = null
  for (const block of list.out.split('\n\n')) {
    const path = /^worktree (.+)$/m.exec(block)?.[1]
    if (path && new RegExp(`^branch refs/heads/${branch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm').test(block)) { tree = path; break }
  }
  let uncommitted: string[] = []
  if (tree) {
    const st = await i.git(tree, ['--no-optional-locks', 'status', '--porcelain=v1', '--untracked-files=all'], 30_000)
    if (!st.ok) return none(repo, { branch, tip, baseRef, tree, error: 'the worktree status could not be read' })
    uncommitted = st.out.split('\n').filter((l) => l.trim())
  }
  let unreleased: LaneWorkFacts['unreleased'] = []
  let shipped: LaneShippedIn | null = null
  if (tip) {
    const rl = await i.git(repo, ['log', '--format=%H%x1f%s', '--max-count=200', tip, '--not', baseRef, '--tags', '--glob=refs/heads/release*', '--glob=refs/heads/release/*', '--'], 30_000)
    if (!rl.ok) return none(repo, { branch, tip, baseRef, tree, uncommitted, error: 'the branch history could not be read' })
    unreleased = rl.out.split('\n').filter(Boolean).map((row) => { const [sha, subject] = row.split('\x1f'); return { sha: sha.slice(0, 12), subject: (subject ?? '').slice(0, 100) } })
    // A passed commit whose content shipped (a release made of patches, not merges) is released: its commits are not
    // lost work. Commits made after it still are.
    const passed = r.artifacts.branch?.head ?? null
    if (unreleased.length && passed && i.shipped) {
      shipped = r.shippedIn ?? await i.shipped(repo, baseRef).catch(() => null)
      if (shipped) {
        const covered = await i.git(repo, ['log', '--format=%H', '--max-count=200', passed, '--not', baseRef, '--'], 30_000)
        if (covered.ok) {
          const done = new Set(covered.out.split('\n').filter(Boolean).map((s) => s.slice(0, 12)))
          unreleased = unreleased.filter((c) => !done.has(c.sha))
        }
      }
    }
  }
  return { repo, branch, tip, baseRef, tree, unreleased, uncommitted, shipped }
}

/** Words for a refusal: what would be lost. */
export function workLossText(f: LaneWorkFacts): string | null {
  if (f.error) return `its work could not be checked (${f.error}); nothing is closed on a guess`
  const parts: string[] = []
  if (f.unreleased.length) parts.push(`${f.unreleased.length} unreleased commit${f.unreleased.length === 1 ? '' : 's'} on ${f.branch} (${f.unreleased.slice(0, 3).map((c) => `${c.sha.slice(0, 9)} ${c.subject.slice(0, 50)}`).join('; ')}${f.unreleased.length > 3 ? '; …' : ''})`)
  if (f.uncommitted.length) parts.push(`${f.uncommitted.length} uncommitted change${f.uncommitted.length === 1 ? '' : 's'} in ${f.tree} (${f.uncommitted.slice(0, 3).map((l) => l.trim()).join(', ')}${f.uncommitted.length > 3 ? ', …' : ''})`)
  return parts.length ? parts.join(' and ') : null
}

/** 482: keep unreleased work before a drop: pin it under `refs/hw-kept/<lane>/` and bundle what the base lacks. */
export async function keepLaneWork(r: LaneRecord, f: LaneWorkFacts, i: { git: GitRun; gitEnvRun?: GitEnvRun; bundleDir: string; now: number; scratch?: string }): Promise<{ ok: true; kept: LaneKeptWork } | { ok: false; error: string }> {
  if (!f.repo || f.error) return { ok: false, error: f.error ?? 'no repository' }
  const stem = laneFileStem(r.id)
  const run = i.gitEnvRun ?? gitWithEnv
  const refs: string[] = []
  if (f.tip) {
    const pin = await i.git(f.repo, ['update-ref', `refs/hw-kept/${stem}/head`, f.tip], 10_000)
    if (!pin.ok) return { ok: false, error: 'the branch tip could not be pinned' }
    refs.push(`refs/hw-kept/${stem}/head`)
  }
  let wip: string | null = null
  if (f.uncommitted.length && f.tree) {
    // A commit of the tree as it is, untracked files included, made on a temp index: the worktree and its own index are
    // never touched.
    const scratch = i.scratch ?? join(tmpdir(), 'hw-ship-proof')
    mkdirSync(scratch, { recursive: true })
    const index = join(scratch, `keep-${randomBytes(6).toString('hex')}`)
    try {
      const env = { GIT_INDEX_FILE: index }
      const head = await i.git(f.tree, ['rev-parse', '--verify', 'HEAD^{commit}'], 10_000)
      if (!head.ok) return { ok: false, error: 'the worktree HEAD could not be read' }
      for (const args of [['read-tree', head.out.trim()], ['add', '-A', '--', '.']]) {
        const step = await run(f.tree, args, env)
        if (!step.ok) return { ok: false, error: 'the uncommitted changes could not be read into a commit' }
      }
      const tree = await run(f.tree, ['write-tree'], env)
      const commit = tree.ok ? await run(f.tree, ['commit-tree', tree.out.trim(), '-p', head.out.trim(), '-m', `482: uncommitted work of lane ${r.id}, kept at drop`], { GIT_AUTHOR_NAME: 'Hormesis Workspace', GIT_AUTHOR_EMAIL: 'workspace@localhost', GIT_COMMITTER_NAME: 'Hormesis Workspace', GIT_COMMITTER_EMAIL: 'workspace@localhost' }) : null
      if (!commit?.ok) return { ok: false, error: 'the uncommitted changes could not be committed' }
      wip = commit.out.trim()
      const pin = await i.git(f.repo, ['update-ref', `refs/hw-kept/${stem}/wip`, wip], 10_000)
      if (!pin.ok) return { ok: false, error: 'the uncommitted changes could not be pinned' }
      refs.push(`refs/hw-kept/${stem}/wip`)
    } finally { try { rmSync(index, { force: true }) } catch { /* scratch */ } }
  }
  let bundle: string | null = null
  if (refs.length && (f.unreleased.length || wip)) {
    mkdirSync(i.bundleDir, { recursive: true })
    bundle = join(i.bundleDir, `${stem}-${new Date(i.now).toISOString().replace(/[:.]/g, '-')}.bundle`)
    const made = await i.git(f.repo, ['bundle', 'create', bundle, ...refs, '--not', f.baseRef ?? 'HEAD'], 120_000)
    if (!made.ok) return { ok: false, error: 'the bundle could not be written (the work stays pinned under refs/hw-kept/)' }
  }
  return { ok: true, kept: { branch: f.branch, head: f.tip, bundle, wip, commits: f.unreleased.length, uncommitted: f.uncommitted.length, at: i.now } }
}

/** The path of one `status --porcelain=v1` line (the new side of a rename). */
const porcelainPath = (line: string): string => { const p = line.slice(3); const arrow = p.indexOf(' -> '); return (arrow >= 0 ? p.slice(arrow + 4) : p).replace(/^"|"$/g, '') }

/** 482 (the agent's ruling 1): the only thing between a shipped lane and its close is lane evidence (`tmp/…`) that is not
 *  committed: no unreleased commits, every uncommitted path under `tmp/`. That alone does not block the close. */
export function evidenceOnly(f: LaneWorkFacts): boolean {
  return !f.error && !f.unreleased.length && f.uncommitted.length > 0 && f.uncommitted.every((l) => EVIDENCE_PATH.test(porcelainPath(l)))
}

/**
 * 482 ruling 1: nothing may delete that evidence. Before the close, each uncommitted `tmp/…` file of the tree is copied
 * to the same path in the repository's main checkout (`<main>/tmp/<train>/<lane>/…`). Never overwrites: a file already
 * there with the same bytes counts as copied; one with different bytes is a conflict, and the caller keeps the lane open.
 * The tree itself is untouched (worker-tree cleanup never takes a tree with untracked files).
 */
export function copyEvidence(f: LaneWorkFacts): { ok: true; to: string; copied: number; same: number } | { ok: false; error: string; conflicts: string[] } {
  if (!f.repo || !f.tree) return { ok: false, error: 'no main checkout or tree', conflicts: [] }
  const tree = realpathSync(f.tree), main = realpathSync(f.repo)
  let copied = 0, same = 0
  const conflicts: string[] = [], files: string[] = []
  for (const line of f.uncommitted) {
    const rel = porcelainPath(line)
    const from = resolve(tree, rel), to = resolve(main, rel)
    // Inside both roots, under tmp/, and a plain file (a link or a folder is never followed).
    if (!EVIDENCE_PATH.test(relative(tree, from).split(sep).join('/')) || !to.startsWith(main + sep)) return { ok: false, error: `${rel}: outside the evidence folder`, conflicts }
    let st
    try { st = lstatSync(from) } catch { continue } // deleted in the tree: nothing to keep
    if (!st.isFile()) return { ok: false, error: `${rel}: not a plain file`, conflicts }
    let there: Buffer | null = null
    try { there = readFileSync(to) } catch { there = null }
    if (there) { if (there.equals(readFileSync(from))) same++; else conflicts.push(rel); continue }
    files.push(rel)
  }
  if (conflicts.length) return { ok: false, error: `${conflicts.length} evidence file(s) differ from the main checkout's copy`, conflicts }
  for (const rel of files) {
    const from = resolve(tree, rel), to = resolve(main, rel)
    try { mkdirSync(dirname(to), { recursive: true }); copyFileSync(from, to, constants.COPYFILE_EXCL); copied++ } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST' && readFileSync(to).equals(readFileSync(from))) { same++; continue }
      return { ok: false, error: `${rel}: not copied (${(err as Error).message})`, conflicts }
    }
  }
  // git prints paths with "/" on every platform: split on posix.sep, join() makes them native.
  const folders = [...new Set(f.uncommitted.map((l) => porcelainPath(l).split(posix.sep).slice(0, 3).join(posix.sep)))]
  return { ok: true, to: folders.length === 1 ? join(main, folders[0]) : join(main, 'tmp'), copied, same }
}
