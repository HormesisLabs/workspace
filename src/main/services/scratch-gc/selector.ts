/**
 * Scratch GC — the pure selector (docs/PLAN-SCRATCH-GC.md).
 *
 * Given what is on disk, who owns it, which sessions are alive and which
 * files are open, decide what is RECLAIMABLE and, of that, what may be
 * DELETED. Nothing here touches the filesystem; the host gathers, the
 * selector decides, the host acts. The rules the founder asked for:
 *
 *  - only scratch owned by a session with NO running process, older than
 *    12 h, is reclaimable;
 *  - a `/private/tmp/hw-*` dir is deletable only when its owner was
 *    REGISTERED (workspace.resources.registerScratch); unregistered ones are
 *    reported, never deleted;
 *  - never a candidate tree (`hormesis-founder-*`), `dist-pack`, a repo, the
 *    user's home outside scratch, or anything with an open file;
 *  - a live owner keeps everything it owns, whatever its age.
 */

export type ScratchKind = 'scratchpad' | 'hw-dir'

export interface ScratchDir {
  path: string
  kind: ScratchKind
  /** Session that owns it: the Claude session id for a scratchpad, the
   *  registering PTY session for an hw-dir; null when unknown. */
  ownerSessionId: string | null
  /** Last modification anywhere inside (epoch ms); the host samples it. */
  mtime: number
  bytes: number
  /** hw-dirs only: recorded through registerScratch. */
  registered?: boolean
}

export interface ScratchWorld {
  now: number
  dirs: ScratchDir[]
  /** Session ids with a running process (PTY sessions and Claude session ids seen in ps). */
  liveSessionIds: ReadonlySet<string>
  /** Paths (files or dirs) currently open by any process (`lsof +D`); a dir with any open file underneath is kept. */
  openPaths: ReadonlySet<string>
  /** Roots that must never be touched: candidates, dist-pack, project repos, home. */
  protectedRoots: readonly string[]
  /** Where scratch is allowed to live. A dir outside every root is never deletable. */
  scratchRoots: readonly string[]
  minAgeMs?: number
}

export type ScratchDecision = 'delete' | 'report' | 'keep'

export type ScratchReason =
  | 'stale'
  | 'owner-live'
  | 'too-young'
  | 'open-files'
  | 'protected'
  | 'outside-scratch-roots'
  | 'unregistered'
  | 'owner-unknown'

export interface ScratchCandidate extends ScratchDir {
  decision: ScratchDecision
  reasons: ScratchReason[]
}

export interface ScratchSelection {
  candidates: ScratchCandidate[]
  /** Bytes that could be freed: `delete` + `report` (the report shows the whole picture). */
  reclaimableBytes: number
  /** Bytes the host may delete now (`delete` only). */
  deletableBytes: number
  /** Distinct dead owner sessions with reclaimable scratch. */
  sessions: number
  unregistered: number
}

export const SCRATCH_MIN_AGE_MS = 12 * 60 * 60_000

const norm = (p: string): string => (p.length > 1 ? p.replace(/\/+$/, '') : p)
export const isUnder = (path: string, root: string): boolean => {
  const p = norm(path), r = norm(root)
  return p === r || p.startsWith(`${r}/`)
}

/** Each parent of `p` (after norm), nearest first, as `isUnder` sees them: `/a/b` → `/a`; never `/` for a deeper path. */
function* parentsOf(p: string): Generator<string> {
  for (let cut = p.lastIndexOf('/'); cut > 0; cut = p.lastIndexOf('/')) yield (p = p.slice(0, cut))
}

/**
 * 508: `(dir) => paths.some((p) => isUnder(p, dir))` by one Set lookup. Every path and each of its parents is indexed
 * once (shared parents stop the walk), instead of testing every (path, dir) pair: the janitor's classify asked it per
 * entry over every open file (≈2,000 entries × 4,300 names here), a 141 ms main-thread block on release324.
 */
export function anyUnderIndex(paths: Iterable<string>): (dir: string) => boolean {
  const dirs = new Set<string>()
  for (const path of paths) {
    const p = norm(path)
    if (dirs.has(p)) continue
    dirs.add(p)
    for (const up of parentsOf(p)) { if (dirs.has(up)) break; dirs.add(up) }
  }
  return (dir) => dirs.has(norm(dir))
}

/** 508: `(path) => roots.some((r) => isUnder(path, r))` by walking `path`'s parents through a Set. */
export function underAnyIndex(roots: Iterable<string>): (path: string) => boolean {
  const set = new Set([...roots].map(norm))
  return (path) => {
    const p = norm(path)
    if (set.has(p)) return true
    for (const up of parentsOf(p)) if (set.has(up)) return true
    return false
  }
}

export function selectScratch(world: ScratchWorld): ScratchSelection {
  const minAge = world.minAgeMs ?? SCRATCH_MIN_AGE_MS
  const open = [...world.openPaths]
  const candidates: ScratchCandidate[] = []
  for (const d of world.dirs) {
    const reasons: ScratchReason[] = []
    // Hard exclusions first: these never move past "keep", whatever else is true.
    if (world.protectedRoots.some((r) => isUnder(d.path, r) || isUnder(r, d.path))) reasons.push('protected')
    if (!world.scratchRoots.some((r) => isUnder(d.path, r))) reasons.push('outside-scratch-roots')
    if (open.some((o) => isUnder(o, d.path))) reasons.push('open-files')
    if (d.ownerSessionId && world.liveSessionIds.has(d.ownerSessionId)) reasons.push('owner-live')
    if (world.now - d.mtime < minAge) reasons.push('too-young')
    if (reasons.length) { candidates.push({ ...d, decision: 'keep', reasons }); continue }
    // Reclaimable. Deletable only with a known, registered owner.
    if (!d.ownerSessionId) { candidates.push({ ...d, decision: 'report', reasons: ['stale', 'owner-unknown'] }); continue }
    if (d.kind === 'hw-dir' && !d.registered) { candidates.push({ ...d, decision: 'report', reasons: ['stale', 'unregistered'] }); continue }
    candidates.push({ ...d, decision: 'delete', reasons: ['stale'] })
  }
  const reclaimable = candidates.filter((c) => c.decision !== 'keep')
  return {
    candidates,
    reclaimableBytes: reclaimable.reduce((n, c) => n + c.bytes, 0),
    deletableBytes: candidates.filter((c) => c.decision === 'delete').reduce((n, c) => n + c.bytes, 0),
    sessions: new Set(reclaimable.map((c) => c.ownerSessionId ?? `?${c.path}`)).size,
    unregistered: candidates.filter((c) => c.reasons.includes('unregistered')).length,
  }
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n / 1024, i = 0
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
  return `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10} ${units[i]}`
}
