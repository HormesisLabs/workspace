/**
 * L1 H (3 Dec, lifecycle consults): the old and the new idle clock side by side, per budget sweep, so the PM can read
 * which panes the new clock would let sleep before `FEATURES.idleClockV2` goes on, and so Health can say when a pane
 * that nothing keeps has been idle past twice the timer (`idle-not-sleeping`).
 *
 * The new age is the work clock (`shared/work-activity.ts` `agentWorkClockAt`: launch, turn hooks, the human's keys),
 * never `lastOutputAt` and never `activityClock`, so it sees the panes the 618 clock reads as fresh (a SessionStart
 * wake-poll re-post every 230 s, or a hookless pane's footer repaint). Pure: the caller supplies rows, clock and names.
 *
 * "Keeps" here are the picker's own (`holdVerdictOf` under that clock: on screen, busy, cannot resume, the human's keys,
 * obligations, obligations unread) plus the archive policy's, judged NOW under that same clock by a dry evaluation that
 * acts on nothing (`pane-archive-host.ts` `idleShadowPolicyKeeps`, review r1 item 2). No such judgement (the pane was
 * not due, the read failed or is still running) is UNKNOWN, never "nothing keeps it": an unknown pane is in neither
 * "would sleep" list and never in Health.
 */
import { countsLive, holdVerdictOf, type SuspensionRow } from './agent-suspension'

export interface IdleShadowPane {
  sessionId: string
  name: string
  oldIdleMs: number
  newIdleMs: number
  /** The work clock read (ms epoch), so Health can tell a pane that worked since. */
  workAt: number
  /** Past the timer under each clock. */
  oldDue: boolean
  newDue: boolean
  /** What still keeps it under the new clock (picker + archive policy); meaningful only when `policyKnown`. */
  keeps: string[]
  /** The same under the old clock. */
  oldKeeps: string[]
  /** The archive policy judged this pane under both clocks in this pass. */
  policyKnown: boolean
}

export interface IdleShadow {
  at: number
  timerMs: number
  v2: boolean
  /** Panes the old clock lets the timer offer (past the timer, judged, no keep). */
  oldWouldSleep: string[]
  /** Panes the new clock lets the timer offer. */
  newWouldSleep: string[]
  /** Past the timer under the new clock only: the old clock reads them fresh. With their remaining keeps. */
  newlyDue: IdleShadowPane[]
  /** Every live, counted, awake row (Health reads these). */
  panes: IdleShadowPane[]
}

/** The archive policy's keep codes for one pane under each clock; null = not judged. */
export type PolicyKeeps = { legacy: readonly string[]; work: readonly string[] } | null

export interface IdleShadowInput {
  rows: readonly SuspensionRow[]
  timerMs: number
  now: number
  v2: boolean
  nameOf: (sessionId: string) => string
  /** The dry archive-policy judgement per session, when one was made this pass. */
  policyKeeps?: (sessionId: string) => PolicyKeeps | undefined
}

/** The panes worth a dry archive-policy judgement: live, awake, past the timer under at least one clock. */
export function shadowPolicyScope(rows: readonly SuspensionRow[], timerMs: number, now: number): Map<string, { legacy: number; work: number }> {
  const out = new Map<string, { legacy: number; work: number }>()
  if (timerMs <= 0) return out
  for (const r of rows) {
    if (!countsLive(r) || r.suspended || r.gone || !r.idleClocks) continue
    if (now - r.idleClocks.legacy >= timerMs || now - r.idleClocks.work >= timerMs) out.set(r.sessionId, r.idleClocks)
  }
  return out
}

