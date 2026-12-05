/**
 * Startup scheduler (startup-priority step 3): ONE queue in main that decides
 * what gets a terminal, a resume and a map hydration first after a cold start
 * or an install-restart, and how many at a time.
 *
 * Priority classes (the rule, step 2 of the brief):
 *   P0 active   — the pane the human was looking at: PTY + resume before anything else spawns
 *   P1 viewport — agents inside the Home viewport: needs-you → working → leads → idle
 *   P2 visible  — the other terminals of the active tab, then the rest of the active project
 *   P3 working  — agents that were working elsewhere (auto-continue reaches them early)
 *   P4 idle     — everything else that restores live or suspended
 *   P5 archived — archived-but-restorable metadata (nothing to spawn)
 * A pane the human clicks while loading jumps to the front (`focus`).
 * Background work (health, audits, scans, tails) waits for `whenSettled()`.
 *
 * Pure: the queue knows nothing about PTYs. The host (tab-store) gives it
 * tasks and a `run` per task, and tells it when a task settled.
 */
import { neverReached } from '../../shared/agent-interactions'

export type StartupClass = 0 | 1 | 2 | 3 | 4 | 5
export type ViewportRank = 'needs-you' | 'working' | 'lead' | 'idle'
export const VIEWPORT_RANK: Record<ViewportRank, number> = { 'needs-you': 0, working: 1, lead: 2, idle: 3 }

export interface StartupTask {
  id: string
  cls: StartupClass
  /** Within P1: the viewport order. Elsewhere: 0. */
  rank: number
  /** Tie-break inside a class and rank: newer human interaction first. */
  recency: number
  /** Which cap this task consumes while in flight. */
  kind: 'pty' | 'read' | 'none'
}

export interface StartupCaps {
  /** PTY spawns + resumes in flight (spawned, not yet settled). */
  pty: number
  /** Transcript / journal reads in flight. */
  read: number
}

export const STARTUP_CAPS: StartupCaps = { pty: 2, read: 4 }
/** Background work waits at least this long after the scheduler started, even when the queue drained sooner. */
export const STARTUP_BACKGROUND_MIN_MS = 5_000
/** …and never longer than this, whatever is still queued. */
export const STARTUP_BACKGROUND_MAX_MS = 30_000
/** A task that never reports settled frees its slot after this. */
export const STARTUP_SETTLE_TIMEOUT_MS = 8_000

export interface StartupEvent {
  at: number
  event: 'queued' | 'started' | 'settled' | 'promoted' | 'timeout' | 'drained' | 'background'
  id?: string
  cls?: StartupClass
  detail?: string
}

interface Queued extends StartupTask {
  run: () => void | Promise<void>
  startedAt?: number
  timer?: ReturnType<typeof setTimeout>
}

export class StartupScheduler {
  private queue: Queued[] = []
  private inFlight = new Map<string, Queued>()
  private used: StartupCaps = { pty: 0, read: 0 }
  private events: StartupEvent[] = []
  private settledWaiters: Array<() => void> = []
  private backgroundReleased = false
  private pumpTimer: ReturnType<typeof setTimeout> | null = null
  private readonly startedAt: number

  constructor(
    private caps: StartupCaps = STARTUP_CAPS,
    private now: () => number = Date.now,
    private settleTimeoutMs = STARTUP_SETTLE_TIMEOUT_MS,
  ) {
    this.startedAt = now()
  }

  /** Queue a task; it runs when its class is at the front and its cap has room. */
  add(task: StartupTask, run: () => void | Promise<void>): void {
    // A re-queue supersedes: a task still in flight is released, a queued one replaced.
    const flying = this.inFlight.get(task.id)
    if (flying) this.release(flying, 'settled')
    const i = this.queue.findIndex((q) => q.id === task.id)
    if (i >= 0) this.queue.splice(i, 1)
    this.queue.push({ ...task, run })
    this.log('queued', task)
    this.schedulePump()
  }

  /** Tasks added in one tick are ordered together: the pump runs after the
   *  current tick (a restore enqueues hundreds of panes in one loop). */
  private schedulePump(): void {
    if (this.pumpTimer) return
    this.pumpTimer = setTimeout(() => { this.pumpTimer = null; this.pump() }, 0)
    this.pumpTimer.unref?.()
  }

