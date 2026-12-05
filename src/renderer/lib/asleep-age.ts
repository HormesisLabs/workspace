/**
 * 674 (founder 20 Nov: "we need to hide asleep agents based on how long they've been asleep, correct?"; PM ruling 2): ONE
 * age rule for asleep agents, read by Home's fold (`views/home/fold-rule.ts`) and the sidebar's "Asleep" row
 * (`layouts/WorkspaceLayout.tsx`), so the two never disagree about the same pane.
 *   - asleep < 24 h: as before 674 (Home: a lead or a pane in use is a card, the rest sit behind the project's ☾ chip unless
 *     a setting shows them; sidebar: in its group with the moon);
 *   - asleep ≥ 24 h: behind ONE "+N asleep" place per project (Home: the ☾ chip; sidebar: the collapsed "Asleep" row); a
 *     real lead only when its project has no live agent, or once asleep a week (`LEAD_FOLDS_AFTER_MS`, founder's pick);
 *   - the archive view (sidebar "Archived", the drawer's Archived list) is main's tier, 7 days by default
 *     (`main/services/settings.ts` ARCHIVE_TIER_HOURS_DEFAULT), and it never takes a lead (645).
 * Never folded by age (Home: `views/AgentInteractions.tsx` openPanes; sidebar: `stores/never-fold.ts`): a pane with a pending judge card, a question or held ask, an undelivered message,
 * an open lane it owns or reviews (732: one that moved within the day; 733: the owner of a lane's Needs-you row at any age),
 * a hand-off it still owes or is owed (733: `shared/handoff-owed.ts`), a permanent agent, and its project's main lead
 * (founder 6 Oct, 335 r4). 732: a pane suspended until shown (no process, not archived) is aged like an archived one, from
 * its last work or the human's last touch of its tab. Pure.
 */
import type { LaneRecord } from '../../shared/lanes'
import { isSideRole, leadMembership, type LeadIdentityLike } from '../../shared/lead-membership'
import { laneNeedsYouOwner } from '../views/home/lane-rows'

export const ASLEEP_FOLD_MS = 24 * 3_600_000

/** Asleep at least the fold age (its archive stamp, `leaf.archived.at`). */
export const asleepLong = (archivedAt: number | undefined, now: number): boolean =>
  archivedAt != null && archivedAt <= now && now - archivedAt >= ASLEEP_FOLD_MS

/** Lane states while the lane is in flight (lanes/machine.ts OWNER_BUSY): its owner and its assigned reviewers are on it.
 *  A passed or staged lane waits on its lead to stage or ship: on the founder's 20 Nov data, keeping its parties too would
 *  have put 33 BirdBite and 29 Workspace panes asleep for days back on the map. */
const IN_FLIGHT = new Set(['assigned', 'working', 'delivered', 'reviewing', 'failed', 'escalated'])

/** 732 (founder 1 Dec: "for BirdBite i see about a million past agents"): how long an in-flight lane keeps its parties
 *  after it last moved. Measured on his app: 51 of 57 lanes in an in-flight state had not moved for a day or more (the
 *  BirdBite ones 8 to 41 days: abandoned, never dropped), and their archived parties were 16 of his 25 BirdBite cards. A
 *  lane that sat a day in one state with nobody moving it is no longer work in flight for the map or the sidebar; it stays
 *  on the lead's lane board, and its parties stay one click away (the ☾ drawer, the Asleep row, search). The age rule's day. */
export const LANE_KEEPS_MS = ASLEEP_FOLD_MS

/** When a lane last moved: its state change or any update (a re-brief, a new round), whichever is later. Undefined when
 *  it carries neither clock. */
export function laneMovedAt(l: Pick<LaneRecord, 'stateSince' | 'updatedAt'>): number | undefined {
  const at = Math.max(...[l.stateSince, l.updatedAt].filter((t): t is number => typeof t === 'number' && Number.isFinite(t)))
  return Number.isFinite(at) ? at : undefined
}

/** The panes an in-flight lane keeps visible: its owner and its assigned reviewers (r2, review: a working lane's reviewer
 *  folded while its owner stayed), for `LANE_KEEPS_MS` after the lane last moved (732). A lane with no clock keeps, as
 *  before. A reviewer not yet picked (`pending:reviewer`) is no pane. */
export function laneCardPanes(lanes: readonly LaneRecord[], now: number): string[] {
  const out: string[] = []
  for (const l of lanes) {
    if (!IN_FLIGHT.has(l.state)) continue
    // 733d review: an escalated lane only waits; its updates are ask hand-overs (`LaneService.setAsk` stamps updatedAt
    // when the lead takes or re-raises the ask), not work. It moved when it escalated; a reopen or a repoint changes its
    // state. So a stale escalated lane keeps only the owner its Needs-you row names, and nobody once the lead holds it.
    const moved = l.state === 'escalated' && Number.isFinite(l.stateSince) ? l.stateSince : laneMovedAt(l)
    if (moved != null && now - moved >= LANE_KEEPS_MS) {
      // 733 (Codex RC355 review, required 2): a lane still waiting on the founder keeps its Needs-you row however stale it
      // is, so the owner that row names stays too, on Home and in the sidebar (both read this), for as long as he can
      // answer. An automatic lane's ask goes to its lead (no row), and one its lead holds has none either (389 r3).
      const owner = laneNeedsYouOwner(l)
      if (owner) out.push(owner)
      continue
    }
    for (const p of [l.owner, l.reviewer, l.additionalReviewer]) if (p?.paneId && !p.paneId.startsWith('pending:')) out.push(p.paneId)
  }
  return out
}

