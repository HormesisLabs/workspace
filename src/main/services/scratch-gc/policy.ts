/**
 * Scratch GC s2 — the RETENTION POLICY (tmp/next152/scratch-hygiene/BRIEF.md
 * addendum, founder 2026-09-17: "we should clean up old sessions somehow").
 * Pure: an entry (what it is, whose it is, how old) and the policy in, a
 * decision out. Transcripts are never an entry: they are the agent's memory.
 */

export type ScratchKind =
  | 'scratchpad'          // /private/tmp/claude-<uid>/<project>/<sessionId>
  | 'bash-edit-diff'      // /private/tmp/claude-<uid>/bash-edit-diff/<entry> (Claude Code's per-edit snapshots)
  | 'hw-dir'              // /private/tmp/hw-* worker copies
  | 'candidate-dist-pack' // /private/tmp/hormesis-founder-*/dist-pack (the tree itself is never touched)
  | 'dmg'                 // <repo>/dist-pack/*.dmg
  | 'test-fixture'        // exact mkdtemp fixture families, content-inspected and idle >= 48 h
  | 'playwright-artifact' // test-results/, playwright-report/, *.webm screenshots/videos
  | 'trash'               // userData/trash/<entry>: the undo window
  | 'toolchain-store'     // /private/tmp/hw-nm/<lockfile sha>: shared node_modules, reaped when no lane links to it
  | 'candidate-tree'      // /private/tmp/hormesis-founder-*: the release base itself — REPORTED, never auto-deleted

/**
 * Kinds the policy RANKS or times rather than attributes to a session: they
 * have no owner, and they live inside a protected root (a candidate, a repo's
 * dist-pack, userData) by definition — so the protected-root guard has to step
 * aside for them or nothing here would ever be reclaimable.
 */
export const OWNERLESS_KINDS: readonly ScratchKind[] = ['candidate-dist-pack', 'candidate-tree', 'dmg', 'trash', 'playwright-artifact', 'toolchain-store']

/**
 * The ONLY kinds an automatic pass may delete (service.ts `gated`), and only with no git repository anywhere under them
 * (by content), a test-output dir only when every file in it is a known artifact older than 48 h (test-output.ts).
 * 231-r4 (PM ruling): lane copies, clones, worktrees, candidate trees and dist-packs, DMGs, edit snapshots → report.
 * 231-r5 (PM ruling, last): scratchpads too — agents write their real reports there. Automatic = the app's caches
 * (its trash, unused toolchain stores) + known test artifacts; everything else is a list the founder approves.
 */
export const AUTO_DELETE_KINDS: readonly ScratchKind[] = ['playwright-artifact', 'test-fixture', 'trash', 'toolchain-store']

/** 311: the one way an hw copy is removed — archive what git does not hold, verify, then rm (service.apply). Never a release tree. */
export const ARCHIVE_RULE = 'hw-archive'

/** 311: `/…/hw-<anything>-release` — the release trees the PM keeps (LANE-RULES). Matched on the basename of a top-level hw dir. */
export const isReleaseTreeName = (name: string): boolean => /^hw-.+-release$/.test(name)
/** Observed lane/review copy families; never a broad '*review*' match against personal folders. */
export const isLaneCopyName = (name: string): boolean => name.startsWith('hw-')
export const isAdoptableCopyName = (name: string): boolean => /^hw-(?:\d+|founder\d+)(?:-[a-z0-9]+)*-review(?:-[a-z0-9]+)*$/i.test(name)

