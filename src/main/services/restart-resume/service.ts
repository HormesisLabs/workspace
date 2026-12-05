/**
 * Restart-resume (D38, D44): after a restart, find what the restart cut off,
 * recover graph runs on its own, and offer (or, when opted in, perform)
 * Continue for the rest.
 *
 * Detection is evidence, never terminal bytes: a pane is Interrupted when its
 * transcript ends mid-turn before the restart boundary (transcript-tail.ts), or
 * when a graph node was briefed before the restart and has not reported since
 * (graph.resume's own needs). One full scan shortly after boot, then a refresh
 * of the marked panes only; a mark clears once the pane works, its transcript
 * moves on, or it goes away.
 *
 * Continue is draft-safe by construction: "continue" goes through the pane's
 * draft inbox (WS-027, founder.143) — typed at once into an untouched
 * composer, through the readiness gate with the last-moment key guard;
 * otherwise it PARKS in the inbox, the pane shows its "message waiting" chip,
 * and the human delivers it (or the agent's next hook takes it). Nothing is
 * ever typed onto a draft. It never spawns, re-briefs from scratch, or types
 * into a working pane. Graph nodes continue through graph.resume (same inbox).
 */
import { HEARTBEAT_MS, type ActiveTurn } from './launch-generation'
import type { AgentPaneState } from '../../../shared/agent-busy'
import type { ContinueResult, InterruptedAgent, InterruptedContinue, InterruptedReport } from '../../../shared/restart-resume'
import { classifyClaudeTail, classifyCodexTail, cutByRestart, type TailVerdict } from './transcript-tail'

/** Let the boot restore, the run history and the reprints settle first. */
export const BOOT_SCAN_DELAY_MS = 30_000
export const REFRESH_INTERVAL_MS = 60_000
/** A turn cut this long ago is history, not a card. */
export const INTERRUPTED_HORIZON_MS = 24 * 60 * 60_000
/** Automatic input is deliberately stricter than the manual Health overlay. */
export const AUTO_CONTINUE_MAX_AGE_MS = 15 * 60_000
/** Transcript read windows: the small one covers nearly every tail. */
export const TAIL_WINDOWS = [64 * 1024, 1024 * 1024]
/** The bare word older callers matched on; the line typed now is `continueText` (154). */
export const CONTINUE_TEXT = 'continue'
/** Auto-continue after a restart (154): starts at least this far apart, so a
 *  20-agent restart does not spike the host or the quota. */
export const CONTINUE_STAGGER_MS = 5_000

/** What Continue types (154): the agent learns why it is being nudged and where
 *  it stood, in one line of at most ~40 tokens. `lastTool` is clipped. */
export function continueText(bootAt: number, lastTool?: string | null): string {
  const d = new Date(bootAt)
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const tool = (lastTool ?? '').replace(/[^\w.:-]/g, '').slice(0, 32)
  return `Workspace restarted at ${hhmm} while you were mid-turn; continue where you left off${tool ? ` (last tool: ${tool})` : ''}.`
}
/** How long Continue waits for the inbox to type after it decided to deliver.
 *  A ready pane takes well under a second; a pane still booting parks in the
 *  readiness gate for up to a minute, and a key press during that wait makes
 *  the inbox re-park the item with `delivery` left pending (review F5) — so
 *  past this bound the item is reported `queued`, the inbox owns it, and its
 *  landing is observed in the background. */
export const CONTINUE_DELIVERY_BOUND_MS = 3_000
/** Continue all: panes continued at once. Each is bounded, so this only caps
 *  how many readiness waits run together. */
export const CONTINUE_ALL_PARALLEL = 4

export interface RestorePane {
  paneId: string
  sessionId: string
  tabId: string
  projectId: string | null
  group: string | null
  kind: 'claude' | 'codex'
  title: string
  conversationId: string | null
  /** Archived at THIS boot's restore (no PTY; Continue wakes it). */
  archived: boolean
  /** Bound to a perma agent (founder.144, `leaf.permaAgentId`). Its
   *  supervisor owns a scheduled or on-demand agent's turns (a cut turn is
   *  followed by the next cron or run-now turn, never by a bare "continue");
   *  an always-on agent gets nothing typed by the supervisor at boot, so
   *  restart-resume stays the one side that may continue it, once. `unknown`
   *  when the definition cannot be read: treated as the supervisor's. */
  perma?: { id: string; lifecycle: 'always-on' | 'scheduled' | 'on-demand' | 'unknown' }
}

export interface PaneFacts {
  state: AgentPaneState
  /** The composer is touched (WS-027): a real key press since Workspace last
   *  knew it clean. Reported on the card; the inbox enforces it. */
  draft: boolean
}

