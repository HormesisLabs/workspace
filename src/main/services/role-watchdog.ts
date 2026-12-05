/**
 * The watchdog: a role whose holder no longer exists gets a successor, and
 * the fleet is TOLD.
 *
 * On 21 Sep the release integrator's pane vanished overnight and nobody
 * noticed for hours; ten finished patches queued behind a role that did not
 * exist. Three subsystems were watching that pane and not one of them asked
 * the question that mattered:
 *
 *   - `context-caps` watches an agent's CONTEXT SIZE and rotates at a
 *     boundary. A pane that dies is not over its cap; it is simply gone.
 *   - the lanes stall ticker watches a LANE'S CLOCK. A lane whose reviewer no
 *     longer exists does go stalled — after 45 minutes, and the remedy is an
 *     escalation to a human, not a successor.
 *   - `perma-agents` watches a DEFINITION's liveness artifact, for the handful
 *     of agents that have a definition file. A lane's reviewer has none.
 *
 * Nobody asked: *does the pane holding this role still exist?* This module
 * asks it, every sweep.
 *
 * The decision half here is pure. The acting half (`role-watchdog-host`)
 * spawns the successor and re-binds through the verbs that already exist —
 * `LaneService.rebindParty` for a lane's cast, `RoleRegistry.claim` for a
 * workspace role — because the machinery for succession was already written,
 * and wired to exactly one door: a planned context rotation.
 */

import type { RoleClaim } from '../../shared/agent-roles'

/** One role, as `listRoster` reports it. */
export interface WatchedRole {
  role: string
  scope: 'lane' | 'workspace'
  laneId?: string
  holder: string | null
  paneId: string | null
  sessionId: string | null
  /** A holder exists and can be delivered to — archived panes included. */
  live: boolean
  /** …but is archived. Dormant is NOT vacant: delivery wakes it. */
  dormant: boolean
  handoff: string | null
  /**
   * The claimed pane is gone, but some pane still runs the claim's provider
   * conversation — and which one is ambiguous (two panes on one conversation),
   * so the claim was not moved. The agent is alive: NOT vacant. A successor
   * here would be an impostor next to the living holder.
   */
  conversationHeld?: boolean
}

export interface WatchdogState {
  /** Role → when it was first seen with no holder. Vacancy must PERSIST. */
  vacantSince: Map<string, number>
  /** Role → when a successor was last spawned for it. */
  respawnedAt: Map<string, number>
}

export const newWatchdogState = (): WatchdogState => ({ vacantSince: new Map(), respawnedAt: new Map() })

export interface WatchdogPolicy {
  /**
   * How long a role must be unheld before a successor is spawned.
   *
   * The whole risk of this module is mistaking a PAUSE for a DEATH. A pane
   * respawns on restart, on suspension-to-journal, on a theme change, on the
   * human hitting Restart — and for a moment in each case it holds no live
   * session. A successor spawned into that moment is a duplicate agent with
   * the same name racing the original for the same lane, which is a worse
   * failure than the one being fixed. So: vacancy must be observed
   * CONTINUOUSLY for this long before anyone is replaced.
   */
  graceMs: number
  /** No second successor for the same role within this window, whatever
   *  happens — a spawn that fails to take must not become a spawn loop. */
  cooldownMs: number
  /** Per sweep, counted in PANES (a successor), not roles — one pane's five
   *  lane roles are one succession. A fleet that lost ten panes at once
   *  respawns over several sweeps rather than spawning ten in one tick. */
  maxPerSweep: number
}

export const WATCHDOG_DEFAULTS: WatchdogPolicy = {
  // Comfortably longer than a pane respawn (seconds) and a suspend→wake, and
  // short enough that a vanished integrator is replaced within one coffee.
  graceMs: 3 * 60_000,
  cooldownMs: 15 * 60_000,
  maxPerSweep: 2,
}

/** One role a dead pane held. */
export interface VacantRole {
  role: string
  scope: 'lane' | 'workspace'
  laneId?: string
  handoff: string | null
  vacantForMs: number
}