export interface RetentionPolicy {
  /** Ended-session scratchpads (and their bash-edit-diff entries) are deleted this long after the session ended. */
  scratchpadHours: number
  /** bash-edit-diff entries of any session, by age. */
  bashEditDiffHours: number
  /** …and a size cap for the whole bash-edit-diff bucket: oldest entries beyond it go regardless of age (it grows ~12 GB/day). */
  bashEditDiffCapGB: number
  /** Known unregistered review copies are rescued after this long idle; other copies are reported. */
  hwDirIdleHours: number
  /** 311: a registered copy whose owner pane is closed goes after this long untouched (534 r2: archived panes keep theirs). */
  hwDirOwnerGoneHours: number
  /** Release candidates whose dist-pack is kept (newest first). */
  candidatesKeep: number
  /** Candidate TREES kept (newest first). Over that they are reported for the integrator, never deleted by a pass. */
  candidateTreesKeep: number
  dmgsKeep: number
  /** A toolchain store no registration links to is reaped after this long idle. */
  toolchainStoreIdleHours: number
  playwrightDays: number
  /** How long a trashed entry waits before real deletion. */
  trashHours: number
  /** Foreign sessions (not started by Workspace) are never deleted; they are reported after this long. */
  foreignReportDays: number
}

export const RETENTION_DEFAULTS: RetentionPolicy = {
  scratchpadHours: 24, bashEditDiffHours: 48, bashEditDiffCapGB: 4, hwDirIdleHours: 24, hwDirOwnerGoneHours: 24,
  // "Keep the last two founder trees and the last two DMGs" (BRIEF-janitor.md), plus the DMG the
  // founder has actually installed — the agent, INBOX 10:58. dist-pack keeps 3 as before: it is the
  // cheap part of a candidate to lose and the expensive part to hold (457 MB on a 177 candidate).
  candidatesKeep: 3, candidateTreesKeep: 2, dmgsKeep: 2, toolchainStoreIdleHours: 24,
  // 231-r4: test output and recordings in app-owned roots go after 48 h.
  playwrightDays: 2, trashHours: 24, foreignReportDays: 7,
}

/** Disk-pressure lines (brief item 5). */
export const PRESSURE_GC_BYTES = 20 * 1024 ** 3
export const PRESSURE_PAUSE_BYTES = 10 * 1024 ** 3
export type PressureLevel = 'ok' | 'gc' | 'pause'
export const pressureLevel = (freeBytes: number | null): PressureLevel => (freeBytes === null ? 'ok' : freeBytes < PRESSURE_PAUSE_BYTES ? 'pause' : freeBytes < PRESSURE_GC_BYTES ? 'gc' : 'ok')

/** Who owns an entry, as the session ledger knows it. */
export type OwnerStatus =
  | { kind: 'current' }                       // this app's own session (never touched)
  | { kind: 'live' }                          // a running process
  | { kind: 'ended'; endedAt: number; paneClosed?: boolean; paneArchived?: boolean } // Workspace started it; it is over (534 r2: archived = can still resume, not closed)
  | { kind: 'foreign' }                       // Workspace never started it (the founder's own terminals)
  | { kind: 'none' }                          // ownerless kinds (dmg, candidate, trash)

export interface PolicyEntry {
  path: string
  kind: ScratchKind
  bytes: number
  /** Newest mtime inside (sampled). */
  mtime: number
  /** Creation time when the filesystem has it (bash-edit-diff, trash). */
  birth?: number
  owner: OwnerStatus
  /** hw-dir: the lane it was registered for, and whether that lane is still open (staged remains open). */
  laneOpen?: boolean | null
  registered?: boolean
  /** hw-dir: the registering pane is gone (closed, not merely archived). */
  ownerPaneGone?: boolean
  /** 311 hw-dir: the registering pane's state now — closed (gone), archived (no terminal), open, null (a recorded pane that could not be read), absent (no pane recorded). */
  ownerPane?: 'open' | 'archived' | 'closed' | null
  /** 311 hw-dir: a release tree (`/private/tmp/hw-*-release`) — never removed by anything here. */
  releaseTree?: boolean
  /** toolchain-store: a live registration still links to it. */
  referenced?: boolean
  /** dmg: the build the founder currently has installed — kept whatever its rank. */
  installed?: boolean
  /** candidate-dist-pack / dmg: 0 = newest. */
  rank?: number
  openFiles?: boolean
  /** The open-file check failed for this entry alone (231): kept, never guessed free. */
  openUnknown?: boolean
  /** 231-r2: a symlink, or reached through one. */
  link?: boolean
  linkTarget?: string | null
  protected?: boolean
}

