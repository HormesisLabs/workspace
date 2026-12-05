/**
 * The heavy-slot broker — the live half of shared/heavy-slots.ts.
 *
 * It lives in the main process on purpose: it must outlive every agent pane,
 * because a budget that dies with the agent holding it is not a budget. The
 * state is in memory only — after a Workspace restart there are no slots held
 * and no processes of ours running either, so there is nothing to restore.
 *
 * It has ONE input for ground truth: the governor's 30 s `ps` sample, pushed
 * in through `feedSample`. The dependency direction is the one
 * agent-sleep-memory settled for the janitor — the governor pushes, this reads
 * nothing back, and this imports nothing from the governor's main-process half.
 *
 * 451 (PM ruling A, 21 Oct): it now ADMITS. A heavy spawn (`admit()` →
 * `heavySpawn.take`) and an agent's own `workspace.heavy.acquire` get a ticket:
 * granted, or queued with a position and an ETA ("queued for the heavy slot",
 * never "failed"); the budget is memory headroom beside the CPU ceiling
 * (shared/heavy-slots.ts). A queued spawn's pane exists at once with its command
 * held in pty-manager; `onStarted` types it. Naming unticketed simulators,
 * Docker and suites on the Host chip and to leads is s2 (item D): until then a
 * violation is a log line, as before.
 */
import os from 'os'
import {
  acquire, bind, claim, detachedBindingProblem, budgetForCores, createState, describeSlots, describeWait, drain, etaText, reconcile, release, requeue, ticketStatus,
  UNUSED_PARK_MAX_MS, type PassedOver,
  type AcquireRequest, type AcquireResult, type DestinationCheck, type HeavyKind, type HeavySlotsState, type HeavyTicket, type HostReading, type SampledProcess,
  bookingExplanation, heavyHolds, markBusy, untrackedHeavy, type SlotOwner, type SlotViolation, type TicketStatus, type UntrackedHeavy,
} from '../../shared/heavy-slots'
import type { AdmissionHold } from '../../shared/memory-admission'
import { heavyHoldCause, type HoldCause } from '../../shared/heavy-hold-cause'
import type { HostProcess } from '../../shared/host-governor'

export interface HeavySlotsDeps {
  now: () => number
  cores: () => number
  budget?: () => number | null
  log: (level: 'info' | 'warn', line: string) => void
  /** Violations seen for the first time, at most one call per sample. */
  onViolations?: (violations: SlotViolation[], state: HeavySlotsState) => void
  /** Slots taken back from a grant whose process was gone. */
  /** 669c C4: `reasons` = each reclaimed ticket's reason, the words its holder is told. */
  onReclaimed?: (tickets: HeavyTicket[], state: HeavySlotsState, reasons?: Map<string, string>) => void
  /** 669c C4 r2: after every governor sample (the reclaim notices still owed are retried here). */
  afterSample?: () => void
  /** 669c C4 r3: does the holder's pane still exist? (a render/browser/simulator ticket is held while its kind lives, unless
   *  its pane is gone). Absent: assume it does. */
  paneAlive?: (paneId: string) => boolean
  /** 678: grants that went unused and are back at the front of the queue, waiting for their owners (they are told). */
  onRequeued?: (tickets: HeavyTicket[], state: HeavySlotsState) => void
  /** 678 r1: these tickets no longer wait for their owner (asked for, released, or dropped): a re-queue notice not yet
   *  delivered must not reach the pane any more. */
  onRequeueOver?: (ticketIds: string[]) => void
  /** A queued caller's turn came. */
  onStarted?: (tickets: HeavyTicket[], state: HeavySlotsState) => void
  /** 528 r1: why a run in `destination` (a ticket's bound folder) must not start now, or null (`useDestinationCheck`). */
  destinationProblem?: (destination: string | null) => string | null
  /** 546: the project name of a tab, for the untracked list. */
  projectOf?: (tabId: string) => string | null
}

export interface EndedHeavyTicket {
  ticket: string
  state: 'released' | 'reclaimed'
  at: number
  elapsedMs: number
  reason: string
}

/** 678 r1: the admission signals that are about memory now, and the floor lines that are (`floorBlock`: RAM, critical). */
const PRESSURE_SIGNAL: ReadonlySet<string> = new Set(['pressure-warn', 'pressure-critical'])
const MEMORY_FLOOR = /RAM available|memory pressure/

export class HeavySlotsBroker {
  // Bounded, in-memory history: a disappeared ticket must explain itself to its holder.
  private ended = new Map<string, EndedHeavyTicket>()

