import { countsLive, screenLast, slotDemand, type SuspensionDemand } from './agent-suspension'
import { batchTabChanges } from './tab-change-batch'
/**
 * The live side of the archive GC (founder.139): gathers the evidence the pure
 * policy (pane-archive.ts) needs, runs the tiers on a timer and under PTY
 * pressure, and archives through tab-store.
 *
 * Same recheck-then-act protocol as agent-gc: every async read (run history,
 * interactions, the process tree, transcripts, last messages) happens first;
 * then, in ONE synchronous block with no await, live pane state is re-read, the
 * pane re-evaluated and — only if nothing keeps it — archived. Nothing can
 * type into a pane between the final check and the act.
 *
 * Nothing is deleted. Every archive and unarchive is appended to
 * userData/pane-archive/archive.jsonl with its reason.
 */
import { randomUUID } from 'crypto'
import type { ArchiveOutcome, ArchivePreview, ArchivedCounts, ArchivedPaneItem, KeepAlive, KeepReason } from '../../shared/pane-archive'
import { SWEEP_UNDO_ACTION, sweepNotice } from '../../shared/pane-archive'
import type { ArchiveReason } from '../../shared/splitTree'
import { gatherGc, liveGcSnapshotNow } from './agent-gc-host'
import { lanesDoneFor, type GcGathered, type GcGatherScope, type GcPane } from './agent-gc'
import { getLogger } from './logger'
import { appendArchiveEvents } from './pane-archive-log'
import {
  chooseTier, evaluateAgentForArchive, evaluateShellForArchive, evaluationContext, holdingSummary, isTierLead, mainLeads, planArchive, planArchiveTier, PRESSURE_IDLE_FLOOR_MS,
  tierChecksPassed,
  type ArchiveEvaluation, type ArchivePlan, type ArchiveRules, type ArchiveShellPane, type ArchiveSignals, type ArchiveSnapshot,
} from './pane-archive'
import {
  codexScheduleEvidence, paneProcessTasks, finalReportKind, type FinalReportKind, readProcessRows, shellChildTasks, TranscriptScheduleReader,
  type ProcessRow, type ScheduleEvidence, neverStartedNodeSchedule, SCHEDULE_NO_CONVERSATION,
} from './pane-archive-signals'
import { graphNodeFacts } from './agent-graph/runner'
import { permaBindingOf } from './perma-agents/host'
import { ptyManager } from './pty-manager'
import { getArchivePrefsSync } from './settings'
import { noteReclaimed, stalledProof, type StalledProof } from './stalled-reclaim'
import { agentLivenessHost } from './agent-liveness-wiring'
import { permissionCardOpen } from './toast'
import { genuineWorkAt } from '../../shared/work-activity'
import { tabStore } from './tab-store'
import { pushToast } from './toast'
import { registerToastActionPrefix } from './toast-actions'
import { TIER_PASS_QUIET_MS, waitForQuietKeyboard } from './tier-pass-quiet'

const logger = getLogger('pane-archive')

/** The timer tier's cadence. */
export const ARCHIVE_SWEEP_MS = 5 * 60_000
/** First pass after boot: long enough for run history and the renderer. */
export const ARCHIVE_STARTUP_DELAY_MS = 20_000
/** Pressure passes are debounced: a burst of spawns triggers one pass. */
export const ARCHIVE_PRESSURE_DEBOUNCE_MS = 3_000
/** A preview's plan must be acted on within this. */
export const ARCHIVE_PLAN_TTL_MS = 15 * 60_000
/** Panes one budget sweep may evaluate (each costs a gather). */
const ARCHIVE_MAX_ATTEMPTS = 32
/** Panes an exhaustion-triggered pass archives (still never a hard keep). */
export const EXHAUSTED_BATCH = 8
/** Pressure warnings repeat at most this often. */
const PRESSURE_TOAST_MS = 10 * 60_000

// ── Evidence ───────────────────────────────────────────────────────────────

export interface ArchiveGathered {
  gc: GcGathered
  /** The process tree, or the reason it could not be read. */
  processes: ProcessRow[] | { error: string }
  /** paneId → schedule evidence from its transcript. */
  schedules: Map<string, ScheduleEvidence>
  /** paneId → the final report its last message is (516 B: DELIVERED or NOT DELIVERED), null when none. */
  finalReports: Map<string, FinalReportKind | null>
  /** 516: live panes not read because they were on screen or active under the floor, with why. */
  unchecked?: Map<string, string>
  /** 516: live panes whose transcript stayed unreadable long enough to be judged on the process tree alone. */
  scheduleFallback?: ReadonlySet<string>
  /** 711: paneId → the conversation and rollout its schedule was read from. */
  examined?: ReadonlyMap<string, string>
}

/** 516 (item 2): an unreadable transcript on a live pane is a retry, not a keep for good. After this many unreadable reads
 *  in a row, spread over at least SCHEDULE_FAIL_SPAN_MS (a spammed dry run does not count as time), the pane is judged on
 *  its process tree alone. A ScheduleWakeup or session cron lives inside the agent process and is not in the tree: that
 *  is the price of deciding at all. */
export const SCHEDULE_FAILS_TO_FALLBACK = 3
export const SCHEDULE_FAIL_SPAN_MS = 10 * 60_000
const scheduleFailures = new Map<string, { sessionId: string; first: number; count: number }>()
export function __resetScheduleFailuresForTest(): void { scheduleFailures.clear() }

/** Records one transcript read; true when the fallback is due. Bounded like `processDiagnostics`. */
function noteScheduleRead(paneId: string, sessionId: string, unreadable: boolean, now: number): boolean {
  if (!unreadable) { scheduleFailures.delete(paneId); return false }
  const prev = scheduleFailures.get(paneId)
  const entry = prev?.sessionId === sessionId ? { ...prev, count: prev.count + 1 } : { sessionId, first: now, count: 1 }
  scheduleFailures.delete(paneId)
  scheduleFailures.set(paneId, entry)
  while (scheduleFailures.size > 4096) scheduleFailures.delete(scheduleFailures.keys().next().value!)
  return entry.count >= SCHEDULE_FAILS_TO_FALLBACK && now - entry.first >= SCHEDULE_FAIL_SPAN_MS
}

export interface ArchiveHostDeps {
  gatherGc: (scope?: GcGatherScope) => Promise<GcGathered>
  readProcessRows: (opts?: { humanSleep?: boolean; fresh?: boolean }) => Promise<ProcessRow[]>
  scheduleEvidence: (pane: { paneId: string; kind: 'claude' | 'codex'; conversationId: string | null; cwd: string; codexRolloutPath?: string }, now: number) => Promise<ScheduleEvidence>
  lastMessageReport: (pane: { paneId: string }) => Promise<FinalReportKind | null>
  now: () => number
  /** 315: the run facts of a graph node pane (agent-graph/runner graphNodeFacts); a seam for tests. */
  graphNodeFacts?: (runId: string, nodeId: string) => { over: boolean; briefed: boolean } | null
  /** T-X9K1PJ: when the human last typed into any pane (`ptyManager.lastHumanInputAnyAt`); 0 = never. */
  lastHumanInputAnyAt?: () => number
  /** T-X9K1PJ: the tier pass's wait between keyboard checks; a seam for tests. */
  sleep?: (ms: number) => Promise<void>
}

/** 515: one reader entry per transcript the passes read, so none is evicted between passes and re-read from byte 0
 *  (release322: ~1,179 tiered panes through 512 entries re-read GBs every pass). Entries hold parse state, not text. */
export const ARCHIVE_READER_MAX_ENTRIES = 4096
const scheduleReader = new TranscriptScheduleReader({ maxEntries: ARCHIVE_READER_MAX_ENTRIES })

async function liveScheduleEvidence(pane: { kind: 'claude' | 'codex'; conversationId: string | null; cwd: string }, now: number): Promise<ScheduleEvidence> {
  if (pane.kind === 'codex') return codexScheduleEvidence()
  if (!pane.conversationId) return { active: true, unreadable: true, missing: true, evidence: [SCHEDULE_NO_CONVERSATION] }
  const { resolveConversationPath } = await import('./conversation-tail')
  const path = await resolveConversationPath({ sessionId: pane.conversationId, cwd: pane.cwd }).catch(() => null)
  return scheduleReader.evidenceFor(path, now)
}

async function liveLastMessageReport(pane: { paneId: string }): Promise<FinalReportKind | null> {
  const found = tabStore.findPaneById(pane.paneId)
  if (!found) return null
  const tab = tabStore.get(found.tabId)
  const { readAgentLastMessage } = await import('./agent-last-message')
  const msg = await readAgentLastMessage({ ...found.leaf, cwd: found.leaf.cwd ?? tab?.cwd }, 600).catch(() => null)
  return msg?.found ? finalReportKind(msg.text) : null
}

