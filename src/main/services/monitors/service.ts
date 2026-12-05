import type { ResponderPort } from './responder'
import { createHash } from 'crypto'
import {
  checkMonitorCard, monitorKey, parseMonitorManifest, statusSeverity,
  type LeadRef, type MonitorCard, type MonitorIncident, type MonitorIntent, type MonitorListRow, type MonitorManifest, type MonitorRecord, type MonitorSchedule, type MonitorStdin, type ShadowDeliveryState,
} from '../../../shared/monitors'
import type { MonitorPublishInput } from '../reports/service'
import type { ArrivalOutcome } from '../../../shared/reports'
import type { BundleResult, BundleFile } from './bundle'
import { applyRun, emptyRecord, pendingEntities, type RunOutcome, type RunResult } from './engine'
import { approvalPages } from './approval'
import { founderAct, MonitorDelivery, needsYouKey, tick as deliveryTick, type DeliveryPorts, type LeadLookup } from './delivery'
import { monitorKeyOfIncident, parseMonitorIncidentAction, type MonitorIncidentVerb } from '../../../shared/monitor-incident'

/**
 * Monitors — the orchestrator (lane 338 v2). Discovery → approval-bound bundle →
 * scheduled run (Codex's scheduler queue) → engine → SAVE → intents (reports,
 * arrivals, Codex's delivery). All I/O through ports; routine checks use no agent.
 * An approved onFailure action may launch one fresh responder per incident.
 *
 * Commit order (CODEX-REVIEW-v2 #3): the engine's new record is saved before any
 * intent runs; intents are idempotent (delivery keys on incident + episode +
 * kind), so a crash between save and delivery re-delivers, never loses.
 */

/** 438 r4: a founder row action in flight (Dismiss, Snooze, Pause): the row it takes, saved before anything else. */
export interface RowIntent {
  monitorKey: string; incidentId: string; episode: number; round: number; rowId: string; verb: MonitorIncidentVerb; at: number
  /** r6: two independent obligations (absent = 'pending', as r4/r5 logs saved them). `effect`: the verb, which a Resume
   *  cancels for a Pause; `withdraw`: clearing `rowId`, done only once delivery confirms it. The intent goes when both
   *  are settled. */
  effect?: 'pending' | 'cancelled'
  withdraw?: 'pending' | 'done'
}
const effectOf = (i: RowIntent) => i.effect ?? 'pending'

export interface MonitorsState {
  records: Record<string, MonitorRecord>
  /** 438 r4: pending row actions by rowId (`needsYouKey`); cleared in the same write that commits them. */
  rowIntents?: Record<string, RowIntent>
  /** The last validated preview per monitor, bound to the bundle hash it was made for. */
  previews: Record<string, { bundleHash: string; sampleHash: string; at: number; card: MonitorCard; summary: string[] }>
}

export interface DiscoveredMonitor {
  key: string
  projectId: string
  projectName: string
  root: string
  stem: string
  manifest: MonitorManifest | null
  errors: string[]
  bundle: Extract<BundleResult, { ok: true }> | null
}

export interface ApprovalRequest {
  projectId: string
  projectName: string
  manifest: MonitorManifest
  bundleHash: string
  files: BundleFile[]
  notPinned: string[]
  preview: MonitorsState['previews'][string] | null
  nextRuns: string[]
  changed: boolean
}

/** The scheduling half (Codex, scheduler.ts). */
export interface SchedulerPort {
  occurrencesBetween(schedule: MonitorSchedule, tz: string, fromMs: number, toMs: number, max: number): number[]
  dueOccurrence(schedule: MonitorSchedule, tz: string, lastScheduledFor: number | null, now: number, firstEnabledAt: number): { scheduledFor: number; reason: 'schedule' | 'catchup' } | null
  offer(job: { key: string; projectId: string; scheduledFor: number; generation: number; reason: 'schedule' | 'catchup' | 'run-now'; resourceLock: string | null }): void
}

/** 438 r5: what a `needs-you-withdraw` reports: the row was cleared now, or it was already gone. Anything else (no
 *  answer) is a no-op, and the intent that asked for it stays pending. */
export type RowWithdrawal = 'cleared' | 'gone'

/** The delivery half (Codex, delivery.ts). `update` persists incident changes through this service's save. */
export interface DeliveryPort {
  dispatch(record: MonitorRecord, intent: MonitorIntent, update: (fn: (r: MonitorRecord) => MonitorRecord) => MonitorRecord): Promise<void | RowWithdrawal>
  tick(record: MonitorRecord, manifest: MonitorManifest, now: number): MonitorIntent[]
  ack(record: MonitorRecord, manifest: MonitorManifest, incidentId: string, episode: number, by: { paneId: string | null; human: boolean }, now: number): { ok: true; record: MonitorRecord; leaseUntil: number } | { ok: false; error: string }
  /** Read-only lead lookups, for shadow mode's simulated delivery (it never gets a transport). */
  leads(): Promise<LeadLookup>
}

/** A judge card as monitor approval reads it; `bundleHash` is the bundle the card was posted for (null: unreadable). */
export interface ApprovalSeen {
  state: 'pending' | 'approved' | 'rejected' | 'closed' | 'missing'
  bundleHash: string | null
}

export interface MonitorsPorts {
  roots(): Array<{ projectId: string; projectName: string; root: string }>
  listManifests(root: string): Array<{ stem: string; raw: unknown; readError?: string }>
  readBundle(root: string, m: MonitorManifest): BundleResult
  snapshot(hash: string, files: BundleFile[]): string
  verifySnapshot(snapshotRoot: string, m: MonitorManifest, hash: string, rels: string[]): boolean
  cronValid(expr: string): string | null
  run(i: { manifest: MonitorManifest; snapshotRoot: string; projectRoot: string; projectId: string; stdin: MonitorStdin }): Promise<{ result: RunResult; startedAt: number; durationMs: number }>
  requestApproval(r: ApprovalRequest): Promise<{ ok: true; cardId: string; decided: Promise<'approved' | 'rejected' | null> } | { ok: false; error: string }>
  /** A card posted by an earlier process: where it stands now. */
  approvalOf(cardId: string): Promise<ApprovalSeen>
  /** Wait for that card to leave pending (or its expiry), in this process. */
  awaitApproval(cardId: string): Promise<ApprovalSeen>
  publish(input: MonitorPublishInput): void
  arrive(e: { projectId: string; name: string; rule: string; title: string; lines: string[]; eventIds: string[] }): ArrivalOutcome
  health(key: string, code: string, detail: string): void
  /** Shadow mode: what live delivery WOULD have done, and when, for the side-by-side comparison. */
  shadowLog(entry: { key: string; at: number; intent: MonitorIntent; lead?: string }): void
  scheduler: SchedulerPort
  responder?: ResponderPort
  delivery: DeliveryPort
  load(): MonitorsState
  save(s: MonitorsState): void
  now(): number
  newId(): string
  /** "09:00" in a zone. */
  clock(ms: number, tz: string): string
  /** `YYYY-MM-DD` / ISO week / month of an instant in a zone, for the default periodOf. */
  periodOf(ms: number, tz: string, period: MonitorManifest['period']): string
  log: { info(msg: string): void; warn(msg: string): void }
}

