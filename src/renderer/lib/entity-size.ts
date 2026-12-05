/**
 * GAPS 20 (founder 18 Sep: "agent size by latest activity needs to be integrated properly, with some hysteresis") —
 * ONE sizing model for an agent on the map, pure and table-testable:
 *
 *   size = base(band) × relevance,   relevance ∈ [0.6, 2.0] from a decayed activity score
 *   score = w_state + e^(−minutes since last output / 20)        (working / needs-you 1, waiting .7, idle .3, retired 0)
 *   leads never below 1.6 (GAPS 12); working is never below idle.
 *
 * Hysteresis, so nothing flickers when an agent ticks working/idle:
 *   • the relevance only moves to a new step (0.1 apart) once the score has crossed that step's edge by ≥ 0.1 and stayed
 *     there ≥ 8 s; a step up (growth) happens at most once per 30 s; each move is one 300 ms animation;
 *   • the LOD band itself switches with ±10 % zoom hysteresis (`stopFor`, HOME_LOD.hysteresis).
 * A manual size (GAPS 21, the agent's handles / the Inspector) is a pin: it wins over the model until reset, and keeps its
 * ratio to the band's base across bands. `version` counts committed size changes — the layout re-packs on a version
 * change (throttled by the caller), never per tick and never on zoom alone.
 */
import { HOME_LOD, STOP_FAR, STOP_MID, STOP_NEAR, STOP_OVERVIEW, stopFor, type LodStop } from './home-lod'

export type SizeState = 'working' | 'needs-you' | 'waiting' | 'idle' | 'retired'
export interface SizeInput {
  zoom: number
  state: SizeState
  lead?: boolean
  /** Wall-clock ms of the agent's last output (undefined = never). */
  lastOutputAt?: number
  now: number
  /** GAPS 21: a manual size, stored as a ratio to the band's base at the time of the pin (1 = the base). */
  pin?: { ratio: number }
}
export interface SizeMemory {
  band: LodStop
  /** The relevance step in force (multiples of STEP). */
  step: number
  /** The step the raw score has been pointing at, and since when. */
  pendingStep?: number
  pendingSince?: number
  /** When the step last moved up (growth). */
  grewAt?: number
  /** When the size last changed (the 300 ms animation starts here). */
  changedAt?: number
  version: number
}
export interface SizeResult extends SizeMemory {
  /** The band's base size, screen px. */
  base: { w: number; h: number }
  relevance: number
  /** The size to draw, screen px (base × relevance, or the pin's ratio × base). */
  size: { w: number; h: number }
  /** True on the tick the size committed a change (start the animation, bump the layout version). */
  changed: boolean
}

export const SIZE = {
  state: { working: 1, 'needs-you': 1, waiting: 0.7, idle: 0.3, retired: 0 } as Record<SizeState, number>,
  recencyHalfMin: 20,
  min: 0.6, max: 2.0, leadFloor: 1.6,
  step: 0.1, edge: 0.1, holdMs: 8_000, growEveryMs: 30_000, animateMs: 300,
  /** base(band): the band's card size in screen px (Near the saved card at 1×; Mid/Far the LOD card; Overview a dot). */
  base: [{ w: 224, h: 88 }, { w: 160, h: 63 }, { w: 102, h: 20 }, { w: 8, h: 8 }] as const,
} as const

/** The raw score → relevance, before hysteresis. Exposed for the table test. */
export function rawRelevance(input: Pick<SizeInput, 'state' | 'lead' | 'lastOutputAt' | 'now'>): number {
  const recency = input.lastOutputAt != null && input.lastOutputAt <= input.now ? Math.exp(-((input.now - input.lastOutputAt) / 60_000) / SIZE.recencyHalfMin) : 0
  const score = SIZE.state[input.state] + (input.state === 'retired' ? 0 : recency) // score ∈ [0, 2]
  let r = SIZE.min + (SIZE.max - SIZE.min) * (score / 2)
  if (input.lead && input.state !== 'retired') r = Math.max(r, SIZE.leadFloor)
  return Math.min(SIZE.max, Math.max(SIZE.min, r))
}

const stepOf = (r: number) => Math.round(r / SIZE.step)

export function entitySize(input: SizeInput, prev?: SizeMemory): SizeResult {
  const band = stopFor(input.zoom, prev?.band)
  const base = SIZE.base[band]
  const raw = rawRelevance(input), target = stepOf(raw)
  let step = prev?.step ?? target, pendingStep = prev?.pendingStep, pendingSince = prev?.pendingSince, grewAt = prev?.grewAt, changedAt = prev?.changedAt, version = prev?.version ?? 0
  let changed = prev === undefined
  if (prev !== undefined && target !== step) {
    // Past the edge by ≥ 0.1 (one full step beyond the current step's own edge)?
    const beyond = Math.abs(raw - (step * SIZE.step + Math.sign(target - step) * SIZE.step / 2)) >= SIZE.edge
    if (!beyond) { pendingStep = undefined; pendingSince = undefined }
    else {
      if (pendingStep !== target) { pendingStep = target; pendingSince = input.now }
      else if (input.now - (pendingSince ?? input.now) >= SIZE.holdMs) {
        const growing = target > step
        if (!growing || grewAt === undefined || input.now - grewAt >= SIZE.growEveryMs) {
          step = target; if (growing) grewAt = input.now
          changedAt = input.now; version += 1; changed = true; pendingStep = undefined; pendingSince = undefined
        }
      }
    }
  } else if (prev !== undefined) { pendingStep = undefined; pendingSince = undefined }
  if (prev !== undefined && prev.band !== band) { changedAt = input.now; version += 1; changed = true }
  const relevance = input.pin ? input.pin.ratio : step * SIZE.step
  const size = { w: base.w * relevance, h: base.h * relevance }
  return { band, step, pendingStep, pendingSince, grewAt, changedAt, version, base, relevance, size, changed }
}

/** Which rep a band draws (GAPS 19: Near = full cards, never chips). */
export const bandKind = (band: LodStop): 'card' | 'mid-card' | 'chip' | 'dot' => band === STOP_NEAR ? 'card' : band === STOP_MID ? 'mid-card' : band === STOP_FAR ? 'chip' : 'dot'
export { STOP_OVERVIEW }
export const bandHysteresis = () => HOME_LOD.hysteresis
