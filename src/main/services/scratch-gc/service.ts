import { isSsdWorkPath } from '../work-volume/disk'
import { basename } from 'path'
import { reportLsofMissing } from '../lsof-missing'
import { anyUnderIndex, formatBytes, isUnder, underAnyIndex } from './selector'
import { applyBashEditDiffCap, ARCHIVE_RULE, AUTO_DELETE_KINDS, decide, isReleaseTreeName, OWNERLESS_KINDS, pressureLevel, RETENTION_DEFAULTS, type ArchiveBasis, type OwnerStatus, type PolicyDecision, type PolicyEntry, type PressureLevel, type RetentionPolicy, type ScratchKind } from './policy'
import type { ScratchRegistration } from './registry'
import type { OpenFilesProbe } from './open-files'
import type { WorkProof } from './unique-work'

/**
 * Scratch GC — the service (docs/PLAN-SCRATCH-GC.md; s2: the brief addendum).
 *
 * `scan()` gathers through the host (entries of every kind, the session
 * ledger's verdict per owner, open files, disk), applies the RETENTION POLICY
 * and keeps the result as the current REPORT. `apply()` deletes, and only:
 *   - paths from the LAST scan's `delete` set, re-checked against live
 *     sessions and open files at the moment of deletion; a `report` entry
 *     (foreign, unregistered, owner unknown) only when the human names it
 *     with `confirm` — the one confirm step the policy keeps;
 *   - automatically (`pass`) once the first run after install was confirmed
 *     by the human (`autoEnabled`), or with `confirm: true`.
 * Deletions go to `userData/trash/<entry>` for the undo window when the disk
 * has room (free − size ≥ the GC line), else straight to rm. Every deletion
 * is a JSON line in `userData/scratch-gc/scratch-gc.log` (path, size, owner,
 * kind, rule, reason, trashed). Disk pressure: below 20 GB free a pass runs
 * now; below 10 GB `pressure()` is `pause` (lanes refuse new work) and Health
 * goes red. Transcripts are never an entry.
 */

export interface ScratchDiskInfo { freeBytes: number; totalBytes: number }

export interface ScratchEntry {
  path: string
  kind: ScratchKind
  /** Claude session id (scratchpad; bash-edit-diff when known) or the registering PTY session (hw-dir). */
  ownerSessionId: string | null
  mtime: number
  birth?: number
  bytes: number
  registered?: boolean
  laneId?: string | null
  /** candidate-dist-pack / candidate-tree / dmg: 0 = newest. */
  rank?: number
  /** toolchain-store: a live registration links to it. */
  referenced?: boolean
  /** dmg: the build the founder has installed. */
  installed?: boolean
  /** 231-r2: the entry is a symlink or is reached through one — never followed, never deleted. */
  link?: boolean
  linkTarget?: string | null
}

export interface ScratchGcHost {
  /** Everything the policy may consider, with owner/mtime/bytes sampled. */
  listDirs(): Promise<ScratchEntry[]>
  /** PTY session ids with a live process + Claude session ids seen in ps. */
  liveSessionIds(): Promise<Set<string>>
  /** 534 r3: the part of `liveSessionIds` readable without waiting (PTYs and panes, now). Optional. */
  liveSessionIdsNow?(): Set<string>
  /** 534 r3: hold `path` against every pane and PTY start until the returned release is called; null = already held. */
  reserveRemoval?(path: string): (() => void) | null
  /** 534 r3: the folders of every pane that can run now (not archived), or null when they cannot be read. */
  paneCwdsNow?(): string[] | null
  /**
   * Open files under the given ENTRIES (231: not the roots — `lsof +D /private/tmp/claude-501` took 71 s and
   * failed the whole scan). A probe names the entries it could not check: those are kept, the rest proceed.
   * A plain set means every entry was checked. Throws only when nothing could be checked → "everything open".
   */
  openPaths(paths: readonly string[]): Promise<Set<string> | OpenFilesProbe>
  disk(): Promise<ScratchDiskInfo | null>
  remove(path: string): Promise<void>
  /** Move to the trash dir for the undo window; false when it could not (then rm). Optional. */
  trash?(path: string): Promise<boolean>
  appendLog(line: string): void
  registrations(): ScratchRegistration[]
  forgetRegistration(path: string): void
  /** Automatic deletion is allowed (the first run after install was confirmed). */
  autoEnabled(): boolean
  policy?(): RetentionPolicy
  /** The session ledger's verdict for a session id (s2); absent = v1 rule (not live ⇒ ended at the entry's mtime). */
  ownerStatus?(sessionId: string, live: ReadonlySet<string>): OwnerStatus
  /** The ledger sees the scan's live set (to close sessions that are gone). Optional. */
  reconcileSessions?(live: ReadonlySet<string>): void | Promise<void>
  /** hw-dir: whether the lane it was registered for is still open (null = unknown). Optional. */
  laneOpen?(laneId: string): boolean | null
  /** hw-dir: whether the pane that registered it is gone (closed, not archived). Optional; null = unknown. */
  paneGone?(paneId: string): boolean | null
  /** 311 hw-dir: the registering pane's state (closed = no longer in any tab; archived = no terminal). Optional; null = unknown. */
  paneState?(paneId: string): 'open' | 'archived' | 'closed' | null
  /**
   * 311: archive every file of the copy git does not already hold (a verified tgz), refusing when anything inside was written
   * within `untouchedForMs`. ok → the copy may be removed. Absent → no hw copy is ever removed (fail closed).
   */
  archiveCopy?(path: string, opts: { untouchedForMs: number; preserveAll?: boolean }): Promise<ArchiveResult>
  /**
   * 311-r2 (VERDICT-311 F2): stamp a marker before archiving; after it, is anything in the copy newer than the marker?
   * All three are needed for a removal: absent → the copy is kept (fail closed). `changedSince` throwing = changed.
   */
  beginArchive?(path: string): Promise<string>
  changedSince?(path: string, marker: string): Promise<boolean>
  endArchive?(marker: string): Promise<void>
  /**
   * 231-r4: the unique-work check (unique-work.ts), for the REPORT only — an hw copy is never deleted by a pass
   * whatever it says. Absent → the report says the check is unavailable.
   */
  proveNoUniqueWork?(path: string, registration: ScratchRegistration | undefined): Promise<WorkProof>
  /** Is there a git repository anywhere under this path (231-r5: by content)? `unknown` when the search failed. Absent → no auto-delete. */
  containsGit?(path: string): Promise<'yes' | 'no' | 'unknown'>
  /** 231-r5: a test-output dir holds only known artifacts older than 48 h (test-output.ts). Absent → no test output is auto-deleted. */
  inspectTestOutput?(path: string): Promise<{ ok: true; files: number } | { ok: false; why: string }>
  /** 231-r6: an unused toolchain store holds only node_modules + its lockfile marker (test-output.ts). Absent → no store is auto-deleted. */
  inspectToolchainStore?(path: string): Promise<{ ok: true; files: number } | { ok: false; why: string }>
  protectedRoots(): string[]
  scratchRoots(): string[]
  now(): number
  log: { info(msg: string): void; warn(msg: string): void }
}

