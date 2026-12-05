/**
 * The Workspace Health service: evaluates the invariants every minute, keeps
 * findings stable across evaluations, and dispatches their actions.
 *
 * Main process, but never heavy: the source's reads are async (lsof, ps,
 * bounded transcript tails), one evaluation runs at a time, and the renderer
 * only ever receives the finished report. Nothing here calls an LLM.
 *
 * Dedup and TTL. A finding's id names the problem (invariant + code +
 * subject), so the same stuck pane is one row whose age keeps climbing, not a
 * new row every minute. A finding that clears and comes back within its TTL
 * keeps its first-seen time and is not announced again; a red toast fires once
 * per incident, not periodically while it persists; a dismissal hides the id for one TTL.
 *
 * 651: Clear all hides every listed row (but `clearAllKeeps`) for its INCIDENT, not for a time: a row stays hidden while
 * its condition holds (same `since`; a collapsed row, no new member) and comes back once it happens again. A condition
 * gone for longer than its TTL has cleared, so its entry is dropped. The entries are saved, so a restart does not
 * bring the rows back; a row whose start Health only knows from its own first sighting does come back after one.
 */
import type { HealthActResult, HealthAction, HealthClearResult, HealthFinding, HealthInvariant, HealthReport } from '../../../shared/workspace-health'
import { clearAllKeeps, EMPTY_HEALTH_REPORT, statusOf } from '../../../shared/workspace-health'
import { enrichmentPlan, evaluateInvariants, type HealthSnapshot, hostBar } from './invariants'
import { isPlumbingHealthFinding } from '../../../shared/delivery-plumbing'

export const HEALTH_INTERVAL_MS = 60_000
/** Panes whose transcript may be consulted per evaluation; the live source
 *  caches reads, so only a few are actually read each minute. */
export const HEALTH_TRANSCRIPT_PLAN_CAP = 64
/** Let boot restore settle before the first look. */
export const HEALTH_FIRST_DELAY_MS = 20_000

const MIN = 60_000
export const HEALTH_TTL_MS: Record<HealthInvariant, number> = {
  'secret-exec': 60 * MIN,
  'terminal-budget': 30 * MIN,
  'stuck-state': 30 * MIN,
  'blocked-on-human': 30 * MIN,
  'graph-health': 30 * MIN,
  handoff: 30 * MIN,
  'restart-fallout': 60 * MIN,
  'notification-noise': 60 * MIN,
  'scratch-disk': 60 * MIN,
  'host-load': 5 * MIN,
  'auto-retire': 60 * MIN,
  // Dismiss for the day: the signature can't change until the next install.
  'code-signing': 24 * 60 * MIN,
  'account-headroom': 30 * MIN,
  'context-caps': 60 * MIN,
  'widget-sources': 60 * MIN,
  'map-layout': 60 * MIN,
}

export interface HealthSource {
  /** Cheap, in-memory facts. Panes arrive with `stateSince: null`. */
  base(): Promise<{ snapshot: HealthSnapshot; errors: string[] }>
  /** The expensive looks the plan asks for (foreground owner, transcripts, resume needs). */
  enrich(snapshot: HealthSnapshot, plan: ReturnType<typeof enrichmentPlan>): Promise<string[]>
}

export interface ActOptions {
  apply?: boolean
  /** Who is asking. MCP callers may not run human-only actions. */
  via: 'ui' | 'mcp'
  callerSessionId?: string | null
  /** Pass-through for two-step actions (archive-idle's plan). */
  planId?: string
  paneIds?: string[]
  /** 311: the exact paths a previewed scratch clean acts on. */
  paths?: string[]
}