export function idleClockShadow(i: IdleShadowInput): IdleShadow {
  const panes: IdleShadowPane[] = []
  for (const r of i.rows) {
    if (!countsLive(r) || r.suspended || r.gone || !r.idleClocks) continue
    const oldIdleMs = Math.max(0, i.now - r.idleClocks.legacy)
    const newIdleMs = Math.max(0, i.now - r.idleClocks.work)
    const picker = (at: number) => holdVerdictOf({ ...r, lastOutputAt: at }, i.timerMs, i.now).filter((c) => c !== 'candidate' && c !== 'under-floor')
    const policy = i.policyKeeps?.(r.sessionId) ?? null
    panes.push({
      sessionId: r.sessionId, name: i.nameOf(r.sessionId), oldIdleMs, newIdleMs, workAt: r.idleClocks.work,
      oldDue: i.timerMs > 0 && oldIdleMs >= i.timerMs, newDue: i.timerMs > 0 && newIdleMs >= i.timerMs,
      keeps: [...new Set([...picker(r.idleClocks.work), ...(policy?.work ?? [])])],
      oldKeeps: [...new Set([...picker(r.idleClocks.legacy), ...(policy?.legacy ?? [])])],
      policyKnown: policy !== null,
    })
  }
  return {
    at: i.now, timerMs: i.timerMs, v2: i.v2,
    oldWouldSleep: panes.filter((p) => p.oldDue && p.policyKnown && !p.oldKeeps.length).map((p) => p.sessionId),
    newWouldSleep: panes.filter((p) => p.newDue && p.policyKnown && !p.keeps.length).map((p) => p.sessionId),
    newlyDue: panes.filter((p) => p.newDue && !p.oldDue), panes,
  }
}

const mins = (ms: number) => `${Math.round(ms / 60_000)}m`
/** At most this many panes are named on the line; the counts are always whole. */
export const SHADOW_LOG_NAMES = 12

/** The one sweep line: `[budget] idle-clock shadow v2=off timer=20m old=1 new=4 newly-due=3: A (old 3m, new 312m: candidate); …` */
export function idleShadowLine(s: IdleShadow): string {
  const name = (id: string) => s.panes.find((p) => p.sessionId === id)?.name ?? id
  const few = (xs: string[]) => `${xs.slice(0, SHADOW_LOG_NAMES).join('; ')}${xs.length > SHADOW_LOG_NAMES ? `; +${xs.length - SHADOW_LOG_NAMES} more` : ''}`
  const newly = s.newlyDue.map((p) => `${p.name} (old ${mins(p.oldIdleMs)}, new ${mins(p.newIdleMs)}: ${p.keeps.length ? `kept by ${p.keeps.join(', ')}` : p.policyKnown ? 'candidate' : 'archive policy unknown'})`)
  const lost = s.oldWouldSleep.filter((id) => !s.newWouldSleep.includes(id)).map(name)
  return `[budget] idle-clock shadow v2=${s.v2 ? 'on' : 'off'} timer=${mins(s.timerMs)} old=${s.oldWouldSleep.length} new=${s.newWouldSleep.length}`
    + ` newly-due=${s.newlyDue.length}${newly.length ? `: ${few(newly)}` : ''}`
    + `${s.newWouldSleep.length ? ` · new would sleep: ${few(s.newWouldSleep.map(name))}` : ''}`
    + `${lost.length ? ` · old only: ${few(lost)}` : ''}`
}

/** Health's `idle-not-sleeping`: idle by the work clock past twice the timer, judged by the archive policy, nothing keeps it. */
export function idleNotSleeping(s: IdleShadow | null | undefined): IdleShadowPane[] {
  if (!s || s.timerMs <= 0) return []
  return s.panes.filter((p) => p.policyKnown && p.newIdleMs >= 2 * s.timerMs && !p.keeps.length)
}

/** A shadow older than this says nothing to Health (the timer pass that refreshes it runs every 5 min). */
export const SHADOW_HEALTH_MAX_AGE_MS = 15 * 60_000

/** Review r1 item 2: Health re-reads each `idleNotSleeping` pane against the live rows NOW and drops one that has slept,
 *  closed, gone busy or on screen, or worked since (its work clock moved), and every pane of a stale shadow. */
export function idleNotSleepingNow(s: IdleShadow | null | undefined, rows: ReadonlyArray<Omit<SuspensionRow, 'resumable'>>, now: number): IdleShadowPane[] {
  if (!s || now - s.at > SHADOW_HEALTH_MAX_AGE_MS) return []
  const live = new Map(rows.map((r) => [r.sessionId, r] as const))
  return idleNotSleeping(s).filter((p) => {
    const r = live.get(p.sessionId)
    if (!r || r.suspended || r.gone || r.busy || r.visible || !r.idleClocks || !countsLive(r)) return false
    return r.idleClocks.work <= p.workAt && now - r.idleClocks.work >= 2 * s.timerMs
  }).map((p) => ({ ...p, newIdleMs: Math.max(0, now - p.workAt) }))
}
