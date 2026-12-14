import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync, type Stats } from 'fs'
import { lstat, readdir, readlink } from 'fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'path'
import { WORKER_TREES_DIR } from './plan'
import { endTreeRemoval, beginTreeRemoval } from './lock'
import type { GitRun } from './host'
import { splitRefName } from './git-ref'
import { forgetWorkspaceFolder } from '../accounts/folder-trust'
import { pathInside, realPathOf } from './path-case'

/**
 * 435 S3: worker trees do not pile up (PLAN.md §1 "Cleanup").
 *
 * r3 (the agent's decision after Quill Z.'s REJECT (3) on r2): cleanup in 1.0.1 is SUGGEST-ONLY. Nothing removes a tree
 * on its own: the sweep only CLASSIFIES (`sweepWorkerTrees`, read-only), and a tree goes only when the HUMAN confirms
 * it (`cleanUpTree`, reached only over IPC from the app window; no HTTP or MCP route, so no agent can trigger it), and
 * then it goes to the Trash (r4).
 * A tree is ELIGIBLE only when every one of these holds; it is kept, with the reason, the moment one does not:
 *   - OWNERSHIP: its record `<tree>.hw-tree.json` exists, is SEALED by this install (an HMAC with a per-install key in
 *     `<userData>/worker-trees/.record-key`, written only by Workspace's spawn path: `sealTreeRecord`), is complete,
 *     names the folder it sits beside, and that folder RESOLVES inside the managed root. git lists the tree as a
 *     worktree of the record's repository, on the record's branch, descended from the record's `baseSha`.
 *   - THE SAME GENERATION (r3, F3): the seal covers the tree folder's dev, inode and birth time, its gitdir folder's
 *     inode, and the branch reflog's inode and birth time (32), all taken when Workspace made it (`treeGeneration`). A
 *     checkout or branch recreated at the same path and name has new ones, so an old, authentic record never covers it.
 *   - NOTHING TO LOSE: the branch is merged into its base; no tracked change and no untracked file; and `node_modules`,
 *     when Workspace cloned it, still matches the manifest taken at the clone (r3, F1: path, kind, size, mtime and
 *     inode of every entry: `manifestDigest`). A worker may patch node_modules; any change keeps the tree.
 *   - NOBODY THERE: the pane list is readable and no pane, live or archived, works in the tree (as written and resolved).
 *   - OLD ENOUGH: older than `MIN_AGE_MS`.
 * Other ignored files (a `.env`) do not keep it from the list: the human's preview names each one before the confirm.
 * r4 (the agent's ruling after Quill Z.'s REJECT (4) on r3): cleanup never deletes, it MOVES the tree to the Trash. On
 * the human's confirm (`cleanUpTree`, with the single-use token the preview issued) every check runs again, the tree is
 * marked (`lock.ts`: no pane can open in it), the panes are re-read in the same tick as one synchronous `rename` into
 * the Trash (same volume only). r5: then the tree's own git admin folder and its record go beside it; no
 * `git worktree prune` (repository-wide) and no branch is deleted (the branch stays: merged and cheap). Everything the
 * tree held, its git state included, is recoverable from the Trash.
 */

export const TREE_RECORD_SUFFIX = '.hw-tree.json'
export const MIN_AGE_MS = 10 * 60_000
const KEY_FILE = '.record-key'

/** r3: which tree and branch Workspace made, by identity (a path or a name can be reused). */
export interface TreeGeneration {
  dev: number
  ino: number
  birth: number
  gitdirIno: number
  /** The branch reflog's inode; null when git keeps no reflog for it (then the tree is never eligible). */
  logIno: number | null
  /**
   * 32: the branch reflog's birth time (`birthtimeMs`, from statx on Linux). ext4 hands a freed inode straight back, so
   * a branch deleted and made again can keep `logIno`; it never keeps the birth time. Null when there is no reflog;
   * absent in records sealed before this field (those need `reflogKeepsCreation`).
   */
  logBirth?: number | null
}

export interface TreeRecord {
  tree: string
  branch: string
  baseBranch: string
  baseSha: string
  main: string
  createdAt: number
  label?: string
  /** Ignored paths Workspace itself made in the tree (relative): `node_modules` when it cloned it. */
  owned?: string[]
  /** r3: taken right after `git worktree add`. A record without it is never eligible. */
  gen?: TreeGeneration
  /** r3: `manifestDigest` of each owned path, taken right after the clone. */
  ownedDigest?: Record<string, string>
}

export const recordPathOf = (tree: string): string => tree + TREE_RECORD_SUFFIX

/** Writes a record WITHOUT a seal. Such a record is listed and never acted on (the seal needs the install's key). */
export function writeTreeRecord(rec: TreeRecord): void {
  writeFileSync(recordPathOf(rec.tree), JSON.stringify(rec, null, 2) + '\n')
}

function keyOf(base: string, create: boolean): Buffer | null {
  const dir = join(base, WORKER_TREES_DIR)
  const p = join(dir, KEY_FILE)
  try { return Buffer.from(readFileSync(p, 'utf8').trim(), 'hex') } catch { /* none yet */ }
  if (!create) return null
  mkdirSync(dir, { recursive: true })
  try { writeFileSync(p, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 }) } catch { /* a racing writer won */ }
  try { return Buffer.from(readFileSync(p, 'utf8').trim(), 'hex') } catch { return null }
}

const FIELDS = ['tree', 'branch', 'baseBranch', 'baseSha', 'main', 'createdAt', 'label', 'owned', 'gen', 'ownedDigest'] as const
const canonical = (rec: TreeRecord): string => JSON.stringify(FIELDS.map((f) => [f, (rec as unknown as Record<string, unknown>)[f] ?? null]))
const sealOf = (key: Buffer, rec: TreeRecord): string => createHmac('sha256', key).update(canonical(rec)).digest('hex')

/** 717: this install's seal over a small text (the reclaimed marker); null when there is no key. */
export function sealText(base: string, text: string): string | null {
  const key = keyOf(base, false)
  return key ? createHmac('sha256', key).update(text).digest('hex') : null
}

