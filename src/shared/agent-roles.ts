/**
 * Role addressing — "the reviewer", not `sess_9f3a…`.
 *
 * A message today is addressed to a PTY session id: a property of a process.
 * Processes rotate, are suspended, crash and are retired, and every one of
 * those events silently invalidates every id anybody wrote down. On 21 Sep a
 * lane owed three rulings by a pane that had been retired, ten finished
 * patches queued behind a release integrator whose pane had vanished
 * overnight, and one ruling had to be sent three times to three successive
 * panes. No work was lost — patches and handoffs are files — but a day of
 * delivery was.
 *
 * A ROLE is a property of the work, not of the process doing it. This module
 * is the pure half of addressing one: the grammar an agent may write, parsed
 * into something the workspace can resolve against whoever holds that role
 * NOW. Resolution itself lives in `main/services/lanes/roster.ts`, because it
 * needs the lane store and the live pane list; nothing here touches either.
 *
 * The grammar is deliberately tiny — four forms, no fuzzy matching. An
 * address that does not parse is an error the caller sees immediately, which
 * is the opposite of the failure this lane exists for: a message that looks
 * delivered and is not.
 */

import { LANE_ROLES, type LaneRole } from './lanes'

/** `owner`, `reviewer`, `integrator` — the cast a lane record already names. */
export const isLaneRole = (v: string): v is LaneRole => (LANE_ROLES as readonly string[]).includes(v)

export type RoleAddress =
  /** `lane:180/fleet-continuity#reviewer`, or "reviewer of 180/fleet-continuity". */
  | { scope: 'lane'; laneId: string; role: LaneRole; text: string }
  /** A bare lane role — "the reviewer". Resolved through the caller's own open lane. */
  | { scope: 'lane-implicit'; role: LaneRole; text: string }
  /** Anything else — "release integrator", "PM". A workspace-wide role someone claims. */
  | { scope: 'workspace'; role: string; text: string }

export interface RoleAddressError {
  error: string
}

export const isRoleAddressError = (v: RoleAddress | RoleAddressError): v is RoleAddressError =>
  typeof (v as RoleAddressError).error === 'string'

/** Role keys are compared normalized, so "Release Integrator", "release
 *  integrator" and "the release-integrator" are one role and not three. */
