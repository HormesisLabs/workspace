/**
 * 642 (14 Nov, kernel panic from memory exhaustion; PM ruling "642-ruling-signals", which replaces the brief's list):
 * when new work may START on this machine. Pure: the governor feeds it one sample at a time and reads the verdicts.
 *
 * What happened: from 10:50Z the 629 brake engaged at critical pressure and released six times by 11:34Z, each time
 * after two samples of "warn with healthy RAM" (`kern.memorystatus_level` stayed above 20 % while Jetsam was killing
 * processes, 10:55–11:24Z). Then the main loop stalled (101 s, 995 s) and no sample was taken until the panic at 12:46Z.
 *
 * The rule now:
 *  - a critical sample, or a new Jetsam report, opens a RECOVERY WINDOW. It closes only when pressure has been NORMAL
 *    for `recoveryNormalMs` without a break, and at least `jetsamQuietMs` after the last Jetsam report. 681 (22 Nov,
 *    production stopped 10:57Z→: warn from stale swap never clears, so the window never closed with 12 GB of RAM
 *    available): in a window opened by a JETSAM report, a WARN sample with at least `warnRamHeadroom` of available RAM
 *    also counts toward recovery. During a kill storm like 642's each new report re-trips the window and
 *    `jetsamQuietMs` restarts, so this only reopens after 10 quiet minutes. A window opened by CRITICAL pressure
 *    still needs normal pressure; critical or unknown RAM breaks the run;
 *  - heavy grants: closed at critical, during the recovery window, and when the governor's last sample is older
 *    than `staleSampleMs` (a main-loop stall is exactly when it matters); at warn only while RAM headroom is under
 *    `warnRamHeadroom` (669, PM priority 20 Nov: warn from stale swap alone held every grant 95 min in 2 h with 14 GB
 *    of RAM available; the headroom is the broker's, swap not counted, and unknown RAM holds as before);
 *  - agent-requested agent starts: queued at critical and during the recovery window; plain warn lets them through.
 *    Human-started agents are never queued (pty-manager decides who is who);
 *  - running work continues: nothing here kills or pauses anything.
 * Swap occupancy is not a signal (macOS grows swap on demand, so used/total sits at 80–95 % whenever swap is in use).
 */
import type { MemPressure } from './host-governor'

/** Every threshold of the 642 gate, in one place (PM ruling item 7). */
export const MEMORY_ADMISSION = {
  /** After a critical sample or a Jetsam report: pressure must read normal this long, continuously, to reopen. */
  recoveryNormalMs: 5 * 60_000,
  /** …and no reopening sooner than this after the last Jetsam report. */
  jetsamQuietMs: 10 * 60_000,
  /** Heavy grants close when the governor's last sample is older than this. */
  staleSampleMs: 60_000,
  /** Two samples farther apart than this break a run of normal readings (nobody watched in between). */
  maxSampleGapMs: 60_000,
  /** 669: at warn, heavy grants stay open while available RAM, less promised memory and the reserve, is at least this. */
  warnRamHeadroom: 8 * 1024 ** 3,
} as const

export type AdmissionSignal = 'stale-governor' | 'pressure-critical' | 'pressure-warn' | 'recovery-window'

export interface AdmissionHold {
  signal: AdmissionSignal
  /** One sentence for heavy.status, agents.list and the pane's queued line. */
  detail: string
}

export interface AdmissionState {
  /** The last sample's kernel pressure; null when it was unreadable. */
  pressure: MemPressure | null
  /** When the last sample was taken; null before the first. */
  sampleAt: number | null
  /** The recovery window is open (closed admissions) since `trippedAt`, opened by `trippedBy`. */
  recovering: boolean
  trippedBy: 'critical' | 'jetsam' | null
  trippedAt: number | null
  /** Start of the current unbroken run of normal-pressure samples; null when the last sample was not normal. */
  normalSince: number | null
  /** The newest Jetsam report seen (its file time); never moves backwards. */
  lastJetsamAt: number | null
  /** 681 r2: critical pressure was seen in the current window, so it needs NORMAL pressure to close (642). */
  criticalInWindow?: boolean
  /** 681 r3: the current healthy run includes warn samples (credited only on fully read Jetsam watches). */
  runWarnCredit?: boolean
}

export const INITIAL_ADMISSION: AdmissionState = {
  pressure: null, sampleAt: null, recovering: false, trippedBy: null, trippedAt: null, normalSince: null, lastJetsamAt: null,
}