/** What the draft inbox said about one submit. */
export interface SubmitOutcome {
  /** Whether it had to wait for the human (known at once). */
  decided: Promise<{ parked: boolean; reason?: string }>
  /** Settles when typed (or never can be) — the real inbox leaves it pending
   *  after a key press re-parks the item, so it is only ever raced. */
  delivery: Promise<{ confirmation?: 'confirmed' | 'unconfirmed'; detail?: string; typed: boolean; submitted: boolean; heldForHuman?: boolean; interruptedByHuman?: boolean; leftInComposer?: boolean; withdrawn?: boolean }>
}

export interface RestoreRunSummary {
  runId: string
  graph: string
  projectId: string | null
  scheduled: boolean
  interrupted: boolean
  finished: boolean
}

export interface RestoreResumeNeed {
  /** Last delivered turn in the runner, never recovery/scan time. */
  lastTurnAt?: number
  node: string
  paneId?: string
  sessionId?: string
  reason: string
  undelivered?: boolean
  rebrief?: boolean
  blocked?: string
  /** Its resume message is in the pane's inbox (typed once the agent reads
   *  input, or held behind the chip): nothing to do but wait. */
  queued?: boolean
}

export interface RestartResumeDeps {
  bootAt(): number
  /** Durable launch immediately preceding this one; unknown means manual only. */
  /** 538: automatic resume may only wake panes recorded live at the previous boundary. */
  previousPaneWasLive?(paneId: string): boolean
  previousLaunchAt?(): number | null
  previousLastAliveAt?(): number | null
  previousActiveTurns?(): readonly ActiveTurn[]
  now?: () => number
  prefs(): { autoContinueInterrupted: boolean; autoResumeScheduledGraphNodes: boolean }
  listPanes(): RestorePane[]
  /** Null when the pane has no live session (archived, gone). */
  paneFacts(sessionId: string): PaneFacts | null
  /** Bounded tail of the pane's transcript; null when there is none. */
  readTail(pane: RestorePane, bytes: number): Promise<{ lines: string[]; omitted: boolean; mtime: number } | null>
  /** Submit through the pane's draft inbox (readiness gate + draft rule).
   *  `stillWanted` is asked right before it is typed or handed to a hook. */
  submit(sessionId: string, text: string, meta?: { stillWanted?: () => boolean }): SubmitOutcome
  /** When the agent last showed a turn of its own (hook Stop / PostToolUse, Codex
   *  lifecycle). A "continue" queued before that is stale: withdrawn (154). */
  turnSeenAt?(sessionId: string): number | undefined
  /** Once per auto pass, only when something could not be continued (154). */
  notifyRefused?(refused: Array<{ title: string; detail: string }>): void
  /** Test seam: spacing between auto/Continue-all starts. Default CONTINUE_STAGGER_MS. */
  staggerMs?: number
  /** Agent-originated input for the session that is pending or in flight —
   *  EVERY source (a coordinator's queueInput, a perma catch-up prompt, a
   *  graph brief), including an item waiting in the readiness gate. `own`
   *  counts restart-resume's own "continue". While anything is there, that
   *  message takes the turn: Continue never adds a second one (founder.145 C1). */
  pendingInput(sessionId: string): { own: number; other: number }
  graph: {
    listRuns(): RestoreRunSummary[]
    recover(runId: string): Promise<{ ok: boolean; error?: string; blocked?: string[]; resumed?: string[] }>
    resumeNeeds(runId: string): Promise<{ ok: boolean; needs: RestoreResumeNeed[]; error?: string }>
    /** Bounded like Continue: `queued` nodes are in their pane's inbox. */
    resume(runId: string, nodes: string[], stillWanted?: () => boolean): Promise<{ ok: boolean; resumed: string[]; queued?: string[]; needs: RestoreResumeNeed[]; error?: string }>
    /** A recovered run with nothing to continue: mark it interrupted (durably)
     *  if nothing else will drive it. The reason, or null when it is alive. */
    orphan?(runId: string): string | null
  }
  publish(report: InterruptedReport): void
  log?(line: string): void
}

/** A perma-bound pane whose next turn the supervisor delivers (scheduled cron
 *  or catch-up turn, on-demand run-now); an unreadable definition counts too.
 *  Always-on agents get nothing typed by the supervisor at boot, so they stay
 *  restart-resume's. */
function supervisorOwned(pane: RestorePane): boolean {
  return !!pane.perma && pane.perma.lifecycle !== 'always-on'
}

