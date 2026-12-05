import { gitExe } from './win-tool-paths'
/**
 * 265 — whose uncommitted edits are these? The prune/archive guard used to
 * read `git status` of the pane's cwd as the pane's own work, so one untracked
 * `tmp/` in the shared repo held 221 of 243 panes ("edit ownership unknown").
 *
 * Closing or suspending a pane never touches a file. What the guard protects
 * is a pane's OWN half-made edit:
 *   - on a tree only it works in (its own worktree/clone as its cwd): every dirty file there;
 *   - anywhere else: the files its transcript shows it wrote (Claude Write/Edit/MultiEdit/NotebookEdit,
 *     Codex apply_patch) that are still uncommitted — in the shared repo or in any other repo (a /private/tmp clone).
 * Dirt the pane did not write does not hold it. A transcript that cannot be read fails closed.
 * Files changed only through a shell command (sed -i, a heredoc) are not attributed: the transcript does not
 * name them reliably.
 *
 * Pure helpers first; `ownEditsOf` does the IO (async, called from the GC gather phase, never the sync act).
 */
import { execFile } from 'child_process'
import { createReadStream } from 'fs'
import { access, lstat, readdir, realpath, stat } from 'fs/promises'
import { dirname, isAbsolute, join, resolve, sep } from 'path'

export interface DirtyEntry {
  /** Absolute path. */
  path: string
  /** An untracked directory git collapsed into one entry (`?? tmp/`): everything under it is dirty. */
  dir: boolean
  /** 516: `??` — not in git at all. Never a pane's half-made edit: see `trackedDirt`. */
  untracked?: true
}

/** `git status --porcelain=v1 -z` run at the repo root → absolute dirty paths. Renames name both sides. */
export function parsePorcelainZ(out: string, root: string): DirtyEntry[] {
  const parts = out.split('\0')
  const entries: DirtyEntry[] = []
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i]
    if (rec.length < 4) continue
    const xy = rec.slice(0, 2)
    const rel = rec.slice(3)
    entries.push({ path: join(root, rel), dir: rel.endsWith('/'), ...(xy === '??' ? { untracked: true as const } : {}) })
    // R/C records carry the source path as the next NUL field.
    if ((xy[0] === 'R' || xy[0] === 'C') && i + 1 < parts.length) entries.push({ path: join(root, parts[++i]), dir: false })
  }
  return entries.map(e => ({ ...e, path: e.dir ? e.path.replace(/\/+$/, '') : e.path }))
}

/** r4 F2: a line is only PARSED when it names a write tool (a cheap literal test: 196 such lines in 153 MB of the
 *  founder's transcripts), and then read as JSON, so key order, spacing and braces inside `content` do not matter. */
const CLAUDE_WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const CLAUDE_WRITE_MARKERS = [...CLAUDE_WRITE_TOOLS].map(t => `"${t}"`)

