/**
 * The roster: who holds a role RIGHT NOW.
 *
 * Pure — the caller supplies the lane records, the workspace claims and the
 * live panes, exactly as `agent-gc` is handed its snapshot. Nothing here
 * reads a store, a PTY or the clock.
 *
 * Two registries, because a role lives in one of two places and it is not a
 * choice we get to make:
 *
 *  - A lane already names its cast (`owner` / `reviewer` / `integrator`) by
 *    paneId, with the session id cached beside it. That IS the binding, and
 *    `LaneService.rebindParty` already moves it to a successor. Resolution
 *    reads it; it never invents a second copy.
 *  - Everything else — the release integrator, a PM — has nowhere to live
 *    today, so `RoleClaim` holds it.
 *
 * A resolution either names a live pane or says, precisely, why it cannot.
 * There is no third answer. "Parked", "no PTY session" and a brief typed into
 * a pane that stopped existing are the failures this file exists to replace:
 * every one of them looked like delivery at the call site.
 */

import {
  isRoleAddressError,
  parseRoleAddress,
  roleLabel,
  type RoleAddress,
  type RoleClaim,
} from '../../../shared/agent-roles'
import { isOpenLane } from './machine'
import type { LaneParty, LaneRecord, LaneRole } from './schema'

/**
 * A pane the roster can resolve to — `tabStore.listActiveAgentPanes` plus
 * `listArchivedAgentPanes`.
 *
 * ARCHIVED panes belong here. An archived pane has no PTY, but its recorded
 * session id still resolves it and `queue-input` wakes it (and resumes its
 * conversation) before delivering. It is dormant, not gone: a role held by one
 * is HELD, and treating it as vacant would have the watchdog respawn a
 * duplicate of an agent that was only asleep.
 */
export interface RosterPane {
  paneId: string
  sessionId: string | null
  name: string
  /** Archived: no PTY, wakes on delivery. Still a holder. */
  dormant?: boolean
}

export interface RoleHolder {
  ok: true
  paneId: string
  sessionId: string
  /** Display name of whoever holds it now. */
  holder: string
  /** The address as resolved, for the ledger and the audit line. */
  role: string
  /** Which registry answered, and through which lane when one did. */
  via: 'lane' | 'claim'
  laneId?: string
  /** The holder is archived: addressable (delivery wakes it), not on a PTY. */
  dormant: boolean
}

export type RoleVacancyCode =
  /** The address parsed, but no lane / claim by that name exists. */
  | 'unknown-role'
  /** A bare lane role from a pane with no open lane, or with several. */
  | 'no-lane'
  | 'ambiguous'
  /** The lane exists but never named this role (an integrator is optional). */
  | 'unassigned'
  /** Somebody held it and their pane is gone. THE case this lane exists for. */
  | 'vacant'
  /** The pane is there but has no PTY (archived mid-flight, spawn failed). */
  | 'no-session'

export interface RoleVacancy {
  ok: false
  code: RoleVacancyCode
  error: string
  role: string
  laneId?: string
  /** Who held it last, when anyone did — the successor's predecessor. */
  lastHolder?: { paneId: string; name: string | null; since?: number }
  /** What a successor should read to take over. Always a pointer. */
  handoff?: string | null
}

export type RoleResolution = RoleHolder | RoleVacancy

export interface RosterInput {
  lanes: readonly LaneRecord[]
  claims: readonly RoleClaim[]
  panes: readonly RosterPane[]
  /** The calling pane, for a bare "the reviewer". */
  callerPaneId?: string | null
}

const livePane = (input: RosterInput, paneId: string): RosterPane | undefined =>
  input.panes.find((p) => p.paneId === paneId)

const partyOf = (lane: LaneRecord, role: LaneRole): LaneParty | null =>
  role === 'owner' ? lane.owner : role === 'reviewer' ? lane.reviewer : lane.integrator

/** Open lanes the caller is a party to — how "the reviewer" finds its lane. */
export function lanesOf(lanes: readonly LaneRecord[], paneId: string): LaneRecord[] {
  return lanes.filter(
    (r) =>
      isOpenLane(r) &&
      [r.owner, r.reviewer, r.integrator].some((p) => p?.paneId === paneId),
  )
}

function resolveLaneRole(input: RosterInput, lane: LaneRecord, role: LaneRole, label: string): RoleResolution {
  const party = partyOf(lane, role)
  if (!party) {
    return {
      ok: false, code: 'unassigned', role: label, laneId: lane.id,
      error: `lane ${lane.id} has no ${role} — assign one with workspace.lanes.reassign`,
    }
  }
  const pane = livePane(input, party.paneId)
  if (!pane) {
    return {
      ok: false, code: 'vacant', role: label, laneId: lane.id,
      error: `the ${role} of ${lane.id} was ${party.name ?? party.paneId} and that pane is gone — nothing is queued behind a pane that does not exist`,
      lastHolder: { paneId: party.paneId, name: party.name ?? null },
      handoff: lane.brief ?? null,
    }
  }
  if (!pane.sessionId) {
    return {
      ok: false, code: 'no-session', role: label, laneId: lane.id,
      error: `the ${role} of ${lane.id} (${pane.name}) has no live session yet`,
      lastHolder: { paneId: party.paneId, name: party.name ?? pane.name },
      handoff: lane.brief ?? null,
    }
  }
  return { ok: true, paneId: pane.paneId, sessionId: pane.sessionId, holder: pane.name, role: label, via: 'lane', laneId: lane.id, dormant: pane.dormant === true }
}

