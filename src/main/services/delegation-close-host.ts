/**
 * 213 B: the connection between the close rules (`shared/delegation-close.ts`) and the events that carry them.
 * Every entry point is fire-and-forget safe: a failed ledger write logs and leaves the hand-off open (it closes on the
 * next signal), and never fails the message, toast or hook that triggered it.
 */
import type { AgentInteraction, InteractionClose } from '../../shared/agent-interactions'
import { closesBySender, closesForAssigneeToast, closesForAssigneeWords, closesForFollowUps, closesForPanes, notesForTurnEnd, resolveAssignee, type CloseDecision, type PaneRef, type ReportNote, type TurnWindow } from '../../shared/delegation-close'
import { finalMessageAsksQuestion } from '../../shared/agent-question'

export interface DelegationClosePorts {
  list(): Promise<AgentInteraction[]>
  close(decisions: ReadonlyArray<{ id: string; closed: InteractionClose }>): Promise<string[]>
  /** 429: receipts this host just closed by the assignee's own words at a turn end or in its toast (the ids the
   *  ledger accepted, never a refused or repeated close). Optional; must not throw into the close. */
  finished?(closed: ReadonlyArray<{ receipt: AgentInteraction; closed: InteractionClose }>): void
  /** 414: write or remove the "reported, not marked done" note on open receipts. Optional: without it no note is kept. */
  note?(notes: ReadonlyArray<ReportNote>): Promise<string[]>
  /** Every leaf in the tab tree → archived. Empty while the tree is not loaded. */
  panes(): ReadonlyMap<string, { archived: boolean }>
  /** r3: the pane (leaf id) that holds this PTY session now — how a session-only caller is matched across restarts. */
  paneOf(sessionId: string): string | null | undefined
  now?(): number
  log?(msg: string): void
}

export class DelegationCloseHost {
  private goneBefore = new Set<string>()
  /** 414: when each pane's last turn ended, as this host saw it (memory only: after a restart the first turn end of a
   *  pane has no "previous", and the turn's task is then not used as evidence). */
  private stops = new Map<string, number>()
  /** r2: the ORDER of what this host saw, not its timing. Every turn end and every at-Stop handover takes the next
   *  number. `ends` = the number of each pane's last turn end; `handed` = the number at which a brief handed over at a
   *  Stop was recorded as delivered. A handover recorded before a turn end was registered happened at an EARLIER
   *  Stop, so that turn end may answer it; one this host never recorded (a restart) is never answered by a bare line. */
  private seq = 0
  private ends = new Map<string, number>()
  private handed = new Map<string, number>()
  private timer?: ReturnType<typeof setInterval>
  constructor(private ports: DelegationClosePorts, private intervalMs = 60_000) {}

  private now() { return this.ports.now?.() ?? Date.now() }
  /** r3: a session-only caller (toast route, Stop hook) becomes { paneId, sessionId }, so a restart cannot orphan its hand-offs. */
  private resolve(from: PaneRef): PaneRef {
    try { return resolveAssignee(from, s => this.ports.paneOf(s)) } catch { return from }
  }
  private async apply(decisions: CloseDecision[], what: string): Promise<string[]> {
    if (!decisions.length) return []
    try { return await this.ports.close(decisions) } catch (e) { this.ports.log?.(`[delegation-close] ${what}: ${e}`); return [] }
  }

  /** 429: the closes the ledger just accepted, with their receipts, go to `finished` (the sender is told once). */
  private tell(items: readonly AgentInteraction[], decisions: readonly CloseDecision[], done: readonly string[]): void {
    if (!this.ports.finished || !done.length) return
    try {
      const closed = decisions.filter(d => done.includes(d.id)).flatMap(d => { const receipt = items.find(i => i.id === d.id); return receipt ? [{ receipt, closed: d.closed }] : [] })
      if (closed.length) this.ports.finished(closed)
    } catch (e) { this.ports.log?.(`[delegation-close] finished: ${e}`) }
  }

  /** r2: a brief was delivered by a handover at a Stop (queue-input's settle, after the ledger noted it). */
  handedAtStop(receiptId: string): void {
    this.handed.set(receiptId, ++this.seq)
    if (this.handed.size > 500) this.handed.delete(this.handed.keys().next().value!)
  }
  /** What this host knows about at-Stop handovers right now. `since` = the pane's previous turn end. */
  private window(prevStopAt: number | undefined, since: number | undefined): TurnWindow {
    const handedBefore = new Set(this.handed.keys())
    const handedThisTurn = new Set(since === undefined ? [] : [...this.handed].filter(([, n]) => n > since).map(([id]) => id))
    return { prevStopAt, handedBefore, handedThisTurn }
  }