  /** Run the pump now (hosts after a batch; tests). */
  flush(): void {
    if (this.pumpTimer) { clearTimeout(this.pumpTimer); this.pumpTimer = null }
    this.pump()
  }

  /** The human clicked it: front of the queue, past the cap. */
  focus(id: string): boolean {
    const i = this.queue.findIndex((q) => q.id === id)
    if (i < 0) return this.inFlight.has(id)
    const [task] = this.queue.splice(i, 1)
    this.log('promoted', task)
    this.start(task, true)
    return true
  }

  /** The viewport changed: these panes are P1 in this order (others keep their class). */
  reprioritize(ranked: Array<{ id: string; rank: number }>): void {
    const rankOf = new Map(ranked.map((r) => [r.id, r.rank]))
    for (const q of this.queue) {
      const r = rankOf.get(q.id)
      if (r !== undefined && q.cls > 1) { q.cls = 1; q.rank = r }
    }
    this.schedulePump()
  }

  /** A started task is done (its resume painted, its read returned). Idempotent. */
  settle(id: string): boolean {
    const t = this.inFlight.get(id)
    if (!t) return false
    this.release(t, 'settled')
    return true
  }

  /** Ordered snapshot of what is still waiting. */
  pending(): StartupTask[] {
    return this.ordered().map(({ run: _r, startedAt: _s, timer: _t, ...task }) => task)
  }

  inFlightIds(): string[] { return [...this.inFlight.keys()] }
  usage(): StartupCaps { return { ...this.used } }
  timeline(): StartupEvent[] { return [...this.events] }

  /** True once every task of class ≤ `through` has started and settled. */
  drained(through: StartupClass = 3): boolean {
    return !this.queue.some((q) => q.cls <= through) && ![...this.inFlight.values()].some((q) => q.cls <= through)
  }

  /** Resolves when P0–P3 have drained and ≥ min ms passed, or at max ms. */
  whenSettled(minMs = STARTUP_BACKGROUND_MIN_MS, maxMs = STARTUP_BACKGROUND_MAX_MS): Promise<void> {
    if (this.backgroundReleased) return Promise.resolve()
    return new Promise((resolve) => {
      const done = () => { if (!this.backgroundReleased) { this.backgroundReleased = true; this.events.push({ at: this.now(), event: 'background' }) } resolve() }
      const elapsed = this.now() - this.startedAt
      const minTimer = setTimeout(() => { if (this.drained(3)) done(); else this.settledWaiters.push(done) }, Math.max(0, minMs - elapsed))
      minTimer.unref?.()
      const maxTimer = setTimeout(done, Math.max(0, maxMs - elapsed))
      maxTimer.unref?.()
    })
  }

  private ordered(): Queued[] {
    return [...this.queue].sort((a, b) => a.cls - b.cls || a.rank - b.rank || b.recency - a.recency)
  }

  private pumping = false
  private pumpAgain = false

  /** Never re-entrant: `start()` runs the task inline, and a task that settles
   *  synchronously (a shell, a suspended agent, a spawn failure) calls
   *  `settle → release → pump` from inside that run. A nested pump used to
   *  walk the live queue while the outer loop kept iterating its stale
   *  snapshot and started the same task twice (Priya, 15:13). Now the inner
   *  call only asks for another pass, and each pass re-reads the queue. */
  private pump(): void {
    if (this.pumping) { this.pumpAgain = true; return }
    this.pumping = true
    try {
      do {
        this.pumpAgain = false
        for (const task of this.ordered()) {
          if (!this.queue.includes(task)) continue
          if (task.kind !== 'none' && this.used[task.kind] >= this.caps[task.kind]) continue
          // Strict class order for the PTY cap: a P4 spawn never takes a slot a
          // queued P1 could use. Reads and cap-free tasks flow independently.
          if (task.kind === 'pty' && this.queue.some((q) => q.kind === 'pty' && q.cls < task.cls)) break
          this.queue.splice(this.queue.indexOf(task), 1)
          this.start(task, false)
        }
      } while (this.pumpAgain)
    } finally {
      this.pumping = false
    }
  }