export interface HealthActionHost {
  openPane(params: Record<string, unknown>): Promise<HealthActResult>
  graphResume(runId: string, nodes: string[] | undefined, apply: boolean): Promise<HealthActResult>
  graphRecover(runId: string, apply: boolean): Promise<HealthActResult>
  archiveIdle(olderThan: string, apply: boolean, opts: ActOptions): Promise<HealthActResult>
  resendInput(interactionId: string, apply: boolean, opts: ActOptions): Promise<HealthActResult>
  /** 571: start a pane's agent again and hand it what never reached it. */
  restartAgent(paneId: string, apply: boolean): Promise<HealthActResult>
  reevaluate(sessionId: string, what?: string): Promise<HealthActResult>
  restartApp(apply: boolean): Promise<HealthActResult>
  openSettings(): Promise<HealthActResult>
  continueInterrupted(paneId: string, apply: boolean): Promise<HealthActResult>
  /** 579: a human's Restart on a hung pane. Stops its agent and resumes the conversation, which ends the turn. */
  restartHung(paneId: string, apply: boolean): Promise<HealthActResult>
  trustFolder(sessionId: string, apply: boolean): Promise<HealthActResult>
  scratchGc(apply: boolean): Promise<HealthActResult>
  /** 311: the low-disk line's one-click clean of named registered lane copies. */
  scratchCleanCopies(paths: string[], apply: boolean): Promise<HealthActResult>
  retirePreview(): Promise<HealthActResult>
  retireEnable(apply: boolean): Promise<HealthActResult>
  retireNow(apply: boolean): Promise<HealthActResult>
  /** Human review applies a bounded snapshot of notice revisions. */
  acknowledgeInteractionNotices?(uncertain: boolean, apply: boolean, planId?: string): Promise<HealthActResult>
  /** 452: "Deliver all waiting": each listed pane's Deliver now (human only). */
  deliverWaiting?(sessionIds: string[], apply: boolean): Promise<HealthActResult>
}

export interface HealthPublisher {
  dismissLimit?(finding: HealthFinding): void
  /** 579: a human's Dismiss on a hung pane: the budget sweep may have it now. */
  releaseHung?(finding: HealthFinding): void
  observe?(snapshot: HealthSnapshot): void
  attention?(): HealthReport['attention']
  publish(report: HealthReport): void
  toast(finding: HealthFinding): void
  log?(line: string): void
}

interface Remembered {
  finding: HealthFinding
  /** Set when the finding cleared; kept for its TTL to dedup a flap. */
  resolvedAt?: number
  /** 651: a collapsed row's member ids. */
  members?: string[]
}

/** 651: one row Clear all hid, and the incident it belongs to. */
export interface ClearedEntry {
  id: string
  invariant: HealthInvariant
  since: number
  /** A collapsed row: the member ids it had. A member not in this list brings the row back. */
  members?: string[]
}

/** 651: where Clear all's entries are kept across restarts. Either may fail; a failure only loses the saving. */
export interface HealthClearStore {
  load(): Promise<ClearedEntry[]>
  save(entries: ClearedEntry[]): Promise<void>
}

const ordered = (findings: HealthFinding[]): HealthFinding[] =>
  findings.sort((a, b) => (a.severity === b.severity ? Number(b.code === 'first-gc-confirm') - Number(a.code === 'first-gc-confirm') || a.since - b.since : a.severity === 'red' ? -1 : 1))
const countsOf = (findings: HealthFinding[]): HealthReport['counts'] =>
  ({ red: findings.filter((f) => f.severity === 'red').length, amber: findings.filter((f) => f.severity === 'amber').length })

