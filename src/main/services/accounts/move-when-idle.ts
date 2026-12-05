import { validModel } from '../../../shared/agent-model'
import { MOVE_FAILED_RETRY_MS, noteMoveCooldown } from './move-cooldown'
import type { AccountProfile, AccountSwitchResult, PendingMove } from '../../../shared/accounts'
import { switchRefusal, waitWords, WAIT_WORDS, type LiveSnapshot } from './switch'
import { lowQuotaVerdict, type AccountHeadroom } from './account-headroom'

/**
 * Move an agent to another account at its NEXT IDLE BOUNDARY (founder,
 * 2026-09-15: "how can I switch you [the Orchestrator] to my other
 * subscription?"). The immediate move (switch.ts) refuses while the agent is
 * working, and a coordinator is working almost all the time, so nobody ever
 * catches it idle. This queues the move and runs it the first time the agent
 * is at its prompt with an untouched composer and no subagent running — the
 * same draft-safe rule as every move — then tells the agent what happened.
 *
 * Two ways in:
 *   - a HUMAN queues it (pane menu "Move when idle", or an agent asked on the
 *     human's behalf through the API): pending at once;
 *   - an AGENT asks for ITSELF (`self: true`): the founder confirms once on a
 *     card (judge pattern); until then the request is `awaiting-confirm`, and
 *     a rejected or expired card drops it.
 *
 * `monitoring` counts as idle here, unlike the immediate move: the restart
 * ends the agent's background monitors, and the notice typed after the resume
 * says so, so the agent can re-arm them. A queued move times out (default
 * MOVE_WHEN_IDLE_TIMEOUT_MS) with a notice rather than waiting forever.
 *
 * Pure: the host supplies the live facts, the move itself and the surfaces.
 */

export const MOVE_WHEN_IDLE_TIMEOUT_MS = 6 * 60 * 60_000
export const MAX_TIMEOUT_HOURS = 48
/** 686b: a try that failed after the agent was released (code `released`) waits this long before the next one: the one
 *  per-pane wait every scheduled move shares (`move-cooldown.ts`). */
export { MOVE_FAILED_RETRY_MS }
/** 686b: refusals that clear by themselves; nothing was released. `cooldown` waits for its time, `released` starts the
 *  wait; every other code drops the move (686b r2: no fallback on flags or words). */
const WAIT_CODES: ReadonlySet<string> = new Set(['turn', 'draft', 'subagent', 'in-progress', 'pane-changed', 'delivering'])

/** How often a pending move re-checks the agent while it is busy. */
export const MOVE_WHEN_IDLE_POLL_MS = 2_000

export interface WhenIdleSnapshot extends LiveSnapshot {
  /** A subagent this agent started is still running (a stale one is not). */
  subagentsRunning: boolean
  /** 263: the agent's own background work armed right now — a FRESH agent-monitoring check at this
   *  boundary (Monitor, wakeup, cron, /loop, background task; ended work is not listed). The restart
   *  kills it, so only then is the agent told to re-arm. [] = checked, nothing armed (wins over a stale
   *  `monitoring` state); undefined = could not be checked. */
  armed?: string[]
}

export interface WhenIdlePane {
  paneId: string
  sessionId: string
  title: string
  accountProfileId: string
  claudeSessionId?: string
  /** No process: archived or failed. Moves without a relaunch, at once. */
  dormant: boolean
  /** 606: asleep now but starts by itself (queued for an agent slot): it will use the account, so the < 10 % gate applies. */
  startsBySelf?: boolean
  /** Where a dropped-move notice should point (tab + project of the pane). */
  tabId?: string | null
  projectId?: string | null
}

/** 606: the < 10 % gate is for agents that are live or will be; an asleep one is only rebound. */
export function lowQuotaGated(pane: Pick<WhenIdlePane, 'dormant' | 'startsBySelf'>): boolean {
  return !pane.dormant || pane.startsBySelf === true
}