  private start(task: Queued, promoted: boolean): void {
    task.startedAt = this.now()
    if (task.kind !== 'none') this.used[task.kind]++
    this.inFlight.set(task.id, task)
    this.log('started', task, promoted ? 'promoted' : undefined)
    task.timer = setTimeout(() => this.release(task, 'timeout'), this.settleTimeoutMs)
    task.timer.unref?.()
    try {
      const r = task.run()
      if (r && typeof (r as Promise<void>).then === 'function') (r as Promise<void>).catch(() => this.release(task, 'settled'))
    } catch {
      this.release(task, 'settled')
    }
    if (task.kind === 'none') this.release(task, 'settled')
  }

  private release(task: Queued, how: 'settled' | 'timeout'): void {
    if (!this.inFlight.delete(task.id)) return
    if (task.timer) clearTimeout(task.timer)
    if (task.kind !== 'none') this.used[task.kind] = Math.max(0, this.used[task.kind] - 1)
    this.log(how, task, task.startedAt !== undefined ? `${this.now() - task.startedAt}ms` : undefined)
    this.pump()
    if (this.drained(3)) {
      if (!this.events.some((e) => e.event === 'drained')) this.events.push({ at: this.now(), event: 'drained' })
      const waiters = this.settledWaiters.splice(0)
      for (const w of waiters) w()
    }
  }

  private log(event: StartupEvent['event'], task: StartupTask, detail?: string): void {
    this.events.push({ at: this.now(), event, id: task.id, cls: task.cls, detail })
  }
}

// ── Classification from persisted facts (nothing live exists at restore) ──

export interface RestorePaneFacts {
  paneId: string
  tabId: string
  projectId: string | null
  kind: 'claude' | 'codex' | 'antigravity' | 'shell' | 'ssh'
  /** The focused tab's active pane (session state → project → active tab → active pane). */
  isActivePane: boolean
  isActiveTab: boolean
  isActiveProject: boolean
  isLead: boolean
  /** Unanswered handoff / needs attention addressed to it (interactions store). */
  needsYou: boolean
  /** Last journal write, ms epoch; 0 = never. */
  lastOutputAt: number
  /** Tab's last human interaction, ms epoch; 0 = never. */
  lastInteractionAt: number
  /** Restores without a PTY (archived-kept or archived-at-restore). */
  archived: boolean
}

/** An agent that wrote output within this window before the quit was working. */
export const WORKING_WINDOW_MS = 10 * 60_000

export function viewportRank(f: Pick<RestorePaneFacts, 'needsYou' | 'isLead' | 'lastOutputAt'>, quitAt: number): ViewportRank {
  if (f.needsYou) return 'needs-you'
  if (f.lastOutputAt && quitAt - f.lastOutputAt <= WORKING_WINDOW_MS) return 'working'
  if (f.isLead) return 'lead'
  return 'idle'
}

export function classify(f: RestorePaneFacts, viewport: ReadonlySet<string>, quitAt: number): StartupTask {
  const base = { id: f.paneId, recency: f.lastInteractionAt, kind: (f.archived ? 'none' : 'pty') as StartupTask['kind'] }
  if (f.archived) return { ...base, cls: 5, rank: 0 }
  if (f.isActivePane) return { ...base, cls: 0, rank: 0 }
  if (viewport.has(f.paneId)) return { ...base, cls: 1, rank: VIEWPORT_RANK[viewportRank(f, quitAt)] }
  if (f.isActiveTab) return { ...base, cls: 2, rank: 0 }
  if (f.isActiveProject) return { ...base, cls: 2, rank: 1 }
  // Outside the viewport: what the human must answer, then what was working
  // (auto-continue reaches it early), then leads, then the rest.
  if (f.kind === 'claude' || f.kind === 'codex' || f.kind === 'antigravity') {
    const r = viewportRank(f, quitAt)
    if (r === 'needs-you') return { ...base, cls: 3, rank: 0 }
    if (r === 'working') return { ...base, cls: 3, rank: 1 }
  }
  return { ...base, cls: 4, rank: f.isLead ? 0 : 1 }
}

// ── Restore signals from persisted records (cheap: two small JSON stores) ──

