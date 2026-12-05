import type { WhenIdleNotice } from './move-when-idle'

/**
 * The founder's notice for a dropped move-when-idle (158: six drops went
 * unseen; never a log line). Sticky, with Retry, beside the Accounts row.
 *
 * It is WORKSPACE's status, not the agent asking anything, so it carries no
 * agentNotice: one with an explicit-escalation request was routed as the
 * agent's own ask and shown as "<Agent> asks: The move to …" with "Open to
 * answer" (193).
 */
/** The key Retry (or the move landing) resolves the notice by. */
export function moveDroppedKey(paneId: string, toId: string): string {
  return `move-dropped:${paneId}:${toId}`
}

export function droppedMoveToast(n: Extract<WhenIdleNotice, { kind: 'dropped' }>) {
  return {
    attentionKey: moveDroppedKey(n.pane.paneId, n.toId),
    severity: 'warn' as const,
    title: `${n.pane.title} couldn't move: ${n.reason}`,
    detail: `The move to ${n.toLabel} was dropped. Retry queues it again for the next idle moment.`,
    ttlMs: 0,
    actions: [{ label: 'Retry when idle', action: `move-when-idle:retry:${n.pane.paneId}:${n.toId}`, accent: true }],
    source: { domainId: n.pane.projectId ?? undefined, tabId: n.pane.tabId ?? undefined },
  }
}

/** 720: a queued move's try failed after the agent was stopped; the move stays queued. */
export function retryingMoveToast(n: Extract<WhenIdleNotice, { kind: 'retrying' }>) {
  return {
    attentionKey: moveDroppedKey(n.pane.paneId, n.toId),
    severity: 'warn' as const,
    title: `${n.pane.title} couldn't move: ${n.reason}`,
    detail: `The move to ${n.toLabel} stays queued; Workspace tries again in ${n.retryMinutes} min.`,
    ttlMs: 0,
    source: { domainId: n.pane.projectId ?? undefined, tabId: n.pane.tabId ?? undefined },
  }
}

/**
 * 263: ONE notice per batch of moves (founder, 30 Sep: moving several agents
 * between accounts was "a spam of notifications": one toast per agent, and a
 * typed notice + inbox item in every agent). Per-agent detail lives in the log
 * and the account history (`recordMove`).
 *
 * - One outcome per agent: a newer outcome for a pane replaces any earlier
 *   one still buffered, whatever its kind or target (a drop followed by a
 *   successful retry announces only the move).
 * - An explicit BATCH ("Move all", "Retry all") keeps its identity through
 *   pending completion: members that move at once and members that move hours
 *   later at their idle boundary belong to the same summary. Nothing of a batch
 *   is shown until its queue loop is released; then one summary (attention key
 *   `move-batch:<id>`) is shown and UPDATED in place (`updateOnly`) as the rest
 *   complete. Failures are shown once each, grouped.
 * - Moves outside a batch (pane menu, an agent's API loop) group per target
 *   within GROUP_QUIET_MS of the last one, never held longer than GROUP_MAX_MS.
 *
 * Pure apart from the injected timers.
 */
export const GROUP_QUIET_MS = 2_000
export const GROUP_MAX_MS = 15_000

export type MoveEvent =
  /** `via: 'now'`: an immediate move (pane menu, API); `notice` is its cache note. Default: at the idle boundary. */
  | { kind: 'moved'; paneId: string; title: string; toId: string; toLabel: string; armed: boolean; requestedBy?: 'human' | 'agent'; via?: 'now' | 'when-idle'; notice?: string; batchId?: string }
  | { kind: 'expired'; paneId: string; title: string; toId: string; toLabel: string; waitingOn?: string; batchId?: string }
  | { kind: 'dropped'; paneId: string; title: string; toId: string; toLabel: string; reason: string; notice: MoveToast; batchId?: string }
  /** The human withdrew it: completes a batch member, never a toast. */
  | { kind: 'cancelled'; paneId: string; toId: string; batchId?: string }

export type MoveToast = {
  severity: 'info' | 'warn'
  title: string
  detail?: string
  ttlMs: number
  attentionKey?: string
  /** Update the toast already shown under `attentionKey` in place (no new toast). */
  updateOnly?: boolean
  actions?: Array<{ label: string; action: string; accent?: boolean }>
  source?: { domainId?: string; tabId?: string }
}

