import { randomUUID } from 'node:crypto'
import { recordTriageReceipt } from './approval-triage-receipts'

/** 460: unconfirmed automatic approvals belong to the lead. Only its explicit to-human decision raises a card. */

export interface LeadReviewPane { sessionId: string; leafId: string; name: string; paneTitle: string; projectName: string | null }
export interface LeadReviewLead { paneId: string; sessionId: string; name: string }
export interface LeadReviewEpisode {
  id: string
  pane: LeadReviewPane
  /** The pane's pending-request key (`call:observation:…`). */
  callKey: string
  command: string
  lead: LeadReviewLead
  createdAt: number
  deadlineAt: number
}
export type LeadReviewOutcome = 'not-blocked' | 'to-human'
export const LEAD_REVIEW_CAPACITY = 64
/** The most of a command the lead's line carries; the row has it whole. */
export const LEAD_REVIEW_LINE_MAX = 2000
/** Legacy exported interval; 460 no longer schedules authority promotion on it. */
export const NOT_BLOCKED_RECHECK_MS = 5 * 60_000

export interface LeadReviewDeps {
  now(): number
  /** The lead's window in minutes (the approvals setting, shared with Claude prompts). */
  windowMin(): number
  pane(sessionId: string): LeadReviewPane | null
  /** 'user' / 'follow' panes are the human's own. */
  relationship(leafId: string): string | null
  owner(leafId: string): Promise<LeadReviewLead | null>
  /** The pane's current state as the map shows it (`blocked`, `working`, …). */
  state(sessionId: string): string | undefined
  /** Is this exact request still pending in the pane? */
  pending(sessionId: string, callKey: string): boolean
  /** Why only the human may see this command (destructive, outbound, credentials, settings), or null. */
  founderOnly(command: string): string | null
  /** 727: the pane's own word now (`shared/codex-human-wait.ts` `codexPaneWord`): `human` (it shows "Action Required":
   *  only a click there answers it), `resting` (its own report says the turn is over), or null. Absent: null. */
  paneWord?(sessionId: string): 'human' | 'resting' | null
  /** The lead's line, pushed through its hooks; false when the pane cannot take one. The line is taken later (the
   *  lead's next hook): `failed` is called if that delivery is then rejected (its inbox is full, the lead closed first).
   *  A line withdrawn because the review is over is not a failure. */
  wakeLead(ep: LeadReviewEpisode, text: string, failed: (err: unknown) => void): boolean
  /** A founder-visible quiet line. `waiting`: the open "waiting on its lead" record. */
  record(ep: LeadReviewEpisode, title: string, detail: string, waiting: boolean): void
  clearRecord(ep: LeadReviewEpisode): void
  log(event: string, fields: Record<string, unknown>): void
}

type Entry = { ep: LeadReviewEpisode; toHuman: (note?: string) => void }
/** 727: reviews closed because the pane said "Action Required", kept briefly so a lead acting on its line hears why. */
const HANDED_MAX = 256

export function leadReviewLine(ep: LeadReviewEpisode, blocked: boolean, _windowMin: number): string {
  const shown = ep.command.length > LEAD_REVIEW_LINE_MAX
    ? `${ep.command.slice(0, LEAD_REVIEW_LINE_MAX)} … (the first ${LEAD_REVIEW_LINE_MAX.toLocaleString('en-US')} of ${ep.command.length.toLocaleString('en-US')} characters)` : ep.command
  return [
    `[approval] ${ep.pane.name} (Codex, pane "${ep.pane.paneTitle}"${ep.pane.projectName ? `, ${ep.pane.projectName}` : ''}) asked to run: ${shown}`,
    `Codex's own auto-reviewer is still deciding this request (its pane does not show "Action Required"), so nobody needs to click yet and there is nothing to allow or deny. Right now the agent is ${blocked ? 'still marked blocked on this request' : 'not blocked on this request'}.`,
    'If the pane turns to "Action Required", Codex is waiting for a human click: Workspace hands it to the human as a permission by itself, and this row leaves your list.',
    `You are its lead. If the agent has moved on, settle it with workspace.approvals.decide({id: "${ep.id}", decision: "not-blocked", reason: "…"}); if its reviewer has sat on it for minutes, decision "to-human" with a reason.`,
    'Only to-human (or the pane turning "Action Required") sends this request to the human.',
  ].join('\n')
}

export class CodexLeadReview {
  private open = new Map<string, Entry>()
  private handed = new Map<string, string>()
  constructor(private d: LeadReviewDeps) {}