export interface RestoreSignals {
  /** Panes with an open handoff addressed to them or an open graph node: never archived at restore, restored early. */
  needsYou: Set<string>
  /** Panes that own a running / awaiting-verify graph node, or coordinate an unfinished run. */
  graphOpen: Set<string>
  /** 265: panes owning a node in state `running` (a graph node mid-work, not merely pending). */
  graphRunning?: Set<string>
  /** 265: target pane → the panes that sent it an open delegation/review in the last DELEGATION_WINDOW_MS. */
  delegatedBy?: Map<string, string[]>
  /** 265 r3/r4: delegates whose done-check could not run (timeout, unreadable transcript) → why (see restore-working). */
  uncheckedDelegates?: Map<string, string>
  /** 265: the previous launch's stamp (restart-resume): panes `working`, panes with a turn cut, and when it last stamped. */
  /** 538: authoritative eligibility; an absent legacy census does not prove any pane live. */
  liveAtQuit?: Set<string>
  workingAtQuit?: Set<string>
  turnCut?: Set<string>
  /** 669 (rule 7): panes the live-agent budget held at quit (queued for a slot). They restore as waiters again, after the
   *  mid-work ones: the startup queue opens each, and the budget starts it as slots allow. Never asleep. */
  queuedAtQuit?: Set<string>
  quitAt?: number
}

/** 265 r2 (PM): an open delegation older than this is not evidence the agent was mid-work at quit. 24 h woke
 *  finished agents: Health on 30 Sep showed dozens of 10–13 h old delegations that were really done. */
export const DELEGATION_WINDOW_MS = 6 * 60 * 60_000

/** An unanswered handoff older than this is history, not a reason to wake a pane (same window as agent-gc). */
export const HANDOFF_WINDOW_MS = 3 * 24 * 60 * 60_000

export function restoreSignals(
  interactions: ReadonlyArray<{ id: string; at: number; kind: string; status: string; replyTo?: string; target: { paneId?: string }; source: { paneId?: string } }>,
  runs: ReadonlyArray<{ finished: boolean; nodes: ReadonlyArray<{ state: string; paneId?: string }> }>,
  now: number,
): RestoreSignals {
  const needsYou = new Set<string>()
  const graphOpen = new Set<string>()
  const graphRunning = new Set<string>()
  const delegatedBy = new Map<string, string[]>()
  const answered = new Set(interactions.filter((i) => i.replyTo).map((i) => i.replyTo!))
  for (const i of interactions) {
    if (i.kind === 'reply' || !i.target.paneId || answered.has(i.id)) continue
    if (neverReached(i.status) || now - i.at > HANDOFF_WINDOW_MS) continue
    needsYou.add(i.target.paneId)
    // r4 F5: only an actual delegation or review is an assignment; a status `message` is not.
    if ((i.kind === 'delegation' || i.kind === 'review') && i.source.paneId && i.source.paneId !== i.target.paneId && now - i.at <= DELEGATION_WINDOW_MS) {
      delegatedBy.set(i.target.paneId, [...(delegatedBy.get(i.target.paneId) ?? []), i.source.paneId])
    }
  }
  for (const r of runs) {
    if (r.finished) continue
    for (const n of r.nodes) {
      if (n.paneId && (n.state === 'running' || n.state === 'awaiting-verify' || n.state === 'pending')) graphOpen.add(n.paneId)
      if (n.paneId && n.state === 'running') graphRunning.add(n.paneId)
    }
  }
  return { needsYou, graphOpen, graphRunning, delegatedBy }
}

// ── The app's one scheduler ────────────────────────────────────────────────

let scheduler: StartupScheduler | null = null
export function startupScheduler(): StartupScheduler {
  return (scheduler ??= new StartupScheduler())
}
/** Tests: a fresh queue. */
export function __resetStartupScheduler(): void { scheduler = null }
/** Tests: run everything queued to completion, synchronously (settling each start). */
export function drainStartupScheduler(s: StartupScheduler = startupScheduler()): void {
  for (let guard = 0; guard < 10_000; guard++) {
    s.flush()
    const flying = s.inFlightIds()
    if (!flying.length && !s.pending().length) return
    for (const id of flying) s.settle(id)
  }
}
