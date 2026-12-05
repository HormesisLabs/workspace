/**
 * 725: the fresh start's state machine. queued → writing (the agent writes its hand-off note) → clearing (`/clear`) →
 * done. A successor is bound only when provably fresh and born from this attempt. What the new conversation gets is a POINTER to the note, so getting it twice is harmless, and the guarantee is:
 * AT LEAST ONCE to the successor, never into the old conversation, and never a second `/clear` while the first may still
 * be in flight. The record is saved before `/clear` is typed and binds to ONE successor; its SessionStart(clear) hook
 * answers with the pointer (again, for that successor, as often as it asks), and Workspace also queues the same pointer
 * once as an ordinary message, in case the hook's reply was lost. The record stays until the next attempt replaces it,
 * so nothing depends on a later save.
 */
import { FRESH_START_ACTION, type ContextCaps, type FreshStartPhase, type FreshStartRow } from '../../../shared/context-caps'
import type { LaneFacts, PaneFacts } from './host'
import { freshStartAsk, freshStartContext, freshStartChip, freshStartDue, freshStartReopens, freshStartWhy, type FreshStartMetrics } from './fresh-start-model'
import { personOf } from './host'

export const FRESH_NOTE_WAIT_MS = 20 * 60_000
export const FRESH_CLEAR_WAIT_MS = 3 * 60_000
export const FRESH_POINT_RETRY_MS = 60_000
/** How long one live-identity reading lets a pointer's bytes go out; each step reads again. */
export const FRESH_PROOF_MS = 15_000
const WAITING_CONFIRM = 'waiting to confirm'

/** `unsubmitted`: the text is in the composer but its Enter was withheld. */
export type TypeOutcome = 'typed' | 'unsubmitted' | 'withdrawn' | 'failed'

export interface FreshStartRequest {
  phase: Exclude<FreshStartPhase, 'suggested'>
  by: 'human' | 'auto'
  at: number
  /** What it waits on, or why it failed. */
  note: string | null
  /** This attempt's own id and note file. */
  attempt: string
  notePath: string | null
  mtimeBefore: number | null
  /** The conversation the note was asked from: a different one at `/clear` time means it was already cleared. */
  askedFrom: string | null
  /** `/clear` was dispatched (or may have been). Polling binds only while it is in flight: phase `clearing`, or a
   *  Retry's `armedUntil`. */
  cleared?: boolean
  armedUntil?: number
  /** A successor of this attempt cannot be older than this (the note's ask; on a retry, the earlier dispatch). */
  since?: number
}

/** One dispatched `/clear` and what its successor must be told. Kept until the pane's next attempt replaces it. */
export interface Handoff {
  attempt: string
  oldConversation: string
  notePath: string
  transcriptPath: string | null
  /** The terminal that was sent `/clear`: while it lives, that command may still land. */
  dispatchedTo: string | null
  dispatchedAt: number
  /** The ONE conversation this hand-off belongs to; null until seen. */
  successor: string | null
  text: string
  /** The pointer also reached the successor as a queued message. */
  messaged?: boolean
}

export interface FreshStartState {
  requests: Record<string, FreshStartRequest>
  records: Record<string, Handoff>
  /** paneId → the per-agent choice; absent = the global one (leads only). */
  auto: Record<string, boolean>
  /** Panes the human dismissed from the Needs-you item (until they stop being due). */
  dismissed: string[]
  /** N4 (359): suggestions closed with the chip's ×, by pane: the conversation and the measured costs at the close. Gone
   *  when that pane is on another conversation or a cost has grown a step (`freshStartReopens`); kept across restarts. */
  closed?: Record<string, { conversation: string | null; at: number; metrics: FreshStartMetrics }>
  done: Array<{ at: number; paneId: string; name: string; oldConversation: string | null; newConversation: string; transcriptPath: string | null; notePath: string; why: string }>
}

