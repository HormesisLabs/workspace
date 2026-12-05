/**
 * Heavy slots — a counted, owned, queued budget for the work that eats the
 * host (BRIEF-host-budget.md; founder, 21 Sep: "we need a way to limit machine
 * usage somehow in the future otherwise it explodes").
 *
 * The governor already SAMPLES the damage every 30 s and refuses harness
 * spawns from amber up. That is a level-triggered boolean: it says "not now"
 * to everyone at once and nothing at all the rest of the time. This turns it
 * into a number — N heavy actions may run, the N+1st WAITS and is told where
 * it is in the queue.
 *
 * Two rules decide everything here, and both came out of the agent's answer
 * (INBOX 20:34) on how a slot survives an agent rotation:
 *
 *   **Reconcile on the PROCESS, attribute on the ROLE.**
 *
 * A slot is held while its process is alive in the governor's `ps` sample —
 * ground truth, and it never lies about whether a core is burning. The slot's
 * OWNER is the role key, so a successor pane inherits the accounting without
 * inheriting a claim on a process that no longer exists. Transfer-vs-reclaim
 * then stops being a question: there is nothing to transfer when the process
 * is gone, and nothing to reclaim while it is running. A slot cannot leak
 * forever, whatever happened to any pane.
 *
 * Pure parts live here (shared with the renderer's status bar and the tests);
 * the live broker is main/services/heavy-slots.ts.
 *
 * 451 (PM ruling A, 21 Oct: load 158, swap 25.3 of 26.6 GB, an iOS Simulator
 * holding ~23 GB): the count alone let that morning happen. A grant now needs
 * BOTH a slot under the CPU ceiling (cores / 4, ruling Q1) AND the memory it
 * will take, out of measured headroom: available RAM + free swap, less what
 * running grants have been promised but not yet taken, less a 2 GB reserve
 * (Q2). Under real pressure (swap > 85 % AND RAM < 2 GB, ruling (c) below)
 * nothing is granted. Waiting is a ticket with a position and an ETA;
 * founder-asked work goes first (Q4).
 */

import { normalizeHeavyMemoryFloor } from './heavy-memory-policy'
import { HARNESS_COMMAND, MEMORY_THRESHOLDS, memoryBrakeActive, memoryBrakeRecovering, memoryLevelOf, programName, type HostLevel, type HostProcessClass, type MemPressure } from './host-governor'
import { heavyAdmissionHolds, type AdmissionHold, type AdmissionState } from './memory-admission'

export type HeavyKind = 'vitest' | 'test' | 'tsc' | 'build' | 'render' | 'container' | 'simulator' | 'browser' | 'release' | 'background' | 'other'

export const HEAVY_KINDS: readonly HeavyKind[] = ['vitest', 'test', 'tsc', 'build', 'render', 'container', 'simulator', 'browser', 'release', 'background', 'other']

const GB = 1024 ** 3
const MB = 1024 ** 2

/**
 * What a run of each kind is expected to take from memory before it has taken it (ruling Q2). Deliberately on the
 * high side: a vitest suite at --maxWorkers=2 measured 1.5–3 GB on this repo, a booted iOS device 4–6 GB, a Docker
 * compose stack whatever its VM is given. Release builds reserve memory at admission, then retain their signing protections.
 */
export const KIND_MEMORY: Record<HeavyKind, number> = {
  vitest: 2 * GB, test: 2 * GB, tsc: 1.5 * GB, build: 3 * GB, render: 3 * GB, container: 4 * GB,
  simulator: 6 * GB, browser: 1.5 * GB, other: 1 * GB, release: 3 * GB, background: 512 * MB,
}

/** Headroom no grant may take: the machine's own working margin (Q2). */
export const MEMORY_RESERVE = 2 * GB

/** A caller's own `memoryMb` is clamped to this range. */
export const MEMORY_HINT_MIN = 256 * MB
export const MEMORY_HINT_MAX = 16 * GB

/**
 * How long a run of each kind takes until three have been measured. Only the ETA reads it: a guess that is wrong
 * makes a waiting agent's estimate wrong, never its place in the queue.
 */
export const KIND_TYPICAL_MS: Record<HeavyKind, number> = {
  vitest: 3 * 60_000, test: 3 * 60_000, tsc: 2 * 60_000, build: 8 * 60_000, render: 5 * 60_000,
  container: 15 * 60_000, simulator: 15 * 60_000, browser: 5 * 60_000, other: 5 * 60_000, release: 20 * 60_000, background: 5 * 60_000,
}

/**
 * 608: high swap with warn/critical latches a brake; otherwise warn is informational.
 * Without a kernel reading, retain the legacy swap >85% AND RAM <2 GB stop.
 * Memory reserve and promised-memory accounting apply independently in every case.
 */
export const HEAVY_MEMORY_GATE = MEMORY_THRESHOLDS.red

export function heavyGateClosed(m: Pick<MemoryReading, 'availableMem' | 'swapUsed' | 'swapTotal' | 'memPressure' | 'memoryBrake' | 'totalMem'>): boolean {
  if (m.memoryBrake || memoryBrakeActive(m)) return true
  if (m.memPressure) return m.memPressure === 'critical'
  return memoryLevelOf(m).level === 'red'
}

/** Measured lifetimes kept per kind, newest last. */
const LIFETIMES_KEPT = 20
const LIFETIMES_TRUSTED = 3

/**
 * Who the slot is charged to.
 *
 * `role` is the ACCOUNTING key and the only stable one: "the agent" is a person
 * label on a pane and gets reused by a successor, so callers pass a role key
 * (`lane:180/host-budget#owner`, or a claimed workspace role). The pane is a
 * lease for the status line and the violation report — never the identity.
 */
export interface SlotOwner {
  role: string
  paneId?: string | null
  title?: string | null
}

export interface HeavyTicket {
  id: string
  kind: HeavyKind
  owner: SlotOwner
  /** What the caller is about to run, for the status line and for adoption. */
  command: string | null
  /** The caller's own estimate, ms. Advisory: it orders nothing, it explains the wait. */
  estimateMs: number | null
  requestedAt: number
  /** null while queued. */
  grantedAt: number | null
  /** The process this ticket is paying for, once anyone has seen it. */
  pid: number | null
  boundAt: number | null
  /** Consecutive reconciles in which this grant had no live process. */
  missed: number
  /** 451: what this run is expected to take from memory, bytes (`KIND_MEMORY`, or the caller's clamped hint). */
  memory: number
  /** 451: the human asked for this work (derived by the host, never claimed by the caller): it queues first. */
  founder: boolean
  /** 451: resident memory of its process tree at the last sample, bytes (0 until seen). */
  rss: number
  /** 451: the last sample that saw its process alive; a reclaimed run's lifetime ends here. */
  seenAt: number | null
  /**
   * 451 r2: taken by a SPAWN, whose caller holds no ticket to give back. A release ticket of this kind ends with its
   * pane's command (RELEASE_STALE_SAMPLES samples with none); any other kind ages like every grant.
   */
  endsWithPane?: boolean
  /** 509: bound by tree (its pane's run), not by a process name: when that root exits it may adopt the pane's next run. */
  adoptedBy?: 'tree'
  /** An unowned matching process was observed; extra startup grace is bounded from admission. */
  ownershipWarning?: string
  /** 528 r1 (Reviewer R2): the folder its run happens in, bound when it is asked for (the calling pane's folder, or the
   *  spawn's), never read again from whoever asks about it later. Every grant checks it first (`DestinationCheck`). */
  destination?: string | null
  /** 528 r1: why its own drive holds it (offline, unreadable, below the floor), from the last pass over the queue. */
  destinationHeld?: string
  /**
   * 642: every process of its run as of the last sample that saw it — the root, its descendants (for a container
   * ticket, the agent command it runs in: `runWrapper`), and the members of any process group a member leads — each
   * with its start (pid reuse). The grant is held while ANY member lives, so an e2e ticket is not reclaimed when the
   * step it first adopted ends while `run_r1.sh` goes on (14 Nov: container-348, container-352), nor when its root
   * exits while a reparented child lives.
   */
  members?: TreeMember[]
  /** 642: process groups a member led: a live process in one is a member even after its leader and parent are gone. */
  groups?: number[]
  /** 678: grants of this ticket that ended with no run ever seen (`UNUSED_GRANT_RETRIES`). */
  unused?: number
  /**
   * 678: its grant went unused, so it went back to the FRONT of the queue and waits there for its owner to ask about
   * it (`claim`: workspace.heavy.wait from the owner's pane). Until then it is passed over and holds nobody behind it.
   */
  awaitingOwner?: { since: number; reason: string }
}

/** 642: a process of a ticket's run; `startedAt` tells a reused pid from the original (absent when `ps` gave none). */
export interface TreeMember { pid: number; startedAt?: number }

/** 642: at most this many members are remembered per ticket (a vitest pool is ~10, an e2e stack ~60). */
export const MEMBERS_KEPT = 512
/** 642: `ps` etime is whole seconds and the sample's clock moves between reads: a pid whose start differs by more is another process. */
export const MEMBER_START_SLACK_MS = 5_000

/** 528 r1 (Reviewer R2): why this ticket's own drive cannot take its run now, or null. Asked before every grant. */
export type DestinationCheck = (ticket: HeavyTicket) => string | null

export interface HeavyFloors {
  /** Below this much available RAM, nothing is granted. */
  availableMem: number
  /** Below this much free disk, nothing is granted. */
  freeDisk: number
}

export interface HeavySlotsState {
  /** The CPU ceiling: how many heavy runs may go at once, whatever memory says (ruling Q1). */
  budget: number
  granted: HeavyTicket[]
  /** Founder-asked first, then first come first served. */
  queue: HeavyTicket[]
  floors: HeavyFloors
  /** Why grants are suspended right now, or null. */
  blocked: string | null
  seq: number
  /** Slots taken back from a grant whose process was gone. */
  reclaimed: number
  /** Heavy processes seen running without a slot, most recent sample. */
  violations: SlotViolation[]
  /** 451: the last memory reading; null before the first sample (only the CPU ceiling applies until then). */
  memory: MemoryReading | null
  /** 451: measured run lifetimes per kind, ms, newest last: the ETA's typical run once there are three. */
  lifetimes: Partial<Record<HeavyKind, number[]>>
  /**
   * 642 r2 (review r1): grant nothing before the first governor sample. The live broker sets it: the API server starts
   * before the governor's first (asynchronous) sample, and a sample whose `ps` fails is never fed, so without it a
   * heavy run could be admitted before any memory signal was read. Standalone callers keep "the ceiling only".
   */
  awaitSample?: boolean
}

export interface MemoryReading {
  /** 642: the memory admission gate from the governor's sample (recovery window, Jetsam); absent for standalone callers. */
  admission?: AdmissionState
  recoverySamples?: number
  totalMem?: number
  memoryBrake?: boolean
  memPressure?: MemPressure | null
  availableMem: number
  /** 678: the headroom this sample would show with every run then granted gone (measured headroom + their trees' RSS). */
  idleHeadroom?: number
  /** 678: bytes the compressor occupies; null or absent when unread. */
  compressedMem?: number | null
  swapUsed: number | null
  swapTotal: number | null
  level: HostLevel
  reasons: string[]
  at: number
}

export interface SlotViolation {
  pid: number
  cls: HostProcessClass
  command: string
  /** The pane the process descends from, when the governor could resolve one. */
  owner: { paneId: string; tabId: string; title: string } | null
  at: number
}