const QUEUED_DETAIL = 'in the pane\'s inbox: typed once the agent is reading input, or held behind the pane\'s chip if you type first'

interface Mark extends InterruptedAgent {
  toolInFlight?: boolean
  /** Transcript mtime at detection; a change triggers a re-read. */
  mtime: number | null
  /** The last tool before the cut (transcript marks), for the Continue line. */
  lastTool?: string
}

export class RestartResumeService {
  private marks = new Map<string, Mark>()
  private runs: InterruptedReport['runs'] = []
  private scannedAt: number | null = null
  private bootTimer: ReturnType<typeof setTimeout> | null = null
  private refreshTimer: ReturnType<typeof setInterval> | null = null
  private inflight: Promise<void> | null = null
  /** Panes auto-continued this boot: once per pane per boot. */
  private autoContinued = new Set<string>()
  private autoPassTaken = false
  private stopped = false
  private continuing = new Set<string>()
  /** Panes an auto pass will continue or is continuing (the chip's "↻ N continuing"). */
  private autoPending = new Set<string>()
  /** Stagger gate: at most CONTINUE_ALL_PARALLEL in flight, starts CONTINUE_STAGGER_MS apart. */
  private inFlight = 0
  private slotWaiters: Array<() => void> = []
  private startChain: Promise<void> = Promise.resolve()

  constructor(private d: RestartResumeDeps) {}

  private now(): number { return this.d.now?.() ?? Date.now() }
  private log(line: string): void { this.d.log?.(`[restart-resume] ${line}`) }

  start(bootDelayMs = BOOT_SCAN_DELAY_MS, refreshMs = REFRESH_INTERVAL_MS): void {
    if (this.bootTimer || this.refreshTimer) return
    this.stopped = false
    this.bootTimer = setTimeout(() => { this.bootTimer = null; void this.boot().catch((err) => this.log(`boot scan failed: ${err}`)) }, bootDelayMs)
    this.bootTimer.unref?.()
    this.refreshTimer = setInterval(() => { void this.refresh().catch((err) => this.log(`refresh failed: ${err}`)) }, refreshMs)
    this.refreshTimer.unref?.()
  }

  stop(): void {
    this.stopped = true
    if (this.bootTimer) clearTimeout(this.bootTimer)
    if (this.refreshTimer) clearInterval(this.refreshTimer)
    this.bootTimer = this.refreshTimer = null
  }

  report(): InterruptedReport {
    const continuing = new Set(this.autoPending)
    for (const m of this.marks.values()) if (m.continue?.status === 'queued') continuing.add(m.paneId)
    return { bootAt: this.d.bootAt(), scannedAt: this.scannedAt, agents: this.list(), runs: this.runs, continuing: [...continuing].filter((id) => this.marks.has(id)) }
  }

  list(): InterruptedAgent[] {
    return [...this.marks.values()].map(({ mtime: _m, lastTool: _t, toolInFlight: _f, ...a }) => a).sort((a, b) => (a.cutAt ?? a.detectedAt) - (b.cutAt ?? b.detectedAt))
  }

  /** The boot scan: graph runs first (they own their panes), then every other
   *  restored agent's transcript. Shared with callers that ask for a rescan. */
  boot(): Promise<void> {
    return (this.inflight ??= this.scan().finally(() => { this.inflight = null }))
  }