export class WorkspaceHealthService {
  private current: HealthReport = EMPTY_HEALTH_REPORT
  private known = new Map<string, Remembered>()
  private toastedAt = new Map<string, number>()
  private dismissedLimits = new Map<string, number>()
  private dismissedUntil = new Map<string, number>()
  /** 651: Clear all's rows, by id. `missingSince` (memory only): when the row was last absent, for its clearing. */
  private cleared = new Map<string, ClearedEntry & { missingSince?: number }>()
  /** 651: the saved entries are read once, before the first evaluation; saves run one after another, in order. */
  private clearLoaded: Promise<void> | null = null
  private clearSaving: Promise<void> = Promise.resolve()
  private stateSince = new Map<string, { state: string; since: number }>()
  private lastWorking = new Map<string, number>()
  private inflight: Promise<HealthReport> | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private firstTimer: ReturnType<typeof setTimeout> | null = null
  private reevaluateTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private source: HealthSource,
    private actions: HealthActionHost,
    private publisher: HealthPublisher,
    private clock: () => number = Date.now,
    private clearStore?: HealthClearStore,
  ) {}

  private loadCleared(): Promise<void> {
    return (this.clearLoaded ??= (async () => {
      try {
        const saved = await this.clearStore?.load()
        for (const e of Array.isArray(saved) ? saved : []) {
          if (!e || typeof e.id !== 'string' || typeof e.since !== 'number' || this.cleared.has(e.id)) continue
          this.cleared.set(e.id, { id: e.id, invariant: e.invariant, since: e.since, ...(Array.isArray(e.members) ? { members: e.members.filter((m) => typeof m === 'string') } : {}) })
        }
      } catch (err) { this.publisher.log?.(`[health] clear-all entries not read: ${err}`) }
    })())
  }

  report(): HealthReport {
    return this.current
  }

  start(intervalMs = HEALTH_INTERVAL_MS, firstDelayMs = HEALTH_FIRST_DELAY_MS): void {
    if (this.timer) return
    const tick = () => { void this.evaluate().catch((err) => this.publisher.log?.(`[health] evaluation failed: ${err}`)) }
    this.firstTimer = setTimeout(tick, firstDelayMs)
    this.firstTimer.unref?.()
    this.timer = setInterval(tick, intervalMs)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    if (this.firstTimer) clearTimeout(this.firstTimer)
    if (this.reevaluateTimer) clearTimeout(this.reevaluateTimer)
    this.timer = this.firstTimer = this.reevaluateTimer = null
  }

  /** One evaluation at a time: a caller arriving mid-run shares its result. */
  evaluate(): Promise<HealthReport> {
    return (this.inflight ??= this.run().finally(() => { this.inflight = null }))
  }

  private async run(): Promise<HealthReport> {
    await this.loadCleared()
    const started = this.clock()
    const { snapshot, errors } = await this.source.base()
    this.trackStates(snapshot)
    errors.push(...await this.source.enrich(snapshot, enrichmentPlan(snapshot, HEALTH_TRANSCRIPT_PLAN_CAP)).catch((err) => [`enrich: ${err instanceof Error ? err.message : String(err)}`]))
    try { this.publisher.observe?.(snapshot) } catch (err) { errors.push(`limit notices: ${String(err)}`) }
    const drafts = evaluateInvariants(snapshot, errors)
    const now = this.clock()

    const seen = new Set<string>()
    const findings: HealthFinding[] = []
    let dismissed = 0
    let clearedChanged = false
    // 651: a member of a cleared collapsed row stays hidden when the row splits back into single rows.
    const inClearedGroup = new Set([...this.cleared.values()].flatMap((c) => c.members ?? []))
    for (const { aggregate: _aggregate, members, ...d } of drafts) {
      seen.add(d.id)
      const prev = this.known.get(d.id)
      const ttl = HEALTH_TTL_MS[d.invariant]
      const newLimit = d.code === 'usage-limit-stop' && prev?.finding.since !== d.since
      const flapped = newLimit || prev?.resolvedAt != null && now - prev.resolvedAt > ttl
      const firstSeenAt = prev && !flapped ? prev.finding.firstSeenAt : now
      const finding: HealthFinding = { ...d, since: d.code === 'usage-limit-stop' ? d.since : Math.min(d.since, firstSeenAt), firstSeenAt, lastSeenAt: now }
      this.known.set(d.id, { finding, ...(members ? { members } : {}) })
      let clear = this.cleared.get(d.id)
      if (!clear && !members && inClearedGroup.has(d.id)) {
        clear = { id: d.id, invariant: d.invariant, since: finding.since }
        this.cleared.set(d.id, clear)
        clearedChanged = true
      }
      if (clear && !this.sameIncident(clear, finding, members)) { this.cleared.delete(d.id); clearedChanged = true }
      else if (clear) { clear.missingSince = undefined; dismissed++; continue }
      if (d.code === 'usage-limit-stop' && this.dismissedLimits.get(d.id) === d.since) { dismissed++; continue }
      if ((this.dismissedUntil.get(d.id) ?? 0) > now) { dismissed++; continue }
      findings.push(finding)
      // Delivery plumbing (282) stays in the panel; it is the sender's to act on, never a founder toast.
      if (finding.severity === 'red' && !isPlumbingHealthFinding(finding)) {
        const last = this.toastedAt.get(d.id)
        if (last == null || flapped || (prev?.finding.severity !== 'red' && prev?.resolvedAt == null)) {
          this.toastedAt.set(d.id, now)
          this.publisher.toast(finding)
        }
      }
    }
    for (const [id, r] of this.known) {
      if (seen.has(id)) continue
      r.resolvedAt ??= now
      if (now - r.resolvedAt > HEALTH_TTL_MS[r.finding.invariant]) {
        this.known.delete(id)
        this.toastedAt.delete(id)
      }
    }
    for (const [id, until] of this.dismissedUntil) if (until <= now) this.dismissedUntil.delete(id)
    // 651: a cleared row's condition gone for longer than its TTL has cleared; when it happens again it is shown.
    for (const [id, c] of this.cleared) {
      if (seen.has(id)) continue
      c.missingSince ??= now
      if (now - c.missingSince > (HEALTH_TTL_MS[c.invariant] ?? 60 * MIN)) { this.cleared.delete(id); clearedChanged = true }
    }
    if (clearedChanged) this.saveCleared()

    ordered(findings)
    const counts = countsOf(findings)
    this.current = { dailyDisk: snapshot.scratch?.dailyDisk ?? null, attention: this.publisher.attention?.(), evaluatedAt: now, durationMs: now - started, status: statusOf(findings), counts, findings, sourceErrors: errors, dismissed, host: hostBar(snapshot) }
    this.publisher.log?.(`[health] status=${this.current.status} red=${counts.red} amber=${counts.amber} dismissed=${dismissed} in ${this.current.durationMs}ms${errors.length ? ` errors=${errors.join('; ')}` : ''}`)
    this.publisher.publish(this.current)
    return this.current
  }

  /** How long each pane has held its current state, as far as Health has watched. */
  private trackStates(snapshot: HealthSnapshot): void {
    const live = new Set<string>()
    for (const p of snapshot.panes) {
      live.add(p.sessionId)
      if (p.state === 'working') this.lastWorking.set(p.sessionId, snapshot.now)
      p.lastWorkingAt = this.lastWorking.get(p.sessionId) ?? null
      const prev = this.stateSince.get(p.sessionId)
      if (prev && prev.state === p.state) p.stateSince = prev.since
      else {
        this.stateSince.set(p.sessionId, { state: p.state, since: snapshot.now })
        p.stateSince = prev ? snapshot.now : null
      }
    }
    for (const id of this.stateSince.keys()) if (!live.has(id)) this.stateSince.delete(id)
    for (const id of this.lastWorking.keys()) if (!live.has(id)) this.lastWorking.delete(id)
  }

  dismiss(findingId: string): boolean {
    const r = this.known.get(findingId)
    if (!r) return false
    if (r.finding.code === 'usage-limit-stop') {
      this.dismissedLimits.set(findingId, r.finding.since)
      this.publisher.dismissLimit?.(r.finding)
    } else this.dismissedUntil.set(findingId, this.clock() + HEALTH_TTL_MS[r.finding.invariant])
    if (r.finding.code === 'agent-hung') this.publisher.releaseHung?.(r.finding)
    const findings = this.current.findings.filter((f) => f.id !== findingId)
    if (findings.length !== this.current.findings.length) {
      this.current = {
        ...this.current, findings, status: statusOf(findings), dismissed: this.current.dismissed + 1,
        counts: { red: findings.filter((f) => f.severity === 'red').length, amber: findings.filter((f) => f.severity === 'amber').length },
      }
      this.publisher.publish(this.current)
    }
    return true
  }

  /**
   * 651: the human's Clear all. Hides each listed row the panel shows, but `clearAllKeeps` ones, until its condition
   * clears. Only hides: no action runs and nothing outside Health changes (the bell, Needs you and judge cards keep theirs).
   */
  clearAll(ids: readonly string[]): HealthClearResult {
    const want = new Set(ids)
    const cleared: string[] = []
    let kept = 0
    for (const f of this.current.findings) {
      if (!want.has(f.id)) continue
      if (clearAllKeeps(f)) { kept++; continue }
      const members = this.known.get(f.id)?.members
      this.cleared.set(f.id, { id: f.id, invariant: f.invariant, since: f.since, ...(members ? { members: [...members] } : {}) })
      cleared.push(f.id)
    }
    if (cleared.length) {
      const gone = new Set(cleared)
      this.setFindings(this.current.findings.filter((f) => !gone.has(f.id)), this.current.dismissed + cleared.length)
      this.saveCleared()
      this.publisher.log?.(`[health] clear all: hid ${cleared.length}, kept ${kept}`)
    }
    return { cleared, kept }
  }

  /** 651: Undo of a Clear all: the rows it hid that still hold are shown again at once. */
  restoreCleared(ids: readonly string[]): number {
    let lifted = 0
    for (const id of ids) if (this.cleared.delete(id)) lifted++
    if (!lifted) return 0
    this.saveCleared()
    const now = this.clock()
    const shown = new Set(this.current.findings.map((f) => f.id))
    const back = ids.flatMap((id) => {
      const r = this.known.get(id)
      if (!r || r.resolvedAt != null || shown.has(id)) return []
      if ((this.dismissedUntil.get(id) ?? 0) > now || (r.finding.code === 'usage-limit-stop' && this.dismissedLimits.get(id) === r.finding.since)) return []
      return [r.finding]
    })
    if (back.length) this.setFindings(ordered([...this.current.findings, ...back]), Math.max(0, this.current.dismissed - back.length))
    this.publisher.log?.(`[health] clear all undone: ${back.length} shown again`)
    return back.length
  }

  /** 651: the same incident as when it was cleared: the same start, and a collapsed row with no new member. */
  private sameIncident(c: ClearedEntry, f: HealthFinding, members: string[] | undefined): boolean {
    if (c.members || members) {
      const had = new Set(c.members ?? [])
      return !!members && members.every((m) => had.has(m))
    }
    return c.since === f.since
  }

  private saveCleared(): void {
    const store = this.clearStore
    if (!store) return
    const entries = [...this.cleared.values()].map(({ missingSince: _m, ...e }) => e)
    this.clearSaving = this.clearSaving.then(() => store.save(entries)).catch((err) => { this.publisher.log?.(`[health] clear-all entries not saved: ${err}`) })
  }

  /** Test seam: resolves when every save asked for so far has finished. */
  savedCleared(): Promise<void> {
    return this.clearSaving
  }

  private setFindings(findings: HealthFinding[], dismissed: number): void {
    this.current = { ...this.current, findings, status: statusOf(findings), counts: countsOf(findings), dismissed }
    this.publisher.publish(this.current)
  }

  clearLimitPane(paneId: string): void {
    const matches = (f: HealthFinding) => f.code === 'usage-limit-stop' && f.subject.paneId === paneId
    for (const [id, r] of this.known) if (matches(r.finding)) this.known.delete(id)
    const findings = this.current.findings.filter(f => !matches(f))
    if (findings.length === this.current.findings.length) return
    this.current = { ...this.current, findings, status: statusOf(findings), counts: {
      red: findings.filter(f => f.severity === 'red').length, amber: findings.filter(f => f.severity === 'amber').length,
    } }
    this.publisher.publish(this.current)
  }

  async act(findingId: string, actionId: string, opts: ActOptions): Promise<HealthActResult> {
    const finding = this.known.get(findingId)?.finding
    if (!finding) return { ok: false, applied: false, summary: 'finding not found', error: 'finding not found; it may have cleared — list findings again' }
    const action = finding.actions.find((a) => a.id === actionId || a.kind === actionId)
    if (!action) return { ok: false, applied: false, summary: 'action not found', error: `finding ${findingId} offers: ${finding.actions.map((a) => a.id).join(', ') || 'no actions'}` }
    if (action.humanOnly && opts.via !== 'ui') {
      return { ok: false, applied: false, summary: `${action.label} is for the human`, error: `${action.label} can only be run by the human from the Health panel` }
    }
    const apply = action.mutates ? opts.apply === true : true
    const result = await this.dispatch(action, apply, opts)
    if (result.ok && result.applied && action.mutates) this.scheduleReevaluate()
    return result
  }

  private dispatch(action: HealthAction, apply: boolean, opts: ActOptions): Promise<HealthActResult> {
    const p = action.params ?? {}
    const str = (k: string) => (typeof p[k] === 'string' ? (p[k] as string) : '')
    switch (action.kind) {
      case 'open-pane': return this.actions.openPane(p)
      case 'graph-resume': return this.actions.graphResume(str('runId'), Array.isArray(p.nodes) && p.nodes.length ? (p.nodes as string[]) : undefined, apply)
      case 'graph-recover': return this.actions.graphRecover(str('runId'), apply)
      case 'archive-idle': return this.actions.archiveIdle(str('olderThan') || '2h', apply, opts)
      case 'resend-input': return this.actions.resendInput(str('interactionId'), apply, opts)
      case 'restart-agent': return this.actions.restartAgent(str('paneId'), apply)
      case 'reevaluate': {
        // 411: a check that is not about a pane (`what`) is awaited first, so the re-evaluation sees its result.
        if (str('what')) return this.actions.reevaluate('', str('what')).finally(() => this.scheduleReevaluate(200))
        const done = this.actions.reevaluate(str('sessionId'))
        this.scheduleReevaluate()
        return done
      }
      case 'restart-app': return this.actions.restartApp(apply)
      case 'open-settings': return this.actions.openSettings()
      case 'continue-interrupted': return this.actions.continueInterrupted(str('paneId'), apply)
      case 'restart-hung': return this.actions.restartHung(str('paneId'), apply)
      case 'trust-folder': return this.actions.trustFolder(str('sessionId'), apply)
      case 'scratch-gc': return this.actions.scratchGc(apply)
      // 311: the confirm acts on exactly what the dry run listed (applyWith.paths), never on a re-evaluated list.
      case 'scratch-clean-copies': {
        const listed = Array.isArray(p.paths) ? (p.paths as unknown[]).filter((x): x is string => typeof x === 'string') : []
        const paths = apply && opts.paths ? opts.paths.filter((x) => listed.includes(x)) : listed
        return this.actions.scratchCleanCopies(paths, apply)
      }
      case 'acknowledge-interaction-notices': return this.actions.acknowledgeInteractionNotices?.(p.uncertain === true, apply, opts.planId) ?? Promise.resolve({ ok: false, applied: false, summary: 'Notice review is unavailable' })
      case 'retire-preview': return this.actions.retirePreview()
      case 'retire-enable': return this.actions.retireEnable(apply)
      case 'retire-now': return this.actions.retireNow(apply)
      case 'deliver-waiting': {
        const ids = Array.isArray(p.sessionIds) ? (p.sessionIds as unknown[]).filter((x): x is string => typeof x === 'string') : []
        return this.actions.deliverWaiting ? this.actions.deliverWaiting(ids, apply) : Promise.resolve({ ok: false, applied: false, summary: 'this build cannot deliver from Health', error: 'deliver-waiting unavailable' })
      }
    }
  }

  /** Re-check soon after an action changed something, not a full minute later. */
  private scheduleReevaluate(delayMs = 3000): void {
    if (this.reevaluateTimer) return
    this.reevaluateTimer = setTimeout(() => {
      this.reevaluateTimer = null
      void this.evaluate().catch(() => {})
    }, delayMs)
    this.reevaluateTimer.unref?.()
  }
}