  endedTicket(id: string): EndedHeavyTicket | null { return this.ended.get(id) ?? null }
  recentlyEnded(): EndedHeavyTicket[] { return [...this.ended.values()].reverse() }
  private noteEnded(ticket: HeavyTicket, state: EndedHeavyTicket['state'], reason: string): void {
    const at = this.deps.now()
    this.ended.set(ticket.id, { ticket: ticket.id, state, at, elapsedMs: at - (ticket.grantedAt ?? ticket.requestedAt), reason })
    while (this.ended.size > 100) this.ended.delete(this.ended.keys().next().value!)
  }

  private sampledProcesses: SampledProcess[] = []
  private sampledAt = Number.NEGATIVE_INFINITY
  /** 546: the untracked list as of the last sample, with how long each row has been busy (`markBusy`). */
  private untrackedRows: UntrackedHeavy[] = []
  private busySince = new Map<number, number>()
  private state: HeavySlotsState
  /** Pids already named, so a run that lasts an hour is reported once, not 120 times. */
  private reported = new Set<number>()
  /** 451: callers waiting on a ticket (`waitFor`), woken when it starts or leaves. */
  private waiting = new Map<string, Set<() => void>>()
  /** 528 r1 (Reviewer R2): set by the API that knows the drives (`installHeavyApi`); asked before EVERY grant. */
  private destinationProblem: ((destination: string | null) => string | null) | null = null

  constructor(private deps: HeavySlotsDeps) {
    // 642 r2: nothing is granted before the governor's first sample (it lands after the API server is up).
    this.state = createState({ budget: deps.budget?.() ?? budgetForCores(deps.cores()), awaitSample: true })
  }

  /** 528 r1: install the drive check every grant asks first (the queue's promotions included). */
  useDestinationCheck(fn: (destination: string | null) => string | null): void { this.destinationProblem = fn }

  /** Releases check their drive at admission; an admitted release must never be demoted. */
  private check: DestinationCheck = (t) => {
    const fn = this.destinationProblem ?? this.deps.destinationProblem
    if (!fn || (t.kind === 'release' && t.grantedAt !== null)) return null
    try { return fn(t.destination ?? null) } catch (err) {
      return `the drive of ${t.destination ?? 'its folder'} could not be checked (${err instanceof Error ? err.message : String(err)}): nothing was admitted`
    }
  }

  /** 528 r1: why this ticket's own drive holds it now, or null. */
  destinationProblemOf(ticketId: string): string | null {
    const t = this.state.granted.find((g) => g.id === ticketId) ?? this.state.queue.find((q) => q.id === ticketId)
    return t ? this.check(t) : null
  }

  /**
   * 528 r1 (Reviewer R2): a granted ticket is checked again where its command is released. If its drive cannot take the
   * run now, it goes back to the head of the queue (its command stays held), the slot passes on, and the reason is
   * returned; null when it may run.
   */
  recheck(ticketId: string): string | null {
    const t = this.state.granted.find((g) => g.id === ticketId)
    const held = t ? this.check(t) : null
    if (!t || !held) return null
    this.state = requeue(this.state, ticketId, held)
    this.deps.log('info', `${ticketId} waits again for its drive: ${held}`)
    const { state, started, passed } = drain(this.state, this.deps.now(), this.check)
    this.state = state
    this.notePassed(passed)
    if (started.length) this.announce(started)
    return held
  }

  current(): HeavySlotsState { return this.state }

  /** 546: heavy processes and Docker / VM / simulator groups no slot pays for, from the last governor sample. */
  untracked(): UntrackedHeavy[] { return this.untrackedRows }

  describe(): string { return describeSlots(this.state, this.deps.now()) }

  /** 642: what holds heavy grants now by the broker's clock (stale sample, warn/critical pressure, recovery window). */
  admissionHolds(): AdmissionHold[] { return heavyHolds(this.state, this.deps.now()) }

  /** 678: while admission is held (a signal above, or a floor), what drives it in plain words; null while it is open. */
  holdCause(): HoldCause | null {
    const m = this.state.memory
    if (!m || !this.memoryHeld()) return null
    const cause = heavyHoldCause({ pressure: m.memPressure ?? null, availableMem: m.availableMem, swapUsed: m.swapUsed, swapTotal: m.swapTotal, compressedMem: m.compressedMem ?? null, untracked: this.untrackedRows })
    // 708: at a warn hold with promised memory, say what is booked and for whom (the numbers are unchanged).
    const booking = this.admissionHolds().some((h) => h.signal === 'pressure-warn') ? bookingExplanation(this.state.granted) : null
    if (!booking) return cause
    return cause ? { text: `${cause.text} ${booking}.`, evidence: [...cause.evidence, `booked: ${booking}`] } : { text: `${booking}.`, evidence: [`booked: ${booking}`] }
  }

