import type { AgentPaneState } from '../../shared/agent-busy'

/**
 * Keep the Mac awake while the fleet is live, and say so after a sleep (428).
 *
 * 13 Oct: the Mac went to idle sleep at 11:28 on AC power with agents waiting on each other, then slept lid-closed
 * until 15:12; every lane stopped for 3 h 43 min and nobody was told. Workspace held no lock of its own. The
 * `caffeinate` holders in `pmset -g` are each Claude Code's, held only while that CLI is mid-turn; an agent waiting on
 * its lead, watching a background task or owed a parked message holds nothing, and on a Mac set to sleep after a
 * minute the system sleeps seconds after the display goes off.
 *
 * Two things, both decided here and wired in keep-awake-host.ts:
 *  - one idle-sleep lock (Electron's `prevent-app-suspension`: the display still sleeps) while anything in the fleet
 *    will move without the human, released five minutes after the last reason. On AC and, since 428c, on battery too
 *    down to a floor (KEEP_AWAKE_BATTERY_FLOOR): at or below it, not charging, the lock is given back at once and the
 *    human is told once;
 *  - one notice after a sleep that paused live agents, however the Mac came to sleep. A closed lid sleeps the Mac
 *    whatever an app holds; that needs a system setting, which is the human's alone and is never touched here.
 *
 * It reads states the app already computes (shared/agent-busy and the services' own records) and infers none.
 * Pure: the host hands in the readers, the lock, the clock and the notice.
 */

/** How often the fleet is looked at. */
export const KEEP_AWAKE_TICK_MS = 30_000
/** The lock outlives its last reason by this long (Claude Code's own margin): a gap between two turns must not let a
 *  Mac that sleeps a minute after its display goes off fall asleep. */
export const KEEP_AWAKE_RELEASE_MS = 5 * 60_000
/** A wake shorter than this is not a wake (a dark wake, a lid opened and closed): the sleep goes on. */
export const WAKE_SETTLE_MS = 60_000
/** A sleep shorter than this is not worth a notice. */
export const SLEEP_NOTICE_MIN_MS = 2 * 60_000
/** 428c: on battery the lock is held down to this level (%), and given back at or below it unless charging. */
export const KEEP_AWAKE_BATTERY_FLOOR = 10

/** The battery as `pmset -g batt` reports it (battery-level.ts). */
export interface BatteryLevel {
  percent: number
  /** Charging, charged or finishing a charge. */
  charging: boolean
}

/** At or below the floor and not charging. An unknown level is not: on battery the lock is then held, and macOS still
 *  puts the Mac to sleep by itself at a critical level, whatever an app holds. */
export function belowBatteryFloor(b: BatteryLevel | null): boolean {
  return !!b && !b.charging && b.percent <= KEEP_AWAKE_BATTERY_FLOOR
}

/** The human's one line when the floor gives the lock back. */
export function lowBatteryLine(percent: number): string {
  return `Battery at ${percent} %: Workspace stopped keeping the Mac awake, so agents pause if it sleeps.`
}

/** Agent states that move without the human. `blocked` and `awaiting` wait on a person, who wakes the Mac by sitting
 *  down; `idle`, `unknown` and `gone` have nothing pending. */
const LIVE_AGENT_STATES: ReadonlySet<AgentPaneState> = new Set(['working', 'starting', 'queued', 'monitoring'])
/** Whose move a lane is, by its state. `escalated` waits on the human; the rest are finished or staged. */
const LANE_MOVER: Readonly<Record<string, 'owner' | 'reviewer'>> = { assigned: 'owner', working: 'owner', failed: 'owner', delivered: 'reviewer', reviewing: 'reviewer' }
/** A pane in one of these has no agent that could make the move (archived panes are not in the fleet at all). 579: a hung agent
 *  cannot move a lane either, and holds nothing awake until it speaks. */
const NO_AGENT_STATES: ReadonlySet<AgentPaneState> = new Set(['gone', 'unknown', 'hung'])