/** 311: what archiving a copy did. `archive` is null when every file was already in git (nothing to keep). */
export type ArchiveResult = { ok: true; archive: string | null; files: number; bytes: number } | { ok: false; why: string }

export interface ScratchCandidate extends ScratchEntry {
  decision: PolicyDecision
  reason: string
  rule: string
  /** 311 `hw-archive`: why it may go (re-checked in apply). */
  basis?: ArchiveBasis
  /** 311 hw-dir: who registered it, as the human sees it. */
  ownerName?: string | null
  owner: OwnerStatus['kind']
  /** hw-dir the policy would delete: the unique-work proof it had to pass (231-r2). */
  proof?: WorkProof
}

/** 311: one registered worker copy on the low-disk Health line. */
export interface ScratchCopy { path: string; bytes: number; mtime: number; ownerName: string | null; decision: PolicyDecision; reason: string; cleanable: boolean }

/** One line of the "what would be deleted" list. */
export interface ScratchPreviewEntry { path: string; kind: ScratchKind; bytes: number; mtime: number; reason: string; needsConfirm: boolean }

export interface ScratchGcRun {
  at: number; trigger: string; deleted: number; freedBytes: number; trashedBytes: number; skipped: number
  /**
   * What the VOLUME actually gained, from a `disk()` read before and after —
   * the only honest figure (r3, the agent's correction of 20 Sep). The per-entry
   * byte counts are `du`-derived, and `du` counts a cloned block once per
   * clone: 138 lane copies read as ~2 GB each when the real delta was ~22 MB
   * each. null when either disk read failed. Never negative: another process
   * writing during the pass would otherwise make a successful reap read as a
   * loss.
   */
  deltaBytes: number | null
}

export interface ScratchGcReport {
  scannedAt: number
  disk: ScratchDiskInfo | null
  pressure: PressureLevel
  reclaimableBytes: number
  deletableBytes: number
  /** Bytes in `report` entries: foreign / unregistered / unknown owner — the human's call. */
  reportBytes: number
  trashBytes: number
  sessions: number
  unregistered: number
  foreign: number
  byKind: Partial<Record<ScratchKind, { count: number; bytes: number; deletable: number }>>
  candidates: ScratchCandidate[]
  /** Why the scan is incomplete, when it is (lsof failed → nothing deletable). */
  errors: string[]
  /** Entries whose open-file check failed on its own (kept; the rest of the scan stands). */
  unchecked: number
  summary: string
  lastRun: ScratchGcRun | null
  /** False until a human confirmed the first GC after install: passes only report. */
  autoEnabled: boolean
}

export interface ScratchGcApplyResult {
  ok: boolean
  applied: boolean
  deleted: Array<{ path: string; bytes: number; ownerSessionId: string | null; trashed: boolean; archive?: string | null; archivedFiles?: number }>
  skipped: Array<{ path: string; reason: string }>
  freedBytes: number
  summary: string
  error?: string
}

/** Below this much reclaimable scratch, Health says nothing. */
export const SCRATCH_REPORT_MIN_BYTES = 512 * 1024 ** 2
/** Under pressure, a pass repeats at most this often. */
export const PRESSURE_PASS_MIN_GAP_MS = 15 * 60_000
const TRASH_HEADROOM_BYTES = 20 * 1024 ** 3
/** New unique-work checks per scan (231-r4): report detail only, so a bounded cost per pass. */
export const PROOFS_PER_SCAN = 8

export class ScratchGcService {
  private current: ScratchGcReport | null = null
  private inflight: Promise<ScratchGcReport> | null = null
  private lastRun: ScratchGcRun | null = null
  private lastDeleted: string[] = []
  private lastPassAt = 0
  private readonly proofCache = new Map<string, { mtime: number; proof: WorkProof }>()

