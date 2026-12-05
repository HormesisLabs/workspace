import type { WorkState } from '../home-overview-model'
import type { LaneRecord } from '../../../shared/lanes'

/**
 * The RTS resource strip (BRIEF.md addendum 2 §2, lane 5): four live counters over the map — ▶ working · ⌛ waiting ·
 * ✋ need you · ⚑ shipped today — plus quota per account and the host load. Each is a control: click = select and frame
 * those units. 314: a count is drawn as it is (no count-up, no change glow; ResourceStrip.tsx). Pure: counts from the
 * map's work states; no React.
 */
export type CounterKey = 'working' | 'waiting' | 'needs' | 'shipped'
export type Counts = Record<CounterKey, number>
export const COUNTER_ORDER: CounterKey[] = ['working', 'waiting', 'needs', 'shipped']
/** Which map work states each counter frames. */
export const COUNTER_STATES: Record<Exclude<CounterKey, 'shipped'>, WorkState[]> = { working: ['working'], waiting: ['waiting', 'review'], needs: ['needs-you', 'failed'] }

export function fleetCounts(units: Array<{ work: WorkState }>, lanes: readonly Pick<LaneRecord, 'state' | 'updatedAt'>[], now: number): Counts {
  const c: Counts = { working: 0, waiting: 0, needs: 0, shipped: 0 }
  for (const u of units) { if (COUNTER_STATES.working.includes(u.work)) c.working++; else if (COUNTER_STATES.waiting.includes(u.work)) c.waiting++; else if (COUNTER_STATES.needs.includes(u.work)) c.needs++ }
  const day = startOfDay(now)
  for (const l of lanes) if (l.state === 'shipped' && l.updatedAt >= day) c.shipped++
  return c
}
export const startOfDay = (now: number): number => { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime() }