  /** 678: runs waiting behind a held admission, for Health: how many, since when, the signals and the cause. Null when
   *  nothing waits or admission is open. `since` is the first sample that saw both, so a blip of one sample reads 0 min. */
  private heldSince: number | null = null
  /** r2 (review): the wait's start is noted wherever it can first be seen: a sample, a request that queues, and this
   *  read itself. A governor that stops sampling (the stale-governor hold) feeds no sample to notice it. */
  private noteHeld(): void {
    const now = this.deps.now()
    const waitingHeld = this.state.queue.some((t) => !t.destinationHeld && !t.awaitingOwner) && (!!this.state.blocked || heavyHolds(this.state, now).length > 0)
    this.heldSince = waitingHeld ? this.heldSince ?? now : null
  }
  heldQueue(): { queued: number; since: number; holding: string[]; other: string[]; cause: HoldCause | null } | null {
    this.noteHeld()
    const holds = this.admissionHolds()
    const diskOrOther = this.state.blocked && !MEMORY_FLOOR.test(this.state.blocked) ? [this.state.blocked] : []
    const holding = [this.state.blocked, ...holds.map((h) => h.detail)].filter((x): x is string => !!x)
    const queued = this.state.queue.filter((t) => !t.destinationHeld && !t.awaitingOwner).length
    if (!holding.length || !queued || this.heldSince === null) return null
    // `other`: what holds admission that the memory cause does not explain (a stale governor, the recovery window, disk).
    return { queued, since: this.heldSince, holding, other: [...diskOrOther, ...holds.filter((h) => !PRESSURE_SIGNAL.has(h.signal)).map((h) => h.detail)], cause: this.holdCause() }
  }

  /** 678 r1 (review): the memory cause is offered only while a MEMORY signal holds admission: kernel pressure at warn or
   *  critical, or a RAM floor. A stale governor, the recovery window and the disk floor say their own reason. */
  private memoryHeld(): boolean {
    return this.admissionHolds().some((h) => PRESSURE_SIGNAL.has(h.signal)) || (!!this.state.blocked && MEMORY_FLOOR.test(this.state.blocked))
  }

  /**
   * Take a slot or a place in the queue. The caller waits on the returned
   * ticket; it is never told "no".
   */
  take(req: AcquireRequest): AcquireResult {
    // 678: why each waiting ticket waits, judged before this request takes its share (as `drain` does).
    const waitingWhy = new Map(this.state.queue.map((t) => { const st = this.status(t.id); return [t.id, st?.state === 'queued' ? st.reason : 'waiting'] as const }))
    const { state, result } = acquire(this.state, req, this.deps.now(), this.check)
    this.state = state
    if (result.granted) {
      // 678: a grant made past tickets still waiting says who waits and why (a head too big for the memory there is).
      const over = state.queue.filter((t) => !t.destinationHeld && !t.awaitingOwner && (t.kind === 'background') === (result.ticket.kind === 'background'))
      this.notePassed(over.length ? [{ started: result.ticket.id, over: over.map((t) => ({ id: t.id, reason: waitingWhy.get(t.id) ?? 'waiting' })) }] : [])
      this.deps.log('info', `granted ${result.ticket.id} to ${req.owner.role}${result.ticket.founder ? ' (founder-asked)' : ''} — ${this.describe()}`)
    } else {
      this.noteHeld()
      this.deps.log('info', `queued ${result.ticket.id} for ${req.owner.role}${result.ticket.founder ? ' (founder-asked)' : ''} — ${describeWait(result)}`)
    }
    return result
  }

  /** 451: where a ticket is now (granted, or queued with position, ETA and reason); null once it is gone. */
  status(ticketId: string): TicketStatus | null {
    return ticketStatus(this.state, ticketId, this.deps.now())
  }

  /** 451: the pane a ticket's run happens in, once it exists (a spawn takes its ticket before its pane is made). */
  attach(ticketId: string, owner: Partial<Pick<SlotOwner, 'paneId' | 'title'>>): void {
    const patch = (t: HeavyTicket) => (t.id === ticketId ? { ...t, owner: { ...t.owner, ...owner } } : t)
    this.state = { ...this.state, granted: this.state.granted.map(patch), queue: this.state.queue.map(patch) }
  }

