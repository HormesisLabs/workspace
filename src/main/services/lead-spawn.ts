/**
 * Pure request shaping for POST /api/panes (#107): the `lead` / `role`
 * spawn options and the fleet-flag guard. Kept out of api-server so the
 * contract is unit-testable without an express app.
 */
import { LEAD_GROUP, LEAD_ROLE } from '../../shared/lead-membership'
import { canonicalGroupName } from '../../shared/group-presets'

export interface SpawnLeadRequest {
  /** `true` → a lead with the 'Lead' role; a string → a lead with that role
   *  label ('PROD Lead'). Either way the tab is filed under the Lead group. */
  lead?: unknown
  /** Identity role for a non-lead spawn ('Reviewer'). Ignored when `lead` is set. */
  role?: unknown
  group?: unknown
}

export interface SpawnLeadResolution {
  lead: boolean
  /** Identity role passed to addTab's `agentRole` (undefined → the neutral 'Agent'). */
  agentRole: string | undefined
  /** Sidebar group to file the tab under, already canonicalized; undefined → ungrouped. */
  group: string | undefined
  /** Identity source: 'user' when the caller assigned the lead explicitly. */
  source: 'automatic' | 'user'
}

/** `lead` wins over `group`: a lead pane is always filed under 'Lead', which
 *  is what Leadership on Home keys on — a lead filed elsewhere is the bug
 *  this exists to prevent. Other roles keep the caller's group as-is. */
export function resolveSpawnLead(body: SpawnLeadRequest): SpawnLeadResolution | { error: string } {
  const group = typeof body.group === 'string' && body.group.trim() ? canonicalGroupName(body.group) : undefined
  const lead = body.lead
  if (lead === true || (typeof lead === 'string' && lead.trim())) {
    const agentRole = typeof lead === 'string' ? lead.trim() : LEAD_ROLE
    return { lead: true, agentRole, group: LEAD_GROUP, source: 'user' }
  }
  if (lead !== undefined && lead !== false && lead !== null && lead !== '') {
    return { error: `lead must be true or a role label, got ${JSON.stringify(lead)}` }
  }
  if (body.role !== undefined && body.role !== null && typeof body.role !== 'string') {
    return { error: 'role must be a string' }
  }
  const role = typeof body.role === 'string' && body.role.trim() ? body.role.trim() : undefined
  return { lead: false, agentRole: role, group, source: 'automatic' }
}

export interface FleetRequest { asChief?: unknown; chiefPaneId?: unknown }

/** With the fleet flag off, `asChief` / `chiefPaneId` used to be dropped
 *  silently and the response said `ok:true, fleetId:null` — callers believed
 *  a fleet existed (#107 gap 1). Refuse before any PTY spawns. */
export function fleetRequestError(body: FleetRequest, fleetEnabled: boolean): string | null {
  if (fleetEnabled) return null
  const asked = body.asChief === true || (typeof body.chiefPaneId === 'string' && body.chiefPaneId.trim())
  if (!asked) return null
  const what = body.asChief === true ? 'asChief' : 'chiefPaneId'
  return `${what} needs the fleet feature, which is off (FEATURES.fleet): no fleet was created and no pane was spawned. Spawn without ${what}; to start a lead, pass lead:true (files it under Lead and marks the identity), and brief workers with workspace.agents.queueInput.`
}
