import { laneEndWords, laneNoticeAudience, laneWaiver } from '../../../shared/lanes'
import type { WakeDigest } from './open-work'
import { approxTokens, type LaneRecord } from './schema'

/**
 * Lead events (tmp/next154/lead-events/BRIEF.md): the lead — the pane that
 * opened a lane — hears what changes its next move without reading the inbox
 * file. Pure pieces plus one small coalescing bus over injected ports:
 *
 *  - `LEAD_ROUTES`: which lane events reach the lead (and which never do);
 *  - `leadLine`: one plain line per event, ≤ 80 tokens, pointers only;
 *  - `LeadBus`: events to the same lead within 60 s are sent as ONE message,
 *    through the draft-safe inbox (WS-027 r8–r11: a working pane takes it at a
 *    hook boundary, an idle one only into an untouched composer, a touched one
 *    parks and redelivers on idle). A lead pane that is gone or archived gets
 *    nothing typed; the event stays in the digest for `workspace.lanes.watch`
 *    (548: except a move only it can make, `mustWake`, which wakes it);
 *  - the DIGEST: every lead event, with a cursor, whether or not it was sent.
 *    With a `digest` port it survives a restart (s2): loaded once, saved after
 *    every change; events still pending when the app stopped load as `held`.
 */

export type LeadEventKind =
  | 'delivered' | 'passed' | 'failed' | 'escalated' | 'stalled' | 'staged' | 'shipped'
  | 'judge-decided'
  /** 482: one nudge per (rule, state): passed too long, no brief delivered, working with no delivery. */
  | 'nudge' | 'review-unavailable'
  /** 667d: not a lane event. A note that was OWED to this lead (the Secretary refused it, or a failed hand-off) and
   *  could not be sent after every retry: kept here with its full text, `delivery: 'failed'`, so lanes.watch has it. */
  | 'note'

/** The routing table. `true` = the lead is told; everything else is the owner's / reviewer's / integrator's business. */
export const LEAD_ROUTES: Record<string, boolean> = {
  assigned: false, working: false, reviewing: false, 'gate-passed': false, 'gate-failed': false, dropped: false,
  delivered: true, passed: true, failed: true, escalated: true, stalled: true, staged: true, shipped: true,
  // Founder-facing gates are judge cards to the founder; the lead only hears the OUTCOME (brief §4).
  'judge-posted': false, 'judge-decided': true,
  nudge: true, 'review-unavailable': true,
  // 667d: a kept note is written by the bus itself (`keepNote`), never emitted for a lane.
  note: false,
}

export const LEAD_LINE_BUDGET = 80
export const LEAD_COALESCE_MS = 60_000
export const LEAD_SOURCE = 'lanes'

export interface LeadEvent {
  seq: number
  at: number
  laneId: string
  project: string | null
  release: number | null
  leadPaneId: string
  kind: LeadEventKind
  line: string
  /** 548: a move only this lead can make (`mustWake`): a sleeping lead is woken for it. */
  wake?: boolean
  /** Where the line went: sent in a message, parked behind a draft, held (lead pane gone / archived), or failed.
   *  656: `inbox` = kept for the lead's next message for something else (a quiet nudge); never a wake of its own.
   *  667: `secretary` = handed to the project's Secretary instead of the lead (routine; still in the lead's lanes.watch).
   *  667c: `batched` = the lead's, waiting for its batch deadline (`dueAt`); owed until the lead has it. */
  delivery: 'pending' | 'delivered' | 'parked' | 'held' | 'failed' | 'inbox' | 'secretary' | 'batched'
  /** 656: a nudge that is not due. 667c: with a Secretary it is the Secretary's; its fallback is the lead's inbox. */
  quiet?: boolean
  /** 667c: a `batched` line is owed to the lead by this time (kept on disk, so a restart still pays it). */
  dueAt?: number
}

const short = (sha: string | null) => (sha ? sha.slice(0, 8) : '?')

export function leadLine(r: LaneRecord, kind: LeadEventKind, extra?: { reason?: string; choice?: string; cardTitle?: string }): string {
  const base = (() => {
    switch (kind) {
      case 'delivered': return `${r.id} delivered r${r.round} by ${r.owner.name ?? 'owner'} (${short(r.artifacts.sha)}); gate + review started`
      // 694 5a (697): only a real (same-provider) waiver is said; a "reviewer unavailable" note never is.
      case 'passed': return `${r.id} PASSED r${r.round}${laneWaiver(r) ? '; cross-model review waived (same provider)' : ''}; integrator ${r.integrator ? 'briefed' : 'none — stage it yourself'}`
      // 449: a delivery that did not apply / merge was never reviewed: a rebase, never "FAIL".
      case 'failed': return r.rebase && r.required[0]?.startsWith('rebase:')
        ? `${r.id} rebase r${r.round} (no review round spent): ${r.required[0].slice('rebase: '.length)}; owner ${r.rebase.told === r.rebase.key ? 'already told' : 'briefed'}`
        : `${r.id} FAIL r${r.round}: ${r.required[0] ?? 'see review'}${r.required.length > 1 ? ` (+${r.required.length - 1})` : ''}; owner briefed`
      case 'escalated': return `${r.id} ESCALATED after ${r.maxRounds} rounds — needs a decision: ${r.artifacts.review ?? ''}`
      case 'review-unavailable': return `${r.id}: ${extra?.reason ?? 'reviewer unavailable: workspace.lanes.assignReviewer({ id, paneId, slot: "primary" })'}`
      case 'stalled': return `${r.id} stalled: ${extra?.reason ?? r.stalled ?? '?'}`
      case 'staged': return `${r.id} staged`
      // 694 5a: merged is not released: "merged …" or "released in release347 …" (a lane shipped by hand, or an older record).
      case 'shipped': return `${r.id} ${laneEndWords(r) ?? 'merged'}${r.shippedIn ? ` ${r.shippedIn.sha.slice(0, 9)}` : ''}`
      case 'judge-decided': return `${r.id}: founder decided "${extra?.cardTitle ?? 'gate'}" → ${extra?.choice ?? '?'}`
      case 'nudge': return `nudge: ${extra?.reason ?? r.id}`
      case 'note': return extra?.reason ?? r.id
    }
  })()
  // ≤ 80 tokens (chars/3): trim the tail, never the lane id at the front.
  const max = LEAD_LINE_BUDGET * 3
  return base.length <= max ? base : `${base.slice(0, max - 1)}…`
}