/** The record Workspace's own spawn path writes: sealed with this install's key. */
export function sealTreeRecord(base: string, rec: TreeRecord): void {
  const key = keyOf(base, true)
  if (!key) throw new Error('the worker-tree record key could not be made')
  writeFileSync(recordPathOf(rec.tree), JSON.stringify({ ...rec, seal: sealOf(key, rec) }, null, 2) + '\n')
}

/** r3: the identities of a tree folder, its gitdir and its branch's reflog, read now; null when any cannot be read. */
export function treeGeneration(tree: string, branch: string): TreeGeneration | null {
  try {
    const st = lstatSync(tree)
    if (!st.isDirectory()) return null
    const m = /^gitdir: (.+)$/m.exec(readFileSync(join(tree, '.git'), 'utf8'))
    if (!m) return null
    const gitdir = isAbsolute(m[1].trim()) ? m[1].trim() : resolve(tree, m[1].trim())
    const gd = lstatSync(gitdir)
    if (!gd.isDirectory()) return null
    let common = dirname(dirname(gitdir))
    try { common = resolve(gitdir, readFileSync(join(gitdir, 'commondir'), 'utf8').trim()) } catch { /* the usual layout */ }
    let logIno: number | null = null, logBirth: number | null = null
    try { const log = lstatSync(join(common, 'logs', 'refs', 'heads', ...splitRefName(branch))); logIno = log.ino; logBirth = log.birthtimeMs } catch { /* no reflog */ }
    return { dev: st.dev, ino: st.ino, birth: st.birthtimeMs, gitdirIno: gd.ino, logIno, logBirth }
  } catch {
    return null
  }
}

/**
 * 717: is the tree read now the one the record sealed? The tree folder's inode and birth time and its gitdir's inode
 * must match. `dev` is not compared: APFS gives a volume another device number after a restart. The same branch reflog
 * passes only when both its inode AND its birth time are the ones sealed (32: ext4 reuses a freed inode at once, so an
 * equal inode alone is no proof). Anything else (git rewrites reflogs on `gc`; a record sealed before `logBirth`; a
 * birth time the filesystem does not report) passes only on positive evidence (`reflogKeepsCreation`); anything
 * uncertain is another tree.
 */
export function sameGeneration(rec: TreeRecord, now: TreeGeneration | null): boolean {
  const a = rec.gen
  if (!a || !now || a.ino !== now.ino || a.birth !== now.birth || a.gitdirIno !== now.gitdirIno) return false
  if (a.logIno === null || now.logIno === null) return false
  const sameLog = a.logIno === now.logIno && typeof a.logBirth === 'number' && a.logBirth > 0 && a.logBirth === now.logBirth
  return sameLog || reflogKeepsCreation(rec)
}

/**
 * The reflog still starts with the branch's creation: its ONLY creation line (from the zero id), at the record's base,
 * stamped in an earlier second than the record. A branch made again later, an expired or doubled creation, or any line
 * that cannot be read is no evidence.
 */
function reflogKeepsCreation(rec: TreeRecord): boolean {
  try {
    const gitdir = gitdirOf(rec.tree)
    if (!gitdir) return false
    const common = resolve(gitdir, readFileSync(join(gitdir, 'commondir'), 'utf8').trim())
    const lines = readFileSync(join(common, 'logs', 'refs', 'heads', ...splitRefName(rec.branch)), 'utf8').split('\n').filter(Boolean)
    const parsed = lines.map((line) => /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) [^\t]*> (\d+) [+-]\d{4}(?:\t|$)/.exec(line))
    if (!parsed.length || parsed.some((m) => !m)) return false
    const creations = parsed.filter((m) => /^0+$/.test(m![1]))
    const first = parsed[0]!
    return creations.length === 1 && creations[0] === first && first[2] === rec.baseSha && Number(first[3]) < Math.floor(rec.createdAt / 1000)
  } catch {
    return false
  }
}

/** How many fs calls the walk keeps in flight. The order fed to the digest is still the sorted, depth-first one. */
const WALK_CONCURRENCY = 64

/** A small counting semaphore for the walk's fs calls. */
function limiter(max: number): <T>(run: () => Promise<T>) => Promise<T> {
  let active = 0
  const waiting: Array<() => void> = []
  const next = () => { active--; waiting.shift()?.() }
  return async (run) => {
    if (active >= max) await new Promise<void>((r) => waiting.push(r))
    active++
    try { return await run() } finally { next() }
  }
}

interface WalkEntry { r: string; st: Stats; link: string | null }

/**
 * Every entry under `dir` (never following a link), in the sorted, depth-first order of a synchronous walk, each with
 * its lstat (and, when `links`, a link's target).
 * 537: asynchronous. The synchronous walk of a cloned node_modules (27.7 k entries in HW's own tree) held the main
 * thread 2.3 s cold / 0.43 s warm per isolated worker spawned, one `[perf] main loop stalled` each, and every
 * keystroke crosses main. Folders are read concurrently (bounded), their entries are then visited in the synchronous
 * order, so the digest below hashes exactly what it hashed before.
 */
async function walk(dir: string, visit: (rel: string, st: Stats, link: string | null) => void, links = true): Promise<void> {
  const limit = limiter(WALK_CONCURRENCY)
  const collect = async (rel: string): Promise<WalkEntry[]> => {
    const names = (await limit(() => readdir(rel ? join(dir, rel) : dir))).sort()
    const own = await Promise.all(names.map((name) => limit(async (): Promise<WalkEntry> => {
      const r = rel ? `${rel}/${name}` : name
      const st = await lstat(join(dir, r))
      return { r, st, link: links && st.isSymbolicLink() ? await readlink(join(dir, r)) : null }
    })))
    const below = await Promise.all(own.map((e) => (e.st.isDirectory() ? collect(e.r) : null)))
    // r2 (Kip G., R1): a subtree is appended entry by entry, never spread as call arguments (130,000 files threw RangeError).
    const out: WalkEntry[] = []
    for (let i = 0; i < own.length; i++) {
      out.push(own[i])
      const sub = below[i]
      if (sub) for (let j = 0; j < sub.length; j++) out.push(sub[j])
    }
    return out
  }
  for (const e of await collect('')) visit(e.r, e.st, e.link)
}