  constructor(private readonly host: ScratchGcHost) {}

  report(): ScratchGcReport | null { return this.current }
  /** What the last `apply` actually removed — the governor says this out loud at red. */
  lastDeletedPaths(): string[] { return [...this.lastDeleted] }

  /**
   * What a GC would take, NEWEST LAST (BRIEF-janitor.md item 4). Newest last
   * because the list is read from the bottom, where the thing you might still
   * want is: the oldest scratch scrolls away, the copy you cut ten minutes ago
   * is the line under your eyes.
   */
  preview(limit = 40): ScratchPreviewEntry[] {
    const cs = (this.current?.candidates ?? []).filter((c) => c.decision !== 'keep')
    return [...cs].sort((a, b) => a.mtime - b.mtime).slice(-limit)
      .map((c) => ({ path: c.path, kind: c.kind, bytes: c.bytes, mtime: c.mtime, reason: c.reason, needsConfirm: c.decision === 'report' }))
  }
  /**
   * 311: the REGISTERED worker copies, biggest first, for the low-disk Health line (release trees excluded). `cleanable` =
   * no guard holds it (open files, a link, a protected path, this app's own session): the human's one-click clean may take it.
   * Bytes are `du` figures — an APFS clone shares blocks with its base, so the disk gains less than the sum.
   */
  copies(limit = 10): ScratchCopy[] {
    return (this.current?.candidates ?? [])
      .filter((c) => c.kind === 'hw-dir' && c.registered && !isReleaseTreeName(basenameOf(c.path)))
      .sort((a, b) => b.bytes - a.bytes).slice(0, limit)
      .map((c) => ({ path: c.path, bytes: c.bytes, mtime: c.mtime, ownerName: c.ownerName ?? null, decision: c.decision, reason: c.reason, cleanable: c.rule !== 'guard' }))
  }
  policy(): RetentionPolicy { return this.host.policy?.() ?? RETENTION_DEFAULTS }
  /** Disk-pressure level from the last reading (`ok` before any). */
  pressure(): PressureLevel { return this.current?.pressure ?? 'ok' }

  scan(): Promise<ScratchGcReport> {
    return (this.inflight ??= this.doScan().finally(() => { this.inflight = null }))
  }

  private ownerOf(e: ScratchEntry, live: ReadonlySet<string>): OwnerStatus {
    if (OWNERLESS_KINDS.includes(e.kind)) return { kind: 'none' }
    if (!e.ownerSessionId) return (e.kind === 'hw-dir' || e.kind === 'test-fixture') ? { kind: 'none' } : { kind: 'foreign' }
    if (this.host.ownerStatus) return this.host.ownerStatus(e.ownerSessionId, live)
    return live.has(e.ownerSessionId) ? { kind: 'live' } : { kind: 'ended', endedAt: e.mtime }
  }