  list(): LeadReviewEpisode[] { return [...this.open.values()].map((e) => e.ep) }
  has(id: string): boolean { return this.open.has(id) }
  /** Is the agent still stopped on this request: the request is pending and the pane reads blocked. */
  blocked(ep: LeadReviewEpisode): boolean { return this.d.pending(ep.pane.sessionId, ep.callKey) && this.d.state(ep.pane.sessionId) === 'blocked' }
  awaitsLead(id: string, leadSessionId: string): boolean {
    const e = this.open.get(id)
    return !!e && e.ep.lead.sessionId === leadSessionId && this.d.pending(e.ep.pane.sessionId, e.ep.callKey)
  }
  /** Rows for `workspace.approvals.list`: the caller's open reviews, settled ones swept first. */
  forLead(sessionId: string): Array<LeadReviewEpisode & { blocked: boolean; agentState: string }> {
    this.sweep()
    this.followPaneWords()
    return this.list().filter((e) => e.lead.sessionId === sessionId)
      .map((e) => ({ ...e, blocked: this.blocked(e), agentState: this.d.state(e.pane.sessionId) ?? 'unknown' }))
  }

  /**
   * The hold ended with the request still pending and no reviewer deny. Resolves `true` when the lead has it
   * or has insufficient evidence for human admission. Only an explicit lead decision can invoke `toHuman`.
   * Never grants execution authority and never escalates on a clock.
   */
  async route(sessionId: string, callKey: string, command: string, toHuman: (note?: string) => void): Promise<boolean> {
    try {
      if (!command.trim() || this.d.state(sessionId) !== 'blocked') return true
      if ([...this.open.values()].some((e) => e.ep.pane.sessionId === sessionId && e.ep.callKey === callKey)) return true
      if (this.open.size >= LEAD_REVIEW_CAPACITY) { this.d.log('lead-review-capacity', { sessionId, callKey }); return true }
      const pane = this.d.pane(sessionId)
      if (!pane) return true
      const lead = await this.d.owner(pane.leafId)
      if (!lead || lead.sessionId === sessionId) { this.d.log('lead-review-unowned', { sessionId, callKey }); return true }
      // Owner lookup yields: recheck both the exact request and the live state
      // before waking a lead. Moving on dismisses only this status review; it
      // never clears native pending evidence or grants execution permission.
      if (!this.d.pending(sessionId, callKey)) return true
      // 727: the pane turned "Action Required" during the lookup: the human's, never a lead's row.
      if (this.paneWord(sessionId) === 'human') { toHuman(); return true }
      if (this.d.state(sessionId) !== 'blocked') {
        const receipt = { id: callKey, paneId: pane.leafId, at: this.d.now(), outcome: 'not-blocked' as const, tier: 1 as const, rule: 'codex-live-state', reason: 'worker no longer blocked after owner lookup; native permission unchanged' }
        this.d.log('approval-triage', receipt)
        recordTriageReceipt(receipt)
        return true
      }
      const now = this.d.now(), windowMin = this.d.windowMin()
      if (!(windowMin > 0)) return true
      const ep: LeadReviewEpisode = { id: randomUUID(), pane, callKey, command, lead, createdAt: now, deadlineAt: now + windowMin * 60_000 }
      const entry: Entry = { ep, toHuman }
      this.open.set(ep.id, entry)
      if (!this.d.wakeLead(ep, leadReviewLine(ep, this.blocked(ep), windowMin), (err) => this.undelivered(entry, err))) this.undelivered(entry, 'lead cannot accept a message')
      // A synchronous delivery failure leaves the review available in approvals.list.
      if (this.open.get(ep.id) !== entry) return true
      this.d.record(ep, `${pane.name} is waiting on ${lead.name} to look at a Codex request`, command, true)
      this.d.log('lead-review-open', { id: ep.id, pane: pane.leafId, lead: lead.name, deadlineAt: ep.deadlineAt })
      return true
    } catch (err) {
      this.d.log('lead-review-error', { err: String(err) })
      return true
    }
  }

  private finish(entry: Entry, reason: string): void {
    if (this.open.get(entry.ep.id) !== entry) return
    this.open.delete(entry.ep.id)
    try { this.d.clearRecord(entry.ep) } catch { /* the record ages out */ }
    this.d.log('lead-review-closed', { id: entry.ep.id, reason })
  }

  private handUp(entry: Entry, reason: string): void {
    this.finish(entry, reason)
    // Explicit handoff only, rechecked against the live pending request.
    if (this.blocked(entry.ep)) entry.toHuman(reason)
  }

  private undelivered(entry: Entry, err: unknown): void {
    if (this.open.get(entry.ep.id) !== entry) return
    if (!this.d.pending(entry.ep.pane.sessionId, entry.ep.callKey)) { this.finish(entry, 'settled before delivery'); return }
    this.d.log('lead-review-undelivered', { id: entry.ep.id, err: String(err) })
    // Keep the row available to approvals.list; never turn delivery failure into a human ask.
  }

  /** Exact settlement or a reviewer receipt withdraws this lead triage; it grants no permission. */
  withdraw(sessionId: string, callKey: string): void {
    for (const entry of [...this.open.values()]) {
      if (entry.ep.pane.sessionId !== sessionId || entry.ep.callKey !== callKey) continue
      // 727: the route's watch saw "Action Required" first and handed it up itself.
      if (this.paneWord(sessionId) === 'human') this.noteHanded(entry)
      this.finish(entry, 'triage withdrawn by the request lifecycle')
    }
  }