function resolveClaim(input: RosterInput, key: string, label: string): RoleResolution {
  const claim = input.claims.find((c) => c.role === key)
  if (!claim) {
    return {
      ok: false, code: 'unknown-role', role: label,
      error: `no pane holds "${label}" — claim it with workspace.agents.role({ claim: "${label}" }) or address a lane role`,
    }
  }
  const last = claim.history[0]
  const predecessor = claim.paneId
    ? { paneId: claim.paneId, name: claim.holder, since: claim.claimedAt }
    : last
      ? { paneId: last.paneId, name: last.holder, since: last.from }
      : undefined
  if (!claim.paneId) {
    return {
      ok: false, code: 'vacant', role: label,
      error: `"${claim.label}" is vacant${predecessor?.name ? ` — ${predecessor.name} held it last` : ''}`,
      lastHolder: predecessor, handoff: claim.handoff,
    }
  }
  const pane = livePane(input, claim.paneId)
  if (!pane) {
    return {
      ok: false, code: 'vacant', role: label,
      error: `"${claim.label}" was held by ${claim.holder ?? claim.paneId} and that pane is gone`,
      lastHolder: predecessor, handoff: claim.handoff,
    }
  }
  if (!pane.sessionId) {
    return {
      ok: false, code: 'no-session', role: label,
      error: `"${claim.label}" (${pane.name}) has no live session yet`,
      lastHolder: predecessor, handoff: claim.handoff,
    }
  }
  return { ok: true, paneId: pane.paneId, sessionId: pane.sessionId, holder: pane.name, role: label, via: 'claim', dormant: pane.dormant === true }
}

/**
 * Resolve a parsed address against the roster.
 *
 * A bare lane role ("the reviewer") is resolved through the caller's single
 * open lane. With no lane it falls back to a workspace claim of the same name
 * — so "the integrator" reaches the release integrator from a pane that owns
 * nothing — and with SEVERAL open lanes it refuses rather than picking one.
 * Guessing which of three reviewers a ruling was meant for is how a ruling
 * gets sent three times.
 */
export function resolveAddress(input: RosterInput, address: RoleAddress): RoleResolution {
  const label = roleLabel(address)
  if (address.scope === 'lane') {
    const lane = input.lanes.find((r) => r.id === address.laneId)
    if (!lane) return { ok: false, code: 'unknown-role', role: label, laneId: address.laneId, error: `no lane ${address.laneId}` }
    return resolveLaneRole(input, lane, address.role, label)
  }
  if (address.scope === 'workspace') return resolveClaim(input, address.role, label)

  const caller = input.callerPaneId
  const mine = caller ? lanesOf(input.lanes, caller) : []
  if (mine.length === 1) return resolveLaneRole(input, mine[0], address.role, label)
  if (mine.length > 1) {
    const claimed = resolveClaim(input, address.role, label)
    if (claimed.ok) return claimed
    return {
      ok: false, code: 'ambiguous', role: label,
      error: `you are on ${mine.length} open lanes (${mine.map((r) => r.id).join(', ')}) — say which: "${address.role} of ${mine[0].id}"`,
    }
  }
  const claimed = resolveClaim(input, address.role, label)
  if (claimed.ok || claimed.code !== 'unknown-role') return claimed
  return {
    ok: false, code: 'no-lane', role: label,
    error: caller
      ? `"${label}" needs a lane: you hold no open lane, and no pane claims it — write "${address.role} of <laneId>"`
      : `"${label}" needs a lane when the caller is not a pane — write "${address.role} of <laneId>"`,
  }
}

/** Parse and resolve in one step — what the API and MCP doors both call. */
export function resolveRole(input: RosterInput, address: unknown): RoleResolution {
  const parsed = parseRoleAddress(address)
  if (isRoleAddressError(parsed)) {
    return { ok: false, code: 'unknown-role', role: typeof address === 'string' ? address : '', error: parsed.error }
  }
  return resolveAddress(input, parsed)
}

/** Every role the workspace can name, live or vacant — `workspace.agents.role({ list: true })`. */
export function listRoster(input: RosterInput): Array<{
  role: string
  scope: 'lane' | 'workspace'
  laneId?: string
  holder: string | null
  paneId: string | null
  sessionId: string | null
  /** A holder exists and can be delivered to — archived panes included. */
  live: boolean
  /** …but is archived, so delivery wakes it first. */
  dormant: boolean
  handoff: string | null
}> {
  const out: ReturnType<typeof listRoster> = []
  for (const lane of input.lanes) {
    if (!isOpenLane(lane)) continue
    for (const role of ['owner', 'reviewer', 'integrator'] as const) {
      const party = partyOf(lane, role)
      if (!party) continue
      const pane = livePane(input, party.paneId)
      out.push({
        role: `lane:${lane.id}#${role}`, scope: 'lane', laneId: lane.id,
        holder: pane?.name ?? party.name ?? null, paneId: party.paneId,
        sessionId: pane?.sessionId ?? null, live: !!pane?.sessionId, dormant: pane?.dormant === true, handoff: lane.brief ?? null,
      })
    }
  }
  for (const claim of input.claims) {
    const pane = claim.paneId ? livePane(input, claim.paneId) : undefined
    out.push({
      role: claim.role, scope: 'workspace', holder: pane?.name ?? claim.holder,
      paneId: claim.paneId, sessionId: pane?.sessionId ?? null,
      live: !!pane?.sessionId, dormant: pane?.dormant === true, handoff: claim.handoff,
    })
  }
  return out
}
