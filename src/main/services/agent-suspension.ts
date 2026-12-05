/**
 * The live-agent budget's brain — WHO gets suspended, decided purely.
 *
 * The settings (`performance.liveAgentBudget`, `performance.idleSuspendMinutes`)
 * shipped with UI copy promising "beyond this the least-recently-used IDLE
 * agent is suspended to its journal" — and no code behind them: 47 claude
 * processes ran against a budget of 16 because the sweep was documented,
 * surfaced, and never built. Each live claude costs ~150-400 MB; this is the
 * knob that keeps a big workspace off swap.
 *
 * "Suspended to its journal" (mechanism lives in tab-store + pty-manager):
 * the agent process is killed, the pane respawns as a bare shell holding a
 * DEFERRED `claude --resume`, the journal keeps the scrollback, and the
 * resume fires on reveal or on queued input. Nothing is lost but memory.
 */
import type { ArchiveOutcome } from '../../shared/pane-archive'

export interface SuspensionRow {
  sessionId: string
  kind: 'claude' | 'codex' | 'antigravity'
  /** On screen right now — never suspended out from under the human, except at critical memory (653: `critical`). */
  visible: boolean
  /** 653: the pane the human is focused on (the focused tab's active pane). At critical memory it goes last. */
  focused?: boolean
  /** LRU key. NOT "0 = never" — pty-manager stamps this at SPAWN and re-stamps
   *  it on every reveal, so a pane no human ever opened wears the time it was
   *  created, never 0. A freshly agent-spawned pane is thus the NEWEST entry
   *  and sorts LAST. Measured on #103: an agent-spawned pane nobody clicked
   *  survived 12 min and 8 suspensions with the fleet pinned at budget.
   *
   *  The real decay is on the way BACK: suspension respawns the pane, and only
   *  a reveal re-stamps this — so a pane woken by queued input re-enters the
   *  pool still wearing its suspend-time stamp and is picked early next sweep.
   *  Delegated panes, which are never revealed, only ever lose ground. */
  lastVisibleAt: number
  lastOutputAt: number
  /** L1 H: the 618 idle clock and the work-only clock (`shared/work-activity.ts`), whichever `lastOutputAt` is. */
  idleClocks?: { legacy: number; work: number }
  /** 257: the clock behind the archiver's "you typed here" keep. 516 A: the human's keystrokes only, in the pane (the
   *  PTY's `lastHumanActedAt`) or its tab (`lastTypedAt`), never opening or activating it. Absent = unknown (long ago). */
  lastHumanInputAt?: number
  /** 516 A: the PTY's human-acted clock (409), from which the caller builds `lastHumanInputAt`. */
  lastHumanActedAt?: number
  /** Mid-response or hook-blocked — never suspended. */
  busy: boolean
  /** Already suspended — costs nothing, never re-picked. */
  suspended: boolean
  /** 640: up, but stopped at a usage limit or a sign-in prompt (`ptyManager.capacityStopOf`): it holds no live slot, so
   *  no live count includes it (`countsLive`). Picking is unchanged: blocked reads busy; an idle one may sleep as before. */
  uncounted?: true
  /** 716: its agent exited to the shell (a process census proved it; nothing since). Always `uncounted` too, and never
   *  offered: sleeping it frees no slot, and its conversation and asks stay as they are. */
  gone?: true
  /** C1 (357): an agent-spawned Claude that never got its brief (`never-briefed.ts`, `ptyManager.unbriefedSince`).
   *  Always `uncounted` too; it cannot resume anything, so it is never offered either. */
  unbriefed?: true
  /** Has a resumable conversation id. A pane that CANNOT resume would lose
   *  its conversation to suspension, so it is never eligible. */
  resumable: boolean
  /**
   * What this agent OWES the fleet right now, as `agent-gc.evaluatePane`
   * names it: an unanswered handoff, an open graph node, the next move on a
   * lane, uncommitted work. Empty = owes nothing.
   *
   * This is the field that makes the sweep read the interaction map instead
   * of the keyboard. The prune and the archive have consulted `evaluatePane`
   * for a long time; this sweep — the one behind `liveAgentBudget` and
   * `idleSuspendMinutes` — consulted nothing, which is why on 21 Sep it was
   * the path that retired a reviewer owing three rulings while the two paths
   * that would have kept her open were not the ones that fired.
   *
   * Absent (not `[]`) means obligations were NOT gathered. That is a fact
   * about the caller, not about the agent, and it is treated as owing —
   * failing closed, as the rest of GC does with an unreadable ledger.
   */
  obligations?: readonly string[]
}