export interface FreshStartDeps {
  now(): number
  uuid(): string
  caps(): ContextCaps
  panes(): PaneFacts[]
  /** The pane is still open somewhere, listed or not (restoring, asleep): only a closed pane drops its request. */
  paneExists(paneId: string): boolean
  lanes(paneId: string): LaneFacts[]
  transcriptPath(pane: PaneFacts): Promise<string | null>
  fileSize(path: string): number | null
  /** This pane's note for this attempt: no other pane or earlier attempt can satisfy it. */
  handoffPath(pane: PaneFacts, attempt: string): string
  noteStat(path: string): { path: string; mtimeMs: number; size: number } | null
  /** Draft-safe, only at the prompt, never parked (the same typing as `/compact`); `stillWanted` is asked up to the Enter. */
  type(pane: PaneFacts, line: string, stillWanted: () => boolean): Promise<TypeOutcome>
  /** Queue the pointer as an ordinary message from Workspace. true only once submitted or handed over; `composer` =
   *  pasted into this terminal's input line and not sent. */
  point(pane: PaneFacts, text: string, stillWanted: () => boolean): Promise<boolean | 'composer'>
  /** The conversation the pane's LIVE process says it is on, never the pane's record; null = cannot tell. */
  liveConversation(pane: PaneFacts): Promise<string | null>
  /** r8: this conversation's transcript was created after `since` and holds no earlier turn. false = not proven. */
  bornSince(pane: PaneFacts, conversationId: string, since: number): Promise<boolean>
  /** Record the pane's new conversation, so a restart, wake or move resumes it and never the old one. */
  adopt(pane: PaneFacts, conversationId: string): void
  paneBound(pane: PaneFacts): Promise<string[]>
  rolePackPath(pane: PaneFacts): string | null
  /** The one grouped Needs-you item; null = nothing to show (resolve it). */
  needsYou(item: { title: string; detail: string; actions: Array<{ label: string; action: string }>; update: boolean } | null): void
  telemetry(event: Record<string, unknown>): void
  loadState(): FreshStartState | null
  saveState(s: FreshStartState): void
}

/** `conversation`: the one the costs were read on (the suggestion shown is that conversation's). */
type Measured = { pane: PaneFacts; m: FreshStartMetrics; conversation: string | null }
const AT_PROMPT = new Set(['idle', 'awaiting'])
const NO_METRICS: FreshStartMetrics = { contextPerTurn: null, contextWindow: null, tokensPerHour: null, transcriptBytes: null }

export class FreshStartHost {
  private state: FreshStartState
  private due = new Map<string, Measured>()
  private shown: string | null = null
  private stepping = false
  /** Pointer messages queued in THIS run, by attempt, and when one last failed. */
  private pointing = new Set<string>()
  private pointFailed = new Map<string, number>()
  /** The terminal whose input line holds an unsent pointer: nothing is pasted into it again. */
  private pointHeld = new Map<string, string | null>()
  /** r7: the terminal whose LIVE process was last read on the successor, and when. By attempt; this run only. */
  private proof = new Map<string, { sessionId: string | null; at: number }>()
  /** Panes whose live process could not be shown to be where the record needs it: nothing is done for them. */
  private unconfirmed = new Set<string>()

  constructor(private readonly d: FreshStartDeps) {
    const s = d.loadState()
    this.state = { requests: s?.requests ?? {}, records: s?.records ?? {}, auto: s?.auto ?? {}, dismissed: s?.dismissed ?? [], closed: s?.closed ?? {}, done: s?.done ?? [] }
    // Stopped with a `/clear` unconfirmed: say so and offer the retry.
    for (const r of Object.values(this.state.requests)) if (r.phase === 'clearing') Object.assign(r, { phase: 'failed', note: 'Workspace restarted before the new conversation was seen' })
  }

  /** A requested fresh start owns the pane: no compaction or rotation is typed into it meanwhile. */
  pending(paneId: string): boolean {
    const r = this.state.requests[paneId]
    return !!r && r.phase !== 'failed'
  }

  isAuto(pane: PaneFacts): boolean { return this.state.auto[pane.paneId] ?? (pane.lead && this.d.caps().freshStart.autoLeads) }

  setAuto(paneId: string, on: boolean): void {
    this.state.auto[paneId] = on
    this.save()
    this.revoke()
    this.publish()
  }

  /** May this request still type? The human's click always; an automatic one only while the setting still says so. */
  private allowed(pane: PaneFacts, r: FreshStartRequest): boolean {
    return r.by === 'human' || (this.d.caps().enabled && this.isAuto(pane))
  }