export type WhenIdleNotice =
  /** `armed`: the background work the restart killed (empty = nothing to re-arm, the agent was not typed to). */
  | { kind: 'moved'; pane: WhenIdlePane; toId: string; toLabel: string; requestedBy: PendingMove['requestedBy']; armed: string[]; told: boolean; batchId?: string }
  | { kind: 'expired'; pane: WhenIdlePane; toId: string; toLabel: string; requestedBy: PendingMove['requestedBy']; waitingOn?: string; batchId?: string }
  | { kind: 'dropped'; pane: WhenIdlePane; toId: string; toLabel: string; reason: string; batchId?: string }
  | { kind: 'cancelled'; pane: WhenIdlePane; toId: string; toLabel: string; batchId?: string }
  /** 720: a try failed after the agent was stopped; the move stays queued. */
  | { kind: 'retrying'; pane: WhenIdlePane; toId: string; toLabel: string; reason: string; retryMinutes: number; batchId?: string }

export interface WhenIdleDeps {
  findPane(ref: { paneId?: string; sessionId?: string }): WhenIdlePane | null
  resolveAccount(ref: string): AccountProfile | null
  /** Null when an agent can run on `profile` now; else why not. */
  targetProblem(profile: AccountProfile): string | null
  /** How much of the target's week is left; null/absent = unknown (no gate). */
  headroom?(profileId: string): AccountHeadroom | null
  /** Same Claude account on two directories (account-groups): not a move. */
  sameAccount?(a: string, b: string): boolean
  /** Live state, draft fact and subagents; null when the pane has no live agent. */
  snapshot(pane: WhenIdlePane): Promise<WhenIdleSnapshot | null>
  /** The immediate move, with `allowMonitoring` (switch.ts). */
  move(pane: WhenIdlePane, toId: string, requestedBy: PendingMove['requestedBy'], confirmLowQuota?: number, model?: string, placementWhy?: string): Promise<AccountSwitchResult>
  /** After a successful move, ONLY when the agent must act (263): its armed work died, or the human asked. */
  notifyAgent(paneId: string, newSessionId: string | undefined, text: string): void
  notify(n: WhenIdleNotice): void
  /** The list changed (a row's chip). */
  publish(pending: PendingMove[]): void
  /** 669: the list changed: keep it on disk, so a restart restores it (`restore`). */
  save?(pending: PendingMove[]): void
  now(): number
  log(line: string): void
}

const MOVE_STATUSES: ReadonlySet<PendingMove['status']> = new Set(['pending', 'awaiting-confirm', 'moving'])
/** 669: a saved move as the controller wrote it (a hand-edited or torn file never arms a move). Pure. */
export function validSavedMove(m: unknown): m is PendingMove {
  const r = m as Partial<PendingMove> | null
  const text = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 512
  const time = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0
  return !!r && typeof r === 'object' && text(r.paneId) && text(r.toId) && typeof r.toLabel === 'string' && time(r.requestedAt) && time(r.expiresAt)
    && (r.requestedBy === 'human' || r.requestedBy === 'agent') && MOVE_STATUSES.has(r.status as PendingMove['status'])
    && (r.status !== 'awaiting-confirm' || text(r.cardId))
}

export const WHEN_IDLE_NOTICE = 'The move runs at the agent’s next idle boundary: at its prompt, nothing unsent in its composer, no subagent running. Its background monitors stop with the restart; only an agent that had some armed is told to re-arm them.'

/** 263: the most a post-move line may be. Every typed line starts a turn, and the first turn on
 *  a new account re-reads the whole conversation without a prompt cache. */
export const MOVED_NOTICE_MAX = 200