/** A process as the governor's sample gives it to us. */
export interface SampledProcess {
  pid: number
  ppid: number
  cls: HostProcessClass
  command: string
  owner: { paneId: string; tabId: string; title: string } | null
  /** Resident set, bytes (451: what a grant's tree has already taken). */
  rss?: number
  /** 546: percent of one core (`ps`); absent when unread. */
  cpu?: number
  /** 451 r3: its process group and its terminal's foreground group (`ps` pgid / tpgid); absent when unread. */
  pgid?: number
  tpgid?: number
  /** 509: when it started (ms, from `ps` etime); absent when unread. Adoption takes only what started after the ask. */
  startedAt?: number
}

/**
 * One slot per four cores — 3 on the founder's 12-core machine, which is the
 * shape of the day that produced this lane: load 100-190, 29 concurrent test
 * processes. A setting overrides it; this is the default.
 */
export function budgetForCores(cores: number): number {
  return Math.max(1, Math.floor(Math.max(1, cores) / 4))
}

/**
 * The floors are NOT the governor's red thresholds, and the difference is
 * deliberate.
 *
 * RAM: 500 MB is the governor's red line and it is the right one here too —
 * below it the machine is swapping, which is exactly the state (swap pinned at
 * 18/18 GB) this lane exists to prevent.
 *
 * DISK: the governor's 20 GB red is a JANITOR trigger — it means "start
 * reaping", not "stop all work". This host sits at 17 GB free as I write this,
 * so a 20 GB budget floor would idle the entire fleet on a machine that is
 * working fine. 2 GB is where a test run's own output starts failing. Flagged
 * to the agent as a number worth ruling; it is one constant.
 */
export const HEAVY_FLOORS: HeavyFloors = {
  availableMem: 500 * 1024 ** 2,
  freeDisk: 15 * 1024 ** 3,
}

/**
 * Reconciles before a grant with no live process is reclaimed. Two samples at
 * the governor's 30 s cadence = 60 s, the same hysteresis as
 * `HOST_CLEAR_SAMPLES`: one missed `ps` (it stalls on a loaded host — that is
 * when it matters) must never cost a running test its slot.
 *
 * An unseen grant also has a bounded startup grace, measured from admission rather than queue entry.
 */
export const SLOT_START_GRACE_MS = 120_000
export const SLOT_UNOWNED_GRACE_MS = 300_000
/**
 * 678 (21 Nov: 23 of 50 reclaims in a day were grants no run was ever seen under; each owner lost its place and asked
 * again from the back): a grant that ends unused is put back at the front of the queue this many times, waiting for its
 * owner to ask (`HeavyTicket.awaitingOwner`), before it is taken back for good.
 */
export const UNUSED_GRANT_RETRIES = 1
/** 678: a re-queued ticket nobody asks about for this long is dropped (so is one whose pane is gone). */
export const UNUSED_PARK_MAX_MS = 20 * 60_000

export const SLOT_STALE_SAMPLES = 2

/**
 * 451 r2 (review FAIL r1): samples with no command running in its pane before a SPAWN's release ticket is taken back.
 * Two minutes, twice a test run's window: the build's own tree changes shape between steps (npm, electron-builder,
 * codesign, hdiutil), and a release barrier held a minute too long only delays the queue, while one dropped early
 * lets a suite start under a signing build. Pane-wide on purpose: whatever the step, it runs under the pane's shell.
 */
export const RELEASE_STALE_SAMPLES = 4

/** Release-candidate trees, by the same spelling rule as the governor's `CANDIDATE_TREE`. */
const CANDIDATE_PATH = /(^|\s|=)(\/private)?\/tmp\/hormesis-founder-[^/\s]+\//

/**
 * A release build, wherever it runs from.
 *
 * The candidate-tree spelling is not enough on its own, and the live probe
 * proved it: the agent's build was running as `npm run dist:founder 180 --graphs
 * --no-mount` from the checkout, so nothing in the command names a
 * `hormesis-founder-*` path and it was reported as a violation. A release
 * build is exempt by rule 3 of the brief — it is never refused, and it must
 * never be NAMED as unbudgeted either.
 */
const RELEASE_COMMAND = /\b(dist:founder|electron-builder|founder-build(\.mjs)?)\b/

/**
 * Chromium that a slot is for, as opposed to the browser the founder is
 * reading this in.
 *
 * `classifyCommand` calls every Chrome helper `chromium`, which is right for
 * the governor — Chrome really is eating the RAM and the founder should be
 * told. It is wrong here: his browser is not work we can queue, and reporting
 * its twelve helpers as budget violations is the noise that makes a report
 * ignorable. Only automation counts: headless shells, Playwright, a
 * debugging port, a downloaded `chrome-mac` build.
 */
const AUTOMATION_CHROMIUM = /headless_shell|chrome-headless-shell|playwright|puppeteer|--remote-debugging-port|--headless|chrome-mac|chromium-\d/i

/** Process classes that cost a slot outright. */
const HEAVY_CLASS: ReadonlySet<HostProcessClass> = new Set<HostProcessClass>(['vitest', 'tsc'])

export function createState(opts: { cores?: number; budget?: number; floors?: Partial<HeavyFloors>; awaitSample?: boolean } = {}): HeavySlotsState {
  return {
    ...(opts.awaitSample ? { awaitSample: true } : {}),
    budget: opts.budget ?? budgetForCores(opts.cores ?? 4),
    granted: [],
    queue: [],
    floors: { ...HEAVY_FLOORS, ...opts.floors },
    blocked: null,
    seq: 0,
    reclaimed: 0,
    violations: [],
    memory: null,
    lifetimes: {},
  }
}

export interface AcquireRequest {
  kind: HeavyKind
  owner: SlotOwner
  command?: string | null
  estimateMs?: number | null
  /** The process, when the caller already has it. Otherwise `bind` or adoption. */
  pid?: number | null
  /** 451: the caller's own estimate of what its run takes from memory, MB; clamped to 256 MB–16 GB. */
  memoryMb?: number | null
  /** 451: the human asked for this work. Set by the HOST from the calling pane, never from a request body (Q4). */
  founder?: boolean
  /** 451 r2: a spawn's ticket: it ends with the pane's command (see `HeavyTicket.endsWithPane`). */
  endsWithPane?: boolean
  /** 528 r1: the folder the run happens in (see `HeavyTicket.destination`). */
  destination?: string | null
}

export type AcquireResult =
  | { granted: true; ticket: HeavyTicket }
  | { granted: false; ticket: HeavyTicket; position: number; reason: string; etaMs: number | null }

/** A run's memory: the caller's hint, clamped, or what its kind usually takes. */
export function memoryFor(kind: HeavyKind, memoryMb?: number | null): number {
  if (typeof memoryMb !== 'number' || !Number.isFinite(memoryMb) || memoryMb <= 0) return KIND_MEMORY[kind]
  return Math.min(MEMORY_HINT_MAX, Math.max(MEMORY_HINT_MIN, Math.round(memoryMb * MB)))
}

/**
 * Take a slot, or take a place in the queue. Never a failure: the caller is
 * told where it is and waits (BRIEF item 4 — an agent must never read "no
 * slot" as "the test failed").
 */
export function acquire(state: HeavySlotsState, req: AcquireRequest, now: number, check?: DestinationCheck): { state: HeavySlotsState; result: AcquireResult } {
  const seq = state.seq + 1
  const ticket: HeavyTicket = {
    id: `${req.kind}-${seq}`,
    kind: req.kind,
    owner: req.owner,
    command: req.command ?? null,
    estimateMs: req.estimateMs ?? null,
    requestedAt: now,
    grantedAt: null,
    pid: req.pid ?? null,
    boundAt: req.pid ? now : null,
    missed: 0,
    memory: memoryFor(req.kind, req.memoryMb),
    founder: req.founder === true,
    rss: 0,
    seenAt: null,
    ...(req.endsWithPane ? { endsWithPane: true } : {}),
    ...(req.destination ? { destination: req.destination } : {}),
  }
  let next: HeavySlotsState = { ...state, seq }

  // Release admission uses the same floors and capacity; protection starts after admission.
  // Its place: behind every founder-asked ticket already waiting, and, unless it is founder-asked itself, behind
  // everyone. A young memory-blocked head permits backfill; after twenty minutes it reserves capacity.
  // 528 r1: a ticket held by its own drive holds nobody behind it, so only those can be ahead of a grant.
  // 678 r1 (review): behind the LAST founder-asked ticket, not at the count of them. A ticket put back at the front
  // (an unused grant, a drive that went away) can sit ahead of the founder's, and counting would then place a second
  // founder request before the first.
  const at = ticket.founder ? next.queue.reduce((last, t, i) => (t.founder ? i + 1 : last), 0) : next.queue.length
  const held = check?.(ticket) ?? null
  if (!held && next.queue.slice(0, at).every((t) => {
    if (t.awaitingOwner || check?.(t)) return true
    if (reserves(next, t, now)) return false
    return !samePool(t, ticket) || canBackfill(next, t, now)
  }) && !blockedFor(next, ticket, now)) {
    const granted = { ...ticket, grantedAt: now }
    return { state: { ...next, granted: [...next.granted, granted] }, result: { granted: true, ticket: granted } }
  }

  const queued = held ? { ...ticket, destinationHeld: held } : ticket
  next = { ...next, queue: [...next.queue.slice(0, at), queued, ...next.queue.slice(at)] }
  const position = at + 1
  return { state: next, result: { granted: false, ticket: queued, position, reason: held ?? queueReason(next, position, now), etaMs: held ? null : estimateStart(next, ticket.id, now) } }
}

/**
 * 642: what holds heavy grants beside the floors: no fresh governor sample (`now` given), warn or critical kernel
 * pressure, or the recovery window after critical pressure or a Jetsam event. Before any reading: held when the state
 * awaits its first sample (the live broker), open otherwise (standalone callers).
 */
export function heavyHolds(state: Pick<HeavySlotsState, 'memory' | 'awaitSample'> & Partial<Pick<HeavySlotsState, 'granted'>>, now?: number): AdmissionHold[] {
  const m = state.memory
  if (!m) return state.awaitSample ? [{ signal: 'stale-governor', detail: 'no memory sample yet: heavy runs wait for the first one' }] : []
  const gate = m.admission
  return heavyAdmissionHolds({
    pressure: m.memPressure ?? null, sampleAt: m.at,
    recovering: gate?.recovering ?? false, trippedBy: gate?.trippedBy ?? null, trippedAt: gate?.trippedAt ?? null,
    normalSince: gate?.normalSince ?? null, lastJetsamAt: gate?.lastJetsamAt ?? null,
  }, now, { ramHeadroom: ramHeadroomOf(m, state.granted ?? []) }).map((h) => h.signal === 'pressure-warn' ? { ...h, detail: h.detail + bookingNote(state.granted ?? []) } : h)
}

/**
 * 708: what the warn hold's promised memory is booked for, in plain words ("4 GB is booked for a run that has not used it
 * yet: container for the agent (3) — Agent"); null when nothing is booked. Names the owner the way the granted rows do
 * (`owner.title`, the role as fallback). Read-only: it only names what `pendingOf` already counts; no admission number changes.
 */
