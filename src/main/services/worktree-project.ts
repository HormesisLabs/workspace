import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, writeSync } from 'fs'
import { basename, dirname, isAbsolute } from 'path'
import { locateRepo } from './git-status'

/**
 * Lane 383: a git worktree of a project's repository belongs to that project.
 *
 * A worktree made with `git worktree add ../BirdBite-wt/morning-card-agent` sits BESIDE its repo, so the path-prefix
 * match every "which project is this cwd in?" lookup used said "no project". The agent there then made one
 * (`workspace.createProject`, parent BirdBite) and its agents drew in a box of their own. Here:
 *   - ownerProjectForPath: the project a path belongs to, following a linked worktree back to its main checkout;
 *   - planWorktreeMerges / applyWorktreeMerge / undoWorktreeMerge: projects that exist only because of that gap move
 *     into their owner (tabs moved, the project archived, every step journaled), and back.
 * Read-only towards git: `.git` files are read, no git process runs.
 */

export interface ProjectRow {
  id: string
  name: string
  projectPath: string | null
  isActive: boolean
  parentId?: string | null
  trashedAt?: string | null
}

export interface WorktreeRef {
  /** The worktree's own root folder. */
  root: string
  /** Its folder name: what the card shows. */
  name: string
  /** The repository's main checkout. */
  main: string
}

/** For comparing: `/` separators, no trailing one; on Windows one case too (549, #69: NTFS calls `d:\work\proj`
 *  and `D:\Work\proj` the same folder, and a shell may report either). */
const norm = (p: string): string => {
  const unified = p.replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? unified.toLowerCase() : unified
}
/** Symlink-free form for comparing (`/tmp` vs `/private/tmp`); the path itself when it cannot be resolved. */
function real(p: string): string {
  try { return norm(realpathSync(p)) } catch { return norm(p) }
}

/** True when `path` is `root` or inside it; separator-tolerant (as api-server's cwdInProject). 549 r2: a filesystem
 *  root (`/`, `C:\`, `C:`) is no project's folder and contains only itself, so a pane opened there does not match
 *  every caller (api-server's component binding) and a project registered there does not own the disk. */
export function pathInside(path: string, root: string): boolean {
  const c = norm(path)
  const r = norm(root)
  if (r === '' || /^[a-z]:$/i.test(r)) return c === r
  return c === r || c.startsWith(r + '/')
}

/** The linked worktree `path` sits in (itself or a parent folder), or null: an ordinary checkout, a bare repository's
 *  worktree (no main checkout to belong to), a submodule, or no checkout at all. */
export function linkedWorktreeOf(path: string | null | undefined): WorktreeRef | null {
  if (!path) return null
  // r2: from the REAL path first. A symlink that points into a worktree's subfolder has no `.git` above it where the
  // link lives (or has another repository's), so walking up from the link finds nothing, or the wrong checkout.
  const resolved = real(path)
  const repo = (isAbsolute(resolved) ? locateRepo(resolved) : null) ?? locateRepo(path)
  if (!repo?.worktree || !repo.commonDir) return null
  if (basename(repo.commonDir) !== '.git') return null
  return { root: repo.root, name: basename(repo.root), main: dirname(repo.commonDir) }
}

/**
 * The project whose folder is the longest one containing `path`. r2: both sides are compared in their written AND their
 * symlink-free form (a project stored under an alias, a cwd given by its physical path, or the reverse), and the rank
 * is the length of the project's REAL folder, so an alias with a long name cannot outrank a deeper project.
 */
function longestContaining<T extends ProjectRow>(path: string, projects: T[]): T | null {
  let best: T | null = null
  let bestLen = -1
  const candidates = [norm(path), real(path)]
  for (const p of projects) {
    if (!p.projectPath) continue
    const resolved = real(p.projectPath)
    const roots = [norm(p.projectPath), resolved]
    if (!candidates.some((c) => roots.some((r) => pathInside(c, r)))) continue
    if (resolved.length > bestLen) { best = p; bestLen = resolved.length }
  }
  return best
}

export interface Ownership<T extends ProjectRow> {
  project: T
  /** 'path': the path is inside the project's folder. 'worktree': it is in a linked worktree of the project's repo. */
  via: 'path' | 'worktree'
  worktree?: WorktreeRef
}

const live = (p: ProjectRow): boolean => p.isActive && !p.trashedAt

/**
 * The project `path` belongs to.
 *   1. the open project whose folder contains it (longest wins: nested layouts, and a worktree the human keeps as a
 *      project of its own);
 *   2. else, for a path in a linked worktree, the open project that holds the repository's main checkout;
 *   3. else any project whose folder contains it (archived ones still name a toast's origin, as before 383).
 */