  /** Drop automatic requests no longer allowed, while no `/clear` has gone out. */
  private revoke(): void {
    for (const pane of this.d.panes()) {
      const r = this.state.requests[pane.paneId]
      if (!r || r.cleared || this.allowed(pane, r)) continue
      delete this.state.requests[pane.paneId]
      this.save()
      this.d.telemetry({ event: 'fresh-start-revoked', paneId: pane.paneId, name: pane.name, phase: r.phase })
    }
  }

  /** The human's click (the chip or the Needs-you button). */
  request(paneId: string, by: 'human' | 'auto' = 'human'): { ok: true } | { ok: false; reason: string } {
    const pane = this.d.panes().find((p) => p.paneId === paneId)
    if (!pane) return { ok: false, reason: 'that agent is not open any more' }
    const r = this.state.requests[paneId]
    if (r && r.phase !== 'failed') {
      if (by === 'human') { r.by = 'human'; this.save() }
      return { ok: true }
    }
    const rec = this.state.records[paneId]
    // A bound pointer waiting to be confirmed is retried, never replaced by a new attempt.
    if (rec?.successor && !rec.messaged && this.unconfirmed.has(paneId)) { this.pointFailed.delete(rec.attempt); return { ok: true } }
    if (r?.cleared && rec && !rec.successor) {
      // A pane that moved is bound by the next step, from the live process. The terminal that got the first one still lives, so it may yet run: the record stays armed.
      if (pane.sessionId === rec.dispatchedTo) {
        const reason = '/clear was already sent here: press Enter in the pane, or type /clear yourself'
        // Retry arms the polling fallback again: that `/clear` may still go in.
        Object.assign(r, { armedUntil: this.d.now() + FRESH_CLEAR_WAIT_MS, note: reason }); this.save(); this.publish()
        return { ok: false, reason }
      }
    }
    // A new attempt replaces the old record.
    delete this.state.records[paneId]
    if (r?.cleared && rec) Object.assign(r, { phase: 'writing', cleared: false, by, at: this.d.now(), note: null, askedFrom: rec.oldConversation, since: rec.dispatchedAt, armedUntil: undefined })
    else this.state.requests[paneId] = { phase: 'queued', by, at: this.d.now(), note: null, attempt: this.d.uuid(), notePath: null, mtimeBefore: null, askedFrom: null }
    this.save(); this.publish()
    this.d.telemetry({ event: 'fresh-start-requested', paneId, name: pane.name, by, retry: !!rec })
    return { ok: true }
  }

  /** N4 (359): the × on a suggestion. Hidden on the pane and out of the Needs-you item for this conversation until a cost
   *  has grown a step past these numbers, or the pane is on a new conversation (`evaluate`). Only a suggestion closes: a
   *  fresh start already on its way keeps its chip. */
  close(paneId: string, shown: string | null): { ok: true } | { ok: false; reason: string } {
    const pane = this.d.panes().find((p) => p.paneId === paneId)
    const due = this.due.get(paneId)
    if (!pane || !due) return { ok: false, reason: 'no fresh start is suggested for that agent' }
    if (this.state.requests[paneId] || this.unconfirmed.has(paneId)) return { ok: false, reason: 'a fresh start is already on its way for that agent' }
    // r2 (review): the × closes the suggestion shown, which is the measured conversation's. A pane on another conversation
    // since (a click on a stale chip) closes nothing: its own costs are measured at the next tick. An unknown one binds nothing.
    const conversation = due.conversation
    if (conversation === null) return { ok: false, reason: 'that agent\'s conversation is not known yet: try again in a moment' }
    // r3 (review): the chip that was clicked names its conversation; a row cached from an earlier one (A, after B was
    // measured) closes nothing, and B's chip and Needs-you line stay.
    if (shown !== conversation) return { ok: false, reason: 'that suggestion is out of date: the agent is on a new conversation' }
    if (pane.conversationId !== null && pane.conversationId !== conversation) return { ok: false, reason: 'that agent is on a new conversation: its suggestion is measured again' }
    // r2: on disk before anything is hidden; a close that could not be saved is undone and said so, the suggestion stays.
    const closed = (this.state.closed ??= {}), before = closed[paneId]
    closed[paneId] = { conversation, at: this.d.now(), metrics: due.m }
    if (!this.save()) {
      if (before) closed[paneId] = before; else delete closed[paneId]
      return { ok: false, reason: 'the close could not be saved: the suggestion stays, try again' }
    }
    this.publish()
    this.d.telemetry({ event: 'fresh-start-closed', paneId, name: pane.name, conversation, ...due.m })
    return { ok: true }
  }