export interface FleetAgent {
  paneId: string
  /** The state the map shows (the main-owned visible status: `queued` for a pane waiting on the live-agent budget,
   *  `unknown` for one asleep or stuck), never the raw terminal state. */
  state: AgentPaneState
  /** `monitoring` only: a process of the agent's own is running now (a background task, a Monitor, a poll loop). A
   *  monitoring agent without one only has a wakeup or a cron due later, and that does not hold the Mac awake. */
  backgroundTask?: boolean
  /** A message is parked for it and will be delivered without the human. */
  parked?: boolean
  /** The pane that started it, when that pane is a live agent. */
  leadPaneId?: string
}

/** An open lane and the two panes that can move it. */
export interface FleetLane {
  state: string
  ownerPaneId?: string | null
  reviewerPaneId?: string | null
}

/** What the host reads. Each may throw; a reader that fails counts as no reason. */
export interface FleetReaders {
  agents(): FleetAgent[]
  /** Questions and prompts waiting on a lead agent, not yet on the human. */
  leadQuestions(): number
  /** Every open lane. */
  lanes(): FleetLane[]
  /** Graph runs with nodes in flight. A schedule that is merely due later is not one. */
  runs(): number
}

/**
 * Does this lane hold the Mac awake? Only while the pane whose move it is has an agent that can make it. A lane record
 * outlives its agents (an unfinished lane stays listed, and its stall is noted, not closed), so the record alone is
 * never a reason: with the whole fleet archived nothing can move it and the Mac may sleep.
 */
export function laneHolds(lane: FleetLane, agents: readonly FleetAgent[]): boolean {
  const mover = LANE_MOVER[lane.state]
  if (!mover) return false
  const paneId = mover === 'owner' ? lane.ownerPaneId : lane.reviewerPaneId
  const agent = paneId ? agents.find((a) => a.paneId === paneId) : undefined
  return !!agent && !NO_AGENT_STATES.has(agent.state)
}

export interface AwakeReasons {
  working: number
  starting: number
  queued: number
  monitoring: number
  parked: number
  leadQuestions: number
  lanes: number
  runs: number
}

/** For the notice: an agent a sleep pauses. Wider than what holds the lock: an agent with only a wakeup due later does
 *  not keep the Mac awake, but a sleep still makes it miss that wakeup. */
const isPaused = (a: FleetAgent): boolean => LIVE_AGENT_STATES.has(a.state) || !!a.parked

function safe<T>(name: string, read: () => T, fallback: T, log?: (line: string) => void): T {
  try {
    return read()
  } catch (err) {
    log?.(`[keep-awake] could not read ${name}: ${err instanceof Error ? err.message : String(err)}`)
    return fallback
  }
}

export function readReasons(r: FleetReaders, log?: (line: string) => void): AwakeReasons {
  const agents = safe('agents', () => r.agents(), [], log)
  const count = (state: AgentPaneState) => agents.filter((a) => a.state === state).length
  return {
    working: count('working'),
    starting: count('starting'),
    queued: count('queued'),
    monitoring: agents.filter((a) => a.state === 'monitoring' && a.backgroundTask).length,
    // 579: a hung agent will not take its message, so it is no reason to stay up.
    parked: agents.filter((a) => a.parked && a.state !== 'hung').length,
    leadQuestions: safe('lead questions', () => r.leadQuestions(), 0, log),
    lanes: safe('lanes', () => r.lanes(), [], log).filter((l) => laneHolds(l, agents)).length,
    runs: safe('runs', () => r.runs(), 0, log),
  }
}

export function anyReason(r: AwakeReasons): boolean {
  return Object.values(r).some((n) => n > 0)
}