/** r3 (F1): a digest of every entry of a folder Workspace made (a quick stat walk); null when it cannot be read. */
export async function manifestDigest(dir: string): Promise<string | null> {
  try {
    if (!(await lstat(dir)).isDirectory()) return null
    const h = createHash('sha256')
    await walk(dir, (r, st, link) => {
      const kind = st.isDirectory() ? 'd' : st.isSymbolicLink() ? `l:${link}` : st.isFile() ? 'f' : 'o'
      h.update(`${r}\0${kind}\0${st.size}\0${st.mtimeMs}\0${st.ino}\n`)
    })
    return h.digest('hex')
  } catch {
    return null
  }
}

/** The bytes a tree holds (never following a link); null when it cannot be read. */
export async function sizeOf(dir: string): Promise<number | null> {
  let total = 0
  // Sizes never need a link's target (r2: so a dangling link cannot make a size unknown).
  try { await walk(dir, (_r, st) => { total += Number(st.size) }, false) } catch { return null }
  return total
}

const HEX = /^[0-9a-f]{40,64}$/
const isGen = (g: unknown): g is TreeGeneration => !!g && typeof g === 'object' &&
  ['dev', 'ino', 'birth', 'gitdirIno'].every((k) => typeof (g as Record<string, unknown>)[k] === 'number') &&
  ((g as TreeGeneration).logIno === null || typeof (g as TreeGeneration).logIno === 'number') &&
  // 32: absent in older records (then `sameGeneration` needs the reflog's creation line); otherwise a number or null.
  ((g as TreeGeneration).logBirth === undefined || (g as TreeGeneration).logBirth === null || typeof (g as TreeGeneration).logBirth === 'number')

/** A complete, sealed record, or the reason it is not one. */
function readRecord(path: string, key: Buffer | null): { rec: TreeRecord } | { why: string } {
  let raw: Record<string, unknown>
  try { raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> } catch { return { why: 'record unreadable' } }
  const s = (k: string) => (typeof raw[k] === 'string' ? (raw[k] as string) : null)
  const tree = s('tree'), branch = s('branch'), baseBranch = s('baseBranch'), baseSha = s('baseSha'), main = s('main')
  const createdAt = typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) && raw.createdAt > 0 ? raw.createdAt : null
  if (!tree || !branch || !baseBranch || !baseSha || !main || createdAt === null) return { why: 'record incomplete' }
  if (!branch.startsWith('hw/') || !HEX.test(baseSha)) return { why: 'record malformed' }
  const owned = Array.isArray(raw.owned) ? raw.owned.filter((x): x is string => typeof x === 'string') : undefined
  if (Array.isArray(raw.owned) && owned!.length !== raw.owned.length) return { why: 'record malformed' }
  if (raw.gen !== undefined && !isGen(raw.gen)) return { why: 'record malformed' }
  const od = raw.ownedDigest
  if (od !== undefined && (!od || typeof od !== 'object' || Object.values(od).some((v) => typeof v !== 'string'))) return { why: 'record malformed' }
  const rec: TreeRecord = {
    tree, branch, baseBranch, baseSha, main, createdAt,
    ...(typeof raw.label === 'string' ? { label: raw.label } : {}), ...(owned ? { owned } : {}),
    ...(raw.gen !== undefined ? { gen: raw.gen as TreeGeneration } : {}), ...(od !== undefined ? { ownedDigest: od as Record<string, string> } : {}),
  }
  const seal = s('seal')
  if (!key || !seal || !/^[0-9a-f]{64}$/.test(seal)) return { why: 'record not sealed by Workspace' }
  const want = Buffer.from(sealOf(key, rec), 'hex')
  if (!timingSafeEqual(want, Buffer.from(seal, 'hex'))) return { why: 'record seal does not match' }
  return { rec }
}

/** 545: the sealed tree holding `cwd` (a real path) and the checkout it was cut from, or null. Same checks as the listing. */
export function sealedTreeOf(base: string, roots: string[], cwd: string): { folder: string; source: string } | null {
  const key = keyOf(base, false)
  for (const root of roots) {
    try {
      const realRoot = realpathSync(root)
      const [proj, slug] = relative(realRoot, cwd).split(sep)
      if (!proj || !slug || proj === '..') continue
      const expected = join(root, proj, slug)
      const got = readRecord(recordPathOf(expected), key)
      if ('why' in got || got.rec.tree !== expected) continue
      const folder = realpathSync(expected)
      if (folder === join(realRoot, proj, slug)) return { folder, source: realpathSync(got.rec.main) }
    } catch { /* no such root or tree */ }
  }
  return null
}

export interface Unrecorded { path: string; why: string }

/** Every sealed record under `<base>/worker-trees/<project>/`, plus everything else there (kept, listed with why). */
export function listTreeRecords(base: string, roots: string[] = [join(base, WORKER_TREES_DIR)]): { records: TreeRecord[]; unrecorded: string[]; why: Unrecorded[] } {
  const all = roots.map((root) => listTreeRoot(base, root))
  return { records: all.flatMap((r) => r.records), unrecorded: all.flatMap((r) => r.unrecorded), why: all.flatMap((r) => r.why) }
}
function listTreeRoot(base: string, root: string): { records: TreeRecord[]; unrecorded: string[]; why: Unrecorded[] } {
  const records: TreeRecord[] = []
  const why: Unrecorded[] = []
  if (!existsSync(root)) return { records, unrecorded: [], why }
  let realRoot: string
  try { realRoot = realpathSync(root) } catch { return { records, unrecorded: [], why } }
  const key = keyOf(base, false)
  for (const proj of readdirSync(root)) {
    if (proj === KEY_FILE) continue
    const dir = join(root, proj)
    let st
    try { st = lstatSync(dir) } catch { continue }
    // A project folder that is a link (or not a folder) is never followed: it could lead outside the managed root.
    if (!st.isDirectory()) { why.push({ path: dir, why: st.isSymbolicLink() ? 'project folder is a link: not followed' : 'not a folder' }); continue }
    let names: string[]
    try { names = readdirSync(dir) } catch { why.push({ path: dir, why: 'project folder unreadable' }); continue }
    const recNames = new Set(names.filter((nm) => nm.endsWith(TREE_RECORD_SUFFIX)))
    for (const nm of recNames) {
      const expected = join(dir, nm.slice(0, -TREE_RECORD_SUFFIX.length))
      const got = readRecord(join(dir, nm), key)
      if ('why' in got) { why.push({ path: expected, why: got.why }); continue }
      if (got.rec.tree !== expected) { why.push({ path: expected, why: 'record names another folder' }); continue }
      // The folder (when it exists) must RESOLVE inside the managed root, at the same place.
      if (existsSync(expected)) {
        let real: string | null = null
        try { real = realpathSync(expected) } catch { /* unresolvable */ }
        if (real !== join(realRoot, proj, basename(expected))) { why.push({ path: expected, why: 'tree resolves outside the managed root' }); continue }
      }
      records.push(got.rec)
    }
    for (const nm of names) if (!nm.endsWith(TREE_RECORD_SUFFIX) && !recNames.has(nm + TREE_RECORD_SUFFIX)) why.push({ path: join(dir, nm), why: 'no record' })
  }
  return { records, unrecorded: why.map((w) => w.path), why }
}