  /** The human dismissed the grouped item: these panes are not listed again while they stay due. */
  dismiss(): void {
    // Our own resolve of an emptied item reports here too (it clears `shown` first): that is no choice of the human's.
    if (this.shown === null) return
    this.state.dismissed = [...this.due.keys()]
    this.shown = null
    this.save()
  }

  /** Measure who is due, from the context-caps tick's metrics. Leads and the founder's own panes only: workers keep compaction and rotation. */
  async evaluate(metrics: Array<{ paneId: string; conversationId?: string | null } & Omit<FreshStartMetrics, 'transcriptBytes'>>): Promise<void> {
    const caps = this.d.caps()
    const panes = new Map(this.d.panes().map((p) => [p.paneId, p]))
    const next = new Map<string, Measured>()
    for (const raw of metrics) {
      const pane = panes.get(raw.paneId)
      if (!pane || !(pane.lead || pane.protectedPane) || pane.state === 'gone') continue
      const path = await this.d.transcriptPath(pane).catch(() => null)
      const m = { contextPerTurn: raw.contextPerTurn, contextWindow: raw.contextWindow, tokensPerHour: raw.tokensPerHour, transcriptBytes: path ? this.d.fileSize(path) : null }
      if (caps.enabled && freshStartDue(m, caps)) next.set(pane.paneId, { pane, m, conversation: raw.conversationId ?? null })
    }
    // The numbers were read before this (a tick takes tens of seconds, and the loop above waits too): a pane that has
    // since moved to another conversation (a fresh start that just completed) is not due on the old one's numbers.
    const current = new Map(this.d.panes().map((p) => [p.paneId, p.conversationId]))
    for (const raw of metrics) if (next.has(raw.paneId) && current.get(raw.paneId) !== raw.conversationId) next.delete(raw.paneId)
    this.due = next
    // A closed pane takes its request and choices with it; one that stopped being due may be listed again later.
    for (const id of Object.keys(this.state.requests)) if (!panes.has(id) && !this.d.paneExists(id)) delete this.state.requests[id]
    for (const id of Object.keys(this.state.records)) if (!panes.has(id) && !this.d.paneExists(id)) delete this.state.records[id]
    for (const id of Object.keys(this.state.auto)) if (!panes.has(id) && !this.d.paneExists(id)) delete this.state.auto[id]
    this.revoke()
    // An automatic request that has not typed anything yet goes with its reason.
    for (const [id, r] of Object.entries(this.state.requests)) if (r.by === 'auto' && r.phase === 'queued' && !next.has(id)) delete this.state.requests[id]
    this.state.dismissed = this.state.dismissed.filter((id) => next.has(id))
    // N4: a closed suggestion comes back with a new conversation or a cost a step higher; a closed pane takes it along.
    for (const [id, c] of Object.entries(this.state.closed ?? {})) {
      if (!panes.has(id) && !this.d.paneExists(id)) { delete this.state.closed![id]; continue }
      // r2: only a KNOWN other conversation reopens it; an unknown one (a restore, a refresh) decides nothing.
      const now = current.get(id) ?? null
      const x = next.get(id)
      const why = now !== null && now !== c.conversation ? 'new conversation'
        : x && x.conversation === c.conversation && freshStartReopens(c.metrics, x.m, caps) ? 'cost grew a step' : null
      if (!why) continue
      delete this.state.closed![id]
      this.d.telemetry({ event: 'fresh-start-reopened', paneId: id, why })
    }
    for (const [id, x] of next) if (!this.state.requests[id] && this.isAuto(x.pane)) this.request(id, 'auto')
    this.save(); this.publish()
  }