export const liveArchiveDeps: ArchiveHostDeps = {
  gatherGc,
  readProcessRows,
  scheduleEvidence: liveScheduleEvidence,
  lastMessageReport: liveLastMessageReport,
  now: () => Date.now(),
  lastHumanInputAnyAt: () => ptyManager.lastHumanInputAnyAt?.() ?? 0,
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** Bounded-concurrency map: 250 transcripts must not open 250 files at once. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

/**
 * The async half. `only` restricts transcript reads to those panes (the
 * per-pane recheck); otherwise every live, idle-enough agent is read — a
 * pane that is working or on screen is kept whatever its transcript says, so
 * reading it is wasted.
 */
export async function gatherArchive(
  deps: ArchiveHostDeps = liveArchiveDeps, only?: ReadonlySet<string>,
  /** 558 `gcOnly`: the caller judges the `only` panes alone (a named dry run or act), so the GC gather reads their
   *  evidence only. Without it the GC side reads every pane: the tier pass judges tiered panes it does not name. */
  opts: { humanSleep?: boolean; gcOnly?: boolean; dry?: boolean } = {},
): Promise<ArchiveGathered> {
  const now = deps.now()
  const { gcOnly, dry, ...processOpts } = opts
  const [gc, processes] = await Promise.all([
    deps.gatherGc(gcOnly && only ? { paneIds: only } : undefined),
    deps.readProcessRows(processOpts).catch((err) => ({ error: errText(err) })),
  ])
  const schedules = new Map<string, ScheduleEvidence>()
  const finalReports = new Map<string, FinalReportKind | null>()
  const unchecked = new Map<string, string>()
  const scheduleFallback = new Set<string>()
  /** 711: per pane, the conversation and rollout its schedule was read from (`conversationBinding`). */
  const examined = new Map<string, string>()
  // The lowest idle floor any tier uses: a pane idle less than this is kept
  // whatever its transcript says.
  const floorMs = Math.min(PRESSURE_IDLE_FLOOR_MS, getArchivePrefsSync().archiveIdleMinutes * 60_000)
  const agents = only
    // Archived panes are read only when named (the restore reconcile).
    ? [...tabStore.listActiveAgentPanes(), ...(tabStore.listArchivedAgentPanes?.() ?? [])].filter((p) => only.has(p.paneId))
    : tabStore.listActiveAgentPanes().filter((p) => {
        const rt = ptyManager.getSessionRuntime?.(p.sessionId)
        if (!rt) return true
        if (rt.visible) { unchecked.set(p.paneId, 'on screen'); return false }
        // 618: the idle clock, not raw output (a Claude footer repaint at rest held every pane here); an older runtime without it reads output.
        if (now - (rt.activityAt !== undefined ? Math.max(rt.activityAt, rt.lastHumanInputAt) : Math.max(rt.lastAgentOutputAt, rt.lastHumanInputAt, rt.lastOutputAt)) >= floorMs) return true
        unchecked.set(p.paneId, `active in the last ${Math.round(floorMs / 60_000)}m (transcripts are read once a pane is idle that long)`)
        return false
      })
  await mapLimit(agents.filter((p): p is typeof p & { kind: 'claude' | 'codex' } => p.kind !== 'antigravity'), 8, async (p) => {
    const leaf = tabStore.findPaneById(p.paneId)?.leaf
    const conversationId = (p.kind === 'claude' ? p.claudeSessionId : p.codexSessionId) ?? null
    examined.set(p.paneId, conversationBinding(conversationId, leaf?.codexRolloutPath))
    try {
      const ev = await deps.scheduleEvidence({ paneId: p.paneId, kind: p.kind, conversationId, cwd: p.cwd, codexRolloutPath: leaf?.codexRolloutPath }, now)
      // 315: a node of a run that is over, never briefed, with no transcript at all, ran no turn: no schedule to keep.
      const graphRun = ev.missing ? tabStore.get(tabStore.findPaneById(p.paneId)?.tabId ?? '')?.graphRun : undefined
      schedules.set(p.paneId, graphRun ? neverStartedNodeSchedule(ev, (deps.graphNodeFacts ?? graphNodeFacts)(graphRun.id, graphRun.nodeId)) : ev)
    } catch (err) {
      schedules.set(p.paneId, { active: true, unreadable: true, evidence: [`transcript unreadable: ${errText(err)}`] })
    }
    // L1 r2: a dry read (the idle-clock shadow) leaves the failure tally alone: it judges, it does not count as a try.
    if (!dry && noteScheduleRead(p.paneId, p.sessionId, schedules.get(p.paneId)?.unreadable === true, now)) scheduleFallback.add(p.paneId)
    try {
      finalReports.set(p.paneId, await deps.lastMessageReport({ paneId: p.paneId }))
    } catch {
      finalReports.set(p.paneId, null)
    }
  })
  return { gc, processes, schedules, finalReports, unchecked, scheduleFallback, examined }
}

/** 335: worker questions and lead-stage approvals waiting on a pane, for the Archived tier's `needs-you` keep. index.ts
 *  registers the live source (question-coordinator + approvals) at startup, before the first pass; an unreadable source
 *  counts as one (fail closed). */
let needsYouSource: (pane: { paneId: string; sessionId: string }) => number = () => 0
export function setNeedsYouSource(fn: (pane: { paneId: string; sessionId: string }) => number): void { needsYouSource = fn }

/** 645: the pane and session ids a human decision waits on: a pending judge card's poster (`provenance.paneId`) and the
 *  owner of an open Needs-you ask (`founderAsks`, by session). Read ONCE per snapshot (the judge store is on disk; the
 *  tier re-judges every tiered pane each pass). index.ts registers the live source. r2 (review): an unreadable source
 *  makes the snapshot `visibilityUnverified`: the tier hides nothing new that pass and releases nothing for it either
 *  (not a TIER_RELEASE keep), so a hiccup neither hides a carded pane nor flips tiered panes out and back (335 r2 F2). */
let decisionSource: () => ReadonlySet<string> = () => new Set()
let decisionSourceWarned = false
export function setDecisionSource(fn: (() => ReadonlySet<string>) | null): void { decisionSource = fn ?? (() => new Set()) }
function pendingDecisions(): { ids: ReadonlySet<string>; unreadable?: string } {
  try {
    const ids = decisionSource()
    decisionSourceWarned = false
    return { ids }
  } catch (err) {
    if (!decisionSourceWarned) logger.warn(`[archive] judge cards / Needs-you asks unreadable; the tier hides nothing until they read: ${errText(err)}`)
    decisionSourceWarned = true
    return { ids: new Set(), unreadable: `judge cards / Needs-you asks unreadable (${errText(err)}); nothing is hidden until they read` }
  }
}

/** 645 r2 (review): the panes the human pinned on Home: "Keep visible" (`home-pinned-agents`) and the Inspector's pin or
 *  lock on an agent card (`pane:<id>`). Both live in the renderer's localStorage; it reports them over IPC
 *  (`tabs:map-pinned-panes`) at start and on every change. `null` = not reported yet this run: the tier then hides
 *  nothing new (`visibilityUnverified`), since a pin it cannot see is a pane it would hide. A pin keeps a pane out of the
 *  tier only; it may still sleep (645 brief: pinned panes sleep but stay visible). */
export const MAP_PINS_MAX = 2_000
let mapPins: Set<string> | null = null
export function setMapPinnedPanes(ids: readonly unknown[] | null): number {
  mapPins = ids === null ? null : new Set(ids.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 128).slice(0, MAP_PINS_MAX))
  return mapPins?.size ?? 0
}

/** The synchronous half: every live fact read now, joined with `g`. */
export function archiveSnapshotNow(g: ArchiveGathered, gc = liveGcSnapshotNow(g.gc)): ArchiveSnapshot {
  const { focusedTabId, projectActiveTabIds } = tabStore.getLandingTabs()
  const rows = 'error' in g.processes ? null : g.processes
  const signals = new Map<string, ArchiveSignals>()

  const baseSignals = (tabId: string, paneId: string, sessionId: string): ArchiveSignals => {
    const tab = tabStore.get(tabId)
    const leaf = tabStore.findPaneById(paneId)?.leaf
    const rt = ptyManager.getSessionRuntime?.(sessionId)
    return {
      keepAlive: leaf?.keepAlive as KeepAlive | undefined,
      perma: leaf?.permaAgentId ? permaBindingOf(paneId) ?? undefined : undefined,
      focusedTab: tabId === focusedTabId,
      lastUsedInProject: projectActiveTabIds.has(tabId),
      lastVisibleAt: rt?.lastVisibleAt,
      lastInteractionAt: tab?.lastInteractionAt,
      lastTypedAt: tab?.lastTypedAt,
      interactionCount: tab?.interactionCount,
      role: leaf?.agentIdentity?.role ?? null,
      identity: leaf?.agentIdentity ?? null,
      // 674: the creator of every pane, asleep too, for the lead rule (`isTierLead`).
      ...(leaf ? { creator: leaf.spawnedByPaneId ?? null } : {}),
      // 335 r2: the genuine work clock; a live session adds what it did since it was persisted.
      workedAt: Math.max(leaf?.lastWorkAt ?? 0, leaf?.archived ? 0 : genuineWorkAt(rt)),
      fleetRole: leaf?.fleetRole ?? null,
      leftLeadAt: leaf?.leftLeadAt,
      // 645: the wake grace's clock (tab-store stamps every unarchive and asleep-restore start).
      wokeAt: tabStore.wokeAt?.(paneId),
    }
  }
  const { ids: decisions, unreadable } = pendingDecisions()

  // 335: the live panes each pane spawned (its workers), from the spawn chain.
  const workersOf = new Map<string, string[]>()
  const spawnedBy = new Map<string, string>()
  // 724b r3: waiting for a live slot (the budget's queue, or a restore that starts awake) reads `idle` or `gone` in the
  // snapshot, as no agent runs yet; the coordinating-lead rule still counts it as a worker to come.
  const queued = new Set<string>()
  for (const r of tabStore.listActiveAgentPanes()) {
    if ((r.restoring && !r.restoringAsleep) || ptyManager.budgetHold?.(r.sessionId)) queued.add(r.paneId)
    if (!r.spawnedByPaneId) continue
    workersOf.set(r.spawnedByPaneId, [...(workersOf.get(r.spawnedByPaneId) ?? []), r.title ?? r.paneId])
    spawnedBy.set(r.paneId, r.spawnedByPaneId)
  }
  for (const pane of gc.panes) {
    const sig = baseSignals(pane.tabId, pane.paneId, pane.sessionId)
    const workers = workersOf.get(pane.paneId)
    if (workers?.length) sig.liveWorkers = workers
    if (queued.has(pane.paneId)) sig.queued = true
    try { sig.needsYou = needsYouSource(pane) } catch { sig.needsYou = 1 }
    if (decisions.has(pane.paneId) || decisions.has(pane.sessionId)) sig.decisionPending = 'a judge card or Needs-you item of its own waits on the founder'
    if (mapPins?.has(pane.paneId)) sig.mapPinned = true
    const report = g.finalReports.get(pane.paneId) ?? null
    sig.finalReport = report !== null
    sig.delivered = report === 'delivered'
    sig.lanesDone = lanesDoneFor(gc, pane.paneId)
    const by = spawnedBy.get(pane.paneId)
    if (by) sig.spawnedByPaneId = by
    sig.monitor = monitorSignal(pane, rows, g, sig)
    const unchecked = g.unchecked?.get(pane.paneId)
    if (!sig.monitor && unchecked) sig.monitorUnchecked = unchecked
    // 327: read now, with the rest of the synchronous half (a message can arrive while the gather awaited).
    sig.pendingMessages = ptyManager.inboxPending?.(pane.sessionId) ?? 0
    signals.set(pane.paneId, sig)
  }

  const shells: ArchiveShellPane[] = tabStore.listLiveShellPanes().map((s) => {
    const rt = ptyManager.getSessionRuntime?.(s.sessionId)
    signals.set(s.paneId, baseSignals(s.tabId, s.paneId, s.sessionId))
    return {
      paneId: s.paneId, sessionId: s.sessionId, tabId: s.tabId, kind: s.kind, title: s.title, projectId: s.domainId, group: s.group,
      visible: rt?.visible ?? false,
      lastOutputAt: rt?.lastOutputAt ?? 0,
      lastHumanInputAt: rt?.lastHumanInputAt ?? 0,
      children: rows && rt ? shellChildTasks(rows, rt.pid) : 'unreadable',
    }
  })

  const archived: ArchivedPaneItem[] = tabStore.listArchivedPanes().map((a) => ({
    paneId: a.paneId, tabId: a.tabId, title: a.title, projectId: a.domainId, group: a.group, kind: a.kind, archivedAt: a.archivedAt, reason: a.reason, restoreReview: a.restoreReview,
  }))
  const visibilityUnverified = unreadable ?? (mapPins === null ? "Home's pins not reported yet this run; nothing is hidden until they are" : undefined)
  // 653: with the cards unreadable no pane can be shown card-free, so critical memory sleeps nothing on screen.
  return { gc, signals, shells, archived, ...(visibilityUnverified ? { visibilityUnverified } : {}), ...(unreadable ? { cardsUnverified: unreadable } : {}) }
}