export interface AdmissionSample {
  now: number
  pressure: MemPressure | null | undefined
  /** The newest Jetsam report's time from the watch, or null when there is none or it could not be read. */
  lastJetsamAt: number | null | undefined
  /** 681: available RAM in bytes from the same sample (swap not counted); absent/null = unknown. */
  availableMem?: number | null
  /** 681 r2: this sample's Jetsam read fully succeeded (folder listed, every new report timed). */
  jetsamReadOk?: boolean
}

/** 681: a sample that counts toward recovery: normal pressure, or warn with at least `warnRamHeadroom` of RAM. */
function healthySample(pressure: MemPressure | null, availableMem: number | null | undefined): boolean {
  if (pressure === 'normal') return true
  return pressure === 'warn' && typeof availableMem === 'number' && Number.isFinite(availableMem) && availableMem >= MEMORY_ADMISSION.warnRamHeadroom
}

/** One governor sample through the gate. */
export function nextAdmission(prev: AdmissionState, s: AdmissionSample): AdmissionState {
  const pressure = s.pressure ?? null
  const lastJetsamAt = maxOrNull(prev.lastJetsamAt, s.lastJetsamAt ?? null)
  // A Jetsam report is NEW when it is newer than any seen before and still inside its quiet window (a report from
  // yesterday, read at start-up, is history, not a trip).
  const freshJetsam = lastJetsamAt !== null && lastJetsamAt !== prev.lastJetsamAt && s.now - lastJetsamAt < MEMORY_ADMISSION.jetsamQuietMs
  const gap = prev.sampleAt === null ? Infinity : s.now - prev.sampleAt
  let { recovering, trippedBy, trippedAt } = prev
  let criticalInWindow = prev.recovering ? prev.criticalInWindow === true : false
  if (pressure === 'critical') { recovering = true; trippedBy = 'critical'; trippedAt = s.now; criticalInWindow = true }
  else if (freshJetsam) {
    // The latest cause names the window; a critical sample after this report keeps its own, later, trip.
    if (!recovering || trippedAt === null || lastJetsamAt! >= trippedAt) { trippedBy = 'jetsam'; trippedAt = lastJetsamAt }
    recovering = true
  }
  // `normalSince` is the start of the current unbroken run of samples that count toward recovery: normal pressure,
  // or (681) warn with RAM headroom in a window that never saw critical pressure, on a sample whose Jetsam read fully
  // succeeded (r2: an untimed newer report must not let it reopen early). A window that saw CRITICAL pressure still
  // needs normal pressure, even if a later Jetsam report renamed it (642: 629 released on warn after critical).
  const healthy = pressure === 'normal' || (!criticalInWindow && s.jetsamReadOk === true && healthySample(pressure, s.availableMem))
  // r3: a failed Jetsam read breaks a run that holds warn-credited time (a normal sample must not inherit it).
  const continueRun = prev.normalSince !== null && gap <= MEMORY_ADMISSION.maxSampleGapMs && !(s.jetsamReadOk === false && prev.runWarnCredit === true)
  const normalSince = !healthy ? null : continueRun ? prev.normalSince : s.now
  const runWarnCredit = healthy && ((continueRun && prev.runWarnCredit === true) || pressure === 'warn')
  const next: AdmissionState = { pressure, sampleAt: s.now, recovering, trippedBy, trippedAt, normalSince, lastJetsamAt, criticalInWindow, runWarnCredit }
  if (next.recovering && recoveryDone(next, s.now)) return { ...next, recovering: false, criticalInWindow: false }
  return next
}

/** The normal run counts from the trip at the earliest: normal minutes before a Jetsam report do not pay for it. */
function recoveryDone(s: AdmissionState, now: number): boolean {
  if (s.normalSince === null) return false
  const from = Math.max(s.normalSince, s.trippedAt ?? -Infinity)
  if (now - from < MEMORY_ADMISSION.recoveryNormalMs) return false
  return s.lastJetsamAt === null || now - s.lastJetsamAt >= MEMORY_ADMISSION.jetsamQuietMs
}

/** When the window can close at the earliest, if pressure stays normal from now on; null while not recovering. */
export function recoveryEarliestEnd(s: AdmissionState): number | null {
  if (!s.recovering) return null
  const normalFrom = Math.max(s.normalSince ?? s.sampleAt ?? 0, s.trippedAt ?? -Infinity)
  return Math.max(normalFrom + MEMORY_ADMISSION.recoveryNormalMs, s.lastJetsamAt !== null ? s.lastJetsamAt + MEMORY_ADMISSION.jetsamQuietMs : -Infinity)
}