  private async scan(): Promise<void> {
    // Consume the pass BEFORE awaiting any evidence, including an empty or
    // failed scan. A later rescan is for manual Health, never new auto input.
    const autoPass = !this.autoPassTaken
    this.autoPassTaken = true
    const bootAt = this.d.bootAt()
    const now = this.now()
    const prefs = this.d.prefs()
    const graphPanes = new Set<string>()

    // ── Graph runs: recover (session remap) on our own; resume scheduled ones ──
    const runs: InterruptedReport['runs'] = []
    for (const run of this.d.graph.listRuns()) {
      if (run.finished) continue
      const entry: InterruptedReport['runs'][number] = { runId: run.runId, graph: run.graph, scheduled: run.scheduled, recovered: !run.interrupted, resumed: [] }
      const restoredInterrupted = run.interrupted
      if (run.interrupted) {
        // Recovery remaps sessions and un-pauses scheduling; its own resume is
        // held back here so the policy below decides who gets a turn.
        try {
          const r = await this.d.graph.recover(run.runId)
          if (r.ok) entry.recovered = true
          else { entry.error = r.error; entry.blocked = r.blocked?.join('; ') }
        } catch (err) {
          entry.error = err instanceof Error ? err.message : String(err)
        }
        this.log(`run ${run.runId} (${run.graph}): ${entry.recovered ? 'recovered' : `not recovered: ${entry.error ?? entry.blocked}`}`)
      }
      if (entry.recovered) {
        let needs: RestoreResumeNeed[] = []
        try { needs = (await this.d.graph.resumeNeeds(run.runId)).needs } catch (err) { entry.error = err instanceof Error ? err.message : String(err) }
        // Only the restart's own cut-offs: an undelivered turn or an unstarted
        // brief is graph.resume's business, restart or not.
        const cut = needs.filter((n) => !n.undelivered && !n.rebrief && n.paneId)
        // Every node graph.resume knows about belongs to its run — resumed a
        // moment ago, undelivered, or awaiting a re-brief — so the transcript
        // loop below never marks its pane (review F1: a pane resumed at boot
        // still read as cut until Claude appended the prompt, and with
        // auto-continue on it got a bare "continue" on top of the resume).
        for (const n of needs) if (n.paneId) graphPanes.add(n.paneId)
        // 154: every cut node is marked; the auto pass below resumes the ones the
        // policy allows through the same stagger as the panes (never all at once).
        for (const n of cut) {
          const pane = this.d.listPanes().find((p) => p.paneId === n.paneId)
          if (!pane) continue
          const held = n.queued
            ? { at: now, status: 'queued' as const, detail: n.blocked ?? QUEUED_DETAIL, via: 'auto' as const }
            : n.blocked ? { at: now, status: 'parked' as const, detail: n.blocked, via: 'auto' as const } : undefined
          this.marks.set(pane.paneId, {
            ...this.baseMark(pane, now), source: 'graph', cutAt: n.lastTurnAt ?? null, mtime: null,
            reason: n.reason,
            run: { runId: run.runId, nodeId: n.node, graph: run.graph, scheduled: run.scheduled },
            ...(held ? { continue: held } : {}),
          })
        }
        // Recovery un-pauses every interrupted run. One with no node to
        // continue would then read "in flight" forever (quit dialog, schedule
        // slot): hand it back to interrupted instead.
        if (restoredInterrupted && !cut.some((n) => !!n.paneId && this.marks.get(n.paneId)?.run?.runId === run.runId)) {
          try {
            const orphaned = this.d.graph.orphan?.(run.runId)
            if (orphaned) { entry.recovered = false; entry.blocked = orphaned }
          } catch (err) { this.log(`run ${run.runId}: orphan check failed: ${err}`) }
        }
      }
      runs.push(entry)
    }
    this.runs = runs

    // ── Every other restored agent: its transcript ──
    for (const pane of this.d.listPanes()) {
      if (graphPanes.has(pane.paneId) || this.marks.has(pane.paneId)) continue
      if (supervisorOwned(pane)) continue // its perma supervisor delivers its next turn
      const facts = pane.archived ? null : this.d.paneFacts(pane.sessionId)
      if (facts?.state === 'working') { this.log(`pane ${pane.paneId}: skipped: working`); continue }
      const v = await this.verdict(pane)
      if (!v) { this.log(`pane ${pane.paneId}: skipped: no interruption evidence`); continue }
      const mark: Mark = { ...this.baseMark(pane, now), source: 'transcript', cutAt: v.verdict.lastAt, reason: v.verdict.reason, mtime: v.mtime, toolInFlight: v.verdict.toolInFlight, ...(v.verdict.lastTool ? { lastTool: v.verdict.lastTool } : {}) }
      // A long shutdown must not erase genuinely interrupted work just because
      // the manual overlay's 24-hour lookback elapsed while the machine was off.
      if (!cutByRestart(v.verdict, bootAt, now, INTERRUPTED_HORIZON_MS) && !(v.verdict.cut && this.autoSkip(mark) === null)) { this.log(`pane ${pane.paneId}: skipped: no interruption evidence`); continue }
      this.marks.set(pane.paneId, mark)
    }
    // 154: who continues on their own — every interrupted pane and graph node
    // when auto-continue is on (the default), scheduled runs' nodes when only
    // that setting is. Held marks (queued / blocked) are the inbox's already.
    const targets = [...this.marks.values()]
      .filter((m) => {
        const skipped = !autoPass || this.autoContinued.has(m.paneId) ? 'consumed' : this.autoSkip(m)
        if (skipped) { this.log(`pane ${m.paneId}: skipped: ${skipped}`); return false }
        if (m.continue) { this.log(`pane ${m.paneId}: skipped: held`); return false }
        return true
      })
      .filter((m) => {
        const enabled = prefs.autoContinueInterrupted || (!!m.run?.scheduled && prefs.autoResumeScheduledGraphNodes)
        if (!enabled) this.log(`pane ${m.paneId}: skipped: disabled`)
        return enabled
      })
      .map((m) => m.paneId)
    for (const paneId of targets) { this.autoContinued.add(paneId); this.autoPending.add(paneId) }
    this.scannedAt = this.now()
    this.log(`scan: ${this.marks.size} interrupted (${graphPanes.size} graph nodes), ${runs.length} run(s) looked at; auto-continuing ${targets.length}`)
    this.publish()

    if (targets.length) {
      const results = await this.continueMany(targets, 'auto')
      // Refusals that left the pane interrupted (not "already working" / "moved on") need the human: one notice.
      const refused = results.filter((r) => r.status === 'refused' && this.marks.has(r.paneId))
      if (refused.length) {
        try { this.d.notifyRefused?.(refused.map((r) => ({ title: this.marks.get(r.paneId)!.title, detail: r.detail }))) } catch (err) { this.log(`notify failed: ${err}`) }
      }
    }
  }