/** Every tool_use block (at any depth) naming a write tool → its file_path / notebook_path. */
function claudeWritePaths(node: unknown, out: string[], depth = 0): void {
  if (!node || typeof node !== 'object' || depth > 8) return
  if (Array.isArray(node)) { for (const n of node) claudeWritePaths(n, out, depth + 1); return }
  const o = node as Record<string, unknown>
  if (o.type === 'tool_use' && typeof o.name === 'string' && CLAUDE_WRITE_TOOLS.has(o.name) && o.input && typeof o.input === 'object') {
    const input = o.input as Record<string, unknown>
    for (const key of ['file_path', 'notebook_path']) if (typeof input[key] === 'string') out.push(input[key] as string)
    return
  }
  for (const v of Object.values(o)) if (v && typeof v === 'object') claudeWritePaths(v, out, depth + 1)
}
const CODEX_PATCH = /\*\*\* (?:Add File|Update File|Delete File|Move to): ((?:[^"\\]|\\(?!n))+?)(?=\\n|"|$)/g

function unjson(s: string): string {
  try { return JSON.parse(`"${s}"`) as string } catch { return s }
}

/** Paths a transcript chunk shows the agent writing. Relative Codex patch paths resolve against `cwd`. */
export function extractWrittenPaths(text: string, kind: 'claude' | 'codex', cwd: string): string[] {
  const out: string[] = []
  const push = (raw: string) => {
    const p = raw.trim()
    if (p) out.push(isAbsolute(p) ? resolve(p) : resolve(cwd, p))
  }
  if (kind === 'claude') {
    for (const line of text.split('\n')) {
      if (!CLAUDE_WRITE_MARKERS.some(m => line.includes(m))) continue
      let record: unknown
      try { record = JSON.parse(line) } catch { continue } // a partial line: its whole form comes in the next chunk
      const found: string[] = []
      claudeWritePaths(record, found)
      for (const f of found) push(f)
    }
    return out
  }
  CODEX_PATCH.lastIndex = 0
  for (let m = CODEX_PATCH.exec(text); m; m = CODEX_PATCH.exec(text)) push(unjson(m[1]))
  return out
}

/** The written files that are still dirty (exact entry, or under an untracked directory entry). Sorted. */
export function ownDirtyFiles(written: Iterable<string>, dirty: readonly DirtyEntry[]): string[] {
  const exact = new Set(dirty.filter(d => !d.dir).map(d => d.path))
  const dirs = dirty.filter(d => d.dir).map(d => d.path + sep)
  const out = new Set<string>()
  for (const w of written) if (exact.has(w) || dirs.some(d => w.startsWith(d))) out.add(w)
  return [...out].sort()
}

export const BLOCK_LIST_MAX = 5

/** The refusal text: which files hold this pane, relative to `root` when inside it. */
export function describeOwnEdits(files: readonly string[], root: string | null, scope: 'own-tree' | 'transcript' | 'both'): string {
  const rel = (f: string) => (root && f.startsWith(root + sep) ? f.slice(root.length + 1) : f)
  const shown = files.slice(0, BLOCK_LIST_MAX).map(rel).join(', ')
  const more = files.length > BLOCK_LIST_MAX ? ` (+${files.length - BLOCK_LIST_MAX} more)` : ''
  return scope === 'own-tree'
    ? `uncommitted changes in its own working tree: ${shown}${more}`
    : scope === 'both'
      ? `uncommitted changes in its own working tree and edits it wrote elsewhere: ${shown}${more}`
      : `uncommitted edits this pane wrote: ${shown}${more}`
}

// ── IO ────────────────────────────────────────────────────────────────────

export type OwnEdits =
  /** `note` (315): why dirt was found but is not this pane's. */
  | { kind: 'clean'; note?: string }
  | { kind: 'dirty'; files: string[]; detail: string }
  /** Could not prove the pane's edits are committed: fails closed. */
  | { kind: 'unknown'; detail: string }

function git(cwd: string, args: string[]): Promise<{ ok: true; out: string } | { ok: false; status: number | null }> {
  return new Promise(res => {
    execFile(gitExe(), args, { cwd, timeout: 3_000, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err) res({ ok: false, status: typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null })
      else res({ ok: true, out: stdout })
    })
  })
}

const REPO_CACHE_MS = 55_000
type RepoDirtRead = { at: number; value: Promise<{ root: string; dirty: DirtyEntry[] } | 'not-repo' | 'error'> }
const repoCache = new Map<string, RepoDirtRead>()

/** The repo containing `dir` and its dirty entries; cached per directory like the old per-cwd check. */
export function repoDirt(dir: string, now = Date.now()): Promise<{ root: string; dirty: DirtyEntry[] } | 'not-repo' | 'error'> {
  return repoDirtRead(dir, now).value
}

/** Preserve the age of shared git evidence when another cache consumes it. */
export function repoDirtRead(dir: string, now = Date.now()): RepoDirtRead {
  const hit = repoCache.get(dir)
  if (hit && now - hit.at < REPO_CACHE_MS) return hit
  const value = (async () => {
    const top = await git(dir, ['rev-parse', '--show-toplevel'])
    // 128 = not a repository (or the directory is gone): nothing uncommitted there.
    if (!top.ok) return top.status === 128 ? 'not-repo' as const : 'error' as const
    const root = top.out.trim()
    const st = await git(root, ['status', '--porcelain=v1', '-z'])
    if (!st.ok) return 'error' as const
    return { root, dirty: parsePorcelainZ(st.out, root) }
  })().catch(() => 'error' as const)
  const read = { at: now, value }
  repoCache.set(dir, read)
  return read
}

/** Written paths per transcript, read incrementally: a transcript only grows, so later gathers read the tail. */
const scanCache = new Map<string, { offset: number; carry: string; written: Set<string> }>()
export const SCAN_MAX_BYTES = 256 * 1024 * 1024

export async function writtenPathsOf(path: string, kind: 'claude' | 'codex', cwd: string): Promise<Set<string> | null> {
  let size: number
  try { size = (await stat(path)).size } catch { return null }
  let entry = scanCache.get(path)
  if (!entry || size < entry.offset) entry = { offset: 0, carry: '', written: new Set() }
  if (size - entry.offset > SCAN_MAX_BYTES) return null
  if (size > entry.offset) {
    const e = entry
    try {
      await new Promise<void>((res, rej) => {
        const s = createReadStream(path, { start: e.offset, end: size - 1, encoding: 'utf8', highWaterMark: 1024 * 1024 })
        s.on('data', (chunk: string | Buffer) => {
          const text = e.carry + chunk.toString()
          const cut = text.lastIndexOf('\n')
          const whole = cut >= 0 ? text.slice(0, cut) : ''
          e.carry = cut >= 0 ? text.slice(cut + 1) : text
          for (const p of extractWrittenPaths(whole, kind, cwd)) e.written.add(p)
        })
        s.on('end', () => res())
        s.on('error', rej)
      })
    } catch { return null }
    e.offset = size
    entry = e
  }
  scanCache.set(path, entry)
  return entry.written
}

export interface OwnEditsPane {
  kind: 'claude' | 'codex'
  cwd: string | undefined
  /** No other agent pane works in this cwd, and it is not the project's own folder (a worktree/clone of its own). */
  ownTree: boolean
  /** Resolved transcript (Claude JSONL / Codex rollout), null when unknown. */
  transcriptPath: string | null
  /** 315: the pane is a node of a graph run that is OVER (finished, orphaned or archived); when that run started. */
  overRun?: { runId: string; startedAt: number }
  /** 516: folders other panes work in (project folders, cwds shared by several panes). A repo holding one is shared: an
   *  untracked file the pane wrote there is not its half-made edit. Absent = none known. */
  sharedDirs?: ReadonlySet<string>
}

/** 315: Workspace's own project state (graphs, agents, gates, widgets): written by Workspace, never a node's own edit. */
export const WORKSPACE_STATE_DIR = '.hormesis'
/** 315: files looked at to date one dirty entry tree; past it the entry counts as changed (fail closed). */
export const DIRT_WALK_MAX = 20_000

/** Newest change time under `path` (itself included), or null when it cannot be told: gone (a deleted tracked file —
 *  when it was deleted is unknown), unreadable, or more than `budget.left` entries to look at. The later of mtime and
 *  ctime (r2 F3): `cp -p`, `rsync -a` or tar set an old mtime on a file created now; ctime cannot be set from user space
 *  and moves on create, rename and chmod. */
export async function newestMtime(path: string, budget: { left: number }): Promise<number | null> {
  let st
  try { st = await lstat(path) } catch { return null }
  let newest = Math.max(st.mtimeMs, st.ctimeMs)
  if (!st.isDirectory()) return newest
  let names: string[]
  try { names = await readdir(path) } catch { return null }
  for (const name of names) {
    if (--budget.left < 0) return null
    const m = await newestMtime(join(path, name), budget)
    if (m === null) return null
    newest = Math.max(newest, m)
  }
  return newest
}

/**
 * 315 rule, for a node pane of a run that is over whose own edits cannot be read (no transcript): the dirt in its
 * shared tree is NOT its own when every dirty entry — Workspace's own `.hormesis/` state aside — was last modified before
 * the run started. Anything that cannot be dated (a deleted file, an unreadable or too large entry) or that changed
 * after the run started still makes ownership unknown: the pane is kept. Returns the note, or null (keep).
 */
export async function dirtPredatesRun(root: string, dirty: readonly DirtyEntry[], startedAt: number): Promise<string | null> {
  const own = join(root, WORKSPACE_STATE_DIR)
  const budget = { left: DIRT_WALK_MAX }
  let dated = 0
  for (const d of dirty) {
    if (d.path === own || d.path.startsWith(own + sep)) continue
    const m = await newestMtime(d.path, budget)
    if (m === null || m >= startedAt) return null
    dated++
  }
  return `the ${dated} uncommitted entr${dated === 1 ? 'y' : 'ies'} in its shared tree all predate its run (started ${new Date(startedAt).toISOString()})${dated < dirty.length ? `; Workspace's own ${WORKSPACE_STATE_DIR}/ state is not a node's edit` : ''}`
}

/** The ONE unknown-ownership detail a missing transcript creates (shared dirt, nothing read); `force` (315 (5)) may
 *  waive exactly this text. */
export const OWNERSHIP_UNKNOWN_NO_TRANSCRIPT = 'uncommitted changes in shared working tree and its transcript is unreadable; edit ownership unknown'

/** A pane's own uncommitted edits. Extra repos a pane wrote into are bounded: past the bound it fails closed. */
export const MAX_EXTRA_REPOS = 8

/**
 * 516: the dirt that can be a pane's half-made edit. Untracked notes — tmp/ files, hand-offs written into the founder's
 * checkout, where nobody commits them — held every pane that wrote one, for good (27 Oct: 5 of 5 holds). So an untracked
 * file counts only on a tree the pane owns (`ownTree`: a new source file it has not added yet), and never under the
 * repo's top-level tmp/. Tracked changes always count.
 */
export function trackedDirt<T extends { root: string; dirty: DirtyEntry[] } | 'not-repo' | 'error'>(r: T, ownTree = false): T {
  if (typeof r === 'string') return r
  const repo = r as { root: string; dirty: DirtyEntry[] }
  const tmp = join(repo.root, 'tmp')
  return { ...repo, dirty: repo.dirty.filter(d => !d.untracked || (ownTree && d.path !== tmp && !d.path.startsWith(tmp + sep))) } as T
}

export async function ownEditsOf(p: OwnEditsPane): Promise<OwnEdits> {
  if (!p.cwd) return { kind: 'clean' }
  const home = trackedDirt(await repoDirt(p.cwd), p.ownTree)
  if (home === 'error') return { kind: 'unknown', detail: 'git status failed in its working tree; edit ownership unknown' }
  // Its own tree: every dirty file there is its own, transcript or not.
  const ownTreeFiles = p.ownTree && home !== 'not-repo' ? home.dirty.map(d => d.path) : []
  const written = p.transcriptPath ? await writtenPathsOf(p.transcriptPath, p.kind, p.cwd) : null
  if (!written) {
    if (p.ownTree) {
      // r4 F3 limit: without a transcript, edits in OTHER repos cannot be seen; the own tree still decides.
      const files = [...ownTreeFiles].sort()
      return files.length ? { kind: 'dirty', files, detail: describeOwnEdits(files, (home as { root: string }).root, 'own-tree') } : { kind: 'clean' }
    }
    // Nothing dirty where it works and no transcript: nothing to protect that we could name.
    if (home === 'not-repo' || !home.dirty.length) return { kind: 'clean' }
    // 315: a node of a run that is over, in a tree that was already dirty before the run started: not its dirt.
    if (p.overRun) {
      const note = await dirtPredatesRun(home.root, home.dirty, p.overRun.startedAt).catch(() => null)
      if (note) return { kind: 'clean', note: `node of run ${p.overRun.runId}, transcript unreadable: ${note}` }
      // 315: dirt that changed while its run ran is evidence of its own, beyond the transcript: kept.
      return { kind: 'unknown', detail: OWNERSHIP_UNKNOWN_NO_TRANSCRIPT }
    }
    // 571: a shared checkout is always dirty, so "could not read it" held EVERY idle pane there (BirdBite: 0 of 33
    // archivable). Not being able to read a transcript is no evidence the pane wrote anything, and archiving leaves the
    // files exactly where they are.
    return { kind: 'clean', note: 'its transcript could not be read; uncommitted changes in a shared tree are not counted as its own' }
  }
  // r4 F3: a clean own tree proves nothing about the pane's edits in another repo: both are read, always.
  const files: string[] = [...ownTreeFiles]
  // Share parent lookups only for this gather: symlinks and deleted directories
  // must be rechecked next time. Sequential awaits bound filesystem concurrency.
  const paths = pathResolver()
  const writtenReal: string[] = []
  for (const file of written) writtenReal.push(await paths.canonical(file))
  if (home !== 'not-repo' && !p.ownTree) files.push(...ownDirtyFiles(writtenReal, home.dirty))
  const homeRoot = home === 'not-repo' ? null : home.root
  const outside = writtenReal.filter(w => !homeRoot || !w.startsWith(homeRoot + sep))
  const dirs = [...new Set(outside.map(w => dirname(w)))]
  const repos = new Map<string, DirtyEntry[]>()
  const shared = (root: string) => [...(p.sharedDirs ?? [])].some(d => d === root || d.startsWith(root + sep))
  for (const d of dirs) {
    const raw = await repoDirt(await paths.nearestExisting(d))
    const r = trackedDirt(raw, typeof raw !== 'string' && !shared(raw.root))
    if (r === 'not-repo') continue
    if (r === 'error') return { kind: 'unknown', detail: `git status failed for ${d}; edit ownership unknown` }
    if (!repos.has(r.root)) {
      if (repos.size >= MAX_EXTRA_REPOS) return { kind: 'unknown', detail: `wrote into more than ${MAX_EXTRA_REPOS} other repositories; edit ownership unknown` }
      repos.set(r.root, r.dirty)
    }
  }
  for (const dirty of repos.values()) files.push(...ownDirtyFiles(outside, dirty))
  const sorted = [...new Set(files)].sort()
  const elsewhere = sorted.some(f => !ownTreeFiles.includes(f))
  const scope = !ownTreeFiles.length ? 'transcript' : elsewhere ? 'both' : 'own-tree'
  return sorted.length ? { kind: 'dirty', files: sorted, detail: describeOwnEdits(sorted, homeRoot, scope) } : { kind: 'clean' }
}

/** Gather-local async path evidence, shared by siblings, never retained across gathers. */
function pathResolver() {
  const existing = new Map<string, Promise<string>>()
  const canonicalDirs = new Map<string, Promise<string | null>>()
  // git -C needs an existing directory; a deleted file's folder may be gone too.
  function nearestExisting(dir: string): Promise<string> {
    let result = existing.get(dir)
    if (!result) {
      result = (async () => {
        try { await access(dir); return dir } catch {
          const parent = dirname(dir)
          return parent === dir ? dir : nearestExisting(parent)
        }
      })()
      existing.set(dir, result)
    }
    return result
  }
  return {
    nearestExisting,
    async canonical(file: string): Promise<string> {
      const dir = await nearestExisting(dirname(file))
      let target = canonicalDirs.get(dir)
      if (!target) {
        target = realpath(dir).catch(() => null)
        canonicalDirs.set(dir, target)
      }
      const resolved = await target
      // git reports real paths; retain the missing suffix of a deleted path.
      return resolved === null ? file : join(resolved, file.slice(dir.length))
    },
  }
}

/** Tests: forget cached git and transcript reads. */
export function clearOwnEditsCache(): void {
  repoCache.clear()
  scanCache.clear()
}
