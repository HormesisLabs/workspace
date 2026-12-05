import type { LeadBus } from './lead-events'

/**
 * 667c (review r1, item 4): the one door for a routine notice to a lead that does not come from a lane: a pane it queued
 * has started, a brief of its is parked, its project is over the disk budget. Pure over ports; `host.ts` has the live ones.
 *
 * Returns true when the lead bus took it for the project's Secretary: the Secretary gets it in the lead's next routine
 * hand-over, the lead hears of it with its next message for anything else, and a Secretary that cannot take it leaves
 * it to the lead (`LeadBus.routine`). False = not taken, and the caller sends it exactly as it did before: no Secretary
 * in that project, the pane is not a lead, or no bus. Nothing is decided here about WHICH notices are routine: each
 * caller names its own (`shared/delivery-plumbing.ts` `isInformationalPlumbing`, the disk budget note).
 */
export interface RoutineNoticePorts {
  /** Is this pane a lead? A worker's own notice stays its own. */
  isLead(paneId: string): boolean
  /** Does its project have a Secretary that takes its routine notices? */
  hasSecretary(paneId: string): boolean
  bus(): Pick<LeadBus, 'routine'> | null
  log?: { info(msg: string): void; warn(msg: string): void }
}

export function routineNoticeTo(p: RoutineNoticePorts, leadPaneId: string | null | undefined, text: string): boolean {
  const line = text.replace(/\s+/g, ' ').trim()
  if (!leadPaneId || !line) return false
  try {
    if (!p.isLead(leadPaneId) || !p.hasSecretary(leadPaneId)) return false
    const bus = p.bus()
    if (!bus) return false
    bus.routine(leadPaneId, line)
    p.log?.info(`[lanes] a routine notice for lead ${leadPaneId} goes to its Secretary`)
    return true
  } catch (err) {
    p.log?.warn(`[lanes] routine notice for ${leadPaneId} not routed (${err instanceof Error ? err.message : String(err)}): its sender keeps it`)
    return false
  }
}