  /** Transcript/runner event time, not mtime, restore time or detection time.
   * Advancing the durable launch boundary consumes even panes we never saw. */
  private autoSkip(mark: Mark): 'consumed' | 'stale' | null {
    if (this.d.previousPaneWasLive && !this.d.previousPaneWasLive(mark.paneId)) return 'consumed'
    const previous = this.d.previousLaunchAt?.()
    const boot = this.d.bootAt()
    if (previous == null || !Number.isFinite(previous) || previous <= 0 || previous >= boot) return 'consumed'
    if (mark.cutAt != null && mark.cutAt < previous) return 'consumed'
    const lastAlive = this.d.previousLastAliveAt?.()
    if (lastAlive == null || !Number.isFinite(lastAlive) || lastAlive < previous || lastAlive > boot) return 'consumed'
    if (this.stopped || mark.cutAt == null || !Number.isFinite(mark.cutAt) || mark.cutAt >= boot
      || this.now() < boot || mark.cutAt > lastAlive + HEARTBEAT_MS) return 'stale'
    if (lastAlive - mark.cutAt > AUTO_CONTINUE_MAX_AGE_MS) {
      const active = this.d.previousActiveTurns?.().some(t => t.paneId === mark.paneId && t.conversationId === mark.conversationId && t.cutAt === mark.cutAt
        && (mark.run ? t.kind === 'graph' && t.runId === mark.run.runId && t.nodeId === mark.run.nodeId
          : t.kind === 'tool' && mark.toolInFlight === true))
      if (!active) return 'stale'
    }
    return null
  }

  private autoStillWanted(mark: Mark): boolean {
    const skipped = this.autoSkip(mark)
    if (skipped) this.log(`pane ${mark.paneId}: skipped: ${skipped}`)
    return skipped === null
  }

  private baseMark(pane: RestorePane, now: number): Omit<Mark, 'source' | 'cutAt' | 'reason' | 'mtime'> {
    return {
      paneId: pane.paneId, sessionId: pane.sessionId, tabId: pane.tabId, projectId: pane.projectId, group: pane.group,
      kind: pane.kind, title: pane.title, conversationId: pane.conversationId, detectedAt: now,
      ...(pane.archived ? { archived: true } : {}),
    }
  }

  private async verdict(pane: RestorePane): Promise<{ verdict: TailVerdict; mtime: number } | null> {
    if (!pane.conversationId) return null
    const classify = pane.kind === 'codex' ? classifyCodexTail : classifyClaudeTail
    let last: { verdict: TailVerdict; mtime: number } | null = null
    for (const bytes of TAIL_WINDOWS) {
      const tail = await this.d.readTail(pane, bytes).catch(() => null)
      if (!tail) return null
      const verdict = classify(tail.lines)
      last = { verdict, mtime: tail.mtime }
      // A window with a verdict, or the whole file: done. Only an empty window
      // (no conversation record in it) is worth widening.
      if (verdict.lastAt != null || !tail.omitted) break
    }
    return last
  }