export type ValidateResult =
  | { ok: true; key: string; bundleHash: string; notPinned: string[]; nextRuns: string[]; previewLabel: string; card: MonitorCard; truncated: string[]; wouldDo: string[] }
  | { ok: false; errors: string[] }

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
/** 438: a founder action's real outcome (r3: once its row is really withdrawn). */
type Done = { ok: true } | { ok: false; error: string }

export class MonitorsService {
  private state: MonitorsState
  private asking = new Set<string>()
  /** Approval cards with a decision listener in THIS process. A saved card id alone listens to nothing. */
  private listening = new Set<string>()
  /** Shadow mode's delivery, per monitor: live delivery's own rules over recording ports. */
  private shadows = new Map<string, Promise<MonitorDelivery>>()

  constructor(private p: MonitorsPorts) {
    const s = p.load()
    this.state = { records: s.records ?? {}, previews: s.previews ?? {}, rowIntents: s.rowIntents ?? {} }
    this.resumeIntents()
  }

  private save(): void { this.p.save(this.state) }

  private record(key: string, projectId: string, name: string): MonitorRecord {
    return this.state.records[key] ?? emptyRecord(key, projectId, name)
  }

  /** Every manifest in every project, parsed and (when valid) bundled. Cheap enough per tick; never on a render path. */
  discover(filter: { projectId?: string } = {}): DiscoveredMonitor[] {
    const out: DiscoveredMonitor[] = []
    for (const { projectId, projectName, root } of this.p.roots()) {
      if (filter.projectId && filter.projectId !== projectId) continue
      for (const f of this.p.listManifests(root)) {
        const key = monitorKey(projectId, f.stem)
        if (f.readError) { out.push({ key, projectId, projectName, root, stem: f.stem, manifest: null, errors: [f.readError], bundle: null }); continue }
        const parsed = parseMonitorManifest(f.raw, f.stem, this.p.cronValid)
        if (!parsed.ok) { out.push({ key, projectId, projectName, root, stem: f.stem, manifest: null, errors: parsed.errors, bundle: null }); continue }
        const b = this.p.readBundle(root, parsed.manifest)
        out.push({ key, projectId, projectName, root, stem: f.stem, manifest: parsed.manifest, errors: b.ok ? [] : b.errors, bundle: b.ok ? b : null })
      }
    }
    return out
  }

  private nextRuns(m: MonitorManifest, n = 3): string[] {
    const now = this.p.now()
    return this.p.scheduler.occurrencesBetween(m.schedule, m.tz, now, now + 8 * 86_400_000, n).map((t) => `${this.p.clock(t, m.tz)} ${m.tz}`)
  }

  /**
   * Preview from a supplied sample: executes NOTHING. Checks the bundle and the
   * card, lists the next runs and simulates the rules on a read-only copy of
   * state (no cursor, no ack, no schedule change).
   */
  validate(projectId: string, name: string, sample: unknown): ValidateResult {
    const d = this.discover({ projectId }).find((x) => x.stem === name)
    if (!d) return { ok: false, errors: [`no .hormesis/monitors/${name}.json in this project`] }
    if (!d.manifest || !d.bundle) return { ok: false, errors: d.errors }
    const m = d.manifest
    const checked = checkMonitorCard(typeof sample === 'string' ? safeJson(sample) : sample, m)
    if (!checked.ok) return { ok: false, errors: [`sample: ${checked.error}`] }
    // Simulate on a copy of the real record (or a fresh one), as an approved current generation.
    const current = this.record(d.key, projectId, name)
    const sim: MonitorRecord = { ...current, approval: { bundleHash: d.bundle.hash, state: 'approved', cardId: null, at: 0, generation: 0 } }
    const now = this.p.now()
    const { intents } = applyRun(sim, m, { runId: 'preview', generation: 0, scheduledFor: now, startedAt: now, durationMs: 0, result: { ok: true, card: checked.card, truncated: checked.truncated } },
      { now, projectName: d.projectName, clock: (ms) => this.p.clock(ms, m.tz) })
    const wouldDo = describeIntents(intents, sim.baselined)
    const sampleHash = sha(JSON.stringify(checked.card))
    this.state.previews[d.key] = { bundleHash: d.bundle.hash, sampleHash, at: now, card: checked.card, summary: wouldDo }
    this.save()
    // The approval card must show every byte; say now if this bundle can't be shown whole (submit would refuse it).
    const pages = approvalPages(this.request(d, false))
    if (!pages.ok) return { ok: false, errors: [`approval: ${pages.error}`] }
    return { ok: true, key: d.key, bundleHash: d.bundle.hash, notPinned: d.bundle.notPinned, nextRuns: this.nextRuns(m), previewLabel: 'Preview from supplied sample · runtime unverified', card: checked.card, truncated: checked.truncated, wouldDo }
  }

  /** Post the approval card for the current bundle (with the preview bound to it, if any). */
  async submit(projectId: string, name: string): Promise<{ ok: true; cardId: string } | { ok: false; error: string }> {
    const d = this.discover({ projectId }).find((x) => x.stem === name)
    if (!d || !d.manifest || !d.bundle) return { ok: false, error: d ? d.errors.join('; ') : `no .hormesis/monitors/${name}.json in this project` }
    return this.ask(d, false)
  }