  /**
   * 451: wait until the ticket starts or leaves, at most `timeoutMs`; then say where it is. A caller waiting in a loop
   * (workspace.heavy.wait) is told its fresh position and ETA each time, never "failed".
   */
  waitFor(ticketId: string, timeoutMs: number): Promise<TicketStatus | null> {
    const now = this.status(ticketId)
    if (!now || now.state === 'granted' || timeoutMs <= 0) return Promise.resolve(now)
    return new Promise((resolve) => {
      const set = this.waiting.get(ticketId) ?? new Set<() => void>()
      const done = () => {
        clearTimeout(timer)
        set.delete(done)
        if (!set.size) this.waiting.delete(ticketId)
        resolve(this.status(ticketId))
      }
      const timer = setTimeout(done, timeoutMs)
      timer.unref?.()
      set.add(done)
      this.waiting.set(ticketId, set)
    })
  }

  /**
   * 678: the owner's pane asked about its ticket (workspace.heavy.wait). If the ticket was re-queued after an unused
   * grant, it is listening again: the ticket becomes an ordinary head and takes the next slot that fits. Only the
   * owner's own pane counts; anyone else asking changes nothing.
   */
  ownerAsked(ticketId: string, paneId: string | null): boolean {
    const t = this.state.queue.find((q) => q.id === ticketId)
    if (!t?.awaitingOwner || !paneId || t.owner.paneId !== paneId) return false
    this.state = claim(this.state, ticketId).state
    this.deps.onRequeueOver?.([ticketId])
    this.deps.log('info', `${ticketId}: its owner asked again after an unused grant; back in line at the front`)
    this.poke()
    return true
  }

  /** 678: one line per ticket that started ahead of earlier ones, naming each and why it still waits. */
  private notePassed(passed: PassedOver[]): void {
    for (const p of passed) this.deps.log('info', `${p.started} starts ahead of ${p.over.map((o) => `${o.id} (${o.reason})`).join('; ')}`)
  }

  private wake(ids: string[]): void {
    for (const id of ids) for (const done of [...(this.waiting.get(id) ?? [])]) done()
  }

  /** The caller's process, once it has one. */
  bound(ticketId: string, pid: number): void {
    this.state = bind(this.state, ticketId, pid, this.deps.now())
  }

  /** Explicit binding uses the governor's classified sample, without a second sampler. */
  bindDetached(ticketId: string, pid: number): string | null {
    const ticket = this.state.granted.find(t => t.id === ticketId)
    if (!ticket) return 'ticket is not granted'
    if (this.deps.now() - this.sampledAt > 60_000) return 'process sample is stale; wait for the next governor sample'
    const problem = detachedBindingProblem(this.state, ticket, pid, this.sampledProcesses)
    if (problem) return problem
    this.bound(ticketId, pid)
    this.deps.log('info', `bound ${ticketId} by ${ticket.owner.role} (pane ${ticket.owner.paneId ?? 'unknown'}) to root pid ${pid}`)
    return null
  }

  /** Hand the slot back. Whoever is at the head of the queue starts. */
  give(ticketId: string): HeavyTicket[] {
    const ticket = this.status(ticketId)?.ticket
    if (ticket) this.noteEnded(ticket, 'released', 'released by caller')
    if (ticket?.awaitingOwner) this.deps.onRequeueOver?.([ticketId])
    const { state, started, passed } = release(this.state, ticketId, this.deps.now(), this.check)
    this.state = state
    this.notePassed(passed)
    this.wake([ticketId])
    if (started.length) this.announce(started)
    return started
  }