  /** Re-check the marked panes only: cleared once the pane works, its
   *  transcript moves past the cut, or it goes away. Never marks anew. */
  async refresh(): Promise<void> {
    if (this.scannedAt == null || this.marks.size === 0) return
    const bootAt = this.d.bootAt()
    const now = this.now()
    const panes = new Map(this.d.listPanes().map((p) => [p.paneId, p]))
    let changed = false
    for (const [paneId, mark] of [...this.marks]) {
      const pane = panes.get(paneId)
      const drop = (why: string) => { this.marks.delete(paneId); changed = true; this.log(`${mark.title}: cleared (${why})`) }
      if (!pane) { drop('pane gone'); continue }
      if (pane.sessionId !== mark.sessionId) { mark.sessionId = pane.sessionId; mark.archived = pane.archived || undefined; changed = true }
      const facts = pane.archived ? null : this.d.paneFacts(pane.sessionId)
      if (facts?.state === 'working') { drop('working'); continue }
      if (mark.run) {
        try {
          const r = await this.d.graph.resumeNeeds(mark.run.runId)
          const need = r.ok ? r.needs.find((n) => n.node === mark.run!.nodeId && !n.undelivered && !n.rebrief) : undefined
          if (r.ok && !need) { drop('node resumed'); continue }
          // The inbox took it (queued) or let it go (back to a plain need).
          const status = need?.queued ? 'queued' : need?.blocked ? 'parked' : undefined
          if (status && mark.continue?.status !== status) { mark.continue = { at: now, status, detail: need!.blocked ?? QUEUED_DETAIL, via: 'auto' }; changed = true }
          else if (!status && mark.continue?.via === 'auto') { mark.continue = undefined; changed = true }
        } catch { /* keep the mark; the next refresh looks again */ }
        continue
      }
      const v = await this.verdict(pane)
      if (!v) { drop('transcript gone'); continue }
      if (v.mtime === mark.mtime) continue
      if (!cutByRestart(v.verdict, bootAt, now, INTERRUPTED_HORIZON_MS) && !(v.verdict.cut && this.autoSkip({ ...mark, cutAt: v.verdict.lastAt, toolInFlight: v.verdict.toolInFlight }) === null)) { drop(v.verdict.lastAt != null && v.verdict.lastAt >= bootAt ? 'turn continued' : v.verdict.reason); continue }
      mark.mtime = v.mtime; mark.cutAt = v.verdict.lastAt; mark.toolInFlight = v.verdict.toolInFlight; mark.reason = v.verdict.reason; changed = true
    }
    if (changed) this.publish()
  }

  /**
   * Continue one interrupted pane. Draft-safe: typed only into an untouched
   * composer, never into a working pane, never twice. Graph nodes go through
   * graph.resume so the run keeps its own record and guards.
   */
  async continue(paneId: string, via: InterruptedContinue['via']): Promise<ContinueResult> {
    const mark = this.marks.get(paneId)
    if (!mark) return { paneId, status: 'refused', detail: 'not interrupted (or already continued)' }
    if (this.continuing.has(paneId)) return { paneId, status: 'refused', detail: 'a Continue is already in progress' }
    this.continuing.add(paneId)
    try {
      const result = await this.continueMark(mark, via)
      const now = this.now()
      if (result.status === 'typed') {
        if (via === 'auto') this.log(`pane ${paneId}: continued`)
        this.marks.delete(paneId)
        if (mark.run) this.runs.find((r) => r.runId === mark.run!.runId)?.resumed.push(mark.run.nodeId)
      } else if (this.marks.has(paneId)) {
        mark.continue = { at: now, status: result.status, detail: result.detail, via }
      }
      this.log(`${mark.title}: continue (${via}) → ${result.status}: ${result.detail}`)
      this.publish()
      return result
    } finally {
      this.continuing.delete(paneId)
      this.autoPending.delete(paneId)
    }
  }