// 488: only state transitions are diagnostic, not every five-minute gather.
// Bounded even when panes close without another snapshot.
const processDiagnostics = new Map<string, string>()

/** Monitors and loops: live background work under the agent, or a pending
 *  self-wakeup in its transcript. Failed process reads may use a readable,
 *  negative schedule result; unknown schedule evidence remains a keep. */
function monitorSignal(pane: GcPane, rows: ProcessRow[] | null, g: ArchiveGathered, sig: ArchiveSignals): { active: boolean; evidence: string[] } | undefined {
  const evidence: string[] = []
  let active = false
  let treeDecides = false
  const schedule = g.schedules.get(pane.paneId)
  if (!pane.archived) {
    const rt = ptyManager.getSessionRuntime?.(pane.sessionId)
    // 640: no terminal at all is not an unreadable process tree: there is no process, so nothing can be running under it
    // ("monitor-or-loop: process tree unreadable: PTY runtime missing" was a keep that never expired, 616 C). Claude's
    // wakeups, crons and Monitors die with their process; the transcript below still decides, and an active or
    // unreadable schedule still keeps the pane.
    const noTerminal = !rt && typeof ptyManager.getSessionRuntime === 'function'
    if (!rows || !rt) {
      // The shared ps reader already retries once, with a timeout on each child.
      // A missing runtime is a stale/restored pane, not a failed ps read. Use
      // affirmative transcript evidence only; unknown schedules still keep it.
      const error = 'error' in g.processes ? g.processes.error : 'PTY runtime missing'
      const fallback = noTerminal || (!!schedule && !schedule.active && !schedule.unreadable && schedule.processFallbackSafe === true)
      // Only diagnose gathered panes when their evidence changes.
      const state = JSON.stringify([pane.sessionId, rt?.pid, error, fallback, schedule])
      if (schedule && processDiagnostics.get(pane.paneId) !== state) {
        logger.warn(`process evidence pane=${pane.paneId} session=${pane.sessionId} pid=${rt?.pid ?? 'none'} error=${noTerminal ? 'PTY runtime missing' : error}; ${noTerminal ? 'no terminal, so no process: the transcript decides' : fallback ? 'using negative schedule evidence' : 'keeping: schedule unknown, active or recent monitor/loop'}`)
        processDiagnostics.delete(pane.paneId)
        processDiagnostics.set(pane.paneId, state)
        while (processDiagnostics.size > 4096) processDiagnostics.delete(processDiagnostics.keys().next().value!)
      }
      if (!fallback) {
        active = true
        evidence.push(`process tree unreadable: ${error}`)
      }
    } else {
      processDiagnostics.delete(pane.paneId)
      // The WHOLE shell subtree: the agent's background work keeps it as a
      // monitor; anything else in the shell (a dev server beside the agent, or
      // left after it exited) keeps it as shell-busy.
      const { agentTasks: tasks, shellTasks } = paneProcessTasks(rows, rt.pid, pane.kind)
      if (shellTasks.length) sig.shellTasks = shellTasks
      // 516: a readable tree with no agent child decides once the transcript has stayed unreadable long enough.
      treeDecides = !tasks.length && !!g.scheduleFallback?.has(pane.paneId)
      if (tasks.length) {
        active = true
        evidence.push(`live child process${tasks.length === 1 ? '' : 'es'}: ${tasks.slice(0, 3).map((t) => t.command).join('; ')}`)
      }
    }
  }
  if (!schedule) return active ? { active, evidence } : undefined
  if (schedule.active && !(schedule.unreadable && treeDecides)) {
    active = true
    evidence.push(...schedule.evidence)
  }
  return { active, evidence }
}

// ── Plans (preview → run) ──────────────────────────────────────────────────

interface StoredPlan {
  planId: string
  createdAt: number
  olderThanMs: number
  panes: Set<string>
  claimed: Set<string>
}

const plans = new Map<string, StoredPlan>()

export function __resetArchivePlans(): void {
  plans.clear()
}

function recordPlan(plan: ArchivePlan, now: number): StoredPlan {
  for (const [id, p] of plans) if (now - p.createdAt > ARCHIVE_PLAN_TTL_MS) plans.delete(id)
  const stored: StoredPlan = { planId: `arch_${randomUUID()}`, createdAt: now, olderThanMs: plan.olderThanMs, panes: new Set(plan.candidates.map((c) => c.paneId)), claimed: new Set() }
  plans.set(stored.planId, stored)
  return stored
}

const toItem = (e: ArchiveEvaluation): ArchivePreview['willArchive'][number] => ({
  paneId: e.paneId, tabId: e.tabId, title: e.title, projectId: e.projectId, group: e.group, kind: e.kind,
  state: e.state, idleMs: e.idleMs, keepScore: e.keepScore, reasons: e.reasons, keeps: e.keeps,
})

/** The dry run: Will archive / Keeping / Archived recently, at the tier the
 *  PTY budget calls for right now. Archives nothing. */
export async function previewArchive(opts: { projectId?: string; callerSessionId?: string | null } = {}, deps: ArchiveHostDeps = liveArchiveDeps): Promise<ArchivePreview> {
  const g = await gatherArchive(deps)
  const snap = archiveSnapshotNow(g)
  const pty = ptyManager.getPtyUsage()
  const { tier, olderThanMs, limit } = chooseTier(pty, getArchivePrefsSync().archiveIdleMinutes * 60_000)
  // A human reviewing the preview may archive every eligible pane, not only
  // one automatic pass's worth: the preview is uncapped.
  const plan = planArchive(snap, { tier, olderThanMs, limit: tier === 2 ? limit : Number.POSITIVE_INFINITY, uncapped: true, projectId: opts.projectId, callerSessionId: opts.callerSessionId })
  const stored = recordPlan(plan, snap.gc.now)
  return {
    planId: stored.planId, tier: pty.level === 'full' ? 3 : tier, olderThanMs, pty,
    willArchive: plan.candidates.map(toItem),
    keeping: plan.keeping.map(toItem),
    archivedRecently: plan.archivedRecently,
    summary: plan.summary,
  }
}

// ── Acting ─────────────────────────────────────────────────────────────────

export function logArchiveEvent(event: Record<string, unknown>): void {
  appendArchiveEvents([event])
}

/** Re-evaluate one pane against live state and archive it if nothing keeps
 *  it. SYNCHRONOUS from the snapshot to the act. */
export function checkAndArchiveNow(
  g: ArchiveGathered, paneId: string, olderThanMs: number, rules: ArchiveRules, reason: ArchiveReason, act?: ArchiveActOptions,
): ArchiveOutcome {
  return act ? checkAndArchive(g, paneId, olderThanMs, rules, reason, undefined, undefined, undefined, false, act) : checkAndArchive(g, paneId, olderThanMs, rules, reason)
}

/** 315: a keep the caller may set aside (graph.cleanupStale force: the keeps that exist only because a transcript is
 *  missing). Every keep it does not name still holds. */
export type KeepWaiver = (k: KeepReason, pane: { idleMs: number }) => boolean

/** 645: who archived a pane, for the log and the journal (the leaf's `ArchiveReason` stays as it was: `api` for every
 *  archive by id, so a lane's finished reviewer and a lead's own call looked the same in main.log). */
export type ArchiveSource = 'idle-timer' | 'pressure' | 'budget' | 'human' | 'agent' | 'lane-reviewer' | 'graph-cleanup' | 'preview' | 'other'

export interface ArchiveActOptions {
  source?: ArchiveSource
  /** 645: memory pressure: the wake grace yields (`ArchiveOptions.wakeYields`). */
  wakeYields?: boolean
  /** 724: this pass sleeps panes to make room (`ArchiveOptions.makingRoom`). */
  makingRoom?: boolean
  /** 724: `ArchiveOptions.keepLeads`. */
  keepLeads?: boolean
  /** 653: why this pass sleeps panes ("critical memory: kernel memory pressure is critical"), for the log and journal. */
  why?: string
}

function checkAndArchive(g: ArchiveGathered, paneId: string, olderThanMs: number, rules: ArchiveRules, reason: ArchiveReason, callerSessionId?: string | null, tier?: number, waive?: KeepWaiver, keepUndelivered = false, act: ArchiveActOptions = {}): ArchiveOutcome {
  let snap: ArchiveSnapshot
  try {
    snap = archiveSnapshotNow(g)
  } catch (err) {
    return { paneId, outcome: 'failed', detail: `could not re-check: ${errText(err)}` }
  }
  return checkAndArchiveIn(snap, paneId, olderThanMs, rules, reason, callerSessionId, tier, waive, keepUndelivered, act)
}

/** 645: the archive's log line: who, under which rules, what it set aside, and that a lead or permanent agent only
 *  sleeps (it stays on the map and in the sidebar; only the Archived tier hides, and it never takes them). */
