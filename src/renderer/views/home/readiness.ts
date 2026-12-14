import { useEffect, useRef, useState } from 'react'
import { leaves, type LeafNode } from '../../../shared/splitTree'
import type { TerminalTab } from '../../stores/terminalStore'
import { EMPTY_TIERS, type TierView } from '../../stores/archiveTierStore'
import type { HomeAgent } from '../home-map-model'
import { isLeadGroup, isSideRole, leadMembership } from '../../../shared/lead-membership'
import { isShellPromptTitle } from '../../../shared/title-key'

/**
 * Home's load progression (hr-live-2 §2). The map has one readiness model:
 *
 *   loading   — the saved layout is known (tab store hydrated) but the first full snapshot
 *               (agent panes + runs) has not arrived: a dim skeleton of the saved containers.
 *   hydrating — snapshots arrive while PTYs come up after a restart: containers at full
 *               strength, agents enter staggered in layout order, counts tick up. A group whose
 *               members have not all arrived stays a skeleton (never "0" with an empty box).
 *   live      — every expected agent has arrived, or the hydration budget is spent.
 *
 * Pure decisions here; the map only reads the result. Layout runs once per snapshot batch:
 * the host polls in batches while hydrating, never per agent.
 */
export type HomeReadiness = 'loading' | 'hydrating' | 'live'

/** Hydration budget: from the first paint the map must be live within this. */
export const HYDRATION_BUDGET_MS = 1500
/** 368 (founder, 8 Oct: "I don't see why we're changing shit in the map during start up"): a saved pane that has not reported
 *  keeps its skeleton in its cell until it reports, for up to this long after the first snapshot — not only until the map
 *  goes live. Before, a pane slower than HYDRATION_BUDGET_MS vanished at live (a departure: its group emptied, its project
 *  reflowed and the project's size floor kept the reflow), then came back. Past the hold a pane that never reported is gone,
 *  as any departure. */
export const RESTORE_HOLD_MS = 60_000
/** Enter animation (ms) and the stagger between agents in layout order. */
export const ENTER_MS = 220
export const STAGGER_MS = 20
/** Fast snapshot cadence while hydrating (one layout per batch), and the steady cadence after. */
export const HYDRATING_POLL_MS = 250
export const LIVE_POLL_MS = 5000

export interface ReadinessInput {
  /** The tab store has been hydrated from main (the saved layout's containers are known). */
  tabsHydrated: boolean
  /** Agent panes the saved tabs expect (claude/codex leaves that are not archived). */
  expected: number
  /** Agent panes present in the latest snapshot. */
  arrived: number
  /** At least one full snapshot (agents + runs) has been received. */
  snapshot: boolean
  /** When the first snapshot landed (ms), and now. */
  firstSnapshotAt: number | null
  now: number
  budgetMs?: number
}

export function homeReadiness(i: ReadinessInput): HomeReadiness {
  if (!i.tabsHydrated || !i.snapshot || i.firstSnapshotAt == null) return 'loading'
  if (i.arrived >= i.expected) return 'live'
  if (i.now - i.firstSnapshotAt >= (i.budgetMs ?? HYDRATION_BUDGET_MS)) return 'live'
  return 'hydrating'
}

/** Agent panes the saved tabs will bring up. Archived panes hold no process and never arrive;
 *  view/shell panes are not agents. */
export function expectedAgentPanes(tabs: TerminalTab[]): { total: number; paneIds: Set<string> } {
  const paneIds = new Set<string>()
  for (const tab of tabs) for (const leaf of leaves(tab.tree)) if (isAgentLeaf(leaf)) paneIds.add(leaf.id)
  return { total: paneIds.size, paneIds }
}

const isAgentLeaf = (leaf: LeafNode) => (leaf.paneKind === 'claude' || leaf.paneKind === 'codex' || leaf.paneKind === 'antigravity') && !leaf.archived

/**
 * Placeholders for the saved agent panes that have not reported yet. They carry everything the
 * map model needs to place the card where the real agent will land (pane id, project, group,
 * identity) so the frame is stable from the first paint; the map draws them as skeleton slots and
 * no header counts them. `state: 'pending'` is outside every recorded activity.
 */