  private async continueMark(mark: Mark, via: InterruptedContinue['via']): Promise<ContinueResult> {
    const paneId = mark.paneId
    const bootAt = this.d.bootAt()
    if (via === 'auto') {
      const skipped = this.autoSkip(mark)
      if (skipped) { this.log(`pane ${paneId}: skipped: ${skipped}`); return { paneId, status: 'refused', detail: `automatic continue skipped: ${skipped}; Continue manually from Workspace Health` } }
    }
    // A Continue already parked or queued (inbox, or graph.resume's own hold)
    // is the inbox's or the human's; asking again would queue a second one.
    if ((mark.continue?.status === 'parked' || mark.continue?.status === 'queued') && (mark.run || this.d.pendingInput(mark.sessionId).own > 0)) {
      return { paneId, status: mark.continue.status, detail: mark.continue.detail }
    }
    const pane = this.d.listPanes().find((p) => p.paneId === paneId)
    if (!pane) { this.marks.delete(paneId); return { paneId, status: 'refused', detail: 'the pane is gone' } }
    if (pane.sessionId !== mark.sessionId) mark.sessionId = pane.sessionId
    const facts = pane.archived ? null : this.d.paneFacts(pane.sessionId)
    if (facts?.state === 'working') { this.marks.delete(paneId); return { paneId, status: 'refused', detail: 'already working' } }
    if (facts?.state === 'blocked') return { paneId, status: 'refused', detail: 'waiting at a prompt only you can answer' }
    if (supervisorOwned(pane)) { this.marks.delete(paneId); return { paneId, status: 'refused', detail: `a perma agent (${pane.perma!.id}); its supervisor delivers its next turn` } }
    // Anything already on its way into the pane takes the turn: a "continue"
    // of ours waits behind the chip for the human; any other agent's message
    // (a perma catch-up prompt, a coordinator's brief) is the continuation.
    if (!mark.run) {
      const pending = this.d.pendingInput(pane.sessionId)
      if (pending.own > 0) return { paneId, status: 'parked', detail: '"continue" is waiting in this pane; deliver it from the pane\'s chip, or send it yourself' }
      if (pending.other > 0) return { paneId, status: 'refused', detail: `another message is on its way into this pane (${pending.other} pending); it takes the turn, so "continue" is not sent` }
    }
    if (mark.run) {
      const r = await this.d.graph.resume(mark.run.runId, [mark.run.nodeId], via === 'auto' ? () => this.autoStillWanted(mark) : undefined).catch((err) => ({ ok: false, resumed: [] as string[], queued: [] as string[], needs: [] as RestoreResumeNeed[], error: err instanceof Error ? err.message : String(err) }))
      if (r.resumed.includes(mark.run.nodeId)) return { paneId, status: 'typed', detail: `resumed ${mark.run.nodeId} in ${mark.run.graph}` }
      const need = r.needs.find((n) => n.node === mark.run!.nodeId)
      if (r.queued?.includes(mark.run.nodeId) || need?.queued) return { paneId, status: 'queued', detail: need?.queued && need.blocked ? need.blocked : QUEUED_DETAIL }
      if (!r.ok) return { paneId, status: 'refused', detail: r.error ?? 'graph.resume refused' }
      if (need?.blocked) return { paneId, status: 'parked', detail: need.blocked }
      // The run no longer needs it: someone gave it a turn.
      this.marks.delete(paneId)
      return { paneId, status: 'refused', detail: 'the run no longer needs a resume for this node' }
    }
    // Last-moment check: a transcript that moved on since detection is a pane
    // that continued (or was continued) without us.
    const v = await this.verdict(pane)
    if (v && v.mtime !== mark.mtime && !cutByRestart(v.verdict, bootAt, this.now(), INTERRUPTED_HORIZON_MS)
      && !(v.verdict.cut && this.autoSkip({ ...mark, cutAt: v.verdict.lastAt, toolInFlight: v.verdict.toolInFlight }) === null)) {
      this.marks.delete(paneId)
      return { paneId, status: 'refused', detail: 'the agent has continued since' }
    }
    if (via === 'auto' && (!v || v.verdict.lastAt !== mark.cutAt || !v.verdict.cut || this.autoSkip({ ...mark, toolInFlight: v.verdict.toolInFlight }))) {
      this.log(`pane ${paneId}: skipped: stale`)
      return { paneId, status: 'refused', detail: 'automatic continue skipped: stale; check the pane before continuing manually' }
    }
    try {
      // Stale once the agent shows a turn of its own after this moment (the
      // human sent their own prompt, or a hook fired): withdrawn, never typed late.
      const queuedAt = Date.now()
      const sessionId = pane.sessionId
      const stillWanted = () => (via !== 'auto' || this.autoStillWanted(mark))
        && !((this.d.turnSeenAt?.(sessionId) ?? -Infinity) > queuedAt)
      const h = this.d.submit(pane.sessionId, continueText(bootAt, mark.lastTool), { stillWanted })
      const decision = await h.decided
      const landing = h.delivery.then((r) => ({ r }), (err: unknown) => ({ err }))
      if (decision.parked) {
        // The inbox holds it and the pane shows the chip. With WS-027 r8 a
        // touched pane without a draft still gets it once idle; a draft waits
        // for the human. Its landing (or withdrawal) updates the mark.
        void landing.then((outcome) => this.landed(paneId, via, outcome))
        return { paneId, status: 'parked', detail: `${decision.reason ?? 'someone has typed in this pane'}; the continue waits in the pane's chip — typed once the pane is idle, or deliver it yourself` }
      }
      // Never await `delivery` unbounded: a key press during the readiness
      // park re-parks the item and leaves it pending (F5). Past the bound
      // the inbox owns it; its landing is watched in the background.
      const raced = await Promise.race([landing, this.sleep(CONTINUE_DELIVERY_BOUND_MS).then(() => null)])
      if (raced === null) {
        void landing.then((outcome) => this.landed(paneId, via, outcome))
        return { paneId, status: 'queued', detail: QUEUED_DETAIL }
      }
      return this.deliveryResult(paneId, !!pane.archived, raced, via)
    } catch (err) {
      return { paneId, status: 'refused', detail: err instanceof Error ? err.message : String(err) }
    }
  }