function archiveLogLine(e: ArchiveEvaluation, sig: ArchiveSignals | undefined, rules: ArchiveRules, source: ArchiveSource, waived: string[], why?: string): string {
  const asideCodes = [...(e.yielded ?? []), ...waived]
  const aside = asideCodes.length ? `set aside: ${[...new Set(asideCodes)].join(', ')}` : 'no keep set aside'
  const kind = sig?.perma ? 'a permanent agent' : isTierLead({ group: e.group }, sig) ? 'a lead' : null
  // 653: with the cards unreadable a pane is judged under `suspend` (nothing widens); the line says so, and why the pass ran.
  const judged = e.criticalExempt ? `${rules} rules; judged under suspend: ${e.criticalExempt}` : `${rules} rules`
  const onScreen = asideCodes.some((c) => c === 'visible' || c === 'focused-tab') ? '; on screen: asleep in place, wakes on a click, a key or a message' : ''
  return `[archive] ${e.paneId} "${e.title}" slept by ${source} (${judged}): every other keep checked and clear; ${aside}${kind ? `; ${kind}: asleep, stays visible` : ''}${onScreen}${why ? `; why: ${why}` : ''}`
}

/** The check-then-act against an already-taken snapshot. Only for a caller
 *  that took it synchronously before (nothing else can have run in between). */
function checkAndArchiveIn(snap: ArchiveSnapshot, paneId: string, olderThanMs: number, rules: ArchiveRules, reason: ArchiveReason, callerSessionId?: string | null, tier?: number, waive?: KeepWaiver, keepUndelivered = false, act: ArchiveActOptions = {}): ArchiveOutcome {
  const agent = snap.gc.panes.find((p) => p.paneId === paneId)
  const shell = agent ? undefined : snap.shells.find((s) => s.paneId === paneId)
  if (agent?.archived) return { paneId, title: agent.title, outcome: 'skipped', detail: 'already archived' }
  if (!agent && !shell) return { paneId, outcome: 'skipped', detail: 'pane is gone or holds no terminal' }
  const ctx = evaluationContext(snap)
  const e = agent
    ? evaluateAgentForArchive(snap, agent, { olderThanMs, rules, callerSessionId, wakeYields: act.wakeYields, makingRoom: act.makingRoom, keepLeads: act.keepLeads }, ctx)
    : evaluateShellForArchive(snap, shell!, { olderThanMs, rules, callerSessionId }, ctx)
  const held = waive ? e.keeps.filter((k) => !waive(k, e)) : e.keeps
  if (held.length) return { paneId, title: e.title, outcome: 'skipped', detail: 'kept', keeps: held }
  const waived = e.keeps.length - held.length
  // 653: the `memory` rules may take a pane on screen; the mutation re-reads that memory is still critical.
  const res = rules === 'failed-start' ? tabStore.releaseFailedStart(paneId)
    : keepUndelivered ? tabStore.archiveLeaf(e.tabId, paneId, reason, true)
    : rules === 'memory' ? tabStore.archiveLeaf(e.tabId, paneId, reason, false, { memoryCritical: true })
      : tabStore.archiveLeaf(e.tabId, paneId, reason)
  if (!res.ok) return { paneId, title: e.title, outcome: 'failed', detail: res.error ?? 'archive refused' }
  const source = act.source ?? (rules === 'human' ? 'human' : callerSessionId ? 'agent' : 'other')
  const waivedCodes = waived ? e.keeps.filter((k) => waive!(k, e)).map((k) => k.code) : []
  logger.info(archiveLogLine(e, snap.signals.get(paneId), rules, source, waivedCodes, act.why))
  logArchiveEvent({ event: 'archive', paneId, tabId: e.tabId, title: e.title, kind: e.kind, reason, source, rules, ...(e.yielded?.length || waived ? { yielded: [...new Set([...(e.yielded ?? []), ...waivedCodes])] } : {}), ...(act.why ? { why: act.why } : {}), ...(e.criticalExempt ? { criticalExempt: e.criticalExempt } : {}), tier, keepScore: e.keepScore, reasons: waived ? [...e.reasons, `waived: ${e.keeps.filter((k) => waive!(k, e)).map((k) => `${k.code}: ${k.detail}`).join('; ')}`] : e.reasons })
  return { paneId, title: e.title, outcome: 'archived', detail: [...e.reasons, ...('history' in res && res.history ? [`undelivered messages saved in ${res.history}`] : []), ...(waived ? [`waived ${e.keeps.filter((k) => waive!(k, e)).map((k) => k.code).join(', ')}`] : [])].join('; ') }
}

/** L1 r2 (review r1 item 2): the archive policy's keeps for each named session under BOTH idle clocks, judged now from a
 *  fresh gather of those panes, acting on nothing (no archive, no plan, no log, no failure tally). Every pane in the
 *  snapshot is re-clocked, so `last-used-in-project` and `recent-activity` are read off the clock being judged.
 *  null for a session not judged (no pane, not in the snapshot, the gather failed): the caller treats it as unknown. */
export async function idleShadowPolicyKeeps(
  clocks: ReadonlyMap<string, { legacy: number; work: number }>, olderThanMs: number, deps: ArchiveHostDeps = liveArchiveDeps,
): Promise<Map<string, { legacy: string[]; work: string[] } | null>> {
  const out = new Map<string, { legacy: string[]; work: string[] } | null>()
  const paneOf = new Map<string, string>()
  for (const sid of clocks.keys()) {
    out.set(sid, null)
    const found = tabStore.findPaneBySessionId(sid)
    if (found && !found.leaf.archived) paneOf.set(found.leaf.id, sid)
  }
  if (!paneOf.size) return out
  let snap: ArchiveSnapshot
  try {
    const g = await gatherArchive(deps, new Set(paneOf.keys()), { gcOnly: true, dry: true })
    snap = archiveSnapshotNow(g)
  } catch (err) {
    logger.warn(`[budget] idle-clock shadow: archive policy not judged: ${errText(err)}`)
    return out
  }
  const reclocked = (which: 'legacy' | 'work'): ArchiveSnapshot => ({
    ...snap,
    gc: { ...snap.gc, panes: snap.gc.panes.map((p) => { const c = clocks.get(p.sessionId); return c ? { ...p, activityAt: c[which] } : p }) },
  })
  const judged = { legacy: reclocked('legacy'), work: reclocked('work') }
  const ctx = { legacy: evaluationContext(judged.legacy), work: evaluationContext(judged.work) }
  for (const [paneId, sid] of paneOf) {
    const keepsUnder = (which: 'legacy' | 'work'): string[] | null => {
      const pane = judged[which].gc.panes.find((p) => p.paneId === paneId && p.sessionId === sid)
      if (!pane || pane.archived) return null
      return evaluateAgentForArchive(judged[which], pane, { olderThanMs, rules: 'policy' }, ctx[which]).keeps.map((k) => k.code)
    }
    const legacy = keepsUnder('legacy'), work = keepsUnder('work')
    out.set(sid, legacy && work ? { legacy, work } : null)
  }
  return out
}

/** Act on panes a preview proposed. Panes are claimed before the first await;
 *  each is re-gathered and re-checked immediately before it is archived. */
export async function runArchivePlan(req: { planId: string; paneIds: string[] }, deps: ArchiveHostDeps = liveArchiveDeps): Promise<{ ok: boolean; error?: string; results: ArchiveOutcome[] }> {
  const plan = plans.get(req.planId)
  if (!plan) return { ok: false, error: 'unknown or expired planId; preview again', results: [] }
  if (deps.now() - plan.createdAt > ARCHIVE_PLAN_TTL_MS) {
    plans.delete(plan.planId)
    return { ok: false, error: 'plan expired; preview again', results: [] }
  }
  const ids = [...new Set(req.paneIds)]
  const claimed = ids.filter((id) => plan.claimed.has(id))
  if (claimed.length) return { ok: false, error: `already claimed by another run of ${plan.planId}: ${claimed.join(', ')}`, results: [] }
  const foreign = ids.filter((id) => !plan.panes.has(id))
  if (foreign.length) return { ok: false, error: `not proposed by ${plan.planId}: ${foreign.join(', ')}`, results: [] }
  for (const id of ids) {
    plan.panes.delete(id)
    plan.claimed.add(id)
  }
  const results: ArchiveOutcome[] = []
  for (const paneId of ids) {
    let g: ArchiveGathered
    try {
      g = await gatherArchive(deps, new Set([paneId]), { gcOnly: true })
    } catch (err) {
      results.push({ paneId, outcome: 'failed', detail: `could not re-check: ${errText(err)}` })
      continue
    }
    results.push(checkAndArchive(g, paneId, plan.olderThanMs, 'policy', 'idle', undefined, undefined, undefined, false, { source: 'preview' }))
  }
  return { ok: true, results }
}

/** Archive specific panes on request: `human` from the tab menu, `agent` over
 *  the API. Hard keeps still hold; see OVERRIDABLE in pane-archive.ts. */
export async function archivePanes(paneIds: string[], rules: 'human' | 'agent', callerSessionId?: string | null, deps: ArchiveHostDeps = liveArchiveDeps, waive?: KeepWaiver, keepUndelivered = false, act: ArchiveActOptions = {}): Promise<ArchiveOutcome[]> {
  const out: ArchiveOutcome[] = []
  const reason: ArchiveReason = rules === 'human' ? 'manual' : 'api'
  for (const paneId of [...new Set(paneIds)]) {
    let g: ArchiveGathered
    try {
      g = await gatherArchive(deps, new Set([paneId]), { humanSleep: rules === 'human', gcOnly: true })
    } catch (err) {
      out.push({ paneId, outcome: 'failed', detail: `could not re-check: ${errText(err)}` })
      continue
    }
    out.push(checkAndArchive(g, paneId, 0, rules, reason, callerSessionId, undefined, waive, keepUndelivered, act))
  }
  return out
}

/** Dry run for specific panes: what `archivePanes` would do, archiving nothing. */
export async function evaluatePanes(paneIds: string[], rules: 'human' | 'agent', callerSessionId?: string | null, deps: ArchiveHostDeps = liveArchiveDeps, waive?: KeepWaiver): Promise<Array<{ paneId: string; title?: string; wouldArchive: boolean; keeps: KeepReason[]; reasons: string[] }>> {
  const g = await gatherArchive(deps, new Set(paneIds), { gcOnly: true })
  const snap = archiveSnapshotNow(g)
  const ctx = evaluationContext(snap)
  return paneIds.map((paneId) => {
    const agent = snap.gc.panes.find((p) => p.paneId === paneId)
    const shell = agent ? undefined : snap.shells.find((s) => s.paneId === paneId)
    if (!agent && !shell) return { paneId, wouldArchive: false, keeps: [], reasons: ['pane is gone or holds no terminal'] }
    if (agent?.archived) return { paneId, title: agent.title, wouldArchive: false, keeps: [], reasons: ['already archived'] }
    const e = agent ? evaluateAgentForArchive(snap, agent, { olderThanMs: 0, rules, callerSessionId }, ctx) : evaluateShellForArchive(snap, shell!, { olderThanMs: 0, rules, callerSessionId }, ctx)
    const keeps = waive ? e.keeps.filter(k => !waive(k, e)) : e.keeps
    return { paneId, title: e.title, wouldArchive: !keeps.length, keeps, reasons: e.reasons }
  })
}