export function bookingExplanation(granted: HeavyTicket[]): string | null {
  const rows = granted.map((t) => ({ t, mem: Math.max(0, t.memory - t.rss) })).filter((r) => r.mem > 0).sort((a, b) => b.mem - a.mem)
  if (!rows.length) return null
  const names = rows.slice(0, 3).map((r) => `${r.t.kind} for ${r.t.owner.title ?? r.t.owner.role}`).join(', ') + (rows.length > 3 ? `, +${rows.length - 3} more` : '')
  return `${gbText(rows.reduce((sum, r) => sum + r.mem, 0))} is booked for ${rows.length === 1 ? 'a run that has not' : 'runs that have not'} used it yet: ${names}`
}

function bookingNote(granted: HeavyTicket[]): string {
  const text = bookingExplanation(granted)
  return text ? ` (${text})` : ''
}

/** 669: what a warn-pressure grant may count on: available RAM, less what running runs were promised, less the reserve.
 *  Swap is not counted (at warn it is the stale swap that raised the warning). Null when RAM was not read. */
export function ramHeadroomOf(m: Pick<MemoryReading, 'availableMem'>, granted: HeavyTicket[]): number | null {
  return Number.isFinite(m.availableMem) && m.availableMem > 0 ? m.availableMem - pendingOf(granted) - MEMORY_RESERVE : null
}

/** Why no grant at all can be made right now: a release barrier, a floor, the 642 admission gate, or memory at red. */
function suspendedBecause(state: HeavySlotsState, now?: number): string | null {
  const release = state.granted.find((t) => t.kind === 'release')
  if (release) return `a release build holds the budget (${release.owner.role})`
  if (state.blocked) return state.blocked
  const holds = heavyHolds(state, now)
  if (holds.length) return holds.map((h) => h.detail).join('; ')
  const m = state.memory
  if (m?.memoryBrake) return 'Memory pressure brake active; new heavy jobs wait for two samples of normal pressure or healthy available RAM'
  if (m?.memPressure === 'critical') return 'kernel memory pressure is critical (no slots while critical)'
  if (m && heavyGateClosed(m)) {
    return `memory is red: swap ${Math.round((m.swapUsed! / m.swapTotal!) * 100)} % of ${gbText(m.swapTotal!)} in use and ${gbText(m.availableMem)} of RAM available. Heavy runs wait until RAM is back above ${gbText(HEAVY_MEMORY_GATE.availableMem)} or swap under ${Math.round(HEAVY_MEMORY_GATE.swapShare * 100)} %`
  }
  return null
}

export const BACKFILL_MAX_WAIT_MS = 20 * 60_000
const memoryBlocked = (state: HeavySlotsState, ticket: HeavyTicket): boolean => {
  const free = memoryFree(state)
  return free !== null && free < ticket.memory
}
/**
 * 678: would the ticket fit with every running grant gone? Measured headroom plus what the grants' trees hold, less the
 * reserve. When it would not, the memory it waits for is held OUTSIDE the slots (stale swap, a VM, Docker), no run
 * ending frees it, and holding the queue behind it helps nobody.
 */
const fitsWhenIdle = (state: HeavySlotsState, ticket: HeavyTicket): boolean => {
  if (!state.memory) return true
  // As of the last SAMPLE (`idleHeadroom`): a run released since then still counts as holding its memory, because the
  // reading does not show it freed yet (else the head would look too big for the 30 s after the run it waited for ends).
  const idle = state.memory.idleHeadroom ?? headroomOf(state.memory) + state.granted.reduce((sum, t) => sum + t.rss, 0)
  return idle - MEMORY_RESERVE >= ticket.memory
}
/** 541: after twenty minutes a memory-blocked head reserves shared memory. 678: only while running runs hold what it
 *  needs (`fitsWhenIdle`); a head too big for the machine as it is waits, and smaller runs behind it go first. */
const reserves = (state: HeavySlotsState, ticket: HeavyTicket, now: number): boolean =>
  memoryBlocked(state, ticket) && now - ticket.requestedAt >= BACKFILL_MAX_WAIT_MS && fitsWhenIdle(state, ticket)
const canBackfill = (state: HeavySlotsState, ticket: HeavyTicket, now: number): boolean =>
  !suspendedBecause(state, now) && memoryBlocked(state, ticket) && !reserves(state, ticket, now)

const samePool = (a: HeavyTicket, b: HeavyTicket): boolean => (a.kind === 'background') === (b.kind === 'background')

/** Why THIS ticket cannot start now, or null: the barriers, then the CPU ceiling, then memory headroom. */
function blockedFor(state: HeavySlotsState, ticket: HeavyTicket, now?: number): string | null {
  const why = suspendedBecause(state, now)
  if (why) return why
  const running = state.granted.filter((t) => samePool(t, ticket)).length
  const budget = ticket.kind === 'background' ? 1 : state.budget
  if (running >= budget) return `${running} of ${budget} ${ticket.kind === 'background' ? 'background' : 'heavy'} slots in use`
  const free = memoryFree(state)
  if (free !== null && free < ticket.memory) {
    return `needs ~${gbText(ticket.memory)}, ${gbText(Math.max(0, free))} of memory headroom free (${headroomText(state)})`
  }
  return null
}

/** What the queue is waiting on, for the ticket at `position` (1 = head). */
function queueReason(state: HeavySlotsState, position: number, now?: number): string {
  // 528 r1: a ticket its own drive holds is neither the head nor ahead of anyone.
  const ticket = state.queue[position - 1]
  const head = state.queue.find((t) => !t.destinationHeld && !t.awaitingOwner && (!ticket || samePool(t, ticket)))
  const why = head ? blockedFor(state, head, now) : null
  const ahead = state.queue.slice(0, position - 1).filter((t) => !t.destinationHeld && !t.awaitingOwner && (!ticket || samePool(t, ticket))).length
  if (ahead === 0) return why ?? 'starting'
  return why ? `${why}; ${ahead} ahead of you` : `${ahead} ahead of you`
}

/** Available RAM plus the free part of the swap file; null before any reading. */
export function headroomOf(m: Pick<MemoryReading, 'availableMem' | 'swapUsed' | 'swapTotal'>): number {
  const swapFree = m.swapTotal != null && m.swapUsed != null ? Math.max(0, m.swapTotal - m.swapUsed) : 0
  return m.availableMem + swapFree
}

/**
 * What the running grants were promised and have not taken yet. The measured headroom already excludes what their
 * trees hold, so counting a grant's full cost again would book it twice; counting nothing would let three grants
 * made between two samples (30 s) all book the same gigabytes.
 */
function pendingOf(granted: HeavyTicket[]): number {
  return granted.reduce((sum, t) => sum + Math.max(0, t.memory - t.rss), 0)
}

/** Headroom a new grant may take: measured, less promised, less the reserve. Null before the first reading. */
function memoryFree(state: HeavySlotsState): number | null {
  if (!state.memory) return null
  return headroomOf(state.memory) - pendingOf(state.granted) - MEMORY_RESERVE
}

function headroomText(state: HeavySlotsState): string {
  const m = state.memory!
  const swap = m.swapTotal != null && m.swapUsed != null ? ` + ${gbText(Math.max(0, m.swapTotal - m.swapUsed))} swap free` : ''
  const pending = pendingOf(state.granted)
  return `${gbText(m.availableMem)} RAM available${swap}${pending > 0 ? `, ${gbText(pending)} promised to running runs` : ''}, ${gbText(MEMORY_RESERVE)} kept in reserve`
}

/** 528 r1 (Reviewer R2): a grant whose drive cannot take its run (yet) goes back to the head of the queue, saying why. */
export function requeue(state: HeavySlotsState, ticketId: string, held: string): HeavySlotsState {
  const t = state.granted.find((g) => g.id === ticketId)
  if (!t) return state
  return { ...state, granted: state.granted.filter((g) => g.id !== ticketId), queue: [{ ...t, grantedAt: null, destinationHeld: held }, ...state.queue] }
}

/** 678: what a ticket waiting for its owner is told (heavy.status, heavy.wait, the queue row). */
export const awaitingOwnerReason = (unusedForMs: number): string =>
  `it was granted and no run was seen for ${Math.round(unusedForMs / 1000)} s, so the slot moved on: it keeps the front of the queue and starts again when its owner calls workspace.heavy.wait for it`

/**
 * 678: the owner asked about its re-queued ticket (it is listening now): the ticket is an ordinary head again and the
 * next drain may grant it. True when it was waiting for that.
 */
export function claim(state: HeavySlotsState, ticketId: string): { state: HeavySlotsState; claimed: boolean } {
  if (!state.queue.some((t) => t.id === ticketId && t.awaitingOwner)) return { state, claimed: false }
  return { state: { ...state, queue: state.queue.map((t) => { if (t.id !== ticketId) return t; const { awaitingOwner: _was, ...rest } = t; return rest }) }, claimed: true }
}

/** Give a grant its process, once the caller has spawned it. */
export function bind(state: HeavySlotsState, ticketId: string, pid: number, now: number): HeavySlotsState {
  return { ...state, granted: state.granted.map((t) => (t.id === ticketId ? { ...t, pid, boundAt: now, missed: 0 } : t)) }
}

/** Hand the slot back, and grant it to whoever is at the head of the queue. */
export function release(state: HeavySlotsState, ticketId: string, now: number, check?: DestinationCheck): { state: HeavySlotsState; started: HeavyTicket[]; passed: PassedOver[] } {
  const held = state.granted.find((t) => t.id === ticketId)
  const queued = state.queue.some((t) => t.id === ticketId)
  if (!held && !queued) return { state, started: [], passed: [] }
  const next: HeavySlotsState = {
    ...state,
    granted: state.granted.filter((t) => t.id !== ticketId),
    // A caller that gives up while waiting leaves the queue the same way.
    queue: state.queue.filter((t) => t.id !== ticketId),
    lifetimes: held?.grantedAt != null ? noteLifetime(state.lifetimes, held.kind, now - held.grantedAt) : state.lifetimes,
  }
  return drain(next, now, check)
}

function noteLifetime(lifetimes: HeavySlotsState['lifetimes'], kind: HeavyKind, ms: number): HeavySlotsState['lifetimes'] {
  if (!(ms > 0)) return lifetimes
  return { ...lifetimes, [kind]: [...(lifetimes[kind] ?? []), ms].slice(-LIFETIMES_KEPT) }
}

/**
 * Grant from the head of the queue while the head fits. The queue is already in order (founder-asked, then FIFO);
 * a memory-blocked head allows fitting jobs past for twenty minutes, then reserves shared memory until it fits.
 * 528 r1 (Reviewer R2): every ticket's own drive is asked first. One it holds stays queued, saying why, and is passed
 * over: an unplugged SSD never holds the machine's queue. The next ticket is the head for the rules above.
 */