  private async doScan(): Promise<ScratchGcReport> {
    const errors: string[] = []
    const now = this.host.now()
    const [dirs, live, disk] = await Promise.all([
      this.host.listDirs().catch((err) => { errors.push(`list: ${msg(err)}`); return [] as ScratchEntry[] }),
      this.host.liveSessionIds().catch((err) => { errors.push(`processes: ${msg(err)}`); return null }),
      this.host.disk().catch(() => null),
    ])
    const scratchRoots = this.host.scratchRoots()
    let probe: OpenFilesProbe
    try {
      probe = asProbe(await this.host.openPaths(dirs.map((d) => d.path)))
      for (const n of probe.notes) this.host.log.warn(`[scratch-gc] open files: ${n}`)
      if (probe.lsofMissing) reportLsofMissing(this.host.log)
    } catch (err) {
      // Fail closed: with no open-file evidence nothing is deletable.
      errors.push(`open files: ${msg(err)}`)
      probe = { open: new Set(), unchecked: new Set(dirs.map((d) => d.path)), method: 'per-dir', notes: [] }
    }
    if (live) { try { await this.host.reconcileSessions?.(live) } catch (err) { errors.push(`ledger: ${msg(err)}`) } }
    const regs = new Map(this.host.registrations().map((r) => [r.path, r]))
    const protectedRoots = this.host.protectedRoots()
    const policy = this.policy()
    // 508: indexed once per scan (the pairwise .some over every open file was entries × names on the main thread).
    const openUnder = anyUnderIndex(probe.open)
    // An entry is unchecked when it, an entry above it or one inside it could not be probed.
    const isUnchecked = uncheckedIndex(probe.unchecked)
    const classify = (d: ScratchEntry): ScratchCandidate & { guarded: boolean } => {
      // Explicit lane ownership wins over a fixture-looking basename.
      if (d.kind === 'test-fixture' && regs.has(d.path)) d = { ...d, kind: 'hw-dir' }
      const reg = d.kind === 'hw-dir' ? regs.get(d.path) : undefined
      const e: ScratchEntry & { ownerName?: string | null } = reg ? { ...d, ownerSessionId: reg.ownerSessionId, registered: true, laneId: reg.laneId ?? d.laneId ?? null, ownerName: reg.ownerName ?? reg.label ?? null } : d.kind === 'hw-dir' ? { ...d, registered: false } : d
      // No process table → every owner counts as live: report what is old, delete nothing.
      const owner: OwnerStatus = live ? this.ownerOf(e, live) : (e.ownerSessionId ? { kind: 'live' } : { kind: 'none' })
      // The owner-less kinds are the ones the policy ranks rather than attributes (candidates, DMGs,
      // the toolchain store, trash, test artifacts): they live under a protected root by definition,
      // so the protected-root guard would keep every one of them forever.
      const ranked = OWNERLESS_KINDS.includes(e.kind)
      const insideScratch = ranked || scratchRoots.some((r) => isUnder(e.path, r))
      const protectedPath = !insideScratch || (!ranked && protectedRoots.some((r) => isUnder(e.path, r) || isUnder(r, e.path)))
      const entry: PolicyEntry = {
        path: e.path, kind: e.kind, bytes: e.bytes, mtime: e.mtime, birth: e.birth, owner, registered: e.registered, rank: e.rank,
        referenced: e.referenced, installed: e.installed, link: e.link, linkTarget: e.linkTarget,
        ownerPaneGone: reg?.ownerPaneId && this.host.paneGone ? this.host.paneGone(reg.ownerPaneId) === true : false,
        ownerPane: reg?.ownerPaneId && this.host.paneState ? this.host.paneState(reg.ownerPaneId) : undefined,
        releaseTree: e.kind === 'hw-dir' && isReleaseTreeName(basenameOf(e.path)),
        laneOpen: e.laneId && this.host.laneOpen ? this.host.laneOpen(e.laneId) : null,
        openFiles: openUnder(e.path), openUnknown: isUnchecked(e.path), protected: protectedPath,
      }
      const v = decide(entry, policy, now)
      return { ...e, decision: v.decision, reason: v.reason, rule: v.rule, ...(v.basis ? { basis: v.basis } : {}), owner: owner.kind, guarded: v.rule === 'guard' }
    }
    // QA-19: this runs on the main thread — yield to the event loop every YIELD_EVERY entries (2,000+ a scan).
    const decided: Array<ScratchCandidate & { guarded: boolean }> = []
    for (const [i, d] of dirs.entries()) {
      if (i > 0 && i % YIELD_EVERY === 0) await yieldToLoop()
      decided.push(classify(d))
    }
    const capped: ScratchCandidate[] = applyBashEditDiffCap(decided, policy).map(({ guarded: _g, ...c }) => {
      // With no live set nothing may be deleted, only reported.
      return !live && c.decision === 'delete' ? { ...c, decision: 'report' as const } : c
    })
    // 231-r4 (PM ruling): a pass deletes only the allowlisted, app-owned, regenerable kinds, and none containing a `.git`.
    // Everything else it would have deleted is REPORTED for the human; hw copies carry the unique-work result.
    const candidates: ScratchCandidate[] = []
    let proofs = 0
    for (const c of capped) {
      let x = c.decision === 'delete' ? await this.gated(c) : c
      if (x.kind === 'hw-dir' && x.decision === 'report') { const r = await this.withProof(x, regs.get(x.path), proofs < PROOFS_PER_SCAN); if (r.fresh) proofs++; x = r.c }
      candidates.push(x)
    }
    const sum = (cs: ScratchCandidate[]) => cs.reduce((n, c) => n + c.bytes, 0)
    const reclaimable = candidates.filter((c) => c.decision !== 'keep')
    const byKind: ScratchGcReport['byKind'] = {}
    for (const c of candidates) {
      const k = (byKind[c.kind] ??= { count: 0, bytes: 0, deletable: 0 })
      k.count++; k.bytes += c.bytes; if (c.decision === 'delete') k.deletable += c.bytes
    }
    const report: ScratchGcReport = {
      scannedAt: now, disk, pressure: pressureLevel(disk?.freeBytes ?? null),
      reclaimableBytes: sum(reclaimable), deletableBytes: sum(candidates.filter((c) => c.decision === 'delete')),
      reportBytes: sum(candidates.filter((c) => c.decision === 'report')), trashBytes: sum(candidates.filter((c) => c.kind === 'trash')),
      sessions: new Set(reclaimable.filter((c) => c.ownerSessionId).map((c) => c.ownerSessionId)).size,
      unregistered: candidates.filter((c) => c.kind === 'hw-dir' && !c.registered && c.decision === 'report').length,
      // Sessions Workspace did not start (the policy's `foreign` rule) — not every report entry with no known owner (231-r4).
      foreign: candidates.filter((c) => c.rule === 'foreign' && c.decision === 'report').length,
      byKind, candidates, errors, unchecked: candidates.filter((c) => isUnchecked(c.path)).length, summary: '', lastRun: this.lastRun, autoEnabled: this.host.autoEnabled(),
    }
    report.summary = summarize(report)
    this.current = report
    this.host.log.info(`[scratch-gc] ${report.summary}${errors.length ? ` (errors: ${errors.join('; ')})` : ''}`)
    return report
  }

  /** 534 r2: the registering pane is still there, or its state could not be read. Asked again around every rescue, a human's included. */
  private ownerPaneExists(c: ScratchCandidate): boolean {
    if (c.kind !== 'hw-dir') return false
    const reg = this.host.registrations().find((r) => r.path === c.path)
    if (!reg?.ownerPaneId || !this.host.paneState) return false
    return this.host.paneState(reg.ownerPaneId) !== 'closed'
  }