  rows(): FreshStartRow[] {
    const panes = new Map(this.d.panes().map((p) => [p.paneId, p]))
    const out: FreshStartRow[] = []
    for (const id of new Set([...this.due.keys(), ...Object.keys(this.state.requests), ...this.unconfirmed])) {
      const pane = panes.get(id)
      if (!pane) continue
      const r = this.state.requests[id]
      if (!r && !this.unconfirmed.has(id) && this.state.closed?.[id]) continue
      const m = this.due.get(id)?.m ?? NO_METRICS
      const waiting = this.unconfirmed.has(id) || ((r?.phase === 'queued' || r?.phase === 'writing') && r.note === WAITING_CONFIRM)
      const phase: FreshStartPhase = waiting ? 'unconfirmed' : r?.phase ?? 'suggested'
      out.push({ paneId: id, name: personOf(pane.name), phase, chip: freshStartChip(phase, m, r?.note ?? null), why: freshStartWhy(m), auto: this.isAuto(pane), conversationId: this.due.get(id)?.conversation ?? null })
    }
    return out.sort((a, b) => (this.due.get(b.paneId)?.m.contextPerTurn ?? 0) - (this.due.get(a.paneId)?.m.contextPerTurn ?? 0))
  }

  /** Move every requested fresh start one step. */
  async step(): Promise<void> {
    if (this.stepping) return
    this.stepping = true
    try {
      this.revoke()
      for (const [id, rec] of Object.entries(this.state.records)) {
        const pane = this.d.panes().find((p) => p.paneId === id)
        if (!pane || pane.state === 'gone') { this.unconfirmed.delete(id); this.proof.delete(rec.attempt); continue }
        // The hook never reached us. While the `/clear` is in flight, a live conversation born after it is the successor;
        // an older one (a thread the human resumed) never is, and neither is anything after the attempt failed.
        const r = this.state.requests[id]
        if (!rec.successor && r?.cleared) {
          const live = await this.d.liveConversation(pane).catch(() => null)
          const moved = !!live && live !== rec.oldConversation
          const inFlight = () => r.phase === 'clearing' || this.d.now() < (r.armedUntil ?? 0)
          const fresh = moved && inFlight() && await this.d.bornSince(pane, live, rec.dispatchedAt).catch(() => false)
          if (this.state.records[id] !== rec) continue
          if (fresh && !rec.successor && this.state.requests[id] === r && inFlight()) this.bind(pane, rec, live!)
          if (!rec.successor && (!live || moved)) this.unconfirmed.add(id)
          else this.unconfirmed.delete(id)
        }
        if (rec.successor && !rec.messaged) await this.confirm(pane, rec)
        else if (rec.messaged) this.unconfirmed.delete(id)
        this.sendPointer(pane, rec)
      }
      for (const id of this.unconfirmed) if (!this.state.records[id]) this.unconfirmed.delete(id)
      for (const id of Object.keys(this.state.requests)) {
        const pane = this.d.panes().find((p) => p.paneId === id)
        const r = this.state.requests[id]
        if (!pane || !r) continue
        if (r.phase === 'queued') await this.ask(pane, r)
        else if (r.phase === 'writing') await this.clear(pane, r)
        else if (r.phase === 'clearing' && this.d.now() - r.at >= FRESH_CLEAR_WAIT_MS) this.fail(pane, r, 'no new conversation appeared')
      }
    } finally { this.stepping = false }
  }

  /**
   * The pane's own SessionStart(clear) hook: what that conversation starts with. The first conversation after the
   * recorded one becomes the successor and gets the pointer every time it asks; any other gets nothing. The record is
   * never consumed here: a reply lost on the way loses nothing. A `/clear` the human types after the record is saved and
   * before ours is typed takes it too: the same agent, and the note was written for this.
   */
  handoff(sessionId: string, conversationId: string): string | null {
    const pane = this.d.panes().find((p) => p.sessionId === sessionId)
    const rec = pane && this.state.records[pane.paneId]
    if (!pane || !rec || !conversationId || conversationId === rec.oldConversation) return null
    if (rec.successor) return rec.successor === conversationId ? rec.text : null
    // The conversation this clear left must be the recorded one (the pane may already name the new one).
    if (pane.conversationId !== rec.oldConversation && pane.conversationId !== conversationId) return null
    this.bind(pane, rec, conversationId)
    return rec.text
  }