export interface TreeState {
  exists: boolean
  /** git lists the tree as a worktree of the record's repository, on the record's branch. */
  registered: boolean
  /** The tree is still on its own branch. */
  onBranch: boolean
  /** The tree's HEAD descends from the record's baseSha. */
  fromBase: boolean
  /** r3: the tree, its gitdir and its branch's reflog are the ones Workspace made (`TreeRecord.gen`). */
  sameGeneration: boolean
  /** No tracked change and no untracked file. */
  clean: boolean
  /** r3: each owned path still matches its manifest. Null: no manifest was taken, or it could not be read. */
  ownedUnchanged: boolean | null
  /** Ignored paths in the tree that Workspace did not make (named in the human's preview). Null: could not be listed. */
  foreignIgnored: string[] | null
  /** Every commit of the branch is in the base branch. Null: could not tell. */
  merged: boolean | null
  branchExists: boolean
  /** The tree's HEAD commit, or null. */
  head: string | null
}

/** r3: what the sweep says about a tree. Nothing acts on `eligible` but the human's confirm. */
export type SweepAction = 'eligible' | 'gone' | 'keep'
export interface SweepDecision { action: SweepAction; reason: string }

/** Pure: may the human be offered this tree's removal? `usedByPane` null = the pane list could not be read. */
export function sweepDecision(rec: TreeRecord, st: TreeState, ctx: { now: number; usedByPane: boolean | null }): SweepDecision {
  if (!st.exists) return { action: 'gone', reason: 'folder gone; its branch and record are kept (an old record never deletes a branch)' }
  if (ctx.now - rec.createdAt < MIN_AGE_MS) return { action: 'keep', reason: 'made less than 10 minutes ago' }
  if (ctx.usedByPane === null) return { action: 'keep', reason: 'the pane list could not be read: every tree counts as in use' }
  if (ctx.usedByPane) return { action: 'keep', reason: 'a pane works in it' }
  if (!st.registered) return { action: 'keep', reason: `git does not list it as a worktree of ${rec.main} on ${rec.branch}` }
  if (!st.onBranch) return { action: 'keep', reason: `no longer on ${rec.branch}` }
  if (!st.fromBase) return { action: 'keep', reason: `its HEAD does not descend from the recorded base ${rec.baseSha.slice(0, 9)}` }
  if (!rec.gen) return { action: 'keep', reason: 'its record was made before trees were tied to their generation' }
  if (!st.sameGeneration) return { action: 'keep', reason: 'it is not the tree and branch Workspace made (recreated at the same path or name)' }
  if (!st.clean) return { action: 'keep', reason: 'uncommitted changes' }
  if ((rec.owned ?? []).length && st.ownedUnchanged !== true) return { action: 'keep', reason: st.ownedUnchanged === false ? 'node_modules changed' : 'node_modules could not be compared with what Workspace cloned' }
  if (st.foreignIgnored === null) return { action: 'keep', reason: 'its ignored files could not be listed' }
  if (st.merged === null) return { action: 'keep', reason: `could not tell whether ${rec.branch} is merged into ${rec.baseBranch}` }
  if (!st.merged) return { action: 'keep', reason: `commits not merged into ${rec.baseBranch}` }
  return { action: 'eligible', reason: `merged into ${rec.baseBranch}, clean, unused` }
}

const real = (p: string): string | null => { try { return realpathSync(p) } catch { return null } }

/** 537: each owned path's manifest, taken now, against the record's (one walk per owned path, off the loop). */
async function ownedUnchangedNow(tree: string, owned: string[], recorded: Record<string, string>): Promise<boolean> {
  for (const o of owned) if ((await manifestDigest(join(tree, o))) !== recorded[o]) return false
  return true
}