export function drain(state: HeavySlotsState, now: number, check?: DestinationCheck): { state: HeavySlotsState; started: HeavyTicket[]; passed: PassedOver[] } {
  const started: HeavyTicket[] = []
  const passed: PassedOver[] = []
  let next = state
  const mark = (i: number, held: string | null) => {
    const t = next.queue[i]
    if ((t.destinationHeld ?? null) === held) return
    const { destinationHeld: _was, ...rest } = t
    next = { ...next, queue: next.queue.map((q, k) => (k === i ? (held ? { ...rest, destinationHeld: held } : rest) : q)) }
  }
  const blockedPools = new Set<boolean>()
  for (let i = 0; i < next.queue.length;) {
    // 678: a ticket waiting for its owner is passed over, like one its drive holds: it holds nobody.
    if (next.queue[i].awaitingOwner) { i++; continue }
    const held = check?.(next.queue[i]) ?? null
    mark(i, held)
    if (held) { i++; continue }
    const background = next.queue[i].kind === 'background'
    const ticket = next.queue[i]
    if (reserves(next, ticket, now)) break
    if (blockedPools.has(background)) { i++; continue }
    if (blockedFor(next, ticket, now)) {
      if (!canBackfill(next, ticket, now)) blockedPools.add(background)
      i++; continue
    }
    // 678: who it goes ahead of, and why each of them waits (judged before this grant takes its share).
    const over = next.queue.slice(0, i).filter((q) => !q.destinationHeld && !q.awaitingOwner && samePool(q, ticket))
    if (over.length) passed.push({ started: ticket.id, over: over.map((q) => ({ id: q.id, reason: blockedFor(next, q, now) ?? 'waiting' })) })
    const head = { ...next.queue[i], grantedAt: now, missed: 0 }
    next = { ...next, queue: [...next.queue.slice(0, i), ...next.queue.slice(i + 1)], granted: [...next.granted, head] }
    started.push(head)
  }
  return { state: next, started, passed }
}

/** 678: a ticket that started ahead of earlier ones of its pool, with why each of those still waits (the broker logs it). */
export interface PassedOver { started: string; over: Array<{ id: string; reason: string }> }

export interface HostReading {
  memoryBrake?: boolean
  /** Saved admission percentage; absent/invalid uses the shared 1% default. */
  memoryFloorPercent?: number
  /** Critical always stops admission; warn also stops it with low available RAM. */
  memPressure?: MemPressure | null
  totalMem?: number
  availableMem: number
  freeDisk: number | null
  /** 451: swap in use and its current size, bytes; null when unread (then RAM alone counts). */
  swapUsed?: number | null
  swapTotal?: number | null
  /** 678: bytes the compressor occupies (vm_stat); only named in the hold's cause, never a gate. */
  compressedMem?: number | null
  /** 451: the governor's sticky memory level; computed from this reading (not sticky) when absent. */
  memLevel?: HostLevel
  /** 642: the governor's admission gate after this sample. */
  admission?: AdmissionState
}

function readingOf(host: HostReading, now: number, previous: MemoryReading | null = null): MemoryReading {
  const raw = memoryLevelOf(host)
  // The governor owns its streak; standalone brokers count their own consecutive recovery readings.
  const recoverySamples = memoryBrakeRecovering(host) ? (previous?.recoverySamples ?? 0) + 1 : 0
  const memoryBrake = host.memoryBrake ?? memoryBrakeActive(host, previous?.memoryBrake, recoverySamples)
  return {
    ...(host.admission ? { admission: host.admission } : {}),
    memoryBrake, recoverySamples, totalMem: host.totalMem,
    availableMem: host.availableMem, memPressure: host.memPressure, swapUsed: host.swapUsed ?? null, swapTotal: host.swapTotal ?? null,
    ...(host.compressedMem != null ? { compressedMem: host.compressedMem } : {}),
    level: memoryBrake ? 'red' : host.memLevel ?? raw.level,
    // A sticky red whose reading is already under the line still says why it holds.
    reasons: raw.level === 'red' ? raw.reasons : memoryBrake || host.memLevel === 'red' ? ['memory pressure brake clearing: two healthy samples are needed'] : raw.reasons,
    at: now,
  }
}

/**
 * The 30 s pass, off the governor's own sample. Three things happen, in order:
 * the floors open or close the gate, every grant is checked against ground
 * truth, and every heavy process without a slot is named.
 */
export function reconcile(
  state: HeavySlotsState,
  input: { procs: SampledProcess[]; host: HostReading; now: number; check?: DestinationCheck; paneAlive?: (paneId: string) => boolean },
): { state: HeavySlotsState; reclaimed: HeavyTicket[]; violations: SlotViolation[]; started: HeavyTicket[]; requeued: HeavyTicket[]; expired: HeavyTicket[]; passed: PassedOver[] } {
  const { procs, host, now } = input
  let next: HeavySlotsState = { ...state, blocked: floorBlock(state.floors, host), memory: readingOf(host, now, state.memory) }

  const live = liveSet(procs)
  const runs = ownRuns(next.granted, procs, live)
  const reclaimed: HeavyTicket[] = []
  const requeued: HeavyTicket[] = []
  const granted: HeavyTicket[] = []
  let lifetimes = next.lifetimes
  for (const t of next.granted) {
    if (t.kind === 'release') {
      const pid = runs.pidOf.get(t.id) ?? t.pid
      const protectedTicket = { ...t, pid, rss: runs.rssOf.get(t.id) ?? t.rss }
      // A release build is never reclaimed out from under itself: it has passed admission, and its own process
      // tree (electron-builder, codesign, hdiutil) changes shape as it runs. A caller that took it releases it.
      if (!t.endsWithPane) { granted.push({ ...protectedTicket, missed: 0 }); continue }
      // 451 r2: a SPAWN's release has no caller to release it: it ends with its pane's command.
      if (t.owner.paneId && paneRunsCommand(t.owner.paneId, procs, live)) { granted.push({ ...protectedTicket, missed: 0, seenAt: now }); continue }
      const missed = t.missed + 1
      if (missed < RELEASE_STALE_SAMPLES) { granted.push({ ...t, missed }); continue }
      reclaimed.push(t)
      if (t.seenAt !== null && t.grantedAt !== null) lifetimes = noteLifetime(lifetimes, t.kind, t.seenAt - t.grantedAt)
      continue
    }
    const pid = runs.pidOf.get(t.id) ?? null
    if (pid !== null) {
      const how = runs.howOf.get(t.id)
      const { adoptedBy: _was, ownershipWarning: _warning, ...rest } = t
      granted.push({ ...rest, pid, boundAt: t.boundAt ?? now, missed: 0, rss: runs.rssOf.get(t.id) ?? 0, seenAt: now, ...(how === 'tree' || (how === undefined && t.adoptedBy) ? { adoptedBy: 'tree' as const } : {}), ...runs.treeOf.get(t.id) })
      continue
    }
    // Either the process is gone, or the spawn has not appeared yet. Both age
    // the same way — see SLOT_STALE_SAMPLES.
    const missed = t.missed + 1
    const unseen = t.pid === null && t.seenAt === null
    // r3: a ticket seen before whose run died (its launcher exited) is warned too when an unowned run of its kind lives.
    const unmatched = (unseen && procs.some(p => !p.owner && isHeavy(p) && matchesKind(t.kind, p)
      && (p.startedAt === undefined || p.startedAt >= (t.grantedAt ?? now) - ADOPT_SLACK_MS))) || unownedRunOf(t, procs)
    // 669c C4 r3 (the agent's rule, 20 Nov: over-holding a slot is fine, reclaiming a live run is not): a render, browser or
    // simulator ticket is never taken back while ANY process of its kind started since its grant lives on the machine,
    // whoever owns it, unless its holder's pane is gone. It ends when none remain, on release, or with its pane.
    const holderGone = !!t.owner.paneId && input.paneAlive !== undefined && !input.paneAlive(t.owner.paneId)
    if (!holderGone && kindRunAlive(t, procs)) {
      granted.push({ ...t, missed: 0, seenAt: now, ...(unmatched ? { ownershipWarning: t.ownershipWarning ?? "matching process seen but not in your pane's tree" } : {}) })
      continue
    }
    const ownershipWarning = t.ownershipWarning ?? (unmatched ? "matching process seen but not in your pane's tree" : undefined)
    const grace = ownershipWarning ? SLOT_UNOWNED_GRACE_MS : SLOT_START_GRACE_MS
    const starting = unseen && t.grantedAt !== null && now - t.grantedAt < grace
    if (starting || missed < SLOT_STALE_SAMPLES) { granted.push({ ...t, missed, ...(ownershipWarning ? { ownershipWarning } : {}) }); continue }
    // 678: a grant under which no run was ever seen is not lost: it goes back to the front, waiting for its owner. Not a
    // spawn's ticket (Workspace typed its command: nobody will ask), not one whose run is going unbound (the warning:
    // its holder binds), not one whose pane is gone, and only `UNUSED_GRANT_RETRIES` times.
    if (unseen && !ownershipWarning && !t.endsWithPane && !holderGone && t.owner.paneId && (t.unused ?? 0) < UNUSED_GRANT_RETRIES) {
      const unusedFor = now - (t.grantedAt ?? now)
      requeued.push({ ...t, grantedAt: null, missed: 0, unused: (t.unused ?? 0) + 1, awaitingOwner: { since: now, reason: awaitingOwnerReason(unusedFor) } })
      continue
    }
    reclaimed.push(t)
    // The run ended between the last sample that saw it and the next: that sample is its end, within 30 s.
    if (t.seenAt !== null && t.grantedAt !== null) lifetimes = noteLifetime(lifetimes, t.kind, t.seenAt - t.grantedAt)
  }
  // 678: a re-queued ticket its owner never asks about again, or whose pane is gone, leaves the queue.
  const expired = next.queue.filter((t) => t.awaitingOwner && (now - t.awaitingOwner.since >= UNUSED_PARK_MAX_MS
    || (!!t.owner.paneId && input.paneAlive !== undefined && !input.paneAlive(t.owner.paneId))))
  const queue = [...requeued, ...next.queue.filter((t) => !expired.includes(t))]
  const memory = next.memory ? { ...next.memory, idleHeadroom: headroomOf(next.memory) + granted.reduce((sum, t) => sum + t.rss, 0) } : next.memory
  next = { ...next, granted, queue, memory, reclaimed: next.reclaimed + reclaimed.length, lifetimes }

  const violations = findViolations(next, procs, now)
  next = { ...next, violations }

  const drained = drain(next, now, input.check)
  return { state: drained.state, reclaimed, violations, started: drained.started, requeued, expired, passed: drained.passed }
}

function floorBlock(floors: HeavyFloors, host: HostReading): string | null {
  if (host.memPressure === 'critical') {
    return `kernel memory pressure is ${host.memPressure} (no slots while critical)`
  }
  const percent = normalizeHeavyMemoryFloor(host.memoryFloorPercent)
  if (host.totalMem && host.availableMem / host.totalMem * 100 < percent) {
    return `${Math.round(host.availableMem / host.totalMem * 100)} % RAM available (no slots below ${percent} %)`
  }
  if (host.availableMem < floors.availableMem) {
    return `${mb(host.availableMem)} MB of RAM available (no slots below ${mb(floors.availableMem)} MB)`
  }
  if (host.freeDisk !== null && host.freeDisk < floors.freeDisk) {
    return `${gb(host.freeDisk)} GB free on disk (no slots below ${gb(floors.freeDisk)} GB)`
  }
  return null
}

/** pid → process, for ancestry walks. */
function liveSet(procs: SampledProcess[]): Map<number, SampledProcess> {
  return new Map(procs.map((p) => [p.pid, p]))
}

/**
 * A grant is alive while its process — or any descendant of it — is in the
 * sample. `vitest` forks a worker per file and Chromium forks a helper per
 * tab: the parent can exit while the work it started is still burning cores,
 * and that work is what the slot is for.
 */
function isAlive(pid: number, live: Map<number, SampledProcess>, procs: SampledProcess[]): boolean {
  if (live.has(pid)) return true
  return procs.some((p) => ancestorOf(pid, p, live))
}