/** 548: the lead has to act and nobody else will tell it: an escalation, or a pass or stage where it is the integrator or
 *  there is none. Anything else waits in the digest for a sleeping lead (a separate integrator is briefed by queueInput). */
export function mustWake(r: LaneRecord, kind: LeadEventKind): boolean {
  if (kind === 'escalated' || kind === 'review-unavailable') return true
  return (kind === 'passed' || kind === 'staged') && (!r.integrator || r.integrator.paneId === r.lead?.paneId)
}

/** 667: with a Secretary in the project, a FAIL, a stall and a due nudge reach the lead as one note at most this often.
 *  A rate limit, not a delay: the first one after a quiet half hour goes in the usual minute. */
export const LEAD_BATCH_MS = 30 * 60_000

/**
 * 667: who a lead line is for when its project has a Secretary (founder, 20 Nov: stop waking the lead for what needs no
 * decision). Decided here, by rule, never by a model: a line that needs the lead never passes through the Secretary.
 *  - `lead`: now. A move only the lead can make (`wake`: an escalation, a missing reviewer, a pass or stage nobody else
 *    will merge) and the human's decision on a card.
 *  - `batched`: the lead's, but nothing waits on the minute: a review FAIL (its owner is already briefed), a stall, a due
 *    nudge. One note at most every `LEAD_BATCH_MS`.
 *  - `secretary`: an outcome that changes nobody's next move: delivered, passed or staged with the integrator briefed,
 *    shipped, a rebase (no review round spent, owner briefed).
 */
export function leadAudience(e: Pick<LeadEvent, 'kind' | 'wake' | 'line' | 'quiet'>): 'lead' | 'batched' | 'secretary' {
  if (e.wake || e.kind === 'escalated' || e.kind === 'review-unavailable' || e.kind === 'judge-decided') return 'lead'
  // 667c: a nudge that is not due woke nobody before (it waited in the lead's inbox); the Secretary keeps it now.
  if (e.quiet) return 'secretary'
  if (e.kind === 'failed') return / rebase r\d+ \(no review round spent\)/.test(e.line) ? 'secretary' : 'batched'
  if (e.kind === 'stalled' || e.kind === 'nudge') return 'batched'
  return 'secretary'
}

export function formatSecretaryMessage(leadName: string, events: LeadEvent[], notes: readonly string[] = []): string {
  return `[lanes] for ${leadName} (the lead), handed to you instead of waking it. Routine: keep them, no reply needed.\n${[...events.map((e) => e.line), ...notes].map((l) => `- ${l}`).join('\n')}`
}

/**
 * 667c: who a finished-turn note is for when the lead's project has a Secretary. The lead's when its words say the
 * lead has something to do: not delivered, a failed verdict, a blocker, a question, a decision. Anything else (a plain
 * DELIVERED or DONE, a passing verdict, no words shown) is the Secretary's; the lead hears of it with its next message.
 * Errs toward the lead: an unclear line wakes it, as every note did before.
 */