/**
 * The live-agent budget sweep's act (tab-store `suspensionSweep`). The sweep
 * decides WHO is over budget, least recently seen first; this archives up to
 * `want` of them — each one re-gathered and re-checked against every hard keep
 * immediately before, at the sweep's own idle floor. A kept pane is passed
 * over, so one monitor at the head of the LRU never stalls the sweep.
 */
export async function archiveForSuspensionSweep(
  sessionIds: string[], opts: { floorMs: number; want: number; maxAttempts?: number; demand?: SuspensionDemand; reclaim?: boolean; memoryRed?: boolean; memoryCritical?: string; stillShort?: () => boolean }, deps: ArchiveHostDeps = liveArchiveDeps,
): Promise<{ archived: number; kept: ArchiveOutcome[] }> {
  // 257: budget reclamation for a BACKGROUND wake (308: or a waiting spawn) uses the budget's own rules — see OVERRIDABLE.suspend (2 h human
  // window, waiting-on-others yields). Idle-timeout housekeeping and a human's ask keep `policy` first (257 r2).
  const reclaim = opts.reclaim === true && opts.demand !== 'human'
  // 653: the memory pass at CRITICAL memory (the sweep read it live): the `memory` rules, which may take a pane on screen.
  const critical = reclaim && !!opts.memoryCritical && (opts.demand ?? 'background') === 'background'
  pruneRefusals(offeredPaneIds(sessionIds)) // every call, reclamation or not: closed and archived panes leave the memory
  // 724: a human's ask judges the whole offer. It does not rotate, so a cut would keep offering the same protected 32
  // (idle leads) and never reach the worker behind them.
  const attemptCap = opts.maxAttempts ?? (opts.demand === 'human' ? sessionIds.length : ARCHIVE_MAX_ATTEMPTS)
  const window = (reclaim ? fairOrder(sessionIds) : sessionIds).slice(0, attemptCap)
  // 516: inside the round-robin window, the least valuable go first (the window itself, and so fairness, is unchanged).
  const rules: ArchiveRules = !reclaim ? 'policy' : critical ? 'memory' : opts.demand && slotDemand(opts.demand) ? 'slot' : 'suspend'
  // 645: at memory red (the governor lowered the budget) the wake grace yields: the machine outranks churn.
  // 724: making room for a waiting or asking agent (not the idle timer's housekeeping): no lead, on any pass.
  const makingRoom = reclaim || opts.demand === 'human'
  const act: ArchiveActOptions = { source: 'budget', wakeYields: opts.memoryRed === true || critical, ...(makingRoom ? { makingRoom } : {}), ...(critical ? { why: `critical memory: ${opts.memoryCritical}` } : opts.memoryRed ? { why: 'memory red' } : {}) }
  const scored = reclaim ? await byIdleAge(window, opts.floorMs, rules, deps, act) : { attempts: window, gathered: undefined }
  const gathered = scored.gathered
  // 653: whatever the keep-score says, every pane off screen is tried before one on screen, the focused pane last.
  const attempts = critical ? screenLastSessions(scored.attempts) : scored.attempts
  const first = await suspensionPass(attempts, opts.want, opts.floorMs, rules, deps, gathered, act, opts.stillShort)
  if (reclaim) rememberTried(first.kept, sessionIds)
  if (opts.demand !== 'human' || first.archived >= opts.want) { noticeSweep(first.slept); return { archived: first.archived, kept: first.kept } }
  // A human is waiting and every pane the policy would take is taken: the
  // same LRU again under `demand` rules, which yield the soft keeps and debts
  // but never a hard keep. Two passes, not one, so no owing pane is suspended
  // while a pane that owes nothing is still live.
  const keptPaneIds = new Set(first.kept.map((k) => k.paneId))
  const rest = attempts.filter((sid) => {
    const found = tabStore.findPaneBySessionId(sid)
    return !!found && keptPaneIds.has(found.leaf.id)
  })
  const second = await suspensionPass(rest, opts.want - first.archived, opts.floorMs, 'demand', deps, undefined, act, opts.stillShort)
  noticeSweep([...first.slept, ...second.slept])
  return { archived: first.archived + second.archived, kept: second.kept }
}

const conversationBinding = (conversationId: string | null | undefined, rolloutPath: string | null | undefined): string =>
  JSON.stringify([conversationId ?? null, rolloutPath ?? null])

/** 711: what the pane is bound to now; undefined when it is gone. */
function bindingNow(paneId: string): string | undefined {
  const leaf = tabStore.findPaneById(paneId)?.leaf
  if (!leaf) return undefined
  return conversationBinding(leaf.paneKind === 'codex' ? leaf.codexSessionId : leaf.paneKind === 'claude' ? leaf.claudeSessionId : leaf.antigravitySessionId, leaf.codexRolloutPath)
}

/** 711: everything `stalledProof` reads about one pane, live, in one tick. Anything unreadable is null: never act. */
export function stalledProofNow(paneId: string, sessionId: string, now = Date.now()): StalledProof | null {
  try {
    const found = tabStore.findPaneById(paneId)
    if (!found || found.leaf.archived || found.leaf.sessionId !== sessionId) return null
    const facts = ptyManager.stalledFacts?.(sessionId, now)
    if (!facts) return null
    const leaf = found.leaf
    const verdict = agentLivenessHost().livenessOf(sessionId)
    const proof = stalledProof({
      ...facts,
      hasConversation: !!(leaf.paneKind === 'codex' ? leaf.codexSessionId || leaf.codexRolloutPath : leaf.paneKind === 'claude' ? leaf.claudeSessionId : leaf.antigravitySessionId),
      noSessionVerdict: verdict?.liveness === 'stuck' && verdict.cause === 'no-session',
      permissionCardOpen: permissionCardOpen(sessionId),
    }, now)
    if (!proof) return null
    // Only a PTY the budget counts frees a slot: one stopped at a limit, or gone, holds none (640).
    const row = ptyManager.getSuspensionSnapshot(now).find((r) => r.sessionId === sessionId)
    return row && countsLive(row) ? proof : null
  } catch (err) {
    logger.warn(`[stalled] pane ${paneId} not judged: ${errText(err)}`)
    return null
  }
}

/** 711: free up to `want` slots for waiting agents from panes PROVEN stuck. The proof is read before the gather (so a
 *  healthy fleet costs no gather) and again, with the queue and every archive keep, in the tick that acts. */
export async function reclaimStalled(want: number, deps: ArchiveHostDeps = liveArchiveDeps): Promise<number> {
  const suspects = tabStore.listActiveAgentPanes().filter((p) => stalledProofNow(p.paneId, p.sessionId, deps.now()))
  const slept: ArchiveOutcome[] = []
  const neverStarted: string[] = []
  for (const p of suspects) {
    if (slept.length >= want) break
    const bound = bindingNow(p.paneId)
    let g: ArchiveGathered
    try {
      g = await gatherArchive(deps, new Set([p.paneId]), { gcOnly: true })
      // The gather scans processes before its other reads: a child started during them is only in a new scan. It is the
      // LAST await, and an unreadable one keeps the pane (no fallback to the schedule here).
      g = { ...g, processes: await deps.readProcessRows({ fresh: true }) }
    } catch (err) { logger.warn(`[stalled] pane ${p.paneId} not re-checked: ${errText(err)}`); continue }
    // No await from here to the act.
    // The schedule and the pane's own edits were read from one conversation: it must be the one bound before the gather,
    // when the schedule was read, and now.
    if (bound === undefined || g.examined?.get(p.paneId) !== bound || bindingNow(p.paneId) !== bound) {
      logger.info(`[stalled] ${p.paneId} kept: its conversation changed while its evidence was read`)
      continue
    }
    if ((ptyManager.budgetQueueLength?.() ?? 0) <= 0) break
    const proof = stalledProofNow(p.paneId, p.sessionId, deps.now())
    if (!proof) continue
    const outcome = actOnStalled(g, p.paneId, proof)
    if (outcome.outcome !== 'archived') { logger.info(`[stalled] ${p.paneId} (${proof.rule}) kept: ${outcome.keeps?.map((k) => `${k.code}: ${k.detail}`).join('; ') ?? outcome.detail}`); continue }
    slept.push(outcome)
    if (proof.rule === 'failed-start') neverStarted.push(outcome.title ?? 'an agent')
    const leaf = tabStore.findPaneById(p.paneId)?.leaf
    noteReclaimed({ paneId: p.paneId, tabId: p.tabId, projectId: p.domainId ?? null, name: p.displayName ?? outcome.title ?? p.paneId, rule: proof.rule, why: proof.why, at: deps.now(), archivedAt: leaf?.archived?.at ?? 0 })
  }
  noticeSweep(slept, { stuck: true, neverStarted })
  return slept.length
}

function actOnStalled(g: ArchiveGathered, paneId: string, proof: StalledProof): ArchiveOutcome {
  const rules: ArchiveRules = proof.rule === 'failed-start' ? 'failed-start' : 'stalled'
  const act: ArchiveActOptions = { source: 'budget', why: `${proof.rule}, an agent waits for a slot: ${proof.why}` }
  return checkAndArchive(g, paneId, 0, rules, 'suspend', undefined, undefined, undefined, false, act)
}

/** 653: the offer in screen order (`agent-suspension.screenLast`), read live: off screen first, then on screen (647: the
 *  renderer's word), the pane the human is focused on last. */
function screenLastSessions(sessionIds: string[]): string[] {
  const focused = tabStore.focusedPaneSessionId?.() ?? null
  return screenLast(sessionIds.map((sid) => ({ sid, visible: ptyManager.getSessionRuntime?.(sid)?.visible === true, focused: sid === focused }))).map((r) => r.sid)
}

/** 724 (was 516's lowest keep-score first): the budget sleeps the longest idle first. One snapshot of the window judged
 *  under the budget's own rules: the panes it would take go first, oldest idle first (equal idle: lowest keep-score); the rest follow in their offered order (still tried, and every
 *  pane is still re-checked right before it is archived). An unreadable snapshot leaves the order alone. */