/**
 * 451 r2 (review FAIL r1): which process each grant's run is, and what it holds — EXCLUSIVELY. Before, every grant
 * searched the listing on its own: two grants in one pane bound the same vitest, and its RSS cancelled both
 * reservations (one 2 GB run made room for two more). Now:
 *  - grants that already have a live process claim it, with its whole tree, in grant order;
 *  - a grant without one adopts the TOPMOST heavy process of its pane that no other grant's tree holds, and never one
 *    that holds a claimed process below it (that would be the same run twice); a grant whose run has not started
 *    adopts nothing and keeps its full reservation;
 *  - each process's RSS goes to the nearest grant root above it (or itself), so overlapping trees count once.
 */
function ownRuns(grants: HeavyTicket[], procs: SampledProcess[], live: Map<number, SampledProcess>): { pidOf: Map<string, number>; rssOf: Map<string, number>; howOf: Map<string, 'name' | 'tree'>; treeOf: Map<string, Pick<HeavyTicket, 'members' | 'groups'>> } {
  const children = new Map<number, number[]>()
  for (const p of procs) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p.pid])
  const byGroup = new Map<number, number[]>()
  for (const p of procs) if (typeof p.pgid === 'number' && p.pgid > 1) byGroup.set(p.pgid, [...(byGroup.get(p.pgid) ?? []), p.pid])
  const claimed = new Set<number>()
  const claim = (pid: number) => {
    const stack = [pid]
    while (stack.length) {
      const cur = stack.pop()!
      if (claimed.has(cur)) continue
      claimed.add(cur)
      stack.push(...(children.get(cur) ?? []))
    }
  }
  const pidOf = new Map<string, number>()
  const rootOf = new Map<number, string>()
  const own = (t: HeavyTicket, pid: number) => { pidOf.set(t.id, pid); if (!rootOf.has(pid)) rootOf.set(pid, t.id); claim(pid) }
  // 642: a grant whose root is gone lives on in any member still running (a reparented child, its process group).
  const kept = new Map<string, number[]>()
  for (const t of grants) {
    const members = t.kind === 'release' ? [] : liveMembers(t, live, byGroup)
    kept.set(t.id, members)
    if (t.pid !== null && isAlive(t.pid, live, procs)) own(t, t.pid)
    else if (members.length) {
      // The run's topmost survivor stands for it (heavy.status shows it as the ticket's pid).
      const set = new Set(members)
      own(t, members.find((pid) => !set.has(live.get(pid)!.ppid)) ?? members[0])
    }
    for (const pid of members) { if (!rootOf.has(pid)) rootOf.set(pid, t.id); claim(pid) }
  }
  const howOf = new Map<string, 'name' | 'tree'>()
  const wrappers = new Map<string, number>()
  // 541 r2 (Sonnet R1): heavy tickets adopt first, background last, so a background ticket asked for before the pane's
  // vitest never takes that run away from the vitest ticket that came after it.
  for (const t of [...grants.filter((g) => g.kind !== 'background'), ...grants.filter((g) => g.kind === 'background')]) {
    // 509: a grant bound by tree whose run's root has exited may take the pane's next run (a gate's next step).
    if (t.pid !== null && !(t.adoptedBy === 'tree' && !pidOf.has(t.id))) continue
    // 642: a container ticket is an e2e or compose RUN (build, up, tests, down): it takes the run, not one of its steps.
    const run = t.kind === 'test' || t.kind === 'release' || t.kind === 'render' || t.kind === 'background' || t.kind === 'container' ? adoptRun(t, procs, live, claimed, children) : null
    const byName = run === null ? adoptPid(t, procs, live, claimed) : null
    const pid = run ?? byName ?? adoptRun(t, procs, live, claimed, children)
    if (pid !== null) {
      own(t, pid); howOf.set(t.id, byName !== null ? 'name' : 'tree')
      // 642: a container ticket pays for the whole agent command its process runs in (14 Nov: container-352, taken
      // for a matrix already running, adopted a short-lived child and lapsed after 82 s while the matrix went on).
      const wrapper = t.kind === 'container' ? runWrapper(t, pid, live, claimed) : null
      if (wrapper !== null) { wrappers.set(t.id, wrapper); claim(wrapper) }
    }
  }
  // 669c C4: a run started DETACHED (`nohup … &`, `setsid`: outside every pane's tree once its launcher returns) is
  // adopted only when that cannot be a guess: exactly ONE grant of its kind still has no run, and ONE unowned run of
  // that kind started after that grant (its topmost unowned process), held by no other grant. Otherwise the ownership
  // warning stands and the holder binds it (heavy.bind).
  // r2 (the agent's review of 38dee519): every grant without a LIVE run waits (a launcher that exited leaves its ticket waiting
  // for the detached renderer it started, ToneHill's own case), and every kind that could claim a root competes for it.
  const waiting = grants.filter((g) => !pidOf.has(g.id) && DETACHED_KINDS.has(g.kind))
  const rootsOf = new Map(waiting.map((t) => [t.id, detachedRoots(t, procs, live, claimed)]))
  for (const t of waiting) {
    const roots = rootsOf.get(t.id)!
    if (roots.length !== 1) continue
    // r3: a root another waiting grant's root sits above or below (a Remotion parent and its Chrome child) is contested too.
    const below = (a: number, b: number) => { const pb = live.get(b); return pb !== undefined && ancestorOf(a, pb, live) }
    const overlaps = (a: number, b: number) => a === b || below(a, b) || below(b, a)
    if (waiting.some((o) => o !== t && rootsOf.get(o.id)!.some((r) => overlaps(r, roots[0])))) continue
    own(t, roots[0]); howOf.set(t.id, 'tree')
  }
  const rssOf = new Map<string, number>()
  for (const p of procs) {
    const owner = nearestRoot(p, rootOf, live)
    if (owner) rssOf.set(owner, (rssOf.get(owner) ?? 0) + (p.rss ?? 0))
  }
  const treeOf = new Map<string, Pick<HeavyTicket, 'members' | 'groups'>>()
  for (const t of grants) {
    const root = pidOf.get(t.id)
    if (root === undefined || t.kind === 'release') continue
    const wrapper = wrappers.get(t.id)
    treeOf.set(t.id, treeOfRun([root, ...(wrapper !== undefined ? [wrapper] : []), ...(kept.get(t.id) ?? [])], t.groups ?? [], live, children, byGroup))
  }
  return { pidOf, rssOf, howOf, treeOf }
}

/**
 * 642: the agent's command a container ticket's adopted process runs in: walking up its pane's ancestry, the topmost
 * process below the agent (or the pane's idle shell) that no other grant holds, when that is a shell running a command
 * or a script (`zsh -c …` of a Bash tool call, `bash run_r1.sh`). Its start time does not matter: the ticket was asked
 * for that run from inside it. Never an MCP server or anything that is not a shell run. Null when there is none.
 */
function runWrapper(t: HeavyTicket, pid: number, live: Map<number, SampledProcess>, claimed: Set<number>): number | null {
  const paneId = t.owner.paneId
  if (!paneId) return null
  let cur = live.get(pid)
  let top: SampledProcess | null = null
  for (let hops = 0; hops < 16 && cur; hops++) {
    const parent = live.get(cur.ppid)
    if (!parent || parent.owner?.paneId !== paneId || parent.cls === 'agent' || isIdleShell(parent.command) || claimed.has(parent.pid)) break
    top = parent
    cur = parent
  }
  return top && isShellRun(top.command) ? top.pid : null
}

/** A shell executing something: a `-c` string or a script (`isIdleShell`'s complement among shells). */
function isShellRun(command: string): boolean {
  const exe = (command.trim().split(/\s+/)[0] ?? '').replace(/^.*[\\/]/, '')
  return SHELL_EXECUTABLE.test(exe) && !/^-?login$/.test(exe) && !isIdleShell(command)
}

/** 642: the members of a ticket's run still alive in this sample (same pid AND same start), group members included. */
function liveMembers(t: HeavyTicket, live: Map<number, SampledProcess>, byGroup: Map<number, number[]>): number[] {
  const out: number[] = []
  const seen = new Set<number>()
  const add = (pid: number) => { if (!seen.has(pid)) { seen.add(pid); out.push(pid) } }
  for (const m of t.members ?? []) {
    const p = live.get(m.pid)
    if (p && sameProcess(m, p)) add(m.pid)
  }
  for (const g of t.groups ?? []) for (const pid of byGroup.get(g) ?? []) add(pid)
  return out
}

const sameProcess = (m: TreeMember, p: SampledProcess): boolean =>
  m.startedAt === undefined || p.startedAt === undefined || Math.abs(m.startedAt - p.startedAt) <= MEMBER_START_SLACK_MS

/**
 * 642: everything the run is now: each root and its descendants, plus every live process of a group a member leads
 * (and of the groups remembered from before, while they still have a process). Newest sample wins; capped.
 */
function treeOfRun(roots: number[], groups: number[], live: Map<number, SampledProcess>, children: Map<number, number[]>, byGroup: Map<number, number[]>): Pick<HeavyTicket, 'members' | 'groups'> {
  const pids = new Set<number>()
  const stack = [...roots, ...groups.flatMap((g) => byGroup.get(g) ?? [])]
  while (stack.length && pids.size < MEMBERS_KEPT) {
    const pid = stack.pop()!
    if (pids.has(pid) || !live.has(pid)) continue
    pids.add(pid)
    stack.push(...(children.get(pid) ?? []))
    const p = live.get(pid)!
    // A member that leads its own process group brings the group: `docker compose` children and anything the run
    // started in the background stay in it after their parent exits.
    if (p.pgid === pid) stack.push(...(byGroup.get(pid) ?? []))
  }
  const members: TreeMember[] = [...pids].map((pid) => {
    const p = live.get(pid)!
    return p.startedAt !== undefined ? { pid, startedAt: p.startedAt } : { pid }
  })
  const led = new Set<number>()
  for (const g of groups) if (byGroup.has(g)) led.add(g)
  for (const pid of pids) if (live.get(pid)!.pgid === pid) led.add(pid)
  return { members, groups: [...led] }
}

function nearestRoot(p: SampledProcess, rootOf: Map<number, string>, live: Map<number, SampledProcess>): string | null {
  let cur: SampledProcess | undefined = p
  for (let hops = 0; hops < 32 && cur; hops++) {
    const own = rootOf.get(cur.pid) ?? rootOf.get(cur.ppid)
    if (own) return own
    if (cur.ppid <= 1) return null
    cur = live.get(cur.ppid)
  }
  return null
}

/**
 * A command is running in the pane (451 r3, review FAIL r2). The pane's ROOT process (its parent is outside the pane:
 * the registered shell PID) runs one when it is not an idle shell: `exec cmd` replaces the shell at that PID, and a
 * shell with `-c` is executing a string. A process BELOW the root runs one when it is in its terminal's foreground
 * group (`pgid === tpgid`): an idle interactive shell keeps background helpers (powerlevel10k's gitstatusd) that must
 * not hold a finished build's barrier. With no job information (`pgid`/`tpgid` unread) any child counts, as before.
 */
function paneRunsCommand(paneId: string, procs: SampledProcess[], live: Map<number, SampledProcess>): boolean {
  return procs.some((p) => {
    if (p.owner?.paneId !== paneId) return false
    const root = live.get(p.ppid)?.owner?.paneId !== paneId
    if (root) return !isIdleShell(p.command) || (jobKnown(p) && p.tpgid !== p.pgid)
    return jobKnown(p) ? p.pgid === p.tpgid : true
  })
}