  /** An assignee's message (to = its recipient) or its turn's final message.
   *  414: a turn end is also where the turn's task is known (`turn`), and where a turn with no completion line leaves
   *  its note. `asked` is read from the words here (the Stop route's own detector, without its permission-refusal
   *  input): a turn that ended on a question reports nothing.
   *  r2: everything that places this turn end in ORDER (its time, its number, the handovers known so far) is taken
   *  synchronously, before the first await. The Stop route calls this before it hands the waiting messages over, so
   *  a brief handed over at this very Stop is always recorded after it and can never be answered by it. */
  async assigneeSaid(e: { from: PaneRef; to?: PaneRef; text: string | null | undefined; via: 'message' | 'turn' | 'toast' }): Promise<string[]> {
    if (!e.from.paneId && !e.from.sessionId) return []
    const from = this.resolve(e.from), at = this.now(), key = from.paneId ?? from.sessionId!
    const turn = this.window(e.via === 'turn' ? this.stops.get(key) : undefined, e.via === 'turn' ? this.ends.get(key) : undefined)
    if (e.via === 'turn') { this.stops.set(key, at); this.ends.set(key, ++this.seq) }
    try {
      const items = await this.ports.list()
      const decisions = closesForAssigneeWords(items, { ...e, from, at, turn })
      if (e.via === 'turn' && !decisions.length && this.ports.note) {
        const notes = notesForTurnEnd(items, { from, text: e.text, asked: !!e.text && finalMessageAsksQuestion(e.text), at, turn })
        if (notes.length) await this.ports.note(notes).catch(err => this.ports.log?.(`[delegation-close] note: ${err}`))
      }
      const done = await this.apply(decisions, e.via)
      if (e.via !== 'message') this.tell(items, decisions, done)
      return done
    } catch (err) { this.ports.log?.(`[delegation-close] ${e.via}: ${err}`); return [] }
  }

  /** r2: the assignee's own workspace_toast. `info` closes its open hand-offs; `warn` / `error` never do. */
  async assigneeToasted(e: { from: PaneRef; severity?: string | null; title: string }): Promise<string[]> {
    if (!e.from.paneId && !e.from.sessionId) return []
    const from = this.resolve(e.from), at = this.now(), key = from.paneId ?? from.sessionId!
    const turn = this.window(this.stops.get(key), this.ends.get(key))
    try {
      const items = await this.ports.list(), decisions = closesForAssigneeToast(items, { ...e, from, at, turn })
      const done = await this.apply(decisions, 'toast')
      this.tell(items, decisions, done)
      return done
    } catch (err) { this.ports.log?.(`[delegation-close] toast: ${err}`); return [] }
  }

  /** The sender (caller) or the human (caller undefined) marks a hand-off done. */
  async markDone(id: string, caller: PaneRef | undefined): Promise<{ ok: true } | { ok: false; error: string }> {
    const d = closesBySender(await this.ports.list(), id, caller, this.now())
    if ('error' in d) return { ok: false, error: d.error }
    const done = await this.ports.close(d)
    return done.length ? { ok: true } : { ok: false, error: 'already closed' }
  }

  /** One pane sweep: archived now, or missing on two sweeps in a row. */
  async sweep(): Promise<string[]> {
    try {
      const items = await this.ports.list()
      const { decisions, gone } = closesForPanes(items, this.ports.panes(), this.goneBefore, this.now())
      this.goneBefore = gone
      // 414: the same pass closes a task its sender explicitly replaced (task receipts only). A pane close wins for a
      // row both rules name (the ledger keeps the first close of a batch).
      return await this.apply([...decisions, ...closesForFollowUps(items, this.now())], 'pane sweep')
    } catch (e) { this.ports.log?.(`[delegation-close] pane sweep: ${e}`); return [] }
  }

  /** 414: a brief was just delivered: close what it explicitly replaces now, not at the next sweep. Never touches the
   *  pane rule (its two-sweeps count belongs to `sweep`). */
  async followUps(): Promise<string[]> {
    try { return await this.apply(closesForFollowUps(await this.ports.list(), this.now()), 'follow-up') }
    catch (e) { this.ports.log?.(`[delegation-close] follow-up: ${e}`); return [] }
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.sweep(), this.intervalMs)
    this.timer.unref?.()
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = undefined }
}

let host: DelegationCloseHost | undefined
export const setDelegationCloseHost = (h: DelegationCloseHost | undefined) => { host = h }
/** The live host, or undefined before `main/index.ts` installs it (tests, early boot): every caller tolerates that. */
export const delegationCloses = () => host