/** The facts the age rule reads about one asleep pane. */
export interface AsleepAgeFacts {
  now: number
  archivedAt?: number
  /** A real lead (`shared/lead-membership.ts`), main or not. */
  lead: boolean
  /** Its project's main lead (main's pick, `archiveTierStore`). */
  isMainLead?: boolean
  perma?: boolean
  /** Its project has an agent with a process (live, starting or restoring). */
  projectLive: boolean
  /** Something waits on it (`laneCardPanes`, a judge card, a question, a held ask, an undelivered message). */
  open: boolean
}

/** The founder's pick on card c759faa9 (20 Nov 12:50Z, "Leads asleep over a week fold too"): a real lead asleep a week
 *  folds even while its project is live. The main lead, a pinned pane and open work never do. null would be the PM's
 *  first ruling: a real lead folds only once its project has no live agent. */
export const LEAD_FOLDS_AFTER_MS: number | null = 7 * 24 * 3_600_000

/** Folded by age: asleep ≥ 24 h with nothing that keeps it, and, for a real lead, no live agent in its project (or asleep
 *  past `LEAD_FOLDS_AFTER_MS` when that is set). */
export function foldedByAge(f: AsleepAgeFacts, leadFoldsAfterMs: number | null = LEAD_FOLDS_AFTER_MS): boolean {
  if (f.open || f.perma || f.isMainLead) return false
  if (!asleepLong(f.archivedAt, f.now)) return false
  return !f.lead || !f.projectLive || (leadFoldsAfterMs != null && f.now - f.archivedAt! >= leadFoldsAfterMs)
}

/** The part of a leaf the sidebar's rule reads. */
interface AsleepLeaf {
  id: string
  sessionId?: string
  archived?: { at: number } | null
  /** 335 r2: its last genuine work (persisted by main, never moved back). */
  lastWorkAt?: number
  agentIdentity?: LeadIdentityLike | null
  spawnedByPaneId?: string
  fleetRole?: 'chief' | 'worker'
  permaAgentId?: string
}

/** 732: since when a pane suspended until shown (no process, not archived: 270 r2) has been asleep: its last genuine work or
 *  the human's last touch of its tab, whichever is later. Undefined when neither is known: no age, so it never folds by age.
 *  Measured 1 Dec: 67 of the 140 rows in BirdBite's sidebar groups were such panes (57 idle over a week); the rule below only
 *  looked at archived tabs, so they never left their group. */
export function suspendedSince(leaf: Pick<AsleepLeaf, 'lastWorkAt'>, tab: { lastInteractionAt?: number }): number | undefined {
  const at = Math.max(leaf.lastWorkAt ?? 0, tab.lastInteractionAt ?? 0)
  return at > 0 ? at : undefined
}

/** 674: a tab with no agent process goes to its project's collapsed "Asleep" row when every agent it stands for is folded
 *  by age. `agents`: its archived agent leaves, or (732) its agent leaves when each is archived or in `suspended` (session
 *  ids of panes suspended until shown); a suspended one is asleep since `suspendedSince`. `neverFold`: `stores/never-fold.ts`;
 *  `mainLeadPick`: main's pick (`archiveTierStore`); `projectLive`: the project has an agent leaf that is not archived. */
export function inAsleepRow(tab: { group?: string | null; lastInteractionAt?: number }, agents: readonly AsleepLeaf[], f: { now: number; neverFold: ReadonlySet<string>; mainLeadPick: Readonly<Record<string, unknown>>; projectLive: boolean; suspended?: ReadonlySet<string> }): boolean {
  return agents.length > 0 && agents.every(l => {
    const lead = leadMembership({ group: tab.group, agentIdentity: l.agentIdentity, spawnedBy: l.spawnedByPaneId }) !== null || (l.fleetRole === 'chief' && !isSideRole(l.agentIdentity))
    // 732 r2 (review): a suspended real lead never folds (brief 732: leads always stay visible). The archived-lead week
    // (founder pick c759faa9) stays what it was: for archived leads only.
    if (lead && !l.archived) return false
    return foldedByAge({ now: f.now, archivedAt: asleepAt(l, tab, f.suspended), projectLive: f.projectLive, open: f.neverFold.has(l.id), isMainLead: !!f.mainLeadPick[l.id], perma: !!l.permaAgentId, lead })
  })
}

/** One sleeper's age stamp for the rule: when it was archived, else (732) when a suspended pane went quiet. A pane with a
 *  process has none. */
export function asleepAt(l: AsleepLeaf, tab: { lastInteractionAt?: number }, suspended: ReadonlySet<string> | undefined): number | undefined {
  if (l.archived) return l.archived.at
  return l.sessionId && suspended?.has(l.sessionId) ? suspendedSince(l, tab) : undefined
}

/** 674 r2 (review): the next moment one of these sleepers crosses an age threshold (a day; a week for a lead), after `now`,
 *  or null. A mounted view sets one timer to it, so a sleeper folds at its age with no other change to wake the view. */
export function nextAgeChange(archivedAts: Iterable<number | undefined>, now: number, leadFoldsAfterMs: number | null = LEAD_FOLDS_AFTER_MS): number | null {
  let next: number | null = null
  for (const at of archivedAts) {
    if (at == null) continue
    for (const t of [at + ASLEEP_FOLD_MS, ...(leadFoldsAfterMs != null ? [at + leadFoldsAfterMs] : [])]) if (t > now && (next == null || t < next)) next = t
  }
  return next
}