export type PolicyDecision = 'delete' | 'report' | 'keep'
export interface PolicyVerdict {
  decision: PolicyDecision; reason: string; rule: string
  /** 311 `hw-archive` only: why the copy may go — apply() re-checks exactly that before archiving. */
  basis?: ArchiveBasis
}
/** Exact eligibility is rechecked before and after rescue; owner-gone defaults to 24 h. */
export type ArchiveBasis = 'owner-gone' | 'idle' | 'session-ended' | 'session-closed' | 'lane-closed'

const H = 3_600_000
const hours = (ms: number) => Math.round(ms / H)

export function decide(e: PolicyEntry, policy: RetentionPolicy, now: number): PolicyVerdict {
  // 231-r2: never through a link — a `/private/tmp/hw-*` symlink pointed into the user's home, and its "test-results" went.
  if (e.link) return { decision: 'report', reason: `a symbolic link${e.linkTarget ? ` → ${e.linkTarget}` : ''}: never followed or deleted by the janitor; remove the link by hand`, rule: 'link' }
  if (e.protected) return { decision: 'keep', reason: 'protected path', rule: 'guard' }
  if (e.openFiles) return { decision: 'keep', reason: 'a file is open under it', rule: 'guard' }
  if (e.openUnknown) return { decision: 'keep', reason: 'could not check its open files', rule: 'guard' }
  // 311: a release tree is never touched, by a pass or by a confirm.
  if (e.kind === 'hw-dir' && e.releaseTree) return { decision: 'keep', reason: 'a release tree (hw-*-release): never removed', rule: 'guard' }
  if (e.owner.kind === 'current') return { decision: 'keep', reason: "this app's own session", rule: 'guard' }
  // Live owners always keep their files, including copies on a closed lane.
  if (e.owner.kind === 'live') return { decision: 'keep', reason: 'its session is running', rule: 'guard' }
  const idleH = hours(now - e.mtime)
  switch (e.kind) {
    case 'scratchpad': {
      if (e.owner.kind === 'foreign') {
        const old = now - e.mtime >= policy.foreignReportDays * 24 * H
        return old ? { decision: 'report', reason: `not started by Workspace; idle ${idleH} h`, rule: 'foreign' } : { decision: 'keep', reason: 'not started by Workspace', rule: 'foreign' }
      }
      if (e.owner.kind !== 'ended') return { decision: 'report', reason: 'owner unknown', rule: 'scratchpad' }
      // 534 r2: nothing restores a rescued scratchpad on wake, so it stays as long as the pane can resume.
      if (e.owner.paneArchived) return { decision: 'keep', reason: 'its pane is archived and can resume', rule: 'scratchpad' }
      if (e.owner.paneClosed) return { decision: 'delete', reason: 'its pane is closed — all artifacts rescued first', rule: ARCHIVE_RULE, basis: 'session-closed' }
      const endedH = hours(now - e.owner.endedAt)
      // Session artifacts are preserved in full before automatic removal.
      return now - e.owner.endedAt >= policy.scratchpadHours * H && now - e.mtime >= policy.scratchpadHours * H
        ? { decision: 'delete', reason: `session ended ${endedH} h ago — all artifacts rescued first`, rule: ARCHIVE_RULE, basis: 'session-ended' }
        : { decision: 'keep', reason: `session ended ${endedH} h ago (< ${policy.scratchpadHours} h)`, rule: 'scratchpad' }
    }
    case 'bash-edit-diff': {
      const ageH = hours(now - (e.birth ?? e.mtime))
      if (e.owner.kind === 'ended' && hours(now - e.owner.endedAt) >= policy.scratchpadHours) return { decision: 'delete', reason: `its session ended ${hours(now - e.owner.endedAt)} h ago`, rule: 'bash-edit-diff' }
      return ageH >= policy.bashEditDiffHours ? { decision: 'delete', reason: `edit snapshot ${ageH} h old`, rule: 'bash-edit-diff' } : { decision: 'keep', reason: `edit snapshot ${ageH} h old (< ${policy.bashEditDiffHours} h)`, rule: 'bash-edit-diff' }
    }
    case 'hw-dir': {
      // 534 r2: a registered copy stays while its owner pane exists, asleep or archived included (null = could not
      // read the pane: not proof it is gone). A guard: no path takes it, a human confirm included. Once the pane is closed or none was recorded, a closed lane admits the
      // copy at once and a closed pane after 24 h untouched. Known unregistered review names use the separate idle
      // rule; arbitrary hw-* names remain listed.
      if (e.registered) {
        if (e.ownerPane === 'open' || e.ownerPane === 'archived' || e.ownerPane === null) return { decision: 'keep', reason: e.ownerPane === null ? 'its owner pane could not be read' : `its owner pane is ${e.ownerPane === 'open' ? 'open' : 'archived and can resume'}`, rule: 'guard' }
        if (e.laneOpen === false) return { decision: 'delete', reason: 'its lane is closed — rescued before removal', rule: ARCHIVE_RULE, basis: 'lane-closed' }
        const goneH = policy.hwDirOwnerGoneHours
        if ((e.ownerPane === 'closed' || e.ownerPaneGone) && now - e.mtime >= goneH * H) {
          return { decision: 'delete', reason: `its pane is closed and nothing in it changed for ${idleH} h — archived first`, rule: 'hw-archive', basis: 'owner-gone' }
        }
        if (e.laneOpen === true) return { decision: 'keep', reason: 'its lane is open', rule: 'hw-dir' }
        return { decision: 'keep', reason: `worker copy untouched ${idleH} h (< ${e.ownerPane === 'closed' ? goneH : policy.hwDirIdleHours} h)`, rule: 'hw-dir' }
      }
      if (now - e.mtime >= policy.hwDirIdleHours * H && isAdoptableCopyName(e.path.split(/[\\/]/).pop() ?? '')) return { decision: 'delete', reason: `unregistered review copy idle ${idleH} h — adopted for full rescue before removal`, rule: ARCHIVE_RULE, basis: 'idle' }
      return idleH >= policy.hwDirIdleHours ? { decision: 'report', reason: `unregistered worker copy idle ${idleH} h — may hold undelivered work, you confirm`, rule: 'hw-dir' } : { decision: 'keep', reason: `unregistered worker copy idle ${idleH} h (< ${policy.hwDirIdleHours} h)`, rule: 'hw-dir' }
    }
    case 'candidate-dist-pack':
      return (e.rank ?? 0) >= policy.candidatesKeep ? { decision: 'delete', reason: `candidate #${(e.rank ?? 0) + 1} (keeping ${policy.candidatesKeep})`, rule: 'candidates' } : { decision: 'keep', reason: `one of the last ${policy.candidatesKeep} candidates`, rule: 'candidates' }
    case 'dmg':
      // The founder is on 172 while 173-177 are published: an older DMG can be the installed one.
      if (e.installed) return { decision: 'keep', reason: 'the build that is installed', rule: 'dmgs' }
      return (e.rank ?? 0) >= policy.dmgsKeep ? { decision: 'delete', reason: `DMG #${(e.rank ?? 0) + 1} (keeping ${policy.dmgsKeep} and the installed one)`, rule: 'dmgs' } : { decision: 'keep', reason: `one of the last ${policy.dmgsKeep} DMGs`, rule: 'dmgs' }
    case 'candidate-tree':
      // Never a `delete`, at any rank. the agent (INBOX 10:58): never touch a `hormesis-founder-*` tree
      // except on the integrator's say-so — a half-reaped release base is not recoverable from here.
      // The rule is computed and shown; the human confirm (Health card / the status bar's Free space
      // action, which passes the paths back with `confirm`) is what deletes it.
      return (e.rank ?? 0) >= policy.candidateTreesKeep
        ? { decision: 'report', reason: `candidate #${(e.rank ?? 0) + 1} (keeping the last ${policy.candidateTreesKeep}) — the integrator confirms`, rule: 'candidate-trees' }
        : { decision: 'keep', reason: `one of the last ${policy.candidateTreesKeep} candidates`, rule: 'candidate-trees' }
    case 'toolchain-store':
      if (e.referenced) return { decision: 'keep', reason: 'a lane copy links to it', rule: 'toolchain-store' }
      return idleH >= policy.toolchainStoreIdleHours
        ? { decision: 'delete', reason: `no lane links to it; idle ${idleH} h`, rule: 'toolchain-store' }
        : { decision: 'keep', reason: `no lane links to it, idle ${idleH} h (< ${policy.toolchainStoreIdleHours} h)`, rule: 'toolchain-store' }
    case 'test-fixture':
      return now - e.mtime >= 48 * H ? { decision: 'delete', reason: `test fixture ${idleH} h old`, rule: 'test-fixture' } : { decision: 'keep', reason: 'recent test fixture', rule: 'test-fixture' }
    case 'playwright-artifact':
      return now - e.mtime >= policy.playwrightDays * 24 * H ? { decision: 'delete', reason: `test artifact ${Math.round(idleH / 24)} d old`, rule: 'playwright' } : { decision: 'keep', reason: 'recent test artifact', rule: 'playwright' }
    case 'trash':
      return now - (e.birth ?? e.mtime) >= policy.trashHours * H ? { decision: 'delete', reason: `trashed ${hours(now - (e.birth ?? e.mtime))} h ago (undo window over)`, rule: 'trash' } : { decision: 'keep', reason: 'in the undo window', rule: 'trash' }
  }
}