  private request(d: DiscoveredMonitor, changed: boolean): ApprovalRequest {
    const m = d.manifest!, b = d.bundle!
    const preview = this.state.previews[d.key]?.bundleHash === b.hash ? this.state.previews[d.key] : null
    return { projectId: d.projectId, projectName: d.projectName, manifest: m, bundleHash: b.hash, files: b.files, notPinned: b.notPinned, preview, nextRuns: this.nextRuns(m), changed }
  }

  private async ask(d: DiscoveredMonitor, changed: boolean): Promise<{ ok: true; cardId: string } | { ok: false; error: string }> {
    const m = d.manifest!, b = d.bundle!
    let rec = this.record(d.key, d.projectId, m.name)
    if (rec.approval?.state === 'pending' && rec.approval.bundleHash === b.hash && rec.approval.cardId) {
      // A saved card id is not a listener (the process that posted it may be gone): read its decision or wait on it here.
      await this.reconcile(d)
      rec = this.record(d.key, d.projectId, m.name)
    }
    if (rec.approval?.bundleHash === b.hash && (rec.approval.state === 'pending' || rec.approval.state === 'approved') && rec.approval.cardId) return { ok: true, cardId: rec.approval.cardId }
    if (this.asking.has(d.key)) return { ok: false, error: 'an approval card is being posted' }
    this.asking.add(d.key)
    try {
      const posted = await this.p.requestApproval(this.request(d, changed))
      if (!posted.ok) return posted
      rec = this.record(d.key, d.projectId, m.name)
      const generation = rec.approval?.generation ?? 0
      this.state.records[d.key] = { ...rec, approval: { bundleHash: b.hash, state: 'pending', cardId: posted.cardId, at: this.p.now(), generation } }
      this.save()
      this.listening.add(posted.cardId)
      void posted.decided.then((decision) => this.decided(d.key, posted.cardId, b.hash, decision, b.files))
        .catch((err) => this.p.log.warn(`monitor ${d.key}: approval listener: ${err}`)).finally(() => this.listening.delete(posted.cardId))
      return { ok: true, cardId: posted.cardId }
    } finally { this.asking.delete(d.key) }
  }

  /**
   * A pending card this process isn't listening to (posted before a restart): read where it stands. Still pending →
   * wait on it here. Decided, closed (expired, superseded, answered in words) or missing → apply that, bound to the
   * card id AND the bundle hash it was posted for; a card for other bytes never approves these.
   */
  private async reconcile(d: DiscoveredMonitor): Promise<void> {
    const a = this.state.records[d.key]?.approval
    if (!a || a.state !== 'pending' || !a.cardId || this.listening.has(a.cardId)) return
    const cardId = a.cardId, hash = a.bundleHash
    this.listening.add(cardId)
    let seen: ApprovalSeen
    try { seen = await this.p.approvalOf(cardId) } catch (err) {
      this.listening.delete(cardId)
      this.p.log.warn(`monitor ${d.key}: approval card ${cardId} unreadable: ${err}`)
      return
    }
    const settle = (s: ApprovalSeen) => {
      if (s.state === 'pending' && s.bundleHash === hash) return // a wait that timed out: the next tick waits again
      this.decided(d.key, cardId, hash, s.bundleHash !== hash ? null : s.state === 'approved' ? 'approved' : s.state === 'rejected' ? 'rejected' : null)
    }
    if (seen.state === 'pending' && seen.bundleHash === hash) {
      void this.p.awaitApproval(cardId).then(settle)
        .catch((err) => this.p.log.warn(`monitor ${d.key}: approval wait: ${err}`)).finally(() => this.listening.delete(cardId))
      return
    }
    this.listening.delete(cardId)
    settle(seen)
  }

  /** Startup: every persisted pending approval is read back (tick repeats this for any still unattached). */
  async reconcileApprovals(): Promise<void> {
    for (const d of this.discover()) if (d.manifest && d.bundle) await this.reconcile(d)
  }

  /** The founder decided card `cardId` for bundle `hash`. Only that card, for those bytes, still pending, counts. */
  private decided(key: string, cardId: string, hash: string, decision: 'approved' | 'rejected' | null, files?: BundleFile[]): void {
    const rec = this.state.records[key]
    if (!rec?.approval || rec.approval.state !== 'pending' || rec.approval.cardId !== cardId || rec.approval.bundleHash !== hash) return
    if (decision === null) {
      this.state.records[key] = { ...rec, approval: { ...rec.approval, state: 'none', cardId: null } }
      this.save()
      this.p.log.info(`monitor ${key}: approval card ${cardId} closed undecided`)
      return
    }
    if (decision === 'approved') {
      const d = files ? null : this.discover({ projectId: rec.projectId }).find((x) => x.key === key)
      const bytes = files ?? (d?.bundle?.hash === hash ? d.bundle.files : null)
      if (!bytes) {
        // Approved bytes that are no longer in the tree can't be snapshotted: stop, and ask for what is there now.
        this.state.records[key] = { ...rec, approval: { ...rec.approval, state: 'changed', at: this.p.now(), generation: rec.approval.generation + 1 } }
        this.save()
        if (d?.manifest && d.bundle) void this.ask(d, true)
        return
      }
      this.p.snapshot(hash, bytes)
    }
    this.state.records[key] = { ...rec, approval: { ...rec.approval, state: decision, at: this.p.now(), generation: rec.approval.generation + 1 } }
    this.save()
    this.p.log.info(`monitor ${key}: ${decision} (bundle ${hash.slice(0, 12)}, card ${cardId})`)
  }

  /** Scheduler pass: re-check bundles, offer what is due, run delivery timers. */
  tick(): void {
    const now = this.p.now()
    for (const d of this.discover()) {
      const rec = this.state.records[d.key]
      if (!d.manifest || !d.bundle) { if (rec?.approval?.state === 'approved') this.p.health(d.key, 'invalid', d.errors.join('; ')); continue }
      if (rec?.approval?.state === 'pending') void this.reconcile(d)
      if (!rec?.approval || rec.approval.state !== 'approved') continue
      if (rec.approval.bundleHash !== d.bundle.hash) {
        // Any change to the manifest, the script or a bundle file stops it and asks again.
        this.state.records[d.key] = { ...rec, approval: { ...rec.approval, state: 'changed', generation: rec.approval.generation + 1 } }
        this.save()
        void this.ask(d, true)
        continue
      }
      if (!rec.paused) {
        const due = this.p.scheduler.dueOccurrence(d.manifest.schedule, d.manifest.tz, rec.lastScheduledFor, now, rec.approval.at)
        if (due) this.p.scheduler.offer({ key: d.key, projectId: d.projectId, scheduledFor: due.scheduledFor, generation: rec.approval.generation, reason: due.reason, resourceLock: d.manifest.resourceLock })
      }
      this.runTimers(d, rec, now)
    }
  }