  /**
   * The governor's sample, every 30 s. This is the only place a slot is ever
   * taken back: a grant is held while its process (or a descendant) is in the
   * listing, and reclaimed when it has not been for two samples — whatever
   * happened to the pane that asked for it.
   */
  feedSample(procs: HostProcess[], host: HostReading): void {
    const now = this.deps.now()
    // 509: its start (from `ps` etime): adoption takes only what the pane started after the ticket was asked for.
    const sampled: SampledProcess[] = procs.map((p) => ({ pid: p.pid, ppid: p.ppid, cls: p.cls, command: p.command, owner: p.owner, rss: p.rss, cpu: p.cpu, pgid: p.pgid, tpgid: p.tpgid, ...(Number.isFinite(p.ageSec) ? { startedAt: now - p.ageSec * 1000 } : {}) }))
    this.sampledProcesses = sampled
    this.sampledAt = now
    const warned = new Set(this.state.granted.filter(t => t.ownershipWarning).map(t => t.id))
    const r = reconcile(this.state, { procs: sampled, host, now, check: this.check, ...(this.deps.paneAlive ? { paneAlive: this.deps.paneAlive } : {}) })
    this.state = r.state

    for (const t of r.state.granted) {
      if (t.ownershipWarning && !warned.has(t.id)) this.deps.log('warn', `${t.id}: ${t.ownershipWarning}; bind the detached root PID explicitly; startup grace ends five minutes after grant`)
    }
    if (r.reclaimed.length) {
      const reasons = new Map<string, string>()
      for (const t of r.reclaimed) {
        const seconds = Math.round((now - (t.seenAt ?? t.grantedAt ?? t.requestedAt)) / 1000)
        const reason = t.pid === null
          ? `no matching process observed within ${seconds} s after grant (${t.missed + 1} missed samples${t.unused ? `; it had already been put back at the front of the queue ${t.unused === 1 ? 'once' : `${t.unused} times`}` : ''})`
          : `no live process observed for ${seconds} s (${t.missed + 1} missed samples; last pid ${t.pid})`
        reasons.set(t.id, reason + (t.ownershipWarning ? `; ${t.ownershipWarning}` : ''))
        this.noteEnded(t, 'reclaimed', reason + (t.ownershipWarning ? `; ${t.ownershipWarning}` : ''))
        this.deps.log('warn', `reclaimed ${t.id} from ${t.owner.role}: ${reason}${t.ownershipWarning ? `; ${t.ownershipWarning}` : ''}`)
      }
      this.wake(r.reclaimed.map((t) => t.id))
      this.deps.onReclaimed?.(r.reclaimed, this.state, reasons)
    }
    // 678: unused grants put back at the front (their owners are told), and re-queued tickets nobody asked about.
    if (r.requeued.length) {
      for (const t of r.requeued) this.deps.log('warn', `${t.id} of ${t.owner.role} went unused: ${t.awaitingOwner?.reason ?? 'no run was seen'}`)
      this.wake(r.requeued.map((t) => t.id))
      this.deps.onRequeued?.(r.requeued, this.state)
    }
    for (const t of r.expired) {
      const reason = `its grant went unused and its owner did not ask for it again within ${Math.round(UNUSED_PARK_MAX_MS / 60_000)} min (or its pane closed)`
      this.noteEnded(t, 'reclaimed', reason)
      this.deps.log('warn', `dropped ${t.id} of ${t.owner.role}: ${reason}`)
    }
    if (r.expired.length) { this.wake(r.expired.map((t) => t.id)); this.deps.onRequeueOver?.(r.expired.map((t) => t.id)) }
    this.notePassed(r.passed)
    if (r.started.length) this.announce(r.started)
    this.noteHeld()
    this.deps.afterSample?.()
    this.untrackedRows = markBusy(untrackedHeavy(this.state, sampled, now, this.deps.projectOf), this.busySince, now)

    const fresh = r.violations.filter((v) => !this.reported.has(v.pid))
    for (const v of fresh) this.reported.add(v.pid)
    // Forget the pids that are gone, so a recycled pid is named again.
    const livePids = new Set(sampled.map((p) => p.pid))
    for (const pid of this.reported) if (!livePids.has(pid)) this.reported.delete(pid)

    if (fresh.length) {
      for (const v of fresh) {
        const who = v.owner ? `pane “${v.owner.title}”` : 'outside any pane'
        this.deps.log('warn', `unbudgeted ${v.cls} · pid ${v.pid} · ${who} · ${v.command.slice(0, 80)}`)
      }
      this.deps.onViolations?.(fresh, this.state)
    }
  }

  /** Re-check the queue without a sample (a budget change, a floor lifting). */
  poke(): HeavyTicket[] {
    const { state, started, passed } = drain(this.state, this.deps.now(), this.check)
    this.state = state
    this.notePassed(passed)
    if (started.length) this.announce(started)
    return started
  }

  private announce(started: HeavyTicket[]): void {
    for (const t of started) this.deps.log('info', `started ${t.id} (${t.owner.role}) after waiting ${Math.round((this.deps.now() - t.requestedAt) / 1000)}s`)
    this.wake(started.map((t) => t.id))
    this.deps.onStarted?.(started, this.state)
  }
}

// ── 451: what a caller is told ─────────────────────────────────────────────