/** What kinds of armed work the agent-monitoring evidence names, in a stable order. Pure. */
export function armedKinds(armed: string[]): string[] {
  const kinds: Array<[RegExp, string]> = [
    [/^Monitor\b/, 'Monitor'], [/^\/loop\b|^woken periodically/, '/loop'], [/^ScheduleWakeup\b/, 'ScheduleWakeup'],
    [/^CronCreate\b/, 'CronCreate'], [/^background task/, 'background task'],
  ]
  const out: string[] = []
  for (const [re, name] of kinds) if (armed.some((e) => re.test(e)) && !out.includes(name)) out.push(name)
  if (!out.length && armed.length) out.push('background work')
  return out
}

/** The ONE short line typed into a moved agent (≤ MOVED_NOTICE_MAX chars), only when it has to act:
 *  its armed work died with the restart, or the human asked for it to be told. Pure. */
export function movedNoticeText(input: { toLabel: string; armed: string[] }): string {
  const kinds = armedKinds(input.armed)
  const head = `[Workspace] account-move: resumed on "${input.toLabel}".`
  const body = kinds.length ? ` The restart stopped your ${kinds.join(', ')}; re-arm what you still need.` : ' Conversation intact; nothing to re-arm.'
  const text = head + body
  if (text.length <= MOVED_NOTICE_MAX) return text
  // A very long label: keep the instruction, shorten the name.
  const room = Math.max(8, MOVED_NOTICE_MAX - (text.length - input.toLabel.length) - 1)
  return (`[Workspace] account-move: resumed on "${input.toLabel.slice(0, room)}…".` + body).slice(0, MOVED_NOTICE_MAX)
}

export class MoveWhenIdleController {
  private pending = new Map<string, PendingMove>() // paneId → move
  private running = new Set<string>()
  /** 669: restored moves that were `moving` when the app quit: if the pane already runs on the target, the move finished. */
  private cutByQuit = new Set<string>()
  private closed = false

  constructor(private readonly deps: WhenIdleDeps) {}

  /** Every change: the chips, and (669) the copy on disk. A closed controller (its process quit) changes nothing more. */
  private changed(): void {
    if (this.closed) return
    const list = this.list()
    this.deps.publish(list)
    this.deps.save?.(list)
  }

  /**
   * 669: the moves saved before a restart, back as they were: same target, deadline, asker and card. A `moving` one was
   * cut by the quit: it is pending again, and goes quietly if the pane already runs on the target. A batch's one summary
   * belongs to the run that opened it, so restored moves are announced loose. A pane with a newer request keeps it.
   * Returns what came back (the host re-attaches the founder's card to the `awaiting-confirm` ones).
   */
  restore(saved: readonly unknown[]): PendingMove[] {
    if (this.closed) return []
    const back: PendingMove[] = []
    for (const m of saved) {
      if (!validSavedMove(m) || this.pending.has(m.paneId)) continue
      const { batchId: _batch, waitingOn: _waiting, ...rest } = m
      const move: PendingMove = { ...rest, status: m.status === 'moving' ? 'pending' : m.status }
      // 686b r3 (the agent's #1): its wait after a failed release holds for every scheduler, not only for this row.
      if (typeof m.retryAfter === 'number' && m.retryAfter > this.deps.now()) noteMoveCooldown(m.paneId, m.retryAfter)
      if (m.status === 'moving') this.cutByQuit.add(m.paneId)
      this.pending.set(m.paneId, move)
      back.push(move)
    }
    if (back.length) {
      this.deps.log(`restored ${back.length} move-when-idle request(s) saved before the restart: ${back.map((m) => `${m.paneId} → ${m.toId} (${m.status})`).join(', ')}`)
      this.changed()
    }
    return back
  }

  /** 669: the app quits (or a test restarts it): nothing more is acted on or saved; the file keeps the last state. */
  close(): void {
    this.closed = true
    this.pending.clear()
    this.running.clear()
    this.cutByQuit.clear()
  }

  list(): PendingMove[] {
    return [...this.pending.values()].sort((a, b) => a.requestedAt - b.requestedAt)
  }

  get(paneId: string): PendingMove | null {
    return this.pending.get(paneId) ?? null
  }