export function noteAudience(text: string): 'lead' | 'secretary' {
  // 667c r2 (review r1, item 4): a finished line that shows no words (they were withheld: a path, a hash, a cut) says
  // nothing about how the work ended, so it is the lead's. `LeadBus.note(…, { lead: true })` carries a recorded failure.
  if (/^\[finished\]/.test(text) && !/^\[finished\][^:]*: \S/.test(text)) return 'lead'
  return /\bNOT DELIVERED\b|\bFAIL(S|ED|URE|ING)?\b|\bBLOCK(S|ED|ER|ING)?\b|\?|\bDECI(DE|SION)\b|\bNEEDS? (YOU|YOUR|THE LEAD|A LEAD)\b|\bCAN(NOT|'T| NOT)\b|\bESCALAT/i.test(text) ? 'lead' : 'secretary'
}

export interface LeadBusPorts {
  /** 667: does this lead's project have a Secretary (an enabled `secretary` perma agent)? Absent or false: every line
   *  goes to the lead exactly as before. */
  hasSecretary?(leadPaneId: string): boolean
  /** 667: hand routine lines to that Secretary (waking or starting it). Null = there is none after all. Anything but
   *  `delivered` or `parked` (its inbox keeps a parked message) sends the lines to the lead instead: never lost. */
  secretary?(leadPaneId: string, text: string): Promise<{ status: 'delivered' | 'parked' | 'failed'; detail: string } | null>
  /** Routine stalls use the attached helper; decisions still belong to the lead. */
  routineCoordinator?(paneId: string): string
  /** The lead pane's current state: null when gone; `archived` when it holds no process. */
  leadPane(paneId: string): { sessionId: string; archived: boolean; name: string } | null
  /** Draft-safe queueInput with source `lanes`. */
  send(sessionId: string, text: string): Promise<{ status: 'delivered' | 'parked' | 'failed'; detail: string }>
  now(): number
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(handle: unknown): void
  log?: { info(msg: string): void; warn(msg: string): void }
  /**
   * A lead pane that is archived or gone but bound to a perma agent (a train lead):
   * wake it and deliver the lines (docs/PLAN-TRAIN-LEAD.md s1). Resolve null when
   * the pane is not perma-bound — those lines are held as before.
   */
  wakeLead?(leadPaneId: string, text: string): Promise<{ status: 'delivered' | 'parked' | 'failed'; detail: string } | null>
  /** Persistence for the digest (s2). Optional: without it the digest lives for the session. */
  digest?: { load(): unknown[]; save(events: LeadEvent[]): void }
  /** 482: "My lanes" for this lead (≤ 15 lines), added to a message that wakes it at most once per `WAKE_DIGEST_EVERY_MS`.
   *  656: with a `key`, it is added only when the key changed since the lead last had it. */
  wakeDigest?(leadPaneId: string): string | WakeDigest | null
  /** 656: is this lane still open? An inbox line about a lane that closed meanwhile is not sent (it stays in lanes.watch). */
  laneOpen?(laneId: string): boolean
}

/** 482: a lead hears its "My lanes" digest with the first lane message after this long. 656: 30 min → 6 h, and only when
 *  it changed: the PM pane heard the same 15 lines on nearly every wake (BirdBite BigLead report, 18 Nov). */
export const WAKE_DIGEST_EVERY_MS = 6 * 3_600_000
/** 656: at most this many inbox lines ride one message; the rest are counted and stay in `lanes.watch`. */
export const INBOX_LINES_MAX = 8

/** 667c: how long a hand-over to the Secretary may stay unanswered before its lines go to the lead instead (starting an
 *  asleep Secretary at a full budget can take minutes). A late answer after that is a second copy, never a lost line. */
export const SECRETARY_HANDOFF_MS = 5 * 60_000
/** 667c: a batched line whose send failed is tried again this much later, at most `BATCH_RETRIES` times. */
export const BATCH_RETRY_MS = 5 * 60_000
export const BATCH_RETRIES = 6
/** 667c: at most this many notes the Secretary took are named in the lead's next message. */
export const TOOK_NOTES_MAX = 8

interface Slot { events: LeadEvent[]; notes: string[]; /** Notes the Secretary could not take: the lead's now. */ forced: Set<string>; /** Notes declared routine by their sender (`routine`): the Secretary's whatever their words. */ routine: Set<string>; /** 667c r2: notes the Secretary was handed and refused. Their sender was told they were taken, so they reach the lead even asleep. */ owed: Set<string>; timer: unknown; dueAt: number }

export class LeadBus {
  private seq = 0
  private digest: LeadEvent[] = []
  private pending = new Map<string, Slot>()
  /** 482: when each lead last got its wake digest (this session). */
  private digestAt = new Map<string, number>()
  /** 656: the key of the digest each lead last got (this session). */
  private digestKey = new Map<string, string>()
  /** 656 r2: inbox rows riding a send still in flight. A flush that overlaps it (its send unresolved) skips them, so a
   *  quiet line never rides two messages; the outcome releases them (`settleInbox`). In memory: a restart keeps `inbox`. */
  private claimed = new Set<LeadEvent>()
  /** 667: when each lead last got a note with batched lines (this session). */
  private batchAt = new Map<string, number>()
  /** 667c: lines the Secretary could not take. They are the lead's now and are never offered to it again. */
  private toLead = new WeakSet<LeadEvent>()
  /** 667c: failed sends per batched line (this session). */
  private tries = new Map<number, number>()
  /** 667c r2: failed sends per owed note (this session). */
  private noteTries = new Map<string, number>()
  /** 667c: finished-turn notes the Secretary took, named once in the lead's next message for anything else. */
  private took = new Map<string, string[]>()

  constructor(private readonly p: LeadBusPorts, private readonly windowMs = LEAD_COALESCE_MS, private readonly digestCap = 2_000) {
    if (!p.digest) return
    try {
      const loaded = p.digest.load().filter(isLeadEvent).slice(-digestCap)
      // The session that would have sent a pending line is gone: it waits for lanes.watch, never typed late.
      // 656: an `inbox` line still waits for the lead's next message (it never wakes, so it is never typed "late").
      // 667c: a `batched` line is a debt to the lead with a deadline; it is owed across a restart (below).
      this.digest = loaded.map((e) => (e.delivery === 'pending' ? { ...e, delivery: 'held' as const } : e))
      this.seq = this.digest.reduce((m, e) => Math.max(m, e.seq), 0)
    } catch (err) {
      p.log?.warn(`[lanes] lead digest unreadable, starting empty: ${err instanceof Error ? err.message : String(err)}`)
    }
    // 667c (review r1, item 2): every batched line the lead still owes is armed again, per lead, for its deadline.
    const owed = new Map<string, LeadEvent[]>()
    for (const e of this.digest) if (e.delivery === 'batched') owed.set(e.leadPaneId, [...(owed.get(e.leadPaneId) ?? []), e])
    for (const [leadPaneId, events] of owed) {
      const due = Math.min(...events.map((e) => e.dueAt ?? 0))
      // r2 (review r1, item 1): ON its deadline, not a window later (a restart 5 s before it paid 55 s late).
      this.open(leadPaneId, Math.max(0, due - p.now()), { events })
    }
  }

  private save(): void {
    if (!this.p.digest) return
    try { this.p.digest.save(this.digest) } catch (err) { this.p.log?.warn(`[lanes] lead digest not saved: ${err instanceof Error ? err.message : String(err)}`) }
  }

  private hasSecretary(leadPaneId: string): boolean {
    try { return !!this.p.secretary && this.p.hasSecretary?.(leadPaneId) === true } catch { return false }
  }

  /** Open a slot for a lead, flushed in `ms`. */
  private open(leadPaneId: string, ms: number, init: { events?: LeadEvent[]; notes?: string[]; forced?: Iterable<string>; routine?: Iterable<string>; owed?: Iterable<string> } = {}): Slot {
    // r3: never a timer longer than one batch. A deadline further away than that (a saved row after a clock change) would
    // overflow setTimeout's 32 bits, which fires at once, and the flush would re-arm it in a tight loop. A flush that
    // comes before a deadline just holds the batch again for the rest of its wait.
    const wait = Math.min(Math.max(0, ms), LEAD_BATCH_MS)
    const slot: Slot = { events: init.events ?? [], notes: init.notes ?? [], forced: new Set(init.forced ?? []), routine: new Set(init.routine ?? []), owed: new Set(init.owed ?? []), timer: undefined, dueAt: this.p.now() + wait }
    slot.timer = this.p.setTimer(() => { void this.flush(leadPaneId) }, wait)
    this.pending.set(leadPaneId, slot)
    return slot
  }

  /** 667c (review r1, item 1): a slot waiting out a batch (a long timer) that gets a new line is flushed in the normal
   *  window instead. That flush sends what is due and puts the batch back for the rest of its wait. */
  private onTime(leadPaneId: string, slot: Slot): void {
    if (slot.dueAt - this.p.now() <= this.windowMs) return
    this.p.clearTimer(slot.timer)
    slot.dueAt = this.p.now() + this.windowMs
    slot.timer = this.p.setTimer(() => { void this.flush(leadPaneId) }, this.windowMs)
  }

  /** Record a lane event for its lead; send it (coalesced) when the route says so. Returns the event, or null when not routed.
   *  656: `quiet` (a nudge that is not due) goes to the lead's inbox: no message of its own, it rides the lead's next one.
   *  667c: with a Secretary in the project a quiet line goes to it instead (`leadAudience`); the inbox is its fallback. */
  emit(r: LaneRecord, kind: LeadEventKind, extra?: Parameters<typeof leadLine>[2] & { quiet?: boolean }): LeadEvent | null {
    if (laneNoticeAudience(r) === 'none' || !LEAD_ROUTES[kind] || !r.lead) return null
    const quiet = extra?.quiet === true && !mustWake(r, kind)
    const leadPaneId = kind === 'stalled' ? this.p.routineCoordinator?.(r.lead.paneId) ?? r.lead.paneId : r.lead.paneId
    const handed = quiet && this.hasSecretary(leadPaneId)
    const ev: LeadEvent = { seq: ++this.seq, at: this.p.now(), laneId: r.id, project: r.project, release: r.release, leadPaneId, kind, line: leadLine(r, kind, extra), delivery: quiet && !handed ? 'inbox' : 'pending', ...(mustWake(r, kind) ? { wake: true } : {}), ...(quiet ? { quiet: true } : {}) }
    // 667c r2 (review r1, item 1): a batched line is owed from the moment it arrives, with its deadline, on disk: the
    // normal window, or the rest of the half hour after the lead's last batch. A restart at any point still pays it.
    if (!quiet && leadAudience(ev) === 'batched' && this.hasSecretary(leadPaneId)) {
      ev.delivery = 'batched'
      // r3 (review r2, item 1): THE deadline, fixed here and never moved later by a flush. A lead asleep now is woken
      // once for the half hour; one at its prompt hears it in the normal window, or when its last batch is 30 min old.
      let asleep = false
      try { asleep = this.p.leadPane(leadPaneId)?.archived === true } catch { asleep = false }
      ev.dueAt = Math.max(ev.at + (asleep ? LEAD_BATCH_MS : this.windowMs), (this.batchAt.get(leadPaneId) ?? -Infinity) + LEAD_BATCH_MS)
    }
    this.digest.push(ev)
    if (this.digest.length > this.digestCap) this.digest = this.digest.slice(-this.digestCap)
    this.save()
    if (quiet && !handed) return ev
    const slot = this.pending.get(ev.leadPaneId)
    if (slot) { slot.events.push(ev); this.onTime(ev.leadPaneId, slot); return ev }
    // The first event opens a window; everything for the same lead inside it goes out as one message.
    this.open(ev.leadPaneId, this.windowMs, { events: [ev] })
    return ev
  }

  /**
   * 429: a line for a lead that is not a lane event (a worker it briefed finished a turn: `shared/finished-turn.ts`).
   * It rides the lead's coalescing window, so it arrives in the same one message as any lane events of that minute.
   * It is not kept: no digest row, never held for later, never a reason to wake a perma lead. A lead that is
   * archived or gone at the flush simply does not get it (the Work list has the close). The same line twice inside a
   * window is sent once.
   * 667c: with a Secretary in the project, a note the lead need not act on (`noteAudience`) goes to the Secretary.
   */
  note(leadPaneId: string, line: string, opts: { /** r2: the lead's whatever its words (a hand-off that failed). */ lead?: boolean } = {}): void {
    const text = line.replace(/\s+/g, ' ').trim()
    if (!leadPaneId || !text) return
    const slot = this.pending.get(leadPaneId)
    // r3 (review r2, item 3): in a project with a Secretary a recorded failed hand-off is OWED to its lead: an asleep lead
    // is woken for it and a failed send is retried. (Its plain finished notes went to the Secretary; this one must not
    // fall between the two.) Without a Secretary a note to a lead that is not there is not sent, as before (429).
    const owed = opts.lead === true && this.hasSecretary(leadPaneId)
    // 667d (BRIEF-667d 2): a note has no id, its retry count is kept by its words. A notice arriving is a NEW notice: it
    // starts its own retries, also when one with the same words is still being retried (and merges with it).
    this.noteTries.delete(`${leadPaneId}\u0000${text}`)
    if (slot) { if (!slot.notes.includes(text)) slot.notes.push(text); if (opts.lead) slot.forced.add(text); if (owed) slot.owed.add(text); this.onTime(leadPaneId, slot); return }
    this.open(leadPaneId, this.windowMs, { notes: [text], ...(opts.lead ? { forced: [text] } : {}), ...(owed ? { owed: [text] } : {}) })
  }

  /**
   * 667c: a notice for a lead that its sender knows to be routine (a pane it queued has started, a brief is parked, the
   * project is over its disk budget, an agent of its is quiet). With a Secretary in the project it goes to the Secretary
   * and the lead hears of it with its next message; a Secretary that cannot take it leaves it to the lead. Callers use it
   * only when the project has a Secretary: without one it is an ordinary note in the lead's coalesced message.
   */
  routine(leadPaneId: string, line: string): void {
    const text = line.replace(/\s+/g, ' ').trim()
    if (!leadPaneId || !text) return
    this.note(leadPaneId, text)
    this.pending.get(leadPaneId)?.routine.add(text)
  }

  /** Who a line of this slot is for now: a line the Secretary could not take is the lead's. */
  private audience(e: LeadEvent): ReturnType<typeof leadAudience> { return this.toLead.has(e) ? 'lead' : leadAudience(e) }

  /**
   * 667c (review r1, item 1): hand routine lines and notes to the Secretary WITHOUT holding up the lead's message. Its
   * answer settles them later: taken → `secretary` (and the notes are named once in the lead's next message); refused,
   * thrown, none, or no answer within `SECRETARY_HANDOFF_MS` → they are the lead's, in a message of their own now (a
   * quiet line goes to the lead's inbox instead: it never wakes).
   */
  private handOver(leadPaneId: string, leadName: string, events: LeadEvent[], notes: string[]): void {
    const hadAt = this.digestAt.get(leadPaneId), hadKey = this.digestKey.get(leadPaneId)
    const digest = this.wakeDigestNow(leadPaneId, true)
    const text = [formatSecretaryMessage(leadName, events, notes), ...(digest ? [digest] : [])].join('\n')
    let settled = false
    const settle = (res: Awaited<ReturnType<NonNullable<LeadBusPorts['secretary']>>>): void => {
      if (settled) { if (res && res.status !== 'failed') this.p.log?.warn(`[lanes] the Secretary answered late for ${events.length + notes.length} line(s) of lead ${leadPaneId} already sent to the lead: a second copy`); return }
      settled = true
      this.p.clearTimer(limit)
      if (res && res.status !== 'failed') {
        for (const e of events) e.delivery = 'secretary'
        if (notes.length) this.took.set(leadPaneId, [...(this.took.get(leadPaneId) ?? []), ...notes])
        this.save()
        this.p.log?.info(`[lanes] ${events.length} routine line(s) and ${notes.length} note(s) for lead ${leadPaneId} handed to its Secretary: ${res.status} (${res.detail})`)
        return
      }
      // The digest did not arrive: the next message may carry it.
      if (digest) { if (hadAt === undefined) this.digestAt.delete(leadPaneId); else this.digestAt.set(leadPaneId, hadAt); if (hadKey === undefined) this.digestKey.delete(leadPaneId); else this.digestKey.set(leadPaneId, hadKey) }
      this.p.log?.warn(`[lanes] Secretary could not take ${events.length} line(s) and ${notes.length} note(s) for lead ${leadPaneId} (${res ? res.detail : 'no Secretary'}): sent to the lead`)
      const quiet = events.filter((e) => e.quiet), loud = events.filter((e) => !e.quiet)
      for (const e of quiet) e.delivery = 'inbox'
      if (quiet.length) this.save()
      if (!loud.length && !notes.length) return
      for (const e of loud) this.toLead.add(e)
      const open = this.pending.get(leadPaneId)
      if (open) { open.events.unshift(...loud); for (const n of notes) { if (!open.notes.includes(n)) open.notes.unshift(n); open.forced.add(n); open.owed.add(n) } }
      else this.open(leadPaneId, 0, { events: loud, notes: [...notes], forced: notes, owed: notes })
      // They have waited a window already: now, whatever else the slot is waiting for.
      void this.flush(leadPaneId)
    }
    const limit = this.p.setTimer(() => settle({ status: 'failed', detail: `no answer in ${Math.round(SECRETARY_HANDOFF_MS / 60_000)} min` }), SECRETARY_HANDOFF_MS)
    let call: ReturnType<NonNullable<LeadBusPorts['secretary']>>
    try { call = this.p.secretary!(leadPaneId, text) } catch (err) { settle({ status: 'failed', detail: err instanceof Error ? err.message : String(err) }); return }
    void call.then(settle, (err) => settle({ status: 'failed', detail: err instanceof Error ? err.message : String(err) }))
  }

  /** 667c: the notes the Secretary took since this lead's last message, as lines for the message it is getting now. */
  private tookLines(leadPaneId: string): string[] {
    const notes = this.took.get(leadPaneId)
    if (!notes?.length) return []
    this.took.delete(leadPaneId)
    const shown = notes.slice(-TOOK_NOTES_MAX)
    return [`[lanes] your Secretary took these (sent with this message, never a wake of their own):`, ...shown.map((n) => `- ${n}`), ...(notes.length > shown.length ? [`- … ${notes.length - shown.length} earlier`] : [])]
  }

  /** 667c r2: an owed note whose send to an asleep lead failed is tried again in `BATCH_RETRY_MS`, at most
   *  `BATCH_RETRIES` times (it is kept nowhere else). */
  /** 667d (review of 12a7aa48): an owed note that every send failed for is not dropped. It becomes ONE row of the lead's
   *  digest, with its full text and `delivery: 'failed'`: on disk, so `lanes.watch` lists it after a restart too. Nothing
   *  is typed for it later (a `failed` row is never re-armed); the warning carries the text. */
  private keepNote(leadPaneId: string, text: string, tries: number): void {
    this.digest.push({ seq: ++this.seq, at: this.p.now(), laneId: '', project: null, release: null, leadPaneId, kind: 'note', line: text, delivery: 'failed' })
    if (this.digest.length > this.digestCap) this.digest = this.digest.slice(-this.digestCap)
    this.save()
    this.p.log?.warn(`[lanes] a note owed to lead ${leadPaneId} could not be sent in ${tries} tries; kept in its lanes.watch as failed: ${text}`)
  }

  /** r4 (review r3): what became of owed notes that rode a send. Sent: their retry count is forgotten (it is keyed by
   *  the note's words, and the next notice with the same words is a new notice with its own retries). Failed: tried again. */
  private settleOwed(leadPaneId: string, notes: string[], status: 'delivered' | 'parked' | 'failed'): void {
    if (status === 'failed') { this.retryOwed(leadPaneId, notes); return }
    for (const n of notes) this.noteTries.delete(`${leadPaneId}\u0000${n}`)
  }

  private retryOwed(leadPaneId: string, notes: string[]): void {
    const again = notes.filter((n) => { const k = `${leadPaneId}\u0000${n}`, t = (this.noteTries.get(k) ?? 0) + 1; if (t > BATCH_RETRIES) { this.noteTries.delete(k); this.keepNote(leadPaneId, n, t); return false } this.noteTries.set(k, t); return true })
    if (again.length) this.rearm(leadPaneId, { events: [], notes: again, forced: new Set(again), owed: new Set(again) }, BATCH_RETRY_MS)
  }

  /** 667c: what became of batched lines that rode a send. Sent: paid. Failed: still owed, tried again in
   *  `BATCH_RETRY_MS`, at most `BATCH_RETRIES` times; returns the ones to put back. */
  private settleBatched(events: LeadEvent[], status: 'delivered' | 'parked' | 'failed'): LeadEvent[] {
    const again: LeadEvent[] = []
    for (const e of events) {
      if (status !== 'failed') { e.delivery = status; delete e.dueAt; this.tries.delete(e.seq); continue }
      const n = (this.tries.get(e.seq) ?? 0) + 1
      if (n > BATCH_RETRIES) { e.delivery = 'failed'; delete e.dueAt; this.tries.delete(e.seq); this.p.log?.warn(`[lanes] ${e.laneId}: a batched line for lead ${e.leadPaneId} failed ${n} times; it stays in lanes.watch`); continue }
      this.tries.set(e.seq, n)
      e.delivery = 'batched'
      e.dueAt = this.p.now() + BATCH_RETRY_MS
      again.push(e)
    }
    return again
  }

  async flush(leadPaneId: string): Promise<void> {
    const slot = this.pending.get(leadPaneId)
    if (!slot) return
    this.pending.delete(leadPaneId)
    this.p.clearTimer(slot.timer)
    const pane = this.p.leadPane(leadPaneId)
    const secretary = this.hasSecretary(leadPaneId)
    /** The batched lines of this flush that are the lead's debt (only with a Secretary; without one nothing is batched). */
    let batched: LeadEvent[] = []
    if (secretary) {
      // 667: routine lines go to the Secretary, awake or asleep lead alike. 667c: so do the notes the lead need not act
      // on, and the lead's message never waits for the Secretary's answer (`handOver`).
      const routine = slot.events.filter((e) => this.audience(e) === 'secretary')
      const notes = slot.notes.filter((n) => !slot.forced.has(n) && (slot.routine.has(n) || noteAudience(n) === 'secretary'))
      if (routine.length || notes.length) {
        slot.events = slot.events.filter((e) => !routine.includes(e))
        slot.notes = slot.notes.filter((n) => !notes.includes(n))
        this.handOver(leadPaneId, pane?.name ?? 'this project', routine, notes)
      }
      if (!slot.events.length && !slot.notes.length) return
      // 667: batched lines are one note at most every LEAD_BATCH_MS. Anything urgent, or a note that is the lead's,
      // sends now and takes them along. 667c: a held line is `batched` with its deadline, on disk, until the lead has it;
      // an asleep lead is woken for it at the deadline, a present one hears it at once after a quiet half hour.
      batched = slot.events.filter((e) => this.audience(e) === 'batched')
      const urgent = slot.events.some((e) => this.audience(e) === 'lead') || slot.notes.length > 0
      if (pane && batched.length) {
        const last = this.batchAt.get(leadPaneId), now = this.p.now()
        // r3 (review r2, item 1): each line carries the deadline it was given when it arrived (or its retry time). The
        // batch goes at the earliest of them; a lead at its prompt may hear it sooner (its last batch is 30 min old),
        // never later. Before, an asleep lead's deadline was recomputed from arrival here: a line saved as due at
        // minute 31 was paid at minute 50 after a restart.
        const saved = Math.min(...batched.map((e) => e.dueAt ?? now))
        const due = pane.archived ? saved : Math.min(saved, last === undefined ? now : last + LEAD_BATCH_MS)
        // 667d (PM, BRIEF-667d 1): a lead that is being WOKEN anyway (a line that is the lead's at once, a note owed to
        // it) takes the held batch with it, as an escalation does for a lead at its prompt: one wake, not two.
        const woken = pane.archived && (slot.events.some((e) => e.wake || leadAudience(e) === 'lead') || slot.notes.some((n) => slot.owed.has(n)))
        if (due > now && !(urgent && !pane.archived) && !woken) {
          for (const e of batched) { e.delivery = 'batched'; e.dueAt ??= due }
          this.save()
          // A lead at its prompt with nothing urgent: the whole slot waits (it holds only the batch).
          if (!pane.archived) { this.rearm(leadPaneId, slot, due - now); return }
          // r4 (review r3): an ASLEEP lead: only the batch waits. Its other lines and its notes are settled below now: a
          // failed hand-off or a refused notice owed to it arrived with the batch and was held until the batch's deadline.
          this.rearm(leadPaneId, { events: batched, notes: [], forced: new Set() }, due - now)
          slot.events = slot.events.filter((e) => !batched.includes(e))
          batched = []
        }
      }
    }
    if (!pane || pane.archived) {
      // 667c r2 (review r1, item 3): a note the Secretary was handed and refused is owed to the lead (its sender was told
      // it was taken): an asleep lead is woken for it. Any other note to a lead that is not there is not sent, as before.
      const owedNotes = pane ? slot.notes.filter((n) => slot.owed.has(n)) : []
      if (slot.notes.length > owedNotes.length) this.p.log?.info(`[lanes] lead ${leadPaneId} ${pane ? 'archived' : 'gone'}: ${slot.notes.length - owedNotes.length} note(s) not sent`)
      if (!slot.events.length && !owedNotes.length) return
      // A perma lead (train lead) is woken with its lines: nothing waits on a session being open.
      if (this.p.wakeLead) {
        const inbox = this.inboxFor(leadPaneId)
        const text = this.withDigest(leadPaneId, [...(slot.events.length ? [formatLeadMessage(slot.events)] : []), ...owedNotes, ...inbox.lines].join('\n'), secretary)
        let woke: Awaited<ReturnType<NonNullable<LeadBusPorts['wakeLead']>>> = null
        try { woke = await this.p.wakeLead(leadPaneId, text) } catch (err) { woke = { status: 'failed', detail: err instanceof Error ? err.message : String(err) } }
        if (!woke) this.settleInbox(inbox.events, 'failed') // not a perma lead: the lines go with the path below, or wait
        if (woke) {
          for (const e of slot.events) if (!batched.includes(e)) e.delivery = woke.status
          const again = this.settleBatched(batched, woke.status)
          if (batched.length && woke.status !== 'failed') this.batchAt.set(leadPaneId, this.p.now())
          this.settleInbox(inbox.events, woke.status)
          this.save()
          this.settleOwed(leadPaneId, owedNotes, woke.status)
          if (again.length) this.rearm(leadPaneId, { events: again, notes: [], forced: new Set() }, BATCH_RETRY_MS)
          this.p.log?.info(`[lanes] perma lead ${leadPaneId} woken for ${slot.events.length} event(s): ${woke.status} (${woke.detail})`)
          return
        }
      }
      // 548: a lead may sleep through routine lines, never through a move only it can make: queueInput wakes an asleep
      // pane, and with the slot floor at 5 min (669) a lead is often asleep before its lane escalates.
      // 667c: nor through a batch that has reached its deadline (with a Secretary its other lines no longer wake it).
      // r2 (review r1, item 2): nor, with a Secretary, through any line that is the lead's at once (the founder's decision
      // on a card): its routine lines no longer wake it, so what is left for it is what it must hear.
      const waking = pane ? slot.events.filter((e) => e.wake || batched.includes(e) || (secretary && leadAudience(e) === 'lead')) : []
      let again: LeadEvent[] = []
      if (pane && (waking.length || owedNotes.length)) {
        const inbox = this.inboxFor(leadPaneId)
        const res = await this.p.send(pane.sessionId, this.withDigest(leadPaneId, [...(waking.length ? [formatLeadMessage(waking)] : []), ...owedNotes, ...this.tookLines(leadPaneId), ...inbox.lines].join('\n'), secretary)).catch((err) => ({ status: 'failed' as const, detail: err instanceof Error ? err.message : String(err) }))
        for (const e of waking) if (!batched.includes(e)) e.delivery = res.status
        again = this.settleBatched(batched, res.status)
        if (batched.length && res.status !== 'failed') this.batchAt.set(leadPaneId, this.p.now())
        this.settleInbox(inbox.events, res.status)
        this.settleOwed(leadPaneId, owedNotes, res.status)
        this.p.log?.info(`[lanes] sleeping lead ${leadPaneId} woken for ${waking.length} event(s) and ${owedNotes.length} owed note(s): ${res.status} (${res.detail})`)
      }
      // Never wake or type into a lead that is not there for anything else: the lines wait in the digest (lanes.watch).
      for (const e of slot.events) if (!pane || !waking.includes(e)) { e.delivery = 'held'; delete e.dueAt }
      this.save()
      if (again.length) this.rearm(leadPaneId, { events: again, notes: [], forced: new Set() }, BATCH_RETRY_MS)
      this.p.log?.info(`[lanes] lead ${leadPaneId} ${pane ? 'archived' : 'gone'}: ${slot.events.length} event(s) held in the digest`)
      return
    }
    const inbox = this.inboxFor(leadPaneId)
    const text = this.withDigest(leadPaneId, [...(slot.events.length ? [formatLeadMessage(slot.events)] : []), ...slot.notes, ...this.tookLines(leadPaneId), ...inbox.lines].join('\n'), secretary)
    let status: 'delivered' | 'parked' | 'failed' = 'failed'
    try {
      status = (await this.p.send(pane.sessionId, text)).status
    } catch (err) {
      this.p.log?.warn(`[lanes] lead message to ${pane.name} failed: ${err instanceof Error ? err.message : String(err)}`)
    }
    for (const e of slot.events) if (!batched.includes(e)) e.delivery = status
    // r3 (review r2, item 2): a note that is owed (the Secretary refused it, or a recorded failed hand-off) is kept until
    // the lead has it: a failed send to a lead at its prompt is tried again, as for a sleeping one.
    this.settleOwed(leadPaneId, slot.notes.filter((n) => slot.owed.has(n)), status)
    const again = this.settleBatched(batched, status)
    if (batched.length && status !== 'failed') this.batchAt.set(leadPaneId, this.p.now())
    this.settleInbox(inbox.events, status)
    this.save()
    if (again.length) this.rearm(leadPaneId, { events: again, notes: [], forced: new Set() }, BATCH_RETRY_MS)
  }

  /** 667: put a slot back to be flushed in `ms`. Lines that arrived meanwhile opened their own window: join it (it
   *  flushes sooner and is judged by the same rule), the held lines first. */
  private rearm(leadPaneId: string, slot: Pick<Slot, 'events' | 'notes' | 'forced'> & { routine?: Set<string>; owed?: Set<string> }, ms: number): void {
    const open = this.pending.get(leadPaneId)
    if (open) { open.events.unshift(...slot.events); open.notes.unshift(...slot.notes.filter((n) => !open.notes.includes(n))); for (const n of slot.forced) open.forced.add(n); for (const n of slot.routine ?? []) open.routine.add(n); for (const n of slot.owed ?? []) open.owed.add(n); return }
    this.open(leadPaneId, ms, { events: slot.events, notes: slot.notes, forced: slot.forced, routine: slot.routine, owed: slot.owed })
  }

  /** 482: the lead's "My lanes" rides the message that wakes it, at most once per `WAKE_DIGEST_EVERY_MS`. */
  private withDigest(leadPaneId: string, text: string, secretary = false): string {
    // 667c: with a Secretary, "My lanes" rides the Secretary's message (`handOver`), never the lead's.
    const digest = secretary ? null : this.wakeDigestNow(leadPaneId)
    return digest ? `${text}\n${digest}` : text
  }

  /** 482: the lead's "My lanes" now, or null (none, or it had one within `WAKE_DIGEST_EVERY_MS`). Taking it counts as
   *  having had it: the lane message and a SessionStart (resume, compact) share the one limit. 656: and a keyed digest
   *  the lead already had (same key) is not sent again, however long ago that was. */
  wakeDigestNow(leadPaneId: string, forSecretary = false): string | null {
    if (!this.p.wakeDigest) return null
    // 667c: a lead with a Secretary gets none (its SessionStart included); the Secretary's hand-over asks for it.
    if (!forSecretary && this.hasSecretary(leadPaneId)) return null
    const last = this.digestAt.get(leadPaneId)
    if (last !== undefined && this.p.now() - last < WAKE_DIGEST_EVERY_MS) return null
    let built: string | WakeDigest | null = null
    try { built = this.p.wakeDigest(leadPaneId) } catch (err) { this.p.log?.warn(`[lanes] wake digest for ${leadPaneId} not built: ${err instanceof Error ? err.message : String(err)}`) }
    if (!built) return null
    const digest = typeof built === 'string' ? { text: built, key: null } : built
    if (!digest.text) return null
    if (digest.key !== null && this.digestKey.get(leadPaneId) === digest.key) return null
    this.digestAt.set(leadPaneId, this.p.now())
    if (digest.key !== null) this.digestKey.set(leadPaneId, digest.key)
    return digest.text
  }

  /**
   * 656: the lead's inbox lines (quiet nudges) to ride a message it gets for something else: at most `INBOX_LINES_MAX`,
   * the rest counted. Lines about a lane that has closed since are dropped from the inbox (`held`: still in lanes.watch).
   * The rows are CLAIMED until the caller settles them with the message's outcome (`settleInbox`): r2, a second flush
   * while the first send is unresolved took the same rows and the line rode both messages.
   */
  private inboxFor(leadPaneId: string): { lines: string[]; events: LeadEvent[] } {
    const waiting = this.digest.filter((e) => e.delivery === 'inbox' && e.leadPaneId === leadPaneId && !this.claimed.has(e))
    if (!waiting.length) return { lines: [], events: [] }
    const live: LeadEvent[] = []
    for (const e of waiting) {
      let open = true
      try { open = this.p.laneOpen?.(e.laneId) ?? true } catch { open = true }
      if (open) live.push(e)
      else e.delivery = 'held'
    }
    if (!live.length) { this.save(); return { lines: [], events: [] } }
    const shown = live.slice(-INBOX_LINES_MAX)
    const lines = [`[lanes] waiting for you (sent with this message, never a wake of their own):`, ...shown.map((e) => `- ${e.line}`)]
    if (live.length > shown.length) lines.push(`- … ${live.length - shown.length} older: workspace.lanes.watch`)
    for (const e of live) this.claimed.add(e)
    return { lines, events: live }
  }

  /** 656: inbox rows that rode a message take its outcome and are released; a failed message leaves them in the inbox
   *  for the next one. */
  private settleInbox(events: LeadEvent[], status: LeadEvent['delivery']): void {
    for (const e of events) { this.claimed.delete(e); e.delivery = status === 'failed' ? 'inbox' : status }
  }

  /**
   * 656: a lead's SessionStart (it started, resumed or compacted for something else): its inbox lines and its digest, when
   * either is due, as one text; `settle` records how the message went. Null when there is nothing to say.
   */
  sessionStartText(leadPaneId: string): { text: string; settle(status: LeadEvent['delivery']): void } | null {
    const inbox = this.inboxFor(leadPaneId)
    const digest = this.wakeDigestNow(leadPaneId)
    const text = [...inbox.lines, ...(digest ? [digest] : [])].join('\n')
    if (!text) { this.settleInbox(inbox.events, 'failed'); return null }
    return { text, settle: (status) => { this.settleInbox(inbox.events, status); this.save() } }
  }

  /** 656: the lead's inbox lines still waiting (test seam and the measurement script). */
  inboxCount(leadPaneId: string): number { return this.digest.filter((e) => e.delivery === 'inbox' && e.leadPaneId === leadPaneId && !this.claimed.has(e)).length }

  async flushAll(): Promise<void> { for (const id of [...this.pending.keys()]) await this.flush(id) }

  /** `workspace.lanes.watch`: lead events after `cursor` (a seq), optionally filtered. */
  watch(filter: { project?: string | null; release?: number | null; leadPaneId?: string | null; cursor?: number }): { events: LeadEvent[]; cursor: number } {
    const events = this.digest.filter((e) => e.seq > (filter.cursor ?? 0)
      && (filter.project == null || e.project === filter.project)
      && (filter.release == null || e.release === filter.release)
      && (!filter.leadPaneId || e.leadPaneId === filter.leadPaneId))
    return { events, cursor: events.length ? events[events.length - 1].seq : Math.max(filter.cursor ?? 0, 0) }
  }

  /** Test seam. */
  __digest(): LeadEvent[] { return this.digest }
}

const LEAD_KIND_SET: ReadonlySet<string> = new Set(['delivered', 'passed', 'failed', 'escalated', 'stalled', 'staged', 'shipped', 'judge-decided', 'nudge', 'review-unavailable', 'note'])
const DELIVERY_SET: ReadonlySet<string> = new Set(['pending', 'delivered', 'parked', 'held', 'failed', 'inbox', 'secretary', 'batched'])

/** A persisted digest row is trusted only when it has the shape `watch` returns. */
export function isLeadEvent(v: unknown): v is LeadEvent {
  const e = v as Partial<LeadEvent> | null
  return !!e && typeof e === 'object' && typeof e.seq === 'number' && Number.isFinite(e.seq) && typeof e.at === 'number'
    && typeof e.laneId === 'string' && typeof e.leadPaneId === 'string' && typeof e.line === 'string'
    && typeof e.kind === 'string' && LEAD_KIND_SET.has(e.kind) && typeof e.delivery === 'string' && DELIVERY_SET.has(e.delivery)
    && (e.project === null || typeof e.project === 'string') && (e.release === null || typeof e.release === 'number')
}

export function formatLeadMessage(events: LeadEvent[]): string {
  if (events.length === 1) return `[lanes] ${events[0].line}`
  return `[lanes] ${events.length} lane events:\n${events.map((e) => `- ${e.line}`).join('\n')}`
}

export const leadLineTokens = (line: string) => approxTokens(line)