/** The ticket as the API and the MCP tools show it. */
export interface TicketView {
  ticket: string
  kind: HeavyKind
  state: 'granted' | 'queued'
  position?: number
  etaMs?: number | null
  reason?: string
  /** One sentence for the agent: "queued for the heavy slot: …", never "failed". */
  message: string
}

export function ticketView(status: TicketStatus): TicketView {
  if (status.state === 'granted') {
    return { ticket: status.ticket.id, kind: status.ticket.kind, state: 'granted', message: `granted: run your ${status.ticket.kind} now, then release ticket ${status.ticket.id} (a run that ends is also taken back within a minute).` }
  }
  return {
    ticket: status.ticket.id, kind: status.ticket.kind, state: 'queued', position: status.position, etaMs: status.etaMs, reason: status.reason,
    message: describeWait({ position: status.position, reason: status.reason, etaMs: status.etaMs }),
  }
}

/** "position 2, expected to start in ~4 min" — the short form for a spawn's answer. */
export function queuedLine(v: TicketView): string {
  return `queued for the heavy slot (position ${v.position ?? 1}, ${etaText(v.etaMs ?? null)}): not a failure, the command starts by itself`
}

// ── 451: who is asking ─────────────────────────────────────────────────────

/** The calling pane as a ticket owner, and whether the human asked for this work (Q4: derived here, never claimed). */
export type HeavyCaller = (callerSessionId: string | null) => { owner: SlotOwner; founder: boolean; paneId: string | null }

let resolveCaller: HeavyCaller = (sessionId) => ({ owner: { role: sessionId ? `session:${sessionId}` : 'api', paneId: null, title: null }, founder: false, paneId: null })

/** Installed by the API server, which owns the tab store and the PTY manager. */
export function setHeavyCaller(fn: HeavyCaller): void { resolveCaller = fn }
export function heavyCaller(callerSessionId: string | null): ReturnType<HeavyCaller> { return resolveCaller(callerSessionId) }

/**
 * Q4: founder-asked = the human typed into the calling pane in the last 30 min. A key in the pane is the human's own
 * evidence (`humanKeyAt`: text or Enter, never a terminal report); a request body can never say it.
 */
export const FOUNDER_ASKED_WINDOW_MS = 30 * 60_000
export function founderAsked(humanKeyAt: number | undefined, now: number): boolean {
  return humanKeyAt !== undefined && now - humanKeyAt <= FOUNDER_ASKED_WINDOW_MS
}

// ── 451: a spawn whose command is heavy (POST /api/panes, split) ───────────

/** Ticket id → the PTY session whose command it holds. */
const heldSpawns = new Map<string, string>()

export interface HeavySpawn {
  ticketId: string
  /** Queued: the pane is created with its command held, and the answer is 202. */
  held: boolean
  /** Spread into the spawn's JSON answer. */
  fields: Record<string, unknown>
}

export const heavySpawn = {
  /** Take the ticket for a spawn's command. The pane does not exist yet: `attach` names it once it does. 528 r1: the
   *  ticket is bound to the folder the command runs in (`destination`), whose drive every grant checks. */
  take(kind: HeavyKind, command: string | undefined, callerSessionId: string | null, destination: string | null = null): HeavySpawn {
    const caller = heavyCaller(callerSessionId)
    // 451 r2: the spawn's caller holds no ticket to give back, so every spawn ticket ends with its pane: a release
    // when the pane runs no command (RELEASE_STALE_SAMPLES), anything else when its run is gone (SLOT_STALE_SAMPLES).
    const result = heavySlots().take({ kind, owner: caller.owner, command: command ?? null, founder: caller.founder, endsWithPane: true, destination })
    const view = ticketView(heavySlots().status(result.ticket.id) ?? { state: 'granted', ticket: result.ticket })
    const held = !result.granted
    return {
      ticketId: result.ticket.id,
      held,
      fields: held
        ? { heavy: view, queued: true, state: 'queued', code: 'heavy-queued', queuedReason: queuedLine(view) }
        : { heavy: view },
    }
  },
  /** The pane exists: adoption looks for the run in it, and a held command is typed into it when the ticket starts. */
  attach(spawn: HeavySpawn, pane: { paneId: string; sessionId: string; title?: string | null }): void {
    heavySlots().attach(spawn.ticketId, { paneId: pane.paneId, title: pane.title ?? null })
    if (spawn.held) heldSpawns.set(spawn.ticketId, pane.sessionId)
  },
  /** The spawn failed after the ticket was taken: hand it back. */
  cancel(spawn: HeavySpawn): void {
    heldSpawns.delete(spawn.ticketId)
    heavySlots().give(spawn.ticketId)
  },
}