  /**
   * Queue a move. Runs it at once when the agent is already idle (so the
   * caller never has to pick between the two verbs). `confirm` (an agent's
   * own request) leaves it `awaiting-confirm` until `confirm()`/`drop()`.
   */
  async queue(input: { model?: string; paneId?: string; sessionId?: string; account?: unknown; requestedBy: PendingMove['requestedBy']; requestedByTitle?: string; timeoutHours?: number; awaitConfirm?: boolean; cardId?: string; confirmLowQuota?: number; notifyAgent?: boolean; batchId?: string; placementWhy?: string }): Promise<
    | { ok: true; queued: true; paneId: string; pending: PendingMove; notice: string }
    | { ok: true; queued: false; moved: AccountSwitchResult & { ok: true } }
    | { ok: false; error: string; lowQuota?: { percentLeft: number; resetsAt?: number | null } }
  > {
    if (input.model !== undefined && !validModel(input.model)) return { ok: false, error: 'Invalid model for account move' }
    if (typeof input.account !== 'string' || !input.account.trim()) return { ok: false, error: '`account` (id or label) is required' }
    const pane = this.deps.findPane({ paneId: input.paneId, sessionId: input.sessionId })
    if (!pane) return { ok: false, error: 'pane not found (pass paneId or sessionId of a Claude pane)' }
    const target = this.deps.resolveAccount(input.account)
    if (!target) return { ok: false, error: `unknown account "${input.account}" (see workspace.accounts.list)` }
    if (target.id === pane.accountProfileId) return { ok: false, error: `this agent already runs on "${target.label}"` }
    if (this.deps.sameAccount?.(pane.accountProfileId, target.id)) return { ok: false, error: `not queued: "${target.label}" is the same Claude account this agent already runs on (two directories, one sign-in)` }
    if (!pane.claudeSessionId) return { ok: false, error: 'this pane has no identified Claude conversation to move' }
    const problem = this.deps.targetProblem(target)
    if (problem) return { ok: false, error: `not queued: ${problem}` }
    // Never queue agents onto an account that is nearly out of its week without the human's explicit OK.
    // 606: an asleep agent skips the gate (it is only rebound, never typed to); one that starts by itself does not.
    const gate = lowQuotaGated(pane) ? lowQuotaVerdict(this.deps.headroom?.(target.id), target.label, input.confirmLowQuota) : { ok: true as const }
    if (!gate.ok) return { ok: false, error: `not queued: ${gate.error}`, lowQuota: { percentLeft: gate.percentLeft, resetsAt: gate.resetsAt } }
    const hours = typeof input.timeoutHours === 'number' && Number.isFinite(input.timeoutHours) && input.timeoutHours > 0 ? Math.min(input.timeoutHours, MAX_TIMEOUT_HOURS) : null
    const now = this.deps.now()
    const existing = this.pending.get(pane.paneId)
    const move: PendingMove = {
      ...(input.model ? { model: input.model } : {}),
      paneId: pane.paneId, toId: target.id, toLabel: target.label,
      requestedAt: now,
      expiresAt: now + (hours ? hours * 3_600_000 : MOVE_WHEN_IDLE_TIMEOUT_MS),
      requestedBy: input.requestedBy,
      status: input.awaitConfirm ? 'awaiting-confirm' : 'pending',
      ...(input.cardId ? { cardId: input.cardId } : {}),
      ...(input.requestedByTitle ? { requestedByTitle: input.requestedByTitle } : {}),
      ...(typeof input.confirmLowQuota === 'number' ? { confirmLowQuota: input.confirmLowQuota } : {}),
      ...(input.notifyAgent ? { notifyAgent: true as const } : {}),
      ...(input.batchId ? { batchId: input.batchId } : {}),
      ...(input.placementWhy ? { placementWhy: input.placementWhy } : {}),
    }
    // A move already running is not replaced: the request is too late for it.
    if (existing && (existing.status === 'moving' || this.running.has(pane.paneId))) return { ok: false, error: `a move of this pane to "${existing.toLabel}" is running now` }
    // A new request replaces the old one for the pane (a later target wins). 686b r2 (the agent's #2): it keeps the wait a
    // failed release started, so asking again never restarts the agent sooner.
    if (existing?.retryAfter !== undefined && existing.retryAfter > this.deps.now()) move.retryAfter = existing.retryAfter
    this.pending.set(pane.paneId, move)
    this.deps.log(`${existing ? 'replaced' : 'queued'} move-when-idle for pane ${pane.paneId} (${pane.title}) → ${target.id}, by ${move.requestedBy}${move.status === 'awaiting-confirm' ? ', awaiting the founder' : ''}`)
    this.changed()
    if (move.status === 'awaiting-confirm') return { ok: true, queued: true, paneId: pane.paneId, pending: move, notice: WHEN_IDLE_NOTICE }
    // Already idle: move now, so "when idle" is never slower than "now".
    const ran = await this.attempt(pane.paneId)
    if (ran?.ok) return { ok: true, queued: false, moved: ran }
    const current = this.pending.get(pane.paneId)
    if (!current) return { ok: false, error: ran && !ran.ok ? ran.error : 'the move was dropped' }
    return { ok: true, queued: true, paneId: pane.paneId, pending: current, notice: WHEN_IDLE_NOTICE }
  }