const jobKnown = (p: SampledProcess): p is SampledProcess & { pgid: number; tpgid: number } =>
  typeof p.pgid === 'number' && typeof p.tpgid === 'number' && p.pgid > 0 && p.tpgid > 0

const SHELL_EXECUTABLE = /^-?(zsh|bash|sh|dash|fish|ksh|tcsh|csh|login)$/

/**
 * A shell at its prompt: a shell executable (a login shell is "-zsh") with options only (`-l`, `-f`, `-il`), not
 * running a `-c` string. 642: nor a script — `bash e2e_run.sh` and `zsh apply.sh --from 2` are runs (14 Nov: heavy.bind
 * refused BirdBite's `bash` e2e root as "an agent or idle shell", so the run went on without a slot).
 */
export function isIdleShell(command: string): boolean {
  const words = command.trim().split(/\s+/)
  const exe = (words[0] ?? '').replace(/^.*[\\/]/, '')
  if (!SHELL_EXECUTABLE.test(exe)) return false
  const args = words.slice(1)
  // `login -fpl <user>` is the terminal's login wrapper: its operand is a user name, never a script.
  if (/^-?login$/.test(exe)) return !args.includes('-c')
  return args.every((w) => w.startsWith('-') && !/^-[a-z]*c[a-z]*$/i.test(w))
}

function ancestorOf(pid: number, proc: SampledProcess, live: Map<number, SampledProcess>): boolean {
  let cur: SampledProcess | undefined = proc
  for (let hops = 0; hops < 16 && cur && cur.ppid > 1; hops++) {
    if (cur.ppid === pid) return true
    cur = live.get(cur.ppid)
  }
  return false
}

/**
 * Adoption: a grant with no pid takes the unclaimed heavy process running in
 * the pane that asked for the slot. This is how a slot covers an agent that
 * typed `npx vitest` into its own shell after being granted one — the helper
 * never told us a pid, but the governor's sample can see it.
 */
function adoptPid(t: HeavyTicket, procs: SampledProcess[], live: Map<number, SampledProcess>, claimed: Set<number>): number | null {
  if (!t.owner.paneId) return null
  const holds = [...claimed].map((pid) => live.get(pid)).filter((p): p is SampledProcess => !!p)
  const free = procs.filter((p) => p.owner?.paneId === t.owner.paneId && isHeavy(p) && matchesKind(t.kind, p) && startedForTicket(t, p)
    && !isWorkspacePlumbing(p.command) && !claimed.has(p.pid) && !holds.some((c) => ancestorOf(p.pid, c, live)))
  // The run itself, not one of its workers: the candidate with no other candidate above it.
  const top = free.find((p) => !free.some((q) => q !== p && ancestorOf(q.pid, p, live)))
  return top?.pid ?? null
}

/** 669c C4: kinds whose run is told by its processes alone (a render's Chromium/ffmpeg/remotion, a browser rig's
 *  automation Chromium), so a detached one can be adopted. */
const DETACHED_KINDS: ReadonlySet<HeavyKind> = new Set(['render', 'browser', 'simulator'])

/** 669c C4 r2: what a process RUNS, by its executable, or by the script an interpreter runs (`node …/.bin/remotion …`):
 *  never a word anywhere in its arguments (`find /Volumes/Media -name ffmpeg` is a find). */
function invocationOf(command: string): string {
  const argv = command.trim().split(/\s+/)
  const exe = (argv[0] ?? '').replace(/^.*[\\/]/, '').toLowerCase()
  if (/^(node|nodejs|bun|deno|npx|tsx|ts-node)$/.test(exe)) return ((argv.find((a, i) => i > 0 && !a.startsWith('-')) ?? '').replace(/^.*[\\/]/, '')).toLowerCase()
  return exe
}

/** 669c C4 r2: a process that IS work of the kind (the strict match automatic adoption and an explicit simulator bind use):
 *  a render's automation Chromium, ffmpeg or remotion; a browser rig's automation Chromium; a simulator's DEVICE
 *  (launchd_sim and kin), never the CoreSimulatorService they share. Never a test harness by name, never plumbing. */
function qualifiesFor(kind: HeavyKind, p: SampledProcess): boolean {
  if (isWorkspacePlumbing(p.command)) return false
  if (kind === 'render') return (p.cls === 'chromium' && isHeavy(p)) || /^(ffmpeg|ffprobe|remotion)$/.test(invocationOf(p.command))
  if (kind === 'browser') return p.cls === 'chromium' && isHeavy(p)
  // r3: by what RUNS (its executable), never a name in the arguments (`find … -name launchd_sim`).
  if (kind === 'simulator') return SIMULATOR_EXECUTABLE.test(invocationOf(p.command)) || /\/Simulator\.app\/Contents\/MacOS\/Simulator(\s|$)/.test(p.command)
  return false
}

/** 669c C4: a simulator DEVICE's own processes (what a boot starts), not the long-lived CoreSimulatorService daemon. */
const SIMULATOR_EXECUTABLE = /^(launchd_sim|qemu-system-[\w-]+|emulator64[\w-]*)$/i

/** 669c C4 r2: started after the GRANT (less the slack): automatic adoption never takes a run that was already going while
 *  the ticket queued (an unrelated render started minutes before it was granted). */
const startedSinceGrant = (t: HeavyTicket, p: SampledProcess): boolean =>
  p.startedAt !== undefined && p.startedAt >= (t.grantedAt ?? t.requestedAt) - ADOPT_SLACK_MS

/** 669c C4 r2: the distinct topmost QUALIFYING unowned processes of the ticket's kind started since its grant, held by no
 *  grant: the walk up goes only through qualifying processes, so a shared supervisor, `caffeinate` or CoreSimulatorService
 *  above two runs never becomes one root for both. */
function detachedRoots(t: HeavyTicket, procs: SampledProcess[], live: Map<number, SampledProcess>, claimed: Set<number>): number[] {
  const fits = (p: SampledProcess) => !p.owner && !claimed.has(p.pid) && qualifiesFor(t.kind, p) && startedSinceGrant(t, p)
  const roots = new Set<number>()
  for (const p of procs) {
    if (!fits(p)) continue
    let top = p
    for (let hops = 0; hops < 16; hops++) {
      const up = live.get(top.ppid)
      if (!up || up.pid <= 1 || !fits(up)) break
      top = up
    }
    roots.add(top.pid)
  }
  return [...roots]
}

/** 669c C4 r3: any process of the ticket's kind started since its grant, anywhere on the machine (the agent's rule). */
function kindRunAlive(t: HeavyTicket, procs: SampledProcess[]): boolean {
  return DETACHED_KINDS.has(t.kind) && procs.some((p) => qualifiesFor(t.kind, p) && startedSinceGrant(t, p))
}

/** 669c C4 r2: an unowned qualifying run of this kind started since the grant: the ownership warning and its bind window. */
export function unownedRunOf(t: HeavyTicket, procs: SampledProcess[]): boolean {
  return DETACHED_KINDS.has(t.kind) && procs.some((p) => !p.owner && qualifiesFor(t.kind, p) && startedSinceGrant(t, p))
}

/** 509: `ps` etime is whole seconds and the ask races the command it is for by a moment: this much earlier still counts. */
export const ADOPT_SLACK_MS = 30_000

/** 509: started after the ticket was asked for (less the slack). An agent's MCP servers (a Playwright MCP matches
 *  `playwright` by name) and anything else the pane ran before are never a ticket's run. Unknown start: as before. */
function startedForTicket(t: HeavyTicket, p: SampledProcess): boolean {
  return p.startedAt === undefined || p.startedAt >= t.requestedAt - ADOPT_SLACK_MS
}

/** 509: a process that does work a heavy slot is for: a test, typecheck, browser, Electron, VM or node process, or a
 *  harness command. `sleep`, `tail -f`, a shell at its prompt or the agent itself are not. */
function doesWork(p: SampledProcess): boolean {
  if (isWorkspacePlumbing(p.command)) return false
  return (p.cls !== 'agent' && p.cls !== 'other') || HARNESS_COMMAND.test(p.command) || CONTAINER_COMMAND.test(p.command)
}

/** 669c C4: Workspace's own helpers under an agent: the wake-hook poll (`hook-toast.js`), Workspace's MCP server and
 *  Claude's `caffeinate`. They are never a ticket's run. The hook poll exits and restarts with every poll, so a render ticket
 *  that adopted it (its run detached, outside the pane's tree) was taken back mid-render "no live process observed for
 *  60 s" (ToneHill's render-23/32/40, 20 Nov; reproduced as render-123). */
const WORKSPACE_PLUMBING = /(^|[\\/\s])hook-toast\.js\b|[\\/]dist[\\/]mcp-server[\\/]server\.js\b|(^|[\\/])caffeinate(\s|$)/
export const isWorkspacePlumbing = (command: string): boolean => WORKSPACE_PLUMBING.test(command)

/** 642: a container client at work (`docker compose build|up`, `docker build`, `podman`): its cost is in Docker's VM. */
const CONTAINER_COMMAND = /(^|\/|\s)(docker(-compose)?|podman|nerdctl)(\s|$)/i

/**
 * 509 item 2 (26 Oct): adoption by NAME left a run whose processes do not match its ticket's kind with nothing holding
 * its slot (a `python run-gate.py` gate under a vitest ticket while it typechecks or between two vitest runs; a plain
 * Electron rig under a browser ticket), so it was reclaimed live and others started on top of it. When no process
 * matches by name, the grant adopts its pane's RUN: the topmost process of its pane that started after the ask, is not
 * the agent or a shell at its prompt, and has a process doing work in its tree (itself or below), never inside or above
 * another grant's run. That root (the agent's `zsh -c` for a Bash tool call) holds the slot while anything under it lives.
 *
 * 541 r2 (Opus R1, Lena ruling 1): a BACKGROUND ticket is for a low-CPU job (a python watcher, a node script), which
 * `doesWork` does not recognise, so nothing held it and it was reclaimed at the 120 s grace while running. A background
 * ticket adopts the pane's topmost post-ask process whose tree holds NO heavy process (no vitest, tsc, automation
 * chromium or harness command): that tree belongs to a heavy ticket (which adopts first, `ownRuns`), never to this one.
 */
function adoptRun(t: HeavyTicket, procs: SampledProcess[], live: Map<number, SampledProcess>, claimed: Set<number>, children: Map<number, number[]>): number | null {
  if (!t.owner.paneId) return null
  const working = new Set<number>()
  const treeHas = (pid: number, test: (p: SampledProcess) => boolean): boolean => {
    const stack = [pid]
    for (let n = 0; stack.length && n < 4096; n++) {
      const cur = stack.pop()!
      const p = live.get(cur)
      if (p && test(p)) return true
      stack.push(...(children.get(cur) ?? []))
    }
    return false
  }
  const works = (pid: number): boolean => t.kind === 'background' ? !treeHas(pid, isHeavy) : treeHas(pid, doesWork)
  const holds = [...claimed].map((pid) => live.get(pid)).filter((p): p is SampledProcess => !!p)
  const free = procs.filter((p) => p.owner?.paneId === t.owner.paneId && p.cls !== 'agent' && !isIdleShell(p.command)
    && !isWorkspacePlumbing(p.command) && p.startedAt !== undefined && startedForTicket(t, p)
    && !claimed.has(p.pid) && !holds.some((c) => ancestorOf(p.pid, c, live)))
  for (const p of free) if (works(p.pid)) working.add(p.pid)
  const top = free.find((p) => working.has(p.pid) && !free.some((q) => q !== p && working.has(q.pid) && ancestorOf(q.pid, p, live)))
  return top?.pid ?? null
}