  private paneWord(sessionId: string): 'human' | 'resting' | null {
    try { return this.d.paneWord?.(sessionId) ?? null } catch { return null }
  }

  /** 727: Codex says a human click answers it: the human's now, as a permission; the row leaves the lead. */
  private toHumanNow(entry: Entry): void {
    if (this.open.get(entry.ep.id) !== entry) return
    this.noteHanded(entry)
    this.finish(entry, 'the pane shows Action Required: handed to the human')
    entry.toHuman()
  }

  /** What a lead acting on this row later hears (a 409, not "no open approval"). */
  private noteHanded(entry: Entry): void {
    this.handed.set(entry.ep.id, `${entry.ep.pane.name}'s pane shows "Action Required": Codex is waiting for a human click there, so Workspace handed this request to the human as a permission. There is nothing for you to decide.`)
    if (this.handed.size > HANDED_MAX) this.handed.delete(this.handed.keys().next().value!)
  }

  /** 727: rows follow the pane's own word: "Action Required" → the human; a turn its own report calls over → closed
   *  (a stale row), with a receipt. Neither touches the pending request: only exact evidence ends that. */
  private followPaneWords(): void {
    for (const entry of [...this.open.values()]) {
      const word = this.paneWord(entry.ep.pane.sessionId)
      if (word === 'human') this.toHumanNow(entry)
      else if (word === 'resting') {
        const receipt = { id: entry.ep.callKey, paneId: entry.ep.pane.leafId, at: this.d.now(), outcome: 'not-blocked' as const, tier: 1 as const, rule: 'codex-own-report', reason: "the agent's own report says its turn is over; native permission unchanged" }
        this.d.log('approval-triage', receipt)
        recordTriageReceipt(receipt)
        this.finish(entry, "the agent's own report says its turn is over")
      }
    }
  }

  /** Close every review whose request exact evidence has cleared (or whose pane is gone). */
  sweep(sessionId?: string): void {
    for (const entry of [...this.open.values()]) {
      if (sessionId && entry.ep.pane.sessionId !== sessionId) continue
      if (!this.d.pending(entry.ep.pane.sessionId, entry.ep.callKey)) this.finish(entry, 'the request is no longer pending')
    }
  }

  /** The lead's one call. Only the recorded lead's own session may make it. */
  decide(id: string, callerSessionId: string | null, decision: unknown, reason: unknown): { ok: true; outcome: LeadReviewOutcome | 'settled' } | { ok: false; status: number; error: string } {
    const entry = this.open.get(id)
    const handed = this.handed.get(id)
    if (!entry && handed) return { ok: false, status: 409, error: handed }
    if (!entry) return { ok: false, status: 404, error: `no open approval ${id} (settled, handed to the human or never opened)` }
    const ep = entry.ep
    if (!callerSessionId || callerSessionId !== ep.lead.sessionId) return { ok: false, status: 403, error: `only ${ep.lead.name} (the recorded lead) can settle this` }
    if (!this.d.pending(ep.pane.sessionId, ep.callKey)) { this.finish(entry, 'the request is no longer pending'); return { ok: true, outcome: 'settled' } }
    // 727: an "Action Required" pane is never the lead's to call not-blocked (BirdBite, 30 Nov: two such, an hour stuck).
    if (decision !== 'to-human' && this.paneWord(ep.pane.sessionId) === 'human') { this.toHumanNow(entry); return { ok: false, status: 409, error: this.handed.get(id)! } }
    const why = typeof reason === 'string' ? reason.trim().slice(0, 1000) : ''
    if (decision === 'to-human') {
      if (!why) return { ok: false, status: 400, error: 'reason required: say why this one needs the human' }
      this.d.record(ep, `${ep.lead.name} handed ${ep.pane.name}'s Codex request to you`, `${ep.command} — ${why}`, false)
      this.handUp(entry, `handed up by ${ep.lead.name}: ${why}`)
      return { ok: true, outcome: 'to-human' }
    }
    if (decision === 'not-blocked') {
      this.d.record(ep, `${ep.lead.name} checked ${ep.pane.name}: not blocked`, `${ep.command}${why ? ` — ${why}` : ''}`, false)
      this.finish(entry, `not blocked, says ${ep.lead.name}${why ? `: ${why}` : ''}`)
      return { ok: true, outcome: 'not-blocked' }
    }
    if (decision === 'allow' || decision === 'deny') return { ok: false, status: 400, error: "nothing to allow or deny: Codex's own reviewer is still deciding this request. Use 'not-blocked' (you looked, the agent is moving) or 'to-human'." }
    return { ok: false, status: 400, error: "decision must be 'not-blocked' or 'to-human' for a Codex request" }
  }
}