  /** The successor is known: the fresh start is complete. */
  private bind(pane: PaneFacts, rec: Handoff, successor: string): void {
    rec.successor = successor
    this.d.adopt(pane, successor)
    delete this.state.requests[pane.paneId]
    this.state.done = [...this.state.done, { at: this.d.now(), paneId: pane.paneId, name: pane.name, oldConversation: rec.oldConversation, newConversation: successor, transcriptPath: rec.transcriptPath, notePath: rec.notePath, why: freshStartWhy(this.due.get(pane.paneId)?.m ?? NO_METRICS) }].slice(-200)
    this.due.delete(pane.paneId)
    this.save(); this.publish()
    this.d.telemetry({ event: 'fresh-start-done', paneId: pane.paneId, name: pane.name, oldConversation: rec.oldConversation, newConversation: successor })
  }

  /** r7, the one rule: only the live process saying it is on the successor lets anything be sent to this terminal. */
  private async confirm(pane: PaneFacts, rec: Handoff): Promise<boolean> {
    const live = await this.d.liveConversation(pane).catch(() => null)
    if (this.state.records[pane.paneId] !== rec) return false
    const ok = !!live && live === rec.successor
    if (ok) { this.proof.set(rec.attempt, { sessionId: pane.sessionId, at: this.d.now() }); this.unconfirmed.delete(pane.paneId) }
    else { this.proof.delete(rec.attempt); this.unconfirmed.add(pane.paneId) }
    return ok
  }

  /** The same pointer once as an ordinary message, only on a fresh live reading of the successor. A duplicate is harmless. */
  private sendPointer(pane: PaneFacts, rec: Handoff): void {
    const there = () => {
      const seen = this.proof.get(rec.attempt)
      return this.state.records[pane.paneId] === rec && !!seen && this.d.now() - seen.at <= FRESH_PROOF_MS
        && this.d.panes().find((p) => p.paneId === pane.paneId)?.sessionId === seen.sessionId
    }
    if (!rec.successor || rec.messaged || pane.state === 'gone' || this.pointing.has(rec.attempt) || !there()) return
    if (this.pointHeld.has(rec.attempt) && this.pointHeld.get(rec.attempt) === pane.sessionId) return
    if (this.d.now() - (this.pointFailed.get(rec.attempt) ?? -FRESH_POINT_RETRY_MS) < FRESH_POINT_RETRY_MS) return
    this.pointing.add(rec.attempt)
    // Not awaited. Never parked (live.ts), so nothing is released later without a reading; retried until once delivered.
    let held = false
    const wanted = (): boolean => {
      const ok = there()
      // A "no" to a pointer left in the input has it erased there: it may be pasted again.
      if (!ok && held) { held = false; this.pointHeld.delete(rec.attempt) }
      return ok
    }
    void this.d.point(pane, rec.text, wanted).catch(() => false as const).then(async (sent) => {
      if (!sent) { this.pointFailed.set(rec.attempt, this.d.now()); return }
      // Pasted, not sent: still owed. It is queued again only in another terminal (this run's or after a restart).
      if (sent === 'composer') { held = true; this.pointHeld.set(rec.attempt, pane.sessionId); return }
      // Counted only if the live process still says successor.
      const now = this.d.panes().find((p) => p.paneId === pane.paneId)
      if (!now || !(await this.confirm(now, rec))) return
      rec.messaged = true
      this.save()
    }).finally(() => this.pointing.delete(rec.attempt))
  }

  /** Why now is not a boundary; null = it is. Waiting on peers is fine: those waits belong to the pane and stay. */
  private notBoundary(pane: PaneFacts, by: 'human' | 'auto'): string | null {
    if (!AT_PROMPT.has(pane.state) && !(by === 'human' && pane.state === 'monitoring')) return 'waiting for its turn to end'
    if (this.d.lanes(pane.paneId).some((l) => l.role === 'reviewer' && l.state === 'reviewing')) return 'waiting for its review verdict'
    if (by === 'auto' && this.d.now() - pane.lastAgentOutputAt < this.d.caps().idleBoundaryMs) return 'waiting for it to be idle'
    return null
  }