export async function treeState(rec: TreeRecord, git: GitRun): Promise<TreeState> {
  const branchRef = `refs/heads/${rec.branch}`
  const has = await git(rec.main, ['rev-parse', '--verify', '--quiet', branchRef], 10_000)
  const branchExists = has.ok && !!has.out.trim()
  let merged: boolean | null = null
  if (branchExists) {
    const base = await git(rec.main, ['rev-parse', '--verify', '--quiet', `refs/heads/${rec.baseBranch}`], 10_000)
    if (base.ok && base.out.trim()) {
      const anc = await git(rec.main, ['merge-base', '--is-ancestor', branchRef, `refs/heads/${rec.baseBranch}`], 10_000)
      merged = anc.ok ? true : /^\s*$/.test(anc.err) ? false : null
    }
  }
  const none: TreeState = { exists: false, registered: false, onBranch: false, fromBase: false, sameGeneration: false, clean: false, ownedUnchanged: null, foreignIgnored: null, merged, branchExists, head: null }
  if (!existsSync(rec.tree)) return none
  const list = await git(rec.main, ['worktree', 'list', '--porcelain'], 10_000)
  const treeReal = real(rec.tree)
  const registered = list.ok && list.out.split('\n\n').some((blk) => {
    const p = /^worktree (.+)$/m.exec(blk)?.[1]
    return !!p && real(p) === treeReal && blk.includes(`\nbranch ${branchRef}`)
  })
  const head = await git(rec.tree, ['symbolic-ref', '--short', '--quiet', 'HEAD'], 10_000)
  const sha = await git(rec.tree, ['rev-parse', '--verify', '--quiet', 'HEAD'], 10_000)
  const fb = await git(rec.tree, ['merge-base', '--is-ancestor', rec.baseSha, 'HEAD'], 10_000)
  const status = await git(rec.tree, ['status', '--porcelain', '--untracked-files=all', '--ignored=no'], 30_000)
  const ign = await git(rec.tree, ['status', '--porcelain', '--ignored=traditional', '--untracked-files=normal'], 30_000)
  const owned = rec.owned ?? []
  const foreignIgnored = !ign.ok ? null : ign.out.split('\n').filter((l) => l.startsWith('!! ')).map((l) => l.slice(3).trim().replace(/\/+$/, ''))
    .filter((p) => !owned.some((o) => p === o || p.startsWith(o + '/')))
  const ownedUnchanged = !owned.length ? true
    : owned.some((o) => !rec.ownedDigest?.[o]) ? null
    : await ownedUnchangedNow(rec.tree, owned, rec.ownedDigest!)
  return {
    exists: true, registered, onBranch: head.ok && head.out.trim() === rec.branch, fromBase: fb.ok,
    sameGeneration: sameGeneration(rec, treeGeneration(rec.tree, rec.branch)),
    clean: status.ok && status.out.trim() === '', ownedUnchanged, foreignIgnored, merged, branchExists,
    head: sha.ok && sha.out.trim() ? sha.out.trim() : null,
  }
}

/** A pane cwd at or below the tree, as written or resolved (a link to it counts); an unresolvable cwd counts as using it. */
export function cwdUses(cwd: string, tree: string, platform: NodeJS.Platform = process.platform): boolean {
  // A cwd that says nothing about where the pane works (empty, or the filesystem root) counts as using every tree.
  if (!cwd.trim() || cwd === sep || /^[A-Za-z]:[\\/]?$/.test(cwd)) return true
  // J4 (an earlier contributor’s 67b4e2527 + macOS): a cwd that differs from the tree only by case is the tree where names fold
  // (path-case.ts). It did not count as using it: the tree read as eligible. Fail open, measured on macOS too.
  const inside = (p: string, t: string) => pathInside(p, t, sep, platform)
  const real = (p: string): string | null => { try { return realPathOf(p, platform) } catch { return null } }
  if (inside(cwd, tree)) return true
  const t = real(tree) ?? tree
  // Resolve the cwd (or its nearest existing folder, plus the rest).
  let p = cwd
  const rest: string[] = []
  for (let i = 0; i < 64 && !existsSync(p); i++) { rest.unshift(basename(p)); const up = dirname(p); if (up === p) break; p = up }
  const r = real(p)
  if (r === null) return true
  return inside(rest.length ? join(r, ...rest) : r, t) || inside(cwd, t)
}

export interface SweepRow {
  tree: string; branch: string; baseBranch: string; label?: string; action: SweepAction; reason: string
  /** Eligible trees: their size in bytes (null when it could not be read), and the ignored files the preview names. */
  size?: number | null
  extra?: string[]
}

export interface SweepInput {
  roots?: string[]
  base: string
  git: GitRun
  now: () => number
  /** Every pane's cwd, live and archived; null when it could not be read (then nothing is eligible). */
  paneCwds: () => string[] | null
}

const usedBy = (cwds: string[] | null, tree: string): boolean | null => (cwds === null ? null : cwds.some((c) => cwdUses(c, tree)))

async function classify(rec: TreeRecord, input: SweepInput): Promise<{ row: SweepRow; st: TreeState }> {
  const st = await treeState(rec, input.git)
  let cwds: string[] | null
  try { cwds = input.paneCwds() } catch { cwds = null }
  const d = sweepDecision(rec, st, { now: input.now(), usedByPane: usedBy(cwds, rec.tree) })
  const row: SweepRow = { tree: rec.tree, branch: rec.branch, baseBranch: rec.baseBranch, label: rec.label, action: d.action, reason: d.reason }
  if (d.action === 'eligible') { row.extra = [...(st.foreignIgnored ?? [])].sort(); row.size = await sizeOf(rec.tree) }
  return { row, st }
}

/** r3: classify every recorded tree. READ-ONLY: it never removes, prunes or writes anything. */
export async function sweepWorkerTrees(input: SweepInput): Promise<{ rows: SweepRow[]; unrecorded: string[] }> {
  const { records, unrecorded } = listTreeRecords(input.base, input.roots)
  const rows: SweepRow[] = []
  for (const rec of records) rows.push((await classify(rec, input)).row)
  return { rows, unrecorded }
}

/**
 * r4 (Quill Z., S3 r3 F1; the agent's ruling): the confirm needs a token the PREVIEW issued: 32 random bytes, kept only
 * in this process's memory, single-use (taken out of the table before anything is checked, whatever follows), valid
 * for `CLEANUP_NONCE_TTL_MS`, and bound to the tree and its generation as the preview saw it. A computed, replayed,
 * tampered or expired token, or one for a tree recreated since, is refused.
 */
export const CLEANUP_NONCE_TTL_MS = 2 * 60_000
const issued = new Map<string, { tree: string; gen: string; expires: number }>()
const genKey = (rec: TreeRecord): string => JSON.stringify([rec.gen ?? null, treeGeneration(rec.tree, rec.branch)])

export interface CleanUpPreview extends SweepRow { eligible: boolean; token: string | null; /** r4: what the confirm does, in words. */ confirmText: string | null }

