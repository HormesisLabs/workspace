import { NO_REPLY_CAPTURED, NO_TURN_REPLY } from './agent-auto-reply-state'
import type { LastMessageResult } from './agent-last-message'
import type { AgentInteraction, InteractionAgent } from '../../shared/agent-interactions'
import type { PendingAutoReply, CodexReplyObservation, MissedReplyTurn, ReplyEndpoint, ReplyTurnInput, AutoReplyCursor } from './agent-auto-reply-state'

export type ReplyTurn = ReplyTurnInput
export interface AutoReplyStateStore {
  noteReplyHandover(id: string, at: number): Promise<void>
  noteExplicitReply(from: ReplyEndpoint, to: ReplyEndpoint): Promise<void>
  noteHumanReplyTurn?(from: ReplyEndpoint, before?: number): Promise<void>
  noteMissedReplyTurn?(input: MissedReplyTurn): Promise<void>
  noteUnroutedReplyTurn?(turn: ReplyTurnInput, routes: (sender: AgentInteraction) => boolean, notify?: (sender: AgentInteraction) => boolean): Promise<void>
  captureCodexReplyTurns?(input: CodexReplyObservation): Promise<void>
  captureReplyTurn(turn: ReplyTurnInput): Promise<void>
  pendingAutoReplies(limit?: number, after?: AutoReplyCursor): Promise<PendingAutoReply[]>
}
export interface AutoReplyPorts {
  state: AutoReplyStateStore
  /** true = queued; false = sender unavailable, leave the captured SQL row ready. */
  send(original: AgentInteraction, text: string): Promise<boolean>
  log(error: unknown): void
  /** 547: false = this pane's final text is not an answer to this sender. Absent = it answers everyone. */
  finalTextRoutes?(from: ReplyEndpoint, sender: AgentInteraction): boolean
  /** 547 r3: does a sender the text is not for get the one line? Absent = yes. */
  unroutedNotice?(sender: AgentInteraction): boolean
}