/**
 * ONE dead pane, and EVERY role it held.
 *
 * Not one vacancy per role. A pane commonly holds a role on several lanes at
 * once — the release integrator is the integrator party of every passed lane
 * simultaneously — and `listRoster` emits one row per lane × party. Treating
 * those as independent vacancies spawns one successor per row, while
 * `rebindParty` moves EVERY lane off the dead pane on the first succession.
 * The second successor is then a stray pane that is briefed and announced as
 * holding a lane already bound to the first: two panes, same name, same
 * claimed role — the exact outcome this module's grace period exists to
 * prevent, arriving by a different route. (the agent, review of 21:0x.)
 *
 * So the unit of succession is the PANE. One successor, one `rebindParty`,
 * one brief, one announcement, however many roles rode on it.
 */
export interface Vacancy {
  /** The dead pane these roles were bound to. Null when it was never known. */
  lastPaneId: string | null
  /** Who held them last, for the brief and the announcement. */
  lastHolder: string | null
  /** Every role that pane held, longest-vacant first. */
  roles: VacantRole[]
  /** The longest-vacant role: what the brief and the announcement lead with. */
  role: string
  scope: 'lane' | 'workspace'
  laneId?: string
  /** The file the successor reads. A pointer; may be null, and the
   *  announcement says so rather than pretending otherwise. */
  handoff: string | null
  vacantForMs: number
}

/**
 * Which roles need a successor NOW. Pure: the caller supplies the roster, the
 * state and the clock, and gets back the list plus the state to keep.
 *
 * `vacantSince` is only cleared when a role is seen HELD again — so a role
 * that flickers in and out of the roster does not restart its grace period
 * each sweep. An agent that is truly gone stays gone; one that is restarting
 * comes back and clears it.
 */
export function pickVacancies(
  roles: readonly WatchedRole[],
  state: WatchdogState,
  now: number,
  policy: WatchdogPolicy = WATCHDOG_DEFAULTS,
): { vacancies: Vacancy[]; state: WatchdogState } {
  const vacantSince = new Map(state.vacantSince)
  const respawnedAt = new Map(state.respawnedAt)
  const seen = new Set<string>()
  // Grouped by the DEAD PANE, because that is the unit of succession. A role
  // whose pane was never known cannot be grouped with anything and stands
  // alone under its own key.
  const byPane = new Map<string, { lastPaneId: string | null; lastHolder: string | null; roles: VacantRole[] }>()

  for (const r of roles) {
    seen.add(r.role)
    // Dormant counts as held: an archived pane wakes on delivery. So does a
    // conversation some pane still runs.
    if (r.live || r.dormant || r.conversationHeld) {
      vacantSince.delete(r.role)
      continue
    }
    const since = vacantSince.get(r.role) ?? now
    vacantSince.set(r.role, since)
    const vacantForMs = now - since
    if (vacantForMs < policy.graceMs) continue
    const last = respawnedAt.get(r.role)
    if (last !== undefined && now - last < policy.cooldownMs) continue
    const key = r.paneId ?? `role:${r.role}`
    const group = byPane.get(key) ?? { lastPaneId: r.paneId, lastHolder: r.holder, roles: [] }
    group.roles.push({ role: r.role, scope: r.scope, laneId: r.laneId, handoff: r.handoff, vacantForMs })
    // Any holder name the roster still remembers beats none.
    group.lastHolder ??= r.holder
    byPane.set(key, group)
  }

  const ready: Vacancy[] = [...byPane.values()].map((g) => {
    // Longest-vacant role leads: it is the one the fleet has waited on, and a
    // handoff pointer is preferred over none when the group has both.
    const sorted = [...g.roles].sort((a, b) => b.vacantForMs - a.vacantForMs)
    const primary = sorted.find((r) => r.handoff) ?? sorted[0]
    return {
      lastPaneId: g.lastPaneId, lastHolder: g.lastHolder, roles: sorted,
      role: primary.role, scope: primary.scope, laneId: primary.laneId,
      handoff: primary.handoff, vacantForMs: sorted[0].vacantForMs,
    }
  })

  // A role that has left the roster entirely (its lane closed, its claim was
  // deleted) is not vacant — it is over. Forget it rather than watching a
  // ghost forever.
  for (const key of [...vacantSince.keys()]) if (!seen.has(key)) vacantSince.delete(key)
  for (const key of [...respawnedAt.keys()]) if (!seen.has(key)) respawnedAt.delete(key)

  // Longest-vacant first: the role the fleet has been blocked on goes first.
  ready.sort((a, b) => b.vacantForMs - a.vacantForMs)
  return { vacancies: ready.slice(0, policy.maxPerSweep), state: { vacantSince, respawnedAt } }
}