  /** The founder approved an agent's own request: it is pending from now. */
  async confirm(paneId: string): Promise<boolean> {
    const move = this.pending.get(paneId)
    if (!move || move.status !== 'awaiting-confirm') return false
    // 669 r2: an approval after the move's own deadline does not run it (a card can outlive the request it confirms).
    if (this.deps.now() >= move.expiresAt) {
      this.pending.delete(paneId)
      const pane = this.deps.findPane({ paneId })
      if (pane) this.deps.notify({ kind: 'expired', pane, toId: move.toId, toLabel: move.toLabel, requestedBy: move.requestedBy, batchId: move.batchId })
      this.deps.log(`move-when-idle for pane ${paneId}: approved after its deadline; not run`)
      this.changed()
      return false
    }
    this.pending.set(paneId, { ...move, status: 'pending' })
    this.deps.log(`move-when-idle for pane ${paneId} confirmed by the founder`)
    this.changed()
    await this.attempt(paneId)
    return true
  }

  /** Cancelled by the human (chip) or the requesting agent. `too-late` once
   *  the move is running: the PTY is released and the pane is relaunching,
   *  and it completes whatever the chip says. */
  cancel(paneId: string): 'cancelled' | 'too-late' | 'none' {
    const move = this.pending.get(paneId)
    if (!move) return 'none'
    // 686b r2: a check still waiting on the agent's state is not too late; the attempt sees the request is gone.
    if (move.status === 'moving') return 'too-late'
    this.pending.delete(paneId)
    const pane = this.deps.findPane({ paneId })
    if (pane) this.deps.notify({ kind: 'cancelled', pane, toId: move.toId, toLabel: move.toLabel, batchId: move.batchId })
    this.deps.log(`move-when-idle for pane ${paneId} cancelled`)
    this.changed()
    return 'cancelled'
  }

  /** Dropped for a reason that is not the human's choice (card rejected, target gone). */
  drop(paneId: string, reason: string): boolean {
    const move = this.pending.get(paneId)
    if (!move) return false
    if (this.running.has(paneId) || move.status === 'moving') return false
    this.pending.delete(paneId)
    const pane = this.deps.findPane({ paneId })
    if (pane) this.deps.notify({ kind: 'dropped', pane, toId: move.toId, toLabel: move.toLabel, reason, batchId: move.batchId })
    this.deps.log(`move-when-idle for pane ${paneId} dropped: ${reason}`)
    this.changed()
    return true
  }