/** A started ticket that holds a spawn's command: type it, or hand the slot back if the pane is gone. */
async function startHeldSpawns(started: HeavyTicket[]): Promise<void> {
  const mine = started.filter((t) => heldSpawns.has(t.id))
  if (!mine.length) return
  const { ptyManager } = await import('./pty-manager')
  for (const t of mine) {
    const sessionId = heldSpawns.get(t.id)!
    // 528 r1 (Reviewer R2): the held command is typed only while its drive can take the run; else it waits again, held.
    if (heavySlots().recheck(t.id)) continue
    heldSpawns.delete(t.id)
    if (!ptyManager.releaseHeavyHold(sessionId)) heavySlots().give(t.id)
  }
}

// ── Live wiring ────────────────────────────────────────────────────────────

let broker: HeavySlotsBroker | null = null
let tabStoreRef: { projectNameOfTab(tabId: string): string | null; findPaneById(paneId: string): { leaf: { sessionId?: string } } | null } | null = null
// 669c C4 r3: ONE load at a time, shared by every caller (the samples' `paneAlive`, each notice flush): concurrent dynamic
// imports of the same module left a notice flush waiting on one that never settled under vitest's module mocks.
let tabStoreLoading: Promise<void> | null = null
const loadTabStore = (): Promise<void> => tabStoreRef ? Promise.resolve()
  : (tabStoreLoading ??= import('./tab-store').then((m) => { tabStoreRef = m.tabStore }).catch(() => undefined).finally(() => { tabStoreLoading = null }))

/**
 * 669c C4 (ToneHill, 20 Nov: "the worker was never told and thought it was still queued"): the one line a ticket's holder
 * gets when its slot is taken back: which ticket, why, and what to do if its run is still going.
 */
export function reclaimNotice(t: Pick<HeavyTicket, 'id' | 'kind'>, reason: string): string {
  return `[Workspace] heavy slot: your ticket ${t.id} (${t.kind}) was taken back: ${reason}. If that run is still going (started detached, `
    + `e.g. nohup … &), ask again with workspace.heavy.acquire and bind it with workspace.heavy.bind({ ticket, pid: <its root pid> }); `
    + `a run in your Bash call's foreground is followed by itself. Otherwise nothing to do.`
}

/**
 * 678: the one line a ticket's holder gets when its grant went unused and the ticket is back at the front of the queue:
 * its place is kept, and asking for it again is what starts it.
 */
export function requeueNotice(t: Pick<HeavyTicket, 'id' | 'kind'>): string {
  return `[Workspace] heavy slot: your ticket ${t.id} (${t.kind}) was granted, but no run of yours was seen for two minutes, so the slot went to the next run. `
    + `Your ticket keeps the front of the queue: call workspace.heavy.wait({ ticket: "${t.id}" }) when you are ready and it starts next. `
    + `If that run is already going (started detached, e.g. nohup … &), wait for the grant the same way, then bind it with workspace.heavy.bind({ ticket, pid: <its root pid> }). `
    + `If you no longer need it, workspace.heavy.release it; unasked, it is dropped after ${Math.round(UNUSED_PARK_MAX_MS / 60_000)} min.`
}

/** 669c C4 r2 (the agent's review): one notice per reclaimed ticket, KEPT until its holder's pane takes it: a pane asleep at
 *  the reclaim, or one whose session refused the hand-off, gets it once it is back; a pane that is gone drops it. Retried
 *  after every governor sample; never two in flight for one ticket. */
const owedNotices = new Map<string, { paneId: string; text: string; inFlight: boolean; wanted?: () => boolean }>()
/** 678 r2 (review): a re-queue notice says "call heavy.wait for it", which is true only while the ticket still waits for
 *  its owner. Asked again at the moment the pane's inbox types it or hands it to a hook (`stillWanted`), because a notice
 *  parked behind the human's draft is already out of this map's hands. */
const stillAwaitingOwner = (ticketId: string): boolean => !!broker?.current().queue.some((t) => t.id === ticketId && t.awaitingOwner)