/** 257: why the archiver refused, for the budget log ("monitor-or-loop=5 recent-human-input=3 failed=1"). */
export function refusalHistogram(kept: ReadonlyArray<ArchiveOutcome>): string {
  const counts = new Map<string, number>()
  const bump = (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1)
  for (const k of kept) {
    if (k.keeps?.length) for (const r of k.keeps) bump(r.code)
    else bump(k.outcome === 'failed' ? 'failed' : (k.detail ?? k.outcome).replace(/\s+/g, '-'))
  }
  return [...counts].sort((x, y) => y[1] - x[1]).map(([k, n]) => `${k}=${n}`).join(' ')
}

/** 548: the idle agents a pass for a waiter could not sleep, and why (Health's slot row). */
export interface SlotBlockers { idleKept: number; reasons: Record<string, number> }

export function slotBlockers(rows: readonly SuspensionRow[], kept: ReadonlyArray<ArchiveOutcome>): SlotBlockers {
  const reasons: Record<string, number> = {}
  const bump = (k: string) => { reasons[k] = (reasons[k] ?? 0) + 1 }
  let idleKept = kept.length
  for (const r of rows) {
    if (r.suspended || r.visible || r.busy || !r.obligations?.length) continue
    idleKept++
    for (const o of r.obligations) bump(o.split(':')[0])
  }
  for (const k of kept) for (const r of k.keeps ?? []) bump(r.code)
  return { idleKept, reasons }
}

export interface SuspensionPrefs {
  /** Max resident agent processes. 0 = budget disabled. */
  liveAgentBudget: number
  /** Suspend ANY eligible agent idle longer than this. 0 = timeout disabled. */
  idleSuspendMinutes: number
}

/** Budget-driven suspends still require REAL idleness — a floor, so a burst
 *  of new panes doesn't suspend an agent that answered ten seconds ago. */
export const SUSPEND_IDLE_FLOOR_MS = 5 * 60_000

/** Per-sweep cap. The sweep runs every minute; converging over a few minutes
 *  beats a thundering herd of kill+respawn in one tick. */
export const SUSPEND_MAX_PER_SWEEP = 8

/** 257: a background suspension never offers a pane the human engaged with this recently — the archiver's
 *  budget pass keeps it (pane-archive PRESSURE_HUMAN_INPUT_MS), so offering it only spends the attempt cap. */
export const SUSPEND_HUMAN_INPUT_MS = 2 * 60 * 60_000

/** 257: output this recent marks a pane as working between turns; the background suspends quiet panes first. */
export const RECENT_WORK_MS = 30 * 60_000

/** 640: the row holds a live slot: not asleep, and not stopped at a usage limit or a sign-in prompt. */
export const countsLive = (row: Pick<SuspensionRow, 'suspended' | 'uncounted'>): boolean => !row.suspended && !row.uncounted

/** Owes nothing, and we know it: an ungathered `obligations` fails closed. */
export const owesNothing = (row: SuspensionRow): boolean => row.obligations?.length === 0