/** All durable state belongs to the interaction database. This class only orders events and avoids duplicate live queues. */
export class AgentAutoReply {
  private tail: Promise<void> = Promise.resolve()
  private inFlight = new Set<string>()
  private readonly codexReads = new Map<string, { revision: unknown; since: number; after?: number }>()
  private cursor?: AutoReplyCursor
  constructor(private ports: AutoReplyPorts) {}
  private enqueue(work: () => Promise<void>): Promise<void> {
    // Handover, explicit replies and completed turns retain their observed order across disk scheduling.
    const next = this.tail.then(work)
    this.tail = next.catch(error => { this.ports.log(error) })
    return this.tail
  }
  handed(item: AgentInteraction, at: number): Promise<void> {
    return this.enqueue(() => this.ports.state.noteReplyHandover(item.id, at))
  }
  replied(from: InteractionAgent, to: InteractionAgent): Promise<void> {
    return this.enqueue(() => this.ports.state.noteExplicitReply(from, to))
  }
  humanStarted(from: ReplyEndpoint): Promise<void> {
    return this.enqueue(async () => { await this.ports.state.noteHumanReplyTurn?.(from) })
  }
  /** Enqueued before handover; its synchronous Stop decision is known before this queued work runs. */
  ended(turn: ReplyTurn, capture: () => boolean = () => true): Promise<void> {
    return this.enqueue(async () => {
      if (!capture()) return
      if (turn.text?.trim()) await this.closeUnrouted(turn)
      await this.ports.state.captureReplyTurn(turn)
      await this.drain()
    })
  }
  /** 547: rows of senders this turn's text is not for close here (with one line, if `unroutedNotice`); capture takes the rest. */
  private closeUnrouted(turn: ReplyTurnInput): Promise<void> | undefined {
    const routes = this.ports.finalTextRoutes
    return routes && this.ports.state.noteUnroutedReplyTurn?.(turn, sender => routes(turn.from, sender), this.ports.unroutedNotice)
  }
  /** Reserve ordering before IO: a later handover cannot be consumed by this snapshot. */
  codexObserved(read: Promise<LastMessageResult>, from: ReplyEndpoint, since: number, humanAt?: number,
    valid: (msg: LastMessageResult) => boolean = () => true, consumed: () => void = () => {}): Promise<void> {
    return this.enqueue(async () => {
      const msg = await read
      if (!msg?.found || !valid(msg)) return // unreadable is not proof of a missed answer
      if (msg.codexHistoryReadable === false) return
      const starts = msg.codexTurnStarts ?? []
      const boundary = humanAt == null ? undefined : starts.find(at => at >= humanAt)
      const completions = msg.codexCompletedTurns ?? []
      const after = msg.codexHistoryComplete ? undefined : msg.codexHistoryFrom ?? Infinity
      const key = `${from.paneId ?? from.sessionId}:${msg.conversationId}`
      const revision = msg.codexRevision ?? msg.codexCompletedTurns
      const last = this.codexReads.get(key)
      if (revision != null && last?.revision === revision && last.since === since && last.after === after) { await this.drain(); return }
      const windows: CodexReplyObservation['windows'] = []
      // A handover owns exactly one interval: (previous task_started, this task_started].
      // If its first turn has no answer, later intervals can never capture it, even after a latch change/restart.
      for (let i = 0; i < starts.length; i++) {
        const start = starts[i], next = starts[i + 1]
        if (start < since) continue
        const window = { from, handedAfter: starts[i - 1], handedBefore: start, after }
        const ended = completions.find(turn => turn.startedAt === start && turn.at >= start && (next == null || turn.at < next))
        const human = boundary === start
        if (!human && ended?.text?.trim() && !ended.aborted) {
          await this.closeUnrouted({ ...window, text: ended.text, at: ended.at })
          windows.push({ start, previous: starts[i - 1], text: ended.text, at: ended.at })
          if (!this.ports.state.captureCodexReplyTurns) await this.ports.state.captureReplyTurn({ ...window, text: ended.text, at: ended.at })
        } else if (human || ended || next != null) {
          const unlocated = completions.some(turn => turn.startedAt == null && turn.at >= start && (next == null || turn.at < next))
          if (!unlocated) {
            const reason = human ? NO_REPLY_CAPTURED : NO_TURN_REPLY
            windows.push({ start, previous: starts[i - 1], reason })
            if (!this.ports.state.captureCodexReplyTurns) await this.ports.state.noteMissedReplyTurn?.({ ...window, reason })
          }
        }
      }
      if (this.ports.state.captureCodexReplyTurns && windows.length) await this.ports.state.captureCodexReplyTurns({ from, after, windows })
      if (revision != null) {
        this.codexReads.set(key, { revision, since, after })
        if (this.codexReads.size > 256) this.codexReads.delete(this.codexReads.keys().next().value!)
      }
      if (boundary != null) consumed()
      await this.drain()
    })
  }
  retry(): Promise<void> { return this.enqueue(() => this.drain()) }
  released(id: string): void { this.inFlight.delete(id) }
  async settled(): Promise<void> { let tail: Promise<void>; do { tail = this.tail; await tail } while (tail !== this.tail) }
  private async drain(): Promise<void> {
    const page = await this.ports.state.pendingAutoReplies(200, this.cursor)
    const last = page[page.length - 1]
    this.cursor = page.length === 200 && last ? { capturedAt: last.capturedAt, requestId: last.original.id } : undefined
    for (const pending of page) {
      if (this.inFlight.has(pending.original.id)) continue
      this.inFlight.add(pending.original.id)
      try {
        if (!await this.ports.send(pending.original, pending.text)) this.inFlight.delete(pending.original.id)
      } catch (error) { this.inFlight.delete(pending.original.id); this.ports.log(error) }
    }
  }
}

let host: AgentAutoReply | undefined
export const autoReplies = () => host
export const setAutoReplies = (value: AgentAutoReply | undefined) => { host = value }
export const flushAutoReplies = async () => { await host?.settled() }