/** 678: the re-queue notice rides the same kept-until-taken delivery; a later reclaim notice for the same ticket replaces it. */
async function tellRequeued(tickets: HeavyTicket[]): Promise<void> {
  for (const t of tickets) if (t.owner.paneId && !owedNotices.has(requeuedKey(t.id))) owedNotices.set(requeuedKey(t.id), { paneId: t.owner.paneId, text: requeueNotice(t), inFlight: false, wanted: () => stillAwaitingOwner(t.id) })
  await flushNotices()
}
const requeuedKey = (ticketId: string): string => `${ticketId}:requeued`
async function tellReclaimed(tickets: HeavyTicket[], reasons: Map<string, string> | undefined): Promise<void> {
  // 678: a re-queue notice still owed for a ticket now taken back for good is stale: the reclaim line is the news.
  for (const t of tickets) if (owedNotices.get(requeuedKey(t.id))?.inFlight === false) owedNotices.delete(requeuedKey(t.id))
  for (const t of tickets) if (t.owner.paneId && !owedNotices.has(t.id)) owedNotices.set(t.id, { paneId: t.owner.paneId, text: reclaimNotice(t, reasons?.get(t.id) ?? 'its run was not seen'), inFlight: false })
  await flushNotices()
}
async function flushNotices(): Promise<void> {
  if (!owedNotices.size) return
  // The tab store through projectOf's lazy reference (loaded here when no sample has needed it yet).
  if (!tabStoreRef) await loadTabStore()
  const panes = tabStoreRef
  if (!panes) return
  const { ptyManager } = await import('./pty-manager')
  for (const [id, n] of owedNotices) {
    if (n.inFlight) continue
    if (n.wanted && !n.wanted()) { owedNotices.delete(id); continue }
    const pane = panes.findPaneById(n.paneId)
    if (!pane) { owedNotices.delete(id); continue } // the holder's pane is gone: nobody to tell
    const sessionId = pane.leaf.sessionId
    if (!sessionId || !ptyManager.getSession?.(sessionId)) continue // asleep: told once it is back
    n.inFlight = true
    try {
      ptyManager.queueInput(sessionId, n.text, { source: 'heavy', ...(n.wanted ? { stillWanted: n.wanted } : {}) }).delivery.then(
        // r3 (the agent's rule B): delivered only when the holder actually got it: bytes typed (or submitted), or a hook
        // hand-over. A settled result with nothing delivered (`typed: false`, the PTY could not write the body) is retried.
        (r: { typed?: boolean; submitted?: boolean; method?: string; withdrawn?: boolean } | undefined) => {
          // r2: withdrawn = the inbox asked `stillWanted` and the ticket no longer waits for its owner: nothing more to say.
          if (r && (r.typed === true || r.submitted === true || r.method === 'hook' || r.withdrawn === true)) owedNotices.delete(id)
          else n.inFlight = false
        },
        () => { n.inFlight = false }, // refused: the next sample tries again
      )
    } catch { n.inFlight = false }
  }
}

export function heavySlots(): HeavySlotsBroker {
  if (broker) return broker
  broker = new HeavySlotsBroker({
    now: () => Date.now(),
    projectOf: (tabId) => { void loadTabStore(); try { return tabStoreRef?.projectNameOfTab(tabId) ?? null } catch { return null } },
    cores: () => os.cpus().length || os.availableParallelism?.() || 1,
    log: (level, line) => {
      void import('./logger').then((m) => m.getLogger('slots')[level](line)).catch(() => undefined)
    },
    onStarted: (started) => { void startHeldSpawns(started).catch(() => undefined) },
    onReclaimed: (tickets, _state, reasons) => { void tellReclaimed(tickets, reasons).catch(() => undefined) },
    onRequeued: (tickets) => { void tellRequeued(tickets).catch(() => undefined) },
    // 678 r1: a re-queue notice still owed (its pane asleep) is withdrawn once the ticket no longer waits for its owner.
    onRequeueOver: (ids) => { for (const id of ids) if (owedNotices.get(requeuedKey(id))?.inFlight === false) owedNotices.delete(requeuedKey(id)) },
    afterSample: () => { void flushNotices().catch(() => undefined) },
    paneAlive: (paneId) => { void loadTabStore(); try { return tabStoreRef ? tabStoreRef.findPaneById(paneId) !== null : true } catch { return true } },
    onViolations: (violations, state) => {
      // No toast: the founder is told about the host by the governor, and one
      // per rogue vitest would be a stream. This is a log line and the status
      // line's count until 451 s2 (item D) names them on the Host chip and to leads.
      void import('./logger').then((m) => m.getLogger('slots').warn(
        `${violations.length} heavy process${violations.length === 1 ? '' : 'es'} running without a slot — ${describeSlots(state)}`,
      )).catch(() => undefined)
    },
  })
  return broker
}

/** Tests and the restart path. */
export function resetHeavySlots(): void { broker = null; heldSpawns.clear(); owedNotices.clear() }