export function ownerProjectForPath<T extends ProjectRow>(
  path: string | null | undefined,
  projects: T[],
  locate: (path: string) => WorktreeRef | null = linkedWorktreeOf,
): Ownership<T> | null {
  if (!path) return null
  const open = projects.filter(live)
  const direct = longestContaining(path, open)
  if (direct) return { project: direct, via: 'path' }
  const worktree = locate(path)
  if (worktree) {
    const owner = longestContaining(worktree.main, open)
    if (owner) return { project: owner, via: 'worktree', worktree }
  }
  const any = longestContaining(path, projects)
  return any ? { project: any, via: 'path' } : null
}

/**
 * Where a pane an agent asks for starts, and in which project.
 *   - a `cwd` in a linked worktree with no project named lands in the open project that owns the repository;
 *   - no `cwd`, and the caller itself sits in a linked worktree of the project: the pane starts in that worktree (as it
 *     did while the worktree was a project of its own), not in the main checkout;
 *   - otherwise as before: the given cwd, else the project's folder.
 */
export function spawnTargetFor<T extends { id: string; projectPath: string | null }>(
  input: { cwd?: string | null; callerDir?: string | null; project: T | null },
  ownerOf: (path: string) => { project: T & { isActive?: boolean }; via: 'path' | 'worktree'; worktree?: WorktreeRef } | null,
): { project: T | null; cwd: string | null } {
  const from = input.cwd || input.callerDir || null
  const owned = from ? ownerOf(from) : null
  const owner = owned?.via === 'worktree' && owned.project.isActive !== false ? owned : null
  const project = input.project ?? (input.cwd && owner ? owner.project : null)
  const worktreeCwd = !input.cwd && project && owner?.project.id === project.id ? owner.worktree?.root ?? null : null
  return { project, cwd: input.cwd || worktreeCwd || project?.projectPath || null }
}

// ── Existing projects that are a worktree of another project ───────────────────────────────────────────────────────

export interface MergePlanItem<T extends ProjectRow> {
  child: T
  parent: T
  worktree: WorktreeRef
}

/**
 * Open projects whose folder IS a linked worktree of another open project's repository, each with that owner.
 * Left alone: a project in `keepSeparate` (the human made or kept it on purpose), one that has projects of its own
 * under it, and one whose owner is itself such a worktree project.
 */
export function planWorktreeMerges<T extends ProjectRow>(
  projects: T[],
  keepSeparate: ReadonlySet<string>,
  locate: (path: string) => WorktreeRef | null = linkedWorktreeOf,
): MergePlanItem<T>[] {
  const open = projects.filter(live)
  const found: MergePlanItem<T>[] = []
  for (const child of open) {
    if (!child.projectPath || keepSeparate.has(child.id)) continue
    const worktree = locate(child.projectPath)
    if (!worktree || real(worktree.root) !== real(child.projectPath)) continue
    if (projects.some((p) => p.parentId === child.id && live(p))) continue
    const parent = longestContaining(worktree.main, open.filter((p) => p.id !== child.id))
    if (!parent) continue
    found.push({ child, parent, worktree })
  }
  const moving = new Set(found.map((f) => f.child.id))
  return found.filter((f) => !moving.has(f.parent.id))
}

export interface MergedTab {
  id: string
  /** The tab's group before the merge. */
  group: string | null
  /** The group the merge gave it (only where it had none), so undo can tell its own change from a later one. */
  groupSet?: string
}

/**
 * Where a merge stands. Each phase is on disk BEFORE the step it names starts, and the next one only after that step
 * is known to be on disk, so a crash at any point leaves a record that says what to finish:
 *   merging → (tabs moved and written, project archived) → merged → undoing → (project reopened, tabs back and
 *   written) → undone.
 */
export type MergePhase = 'merging' | 'merged' | 'undoing' | 'undone'

export interface MergeRecord {
  childId: string
  childName: string
  parentId: string
  parentName: string
  /** The worktree's folder name and path. */
  worktree: string
  path: string
  at: string
  tabs: MergedTab[]
  phase: MergePhase
  undoneAt?: string
}

export interface MergeJournal {
  version: 1
  merges: MergeRecord[]
  /** Project ids never merged and never offered: made by the human for a worktree on purpose, or kept by them. */
  keepSeparate: string[]
  /** Project ids the merge was offered for once (the notice at start is not repeated; the project's menu keeps it). */
  offered: string[]
}