  private runTimers(d: DiscoveredMonitor, rec: MonitorRecord, now: number): void {
    void this.respond(d).catch((err) => this.p.log.warn(`monitor responder: ${String(err)}`))
    // Shadow re-derives from its simulated delivery state, exactly as live does from the real one.
    const timers = d.manifest!.shadow ? deliveryTick(shadowView(rec), d.manifest!, now, d.projectName) : this.p.delivery.tick(rec, d.manifest!, now)
    for (const intent of timers) void this.perform(d, intent)
  }

  /** Run now (the human, or the lead via MCP): through the same queue, never around it. */
  runNow(projectId: string, name: string): { ok: true } | { ok: false; error: string } {
    const key = monitorKey(projectId, name)
    const rec = this.state.records[key]
    if (rec?.approval?.state !== 'approved') return { ok: false, error: 'only an approved monitor runs' }
    const d = this.discover({ projectId }).find((x) => x.stem === name)
    if (!d?.manifest) return { ok: false, error: 'manifest missing or invalid' }
    this.p.scheduler.offer({ key, projectId, scheduledFor: this.p.now(), generation: rec.approval.generation, reason: 'run-now', resourceLock: d.manifest.resourceLock })
    return { ok: true }
  }

  /** Settings → Monitors (IPC). Returns at once with the record the pause or resume leads to. A pause that has visible
   *  rows to withdraw (or runs behind another row action of this monitor) finishes after this returns, through the
   *  intent log (`rowAction`); a failure there is logged and its intent stays pending. */
  setPaused(projectId: string, name: string, paused: boolean): MonitorRecord | null {
    const key = monitorKey(projectId, name)
    const rec = this.state.records[key]
    if (!rec) return null
    if (!paused) return this.resume(key)
    if (!this.actions.has(key) && !this.liveRows(rec).length && !this.intentsOf(key).length) return this.commitRows(key, [], 'pause')
    const resumes = this.resumes.get(key) ?? 0
    void this.serialize(key, () => this.rowAction(key, 'pause', null, resumes)).then((r) => { if (!r.ok) this.p.log.warn(`monitor ${key}: pause not done: ${r.error}`) },
      (err) => this.p.log.warn(`monitor ${key}: pause not done: ${err instanceof Error ? err.message : String(err)}`))
    return { ...rec, paused: true }
  }

  /** 438 r2: a resume re-evaluates at once: an incident still failing raises one row now, unless the founder's own Dismiss
   *  or a running Snooze holds it. A pause still pending in the intent log is dropped (the founder resumed). r5: the
   *  resume itself is saved at once (setPaused answers with it); a Pause queued or in flight before it sees the resume
   *  when it commits (`resumes`, and its intents are gone) and applies nothing; the re-evaluation takes its turn in the
   *  monitor's queue, after them. */
  private resume(key: string): MonitorRecord {
    const rec = this.state.records[key], now = this.p.now()
    const next: MonitorRecord = { ...rec, paused: false, approval: rec.approval ? { ...rec.approval, generation: rec.approval.generation + 1 } : null,
      incidents: rec.paused ? Object.fromEntries(Object.entries(rec.incidents).map(([id, inc]) =>
        [id, inc.state !== 'resolved' && inc.deadlineAt > now ? { ...inc, deadlineAt: now } : inc])) : rec.incidents }
    // r6: only the Pause's effect is cancelled; its withdraw obligation stays until the clear is confirmed.
    const intents = Object.fromEntries(Object.entries(this.state.rowIntents ?? {}).map(([id, i]) =>
      [id, i.monitorKey === key && i.verb === 'pause' && effectOf(i) === 'pending' ? { ...i, effect: 'cancelled' as const } : i]))
    this.commitState({ ...this.state, records: { ...this.state.records, [key]: next }, rowIntents: intents })
    this.resumes.set(key, (this.resumes.get(key) ?? 0) + 1)
    if (rec.paused) void this.serialize(key, async () => { this.reevaluate(key); return { ok: true } })
    return next
  }

  /** Run a monitor's timers now (a resume, or a cancelled pause that had already withdrawn rows). */
  private reevaluate(key: string): void {
    const rec = this.state.records[key]
    if (!rec || rec.paused) return
    const d = this.discover({ projectId: rec.projectId }).find((x) => x.stem === rec.name)
    if (d?.manifest && d.bundle && rec.approval?.state === 'approved' && rec.approval.bundleHash === d.bundle.hash) this.runTimers(d, rec, this.p.now())
  }

  /** 438: the founder's Pause monitor / Snooze 2 h / Dismiss on a monitor incident's Needs-you row (host.ts registers the
   *  toast action). It resolves once the row is really withdrawn and the verb committed (r4: through the intent log). */
  async founderAction(verb: MonitorIncidentVerb, incidentId: string, episode: number, round = 0): Promise<Done> {
    const key = monitorKeyOfIncident(incidentId)
    if (!this.state.records[key]) return { ok: false, error: 'monitor not found' }
    const resumes = this.resumes.get(key) ?? 0
    return this.serialize(key, () => this.rowAction(key, verb, verb === 'pause' ? null : { incidentId, episode, round }, resumes))
  }

  /** 438 r2: the toast-action handler host.ts registers under MONITOR_INCIDENT_ACTION. Its answer is what really happened
   *  (toast-actions.ts hands it to the row): a refusal carries its reason, and a throw (a failed save) rejects. */
  founderActionHandler(warn: (line: string) => void): (action: string) => Promise<true | { ok: false; reason: string }> {
    return async (action) => {
      const a = parseMonitorIncidentAction(action)
      if (!a) return { ok: false, reason: 'the action could not be read' }
      const r = await this.founderAction(a.verb, a.incidentId, a.episode, a.round)
      if (r.ok) return true
      warn(`monitor incident ${a.verb} (${a.incidentId}#${a.episode}): ${r.error}`)
      return { ok: false, reason: r.error }
    }
  }