async function byIdleAge(attempts: string[], floorMs: number, rules: ArchiveRules, deps: ArchiveHostDeps, act: ArchiveActOptions = {}): Promise<{ attempts: string[]; gathered?: ArchiveGathered }> {
  const paneOf = new Map(attempts.map((sid) => [sid, tabStore.findPaneBySessionId(sid)?.leaf.id]))
  let snap: ArchiveSnapshot
  let gathered: ArchiveGathered
  try {
    gathered = await gatherArchive(deps, new Set([...paneOf.values()].filter((id): id is string => !!id)))
    snap = archiveSnapshotNow(gathered)
  } catch {
    return { attempts }
  }
  const ctx = evaluationContext(snap)
  const idle = new Map<string, { idleMs: number; score: number }>()
  for (const [sid, paneId] of paneOf) {
    const pane = snap.gc.panes.find((p) => p.paneId === paneId)
    if (!pane || pane.archived) continue
    const e = evaluateAgentForArchive(snap, pane, { olderThanMs: floorMs, rules, wakeYields: act.wakeYields }, ctx)
    if (!e.keeps.length) idle.set(sid, { idleMs: e.idleMs, score: e.keepScore ?? 0 })
  }
  const eligible = attempts.filter((sid) => idle.has(sid)).sort((a, b) => (idle.get(b)!.idleMs - idle.get(a)!.idleMs) || (idle.get(a)!.score - idle.get(b)!.score))
  return { attempts: [...eligible, ...attempts.filter((sid) => !idle.has(sid))], gathered }
}

/** 516: what each budget sweep slept, for its notice's Undo. Bounded: the oldest batch goes first. */
const sweepBatches = new Map<string, string[]>()

/** One quiet notice per sweep that slept something: who, and Undo. */
function noticeSweep(slept: ArchiveOutcome[], reclaim?: { stuck: true; neverStarted: readonly string[] }): void {
  if (!slept.length) return
  const batchId = randomUUID()
  sweepBatches.set(batchId, slept.map((o) => o.paneId))
  while (sweepBatches.size > 64) sweepBatches.delete(sweepBatches.keys().next().value!)
  pushToast(sweepNotice(slept.map((o) => o.title ?? 'an agent'), batchId, reclaim?.neverStarted, reclaim?.stuck))
}

/** Undo on a sweep notice: wake that batch again. Returns how many woke. */
export function undoSweep(batchId: string): number {
  const ids = sweepBatches.get(batchId)
  if (!ids) return 0
  sweepBatches.delete(batchId)
  return unarchivePanes(ids, { fire: true }).filter((r) => r.ok).length
}

/**
 * 257 r3: FAIR retry across the bounded attempt window. The offer is ordered and cut at ARCHIVE_MAX_ATTEMPTS; with
 * more protected panes at its head than the window holds (32 quiet monitors, or 192 in an oversubscribed fleet), a
 * plain cut — or a refusal that expires on a timer — keeps putting the same prefix first and an archivable pane never
 * gets a turn. So reclamation is ROUND-ROBIN over the candidates: each pass tries first the panes never tried (in the
 * picker's order), then the LEAST RECENTLY tried — a persistent cursor that continues where the last pass stopped.
 * Every candidate is therefore tried within ceil(N / 32) passes, independent of any clock. A pane whose keep-relevant
 * state changed since it was tried (new human input, a new agent turn) is untried again, so it is offered next pass.
 * Only the ORDER changes: every candidate is still re-checked against every keep by `suspensionPass`.
 *
 * The memory is bounded: pruned on EVERY archive call to panes that still exist and are not archived, and capped at
 * REFUSAL_MEMORY_CAP entries, oldest first.
 */
export const REFUSAL_MEMORY_CAP = 1024
let refusalCap = REFUSAL_MEMORY_CAP
let triedSeq = 0
/** paneId → when it was last tried (a sequence, not a clock) and its keep-relevant state then. Map order = tried order. */
const triedThisCycle = new Map<string, { seq: number; fp: string }>()

function stateFingerprint(sessionId: string): string {
  const rt = ptyManager.getSessionRuntime?.(sessionId)
  const turn = (ptyManager as { agentTurnSeenAt?: (id: string) => number | undefined }).agentTurnSeenAt?.(sessionId)
  return `${rt?.lastHumanInputAt ?? 0}|${turn ?? 0}`
}

/** `offered`: panes in the current offer. 257b: their entries are never evicted by the cap — evicting one made a
 *  tried pane look untried again, so a protected prefix longer than the cap restarted ahead of an eligible tail
 *  forever (VERDICT-257-r3). The cap still evicts everything else, oldest first; the memory never exceeds
 *  max(cap, the current offer), and the offer is at most the live panes (bounded by the platform PTY cap). */
function pruneRefusals(offered: ReadonlySet<string> = new Set()): void {
  for (const paneId of triedThisCycle.keys()) {
    const found = tabStore.findPaneById(paneId)
    if (!found || found.leaf.archived) triedThisCycle.delete(paneId)
  }
  if (triedThisCycle.size <= refusalCap) return
  for (const paneId of [...triedThisCycle.keys()]) {
    if (triedThisCycle.size <= refusalCap) break
    if (!offered.has(paneId)) triedThisCycle.delete(paneId)
  }
}

function fairOrder(sessionIds: string[]): string[] {
  const rows = sessionIds.map((sid) => ({ sid, paneId: tabStore.findPaneBySessionId(sid)?.leaf.id ?? null, fp: stateFingerprint(sid) }))
  for (const r of rows) if (r.paneId && triedThisCycle.has(r.paneId) && triedThisCycle.get(r.paneId)!.fp !== r.fp) triedThisCycle.delete(r.paneId)
  const seq = (r: (typeof rows)[number]) => (r.paneId ? triedThisCycle.get(r.paneId)?.seq : undefined)
  const untried = rows.filter((r) => seq(r) === undefined)
  const tried = rows.filter((r) => seq(r) !== undefined).sort((a, b) => seq(a)! - seq(b)!)
  return [...untried, ...tried].map((r) => r.sid)
}

function rememberTried(outcomes: readonly ArchiveOutcome[], offeredSessionIds: readonly string[]): void {
  for (const o of outcomes) {
    if (o.outcome === 'archived') continue
    const found = tabStore.findPaneById(o.paneId)
    if (!found?.leaf.sessionId) continue
    triedThisCycle.delete(o.paneId) // re-insert: Map order is the oldest-first eviction order
    triedThisCycle.set(o.paneId, { seq: ++triedSeq, fp: stateFingerprint(found.leaf.sessionId) })
  }
  pruneRefusals(offeredPaneIds(offeredSessionIds))
}

function offeredPaneIds(sessionIds: readonly string[]): Set<string> {
  const ids = new Set<string>()
  for (const sid of sessionIds) { const id = tabStore.findPaneBySessionId(sid)?.leaf.id; if (id) ids.add(id) }
  return ids
}

/** Test seams. */
export function __resetRefusedForTest(cap = REFUSAL_MEMORY_CAP): void { triedThisCycle.clear(); triedSeq = 0; refusalCap = cap }
export function __refusalMemorySizeForTest(): number { return triedThisCycle.size }

async function suspensionPass(
  attempts: string[], want: number, floorMs: number, rules: ArchiveRules, deps: ArchiveHostDeps, gathered?: ArchiveGathered, act: ArchiveActOptions = { source: 'budget' },
  stillShort?: () => boolean,
): Promise<{ archived: number; kept: ArchiveOutcome[]; slept: ArchiveOutcome[] }> {
  // Q2c (RC 358 review fix 2): the sweep's below-floor pass asks, immediately before each act, whether the urgent
  // waiters are still short of a slot now (C1 may free one during the gather). No: nothing more sleeps.
  let short = true
  const stillNeeded = (): boolean => short && (!stillShort || (short = stillShort()))
  let archived = 0
  const kept: ArchiveOutcome[] = []
  const slept: ArchiveOutcome[] = []
  // Candidates are gathered ONCE, all together: the process listing (a `ps`
  // spawn) and the GC gather (every pane's dirt and resume path) are the same for
  // every candidate. 548: a batch as big as `want` still gathered once per refused
  // pane at want 1, ~60 s each on the 30 Oct fleet: 4.8 min for 4 offered, and
  // up to 32 gathers now the offer is wider. `gathered`: the keep-score's, for the
  // same panes, with no await since.
  for (let at = 0; at < attempts.length && archived < want && stillNeeded(); ) {
    const batch: string[] = []
    while (at < attempts.length) {
      const found = tabStore.findPaneBySessionId(attempts[at++])
      if (found) batch.push(found.leaf.id)
    }
    if (!batch.length) break
    let g: ArchiveGathered
    try {
      g = gathered ?? await gatherArchive(deps, new Set(batch))
    } catch {
      continue
    }
    // From here to the end of the batch the sweep is synchronous, so the live
    // facts can only change when THIS loop archives a pane: the snapshot is
    // re-taken after each act, not before each check — recheck-then-act holds
    // for every pane, at one snapshot per act instead of one per candidate.
    let snap: ArchiveSnapshot | null = null
    for (const paneId of batch) {
      if (archived >= want || !stillNeeded()) break
      if (!snap) {
        try {
          snap = archiveSnapshotNow(g)
        } catch (err) {
          kept.push({ paneId, outcome: 'failed', detail: `could not re-check: ${errText(err)}` })
          continue
        }
      }
      const out = checkAndArchiveIn(snap, paneId, floorMs, rules, 'suspend', undefined, undefined, undefined, false, act)
      if (out.outcome === 'archived') {
        archived++
        slept.push(out)
        snap = null
      } else kept.push(out)
    }
  }
  if (!short) logger.info(`[budget] urgent: a slot came free while the sweep worked; no more agents sleep below the floor (slept ${archived} of ${want})`)
  return { archived, kept, slept }
}

/**
 * 648 item 3b (BirdBite, 17 Nov): `agents.unarchive` answered "pane not found" for a pane closed with `layout.closePane`.
 * Closing removes the pane (and its PTY); only an ASLEEP pane can be woken. Its conversation is still known (this run's
 * `tabStore.lastConversationOfPane`) and resumable in a new pane, so the error says exactly that, with the call.
 */