export interface AnnouncerDeps {
  toast(t: MoveToast): void
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(handle: unknown): void
  now(): number
}

type Moved = Extract<MoveEvent, { kind: 'moved' }>
type Expired = Extract<MoveEvent, { kind: 'expired' }>
type Dropped = Extract<MoveEvent, { kind: 'dropped' }>

function names(titles: string[]): string {
  const uniq = [...new Set(titles)]
  return uniq.length <= 3 ? uniq.join(', ') : `${uniq.slice(0, 3).join(', ')} and ${uniq.length - 3} more`
}
const agents = (n: number) => `${n} agent${n === 1 ? '' : 's'}`

/** The latest outcome per pane, in first-seen order. Pure. */
export function latestPerPane(events: MoveEvent[]): MoveEvent[] {
  const byPane = new Map<string, MoveEvent>()
  for (const e of events) { byPane.delete(e.paneId); byPane.set(e.paneId, e) }
  return [...byPane.values()]
}

function byTarget<T extends MoveEvent>(events: T[]): T[][] {
  const groups = new Map<string, T[]>()
  for (const e of events) groups.set(e.toId, [...(groups.get(e.toId) ?? []), e])
  return [...groups.values()]
}

function failureToasts(events: MoveEvent[]): MoveToast[] {
  const out: MoveToast[] = []
  for (const exp of byTarget(events.filter((e): e is Expired => e.kind === 'expired'))) {
    const first = exp[0]
    out.push(exp.length === 1
      ? { severity: 'warn', title: `${first.title} couldn't move: never idle in time`, detail: `The move to ${first.toLabel} waited ${first.waitingOn ? `on "${first.waitingOn}"` : 'for an idle boundary'} until it timed out. Queue it again, or move it by hand.`, ttlMs: 0 }
      : { severity: 'warn', title: `${agents(exp.length)} couldn't move to ${first.toLabel}: never idle in time`, detail: `${names(exp.map((e) => e.title))}. Queue them again, or move them by hand.`, ttlMs: 0 })
  }
  for (const drops of byTarget(events.filter((e): e is Dropped => e.kind === 'dropped'))) {
    if (drops.length === 1) { out.push(drops[0].notice); continue }
    const reasons = [...new Set(drops.map((d) => d.reason))]
    out.push({
      severity: 'warn',
      attentionKey: moveDroppedBatchKey(drops[0].toId),
      title: `${agents(drops.length)} couldn't move to ${drops[0].toLabel}`,
      detail: `${names(drops.map((d) => d.title))}: ${reasons.length === 1 ? reasons[0] : `${reasons.length} reasons, see Settings → Accounts`}. Retry queues them again for their next idle moment.`,
      ttlMs: 0,
      actions: [{ label: 'Retry all when idle', action: `${MOVE_RETRY_ALL_ACTION}${drops[0].toId}`, accent: true }],
    })
  }
  return out
}

function movedToast(moved: Moved[]): MoveToast {
  const rearm = moved.filter((m) => m.armed).length
  if (moved.length === 1) {
    const m = moved[0]
    return m.via === 'now'
      ? { severity: 'info', title: `${m.title} moved to ${m.toLabel}`, detail: m.notice, ttlMs: 10_000 }
      : { severity: 'info', title: `${m.title} moved to ${m.toLabel}`, detail: `At its idle boundary${m.requestedBy === 'agent' ? ', as it asked' : ''}. ${rearm ? 'Its background work stopped with the restart; it was asked to re-arm it.' : 'Nothing was typed into it.'}`, ttlMs: 12_000 }
  }
  return { severity: 'info', title: `Moved ${agents(moved.length)} to ${moved[0].toLabel}${rearm ? ` · ${rearm} will re-arm background work` : ''}`, detail: `${names(moved.map((m) => m.title))}. Each pane's history has the details.`, ttlMs: 12_000 }
}

/** The toasts for one flushed group of loose (non-batch) events. Pure. */
export function groupedMoveToasts(events: MoveEvent[]): MoveToast[] {
  const latest = latestPerPane(events)
  const moved = byTarget(latest.filter((e): e is Moved => e.kind === 'moved')).map(movedToast)
  return [...moved, ...failureToasts(latest)]
}