  /*
   * 438 r4: the row actions' intent log (PM design after Quill's r3 review). An action
   *   1. SAVES an intent per visible row it takes ({ incidentId, episode, round, rowId, verb, at }, `state.rowIntents`),
   *      the record untouched, so the row's identity is never lost;
   *   2. awaits each row's withdrawal;
   *   3. commits against the CURRENT state: an incident still in the same episode and still open gets the verb; one that
   *      recovered or moved to a newer episode keeps what it has now (its row is gone, or belongs to the new episode).
   *      Then it saves and clears those intents in the same write.
   * Any failure answers ok:false (a failed save rejects) and leaves the intents pending: a retry, after a reload too,
   * withdraws the saved rowId. At start, pending intents are retried once (`resumeIntents`). One action at a time per
   * monitor (`serialize`).
   * r5 (Quill's r4 review, PM rulings): the withdrawal clears the SAVED rowId through delivery, whatever the incident's
   * current episode, and only its 'cleared' / 'gone' answer lets the intent go (a no-op or a throw keeps it). The commit
   * re-reads the log: an intent no longer there (a Resume dropped a pending Pause) applies nothing, and a Pause issued
   * before a later Resume (`resumes`) never sets `paused`. A row such a cancelled Pause did withdraw is recorded as gone
   * with no hold, so a still-failing incident raises a new round at once.
   * r6 (Quill's r5 review, PM ruling): an intent holds two independent obligations, `effect` and `withdraw`. A Resume
   * cancels only a pending Pause's effect; its withdraw obligation stays (a reload retries it) until delivery confirms
   * the clear, and is marked done in the log as soon as it is. The intent is deleted only when both are settled. A
   * Dismiss or Snooze on an older episode's row clears that row by identity (its rowId: the episode and the round its
   * buttons carry) through the same log, instead of answering "stale episode"; the newer episode is left alone.
   */
  private async rowAction(key: string, verb: MonitorIncidentVerb, target: { incidentId: string; episode: number; round?: number } | null, resumes: number): Promise<Done> {
    const rec = this.state.records[key]
    if (!rec) return { ok: false, error: 'monitor not found' }
    if (verb === 'pause' && this.resumedSince(key, resumes)) return { ok: false, error: 'the monitor was resumed meanwhile' }
    const now = this.p.now()
    // The rows this action takes: those still pending from an earlier attempt (their saved rowId), then the visible ones.
    const mine = (i: { incidentId: string; episode: number }) => !target || (i.incidentId === target.incidentId && i.episode === target.episode)
    const logged = this.intentsOf(key).filter(mine)
    // A target's own ask revives the effect (as the verb asked now); a new Pause revives a cancelled Pause's effect.
    const intents: RowIntent[] = logged.map((i) => (target ? { ...i, verb, effect: 'pending' } : verb === 'pause' && i.verb === 'pause' ? { ...i, effect: 'pending' } : i))
    if (target && !logged.length) {
      const inc = rec.incidents[target.incidentId]
      if (!inc) return { ok: false, error: 'incident not found' }
      if (inc.episode < target.episode) return { ok: false, error: 'stale episode' }
      if (inc.episode > target.episode) {
        // r6: an older episode's row: withdraw it by identity, through the log like any other row.
        const round = target.round ?? 0
        intents.push({ monitorKey: key, incidentId: target.incidentId, episode: target.episode, round, rowId: needsYouKey({ id: target.incidentId, episode: target.episode }, round), verb, at: now })
      }
    }
    for (const inc of this.liveRows(rec)) {
      if (!mine({ incidentId: inc.id, episode: inc.episode })) continue
      const round = inc.needsYouRound ?? 0, rowId = needsYouKey(inc, round)
      if (!intents.some((i) => i.rowId === rowId)) intents.push({ monitorKey: key, incidentId: inc.id, episode: inc.episode, round, rowId, verb, at: now })
    }
    if (intents.length) this.commitState({ ...this.state, rowIntents: { ...this.state.rowIntents, ...Object.fromEntries(intents.map((i) => [i.rowId, i])) } })
    const w = await this.withdrawAll(key, intents)
    if (!w.ok) return w
    const next = this.commitRows(key, intents, verb, target, resumes, verb === 'pause')
    if (verb === 'pause' && !next.paused) {
      this.reevaluate(key)
      return { ok: false, error: 'the monitor was resumed meanwhile' }
    }
    this.p.log.info(`monitor ${key}: ${target ? `${target.incidentId}#${target.episode} ` : ''}${verb === 'snooze' ? 'snoozed 2 h' : verb === 'pause' ? 'paused' : 'dismissed'} by the founder`)
    return { ok: true }
  }

  /** r4 step 3: apply the verb against the current state, save, and clear the intents, in one write (throws if it fails).
   *  r5: only the intents still in the log count (re-read here); a Resume since `resumes` cancels the pause. r6: an
   *  intent whose effect the log now marks cancelled applies nothing; every intent here has its withdrawal confirmed, so
   *  with its effect applied or cancelled both obligations are settled and it goes. `pauseMonitor`: this command pauses
   *  the monitor (a Pause, or the start-up retry of one), unless a Resume came since or cancelled all its row effects. */
  private commitRows(key: string, intents: RowIntent[], verb: MonitorIncidentVerb, target: { incidentId: string; episode: number } | null = null,
    resumes = this.resumes.get(key) ?? 0, pauseMonitor = verb === 'pause'): MonitorRecord {
    let next = this.state.records[key]
    const now = this.p.now()
    const effective = (i: RowIntent) => { const s = this.state.rowIntents?.[i.rowId]; return !!s && effectOf(s) === 'pending' && s.verb === i.verb && s.at === i.at }
    const live = intents.filter(effective), cancelled = intents.filter((i) => !effective(i))
    const pauses = intents.filter((i) => i.verb === 'pause')
    const pauseNow = pauseMonitor && !this.resumedSince(key, resumes) && (!pauses.length || pauses.some(effective))
    const targets = [...live.map((i) => ({ incidentId: i.incidentId, episode: i.episode, verb: i.verb })), ...(target ? [{ ...target, verb }] : []),
      // A cancelled intent whose row was withdrawn: that row is gone, with no hold of its own (as a Pause takes it).
      ...cancelled.map((i) => ({ incidentId: i.incidentId, episode: i.episode, verb: 'pause' as const }))]
    const done = new Set<string>()
    for (const t of targets) {
      if (done.has(`${t.incidentId}#${t.episode}`)) continue
      done.add(`${t.incidentId}#${t.episode}`)
      const inc = next.incidents[t.incidentId]
      // Recovered, or a newer episode: keep what it has now.
      if (!inc || inc.episode !== t.episode || inc.state === 'resolved') continue
      const r = founderAct(next, t.verb === 'pause' ? 'pause' : t.verb, t.incidentId, t.episode, now)
      if (r.ok) next = r.record
    }
    // A pause bumps the generation, so a run already in flight is dropped when it finishes.
    if (pauseNow) next = { ...next, paused: true, approval: next.approval ? { ...next.approval, generation: next.approval.generation + 1 } : null }
    const rowIntents = { ...this.state.rowIntents }
    for (const i of intents) delete rowIntents[i.rowId]
    this.commitState({ ...this.state, records: { ...this.state.records, [key]: next }, rowIntents })
    return next
  }

  /** r4 step 5: at start, every pending intent is retried once (withdraw, then commit as above); a failure leaves it
   *  pending, its row still visible and clearable. In the monitor's queue, like every other command. */
  private resumeIntents(): void {
    for (const key of new Set(Object.values(this.state.rowIntents ?? {}).map((i) => i.monitorKey))) {
      const resumes = this.resumes.get(key) ?? 0
      void this.serialize(key, async () => {
        const intents = this.intentsOf(key)
        if (!this.state.records[key] || !intents.length) return { ok: true } as Done
        const w = await this.withdrawAll(key, intents)
        if (!w.ok) return w
        const pause = intents.some((i) => i.verb === 'pause')
        const next = this.commitRows(key, intents, pause ? 'pause' : intents[0].verb, null, resumes, pause)
        if (pause && !next.paused) this.reevaluate(key)
        return { ok: true } as Done
      }).then((r) => { if (!r.ok) this.p.log.warn(`monitor ${key}: pending row actions still pending: ${r.error}`) },
        (err) => this.p.log.warn(`monitor ${key}: pending row actions still pending: ${err instanceof Error ? err.message : String(err)}`))
    }
  }

  /** r6: each intent's withdraw obligation, in turn: skipped when the log already says done; marked done in the log as
   *  soon as delivery confirms it (a failed save throws, and the obligation stays pending). */
  private async withdrawAll(key: string, intents: RowIntent[]): Promise<Done> {
    for (const i of intents) {
      if (this.state.rowIntents?.[i.rowId]?.withdraw === 'done') continue
      const w = await this.withdraw(key, i)
      if (!w.ok) return w
      const s = this.state.rowIntents?.[i.rowId]
      if (s) this.commitState({ ...this.state, rowIntents: { ...this.state.rowIntents, [i.rowId]: { ...s, withdraw: 'done' } } })
    }
    return { ok: true }
  }

  /** r5: a Resume came after the command that captured `resumes`. */
  private resumedSince(key: string, resumes: number): boolean { return (this.resumes.get(key) ?? 0) !== resumes }

  private intentsOf(key: string): RowIntent[] { return Object.values(this.state.rowIntents ?? {}).filter((i) => i.monitorKey === key) }
  private liveRows(rec: MonitorRecord): MonitorIncident[] {
    return Object.values(rec.incidents).filter((inc) => inc.state !== 'resolved' && !!inc.needsYou && !inc.needsYou.clearedAt)
  }

  /** Persist a whole new state, then adopt it: a failed save throws and memory is untouched. */
  private commitState(next: MonitorsState): void { this.p.save(next); this.state = next }

  /** One command at a time per monitor (row actions, a Pause, a Resume's re-evaluation, the start-up retry); `actions`
   *  holds the monitors with one in flight, `resumes` counts each monitor's Resumes (r5: what a queued Pause checks). */
  private chains = new Map<string, Promise<unknown>>()
  private actions = new Map<string, number>()
  private resumes = new Map<string, number>()
  private serialize(key: string, fn: () => Promise<Done>): Promise<Done> {
    this.actions.set(key, (this.actions.get(key) ?? 0) + 1)
    const run = (this.chains.get(key) ?? Promise.resolve()).then(fn).finally(() => {
      const n = (this.actions.get(key) ?? 1) - 1
      if (n) this.actions.set(key, n); else this.actions.delete(key)
    })
    this.chains.set(key, run.catch(() => {}))
    return run
  }

  /** Clear one raised row by its saved identity and wait for it. Delivery only reads the record here. r5: done only when
   *  delivery answers 'cleared' or 'gone'. */
  private async withdraw(key: string, i: Pick<RowIntent, 'incidentId' | 'episode' | 'round' | 'rowId'>): Promise<Done> {
    try {
      const r = await this.p.delivery.dispatch(this.state.records[key], { kind: 'needs-you-withdraw', incidentId: i.incidentId, episode: i.episode, round: i.round, rowId: i.rowId },
        (fn) => fn(this.state.records[key]))
      if (r === 'cleared' || r === 'gone') return { ok: true }
      this.p.log.warn(`monitor ${key}: needs-you-withdraw of ${i.rowId} did nothing`)
      return { ok: false, error: 'the row could not be withdrawn (delivery did not clear it)' }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      this.p.log.warn(`monitor ${key}: needs-you-withdraw failed: ${reason}`)
      return { ok: false, error: `the row could not be withdrawn (${reason})` }
    }
  }

  ack(projectId: string, name: string, incidentId: string, episode: number, by: { paneId: string | null; human: boolean }): { ok: true; leaseUntil: number } | { ok: false; error: string } {
    const key = monitorKey(projectId, name)
    const rec = this.state.records[key]
    const d = this.discover({ projectId }).find((x) => x.stem === name)
    if (!rec || !d?.manifest) return { ok: false, error: `no monitor ${name} in this project` }
    // Shadow: the recorded lead is the SIMULATED one, so authorize against shadowView; only the accepted lease (the
    // incident's `ack`) goes onto the real incident, whose lead/receipt/Needs-you stay live's own (empty) fields.
    const r = this.p.delivery.ack(d.manifest.shadow ? shadowView(rec) : rec, d.manifest, incidentId, episode, by, this.p.now())
    if (!r.ok) return r
    const inc = rec.incidents[incidentId]
    this.state.records[key] = d.manifest.shadow ? { ...rec, incidents: { ...rec.incidents, [incidentId]: { ...inc, ack: r.record.incidents[incidentId].ack } } } : r.record
    this.save()
    return { ok: true, leaseUntil: r.leaseUntil }
  }

  /** Called by the scheduler queue for one job. */
  async execute(job: { key: string; scheduledFor: number; generation: number }): Promise<void> {
    const d = this.discover().find((x) => x.key === job.key)
    const rec = this.state.records[job.key]
    if (!d?.manifest || !d.bundle || !rec?.approval || rec.approval.state !== 'approved' || rec.approval.generation !== job.generation || rec.paused) return
    const m = d.manifest
    const snap = this.p.snapshot(rec.approval.bundleHash, d.bundle.files)
    if (!this.p.verifySnapshot(snap, m, rec.approval.bundleHash, d.bundle.files.map((f) => f.rel))) {
      this.p.health(job.key, 'snapshot', 'the approved snapshot no longer matches its hash; not run')
      return
    }
    const stdin: MonitorStdin = { cursor: rec.cursor, pendingEntities: pendingEntities(rec, m), scheduledFor: new Date(job.scheduledFor).toISOString(), periodOf: this.p.periodOf(job.scheduledFor, m.tz, m.period) }
    const ran = await this.p.run({ manifest: m, snapshotRoot: snap, projectRoot: d.root, projectId: d.projectId, stdin })
    const outcome: RunOutcome = { runId: `mr_${this.p.newId()}`, generation: job.generation, scheduledFor: job.scheduledFor, startedAt: ran.startedAt, durationMs: ran.durationMs, result: ran.result }
    // Re-read: the record may have changed (ack, pause, approval) while the script ran.
    const latest = this.state.records[job.key] ?? rec
    const { record, intents } = applyRun(latest, m, outcome, { now: this.p.now(), projectName: d.projectName, clock: (ms) => this.p.clock(ms, m.tz) })
    this.state.records[job.key] = record
    this.save() // durable BEFORE any effect
    await this.respond(d)
    for (const intent of intents) await this.perform(d, intent, outcome, stdin.periodOf)
  }

  /** Admission + durable claim are synchronous, before launch can yield to another tick. */
  private async respond(d: DiscoveredMonitor): Promise<void> {
    const action = d.manifest?.onFailure, port = this.p.responder
    if (!action || !port || d.manifest?.shadow) return
    for (const id of Object.keys(this.state.records[d.key]?.incidents ?? {})) {
      const rec = this.state.records[d.key], inc = rec?.incidents[id]
      if (!inc || inc.state === 'resolved' || inc.responder || rec.paused || rec.approval?.state !== 'approved' || rec.approval.bundleHash !== d.bundle?.hash) continue
      const input = { key: `${d.key}|${id}#${inc.episode}`, projectId: d.projectId, root: d.root, name: d.manifest!.name, action, detail: inc.failureOutput ?? inc.detail, incidentId: id, episode: inc.episode }
      const hold = port.admit(input)
      if (hold) continue // retry on a later approved tick; no claim was consumed
      const claim = { state: 'claimed' as const, at: this.p.now() }
      const update = (responder: NonNullable<MonitorRecord['incidents'][string]['responder']>) => {
        const current = this.state.records[d.key], latest = current.incidents[id]
        if (latest?.episode !== inc.episode) return
        this.commitState({ ...this.state, records: { ...this.state.records, [d.key]: { ...current, incidents: { ...current.incidents, [id]: { ...latest, responder } } } } })
      }
      update(claim)
      try {
        const result = await port.spawn(input)
        update({ ...claim, state: 'started', paneId: result.paneId })
      } catch (err) {
        update({ ...claim, state: 'failed', error: String(err).slice(0, 400) })
        this.p.health(d.key, 'responder-failed', String(err))
      }
    }
  }

  private async perform(d: DiscoveredMonitor, intent: MonitorIntent, outcome?: RunOutcome, defaultPeriodOf?: string): Promise<void> {
    const m = d.manifest!
    if (m.shadow && intent.kind === 'arrive') { this.p.shadowLog({ key: d.key, at: this.p.now(), intent }); return }
    try {
      if (m.shadow && 'incidentId' in intent) {
        // Live delivery's own rules (settling, deadline, lease, backoff, dedupe) over recording ports and a simulated,
        // persisted delivery state: the comparison shows what live would do, when it would do it.
        const rec = this.state.records[d.key]
        if (!rec) return
        const shadow = await this.shadowDelivery(d.key)
        await shadow.dispatch(shadowView(rec), intent, (fn) => {
          const cur = this.state.records[d.key] ?? rec
          const view = fn(shadowView(cur))
          this.state.records[d.key] = withShadowState(cur, view)
          this.save()
          return view
        })
        return
      }
      switch (intent.kind) {
        case 'publish-report':
          this.p.publish({
            projectId: d.projectId, projectName: d.projectName, name: m.name, title: m.title, period: m.period,
            periodOf: intent.card.periodOf ?? defaultPeriodOf ?? null, at: new Date(intent.scheduledFor),
            card: { status: intent.status, summary: intent.card.summary, kpis: intent.card.kpis, anomalies: intent.card.anomalies, tables: intent.card.tables,
              runId: intent.runId, durationMs: outcome?.durationMs ?? 0, scheduledFor: new Date(intent.scheduledFor).toISOString() },
          })
          return
        case 'arrive':
          this.p.arrive({ projectId: d.projectId, name: m.name, rule: intent.rule, title: intent.title, lines: intent.lines, eventIds: intent.eventIds })
          return
        case 'health':
          this.p.health(intent.monitorKey, intent.code, intent.detail)
          return
        default: {
          const rec = this.state.records[d.key]
          if (!rec) return
          await this.p.delivery.dispatch(rec, intent, (fn) => { const next = fn(this.state.records[d.key] ?? rec); this.state.records[d.key] = next; this.save(); return next })
        }
      }
    } catch (err) {
      this.p.log.warn(`monitor ${d.key}: ${intent.kind} failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  private shadowDelivery(key: string): Promise<MonitorDelivery> {
    let made = this.shadows.get(key)
    if (!made) {
      made = this.p.delivery.leads().then((leads) => new MonitorDelivery(this.recorder(key, leads)))
      made.catch(() => this.shadows.delete(key))
      this.shadows.set(key, made)
    }
    return made
  }

  /** Delivery ports that only record: each would-be effect logged once (persisted marker, saved before the line). */
  private recorder(key: string, leads: LeadLookup): DeliveryPorts {
    const once = (identity: string, intent: Extract<MonitorIntent, { incidentId: string }>, lead: LeadRef | null) => {
      const rec = this.state.records[key]
      if (!rec) return
      const mark = `${identity}:${intent.kind}`
      if (rec.shadowLogged?.[mark] !== undefined) return
      const kept = Object.entries(rec.shadowLogged ?? {}).filter(([k]) => rec.incidents[k.slice(0, k.lastIndexOf('#'))] !== undefined)
      this.state.records[key] = { ...rec, shadowLogged: { ...Object.fromEntries(kept), [mark]: this.p.now() } }
      this.save()
      this.p.shadowLog({ key, at: this.p.now(), intent, ...(lead ? { lead: lead.name } : {}) })
    }
    // 438: a re-raised row's identity ends `~<round>` (needsYouKey); the episode is the number before it.
    const split = (identity: string) => ({ incidentId: identity.slice(0, identity.lastIndexOf('#')), episode: parseInt(identity.slice(identity.lastIndexOf('#') + 1), 10) })
    return {
      ...leads,
      now: () => this.p.now(),
      sendLead: async (lead, text, meta) => {
        once(meta.incidentKey, { kind: 'lead-message', ...split(meta.incidentKey), text }, lead)
        return { id: meta.key, status: 'delivered' }
      },
      resolved: async (lead, text, k) => {
        const identity = k.slice(0, k.lastIndexOf(':'))
        once(identity, { kind: 'lead-resolved', ...split(identity), text }, lead)
      },
      raise: ({ incidentId: identity, title, detail }) => {
        once(identity, { kind: 'needs-you-raise', ...split(identity), title, detail }, null)
        return `shadow:${identity}`
      },
      clear: (identity) => { once(identity, { kind: 'needs-you-clear', ...split(identity) }, null) },
    }
  }

  /** For Settings → Monitors and `workspace.monitors.list`. */
  list(filter: { projectId?: string } = {}): MonitorListRow[] {
    return this.discover(filter).map((d) => {
      const rec = this.state.records[d.key]
      const m = d.manifest
      return {
        key: d.key, projectId: d.projectId, projectName: d.projectName, name: d.stem, title: m?.title ?? d.stem, valid: !!m && !!d.bundle, errors: d.errors,
        schedule: m ? (m.schedule.kind === 'every' ? `every ${m.schedule.minutes} min` : `${m.schedule.expr} (${m.tz})`) : null,
        approval: rec?.approval?.state ?? 'none', paused: !!rec?.paused, lastRun: rec?.runs.at(-1) ?? null,
        nextRuns: m && rec?.approval?.state === 'approved' && !rec.paused ? this.nextRuns(m, 1) : [],
        openIncidents: rec ? Object.values(rec.incidents).filter((i) => i.state !== 'resolved').length : 0,
        notPinned: d.bundle?.notPinned ?? [],
        ...(m?.onFailure ? { responders: Object.values(rec?.incidents ?? {}).filter((i) => i.state !== 'resolved').map((i) => ({
          incidentId: i.id, episode: i.episode, state: i.responder?.state ?? 'waiting' as const,
          ...(i.responder?.paneId ? { paneId: i.responder.paneId } : {}), ...(i.responder?.error ? { error: i.responder.error } : {}),
        })) } : {}),
      }
    })
  }

  recordOf(key: string): MonitorRecord | null { return this.state.records[key] ?? null }
}

function safeJson(s: string): unknown { try { return JSON.parse(s) } catch { return null } }

/** The record as shadow delivery sees it: each incident carries the SIMULATED lead/receipt/Needs-you of its episode. */
export function shadowView(rec: MonitorRecord): MonitorRecord {
  const incidents = Object.fromEntries(Object.entries(rec.incidents).map(([id, inc]) => {
    const s = rec.shadowDelivery?.[id]
    const same = s && s.episode === inc.episode
    return [id, { ...inc, lead: same ? s.lead : null, delivery: same ? s.delivery : null, needsYou: same ? s.needsYou : null }]
  }))
  return { ...rec, incidents }
}

/** Keep only the simulated delivery fields of `view`; the real incidents stay untouched. */
function withShadowState(rec: MonitorRecord, view: MonitorRecord): MonitorRecord {
  const shadowDelivery: Record<string, ShadowDeliveryState> = {}
  for (const [id, inc] of Object.entries(view.incidents)) {
    if (rec.incidents[id]) shadowDelivery[id] = { episode: inc.episode, lead: inc.lead, delivery: inc.delivery, needsYou: inc.needsYou }
  }
  return { ...rec, shadowDelivery }
}

/** Plain-language rule outcomes for the preview ("First complete run sets the baseline · 0 arrivals"). */
export function describeIntents(intents: MonitorIntent[], baselined: boolean): string[] {
  const out: string[] = []
  const arrivals = intents.filter((i): i is Extract<MonitorIntent, { kind: 'arrive' }> => i.kind === 'arrive')
  if (!baselined) out.push('First complete run sets the baseline · 0 arrivals')
  for (const a of arrivals) out.push(`Would arrive: ${a.title}`)
  for (const i of intents) {
    if (i.kind === 'lead-message') out.push(`Would open an incident and message the project's lead (${i.incidentId.split('|').slice(1).join(' ')})`)
    if (i.kind === 'needs-you-raise') out.push(`Would raise Needs you (${i.title})`)
    if (i.kind === 'health') out.push(`Health: ${i.detail}`)
  }
  const pub = intents.find((i) => i.kind === 'publish-report') as Extract<MonitorIntent, { kind: 'publish-report' }> | undefined
  if (pub) out.push(`Card: ${pub.status} (${statusSeverity(pub.status)}) · ${pub.card.kpis.length} KPIs · ${pub.card.events.length} events`)
  out.push('Executed nothing · cursor untouched')
  return out
}