export function parsePolicy(raw: unknown): Partial<RetentionPolicy> {
  const out: Partial<RetentionPolicy> = {}
  if (!raw || typeof raw !== 'object') return out
  const o = raw as Record<string, unknown>
  const num = (k: keyof RetentionPolicy, min: number, max: number) => { const v = o[k]; if (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max) out[k] = Math.round(v) }
  num('scratchpadHours', 1, 24 * 90); num('bashEditDiffHours', 1, 24 * 90); num('bashEditDiffCapGB', 1, 500); num('hwDirIdleHours', 1, 24 * 90); num('hwDirOwnerGoneHours', 1, 24 * 90)
  num('candidatesKeep', 1, 50); num('candidateTreesKeep', 1, 50); num('dmgsKeep', 1, 50); num('toolchainStoreIdleHours', 1, 24 * 90)
  num('playwrightDays', 1, 365); num('trashHours', 0, 24 * 30); num('foreignReportDays', 1, 365)
  return out
}

/**
 * The bash-edit-diff size cap (a bucket rule, on top of the per-entry age): with the bucket over
 * `bashEditDiffCapGB`, the OLDEST kept entries are deleted until it fits. Guards (open files, live
 * session) are per-entry decisions and are never overridden.
 */
export function applyBashEditDiffCap<T extends { kind: ScratchKind; bytes: number; birth?: number; mtime: number; decision: PolicyDecision; reason: string; rule: string; guarded?: boolean }>(entries: T[], policy: RetentionPolicy): T[] {
  const cap = policy.bashEditDiffCapGB * 1024 ** 3
  const bucket = entries.filter((e) => e.kind === 'bash-edit-diff')
  let total = bucket.filter((e) => e.decision !== 'delete').reduce((n, e) => n + e.bytes, 0)
  if (total <= cap) return entries
  const oldestFirst = bucket.filter((e) => e.decision === 'keep' && !e.guarded).sort((a, b) => (a.birth ?? a.mtime) - (b.birth ?? b.mtime))
  const flip = new Set<T>()
  for (const e of oldestFirst) { if (total <= cap) break; flip.add(e); total -= e.bytes }
  return entries.map((e) => (flip.has(e) ? { ...e, decision: 'delete' as const, reason: `edit snapshots over the ${policy.bashEditDiffCapGB} GB cap (oldest first)`, rule: 'bash-edit-diff-cap' } : e))
}