/** A batch's one summary: "Moved 7 of 10 agents to X · 3 waiting for their idle moment". Pure. */
export function batchSummary(batchId: string, outcomes: MoveEvent[], total: number, waiting: number): MoveToast | null {
  const moved = outcomes.filter((e): e is Moved => e.kind === 'moved')
  const failed = outcomes.filter((e) => e.kind === 'expired' || e.kind === 'dropped').length
  const label = moved[0]?.toLabel ?? outcomes.find((e): e is Dropped | Expired => e.kind !== 'moved' && e.kind !== 'cancelled')?.toLabel
  if (!label) return null
  const rearm = moved.filter((m) => m.armed).length
  const counted = moved.length === total ? agents(total) : `${moved.length} of ${agents(total)}`
  const parts = [`Moved ${counted} to ${label}`]
  if (waiting) parts.push(`${waiting} waiting for their idle moment`)
  if (failed) parts.push(`${failed} couldn't move`)
  if (rearm) parts.push(`${rearm} will re-arm background work`)
  return {
    severity: 'info',
    attentionKey: moveBatchKey(batchId),
    title: parts.join(' · '),
    detail: moved.length ? `${names(moved.map((m) => m.title))}. Each pane's history has the details.` : 'None has moved yet.',
    ttlMs: 12_000,
  }
}

/** The key "Retry all" resolves a grouped dropped-moves notice by. */
export function moveDroppedBatchKey(toId: string): string {
  return `move-dropped-batch:${toId}`
}
/** The key a batch's one summary is shown and updated under. */
export function moveBatchKey(batchId: string): string {
  return `move-batch:${batchId}`
}
export const MOVE_RETRY_ALL_ACTION = 'move-when-idle:retry-all:'

interface Batch {
  id: string
  members: Set<string>
  outcomes: Map<string, MoveEvent>
  released: boolean
  summaryShown: boolean
  /** The last summary text shown, so an unchanged summary is never re-sent. */
  lastSummary: string | null
  failuresShown: Set<string>
  /** Failures that arrived after release, grouped over GROUP_QUIET_MS (or until the batch completes). */
  failTimer: unknown
}

export interface BatchHandle {
  readonly id: string
  /** This pane's move belongs to the batch (call before queueing it). */
  member(paneId: string): void
  /** It never joined after all (its queue call failed before any attempt), or it left (re-queued elsewhere).
   *  A member whose attempt already produced an outcome (a failed move) stays: that failure is announced. */
  leave(paneId: string): void
  /** The queue loop is done: show the summary (and keep updating it until every member has an outcome). */
  release(): void
}

export class MoveAnnouncer {
  private loose: MoveEvent[] = []
  private timer: unknown = null
  private firstAt: number | null = null
  private readonly batches = new Map<string, Batch>()
  private pendingSource: (() => Array<{ paneId: string; batchId?: string }>) | null = null

  constructor(private readonly deps: AnnouncerDeps) {}

  /** Where the live pending moves are read at a batch's release: a member that moved silently
   *  (asleep, never started: 193/254) or never stayed queued is not "waiting". */
  setPendingSource(fn: () => Array<{ paneId: string; batchId?: string }>): void { this.pendingSource = fn }

  openBatch(id: string): BatchHandle {
    const b: Batch = { id, members: new Set(), outcomes: new Map(), released: false, summaryShown: false, lastSummary: null, failuresShown: new Set(), failTimer: null }
    this.batches.set(id, b)
    return {
      id,
      member: (paneId) => { b.members.add(paneId) },
      leave: (paneId) => {
        if (b.outcomes.has(paneId)) return
        b.members.delete(paneId)
        this.progress(b)
      },
      release: () => {
        if (b.released) return
        b.released = true
        if (this.pendingSource) this.settle(this.pendingSource())
        else this.progress(b)
        // What failed during the queue loop is shown now, with the summary.
        if (this.batches.has(b.id)) this.flushFailures(b)
      },
    }
  }

  /** Is this batch still collecting (tests, diagnostics)? */
  isOpen(id: string): boolean { return this.batches.has(id) }