  private async ask(pane: PaneFacts, r: FreshStartRequest): Promise<void> {
    const wait = this.notBoundary(pane, r.by)
    if (wait) { this.note(r, wait); return }
    // Who writes the note: asked of the live process, since the pane's record can still name a launch id.
    const writer = await this.d.liveConversation(pane).catch(() => null)
    if (this.state.requests[pane.paneId] !== r || !this.allowed(pane, r)) return
    if (!writer) { this.note(r, WAITING_CONFIRM); return }
    if (writer !== pane.conversationId) this.d.adopt(pane, writer)
    const notePath = this.d.handoffPath(pane, r.attempt)
    // Saved before typing: a stop here waits for the note (and times out), never asks twice.
    Object.assign(r, { phase: 'writing', at: this.d.now(), note: null, notePath, mtimeBefore: this.d.noteStat(notePath)?.mtimeMs ?? null, askedFrom: writer, since: this.d.now() })
    if (!this.save()) { r.phase = 'queued'; return }
    const res = await this.d.type(pane, freshStartAsk(personOf(pane.name), notePath, pane.lead), () => this.state.requests[pane.paneId] === r && this.allowed(pane, r))
    if (this.state.requests[pane.paneId] !== r) return
    if (res === 'withdrawn' || res === 'failed') {
      r.phase = 'queued'; this.save()
      this.note(r, 'waiting for its input line to be free')
      return
    }
    if (res === 'unsubmitted') this.note(r, 'the request is in its input line: press Enter')
    this.publish()
    this.d.telemetry({ event: 'fresh-start-asked', paneId: pane.paneId, name: pane.name, notePath, result: res })
  }