/**
 * Who is asking for the slot. `background` is the watchdog, the host governor
 * and every wake nobody is looking at; `human` is a pane the human revealed or
 * spawned on screen. A human's ask never queues behind idle agents (191: the
 * founder's PM was refused at live=60/60 while every idle incumbent was held by
 * one protection or another), so under `human` an owing pane stops being a
 * gate and becomes the LAST tier of the LRU instead — protected against the
 * background, never against the person. Its obligation survives suspension:
 * the pane resumes on reveal or on the input that answers it.
 *
 * 308: `spawn` is a pane just created by an explicit spawn (openClaudePane, a new pane in the UI) waiting for a slot.
 * It is served before background wakes, and while one waits the budget puts IDLE agents to sleep to admit it — no
 * output for 30 min (the PTY-pressure tier's floor), owing nothing, every hard keep held by the archive policy: the
 * background's `reclaim` rules (`suspend`: the 2 h human window, only `waiting-on-others` yields). Unlike `human` it
 * never yields a debt or a human keep and never gets the archiver's `demand` second pass: an agent's spawn is not the
 * founder asking (308 r2, the agent: r1 ran spawns as `human` and put the founder's lead, idle 3 min, owing a review,
 * to sleep). The idle-timeout housekeeping sweep is unchanged: this runs only while a spawn waits.
 *
 * 548: `queued` is a wake waiting for a slot (a message to an asleep pane), never one only the memory gate holds. Under
 * `spawn` and `queued` the wait itself is the case for sleeping idle agents: oldest idle first, down to the 5 min floor (669),
 * human keystrokes kept for 10 min (`SLOT_WAIT_*`), the archiver's `slot` rules behind them.
 */
export type SuspensionDemand = 'background' | 'queued' | 'spawn' | 'human'

/** A human's ask reclaims a pane idle this long; the background keeps the 5 min floor. */
export const HUMAN_DEMAND_IDLE_FLOOR_MS = 60_000
/** 548: anything queued for a slot reclaims every agent idle this long (308 was 30 min, which left fleets full of panes
 *  idle 10–30 min). A Claude or Codex resume is lossless. 669 (PM ruling 20 Nov: "queued work takes soft-kept or idle
 *  ≥ 5 min slots"): 5 min, was 10. Measured on the founder's app (6 h sampler): plain idle panes idle ≥ 5 min could have
 *  served 33 of 45 queued pane-minutes, 12 at 10 min. A spawn, a reviewer's brief waking its pane and any other queued
 *  wake alike; the idle timer (20 min) and the human's 10 min keystroke window are unchanged. */
export const SLOT_WAIT_IDLE_FLOOR_MS = 5 * 60_000
/** 548: …and every agent the human has not typed in for this long (pane-archive reads the same constant). */
export const SLOT_WAIT_HUMAN_INPUT_MS = 10 * 60_000

/** 548: demand from something waiting for a slot, under the `slot` rules. */
export const slotDemand = (demand: SuspensionDemand): boolean => demand === 'spawn' || demand === 'queued'

/** Q2 (358, PM ruling 4 Dec, T-NGNM32): an URGENT waiter (an emergency, with a reason) may sleep an idle agent whatever
 *  its idle time, longest idle first. Every keep still holds: working (busy), owing anything (open lane, pending message,
 *  handoff), on screen, the human's keys in the last 10 min, unresumable, and the archiver's `slot` keeps (perma,
 *  keep-alive, monitor or loop). Only the urgent waiters' own slots go below the floor; normal and background keep it. */
export const URGENT_IDLE_FLOOR_MS = 0

/** Q2b (358, review R3): how many agents urgent waiters may still sleep below the floor: their own slots the free ones do
 *  not cover, never more than there are of them. Live agents over the budget never raise it (at 4 live of 3, one urgent
 *  waiter slept two agents idle 1 and 2 min); the floor frees those. */
export function urgentShortfall(urgent: number, budget: number, live: number): number {
  return Math.max(0, urgent - Math.max(0, budget - live))
}

/** Q2: the lowest idle a pass OFFERS: the urgent floor while urgent waiters ride a slot pass, else the pass's own. */
export function offerFloorMs(prefs: SuspensionPrefs, demand: SuspensionDemand, mode: SuspensionMode = {}): number {
  return (mode.urgent ?? 0) > 0 && slotDemand(demand) ? URGENT_IDLE_FLOOR_MS : suspensionFloorMs(prefs, demand)
}