/** r3: what removing one tree would do, for the human's confirm. r4: an eligible tree gets a single-use nonce. */
export async function previewCleanUp(input: SweepInput & { tree: string }): Promise<CleanUpPreview | null> {
  const rec = listTreeRecords(input.base, input.roots).records.find((r) => r.tree === input.tree)
  if (!rec) return null
  const { row } = await classify(rec, input)
  if (row.action !== 'eligible') return { ...row, eligible: false, token: null, confirmText: null }
  const now = input.now()
  for (const [k, v] of issued) if (v.expires < now) issued.delete(k)
  const token = randomBytes(32).toString('hex')
  issued.set(token, { tree: rec.tree, gen: genKey(rec), expires: now + CLEANUP_NONCE_TTL_MS })
  const extra = row.extra?.length ? `, with ${row.extra.join(', ')}` : ''
  return { ...row, eligible: true, token, confirmText: `moves to Trash: the folder${extra} and its git admin folder go to the Trash, where everything stays recoverable; its HEAD, index and reflog commits are pinned under ${TRASH_REF_ROOT}/${basename(rec.tree)}-<time>/ so git never prunes them; branch kept: ${rec.branch} (merged into ${rec.baseBranch})` }
}

export type CleanUpResult = { ok: true; tree: string; movedTo: string; adminMovedTo: string; branchKept: string; pinnedRefs: string[] } | { ok: false; tree: string; reason: string }

/** r6: where a moved tree's git state is pinned, in the repository: `refs/hw-trash/<trash item>/…`. */
export const TRASH_REF_ROOT = 'refs/hw-trash'
const PIN_IDENTITY = ['-c', 'user.name=Hormesis Workspace', '-c', 'user.email=workspace@hormesis.invalid']
const MAX_REFLOG_PINS = 200

/**
 * r6: before a tree's admin folder moves, pin with refs (in the repository, under `refs/hw-trash/<id>/`) every object
 * its index and HEAD reflog point to, so ordinary pruning never loses what the Trash copy needs:
 *   - `head`: the tree's HEAD;
 *   - `index`: a commit of the index (`write-tree` + `commit-tree`, parent HEAD): staged bytes stay reachable;
 *   - `reflog/<n>`: every distinct commit in the tree's HEAD reflog that is not HEAD (a detached commit left behind).
 * Any failure refuses the move (nothing is moved; the refs made so far stay: they only keep objects).
 * r8 (Quill Z., S3 r7; the agent): the result carries exactly what was pinned (the `write-tree` id, HEAD and the reflog
 * shas), so the move can be checked against those values.
 */
async function pinRecovery(git: GitRun, rec: { main: string; tree: string }, id: string): Promise<{ ok: true; refs: string[]; state: PinState } | { ok: false; why: string }> {
  const root = `${TRASH_REF_ROOT}/${id}`
  const refs: string[] = []
  const pin = async (name: string, sha: string): Promise<string | null> => {
    const ref = `${root}/${name}`
    const r = await git(rec.main, ['update-ref', '-m', 'hw-trash: keep a moved worker tree recoverable', ref, sha], 10_000)
    if (!r.ok) return `${ref}: ${r.err.trim().split('\n')[0]}`
    refs.push(ref)
    return null
  }
  // The index tree is committed and pinned at once: until its ref exists, a prune may drop the tree `write-tree` made.
  const h = await git(rec.tree, ['rev-parse', '--verify', 'HEAD^{commit}'], 10_000)
  const head = h.out.trim()
  if (!h.ok || !head) return { ok: false, why: 'HEAD could not be read' }
  const e1 = await pin('head', head)
  if (e1) return { ok: false, why: e1 }
  const wt = await git(rec.tree, ['write-tree'], 30_000)
  const tree = wt.out.trim()
  if (!wt.ok || !tree) return { ok: false, why: `the index could not be written as a tree (${wt.err.trim().split('\n')[0]})` }
  const ct = await git(rec.tree, [...PIN_IDENTITY, 'commit-tree', tree, '-p', head, '-m', `hw-trash: the index of ${rec.tree} when it moved to the Trash`], 30_000)
  if (!ct.ok || !ct.out.trim()) return { ok: false, why: `the index could not be committed (${ct.err.trim().split('\n')[0]})` }
  const e2 = await pin('index', ct.out.trim())
  if (e2) return { ok: false, why: e2 }
  const log = await git(rec.tree, ['reflog', 'show', '--format=%H', 'HEAD'], 30_000)
  if (!log.ok) return { ok: false, why: `its HEAD reflog could not be read (${log.err.trim().split('\n')[0]})` }
  const reflog = reflogShas(log.out)
  const shas = [...new Set(reflog.filter((s) => s !== head))]
  if (shas.length > MAX_REFLOG_PINS) return { ok: false, why: `its HEAD reflog has ${shas.length} commits, more than ${MAX_REFLOG_PINS} to pin` }
  for (const [i, sha] of shas.entries()) {
    const e = await pin(`reflog/${i}`, sha)
    if (e) return { ok: false, why: e }
  }
  return { ok: true, refs, state: { tree, head, reflog } }
}

/** r8: what the pins cover: the index as a tree (`write-tree`), HEAD, and every sha of the HEAD reflog, in order. */
type PinState = { tree: string; head: string; reflog: string[] }

/** r9 (Quill Z., S3 r8; the agent): resolved HEAD is read first and again as the LAST awaited read; both must agree. */
async function readPinState(git: GitRun, tree: string): Promise<PinState | { why: string }> {
  const headOf = async (): Promise<string | null> => {
    const h = await git(tree, ['rev-parse', '--verify', 'HEAD^{commit}'], 10_000)
    return h.ok && h.out.trim() ? h.out.trim() : null
  }
  const first = await headOf()
  if (!first) return { why: 'HEAD could not be read' }
  const wt = await git(tree, ['write-tree'], 30_000)
  if (!wt.ok || !wt.out.trim()) return { why: `the index could not be written as a tree (${wt.err.trim().split('\n')[0]})` }
  const log = await git(tree, ['reflog', 'show', '--format=%H', 'HEAD'], 30_000)
  if (!log.ok) return { why: `its HEAD reflog could not be read (${log.err.trim().split('\n')[0]})` }
  const last = await headOf()
  if (last !== first) return { why: 'HEAD changed while it was read' }
  return { tree: wt.out.trim(), head: last, reflog: reflogShas(log.out) }
}

const reflogShas = (out: string): string[] => out.split('\n').map((s) => s.trim()).filter((s) => /^[0-9a-f]{40,64}$/.test(s))