function matchesKind(kind: HeavyKind, p: SampledProcess): boolean {
  if (kind === 'background') return false
  if (kind === 'vitest') return p.cls === 'vitest'
  if (kind === 'tsc') return p.cls === 'tsc'
  if (kind === 'render' || kind === 'browser') return p.cls === 'chromium' || HARNESS_COMMAND.test(p.command)
  if (kind === 'test') return p.cls !== 'tsc'
  // 451 s1: a simulator is not a process the sample can tell apart yet (that is s2, item D). It adopts nothing and
  // its ticket is reclaimed after two samples; the memory it holds is in the measured headroom from then on.
  if (kind === 'simulator') return false
  return true
}

/** Explicit detached binding is stricter than fallback name adoption. */
export function detachedBindingProblem(state: HeavySlotsState, ticket: HeavyTicket, pid: number, procs: SampledProcess[]): string | null {
  const live = liveSet(procs)
  const root = live.get(pid)
  if (!root) return 'pid not observed in the latest process sample; wait for the governor sample'
  // 669c C4 r3: Workspace's own helpers (the hook poll, its MCP server, caffeinate) are never a run.
  if (isWorkspacePlumbing(root.command)) return "that is one of Workspace's own helper processes, not your run"
  // A root that is gone (a launcher that exited) is replaced by the running job its holder names. Naming an ANCESTOR of a
  // live root is the same run named by its holder only when that ancestor holds no other run of the kind (never a
  // supervisor hosting a second render). Any other root is refused.
  const current = ticket.pid !== null ? live.get(ticket.pid) : undefined
  const sameRunAbove = current !== undefined && ancestorOf(pid, current, live)
    && !procs.some((p) => p.pid !== current.pid && ancestorOf(pid, p, live) && qualifiesFor(ticket.kind, p) && !ancestorOf(current.pid, p, live))
  if (ticket.pid !== null && ticket.pid !== pid && current !== undefined && !sameRunAbove) return 'ticket already binds one root; release it before binding a different run'
  if (root.cls === 'agent' || isIdleShell(root.command)) return 'cannot bind an agent or idle shell'
  // 541 r2 (Opus S1, Sonnet S1/S2): a detached run has no pane owner, so the only proof it is this ticket's run is that
  // it started after the ask. An older run (another lane's, Workspace itself, a system daemon) is never bound; a root
  // whose start the sample did not read is refused rather than guessed.
  if (root.startedAt === undefined) return 'process start time not in the latest sample; wait for the next governor sample'
  // r3 (Opus S3): against the GRANT, not the ask: a run started while the ticket queued was started without a slot,
  // and binding it would launder it. Adoption keeps `startedForTicket` (the ask): the pane's own run.
  if (root.startedAt < (ticket.grantedAt ?? ticket.requestedAt) - ADOPT_SLACK_MS) return 'process started before this ticket was granted; bind only the run you launched after the grant'
  const tree = procs.filter(p => p.pid === pid || ancestorOf(pid, p, live))
  if (tree.some(p => p.owner && p.owner.paneId !== ticket.owner.paneId)) return 'process belongs to another pane'
  if (state.granted.some(t => t.id !== ticket.id && t.pid !== null &&
    (tree.some(p => p.pid === t.pid || t.members?.some((m) => m.pid === p.pid)) || ancestorOf(t.pid, root, live)))) return 'process tree already covered by another ticket'
  const matches = (p: SampledProcess): boolean => {
    switch (ticket.kind) {
      case 'render': return (p.cls === 'chromium' && isHeavy(p)) || /\b(ffmpeg|remotion)\b/i.test(p.command)
      // 541 r2 (Sonnet S2, Lena ruling 3): automation chromium only; the Electron class is Workspace itself.
      case 'browser': return p.cls === 'chromium' && isHeavy(p)
      case 'vitest': return p.cls === 'vitest'
      case 'test': return p.cls === 'vitest' || /\b(jest|pytest|playwright\s+test|node\s+--test)\b/i.test(p.command)
      case 'tsc': return p.cls === 'tsc'
      case 'build': return /\b(electron-builder|electron-vite|vite\s+build|tsc|webpack|rollup)\b/i.test(p.command)
      case 'release': return isRelease(p.command)
      // 642: a container run's host side is its client (`docker compose …`) and the steps around it; the containers
      // themselves live in Docker's VM. 14 Nov: a python holder over `run_r1.sh` was refused "does not match container".
      case 'container': return p.cls === 'vm' || CONTAINER_COMMAND.test(p.command) || groupKindOf(p) === 'Docker' || doesWork(p)
      // 669c C4: a booted device's processes are CoreSimulatorService's (launchd_sim and its apps), never the pane's.
      // r2: the ROOT must itself be a device (`qualifiesFor`), never a CoreSimulatorService its devices share.
      case 'simulator': return p.pid === root.pid && (p.cls === 'vm' || qualifiesFor('simulator', p))
      case 'background': return !tree.some(isHeavy)
      case 'other': return isHeavy(p)
    }
  }
  return tree.some(matches) ? null : `process tree does not match ticket kind ${ticket.kind}`
}

export function isHeavy(p: SampledProcess): boolean {
  if (isRelease(p.command)) return false
  if (p.cls === 'chromium') return AUTOMATION_CHROMIUM.test(p.command)
  return HEAVY_CLASS.has(p.cls) || HARNESS_COMMAND.test(p.command)
}

/** A release build: exempt from the budget and from the violation report alike. */
export function isRelease(command: string): boolean {
  return RELEASE_COMMAND.test(command) || CANDIDATE_PATH.test(command)
}

/**
 * Every heavy process that no slot is paying for, named with its pane (BRIEF
 * item 2). This is the honest half of the promise: an agent that shells out
 * directly passes through no admission point at all, so it cannot be budgeted
 * — but it is REPORTED within one sample rather than being silent.
 *
 * Not a violation: anything under a granted ticket's process tree (workers and
 * helpers), and anything running inside a release-candidate tree (the same
 * exemption `admit()` makes — the release build is the point of the fleet).
 */
export function findViolations(state: HeavySlotsState, procs: SampledProcess[], now: number): SlotViolation[] {
  const live = liveSet(procs)
  const covered = coveredPids(state)
  const heavy = procs.filter(isHeavy)
  const heavyPids = new Set(heavy.map((p) => p.pid))
  const out: SlotViolation[] = []
  const isCovered = (p: SampledProcess): boolean => coveredBy(covered, p, live)
  for (const p of heavy) {
    if (isCovered(p)) continue
    // 541 r2 (Sonnet A1): the wrapper of a covered run (`zsh -c npx vitest run` above the vitest a ticket binds by
    // name) is that run, not a second one: covered while every heavy process under it is.
    const below = heavy.filter((q) => ancestorOf(p.pid, q, live))
    if (below.length && below.every(isCovered)) continue
    // One run, one line. A single `npm test` is a shell, an npm, a vitest and a
    // worker per file — five heavy processes in the live probe, all one thing.
    // Report the topmost heavy process and let its tree hang off it.
    if (hasHeavyAncestor(p, heavyPids, live)) continue
    out.push({ pid: p.pid, cls: p.cls, command: p.command, owner: p.owner, at: now })
  }
  return out
}

/** 642: the processes the heavy grants pay for: each grant's pid and every member of its run (background excluded). */
function coveredPids(state: Pick<HeavySlotsState, 'granted'>): Set<number> {
  const out = new Set<number>()
  for (const t of state.granted) {
    if (t.kind === 'background' || t.pid === null) continue
    out.add(t.pid)
    for (const m of t.members ?? []) out.add(m.pid)
  }
  return out
}

/** Covered when it, or an ancestor within 16 hops, is a covered process. */
function coveredBy(covered: Set<number>, p: SampledProcess, live: Map<number, SampledProcess>): boolean {
  let cur: SampledProcess | undefined = p
  for (let hops = 0; hops < 17 && cur; hops++) {
    if (covered.has(cur.pid)) return true
    if (cur.ppid <= 1) return false
    if (covered.has(cur.ppid)) return true
    cur = live.get(cur.ppid)
  }
  return false
}

function hasHeavyAncestor(p: SampledProcess, heavyPids: Set<number>, live: Map<number, SampledProcess>): boolean {
  let cur: SampledProcess | undefined = live.get(p.ppid)
  for (let hops = 0; hops < 16 && cur; hops++) {
    if (heavyPids.has(cur.pid)) return true
    if (cur.ppid <= 1) return false
    cur = live.get(cur.ppid)
  }
  return false
}

/** "2/3 slots · 1 waiting · vitest (host-budget), tsc (card-sizing) · 4.1 GB headroom free" */
export function describeSlots(state: HeavySlotsState, now?: number): string {
  const head = `${state.granted.filter(t => t.kind !== 'background').length}/${state.budget} slots${state.granted.some(t => t.kind === 'background') ? ' · 1 background' : ''}`
  const waiting = state.queue.length ? ` · ${state.queue.length} waiting` : ''
  const running = state.granted.length
    ? ` · ${state.granted.map((t) => `${t.kind} (${t.owner.role})`).join(', ')}`
    : ''
  const free = memoryFree(state)
  const memory = free === null ? '' : heavyGateClosed(state.memory!) ? ' · memory red' : ` · ${gbText(Math.max(0, free))} headroom free`
  // 642: every signal holding grants, the floors first (critical pressure is a floor too: said once).
  const holding = [state.blocked, ...heavyHolds(state, now).filter((h) => !(state.blocked && h.signal === 'pressure-critical')).map((h) => h.detail)].filter(Boolean)
  const blocked = holding.length ? ` · holding: ${holding.join('; ')}` : ''
  const pressure = state.memory?.memoryBrake
    ? ' · Memory pressure brake: new heavy jobs wait for two samples of normal pressure or healthy available RAM'
    : state.memory?.memPressure === 'warn' ? ' · memory pressure warn' : ''
  return `${head}${waiting}${running}${memory}${pressure}${blocked}`
}

/** What a queued caller is told, in the words the brief asks for: queued for the heavy slot, never "failed". */
export function describeWait(result: Pick<Extract<AcquireResult, { granted: false }>, 'position' | 'reason'> & { etaMs?: number | null }): string {
  const ahead = result.position - 1
  return `queued for the heavy slot: ${ahead} ahead, ${etaText(result.etaMs ?? null)} (${result.reason}). This is not a failure: the run starts by itself when memory and a slot allow.`
}

export function etaText(etaMs: number | null): string {
  if (etaMs === null) return 'start time unknown'
  if (etaMs < 60_000) return 'starting within a minute'
  return `expected to start in ~${Math.round(etaMs / 60_000)} min`
}

export type TicketStatus =
  | { state: 'granted'; ticket: HeavyTicket }
  | { state: 'queued'; ticket: HeavyTicket; position: number; etaMs: number | null; reason: string }