/** Mark a respawn, so the cooldown holds even if the successor never takes. */
export function recordRespawn(state: WatchdogState, role: string, now: number): WatchdogState {
  const respawnedAt = new Map(state.respawnedAt)
  respawnedAt.set(role, now)
  // The successor is not yet in the roster snapshot the next sweep reads, so
  // clear the vacancy here: the cooldown, not the grace timer, is what holds
  // the second spawn off.
  const vacantSince = new Map(state.vacantSince)
  vacantSince.delete(role)
  return { vacantSince, respawnedAt }
}

const minutes = (ms: number): string => {
  const m = Math.round(ms / 60_000)
  return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`
}

/**
 * The brief typed into the successor. POINTERS ONLY and short, the same rule
 * the lane briefs follow: a handoff that must be pasted into a terminal to
 * survive has already failed, because the pane it was pasted into is the thing
 * that keeps disappearing.
 */
export const roleName = (r: { role: string; scope: 'lane' | 'workspace'; laneId?: string }): string =>
  r.scope === 'lane' ? `${r.role.split('#')[1]} of lane ${r.laneId}` : r.role

export function successorBrief(v: Vacancy, successorName: string): string {
  const what = roleName(v)
  const others = v.roles.filter((r) => r.role !== v.role)
  const lines = [
    others.length
      // Every role rode one succession, so the successor is told ALL of them
      // in the one brief it gets. A role it does not know it holds is a role
      // nobody answers for.
      ? `You are ${successorName}, and you now hold ${v.roles.length} roles that moved together: ${v.roles.map(roleName).join(', ')}.`
      : `You are ${successorName}, and you now hold ${what}.`,
    v.lastHolder
      ? `${v.lastHolder} held it until their pane stopped existing ${minutes(v.vacantForMs)} ago.`
      : `Its previous holder's pane stopped existing ${minutes(v.vacantForMs)} ago.`,
    v.handoff
      ? `Read ${v.handoff} first — that is the state you inherit.`
      : `There is NO handoff file for this role. Say so in your first message and reconstruct from the lane record before acting.`,
    v.roles.some((r) => r.scope === 'lane')
      ? `Lanes bound to you now: ${[...new Set(v.roles.filter((r) => r.scope === 'lane').map((r) => r.laneId))].join(', ')} — workspace.lanes.get({ id }) for state, round and artifacts.`
      : `workspace.agents.role() shows the roster; the work queued behind ${others.length ? 'these roles' : 'this role'} is yours.`,
    `Anyone addressing ${others.length ? 'any of those' : `"${what}"`} now reaches you. Post one line to the Orchestrator inbox when you have read the handoff.`,
  ]
  return lines.join(' ')
}

/** The line written to the announce file. One line, names the predecessor. */
export function announcement(v: Vacancy, successorName: string, at: Date): string {
  const hh = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
  const who = v.lastHolder ? `${v.lastHolder}'s pane` : 'its holder'
  const from = v.handoff ? `from ${v.handoff}` : 'with NO handoff file — it will say so and reconstruct from the lane record'
  // ONE line per succession, naming every role that moved. Five lines for one
  // dead pane would read as five incidents, which is its own kind of silence.
  const what = v.roles.length > 1
    ? `${v.roles.length} roles held by one pane (${v.roles.map(roleName).join(', ')}) were`
    : `${roleName(v)} was`
  const holds = v.roles.length > 1 ? 'now holds them all' : 'now holds it'
  return `## ${hh} role watchdog → Orchestrator: ${what} vacant ${minutes(v.vacantForMs)} (${who} is gone). ${successorName} ${holds}, briefed ${from}.`
}

/** A claim the registry can store for a workspace role's successor. */
export type SuccessorClaim = Pick<RoleClaim, 'role' | 'handoff' | 'announce'>