const samePinState = (a: PinState, b: PinState): boolean =>
  a.tree === b.tree && a.head === b.head && a.reflog.length === b.reflog.length && a.reflog.every((s, i) => s === b.reflog[i])

/**
 * r8: the identity (inode, size, mtime, ctime) of the tree's index, HEAD and HEAD reflog files; null when one cannot
 * be read. Git replaces the index and HEAD through a lock file and a rename (a new inode on every write) and only
 * appends to the reflog (or rewrites it the same way), so a change and a change back still show here.
 * r9 (Quill Z., S3 r8; the agent): a symbolic HEAD's commit lives in the branch it names, which another checkout can
 * move without touching this tree's HEAD file or reflog. So for `ref: refs/…` the referent counts too, in the
 * repository's common git dir: its loose ref file, `packed-refs` and the branch's own reflog (each may be absent).
 * A detached HEAD holds its commit in the HEAD file itself.
 */
export function gitFilesOf(tree: string): string | null {
  const admin = gitdirOf(tree)
  if (!admin) return null
  const id = (s: Stats) => `${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`
  const maybe = (path: string): string | null => {
    try { return id(lstatSync(path)) } catch (e) { return (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'none' : null }
  }
  try {
    const parts = [id(lstatSync(join(admin, 'index'))), id(lstatSync(join(admin, 'HEAD'))), maybe(join(admin, 'logs', 'HEAD'))]
    const sym = /^ref: (.+)$/.exec(readFileSync(join(admin, 'HEAD'), 'utf8').trim())
    if (sym) {
      const ref = sym[1].trim()
      if (!ref.startsWith('refs/') || splitRefName(ref).some((p) => p === '' || p === '.' || p === '..')) return null
      const common = resolve(admin, readFileSync(join(admin, 'commondir'), 'utf8').trim())
      parts.push(maybe(join(common, ...splitRefName(ref))), maybe(join(common, 'packed-refs')), maybe(join(common, 'logs', ...splitRefName(ref))))
    }
    return parts.includes(null) ? null : parts.join('|')
  } catch {
    return null
  }
}

/**
 * r8: the state at the move must be the state the pins cover. Read it again (HEAD, `write-tree` from the current
 * index, the reflog, HEAD once more: r9) between two looks at the files: the files must not change across the read (the pins' own
 * `write-tree` already refreshed the index's cache, so this one writes nothing; a symbolic HEAD switched to another
 * branch at the same commit shows here too), and the values must equal the pinned ones exactly. Returns the files'
 * identity to check once more right before the rename, or null: keep the tree.
 */
async function stillPinned(git: GitRun, tree: string, pinned: PinState): Promise<string | null> {
  const before = gitFilesOf(tree)
  if (!before) return null
  const now = await readPinState(git, tree)
  if ('why' in now || !samePinState(now, pinned)) return null
  return gitFilesOf(tree) === before ? before : null
}

/** The tree's own git admin folder, from its `.git` pointer file; null when it cannot be read. */
function gitdirOf(tree: string): string | null {
  try {
    const m = /^gitdir: (.+)$/m.exec(readFileSync(join(tree, '.git'), 'utf8'))
    if (!m) return null
    return isAbsolute(m[1].trim()) ? m[1].trim() : resolve(tree, m[1].trim())
  } catch {
    return null
  }
}

/**
 * r4 (the agent's ruling): cleanup never deletes the tree; it MOVES it to the Trash. On the human's confirm, with the
 * issued token: every check again, the panes read again, then ONE synchronous `rename` of the tree folder into
 * `<trash>/<name>-<time>` (the same volume, so atomic; another volume is refused and the tree kept). r5: then the
 * tree's own git admin folder (`<name>-<time>.git-admin`, checked against the sealed gitdir inode) and its record; a
 * failed second move puts the tree back. Never `git worktree prune`, never a branch deletion. Anything in the folder or
 * its git state, previewed or not (an `.env`, a patched node_modules, a late write, a staged index), is recoverable.
 */
export async function cleanUpTree(input: SweepInput & { tree: string; token: string; trash: string; log?: { info(msg: string): void } }): Promise<CleanUpResult> {
  const grant = issued.get(input.token)
  issued.delete(input.token)
  if (!grant) return { ok: false, tree: input.tree, reason: 'this confirm was not issued by a preview, or was used already: look at the tree again' }
  if (grant.tree !== input.tree) return { ok: false, tree: input.tree, reason: 'this confirm was issued for another tree: look at the tree again' }
  if (input.now() > grant.expires) return { ok: false, tree: input.tree, reason: 'this confirm expired: look at the tree again' }
  const rec = listTreeRecords(input.base, input.roots).records.find((r) => r.tree === input.tree)
  if (!rec) return { ok: false, tree: input.tree, reason: 'no sealed record for this tree: Workspace does not remove it' }
  if (genKey(rec) !== grant.gen) return { ok: false, tree: rec.tree, reason: 'it is not the tree you looked at (made again since): look at it again' }
  if (!beginTreeRemoval(rec.tree)) return { ok: false, tree: rec.tree, reason: 'it is already being removed' }
  try {
    const { row } = await classify(rec, input)
    if (row.action !== 'eligible') return { ok: false, tree: rec.tree, reason: row.reason }
    const moved = await moveTreeToTrash(input.git, {
      main: rec.main, tree: rec.tree, gitdirIno: rec.gen ? rec.gen.gitdirIno : null, trash: input.trash, now: input.now(), extra: [TREE_RECORD_SUFFIX],
      // From the pins' last check to the rename nothing is awaited: the generation and the panes are read in that tick.
      ready: () => {
        if (genKey(rec) !== grant.gen) return 'it is not the tree you looked at (made again since): look at it again'
        let cw: string[] | null
        try { cw = input.paneCwds() } catch { cw = null }
        const used = usedBy(cw, rec.tree)
        return used === false ? null : used === null ? 'the pane list could not be read' : 'a pane works in it'
      },
    })
    if (!moved.ok) return { ok: false, tree: rec.tree, reason: moved.reason }
    // The record goes with them (nothing is deleted); the branch stays (r5: no branch is deleted in 1.0.1).
    try { renameSync(recordPathOf(rec.tree), `${moved.movedTo}${TREE_RECORD_SUFFIX}`) } catch { /* listed as gone; harmless */ }
    forgetWorkspaceFolder(rec.tree) // 545
    input.log?.info(`[worker-trees] moved ${rec.tree} (${rec.branch}) to ${moved.movedTo}, its git admin folder to ${moved.adminMovedTo}, on the human's confirm; branch kept`)
    return { ok: true, tree: rec.tree, movedTo: moved.movedTo, adminMovedTo: moved.adminMovedTo, branchKept: rec.branch, pinnedRefs: moved.pinnedRefs }
  } finally {
    endTreeRemoval(rec.tree)
  }
}

export type TrashMove =
  | { ok: true; movedTo: string; adminMovedTo: string; pinnedRefs: string[] }
  /** `code`: why, for a caller that keeps the tree; `reason`: the sentence. `stranded`: the tree is at `movedTo` in the
   *  Trash, but its admin folder could not follow and the tree could not be put back. */
  | { ok: false; code: string; reason: string; movedTo?: string }

/**
 * The Trash move, shared by the human's confirm (`cleanUpTree`) and, 435 S4 r7 (the agent: cleanup never deletes), by a
 * proven lane integration tree. Nothing is deleted: the tree folder moves into `<trash>/<name>-<time>-<rand>` in one
 * `rename` (the same volume only), then its own git admin folder beside it as `.git-admin`; a failed second move puts
 * the tree back. Before that, every object its index and HEAD reflog need is pinned under `refs/hw-trash/<item>/`
 * (r6), and the move is checked against what was pinned (r8, r9). `gitdirIno`: the admin folder it must be (null:
 * none recorded, so nothing moves). `ready`: the caller's own synchronous checks, run in the same tick as the rename
 * (a reason refuses). `extra`: suffixes of items the caller will put beside it, which must be free too.
 */
export async function moveTreeToTrash(git: GitRun, m: { main: string; tree: string; gitdirIno: number | null; trash: string; now: number; ready?: () => string | null; extra?: string[] }): Promise<TrashMove> {
  const no = (code: string, reason: string): TrashMove => ({ ok: false, code, reason })
  let trashDev: number
  try { const t = lstatSync(m.trash); if (!t.isDirectory()) throw new Error('not a folder'); trashDev = t.dev } catch { return no('no-trash', `there is no Trash folder at ${m.trash}: the tree is kept`) }
  const dest = join(m.trash, `${basename(m.tree)}-${new Date(m.now).toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`)
  // r6 (Quill Z., S3 r5; the agent): the moved index and HEAD reflog are only pointers; git stops seeing them once the
  // admin folder leaves `.git/worktrees`. Pin every object they need with refs first, so nothing becomes unreachable.
  // r8 (Quill Z., S3 r7; the agent): the pins must cover the git state that actually moves, and comparing reads taken
  // around the pins is not enough (a change and a change back passes). So the move is checked against what was
  // pinned: right before it, the index is written as a tree again and HEAD and the reflog are read again, and all
  // must equal the pinned values exactly; then the index, HEAD and reflog files must still be the ones that read
  // saw. Any change, or any doubt, keeps the tree (fail closed).
  const pinned = await pinRecovery(git, m, basename(dest))
  if (!pinned.ok) return no('pin-failed', `its git state could not be pinned before the move (${pinned.why}): the tree is kept`)
  const changed = 'its git state changed while it was being pinned (something was staged, committed or checked out): the tree is kept; look at it again'
  const files = await stillPinned(git, m.tree, pinned.state)
  if (files === null) return no('pin-changed', changed)
  // From here to the rename nothing is awaited: the caller's checks and the volume are read in the same tick.
  if (gitFilesOf(m.tree) !== files) return no('pin-changed', changed)
  const notReady = m.ready?.() ?? null
  if (notReady) return no('not-ready', notReady)
  if (lstatSync(m.tree).dev !== trashDev) return no('trash-other-volume', `the Trash (${m.trash}) is on another volume: Workspace only moves a tree there in one step, so it is kept`)
  // r5 (Quill Z., S3 r4 F1; the agent: no `git worktree prune`, ever, it is repository-wide): THIS tree's own git admin
  // folder (`<repo>/.git/worktrees/<id>`: its index, per-worktree config and refs) moves into the Trash beside it, so
  // git stops listing the tree and its admin data stays recoverable. It must be the gitdir the seal recorded (its
  // inode) and on the Trash's volume, or nothing moves.
  const admin = gitdirOf(m.tree)
  if (!admin) return no('admin-unreadable', 'its git admin folder could not be read: the tree is kept')
  const adminSt = lstatSync(admin)
  if (m.gitdirIno === null || adminSt.ino !== m.gitdirIno || !adminSt.isDirectory()) return no('admin-not-ours', 'its git admin folder is not the one Workspace made: the tree is kept')
  if (adminSt.dev !== trashDev) return no('admin-other-volume', `its git admin folder (${admin}) is on another volume than the Trash: the tree is kept`)
  const adminDest = `${dest}.git-admin`
  if ([dest, adminDest, ...(m.extra ?? []).map((s) => dest + s)].some((p) => existsSync(p))) return no('name-taken', 'the Trash already has an item of that name: try again')
  try { renameSync(m.tree, dest) } catch (e) { return no('move-failed', `the tree could not be moved to the Trash (${(e as NodeJS.ErrnoException)?.code ?? String(e)}): it is kept`) }
  try { renameSync(admin, adminDest) } catch (e) {
    // Put the tree back where it was, so git and the folder agree again.
    try { renameSync(dest, m.tree) } catch { return { ok: false, code: 'stranded', movedTo: dest, reason: `the tree is in the Trash at ${dest}, but its git admin folder ${admin} could not be moved (${(e as NodeJS.ErrnoException)?.code ?? String(e)}) and the tree could not be put back: move ${dest} back to ${m.tree} yourself` } }
    return no('admin-move-failed', `its git admin folder could not be moved to the Trash (${(e as NodeJS.ErrnoException)?.code ?? String(e)}): the tree is kept`)
  }
  return { ok: true, movedTo: dest, adminMovedTo: adminDest, pinnedRefs: pinned.refs }
}