  /**
   * 534 r3: why a rescued copy must stay after all, from what is readable without waiting: its lane, its owner pane, any
   * pane working in it, and its owner session against `live` plus the PTYs of this moment. Synchronous on purpose: `apply`
   * reserves the copy just before and dispatches the rm right after.
   */
  private keptAtRemoval(c: ScratchCandidate, live: Set<string> | null, policy: RetentionPolicy): string | null {
    if (c.basis === 'lane-closed' && (!c.laneId || this.host.laneOpen?.(c.laneId) !== false)) return 'lane reopened while archiving: kept'
    if (this.ownerPaneExists(c)) return 'pane reopened while archiving: kept'
    const cwds = this.host.paneCwdsNow ? this.host.paneCwdsNow() : []
    if (cwds === null) return 'the pane list could not be read: kept'
    if (cwds.some((w) => isUnder(w, c.path))) return 'a pane works in it: kept'
    if (!c.ownerSessionId || !live) return null
    const now = this.host.liveSessionIdsNow ? new Set([...live, ...this.host.liveSessionIdsNow()]) : live
    const owner = this.host.ownerStatus?.(c.ownerSessionId, now)
    if (now.has(c.ownerSessionId) || owner?.kind === 'live' || owner?.kind === 'current' ||
      (c.basis === 'session-ended' && (owner?.kind !== 'ended' || this.host.now() - owner.endedAt < policy.scratchpadHours * HOUR)) ||
      (c.basis === 'session-closed' && (owner?.kind !== 'ended' || !owner.paneClosed))) return 'owner resumed while archiving: kept'
    return null
  }

  /** 231-r4: a `delete` survives only for an allowlisted kind with no `.git` under it; otherwise it becomes a report. */
  private async externalCopyProof(c: ScratchCandidate): Promise<string | null> {
    if (c.kind !== 'hw-dir' || !isSsdWorkPath(c.path)) return null
    const reg = this.host.registrations().find((r) => r.path === c.path)
    const proof = await this.host.proveNoUniqueWork?.(c.path, reg).catch(() => null)
    return proof?.verdict === 'none' ? null : `SSD copy kept: ${proof?.why ?? 'unique work could not be ruled out'}`
  }

  private async gated(c: ScratchCandidate): Promise<ScratchCandidate> {
    const keep = await this.externalCopyProof(c)
    if (keep) return { ...c, decision: 'report', rule: 'ssd-unique-work', reason: keep }
    // 311: a registered hw copy goes by archive-then-delete (apply); no archive port → nothing is removed (fail closed).
    if ((c.kind === 'hw-dir' || c.kind === 'scratchpad') && c.rule === ARCHIVE_RULE) {
      if (c.kind === 'scratchpad' && !this.host.ownerStatus) return { ...c, decision: 'report', rule: 'no-ledger', reason: 'session ownership unavailable: kept' }
      return this.host.archiveCopy ? c : { ...c, decision: 'report', rule: 'no-archive', reason: `${c.reason}, but archiving is unavailable — you confirm` }
    }
    if (!AUTO_DELETE_KINDS.includes(c.kind)) return { ...c, decision: 'report', rule: 'not-allowlisted', reason: `${c.reason} — never deleted automatically (${c.kind}), you confirm` }
    const git = this.host.containsGit ? await this.host.containsGit(c.path).catch(() => 'unknown' as const) : 'unknown'
    if (git !== 'no') return { ...c, decision: 'report', rule: 'contains-git', reason: `${c.reason}, but ${git === 'yes' ? 'it contains a git repository' : 'it could not be checked for a git repository'} — you confirm` }
    if (c.kind === 'playwright-artifact' || c.kind === 'test-fixture') {
      const t = this.host.inspectTestOutput ? await this.host.inspectTestOutput(c.path).catch((err) => ({ ok: false as const, why: `inspection failed: ${msg(err)}` })) : { ok: false as const, why: 'no test-output inspection available' }
      if (!t.ok) return { ...c, decision: 'report', rule: 'test-output', reason: `${c.reason}, but ${t.why} — you confirm` }
    }
    if (c.kind === 'toolchain-store') {
      const t = this.host.inspectToolchainStore ? await this.host.inspectToolchainStore(c.path).catch((err) => ({ ok: false as const, why: `inspection failed: ${msg(err)}` })) : { ok: false as const, why: 'no store inspection available' }
      if (!t.ok) return { ...c, decision: 'report', rule: 'toolchain-store', reason: `${c.reason}, but ${t.why} — you confirm` }
    }
    return c
  }

  /**
   * The unique-work result on an hw copy's report line. Cached by path + mtime; at most PROOFS_PER_SCAN new checks a
   * scan (each is a find + git + diff over a whole tree), the rest say "pending". It never makes anything deletable.
   */
  private async withProof(c: ScratchCandidate, reg: ScratchRegistration | undefined, mayRun: boolean): Promise<{ c: ScratchCandidate; fresh: boolean }> {
    const hit = this.proofCache.get(c.path)
    let proof: WorkProof | null = hit && hit.mtime === c.mtime ? hit.proof : null
    let fresh = false
    if (!proof && mayRun) {
      proof = this.host.proveNoUniqueWork
        ? await this.host.proveNoUniqueWork(c.path, reg).catch((err): WorkProof => ({ verdict: 'unknown', why: `check failed: ${msg(err)}` }))
        : { verdict: 'unknown', why: 'no unique-work check available' }
      this.proofCache.set(c.path, { mtime: c.mtime, proof }); fresh = true
    }
    const tail = !proof ? 'unique-work check pending (next scan)'
      : proof.verdict === 'found' ? `holds work: ${proof.why}` : proof.verdict === 'unknown' ? `unique work not ruled out: ${proof.why}` : `no unique work found (${proof.why})`
    return { c: { ...c, ...(proof ? { proof } : {}), reason: `${c.reason} · ${tail}` }, fresh }
  }