  add(e: MoveEvent): void {
    // One outcome per agent: whatever was buffered for this pane is superseded — in the loose buffer AND in any
    // other batch still holding an unannounced failure for it (a retry that lands must not resurrect the drop).
    this.loose = this.loose.filter((x) => x.paneId !== e.paneId)
    for (const other of [...this.batches.values()]) {
      if (other.id === e.batchId) continue
      const prev = other.outcomes.get(e.paneId)
      if (!prev || (prev.kind !== 'dropped' && prev.kind !== 'expired') || other.failuresShown.has(e.paneId)) continue
      // Resolved elsewhere before it was shown: it is no longer this batch's member at all.
      other.outcomes.delete(e.paneId)
      other.members.delete(e.paneId)
      this.progress(other)
    }
    const b = e.batchId ? this.batches.get(e.batchId) : undefined
    if (b && b.members.has(e.paneId)) {
      b.outcomes.set(e.paneId, e)
      this.progress(b)
      return
    }
    if (e.kind === 'cancelled') return
    this.loose.push(e)
    if (this.firstAt === null) this.firstAt = this.deps.now()
    this.schedule()
  }

  /**
   * The pending list changed: a released batch's member that is no longer
   * pending under this batch (re-queued elsewhere, its pane closed) and has no
   * outcome has left it, so the batch can complete.
   */
  settle(pending: Array<{ paneId: string; batchId?: string }>): void {
    const pendingIn = new Map(pending.map((p) => [p.paneId, p.batchId]))
    for (const b of [...this.batches.values()]) {
      if (!b.released) continue
      for (const paneId of [...b.members]) {
        if (!b.outcomes.has(paneId) && pendingIn.get(paneId) !== b.id) b.members.delete(paneId)
      }
      this.progress(b)
    }
  }

  /** Emit the loose (non-batch) buffer now. Batches are never flushed early. */
  flush(): void {
    if (this.timer !== null) { this.deps.clearTimer(this.timer); this.timer = null }
    const events = this.loose
    this.loose = []
    this.firstAt = null
    for (const t of groupedMoveToasts(events)) this.deps.toast(t)
  }

  private progress(b: Batch): void {
    if (!b.released) return
    const outcomes = [...b.outcomes.values()]
    const waiting = [...b.members].filter((p) => !b.outcomes.has(p)).length
    const total = b.members.size
    const moved = outcomes.filter((e): e is Moved => e.kind === 'moved')
    const done = waiting === 0
    // The summary appears once something has moved, and is then updated in place, only when it changed.
    if (moved.length > 0 || b.summaryShown) {
      const single = total === 1 && moved.length === 1
      const summary = single && !b.summaryShown ? movedToast(moved) : batchSummary(b.id, outcomes, total, waiting)
      if (summary && summary.title !== b.lastSummary) {
        this.deps.toast(b.summaryShown ? { ...summary, updateOnly: true } : summary)
        b.summaryShown = true
        b.lastSummary = summary.title
      }
    }
    if (done) {
      this.flushFailures(b)
      this.batches.delete(b.id)
    } else if (outcomes.some((e) => (e.kind === 'dropped' || e.kind === 'expired') && !b.failuresShown.has(e.paneId))) {
      if (b.failTimer !== null) this.deps.clearTimer(b.failTimer)
      b.failTimer = this.deps.setTimer(() => { b.failTimer = null; this.flushFailures(b) }, GROUP_QUIET_MS)
    }
  }

  /** Failures of a batch not shown yet, grouped; each shown once. */
  private flushFailures(b: Batch): void {
    if (b.failTimer !== null) { this.deps.clearTimer(b.failTimer); b.failTimer = null }
    const fresh = [...b.outcomes.values()].filter((e) => (e.kind === 'dropped' || e.kind === 'expired') && !b.failuresShown.has(e.paneId))
    if (!fresh.length) return
    for (const f of fresh) b.failuresShown.add(f.paneId)
    for (const t of failureToasts(fresh)) this.deps.toast(t)
  }

  private schedule(): void {
    if (!this.loose.length) return
    if (this.timer !== null) this.deps.clearTimer(this.timer)
    const held = this.firstAt === null ? 0 : this.deps.now() - this.firstAt
    this.timer = this.deps.setTimer(() => { this.timer = null; this.flush() }, Math.max(0, Math.min(GROUP_QUIET_MS, GROUP_MAX_MS - held)))
  }
}