  private async clear(pane: PaneFacts, r: FreshStartRequest): Promise<void> {
    const note = r.notePath ? this.d.noteStat(r.notePath) : null
    const written = !!note && note.size > 0 && (r.mtimeBefore === null || note.mtimeMs > r.mtimeBefore)
    const wait = !written ? 'writing its hand-off note' : this.notBoundary(pane, 'human')
    if (wait) {
      if (this.d.now() - r.at >= FRESH_NOTE_WAIT_MS) this.fail(pane, r, written ? 'it never came back to its prompt' : 'no hand-off note was written')
      else this.note(r, wait)
      return
    }
    const jobs = await this.d.paneBound(pane).catch(() => [] as string[])
    const live = await this.d.liveConversation(pane).catch(() => null)
    const transcriptPath = live ? await this.d.transcriptPath({ ...pane, conversationId: live }).catch(() => null) : null
    const now = this.d.panes().find((p) => p.paneId === pane.paneId)
    if (!now || this.state.requests[pane.paneId] !== r) return
    // The permission is read again after every wait: an automatic start switched off meanwhile clears nothing.
    if (!this.allowed(now, r)) { this.revoke(); return }
    // Which conversation this is cannot be told: no pointer and no `/clear`.
    if (!live) {
      if (this.d.now() - r.at >= FRESH_NOTE_WAIT_MS) this.fail(now, r, 'its conversation could not be told')
      else this.note(r, WAITING_CONFIRM)
      return
    }
    if (live !== now.conversationId) this.d.adopt(now, live)
    const record = (oldConversation: string): Handoff => ({
      attempt: r.attempt, oldConversation, notePath: r.notePath!, transcriptPath, dispatchedTo: now.sessionId, dispatchedAt: this.d.now(), successor: null,
      text: freshStartContext({
        name: personOf(now.name), roleLabel: now.roleLabel ?? (now.lead ? 'Lead' : 'Agent'), notePath: r.notePath!, transcriptPath,
        rolePackPath: this.d.rolePackPath(now), lanes: this.d.lanes(now.paneId), jobs,
      }),
    })
    // Cleared by someone else since the ask: no second `/clear`, that conversation gets the pointer.
    if (r.askedFrom && live !== r.askedFrom) {
      // Only a conversation born since the ask is that clear. Anything else waits: no pointer, and no `/clear` into it.
      const fresh = await this.d.bornSince(now, live, r.since ?? r.at).catch(() => false)
      if (this.state.requests[pane.paneId] !== r) return
      if (!fresh) {
        if (this.d.now() - r.at >= FRESH_NOTE_WAIT_MS) this.fail(now, r, 'it moved to another conversation')
        else this.note(r, WAITING_CONFIRM)
        return
      }
      const rec = this.state.records[now.paneId] = record(r.askedFrom)
      this.bind(now, rec, live)
      return
    }
    const askedAt = r.at
    // The record is on disk BEFORE the command: its SessionStart may arrive before the command's promise resolves.
    const rec = this.state.records[now.paneId] = record(live)
    Object.assign(r, { phase: 'clearing', cleared: true, at: this.d.now(), note: null })
    const unsent = () => { delete this.state.records[now.paneId]; Object.assign(r, { phase: 'writing', cleared: false, at: askedAt }) }
    if (!this.save()) { unsent(); return }
    this.publish()
    // Asked again up to the Enter: switched off after the paste, or already cleared, the line is taken back.
    let held = false
    const wanted = (): boolean => {
      const ok = this.state.requests[now.paneId] === r && !rec.successor && this.allowed(now, r)
      // A "no" to a line left in the input has it erased there: that `/clear` never went out.
      if (!ok && held && this.state.requests[now.paneId] === r && this.state.records[now.paneId] === rec && !rec.successor) {
        held = false
        unsent(); this.save(); this.revoke(); this.publish()
      }
      return ok
    }
    const res = await this.d.type(now, '/clear', wanted)
    held = res === 'unsubmitted'
    // Already done (its SessionStart came first), or gone.
    if (this.state.requests[now.paneId] !== r || r.phase !== 'clearing') return
    if (res === 'withdrawn' || res === 'failed') {
      unsent()
      this.save(); this.publish()
      if (!this.allowed(now, r)) this.revoke()
      else if (this.d.now() - askedAt >= FRESH_NOTE_WAIT_MS) this.fail(now, r, 'the new conversation could not be typed (someone at the pane)')
      else this.note(r, 'waiting for its input line to be free')
      return
    }
    if (res === 'unsubmitted') { this.note(r, '/clear is in its input line, not sent: press Enter'); this.publish() }
    this.d.telemetry({ event: 'fresh-start-clear', paneId: now.paneId, name: now.name, oldConversation: rec.oldConversation, transcriptPath, result: res })
  }

  private note(r: FreshStartRequest, note: string): void {
    if (r.note === note) return
    r.note = note
    this.save()
  }

  private fail(pane: PaneFacts, r: FreshStartRequest, why: string): void {
    Object.assign(r, { phase: 'failed', note: why })
    this.save(); this.publish()
    this.d.telemetry({ event: 'fresh-start-failed', paneId: pane.paneId, name: pane.name, why })
  }

  /** The one grouped item, updated in place. Agents that start by themselves or are already on their way are not asked about. */
  private publish(): void {
    const rows = this.rows().filter((r) => (r.phase === 'suggested' && !r.auto) || r.phase === 'failed')
    const open = rows.filter((r) => r.phase === 'failed' || !this.state.dismissed.includes(r.paneId))
    if (!open.length) {
      if (this.shown !== null) { this.shown = null; this.d.needsYou(null) }
      return
    }
    const item = {
      title: open.length === 1 ? `Fresh start suggested for ${open[0].name}` : `Fresh start suggested for ${open.length} agents`,
      detail: open.map((r) => `${r.name}: ${r.phase === 'failed' ? r.chip : r.why}`).join('\n'),
      actions: open.map((r) => ({ label: `Fresh start: ${r.name}`, action: `${FRESH_START_ACTION}${r.paneId}` })),
    }
    // Numbers move every tick; the item is re-sent only when WHO is listed changes (or one fails).
    const key = open.map((r) => `${r.paneId}:${r.phase}`).sort().join(',')
    if (key === this.shown) return
    this.d.needsYou({ ...item, update: this.shown !== null })
    this.shown = key
  }

  private save(): boolean { try { this.d.saveState(this.state); return true } catch { return false } }
}