export function paneNotFoundError(conversation: { provider: 'claude' | 'codex'; root: string } | null): string {
  if (!conversation) return 'pane not found: it was closed (closing removes a pane; only an asleep pane can be woken) or never existed'
  return `pane not found: it was closed, which removes a pane (only an asleep pane can be woken). Its ${conversation.provider === 'codex' ? 'Codex' : 'Claude'} ` +
    `conversation is kept: resume it in a new pane with workspace.openClaudePane({ agent: '${conversation.provider}', resumeSessionId: '${conversation.root}' })`
}

export function unarchivePanes(paneIds: string[], opts: { fire?: boolean } = {}): Array<{ paneId: string; ok: boolean; sessionId?: string; error?: string }> {
  return [...new Set(paneIds)].map((paneId) => {
    const found = tabStore.findPaneById(paneId)
    if (!found) return { paneId, ok: false, error: paneNotFoundError(tabStore.lastConversationOfPane(paneId)) }
    const res = tabStore.unarchiveLeaf(found.tabId, paneId, opts)
    if (res.ok && !res.already) logArchiveEvent({ event: 'unarchive', paneId, tabId: found.tabId, fired: !!opts.fire })
    return { paneId, ok: res.ok, sessionId: res.sessionId, error: res.error }
  })
}

export function setKeepAlive(tabId: string, paneIds: string[], keepAlive: KeepAlive | null): { ok: boolean; error?: string } {
  if (!paneIds.length) return { ok: false, error: 'no panes' }
  for (const paneId of paneIds) {
    if (!tabStore.setLeafKeepAlive(tabId, paneId, keepAlive)) return { ok: false, error: `pane ${paneId} not found` }
    logArchiveEvent({ event: keepAlive ? 'keep-alive' : 'keep-alive-off', paneId, tabId, reason: keepAlive?.reason, until: keepAlive?.until, by: keepAlive?.by })
  }
  return { ok: true }
}

/**
 * POST /api/agents/keep-alive. An agent may set or clear a keep-alive on ITS
 * OWN pane only, and never one a human set: otherwise any agent could clear a
 * human's keep-alive on another pane and archive it. Humans set theirs from
 * the tab menu (IPC), which this route cannot reach.
 */
export function handleKeepAliveRequest(raw: unknown, callerSessionId: string | null, now = Date.now()): { status: number; body: unknown } {
  const body = (raw && typeof raw === 'object' ? raw : {}) as { paneId?: unknown; reason?: unknown; until?: unknown; off?: unknown }
  const caller = callerSessionId ? tabStore.findPaneBySessionId(callerSessionId) : null
  if (!caller) return { status: 403, body: { error: 'keep-alive is set by the agent on its own pane; call it from a workspace pane' } }
  if (body.paneId !== undefined && body.paneId !== caller.leaf.id) {
    return { status: 403, body: { error: 'an agent can set or clear keep-alive only on its own pane' } }
  }
  const existing = tabStore.findPaneById(caller.leaf.id)?.leaf.keepAlive as KeepAlive | undefined
  if (existing?.by === 'human') {
    return { status: 409, body: { error: 'this pane has a keep-alive set by the human; it can only be changed from the tab menu', keepAlive: existing } }
  }
  if (body.off === true) return { status: 200, body: { paneId: caller.leaf.id, ...setKeepAlive(caller.tabId, [caller.leaf.id], null) } }
  if (typeof body.reason !== 'string' || !body.reason.trim()) return { status: 400, body: { error: 'reason (string) required' } }
  let until: number | undefined
  if (body.until !== undefined) {
    until = typeof body.until === 'number' ? body.until : typeof body.until === 'string' ? Date.parse(body.until) : NaN
    if (!Number.isFinite(until) || until <= now) return { status: 400, body: { error: 'until must be a future epoch ms or ISO time' } }
  }
  const keepAlive: KeepAlive = { reason: body.reason.trim().slice(0, 200), until, at: now, by: 'agent' }
  return { status: 200, body: { paneId: caller.leaf.id, keepAlive, ...setKeepAlive(caller.tabId, [caller.leaf.id], keepAlive) } }
}

export function archivedCounts(): ArchivedCounts {
  return { ...tabStore.getArchivedCounts(), pty: ptyManager.getPtyUsage() }
}

// ── The sweep ──────────────────────────────────────────────────────────────

let lastHolding = ''
let lastPressureToastAt = 0
let passRunning: Promise<PassResult> | null = null
let passQueued = false

/** `exhausted`: a spawn failed or was refused — the kernel is out whatever
 *  our own count says (other apps hold ptys too), so the pass runs at the
 *  pressure tier even when usage reads ok. */
export type ArchiveTrigger = 'timer' | 'pressure' | 'startup' | 'exhausted' | 'memory'

/** The host governor pushes its level here (it imports Electron, the db and the pty manager — this module must not import it). */
let hostMemoryPressure: () => boolean = () => false
export function setHostPressureSource(fn: (() => boolean) | null): void { hostMemoryPressure = fn ?? (() => false) }

/** 446 (2b): will an automatic pass take an idle pane no hard keep protects? The timer tier runs only with auto-archive
 *  on; the pressure tiers run on terminal or memory pressure (doPass). Otherwise such a pane stays until a human acts. */
export function archivePassWillRun(): boolean {
  return getArchivePrefsSync().autoArchive || ptyManager.getPtyUsage().level !== 'ok' || hostMemoryPressure()
}

export interface PassResult {
  tier: 1 | 2 | 3 | null
  archived: number
  skipped: number
  holding: string
}

/** One pass at the tier the PTY budget calls for. Single-flight: a trigger
 *  during a pass queues exactly one more. */
export function runArchivePass(trigger: ArchiveTrigger, deps: ArchiveHostDeps = liveArchiveDeps): Promise<PassResult> {
  if (passRunning) {
    passQueued = true
    return passRunning
  }
  passRunning = doPass(trigger, deps).finally(() => {
    passRunning = null
    if (passQueued) {
      passQueued = false
      void runArchivePass('pressure', deps)
    }
  })
  return passRunning
}

async function doPass(trigger: ArchiveTrigger, deps: ArchiveHostDeps): Promise<PassResult> {
  const prefs = getArchivePrefsSync()
  const pty = ptyManager.getPtyUsage()
  // Founder 20 Sep: memory is a pressure source too. The governor already samples RAM every 30 s; when it says amber/red
  // the pass runs at the pressure tier (idle floor 30 m) and "you typed here" stops protecting a pane — the machine was
  // swapping with 88 agents live and 145 of them idle over a day, and the PTY-only tier saw no pressure at all.
  const memoryPressure = trigger === 'memory' || hostMemoryPressure()
  const forced = (trigger === 'exhausted' || trigger === 'memory') && pty.level === 'ok' ? { ...pty, level: 'high' as const } : pty
  const chosen = chooseTier(forced, prefs.archiveIdleMinutes * 60_000)
  const { tier, olderThanMs } = chosen
  // Our count cannot say how many ptys other apps hold, so an exhaustion pass
  // frees a fixed batch rather than "down to target".
  const limit = trigger === 'exhausted' || trigger === 'memory' ? Math.max(chosen.limit, EXHAUSTED_BATCH) : chosen.limit
  // The timer tier is the policy the setting turns off. The pressure tier is
  // the PTY budget guard and runs regardless: it only ever archives panes
  // that no hard keep protects.
  if (tier === 1 && !prefs.autoArchive) return { tier: null, archived: 0, skipped: 0, holding: '' }
  const g = await gatherArchive(deps)
  // 724: the governor's pass at red (`host-governor`) sleeps agents to free memory: never a lead.
  const keepLeads = trigger === 'memory'
  const plan = planArchive(archiveSnapshotNow(g), { tier, olderThanMs, limit, memoryPressure, keepLeads })
  let archived = 0
  let skipped = 0
  for (const c of plan.candidates) {
    let fresh: ArchiveGathered
    try {
      fresh = await gatherArchive(deps, new Set([c.paneId]))
    } catch {
      skipped++
      continue
    }
    // 645: a memory-pressure pass sets the wake grace aside like the budget's red pass; the timer tier keeps it.
    const r = checkAndArchive(fresh, c.paneId, olderThanMs, 'policy', tier === 1 ? 'idle' : 'budget', null, tier, undefined, false, { source: tier === 1 ? 'idle-timer' : 'pressure', wakeYields: memoryPressure, keepLeads })
    if (r.outcome === 'archived') archived++
    else skipped++
  }
  const after = ptyManager.getPtyUsage()
  const finalPlan = after.level === 'ok' ? plan : planArchive(archiveSnapshotNow(g), { tier: 2, olderThanMs: PRESSURE_IDLE_FLOOR_MS })
  lastHolding = after.level === 'ok' ? '' : holdingSummary(finalPlan)
  if (archived || after.level !== 'ok') {
    logger.info(`[archive] ${trigger} pass tier ${tier}: archived ${archived}, skipped ${skipped}; terminals ${after.used}/${after.max ?? '?'} (${after.level})${lastHolding ? `; ${lastHolding}` : ''}`)
  }
  if (after.level !== 'ok' && deps.now() - lastPressureToastAt > PRESSURE_TOAST_MS) {
    lastPressureToastAt = deps.now()
    pushToast({
      severity: after.level === 'full' ? 'error' : 'warn',
      title: after.level === 'full' ? `Out of terminals: ${after.used}/${after.max}` : `Terminals ${after.used}/${after.max}`,
      detail: `${archived ? `Archived ${archived} idle pane${archived === 1 ? '' : 's'}. ` : ''}${lastHolding || 'Archive idle panes to free terminals.'}`,
      ttlMs: after.level === 'full' ? 0 : 12_000,
    })
  }
  return { tier: after.level === 'full' ? 3 : tier, archived, skipped, holding: lastHolding }
}

/** 645: how many panes a tier pass names in main.log (the journal has every one). */
const TIER_LOG_NAMES = 12

/**
 * 319 · the Archived tier pass (after each timer/startup sleep pass). Candidates: asleep agent panes past the tier window
 * (`archiveTierHours`, default 7 days since 674) not yet tiered, not retired. Their transcripts are read for pending wake-ups like any
 * named pane (`gatherArchive(only)`); then, in ONE synchronous block, the live snapshot is taken, every hard keep re-checked
 * (`planArchiveTier` → `evaluateAgentForArchive`, rules `policy`) and only the unkept are stamped. Nothing else changes: the
 * pane stays asleep and resumes by click, search or message. Logged to archive.jsonl like every archive event.
 */