/**
 * 653 (18 Nov, BirdBite: memory CRITICAL at 04:40Z, swap 9.7 GB; agents.prune refused every pane "on screen right now",
 * so the lead closed 8 panes and lost their warm contexts): at CRITICAL memory (`memory-budget.memoryCriticalNow`:
 * critical kernel pressure, or 642's recovery window) the budget's memory pass may sleep idle agents ON SCREEN too. They
 * stay where they are, asleep, keep their messages, and wake on a click, a key or a message. The human's keystrokes hold
 * a pane only this long then (2 h otherwise); leads, panes with a pending card and working agents never sleep by it (the
 * archiver's `memory` rules); every off-screen pane goes first, the pane the human is focused on last.
 */
export const MEMORY_CRITICAL_HUMAN_INPUT_MS = 2 * 60_000

/** 653: the pass is the budget's memory pass at critical memory (see `MEMORY_CRITICAL_HUMAN_INPUT_MS`). Q2: `urgent`,
 *  how many URGENT waiters a slot pass serves (`URGENT_IDLE_FLOOR_MS`). */
export interface SuspensionMode { critical?: boolean; urgent?: number }

/** 653: the screen yields only to a BACKGROUND reclaim at critical memory; a human's ask or a waiting slot never. */
const screenYields = (demand: SuspensionDemand, reclaim: boolean, mode: SuspensionMode): boolean =>
  mode.critical === true && reclaim && demand === 'background'

/** 653: off screen first, then on screen, the focused pane last (stable inside each group). */
export function screenLast<T extends Pick<SuspensionRow, 'visible' | 'focused'>>(rows: readonly T[]): T[] {
  const rank = (r: T) => (r.focused ? 2 : r.visible ? 1 : 0)
  return rows.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i).map((x) => x.r)
}

export function suspensionFloorMs(prefs: SuspensionPrefs, demand: SuspensionDemand = 'background'): number {
  if (demand === 'human') return HUMAN_DEMAND_IDLE_FLOOR_MS
  if (slotDemand(demand)) return SLOT_WAIT_IDLE_FLOOR_MS
  return prefs.idleSuspendMinutes > 0 ? prefs.idleSuspendMinutes * 60_000 : SUSPEND_IDLE_FLOOR_MS
}

/**
 * Every row that may be suspended, in the order it should be: least recently
 * on screen first, and under `human` demand the owing panes after every pane
 * that owes nothing. Never a visible pane, never a busy one (mid-turn), never
 * one that cannot resume, never one under the idle floor — for anyone.
 */