  /** One pass over every pending move: expire, or try the idle ones. */
  async tick(): Promise<void> {
    for (const move of this.list()) {
      if (move.status !== 'pending') continue
      if (this.deps.now() >= move.expiresAt) { this.expire(move); continue }
      await this.attempt(move.paneId)
    }
  }

  /**
   * Try one pending move now. Returns the switch result when a move was run
   * (ok or not), null when the agent was not at an idle boundary. A refusal
   * that cannot clear on its own (the target vanished, no conversation) drops
   * the request; a turn/draft/subagent refusal just waits (686b: by its code); a failure after the release waits
   * MOVE_FAILED_RETRY_MS.
   */
  private async attempt(paneId: string): Promise<AccountSwitchResult | null> {
    const move = this.pending.get(paneId)
    if (!move || move.status !== 'pending' || this.running.has(paneId)) return null
    const pane = this.deps.findPane({ paneId })
    if (!pane) { this.drop(paneId, 'the pane is gone'); return null }
    if (pane.accountProfileId === move.toId) {
      // 669: a move the quit cut mid-run that had already relaunched the pane there: it finished, nothing to tell anyone.
      if (this.cutByQuit.delete(paneId)) {
        this.pending.delete(paneId)
        this.deps.log(`move-when-idle for pane ${paneId}: it already runs on ${move.toId}; the move finished before the restart`)
        this.changed()
        return null
      }
      this.drop(paneId, `the agent already runs on "${move.toLabel}"`)
      return null
    }
    this.cutByQuit.delete(paneId)
    // 686b: a try that failed after the release is not repeated before its wait ends.
    if (move.retryAfter !== undefined && this.deps.now() < move.retryAfter) return null
    // 686b r2 (the agent's #1): the attempt is reserved BEFORE anything is awaited, so two overlapping idle checks never both
    // move; after the await the request must still be this one (not cancelled, replaced or failed meanwhile).
    this.running.add(paneId)
    try {
      // What the restart will kill, read at the boundary the move runs from (263).
      let armed: string[] = []
      let atLimit = false
      if (!pane.dormant) {
        const snap = await this.deps.snapshot(pane)
        if (this.pending.get(paneId) !== move) return null
        // 686b r3 (the agent's r2 #4): a request whose deadline passed while the agent's state was read never moves it.
        if (this.deps.now() >= move.expiresAt) { this.running.delete(paneId); this.expire(move); return null }
        if (!snap) return this.wait(move, 'no live agent session')
        const refusal = switchRefusal(snap, snap.subagentsRunning, { allowMonitoring: true })
        if (refusal) return this.wait(move, waitWords(refusal, snap.state))
        atLimit = !!snap.capacityStop && snap.capacityStop.kind !== 'login'
        // Fresh evidence decides; only an unreadable check falls back to the (cached) `monitoring` state.
        armed = snap.armed ?? (snap.state === 'monitoring' ? ['background work'] : [])
      }
      // The chip reads "moving" from here: Cancel is too late once the PTY goes.
      this.pending.set(paneId, { ...move, status: 'moving', waitingOn: atLimit ? WAIT_WORDS.atLimit : undefined })
      this.changed()
      let result: AccountSwitchResult
      try {
        result = await (move.placementWhy ? this.deps.move(pane, move.toId, move.requestedBy, move.confirmLowQuota, move.model, move.placementWhy)
          : move.model ? this.deps.move(pane, move.toId, move.requestedBy, move.confirmLowQuota, move.model) : this.deps.move(pane, move.toId, move.requestedBy, move.confirmLowQuota))
      } catch (err) {
        // 686b r2 (the agent's #4): a move that throws is a failure; how far it got is unknown, so it waits like a failed release.
        result = { ok: false, code: 'released', error: `not moved: ${err instanceof Error ? err.message : String(err)}` }
      }
      if (result.ok) {
        this.pending.delete(paneId)
        this.deps.log(`move-when-idle for pane ${paneId} ran: ${result.from} → ${result.to}${result.neverStarted ? ' (never started: fresh start, nothing announced)' : ''}`)
        // 193: a pane that never started a conversation has nothing to announce, and typing the notice
        // into its fresh agent would START one. Sleeping/archived panes only
        // change binding: neither a notice nor the move may wake them.
        // 263: no PTY input by default. A typed line starts a turn that re-reads the whole conversation
        // without a prompt cache on the new account; only an agent whose armed work died (or whose human
        // asked) is told, in one short line.
        if (!result.neverStarted && !result.dormant && !pane.dormant) {
          const told = !result.loginStopped && (armed.length > 0 || move.notifyAgent === true)
          if (told) this.deps.notifyAgent(paneId, result.sessionId, movedNoticeText({ toLabel: result.to, armed }))
          this.deps.notify({ kind: 'moved', pane, toId: move.toId, toLabel: move.toLabel, requestedBy: move.requestedBy, armed: told ? armed : [], told, batchId: move.batchId })
        }
        this.changed()
        return result
      }
      // 686b: decided by the code, never by the words or flags (the founder's PM: a copy error naming a `.../subagents/`
      // path read as "a subagent is running", and every idle moment restarted it again).
      const words = result.error.replace(/^not moved: /, '')
      const back: PendingMove = { ...move, status: 'pending' }
      const plain = result.code === 'draft' || result.code === 'subagent' ? WAIT_WORDS[result.code] : words
      if (WAIT_CODES.has(result.code)) { this.pending.set(paneId, back); this.wait(back, plain); return result }
      if (result.code === 'cooldown' || result.code === 'released') {
        const retryAfter = result.retryAfter ?? this.deps.now() + MOVE_FAILED_RETRY_MS
        const mins = Math.max(1, Math.round((retryAfter - this.deps.now()) / 60_000))
        this.pending.set(paneId, { ...back, retryAfter, waitingOn: result.code === 'released' ? `the last try failed (${words}); it tries again in ${mins} min` : words })
        if (result.code === 'released') {
          this.deps.log(`move-when-idle for pane ${paneId} failed after the release; next try in ${mins} min: ${words}`)
          this.deps.notify({ kind: 'retrying', pane, toId: move.toId, toLabel: move.toLabel, reason: words, retryMinutes: mins, batchId: move.batchId })
        }
        this.changed()
        return result
      }
      this.pending.set(paneId, back)
      // The attempt's own reservation ends here, so its drop is not refused as "running".
      this.running.delete(paneId)
      this.drop(paneId, words)
      return result
    } finally {
      this.running.delete(paneId)
      // 686b r2 (the agent's #4): never left `moving` (polling skips it and Cancel says too late): back to pending, with the wait.
      const left = this.pending.get(paneId)
      if (left && left.status === 'moving') {
        this.pending.set(paneId, { ...left, status: 'pending', retryAfter: this.deps.now() + MOVE_FAILED_RETRY_MS, waitingOn: 'the last try ended without an answer; it tries again in 30 min' })
        this.changed()
      }
    }
  }

  /** The request's deadline passed: it is gone, with its notice. */
  private expire(move: PendingMove): void {
    this.pending.delete(move.paneId)
    const pane = this.deps.findPane({ paneId: move.paneId })
    if (pane) this.deps.notify({ kind: 'expired', pane, toId: move.toId, toLabel: move.toLabel, requestedBy: move.requestedBy, waitingOn: move.waitingOn, batchId: move.batchId })
    this.deps.log(`move-when-idle for pane ${move.paneId} timed out${move.waitingOn ? ` (${move.waitingOn})` : ''}`)
    this.changed()
  }

  private wait(move: PendingMove, on: string): null {
    if (move.waitingOn !== on) {
      this.pending.set(move.paneId, { ...move, waitingOn: on })
      this.changed()
    }
    return null
  }
}