  private deliveryResult(paneId: string, archived: boolean, outcome: { r: Awaited<SubmitOutcome['delivery']> } | { err: unknown }, via: InterruptedContinue['via']): ContinueResult {
    if ('err' in outcome) return { paneId, status: 'refused', detail: outcome.err instanceof Error ? outcome.err.message : String(outcome.err) }
    const r = outcome.r
    if (r.withdrawn) {
      const mark = this.marks.get(paneId)
      const skipped = via === 'auto' && mark ? this.autoSkip(mark) : null
      if (skipped) return { paneId, status: 'refused', detail: `automatic continue skipped: ${skipped}; Continue manually from Workspace Health` }
      this.marks.delete(paneId)
      return { paneId, status: 'refused', detail: 'the agent has continued since' }
    }
    if (r.submitted && !r.leftInComposer && r.confirmation === 'confirmed') return { paneId, status: 'typed', detail: r.detail ?? (archived ? 'woke the pane and asked it to continue' : 'asked it to continue') }
    if (r.heldForHuman || r.interruptedByHuman || r.leftInComposer) {
      return { paneId, status: 'parked', detail: 'you started typing as it was delivered; "continue" was left for you to send' }
    }
    if (r.submitted) return { paneId, status: 'refused', detail: r.detail ?? 'continue not confirmed in the agent transcript; check the pane before retrying' }
    return { paneId, status: 'refused', detail: r.detail ?? (r.typed ? 'typed but not submitted; check the pane' : 'the agent is not reading input yet; try again') }
  }

  /** A queued Continue settled after its caller returned: apply the outcome
   *  to the mark exactly as a prompt one would have been. */
  private landed(paneId: string, via: InterruptedContinue['via'], outcome: { r: Awaited<SubmitOutcome['delivery']> } | { err: unknown }): void {
    const mark = this.marks.get(paneId)
    if (!mark) return
    // A parked item still waiting was never settled; only a real outcome lands.
    const result = this.deliveryResult(paneId, !!mark.archived, outcome, via)
    if (!this.marks.has(paneId)) { this.log(`${mark.title}: continue withdrawn — the agent moved on`); this.publish(); return }
    if (result.status === 'typed') {
      if (via === 'auto') this.log(`pane ${paneId}: continued`)
      this.marks.delete(paneId)
    }
    else mark.continue = { at: this.now(), status: result.status, detail: result.detail, via }
    this.log(`${mark.title}: queued continue landed → ${result.status}: ${result.detail}`)
    this.publish()
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((r) => { const t = setTimeout(r, ms); (t as { unref?: () => void }).unref?.() })
  }

  /** Every interrupted pane in order, one after another. A pane whose
   *  Continue is already parked is reported as such, never queued again. */
  async continueAll(via: InterruptedContinue['via'], paneIds?: string[]): Promise<ContinueResult[]> {
    const targets = this.list().filter((m) => !paneIds || paneIds.includes(m.paneId)).map((m) => m.paneId)
    return this.continueMany(targets, via)
  }

  /** Through the stagger gate, in order: at most CONTINUE_ALL_PARALLEL in
   *  flight and starts CONTINUE_STAGGER_MS apart (154), so twenty panes never
   *  wake at once; one pane's readiness wait (bounded) never holds the others
   *  (F5). Results keep the input order. */
  private async continueMany(paneIds: string[], via: InterruptedContinue['via']): Promise<ContinueResult[]> {
    return Promise.all(paneIds.map((paneId) => this.gated(() => this.continue(paneId, via))))
  }

  private async gated<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.startChain
    let started!: () => void
    const stagger = this.d.staggerMs ?? CONTINUE_STAGGER_MS
    this.startChain = new Promise<void>((r) => { started = r }).then(() => (stagger > 0 ? this.sleep(stagger) : undefined))
    await previous
    while (this.inFlight >= CONTINUE_ALL_PARALLEL) await new Promise<void>((r) => this.slotWaiters.push(r))
    this.inFlight++
    started()
    try {
      return await fn()
    } finally {
      this.inFlight--
      this.slotWaiters.shift()?.()
    }
  }

  private publish(): void {
    try { this.d.publish(this.report()) } catch (err) { this.log(`publish failed: ${err}`) }
  }

  /** Test seam: the marks as the card sees them, plus a way to seed one. */
  __marks(): Map<string, Mark> { return this.marks }
}