export function suspensionOrder(
  rows: readonly SuspensionRow[], floorMs: number, now: number, demand: SuspensionDemand = 'background',
  opts: { reclaim?: boolean } & SuspensionMode = {},
): SuspensionRow[] {
  // 257: `reclaim` = the live-agent budget making room for a BACKGROUND wake (308: or a waiting spawn). Only then do the
  // budget's own rules apply (the archiver's `suspend` pass): the picker offers what that pass will take, and quiet panes go first.
  // Idle-timeout housekeeping and a human's ask keep the order they always had (257 r2).
  const reclaim = opts.reclaim === true && demand !== 'human'
  // 653: at critical memory the background reclaim offers panes on screen too, and the human's keys hold a pane 2 min.
  const screen = screenYields(demand, reclaim, opts)
  const humanMs = screen ? MEMORY_CRITICAL_HUMAN_INPUT_MS : slotDemand(demand) ? SLOT_WAIT_HUMAN_INPUT_MS : SUSPEND_HUMAN_INPUT_MS
  const idle = rows.filter((r) => !r.suspended && !r.gone && (screen || !r.visible) && !r.busy && r.resumable && now - r.lastOutputAt >= floorMs
    && (!reclaim || now - (r.lastHumanInputAt ?? 0) >= humanMs))
  // LRU by last time the human had it on screen: the wait for a revive
  // lands on the panes they are least likely to open.
  const lru = (a: SuspensionRow, b: SuspensionRow) => a.lastVisibleAt - b.lastVisibleAt
  // 257: a delegated lane pane is never revealed, and a pane woken by queued input keeps its suspend-time stamp,
  // so under the background the panes doing the work between turns ranked FIRST. Panes that worked in the last
  // RECENT_WORK_MS go after every quiet one (LRU inside each group). A human's ask keeps the plain LRU.
  const quietFirst = (a: SuspensionRow, b: SuspensionRow) =>
    Number(now - a.lastOutputAt < RECENT_WORK_MS) - Number(now - b.lastOutputAt < RECENT_WORK_MS) || lru(a, b)
  // An agent that owes something is never a background candidate — before
  // LRU, before the budget. A budget is a memory target; a ruling nobody
  // answered is a lane blocked for hours.
  const oldestIdle = (a: SuspensionRow, b: SuspensionRow) => a.lastOutputAt - b.lastOutputAt || lru(a, b)
  const free = idle.filter(owesNothing).sort(reclaim ? (slotDemand(demand) ? oldestIdle : quietFirst) : lru)
  if (screen) return screenLast(free)
  return demand === 'human' ? [...free, ...idle.filter((r) => !owesNothing(r)).sort(lru)] : free
}

/**
 * 709: the first reason a pass would not sleep this row, as `awakeReasons` counts it (`candidate` = nothing: it was offered).
 * An obligation row gives one code per distinct obligation. Extracted so the slot list can say, per pane, what the last
 * pass found: before, a pane the pass judged and found owing nothing (a candidate the archiver then refused, or one that
 * could not resume) had no keep to show and read "not yet checked by a budget pass".
 */
export function holdVerdictOf(r: SuspensionRow, floorMs: number, now: number, demand: SuspensionDemand = 'background', mode: SuspensionMode = {}): string[] {
  const screen = screenYields(demand, true, mode)
  const humanMs = screen ? MEMORY_CRITICAL_HUMAN_INPUT_MS : slotDemand(demand) ? SLOT_WAIT_HUMAN_INPUT_MS : SUSPEND_HUMAN_INPUT_MS
  if (r.visible && !screen) return ['visible']
  if (r.busy) return ['busy']
  if (!r.resumable) return ['not-resumable']
  if (now - r.lastOutputAt < floorMs) return ['under-floor']
  if (now - (r.lastHumanInputAt ?? 0) < humanMs) return ['recent-human-input']
  if (r.obligations === undefined) return ['obligations-unread']
  if (r.obligations.length) return [...new Set(r.obligations.map((o) => o.split(':')[0]))]
  return ['candidate']
}

/**
 * 642 (PM, 14 Nov: at 10:50Z memory red found 3 candidates among 40 live agents and slept none, and the log could not
 * say why the other 37 stayed awake): every live row's first reason not to sleep under the budget's reclaim rules, as
 * a histogram ("busy=12 under-floor=8 open-lane=5 …"). Obligations count by code; unread obligations as such.
 */
export function awakeReasons(rows: readonly SuspensionRow[], floorMs: number, now: number, demand: SuspensionDemand = 'background', mode: SuspensionMode = {}): string {
  const counts = new Map<string, number>()
  const bump = (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1)
  for (const r of rows) {
    // 640: an agent stopped at a limit holds no slot, so the histogram sums to the sweep's `live`.
    if (!countsLive(r)) continue
    for (const code of holdVerdictOf(r, floorMs, now, demand, mode)) bump(code)
  }
  return [...counts].sort((x, y) => y[1] - x[1]).map(([k, n]) => `${k}=${n}`).join(' ')
}