export function normalizeRoleKey(input: string): string {
  return input
    .trim()
    .toLocaleLowerCase('en-US')
    .replace(/^the\s+/, '')
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9:/.-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** A lane id as `LANE_ID` allows it: letters, digits and `. _ / -`. */
const LANE_ID_CHARS = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/

/**
 * Parse an address an agent wrote. Four forms, in the order they are tried:
 *
 *   `lane:<laneId>#<role>`        the canonical form, unambiguous
 *   `<role> of [lane] <laneId>`   "integrator of 180/fleet-continuity"
 *   `the <role>` / `<role>`       a bare lane role — needs the caller's lane
 *   anything else                 a workspace role key
 *
 * Returns an error rather than a guess whenever a form is recognisable but
 * malformed (`lane:…` with no role, a lane role with an unusable lane id) —
 * a wrong guess here delivers someone's ruling to the wrong pane.
 */
export function parseRoleAddress(input: unknown): RoleAddress | RoleAddressError {
  if (typeof input !== 'string') return { error: 'role: expected a string' }
  const text = input.trim()
  if (!text) return { error: 'role: required, e.g. "reviewer", "integrator of 180/fleet-continuity" or "release integrator"' }
  if (text.length > 200) return { error: 'role: over 200 chars — an address, not a brief' }

  // lane:<id>#<role>
  const canonical = /^lane:(.+)#([A-Za-z]+)$/.exec(text)
  if (canonical) {
    const laneId = canonical[1].trim()
    const role = normalizeRoleKey(canonical[2])
    if (!LANE_ID_CHARS.test(laneId)) return { error: `role: "${laneId}" is not a lane id (letters, digits, . _ / -)` }
    if (!isLaneRole(role)) return { error: `role: a lane has an ${LANE_ROLES.join(', an ')} — not "${canonical[2]}"` }
    return { scope: 'lane', laneId, role, text }
  }
  if (/^lane:/i.test(text)) return { error: `role: "${text}" names a lane but no role — write lane:<id>#reviewer` }

  // <role> of [lane] <laneId>
  const ofLane = /^(?:the\s+)?([A-Za-z]+)\s+of\s+(?:lane\s+)?(\S+)$/i.exec(text)
  if (ofLane) {
    const role = normalizeRoleKey(ofLane[1])
    const laneId = ofLane[2].trim()
    if (isLaneRole(role)) {
      if (!LANE_ID_CHARS.test(laneId)) return { error: `role: "${laneId}" is not a lane id (letters, digits, . _ / -)` }
      return { scope: 'lane', laneId, role, text }
    }
    // "owner of the release" and the like: not a lane role, so a workspace key.
    return { scope: 'workspace', role: normalizeRoleKey(text), text }
  }

  const bare = normalizeRoleKey(text)
  if (!bare) return { error: `role: "${text}" normalizes to nothing` }
  if (isLaneRole(bare)) return { scope: 'lane-implicit', role: bare, text }
  return { scope: 'workspace', role: bare, text }
}

/** How a role reads in a brief, an inbox line or an error. */
export function roleLabel(address: RoleAddress): string {
  switch (address.scope) {
    case 'lane': return `${address.role} of ${address.laneId}`
    case 'lane-implicit': return `the ${address.role}`
    case 'workspace': return address.role
  }
}

// ── The workspace-wide registry's record ───────────────────────────────────

/**
 * A role no lane names: the release integrator, a PM, a lane's *owner* in the
 * "owner of lane X" sense once its lane is closed. A lane's cast lives in the
 * lane record and is rebound by `LaneService.rebindParty`; this is for the
 * roles that have nowhere else to live, and today have nowhere at all.
 */
export interface RoleClaim {
  /** Normalized key — the address. */
  role: string
  /** As the holder claimed it, for humans: "Release Integrator". */
  label: string
  /** Pane identity, not session: it survives a respawn, an archive and a wake. */
  paneId: string | null
  /** Last known PTY session id, refreshed from the pane on every read. */
  sessionId: string | null
  /** Display name of the holder at claim time. */
  holder: string | null
  projectId: string | null
  claimedAt: number
  /** Vacant since — set when the holder released it or was found gone. */
  vacatedAt: number | null
  /**
   * The file a successor reads to take this role over. A POINTER, never
   * content: the whole point of a handoff is that it outlives the pane, and a
   * brief pasted into a terminal does not.
   */
  handoff: string | null
  /** Where a vacancy and its successor are announced (an INBOX path). */
  announce: string | null
  /** Most recent holders first, capped — enough to name a predecessor. */
  history: Array<{ paneId: string; holder: string | null; from: number; to: number }>
  /**
   * The provider conversation the holder was running, recorded while its pane
   * existed. The pane is replaceable; the conversation IS the agent. When the
   * claimed pane is gone but another pane still runs this conversation (a
   * Codex PM resumed into a new pane), the role follows the conversation
   * instead of being declared vacant. Absent on claims made before 191.
   */
  conversation?: RoleConversation | null
}

/** An exact provider conversation root — never a title, cwd or name. */
export interface RoleConversation {
  provider: 'claude' | 'codex'
  root: string
}

export const sameConversation = (a: RoleConversation | null | undefined, b: RoleConversation | null | undefined): boolean =>
  !!a && !!b && a.provider === b.provider && a.root.toLowerCase() === b.root.toLowerCase()

export const ROLE_HISTORY_MAX = 8

export const roleIsVacant = (claim: RoleClaim): boolean => !claim.paneId