export interface MergeDeps {
  tabsOf(projectId: string): Array<{ id: string; group: string | null }>
  /** Which project a tab is in now; undefined when the tab no longer exists. */
  projectOfTab(tabId: string): string | null | undefined
  groupOfTab(tabId: string): string | null | undefined
  moveTab(tabId: string, projectId: string): void
  setTabGroup(tabId: string, group: string | null): void
  /** Write every pending tab change NOW and say whether all of it is on disk. The tab store defers its writes; a merge
   *  is not done, and must not be recorded as done, until this answers true. */
  flushTabs(): boolean
  setProjectActive(projectId: string, active: boolean): void
  /** Write the record's new state durably; throws when it cannot. */
  record(entry: MergeRecord): void
  now(): Date
}

export class MergeNotDurable extends Error {
  constructor(what: string) { super(`${what}: the tab changes could not be written; it will be finished at the next start`) }
}

/** Steps of a merge from its record, safe to run again: tabs still in the project move to the owner (a tab with no
 *  group takes the project's name), the writes are confirmed, the project is archived, the record says merged. */
function finishMerge(recorded: MergeRecord, deps: MergeDeps): MergeRecord {
  // r3: the record's tab list can be stale. A merge that failed leaves the project open, and it can gain tabs (a new
  // one, or one moved in) before it is finished at the next start. Those join the record, on disk, BEFORE they move,
  // so the whole project moves and undo knows every tab; the project is never archived with a tab still in it.
  let entry = recorded
  const known = new Set(entry.tabs.map((t) => t.id))
  const late: MergedTab[] = deps.tabsOf(entry.childId).filter((t) => !known.has(t.id))
    .map((t) => (t.group ? { id: t.id, group: t.group } : { id: t.id, group: null, groupSet: entry.childName }))
  if (late.length > 0) {
    entry = { ...entry, tabs: [...entry.tabs, ...late] }
    deps.record(entry)
  }
  for (const t of entry.tabs) {
    if (deps.projectOfTab(t.id) !== entry.childId) continue
    deps.moveTab(t.id, entry.parentId)
    if (t.groupSet) deps.setTabGroup(t.id, t.groupSet)
  }
  if (!deps.flushTabs()) throw new MergeNotDurable(`merge of ${entry.childName}`)
  const left = deps.tabsOf(entry.childId).length
  if (left > 0) throw new Error(`merge of ${entry.childName}: ${left} tab(s) are still in the project, so it stays open`)
  deps.setProjectActive(entry.childId, false)
  const done: MergeRecord = { ...entry, phase: 'merged' }
  deps.record(done)
  return done
}

/** Steps of an undo from its record, safe to run again: the project is open, every recorded tab still in the owner is
 *  back (a tab the human moved elsewhere or regrouped since keeps what they chose), the writes are confirmed. */
function finishUndo(entry: MergeRecord, deps: MergeDeps): { record: MergeRecord; restored: number } {
  deps.setProjectActive(entry.childId, true)
  let restored = 0
  for (const t of entry.tabs) {
    if (deps.projectOfTab(t.id) !== entry.parentId) continue
    deps.moveTab(t.id, entry.childId)
    if (t.groupSet && deps.groupOfTab(t.id) === t.groupSet) deps.setTabGroup(t.id, t.group)
    restored++
  }
  if (!deps.flushTabs()) throw new MergeNotDurable(`un-merge of ${entry.childName}`)
  const done: MergeRecord = { ...entry, phase: 'undone', undoneAt: deps.now().toISOString() }
  deps.record(done)
  return { record: done, restored }
}

/**
 * Move a worktree project into its owner: its tabs join the owner (a tab with no group takes the project's name as
 * its group, so the agents still read as one set inside the owner's box), then the project is archived. Nothing is
 * deleted: tasks, surfaces and history stay on the archived project, and undoWorktreeMerge puts the tabs back.
 */
export function applyWorktreeMerge<T extends ProjectRow>(item: MergePlanItem<T>, deps: MergeDeps): MergeRecord {
  const tabs: MergedTab[] = deps.tabsOf(item.child.id).map((t) => (t.group ? { id: t.id, group: t.group } : { id: t.id, group: null, groupSet: item.child.name }))
  const entry: MergeRecord = {
    childId: item.child.id,
    childName: item.child.name,
    parentId: item.parent.id,
    parentName: item.parent.name,
    worktree: item.worktree.name,
    path: item.worktree.root,
    at: deps.now().toISOString(),
    tabs,
    phase: 'merging',
  }
  deps.record(entry)
  return finishMerge(entry, deps)
}