/** Where a ticket is now; null once it was released or reclaimed. */
export function ticketStatus(state: HeavySlotsState, ticketId: string, now: number): TicketStatus | null {
  const granted = state.granted.find((t) => t.id === ticketId)
  if (granted) return { state: 'granted', ticket: granted }
  const at = state.queue.findIndex((t) => t.id === ticketId)
  if (at < 0) return null
  const held = state.queue[at].destinationHeld ?? state.queue[at].awaitingOwner?.reason
  if (held) return { state: 'queued', ticket: state.queue[at], position: at + 1, etaMs: null, reason: held }
  return { state: 'queued', ticket: state.queue[at], position: at + 1, etaMs: estimateStart(state, ticketId, now), reason: queueReason(state, at + 1, now) }
}

/** A run of this kind is expected to take: the caller's estimate, the median of the last measured runs, a default. */
function typicalMs(state: HeavySlotsState, t: HeavyTicket): number {
  if (t.estimateMs && t.estimateMs > 0) return t.estimateMs
  const seen = state.lifetimes[t.kind] ?? []
  if (seen.length < LIFETIMES_TRUSTED) return KIND_TYPICAL_MS[t.kind]
  const sorted = [...seen].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

/**
 * When the queued ticket should start, ms from now: the running grants end in order of their expected end, each
 * giving back its slot and its memory, and the queue ahead takes them in turn. Null when it cannot be said: a
 * barrier (release build, floor, the memory gate) or memory held OUTSIDE the slots, which no ticket ending will free.
 */
export function estimateStart(state: HeavySlotsState, ticketId: string, now: number): number | null {
  if (suspendedBecause(state, now)) return null
  // Shared memory plus independent CPU pools make a single-pool ETA misleading.
  if ([...state.granted, ...state.queue].some(t => t.kind === 'background')) return null
  const running = state.granted
    .filter((t) => t.kind !== 'release')
    .map((t) => ({ end: Math.max(now, (t.grantedAt ?? now) + typicalMs(state, t)), memory: Math.max(t.memory, t.rss) }))
  let slots = state.budget - running.length
  let free = memoryFree(state) ?? Number.POSITIVE_INFINITY
  let clock = now
  for (const q of state.queue) {
    if (q.destinationHeld || q.awaitingOwner) { if (q.id === ticketId) return null; continue } // 528 r1: waits on its drive (678: or its owner), not the queue
    for (;;) {
      if (slots > 0 && free >= q.memory) {
        slots--
        free -= q.memory
        running.push({ end: clock + typicalMs(state, q), memory: q.memory })
        break
      }
      if (!running.length) return null
      running.sort((a, b) => a.end - b.end)
      const ended = running.shift()!
      clock = Math.max(clock, ended.end)
      slots++
      free += ended.memory
    }
    if (q.id === ticketId) return clock - now
  }
  return null
}

/**
 * What a spawn's command costs the budget (ruling A: `admit()` queues, it never refuses). Null: not heavy. A
 * command run inside a release-candidate tree is the release itself (never queued). The commands are the ones the
 * governor refused before 451 (`HARNESS_COMMAND`); classifying simulators and compose stacks is s2.
 */
export function spawnKind(command: string | null | undefined, inCandidateTree: boolean): HeavyKind | null {
  if (!command || !HARNESS_COMMAND.test(command)) return null
  if (inCandidateTree) return 'release'
  if (/\bvitest\b/i.test(command)) return 'vitest'
  if (/\btsc\b/.test(command)) return 'tsc'
  if (RELEASE_COMMAND.test(command) || /\belectron-vite\b/.test(command)) return 'build'
  if (/\btyping-harness\b/.test(command)) return 'browser'
  return 'test'
}

const mb = (n: number) => Math.round(n / 1024 ** 2)
const gb = (n: number) => Math.round(n / 1024 ** 3)
/** "6 GB", "1.5 GB", "0.3 GB": one decimal under 10 GB, whole above. */
export const gbText = (n: number): string => `${n >= 10 * GB ? Math.round(n / GB) : Math.round((n / GB) * 10) / 10} GB`

// ── 546: who is using the CPU without a slot ───────────────────────────────

/** What an untracked row is, in the words the Health row and `heavy_status` use. */
export type UntrackedKind = 'test' | 'typecheck' | 'browser rig' | 'build' | 'Docker' | 'VM' | 'simulator'

export interface UntrackedHeavy {
  pid: number
  kind: UntrackedKind
  /** The pane the process descends from; project is its tab's project when known. Null: outside any pane. */
  owner: { paneId: string; tabId: string; title: string; project: string | null } | null
  /** Percent of one core (ps), summed over a Docker / VM / simulator group. */
  cpu: number
  rssMb: number
  ageSec: number
  /** Seconds it has been at or above `UNTRACKED_HEALTH_MIN_CPU` without a sample below it; 0 when below now (`markBusy`). */
  busySec: number
  /** The program's name only, e.g. "node vitest", "Docker": never the command line (arguments can carry a token). */
  program: string
}

/** Docker Desktop's own processes (its VM is `com.docker.virtualization`, which `classifyCommand` calls `vm`). */
const DOCKER_PROCESS = /com\.docker\.|Docker Desktop|Docker\.app|docker-?(compose|desktop)\b|\bdockerd\b|vpnkit/i
/** iOS / Android simulators and their daemons. */
const SIMULATOR_PROCESS = /CoreSimulator|Simulator\.app|launchd_sim|simdiskimaged|\bqemu-system|\/emulator\/|\bemulator64/i

/** Docker / VM / simulator processes are labelled as such; `null` when it is neither. */
export function groupKindOf(p: Pick<SampledProcess, 'cls' | 'command'>): 'Docker' | 'VM' | 'simulator' | null {
  if (DOCKER_PROCESS.test(p.command)) return 'Docker'
  if (SIMULATOR_PROCESS.test(p.command)) return 'simulator'
  if (p.cls === 'vm') return 'VM'
  return null
}

const KNOWN_TOOL = /\b(vitest|jest|mocha|playwright|pytest|tsc|electron-vite|electron-builder|vite|webpack|next|eslint|docker|ffmpeg|remotion|cargo|go)\b/i

/** The executable's name, plus the known tool it runs when there is one; no arguments, no paths. */
function programOf(command: string): string {
  const exe = programName(command.trim().split(/\s+/)[0])
  const tool = KNOWN_TOOL.exec(command)?.[1]?.toLowerCase()
  return tool && tool !== exe.toLowerCase() ? `${exe} ${tool}` : exe
}

function runKindOf(p: SampledProcess): UntrackedKind {
  if (p.cls === 'vitest') return 'test'
  if (p.cls === 'tsc') return 'typecheck'
  if (p.cls === 'chromium') return 'browser rig'
  return /\b(playwright|jest|mocha|pytest|cargo\s+test|go\s+test|npm\s+(run\s+)?test|pnpm\s+test|yarn\s+test)\b/i.test(p.command) ? 'test' : 'build'
}

/**
 * 546: every heavy process no slot pays for, with what it costs. The runs are `findViolations` (one line per run, the
 * topmost process), plus Docker, VM and simulator processes, which cost no slot but are a large share of the CPU: one
 * row per group (the top pid, CPU and RSS summed, the oldest age). Granted tickets' trees are not listed.
 * Reads only the governor's sample (`cpu` rides on it); no sampler of its own.
 */
export function untrackedHeavy(state: HeavySlotsState, procs: SampledProcess[], now: number, projectOf: (tabId: string) => string | null = () => null): UntrackedHeavy[] {
  const byPid = new Map(procs.map((p) => [p.pid, p]))
  const live = liveSet(procs)
  const covered = coveredPids(state)
  const isCovered = (p: SampledProcess): boolean => coveredBy(covered, p, live)
  const rows: UntrackedHeavy[] = []
  const ageOf = (p: SampledProcess): number => (p.startedAt !== undefined ? Math.max(0, Math.round((now - p.startedAt) / 1000)) : 0)
  // A run's cost is its whole tree (an idle coordinator must not hide its busy workers), minus what a ticket covers.
  for (const v of findViolations(state, procs, now)) {
    const p = byPid.get(v.pid)
    if (!p || groupKindOf(p)) continue
    const tree = [p, ...procs.filter((q) => q.pid !== p.pid && ancestorOf(p.pid, q, live) && !isCovered(q))]
    rows.push({
      pid: v.pid, kind: runKindOf(p), program: programOf(v.command),
      owner: v.owner ? { ...v.owner, project: projectOf(v.owner.tabId) } : null,
      cpu: Math.round(tree.reduce((n, q) => n + (q.cpu ?? 0), 0) * 10) / 10,
      rssMb: Math.round(tree.reduce((n, q) => n + (q.rss ?? 0), 0) / MB), ageSec: ageOf(p), busySec: 0,
    })
  }
  // Docker / VM / simulator: one row per kind AND per owning pane (a known owner keeps its Open pane action).
  const groups = new Map<string, { kind: 'Docker' | 'VM' | 'simulator'; ps: SampledProcess[] }>()
  for (const p of procs) {
    const g = groupKindOf(p)
    if (!g || isRelease(p.command) || isCovered(p)) continue
    const key = `${g}:${p.owner?.paneId ?? ''}`
    const cur = groups.get(key) ?? { kind: g, ps: [] }
    cur.ps.push(p)
    groups.set(key, cur)
  }
  for (const { kind, ps } of groups.values()) {
    const top = ps.reduce((a, b) => ((b.cpu ?? 0) + (b.rss ?? 0) / 1e12 > (a.cpu ?? 0) + (a.rss ?? 0) / 1e12 ? b : a))
    const owner = ps.find((p) => p.owner)?.owner ?? null
    rows.push({
      pid: top.pid, kind, program: kind,
      owner: owner ? { ...owner, project: projectOf(owner.tabId) } : null,
      cpu: Math.round(ps.reduce((n, p) => n + (p.cpu ?? 0), 0) * 10) / 10,
      rssMb: Math.round(ps.reduce((n, p) => n + (p.rss ?? 0), 0) / MB),
      ageSec: Math.max(...ps.map(ageOf)), busySec: 0,
    })
  }
  return rows.sort((a, b) => b.cpu - a.cpu)
}

/** A row counts for the Health line once it has used at least this much CPU for this long in a row (idle daemons and spikes never count). */
export const UNTRACKED_HEALTH_AFTER_SEC = 120
export const UNTRACKED_HEALTH_MIN_CPU = 25

/**
 * 546: sustained, not instantaneous. `since` maps a pid to when it first went at or above the floor; one sample below
 * the floor (or the process gone) drops it, so a daemon's spike starts counting again from zero. Called once per sample.
 */
export function markBusy(rows: UntrackedHeavy[], since: Map<number, number>, now: number): UntrackedHeavy[] {
  const seen = new Set<number>()
  const out = rows.map((r) => {
    if (r.cpu < UNTRACKED_HEALTH_MIN_CPU) return { ...r, busySec: 0 }
    seen.add(r.pid)
    if (!since.has(r.pid)) since.set(r.pid, now)
    return { ...r, busySec: Math.round((now - since.get(r.pid)!) / 1000) }
  })
  for (const pid of since.keys()) if (!seen.has(pid)) since.delete(pid)
  return out
}

/** "3 heavy jobs are running without a slot: LeadSeeker test (pane “x”), Docker…" */
export function describeUntracked(rows: UntrackedHeavy[]): string {
  const part = (r: UntrackedHeavy): string => {
    const where = r.owner ? ` (${r.owner.project ? `${r.owner.project}, ` : ''}pane “${r.owner.title}”)` : ''
    return `${r.kind}${where}`
  }
  return `${rows.length} heavy job${rows.length === 1 ? ' is' : 's are'} running without a slot: ${rows.map(part).join(', ')}`
}