/** For the log line: only the kinds that are present. */
export function describeReasons(r: AwakeReasons): string {
  const parts = [
    r.working && `${r.working} working`,
    r.starting && `${r.starting} starting`,
    r.queued && `${r.queued} queued`,
    r.monitoring && `${r.monitoring} monitoring a running task`,
    r.parked && `${r.parked} with a message waiting`,
    r.leadQuestions && `${r.leadQuestions} ${r.leadQuestions === 1 ? 'question' : 'questions'} with a lead`,
    r.lanes && `${r.lanes} ${r.lanes === 1 ? 'lane' : 'lanes'} waiting on an agent`,
    r.runs && `${r.runs} ${r.runs === 1 ? 'run' : 'runs'} in flight`,
  ].filter(Boolean)
  return parts.join(', ') || 'nothing'
}

/** "25 min", "1 h", "3 h 43 min". Whole minutes, rounded down. */
export function formatPaused(ms: number): string {
  const min = Math.max(0, Math.floor(ms / 60_000))
  const h = Math.floor(min / 60)
  const m = min % 60
  if (!h) return `${m} min`
  return m ? `${h} h ${m} min` : `${h} h`
}

/** The human's notice. */
export function pausedNotice(count: number, ms: number): string {
  return `${count} ${count === 1 ? 'agent was' : 'agents were'} paused for ${formatPaused(ms)} while the Mac slept.`
}

export interface SleepReport {
  /** Agents that were live when the Mac first went to sleep. */
  count: number
  ms: number
  from: number
  to: number
  /** Of those, how many each lead pane had started. */
  leads: Record<string, number>
  /** 428c: the battery level (%) when the sleep began, if the floor had given the lock back. */
  lowBattery?: number
}