  /**
   * Delete from the current report. `paths` narrows to a subset (the Health
   * card's confirm passes exactly what it showed); with `confirm`, named
   * `report` entries may go too. Without `confirm` only `autoEnabled` allows it.
   */
  async apply(opts: { confirm?: boolean; paths?: string[]; reason?: string; trigger?: string; minimumIdleMs?: number } = {}): Promise<ScratchGcApplyResult> {
    const report = this.current
    if (!report) return { ok: false, applied: false, deleted: [], skipped: [], freedBytes: 0, summary: 'no scan yet', error: 'scan first' }
    if (!opts.confirm && !this.host.autoEnabled()) {
      return { ok: false, applied: false, deleted: [], skipped: [], freedBytes: 0, summary: 'deletion needs a confirm (the first GC after install is confirmed by the human)', error: 'not confirmed' }
    }
    const wanted = opts.paths ? new Set(opts.paths) : null
    // 311: with a confirm, a NAMED registered hw copy no guard holds may go too (the low-disk one-click clean) — still archived
    // first, and still skipped at the moment of removal when its owner runs, a file is open, or it is a release tree.
    const confirmedCopy = (c: ScratchCandidate) => c.kind === 'hw-dir' && c.registered === true && c.rule !== 'guard'
    const allowed = (c: ScratchCandidate) => c.decision === 'delete' || ((c.decision === 'report' || confirmedCopy(c)) && !!opts.confirm && !!wanted?.has(c.path))
    const targets = report.candidates.filter((c) => allowed(c) && (!wanted || wanted.has(c.path)))
    const skipped: ScratchGcApplyResult['skipped'] = []
    if (wanted) for (const p of wanted) if (!targets.some((c) => c.path === p)) skipped.push({ path: p, reason: 'not in the current deletable set (rescan, or it is kept)' })
    // Re-check at the moment of deletion: a session may have come back.
    let live: Set<string>
    let probe: OpenFilesProbe
    try { live = await this.host.liveSessionIds() } catch (err) { return { ok: false, applied: false, deleted: [], skipped, freedBytes: 0, summary: `cannot read processes: ${msg(err)}`, error: msg(err) } }
    try { probe = asProbe(await this.host.openPaths(targets.map((c) => c.path))) } catch (err) { return { ok: false, applied: false, deleted: [], skipped, freedBytes: 0, summary: `cannot read open files: ${msg(err)}`, error: msg(err) } }
    const openUnder = anyUnderIndex(probe.open), isUnchecked = uncheckedIndex(probe.unchecked)
    const diskBefore = await this.host.disk().catch(() => null)
    const deleted: ScratchGcApplyResult['deleted'] = []
    const reason = opts.reason ?? (opts.confirm ? 'human-confirm' : 'auto')
    let free = diskBefore?.freeBytes ?? 0
    const policy = this.policy()
    for (const c of targets) {
      // Every rescue path keeps a resumed owner, regardless of its eligibility basis.
      const archiveRule = (c.kind === 'hw-dir' || c.kind === 'scratchpad') && c.rule === ARCHIVE_RULE && c.decision === 'delete'
      if (c.ownerSessionId && live.has(c.ownerSessionId)) { skipped.push({ path: c.path, reason: 'owner is running again' }); continue }
      if (c.ownerSessionId && this.host.ownerStatus && this.host.ownerStatus(c.ownerSessionId, live).kind === 'current') { skipped.push({ path: c.path, reason: "this app's own session" }); continue }
      if (openUnder(c.path)) { skipped.push({ path: c.path, reason: 'a file is open under it' }); continue }
      if (isUnchecked(c.path)) { skipped.push({ path: c.path, reason: 'could not check its open files' }); continue }
      if (c.link) { skipped.push({ path: c.path, reason: 'a symbolic link: never deleted' }); continue }
      // 231-r4: an AUTOMATIC delete is gated again now (a `.git` may have appeared since the scan). A human-confirmed
      // report entry is the human's call: they read the unique-work line and chose.
      if (c.decision === 'delete') {
        const again = await this.gated(c)
        if (again.decision !== 'delete') { skipped.push({ path: c.path, reason: again.reason }); continue }
      }
      if (c.kind === 'hw-dir' || c.kind === 'scratchpad') {
        const keep = await this.externalCopyProof(c)
        if (keep) { skipped.push({ path: c.path, reason: keep }); continue }
        // 311: every hw copy, automatic or confirmed, is ARCHIVED first (what git does not hold, verified), then removed.
        // The archive is the undo; the trash is not used (it would keep every block).
        if (isReleaseTreeName(basenameOf(c.path))) { skipped.push({ path: c.path, reason: 'a release tree: never removed' }); continue }
        if (this.ownerPaneExists(c)) { skipped.push({ path: c.path, reason: 'its owner pane still exists: kept' }); continue }
        const { archiveCopy, beginArchive, changedSince, endArchive } = this.host
        if (!archiveCopy || !beginArchive || !changedSince) { skipped.push({ path: c.path, reason: 'archiving is unavailable: kept' }); continue }
        const untouchedForMs = !archiveRule || c.basis === 'lane-closed' || c.basis === 'session-closed' ? 0 : c.kind === 'scratchpad' ? policy.scratchpadHours * HOUR : c.basis === 'idle' ? policy.hwDirIdleHours * HOUR : policy.hwDirOwnerGoneHours * HOUR
        if (c.basis === 'lane-closed' && (!c.laneId || this.host.laneOpen?.(c.laneId) !== false)) { skipped.push({ path: c.path, reason: 'lane no longer closed: kept' }); continue }
        let marker: string | null = null
        try {
          marker = await beginArchive(c.path)
          const a = await archiveCopy(c.path, { untouchedForMs: Math.max(untouchedForMs, opts.minimumIdleMs ?? 0), preserveAll: c.kind === 'scratchpad' || !c.registered })
          if (!a.ok) { skipped.push({ path: c.path, reason: `not archived (${a.why}): kept` }); continue }
          // 311-r2 (VERDICT-311 F2): the archive takes minutes. Anything written or opened in the copy meanwhile was not
          // archived: it keeps the copy (the tgz stays as a harmless extra).
          const changed = await changedSince(c.path, marker).catch(() => true)
          let reopened = true
          try {
            const again = asProbe(await this.host.openPaths([c.path]))
            reopened = [...again.open].some((o) => isUnder(o, c.path)) || [...again.unchecked].some((u) => isUnder(c.path, u) || isUnder(u, c.path))
          } catch { reopened = true }
          if (changed || reopened) { skipped.push({ path: c.path, reason: 'changed while archiving: kept' }); continue }
          // 534 r3 (329 RC R1): both reads below wait, and a pane can be reopened meanwhile (the live reader snapshots its
          // PTYs before its own wait). So the checks that need no wait run after the LAST await, and the rm is dispatched in
          // the same synchronous step: nothing can reopen the pane between that check and the worker request.
          const freshLive = c.ownerSessionId ? await this.host.liveSessionIds() : null
          const keepAfterArchive = await this.externalCopyProof(c)
          if (keepAfterArchive) { skipped.push({ path: c.path, reason: keepAfterArchive }); continue }
          // 534 r3 (Codex recheck X2): the request is not the rm. The copy is reserved from these checks until the worker
          // answers, so a reopen, a wake or a new pane in it is refused meanwhile (`worker-trees/lock.ts`), and a worker
          // error or timeout releases it with the copy kept.
          const release = this.host.reserveRemoval?.(c.path)
          if (release === null) { skipped.push({ path: c.path, reason: 'it is already being removed' }); continue }
          try {
            const late = this.keptAtRemoval(c, freshLive, policy)
            if (late) { skipped.push({ path: c.path, reason: late }); continue }
            await this.host.remove(c.path)
          } finally { release?.() }
          free += c.bytes
          deleted.push({ path: c.path, bytes: c.bytes, ownerSessionId: c.ownerSessionId, trashed: false, archive: a.archive, archivedFiles: a.files })
          this.host.appendLog(JSON.stringify({ at: new Date(this.host.now()).toISOString(), path: c.path, bytes: c.bytes, owner: c.ownerSessionId, ownerName: c.ownerName ?? null, kind: c.kind, rule: c.rule, basis: c.basis ?? null, why: c.reason, reason, trashed: false, archive: a.archive, archivedFiles: a.files }))
          this.host.forgetRegistration(c.path)
        } catch (err) {
          skipped.push({ path: c.path, reason: `archive or rm failed: ${msg(err)}` })
        } finally {
          if (marker) await endArchive?.(marker).catch(() => {})
        }
        continue
      }
      try {
        // The undo window only when the disk can afford a second copy above the GC line; trash entries never go back to trash.
        let trashed = false
        if (c.kind !== 'trash' && this.host.trash && diskBefore && free - c.bytes >= TRASH_HEADROOM_BYTES) trashed = await this.host.trash(c.path).catch(() => false)
        if (!trashed) { await this.host.remove(c.path); free += c.bytes }
        deleted.push({ path: c.path, bytes: c.bytes, ownerSessionId: c.ownerSessionId, trashed })
        this.host.appendLog(JSON.stringify({ at: new Date(this.host.now()).toISOString(), path: c.path, bytes: c.bytes, owner: c.ownerSessionId, kind: c.kind, rule: c.rule, why: c.reason, reason, trashed }))
      } catch (err) {
        skipped.push({ path: c.path, reason: `rm failed: ${msg(err)}` })
      }
    }
    const freedBytes = deleted.filter((d) => !d.trashed).reduce((n, d) => n + d.bytes, 0)
    const trashedBytes = deleted.filter((d) => d.trashed).reduce((n, d) => n + d.bytes, 0)
    // The real delta, not the sum of `du` figures. A trashed entry is a rename on the same volume,
    // so it frees nothing and this correctly says so.
    const diskAfter = deleted.length ? await this.host.disk().catch(() => null) : diskBefore
    const deltaBytes = diskBefore && diskAfter ? Math.max(0, diskAfter.freeBytes - diskBefore.freeBytes) : null
    this.lastRun = { at: this.host.now(), trigger: opts.trigger ?? reason, deleted: deleted.length, freedBytes, trashedBytes, skipped: skipped.length, deltaBytes }
    this.lastDeleted = deleted.map((d) => d.path)
    // The report no longer lists what is gone.
    const gone = new Set(deleted.map((d) => d.path))
    const rest = report.candidates.filter((c) => !gone.has(c.path))
    const sum = (cs: ScratchCandidate[]) => cs.reduce((n, c) => n + c.bytes, 0)
    this.current = { ...report, candidates: rest, deletableBytes: sum(rest.filter((c) => c.decision === 'delete')), reportBytes: sum(rest.filter((c) => c.decision === 'report')), reclaimableBytes: sum(rest.filter((c) => c.decision !== 'keep')), lastRun: this.lastRun, disk: diskAfter ?? diskBefore ?? report.disk }
    this.current.summary = summarize(this.current)
    const archived = deleted.filter((d) => d.archive).length
    const summary = `deleted ${deleted.length} entr${deleted.length === 1 ? 'y' : 'ies'} (${formatBytes(freedBytes + trashedBytes)}${trashedBytes ? `, ${formatBytes(trashedBytes)} in the undo window` : ''}${archived ? `; ${archived} archived first` : ''})${skipped.length ? `, skipped ${skipped.length}` : ''}`
    this.host.log.info(`[scratch-gc] ${summary}`)
    return { ok: true, applied: deleted.length > 0, deleted, skipped, freedBytes: freedBytes + trashedBytes, summary }
  }