/** 514: `tier` is archiveTierStore's view: the tier stamps and the main-lead pick are not on the rows. */
export function pendingAgents(tabs: TerminalTab[], arrived: Iterable<string | undefined>, projectName: (domainId: string | null) => string | null | undefined = () => null, tier: TierView = EMPTY_TIERS): HomeAgent[] {
  const have = new Set(arrived), out: HomeAgent[] = []
  for (const tab of tabs) {
    for (const leaf of leaves(tab.tree)) {
      if (!isAgentLeaf(leaf) || have.has(leaf.id)) continue
      out.push({ sessionId: leaf.id, paneId: leaf.id, tabId: tab.id, projectId: tab.domainId ?? null, projectName: projectName(tab.domainId) ?? null,
        title: leaf.agentIdentity?.name ?? tab.title, agentIdentity: leaf.agentIdentity ?? null, group: tab.group ?? null, cwd: leaf.cwd ?? tab.cwd, state: 'pending', pending: true,
        // 368: what places the card, as `asleepAgents` carries it: a Codex pair's partner (else its skeleton is drawn in "Other
        // agents" and hops beside its lead when it reports) and main's main-lead pick (the Leads cap keeps it first).
        ...(leaf.spawnedByPaneId ? { spawnedBy: leaf.spawnedByPaneId } : {}), ...(tier.mainLead[leaf.id] ? { mainLead: true } : {}),
        ...(leaf.leftLeadAt ? { leftLeadAt: leaf.leftLeadAt } : {}) })
    }
  }
  return out
}

/**
 * 211: the ARCHIVED agent panes, as asleep map members. They come from the saved tabs the renderer already holds (no
 * process, no poll, no IPC): each keeps its project, group and identity, so it draws dimmed where it belongs and a lead
 * asleep still heads its project's Leads. Hiding them made an archived lead vanish from Home without a word.
 */
export function asleepAgents(tabs: TerminalTab[], projectName: (domainId: string | null) => string | null | undefined = () => null, tier: TierView = EMPTY_TIERS): HomeAgent[] {
  const out: HomeAgent[] = []
  for (const tab of tabs) {
    const all = leaves(tab.tree)
    for (const leaf of all) {
      if ((leaf.paneKind !== 'claude' && leaf.paneKind !== 'codex' && leaf.paneKind !== 'antigravity') || !leaf.archived) continue
      const name = leaf.userTitle ?? (tab.userRenamed && all.length === 1 ? tab.title : undefined) ?? leaf.agentIdentity?.name ?? leaf.title ?? tab.title
      out.push({ sessionId: leaf.sessionId, paneId: leaf.id, tabId: tab.id, projectId: tab.domainId ?? null, projectName: projectName(tab.domainId) ?? null,
        title: leaf.userTitle ?? leaf.title ?? tab.title, displayName: name, agentIdentity: leaf.agentIdentity ?? null, group: tab.group ?? null,
        cwd: leaf.cwd ?? tab.cwd, state: 'asleep', asleep: true, ...(leaf.formerSessionIds?.length ? { formerSessionIds: leaf.formerSessionIds } : {}),
        // 335 r6 (R5-F3): who spawned it, so an asleep pair keeps its partner with no receipt (lead-placement reads `spawnedBy`).
        ...(leaf.spawnedByPaneId ? { spawnedBy: leaf.spawnedByPaneId } : {}),
        // 266: what the fold rule reads (home/fold-rule.ts): when it went to sleep, whether its work is finished, whether it leads.
        ...(leaf.lastWorkAt ? { lastWorkAt: leaf.lastWorkAt } : {}),
        // 335 r4: main's main-lead pick, and whether the human archived it by hand (then it stays archived).
        ...(tier.mainLead[leaf.id] ? { mainLead: true } : {}), ...(leaf.archived!.reason === 'manual' ? { archivedByHand: true } : {}),
        archivedAt: leaf.archived!.at, retired: leaf.archived!.reason === 'retire' || !!leaf.archived!.rotatedTo,
        // 319: asleep past the Archived-tier window with nothing keeping it (main's tier pass stamps it).
        ...(tier.tierAt[leaf.id] ? { archivedTier: true } : {}), ...(leaf.permaAgentId ? { perma: true } : {}), ...(leaf.leftLeadAt ? { leftLeadAt: leaf.leftLeadAt } : {}),
        asleepLead: leadMembership({ group: tab.group, agentIdentity: leaf.agentIdentity, spawnedBy: leaf.spawnedByPaneId }) !== null || (leaf.fleetRole === 'chief' && !isSideRole(leaf.agentIdentity)) })
    }
  }
  return out
}

/**
 * 211c: a Lead-group tab whose pane is a bare SHELL (its agent exited, or a restart brought the shell back without its
 * conversation) is still the project's lead. It heads its project's Leads as "Lead · no agent running", with Open and
 * a Resume that finds its conversation on click. From the saved tabs (no process, no poll); a tab that holds any agent
 * pane is that agent's, and a sign-in or archived pane is never one.
 */