/**
 * 558: the rows whose `obligations` a pass can read, so the caller gathers them for these rows only (the gather reads a
 * transcript, a resumable path and the git dirt per pane: ~22 % of a core on the founder's 1,386-pane fleet, archived
 * panes included, for a pass that picked nobody). It must cover every row any reader below looks at:
 * `suspensionOrder` (and through it `pickSuspensionCandidates` and the archiver's offer) reads a row only once it is
 * not suspended, not visible, not busy and idle past a floor — the lowest floor is the pass's own
 * (`suspensionFloorMs`) or the idle timer's; `slotBlockers` (a waiter's pass) reads every row that is not suspended,
 * visible or busy. A row outside the set gets NO obligations (fails closed), never an empty list.
 */
export function obligationScope(rows: ReadonlyArray<Pick<SuspensionRow, 'sessionId' | 'suspended' | 'visible' | 'busy' | 'lastOutputAt' | 'gone'>>, prefs: SuspensionPrefs, now: number, demand: SuspensionDemand = 'background', mode: SuspensionMode = {}): Set<string> {
  const idleMs = Math.max(0, prefs.idleSuspendMinutes) * 60_000
  const floorMs = Math.min(suspensionFloorMs(prefs, demand), idleMs > 0 && (demand === 'background' || demand === 'human') ? idleMs : Infinity)
  // 653: at critical memory the reclaim reads panes on screen too, so their obligations are gathered.
  const screen = screenYields(demand, true, mode)
  const out = new Set<string>()
  for (const r of rows) {
    if (r.suspended || r.gone || (r.visible && !screen) || r.busy) continue
    if (demand !== 'background' || now - r.lastOutputAt >= floorMs) out.add(r.sessionId)
  }
  return out
}

/**
 * Which sessions to suspend NOW. Pure — the caller supplies the clock.
 *
 * Two triggers, composable:
 *  - idleSuspendMinutes > 0: every eligible agent idle at least that long.
 *  - liveAgentBudget > 0: enough LRU eligible agents to bring the live count
 *    down to the budget (using the idle floor when no timeout is set).
 */
export function pickSuspensionCandidates(
  rows: readonly SuspensionRow[],
  prefs: SuspensionPrefs,
  now: number,
  incoming = 0,
  demand: SuspensionDemand = 'background',
  mode: SuspensionMode = {},
): string[] {
  const budget = Math.max(0, Math.floor(prefs.liveAgentBudget))
  const idleMs = Math.max(0, prefs.idleSuspendMinutes) * 60_000
  if (budget <= 0 && idleMs <= 0) return []

  const live = rows.filter(countsLive)
  const picked = new Set<string>()
  if (idleMs > 0 && (demand === 'background' || demand === 'human')) {
    // The idle timeout is housekeeping, not an ask: background rules always. 548: the softer slot rules take what the
    // waiters need and no more; the minute sweep does the housekeeping.
    for (const r of suspensionOrder(rows, idleMs, now)) picked.add(r.sessionId)
  }
  if (budget > 0) {
    let liveCount = live.length - picked.size
    for (const r of suspensionOrder(rows, suspensionFloorMs(prefs, demand), now, demand, { reclaim: true, ...mode })) {
      if (liveCount <= Math.max(0, budget - incoming)) break
      if (picked.has(r.sessionId)) continue
      picked.add(r.sessionId)
      liveCount--
    }
    // Q2 (T-NGNM32): urgent waiters take the first free slots (they rank first). What the floor left THEM short, an
    // agent idle under it gives, longest idle first; the other waiters never reach below the floor. Q2b (review R3):
    // never more than their own shortfall: slots already over the budget are the floor's to free.
    const urgent = slotDemand(demand) ? Math.min(mode.urgent ?? 0, incoming) : 0
    let short = urgentShortfall(urgent, budget, liveCount)
    if (short > 0) {
      for (const r of suspensionOrder(rows, URGENT_IDLE_FLOOR_MS, now, demand, { reclaim: true, ...mode })) {
        if (short <= 0) break
        if (picked.has(r.sessionId)) continue
        picked.add(r.sessionId)
        liveCount--
        short--
      }
    }
  }
  return [...picked].slice(0, SUSPEND_MAX_PER_SWEEP)
}
