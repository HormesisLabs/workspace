import type { ScheduleEvidence } from '../pane-archive-signals'
export const POLLING_CONTEXT_THRESHOLD = 300_000
export const POLLING_INTERVAL_SECONDS = 20 * 60
export const POLLING_WARNING_MS = 3_600_000
export interface PollingAgent {
  paneId: string; name: string; contextPerTurn: number | null; tokensPerHour: number | null
}
export function pollingWarning(agent: PollingAgent, evidence: ScheduleEvidence, now: number): string | null {
  const p = evidence.polling
  if (evidence.unreadable || !p || agent.contextPerTurn === null || agent.contextPerTurn <= POLLING_CONTEXT_THRESHOLD) return null
  if (p.observedAt > now || (!p.loop && now - p.observedAt >= POLLING_WARNING_MS)) return null
  const short = p.intervalSeconds !== null && p.intervalSeconds >= 0 && p.intervalSeconds < POLLING_INTERVAL_SECONDS
  if (!short && !p.loop) return null
  const projected = p.intervalSeconds !== null && p.intervalSeconds > 0 ? agent.contextPerTurn * 3600 / p.intervalSeconds : agent.tokensPerHour
  if (projected === null || !Number.isFinite(projected)) return null
  return `${agent.name}: context ${Math.round(agent.contextPerTurn).toLocaleString('en-US')} tokens, ${p.loop ? 'loop' : `wakeup every ${p.intervalSeconds} s`}; this costs about ${Math.round(projected).toLocaleString('en-US')} tokens/h; move the check to a monitor (workspace.monitors.validate). ${p.intervalSeconds ? 'Estimate if this cadence repeats.' : 'Observed input rate over the last hour.'} Input volume includes cached tokens; this is not a dollar estimate.`
}
/** Persistent at-most-once hourly claim, made before notifying the lead. */
export function claimPollingWarning(previous: Record<string, number>, paneId: string, now: number): Record<string, number> | null {
  if (previous[paneId] !== undefined && now - previous[paneId] < POLLING_WARNING_MS) return null
  return { ...Object.fromEntries(Object.entries(previous).filter(([, at]) => now - at < POLLING_WARNING_MS)), [paneId]: now }
}