function recoveryHold(s: AdmissionState): AdmissionHold {
  const cause = s.trippedBy === 'jetsam' ? `a Jetsam event at ${clock(s.trippedAt!)}` : `critical memory pressure at ${clock(s.trippedAt!)}`
  const jetsam = s.trippedBy === 'jetsam' && s.criticalInWindow !== true
  const word = jetsam ? 'healthy' : 'normal'
  const normal = s.normalSince === null ? `${jetsam ? 'memory is not healthy' : 'pressure is not normal'} yet` : `${word} for ${minutes(Math.max(0, (s.sampleAt ?? 0) - Math.max(s.normalSince, s.trippedAt ?? -Infinity)))} so far`
  const end = recoveryEarliestEnd(s)
  const need = jetsam ? `healthy memory (normal pressure, or warn with ${gb(MEMORY_ADMISSION.warnRamHeadroom)} of RAM available)` : 'normal pressure'
  return {
    signal: 'recovery-window',
    detail: `recovering from ${cause}: new work waits for ${minutes(MEMORY_ADMISSION.recoveryNormalMs)} of ${need} and ${minutes(MEMORY_ADMISSION.jetsamQuietMs)} after the last Jetsam event (${normal}${end !== null ? `; ${clock(end)} at the earliest` : ''})`,
  }
}

/**
 * What holds HEAVY grants now (empty = open): a stale governor, critical pressure, the recovery window, and warn while
 * RAM headroom is under `warnRamHeadroom` or unknown (669). `sampleAt`/`now` decide staleness; pass `now` undefined to
 * skip that check (a sample being applied is never stale). `ram.ramHeadroom`: available RAM less promised memory and the
 * reserve, in bytes (the broker's `heavyHolds`); absent or null = unknown.
 */
export function heavyAdmissionHolds(s: Pick<AdmissionState, 'pressure' | 'sampleAt' | 'recovering' | 'trippedBy' | 'trippedAt' | 'normalSince' | 'lastJetsamAt'>, now?: number, ram?: { ramHeadroom: number | null }): AdmissionHold[] {
  const out: AdmissionHold[] = []
  if (now !== undefined && s.sampleAt !== null && now - s.sampleAt > MEMORY_ADMISSION.staleSampleMs) {
    out.push({ signal: 'stale-governor', detail: `no memory sample for ${seconds(now - s.sampleAt)} (the app was stalled): heavy runs wait for a fresh one` })
  }
  if (s.pressure === 'critical') out.push({ signal: 'pressure-critical', detail: 'kernel memory pressure is critical' })
  else if (s.pressure === 'warn') {
    const headroom = ram?.ramHeadroom
    const known = typeof headroom === 'number' && Number.isFinite(headroom)
    if (!known || headroom < MEMORY_ADMISSION.warnRamHeadroom) {
      out.push({ signal: 'pressure-warn', detail: known
        ? `kernel memory pressure is warn with ${gb(Math.max(0, headroom))} of RAM headroom, under ${gb(MEMORY_ADMISSION.warnRamHeadroom)}: heavy runs wait for normal pressure or more free RAM`
        : 'kernel memory pressure is warn: heavy runs wait for normal pressure' })
    }
  }
  if (s.recovering) out.push(recoveryHold(s as AdmissionState))
  return out
}

/** What holds agent-requested agent starts now (empty = open): critical pressure or the recovery window. */
export function agentAdmissionHolds(s: AdmissionState): AdmissionHold[] {
  const out: AdmissionHold[] = []
  if (s.pressure === 'critical') out.push({ signal: 'pressure-critical', detail: 'kernel memory pressure is critical' })
  if (s.recovering) out.push(recoveryHold(s))
  return out
}

/** The holds as one line: "kernel memory pressure is critical; recovering from …". Null when open. */
export function describeHolds(holds: readonly AdmissionHold[]): string | null {
  return holds.length ? holds.map((h) => h.detail).join('; ') : null
}

const maxOrNull = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.max(a, b))
const clock = (ms: number): string => new Date(ms).toISOString().slice(11, 16) + 'Z'
const minutes = (ms: number): string => `${Math.round(ms / 60_000)} min`
const seconds = (ms: number): string => `${Math.round(ms / 1000)} s`
const gb = (bytes: number): string => `${Math.floor((bytes / 1024 ** 3) * 10) / 10} GB`