  /** What the scheduled pass does: scan, then delete only once automatic GC is on and the scan is complete. */
  async pass(trigger: string): Promise<ScratchGcReport> {
    this.lastPassAt = this.host.now()
    const report = await this.scan()
    if (this.host.autoEnabled() && report.deletableBytes > 0 && report.errors.length === 0) {
      await this.apply({ reason: `auto:${trigger}`, trigger })
    }
    return this.current ?? report
  }

  /**
   * 435 S1 r3 (Quill Z.): a pass for pressure measured on ANOTHER volume (a new worker tree's destination), which
   * `pressureTick` cannot see: it reads its own (the temp folder's) volume. The same 15-min gap and the same pass, so the
   * same retention policy decides what may go; `ok` starts nothing. Returns the pass, or null when none was started.
   */
  pressureFrom(level: PressureLevel, source: string): Promise<ScratchGcReport> | null {
    if (level === 'ok' || this.host.now() - this.lastPassAt < PRESSURE_PASS_MIN_GAP_MS) return null
    this.host.log.warn(`[scratch-gc] disk pressure on ${source} (${level}): GC now`)
    return this.pass(`pressure:${level}:${source}`)
  }

  /** Disk-pressure tick (cheap: one statfs). Below the GC line a pass runs now, at most every 15 min. Returns the level. */
  async pressureTick(): Promise<PressureLevel> {
    const disk = await this.host.disk().catch(() => null)
    const level = pressureLevel(disk?.freeBytes ?? null)
    if (this.current && disk) { this.current = { ...this.current, disk, pressure: level }; this.current.summary = summarize(this.current) }
    if (level !== 'ok' && this.host.now() - this.lastPassAt >= PRESSURE_PASS_MIN_GAP_MS) {
      this.host.log.warn(`[scratch-gc] disk pressure (${formatBytes(disk?.freeBytes ?? 0)} free): GC now${level === 'pause' ? ', lane spawns paused' : ''}`)
      await this.pass(`pressure:${level}`)
    }
    return this.current?.pressure ?? level
  }
}