const clock = (at: number): string => {
  const d = new Date(at)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** The note a lead gets, so three silent hours do not read as a stalled worker. */
export function leadNote(report: Pick<SleepReport, 'from' | 'to' | 'ms'>, own: number): string {
  return `The Mac slept from ${clock(report.from)} to ${clock(report.to)} (${formatPaused(report.ms)}). ${own} of your agents ${own === 1 ? 'was' : 'were'} paused for that time.`
}

/**
 * One sleep of the Mac, wall-clock ms; `resumeAt` is null while it lasts. The record lane 431's `awakeAge` reads so
 * that a limit counted in minutes does not count the minutes nobody could work. Written at suspend and at resume
 * themselves (a dark wake closes one span and opens the next), whatever the Settings switch says and on battery too.
 * The field names are the ones 431 reads (its INTERFACE-428.md).
 */
export interface SleepSpan {
  suspendAt: number
  resumeAt: number | null
}
/** Closed spans are kept this long, and at most this many. */
export const SLEEP_SPAN_KEEP_MS = 7 * 24 * 60 * 60_000
export const SLEEP_SPAN_MAX = 64
/** The record within its bounds at `now`: closed spans younger than SLEEP_SPAN_KEEP_MS, the newest SLEEP_SPAN_MAX in
 *  all (the open one included). */
export function boundSpans(spans: readonly SleepSpan[], now: number): SleepSpan[] {
  return spans.filter((s) => s.resumeAt === null || now - s.resumeAt < SLEEP_SPAN_KEEP_MS).slice(-SLEEP_SPAN_MAX)
}
/** Backstop: the Mac can sleep before `suspend` is delivered. Two looks at the fleet this far apart with no span
 *  between them were a sleep, and are recorded as one. */
export const SLEEP_GAP_MS = 3 * 60_000

export interface KeepAwakeDeps {
  readers: FleetReaders
  /** Electron's powerSaveBlocker, `prevent-app-suspension`. */
  blocker: { start(): number; stop(id: number): void }
  onAC(): boolean
  /** 428c: the battery's last known level, read only when on battery; null when unknown. Absent: unknown. */
  battery?(): BatteryLevel | null
  /** 428c: the floor has just given the lock back (or kept it from being taken) while something needed it. Once per
   *  time below the floor: again only after AC, charging or a level read above the floor, not after an unread one. */
  lowBattery?(percent: number): void
  /** The Settings switch. */
  enabled(): boolean
  /** Wall clock: the process's own timers stand still while the Mac sleeps. */
  now(): number
  log(line: string): void
  notify(report: SleepReport): void
  /** Returns its cancel. */
  setTimer(fn: () => void, ms: number): () => void
  /** The list of sleep spans changed: one opened (at suspend) or closed (at resume, or the backstop found one). */
  spansChanged?(): void
}

export class KeepAwake {
  private blockerId: number | null = null
  private lastReasonAt = Number.NEGATIVE_INFINITY
  private sleep: { from: number; paused: FleetAgent[]; lowBattery?: number } | null = null
  /** 428c: the level the floor gave the lock back at; null while above it, on AC or charging. */
  private lowBatteryAt: number | null = null
  private lowBatteryTold = false
  private wokeAt: number | null = null
  private cancelSettle: (() => void) | null = null
  private spans: SleepSpan[] = []
  private lastTickAt: number | null = null

  constructor(private readonly d: KeepAwakeDeps) {}

  get holding(): boolean {
    return this.blockerId !== null
  }

  /** The sleeps of the last seven days, oldest first; the last one is open (`to: null`) while the Mac sleeps. A copy. */
  sleepSpans(): SleepSpan[] {
    // Bounded at the read too: a reader never gets a span past its age or more than the cap, whatever was last written.
    return boundSpans(this.spans, this.d.now()).map((s) => ({ ...s }))
  }

  /** Look at the fleet; take or give back the lock. */
  tick(): void {
    const now = this.d.now()
    this.noteGap(now)
    // An old sleep leaves the record with the passing of time, not only when the next sleep ends.
    if (this.pruneSpans(now)) this.changed()
    const reasons = readReasons(this.d.readers, this.d.log)
    const live = anyReason(reasons)
    if (live) this.lastReasonAt = now
    const enabled = this.d.enabled()
    const needed = enabled && (live || (this.holding && now - this.lastReasonAt < KEEP_AWAKE_RELEASE_MS))
    // 428c: on battery too, down to the floor. On AC the battery is not asked.
    const onAC = this.d.onAC()
    const battery = onAC ? null : safe('battery', () => this.d.battery?.() ?? null, null, this.d.log)
    const low = belowBatteryFloor(battery)
    this.lowBatteryAt = low ? battery!.percent : null
    // The line is said again only after a recovery that was SEEN (AC, charging, a level read above the floor). An
    // unreadable sample is not one: 9 % → unknown → 8 % is the same low battery (review r1, the agent).
    if (onAC || (battery && !low)) this.lowBatteryTold = false
    const want = needed && !low
    if (want && !this.holding) {
      this.blockerId = this.d.blocker.start()
      this.d.log(`[keep-awake] hold: ${describeReasons(reasons)}`)
    } else if (!want && this.holding) {
      this.release(!enabled ? 'switched off in Settings' : low ? `battery at ${battery!.percent} %` : 'nothing has needed it for 5 min')
    }
    if (needed && low && !this.lowBatteryTold) {
      this.lowBatteryTold = true
      try { this.d.lowBattery?.(battery!.percent) } catch (err) { this.d.log(`[keep-awake] the low-battery line failed: ${err instanceof Error ? err.message : String(err)}`) }
    }
  }

  /** The Mac is going to sleep. Only the first suspend of a sleep is kept (dark wakes follow it). */
  suspend(): void {
    this.cancelSettle?.()
    this.cancelSettle = null
    this.wokeAt = null
    const at = this.d.now()
    if (this.spans.at(-1)?.resumeAt !== null) {
      this.spans.push({ suspendAt: at, resumeAt: null })
      this.pruneSpans(at)
      this.changed()
    }
    if (this.sleep) return
    const paused = safe('agents', () => this.d.readers.agents(), [], this.d.log).filter(isPaused)
    this.sleep = { from: this.d.now(), paused, ...(this.lowBatteryAt !== null ? { lowBattery: this.lowBatteryAt } : {}) }
    this.d.log(`[keep-awake] sleeping with ${paused.length} live ${paused.length === 1 ? 'agent' : 'agents'}`)
  }

  /** The Mac woke. It is a wake only if it lasts (WAKE_SETTLE_MS); then the notice, once for the whole sleep. */
  resume(): void {
    this.woke(this.d.now())
  }

  private woke(now: number): void {
    const open = this.spans.at(-1)
    if (open && open.resumeAt === null) {
      open.resumeAt = now
      this.lastTickAt = now // the backstop must not count this sleep a second time
      this.pruneSpans(now)
      this.changed()
    }
    // Already counted as awake (the backstop closed the span, then `resume` arrived): the settle timer runs.
    if (!this.sleep || this.wokeAt !== null) return
    this.wokeAt = now
    this.cancelSettle = this.d.setTimer(() => this.settle(), WAKE_SETTLE_MS)
  }

  stop(): void {
    this.cancelSettle?.()
    this.cancelSettle = null
    if (this.holding) this.release('the app is closing')
  }

  private settle(): void {
    const s = this.sleep
    const to = this.wokeAt
    this.sleep = null
    this.wokeAt = null
    this.cancelSettle = null
    if (!s || to === null) return
    const ms = to - s.from
    this.d.log(`[keep-awake] awake again after ${formatPaused(ms)}; ${s.paused.length} live when it slept`)
    if (!s.paused.length || ms < SLEEP_NOTICE_MIN_MS) return
    const leads: Record<string, number> = {}
    for (const a of s.paused) if (a.leadPaneId) leads[a.leadPaneId] = (leads[a.leadPaneId] ?? 0) + 1
    this.d.notify({ count: s.paused.length, ms, from: s.from, to, leads, ...(s.lowBattery !== undefined ? { lowBattery: s.lowBattery } : {}) })
  }

  /** The backstop of SLEEP_GAP_MS: a sleep nobody announced, seen as a hole between two looks at the fleet. */
  private noteGap(now: number): void {
    const last = this.lastTickAt
    this.lastTickAt = now
    const hole = last !== null && now - last >= SLEEP_GAP_MS
    const open = this.spans.at(-1)
    if (open && open.resumeAt === null) {
      // `suspend` came and `resume` has not. A look at the fleet just before `resume` leaves the span open (it is
      // counted up to now by its readers); one long after it means `resume` was lost: this process runs, so the Mac
      // is awake, and a span left open would count every later minute as sleep.
      if (hole || now - open.suspendAt >= SLEEP_GAP_MS) {
        this.d.log('[keep-awake] awake with no resume announced: the sleep is closed here')
        this.woke(now)
      }
      return
    }
    if (last === null || !hole) return
    // Announced after all (a closed span lies in the hole): nothing to add.
    if (this.spans.some((s) => s.resumeAt !== null && s.suspendAt < now && s.resumeAt > last)) return
    this.spans.push({ suspendAt: last, resumeAt: now })
    this.spans.sort((a, b) => a.suspendAt - b.suspendAt)
    this.pruneSpans(now)
    this.d.log(`[keep-awake] no look at the fleet for ${formatPaused(now - last)} and no sleep was announced: recorded as a sleep`)
    this.changed()
  }

  /** Applies the bounds to the record; true when something left it. Run at every write and at every look at the fleet. */
  private pruneSpans(now: number): boolean {
    const before = this.spans.length
    this.spans = boundSpans(this.spans, now)
    return this.spans.length !== before
  }

  private changed(): void {
    try { this.d.spansChanged?.() } catch (err) { this.d.log(`[keep-awake] a sleep-span listener failed: ${err instanceof Error ? err.message : String(err)}`) }
  }

  private release(why: string): void {
    const id = this.blockerId
    this.blockerId = null
    if (id !== null) this.d.blocker.stop(id)
    this.d.log(`[keep-awake] release: ${why}`)
  }
}