export async function runArchiveTierPass(deps: ArchiveHostDeps = liveArchiveDeps): Promise<{ promoted: number; kept: number; released: number }> {
  if (!getArchivePrefsSync().autoArchive) return { promoted: 0, kept: 0, released: 0 }
  // T-X9K1PJ: never mid-typing (bounded): the stamps re-file the sidebar, and a key typed meanwhile waited behind that.
  const waitedMs = await waitForQuietKeyboard(deps)
  if (waitedMs >= TIER_PASS_QUIET_MS) logger.info(`[archive] tier pass waited ${Math.round(waitedMs / 1000)} s for the keyboard to go quiet`)
  // r2 (Sonnet N1): the prefs are read AFTER the wait (up to 60 s): auto-archive turned off meanwhile stamps nothing.
  const prefs = getArchivePrefsSync()
  if (!prefs.autoArchive) return { promoted: 0, kept: 0, released: 0 }
  const olderThanMs = prefs.archiveTierHours * 3_600_000, now = deps.now()
  const asleep = (tabStore.listArchivedAgentPanes?.() ?? []).filter((p) => !p.rotated && p.archiveReason !== 'retire')
  const ids = new Set(asleep.filter((p) => !p.archivedTierAt && now - p.archivedAt >= olderThanMs).map((p) => p.paneId))
  // 335 r2 (verifier F2): every tiered pane is re-judged too, so a stamp never outlives the reason it was given (the main
  // lead closed or demoted, a worker woke, work arrived), even on a pass with no new candidates.
  const tiered = new Set(asleep.filter((p) => !!p.archivedTierAt).map((p) => p.paneId))
  // 335 r2 (F1): persist live panes' genuine work clock, so the main-lead pick survives their sleep and a restart.
  for (const p of tabStore.listActiveAgentPanes()) {
    const at = genuineWorkAt(ptyManager.getSessionRuntime?.(p.sessionId))
    if (at > 0) tabStore.noteWorkAt?.(p.paneId, at)
  }
  // 335 r4: the main-lead pick is published on every pass that has a lead, even with nothing to tier (the snapshot reads
  // every pane's work clock; only the candidates' transcripts are gathered). Returning early hid a sleeping main lead.
  const anyLead = [...tabStore.listActiveAgentPanes(), ...asleep]
    .some((p) => isTierLead({ group: p.group }, { role: p.agentIdentity?.role ?? null, identity: p.agentIdentity ?? null, creator: p.spawnedByPaneId ?? null } as ArchiveSignals))
  if (!ids.size && !tiered.size && !anyLead) return { promoted: 0, kept: 0, released: 0 }
  // 515: transcripts only for the candidates. A tiered pane is re-judged on live facts alone: no keep a transcript can
  // give (monitor-or-loop) is in TIER_RELEASE, and its missing monitor evidence is a keep that leaves the stamp alone.
  // Reading them cost release322 GBs of re-reads on main every pass.
  const g = await gatherArchive(deps, ids)
  // From here to the last stamp: no await.
  const snapshot = archiveSnapshotNow(g)
  // 335 r6 (R5-F4): a lead archived by hand is never the main lead (pick and tier keep): it stays archived and the next most
  // active lead is the one shown.
  const byHand = new Set(asleep.filter((p) => p.archiveReason === 'manual').map((p) => p.paneId))
  const plan = planArchiveTier(snapshot, { olderThanMs, paneIds: ids, tiered, byHand })
  let promoted = 0, released = 0
  const events: Array<Record<string, unknown>> = []
  // 645: the one path that hides a pane names each one it hid and what it was checked against (after the batch, bounded).
  const hidden: string[] = [], shown: string[] = []
  batchTabChanges(() => {
    // 335 r4 (founder: a main lead is never hidden): publish the pick on the leaves, so the map keeps it (and 331 reads it).
    tabStore.setMainLeads?.(new Set(mainLeads(snapshot, byHand).values()))
    for (const e of plan.promote) {
      if (!tabStore.setArchiveTier(e.paneId, deps.now())) continue
      promoted++
      events.push({ event: 'archive-tier', paneId: e.paneId, tabId: e.tabId, title: e.title, idleMs: e.idleMs, reasons: e.reasons, source: 'tier', rules: 'policy', passed: tierChecksPassed() })
      hidden.push(`${e.paneId} "${e.title}" (${Math.round(e.idleMs / 3_600_000)} h asleep)`)
    }
    for (const e of plan.release) {
      if (!tabStore.setArchiveTier(e.paneId, null)) continue
      released++
      events.push({ event: 'archive-tier-release', paneId: e.paneId, tabId: e.tabId, title: e.title, keeps: e.keeps.map((k) => k.code) })
      shown.push(`${e.paneId} "${e.title}" (${e.keeps.map((k) => k.code).join(', ')})`)
    }
  })
  // 508: one append for the whole pass (was one open/append/close per pane inside the synchronous block).
  appendArchiveEvents(events)
  if (promoted || released) logger.info(`[archive] archived tier: ${promoted} asleep over ${prefs.archiveTierHours} h moved to Archived, ${released} back out (kept now); ${plan.keeping.length} kept`)
  const few = (xs: string[]) => `${xs.slice(0, TIER_LOG_NAMES).join('; ')}${xs.length > TIER_LOG_NAMES ? `; +${xs.length - TIER_LOG_NAMES} more in archive.jsonl` : ''}`
  if (hidden.length) logger.info(`[archive] tier hid: ${few(hidden)}; each passed: ${tierChecksPassed().join(', ')}; every policy keep clear`)
  if (shown.length) logger.info(`[archive] tier showed again (still asleep): ${few(shown)}`)
  return { promoted, kept: plan.keeping.length, released }
}

/** Restore reconciliation is an inventory operation, never an execution request.
 * Dirty shared worktrees and unknown ledgers protect saved work; neither proves
 * that this particular agent should run. Persist the evidence on the archived
 * leaf so it remains discoverable through the archive inventory after restart.
 * Explicit human reveal / addressed work owns the separate, budgeted wake path. */
const RESTORE_LIVE_ONLY = new Set(['recent-activity', 'visible', 'focused-tab', 'last-used-in-project', 'live-state', 'human-input', 'recent-human-input', 'caller', 'not-resumable'])

export async function reconcileRestoreArchived(deps: ArchiveHostDeps = liveArchiveDeps): Promise<{ checked: number; woken: Array<{ paneId: string; keeps: KeepReason[] }> }> {
  const ids = tabStore.takeRestoreArchivedPaneIds()
  if (!ids.length) return { checked: 0, woken: [] }
  const g = await gatherArchive(deps, new Set(ids))
  const snap = archiveSnapshotNow(g)
  const ctx = evaluationContext(snap)
  for (const paneId of ids) {
    const pane = snap.gc.panes.find((p) => p.paneId === paneId && p.archived)
    if (!pane) continue
    const e = evaluateAgentForArchive(snap, { ...pane, archived: false }, { olderThanMs: 0 }, ctx)
    const keeps = e.keeps.filter((k) => !RESTORE_LIVE_ONLY.has(k.code))
    if (!keeps.length) continue
    tabStore.setArchivedRestoreReview(paneId, { at: deps.now(), keeps })
    logger.info(`[archive] restore-archived pane ${paneId} retained asleep for review: ${keeps.map((k) => k.code).join(', ')}`)
  }
  return { checked: ids.length, woken: [] }
}

let sweepTimer: ReturnType<typeof setInterval> | null = null
let startupTimer: ReturnType<typeof setTimeout> | null = null
let pressureTimer: ReturnType<typeof setTimeout> | null = null
/** A spawn failed or was refused since the last pressure pass. */
let pendingExhausted = false

export function startPaneArchiveGc(deps: ArchiveHostDeps = liveArchiveDeps): void {
  if (sweepTimer) return
  ptyManager.setPtyHoldingSummary?.(() => lastHolding)
  tabStore.setSuspensionArchiver?.((ids, opts) => archiveForSuspensionSweep(ids, opts, deps))
  tabStore.setIdleShadowPolicy?.((clocks, olderThanMs) => idleShadowPolicyKeeps(clocks, olderThanMs, deps))
  tabStore.setStalledReclaimer?.((want) => reclaimStalled(want, deps))
  registerToastActionPrefix(SWEEP_UNDO_ACTION, (action) => {
    const woke = undoSweep(action.slice(SWEEP_UNDO_ACTION.length))
    return woke > 0 ? { ok: true } : { ok: false, reason: 'those agents are already awake or gone' }
  })
  ptyManager.setPtyPressureListener?.((_usage, exhausted) => {
    if (exhausted) pendingExhausted = true
    if (pressureTimer) return
    pressureTimer = setTimeout(() => {
      pressureTimer = null
      const trigger = pendingExhausted ? 'exhausted' : 'pressure'
      pendingExhausted = false
      void runArchivePass(trigger, deps).catch((err) => logger.warn(`pressure pass failed: ${errText(err)}`))
    }, ARCHIVE_PRESSURE_DEBOUNCE_MS)
    pressureTimer.unref?.()
  })
  startupTimer = setTimeout(() => {
    startupTimer = null
    void reconcileRestoreArchived(deps)
      .catch((err) => logger.warn(`restore reconcile failed: ${errText(err)}`))
      .then(() => runArchivePass('startup', deps))
      .catch((err) => logger.warn(`startup pass failed: ${errText(err)}`))
      .then(() => runArchiveTierPass(deps))
      .catch((err) => logger.warn(`archive tier pass failed: ${errText(err)}`))
  }, ARCHIVE_STARTUP_DELAY_MS)
  startupTimer.unref?.()
  sweepTimer = setInterval(() => {
    void runArchivePass('timer', deps).catch((err) => logger.warn(`archive pass failed: ${errText(err)}`))
      .then(() => runArchiveTierPass(deps)).catch((err) => logger.warn(`archive tier pass failed: ${errText(err)}`))
  }, ARCHIVE_SWEEP_MS)
  sweepTimer.unref?.()
}

export function stopPaneArchiveGc(): void {
  if (sweepTimer) clearInterval(sweepTimer)
  if (startupTimer) clearTimeout(startupTimer)
  if (pressureTimer) clearTimeout(pressureTimer)
  sweepTimer = startupTimer = pressureTimer = null
  ptyManager.setPtyPressureListener?.(null)
  tabStore.setSuspensionArchiver?.(null)
  tabStore.setIdleShadowPolicy?.(null)
  tabStore.setStalledReclaimer?.(null)
}