export function leadShellAgents(tabs: TerminalTab[], projectName: (domainId: string | null) => string | null | undefined = () => null): HomeAgent[] {
  const out: HomeAgent[] = []
  for (const tab of tabs) {
    if (!isLeadGroup(tab.group) || tab.region) continue
    const all = leaves(tab.tree)
    if (all.some(l => l.paneKind === 'claude' || l.paneKind === 'codex' || l.paneKind === 'antigravity')) continue
    const shells = all.filter(l => (l.paneKind ?? 'shell') === 'shell' && !l.archived && !l.signInFor)
    const leaf = shells.find(l => l.id === tab.activePaneId) ?? shells[0]
    if (!leaf) continue
    const shown = [leaf.userTitle, leaf.title, tab.title].map(t => t?.trim()).find(t => !!t && !isShellPromptTitle(t))
    out.push({ sessionId: leaf.sessionId, paneId: leaf.id, tabId: tab.id, projectId: tab.domainId ?? null, projectName: projectName(tab.domainId) ?? null,
      title: shown ?? 'Lead', displayName: shown ?? 'Lead', group: tab.group ?? null, cwd: leaf.cwd ?? tab.cwd, state: 'no-agent', noAgent: true })
  }
  return out
}

/** Layout order for the stagger: top-to-bottom, left-to-right, so the map fills the way it reads. */
export function enterOrder(nodes: Array<{ id: string; x: number; y: number }>): Map<string, number> {
  const sorted = [...nodes].sort((a, b) => a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : 1))
  return new Map(sorted.map((n, i) => [n.id, i]))
}

export interface Arrival { at: number; order: number; quiet?: true }

/**
 * Which agents are entering (first seen this session, animation still running) and which are
 * leaving (gone from the model, kept for the exit animation). Entering agents in one batch share
 * the batch's start time and take their stagger from layout order within the batch, so a restart
 * fills the map in reading order and a late arrival enters alone.
 */
const wallClock = () => Date.now()

/** 368: `quiet(id)`: a card RESTORED at startup (its skeleton held the cell, or it reported before the map went live) fades in
 *  where it stands — opacity only, no scale, no stagger; only an agent that is new to the map pops in. */
export function useArrivals(nodes: Array<{ id: string; x: number; y: number }>, ready: boolean, now: () => number = wallClock, quiet: (id: string) => boolean = () => false) {
  const seen = useRef(new Map<string, Arrival>())
  const [leaving, setLeaving] = useState<Map<string, { at: number; node: { id: string; x: number; y: number } }>>(new Map())
  const known = useRef(new Map<string, { id: string; x: number; y: number }>())
  // Agents present now that were never seen: one batch, staggered in layout order.
  const fresh = ready ? nodes.filter(n => !seen.current.has(n.id)) : []
  if (fresh.length) {
    const t = now(), order = enterOrder(fresh)
    for (const n of fresh) seen.current.set(n.id, { at: t, order: order.get(n.id)!, ...(quiet(n.id) ? { quiet: true } : {}) })
  }
  for (const n of nodes) known.current.set(n.id, n)
  useEffect(() => {
    if (!ready) return
    const present = new Set(nodes.map(n => n.id)), t = now()
    const gone = [...seen.current.keys()].filter(id => !present.has(id))
    if (!gone.length) return
    setLeaving(prev => { const next = new Map(prev); for (const id of gone) { const node = known.current.get(id); if (node) next.set(id, { at: t, node }); seen.current.delete(id); known.current.delete(id) } return next })
  }, [nodes, ready, now])
  // Ghosts are dropped once their exit has played; the prune is scheduled from the ghost set itself, so a re-render never cancels it.
  useEffect(() => {
    if (!leaving.size) return
    const timer = setTimeout(() => { const t = now(); setLeaving(prev => { const next = new Map([...prev].filter(([, l]) => t - l.at < ENTER_MS)); return next.size === prev.size ? prev : next }) }, ENTER_MS + 50)
    return () => clearTimeout(timer)
  }, [leaving, now])
  return {
    /** Enter animation parameters for a node, or null once it has settled. */
    entering: (id: string): { delayMs: number; quiet?: true } | null => {
      const a = seen.current.get(id)
      if (!a) return null
      const delay = a.quiet ? 0 : a.order * STAGGER_MS
      return now() - a.at < delay + ENTER_MS ? { delayMs: delay, ...(a.quiet ? { quiet: true as const } : {}) } : null
    },
    leaving: [...leaving.values()].map(l => l.node),
  }
}