/** Put a merged project back. The record says "undoing" before anything moves. */
export function undoWorktreeMerge(entry: MergeRecord, deps: MergeDeps): { record: MergeRecord; restored: number } {
  const undoing: MergeRecord = { ...entry, phase: 'undoing' }
  deps.record(undoing)
  return finishUndo(undoing, deps)
}

/**
 * At start: finish what a crash interrupted. A record left at "merging" is merged (the human asked for it; its tabs
 * may be half in the owner, the project may or may not be archived yet), one left at "undoing" is undone. Records at
 * rest are untouched. Returns what was finished; a step that still cannot be written stays for the next start.
 */
export function recoverWorktreeMerges(journal: MergeJournal, deps: MergeDeps, onError: (entry: MergeRecord, err: unknown) => void = () => {}): MergeRecord[] {
  const finished: MergeRecord[] = []
  for (const entry of journal.merges) {
    try {
      if (entry.phase === 'merging') finished.push(finishMerge(entry, deps))
      else if (entry.phase === 'undoing') finished.push(finishUndo(entry, deps).record)
    } catch (err) { onError(entry, err) }
  }
  return finished
}

// ── The journal (userData/worktree-merges.json) ────────────────────────────────────────────────────────────────────

export function emptyJournal(): MergeJournal {
  return { version: 1, merges: [], keepSeparate: [], offered: [] }
}

const PHASES: ReadonlySet<string> = new Set(['merging', 'merged', 'undoing', 'undone'])

/** Read the journal; a missing file is empty. An unreadable one THROWS: acting without the keep-separate list or the
 *  unfinished records could undo a choice the human made, so every caller stops instead. */
export function loadMergeJournal(file: string): MergeJournal {
  if (!existsSync(file)) return emptyJournal()
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<MergeJournal>
  if (raw?.version !== 1 || !Array.isArray(raw.merges) || !Array.isArray(raw.keepSeparate)) throw new Error('worktree-merges.json: unknown shape')
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  // A record written before phases existed (r1) was complete when written: merged, or undone when it carries undoneAt.
  const merges = raw.merges.map((m) => (PHASES.has((m as MergeRecord).phase) ? m : { ...m, phase: (m.undoneAt ? 'undone' : 'merged') as MergePhase }))
  return { version: 1, merges, keepSeparate: strings(raw.keepSeparate), offered: strings(raw.offered) }
}

/** Atomic and synced: the new file is complete on disk before it replaces the old one. Throws when it cannot. */
export function saveMergeJournal(file: string, journal: MergeJournal): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  const fd = openSync(tmp, 'w')
  try {
    writeSync(fd, JSON.stringify(journal, null, 2))
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, file)
}

const atRest = (m: MergeRecord): boolean => m.phase === 'undone'

/** The journal with `entry` as the one open record of its project (same project, not yet undone: replaced). A second
 *  attempt after a failed one keeps the tabs the first already recorded (they are in the owner by now). */
export function withRecord(journal: MergeJournal, entry: MergeRecord): MergeJournal {
  const earlier = journal.merges.find((m) => m.childId === entry.childId && !atRest(m))
  const seen = new Set(entry.tabs.map((t) => t.id))
  const tabs = earlier ? [...entry.tabs, ...earlier.tabs.filter((t) => !seen.has(t.id))] : entry.tabs
  const next: MergeRecord = { ...entry, tabs }
  const merges = earlier ? journal.merges.map((m) => (m === earlier ? next : m)) : [...journal.merges, next]
  // Undoing means: keep it separate from now on. In the same write as the phase, so neither exists without the other.
  const keepSeparate = (entry.phase === 'undoing' || entry.phase === 'undone') && !journal.keepSeparate.includes(entry.childId) ? [...journal.keepSeparate, entry.childId] : journal.keepSeparate
  return { ...journal, merges, keepSeparate }
}

/** The open (not undone) record of a project's merge. */
export function liveRecord(journal: MergeJournal, childId: string): MergeRecord | null {
  return journal.merges.find((m) => m.childId === childId && !atRest(m)) ?? null
}

export function withKeptSeparate(journal: MergeJournal, projectId: string): MergeJournal {
  return journal.keepSeparate.includes(projectId) ? journal : { ...journal, keepSeparate: [...journal.keepSeparate, projectId] }
}

export function withOffered(journal: MergeJournal, projectIds: string[]): MergeJournal {
  const fresh = projectIds.filter((id) => !journal.offered.includes(id))
  return fresh.length === 0 ? journal : { ...journal, offered: [...journal.offered, ...fresh] }
}