function summarize(r: Pick<ScratchGcReport, 'reclaimableBytes' | 'deletableBytes' | 'reportBytes' | 'sessions' | 'unregistered' | 'foreign' | 'disk' | 'lastRun' | 'pressure'>): string {
  const parts = [`${formatBytes(r.reclaimableBytes)} reclaimable`, `${formatBytes(r.deletableBytes)} by policy`]
  if (r.reportBytes) parts.push(`${formatBytes(r.reportBytes)} needs your call${r.foreign ? ` (${r.foreign} foreign)` : ''}${r.unregistered ? ` (${r.unregistered} unregistered hw)` : ''}`)
  if (r.disk) parts.push(`${formatBytes(r.disk.freeBytes)} free${r.pressure !== 'ok' ? ` · pressure: ${r.pressure}` : ''}`)
  if (r.lastRun) parts.push(`last GC ${new Date(r.lastRun.at).toTimeString().slice(0, 5)} freed ${formatBytes(r.lastRun.freedBytes + r.lastRun.trashedBytes)}`)
  return parts.join(' · ')
}

/** A host that returns a plain set checked every entry. */
/** `path` is unchecked when it is at or under an unchecked entry, or one is inside it (`isUnder` both ways), indexed. */
function uncheckedIndex(unchecked: ReadonlySet<string>): (path: string) => boolean {
  if (!unchecked.size) return () => false
  const under = underAnyIndex(unchecked), holds = anyUnderIndex(unchecked)
  return (path) => under(path) || holds(path)
}

function asProbe(r: Set<string> | OpenFilesProbe): OpenFilesProbe {
  return r instanceof Set ? { open: r, unchecked: new Set(), method: 'system', notes: [] } : r
}

/** QA-19: how often the main-thread loops over scan entries give the event loop a turn. */
export const YIELD_EVERY = 100
const yieldToLoop = (): Promise<void> => new Promise((r) => setImmediate(r))

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err))

const basenameOf = (p: string): string => basename(p)
const HOUR = 3_600_000
