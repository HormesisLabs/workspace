/** 266 (founder 30 Sep, "we see a ton of agents and can't rearrange"; then "still a million agents"): which agents the map
 *  draws as cards. Since 215 every archived leaf was a card (568 against 33 live panes on the founder's machine); they
 *  arrived in boxes held or sized at their old size and were compressed down to unnamed dots. Rule C (PM 30 Sep): the
 *  quiet ones (asleep, or live but idle / suspended) that nobody touched within the window fold into their group's chip:
 *  not map members, so they never arrive, never hold a box and never take a slot. Nothing is closed or archived by this;
 *  saved anchors stay, so a card that comes back returns to its place. */
import type { HomeAgent } from '../home-map-model'
import { leadMembership } from '../../../shared/lead-membership'
import type { AgentInteraction } from '../../../shared/agent-interactions'
import { GLOW_MS, HISTORIC_MS, PACKET_MS, packetTtl, type PacketEvent } from './packets'
import { foldedByAge } from '../../lib/asleep-age'
import { isSecretary } from './secretary'

/** "Active in the last 2 h" (a setting: localStorage `home-fold-window-hours`). */
export const FOLD_WINDOW_DEFAULT_MS = 2 * 3_600_000
export const FOLD_WINDOW_KEY = 'home-fold-window-hours'
export function readFoldWindowMs(raw: string | null): number {
  const h = raw == null || raw.trim() === '' ? NaN : Number(raw)
  return Number.isFinite(h) && h >= 0 && h <= 24 * 30 ? h * 3_600_000 : FOLD_WINDOW_DEFAULT_MS
}

export interface FoldFacts {
  now: number
  windowMs: number
  /** The human's last interaction per tab id. */
  recent?: Record<string, number>
  /** Panes with an open delegation / review (either end) or a node of an in-progress graph run. */
  open: ReadonlySet<string>
  /** 266 A1: group keys whose chip the human expanded: their folded agents are drawn as cards (still counted). */
  expanded?: ReadonlySet<string>
  /** 319: whether a group's sleepers are drawn as cards (the global setting with the per-group override,
   *  `asleepShownFor`). Wins over `expanded` when given. The Archived tier is never drawn this way. */
  showGroup?: (groupKey: string) => boolean
  /** 674: project keys (`projectId`, else its name) with an agent that has a process. A real lead asleep 24 h folds only
   *  when its project is not here. Absent: every project counts as live (no lead folds, as before 674). */
  liveProjects?: ReadonlySet<string>
}

/** 319 (founder pick 4 Oct, option B): asleep agents are off the map by default — a global setting — and a group's own
 *  toggle overrides it either way. Persisted in localStorage like the fold window (`home-asleep-on-map`: '1' shows them;
 *  `home-asleep-groups`: { groupKey: 'show' | 'hide' }). */
export const ASLEEP_ON_MAP_KEY = 'home-asleep-on-map'
export const ASLEEP_GROUPS_KEY = 'home-asleep-groups'
export type AsleepOverride = 'show' | 'hide'
export function readAsleepOnMap(raw: string | null): boolean { return raw === '1' }
export function readAsleepGroups(raw: string | null): Record<string, AsleepOverride> {
  try {
    const v = raw ? JSON.parse(raw) : null
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, AsleepOverride] => e[1] === 'show' || e[1] === 'hide'))
  } catch { return {} }
}
export const asleepShownFor = (onMap: boolean, overrides: Readonly<Record<string, AsleepOverride>>) => (groupKey: string): boolean =>
  overrides[groupKey] ? overrides[groupKey] === 'show' : onMap
/** A group's toggle flips what it shows now; an override equal to the global setting is dropped (it would only pin it). */
export function toggleAsleepGroup(onMap: boolean, overrides: Readonly<Record<string, AsleepOverride>>, keys: readonly string[]): Record<string, AsleepOverride> {
  const shown = asleepShownFor(onMap, overrides), show = !(keys.length > 0 && keys.every(shown)), next = { ...overrides }
  for (const k of keys) { if (show === onMap) delete next[k]; else next[k] = show ? 'show' : 'hide' }
  return next
}

/** True when an agent stays a card. Asleep: a lead, an end of open work, or touched by the human within the window; a
 *  retired pane (rotated to a successor, or retired) is finished work unless it is a lead. Live: `liveStaysVisible`.
 *  674 (PM ruling 2, `lib/asleep-age.ts`): a permanent agent stays a card; a real lead asleep 24 h folds behind its
 *  project's ☾ chip once its project has no live agent; the main lead and an end of open work never fold.
 *  683 (founder, 22 Nov: "secretary should always be non hidden"): a project's Secretary is always a card, live or asleep,
 *  untouched, in the Archived tier or archived by hand. It may sleep; it never folds. */
export function asleepStaysVisible(a: HomeAgent, f: FoldFacts): boolean {
  if (isSecretary(a)) return true
  if (!a.asleep) return liveStaysVisible(a, f)
  if (a.paneId && f.open.has(a.paneId)) return true
  // 335 r6 (R5-F4): a lead (main or not) the human archived by hand leaves the map at once: neither lead keep nor the recent
  // touch (the archive click itself is one) brings it back; only open work it ends keeps it, as above. Other agents keep
  // Rule C below.
  if (a.archivedByHand && (a.mainLead || a.asleepLead)) return false
  // 335 r4 (founder 6 Oct: "main leads agents in projects should not be hidden even if asleep"): its project's main lead
  // stays a card, asleep, whatever the tier or a group's fold says.
  if (a.mainLead) return true
  // 335: a lead in the Archived tier is an unused lead (main never tiers its project's main lead): it leaves the map.
  if (a.archivedTier) return false
  // 674: never folded: a permanent agent (main never tiers one either, 645, unless the human archived it by hand).
  if (a.perma) return true
  if (a.asleepLead) return !foldedByAge({ now: f.now, archivedAt: a.archivedAt, lead: true, projectLive: !f.liveProjects || f.liveProjects.has(projectKey(a)), open: false })
  if (a.retired) return false
  // Rule C (PM 30 Sep, founder: "still a million agents"): only the human's touch keeps a sleeper; `archived.at` is when the
  // budget reclaimer put it to sleep, not activity, so it no longer does (it let ~37 panes back in at any time).
  return withinWindow(a.tabId ? f.recent?.[a.tabId] : undefined, f)
}

const projectKey = (a: Pick<HomeAgent, 'projectId' | 'projectName'>): string => a.projectId ?? a.projectName ?? 'Unassigned'

const withinWindow = (at: number | undefined, f: FoldFacts) => at != null && at <= f.now && f.now - at < f.windowMs

/** Rule C for a LIVE agent (it has a process): it folds only when it is quiet (idle, or suspended until revealed) and
 *  untouched for the window (no human interaction, no output). Leads, anything working, needing the human, blocked,
 *  asking, interrupted or in trouble (stuck, exited, launch failures), open work, and a pending skeleton or a lead's bare
 *  shell always stay.
 *  319 (measured 3 Oct 19:59): a SUSPENDED pane's output is not activity. All 27 suspended BirdBite panes had
 *  `lastAgentOutputAt` within 10 ms of one another (19:40:11, the restore repaint), so every restart kept every sleeper a
 *  card for the whole window. For a suspended pane only the human's touch keeps it. */
export function liveStaysVisible(a: HomeAgent, f: FoldFacts): boolean {
  if (a.pending || a.noAgent || isSecretary(a)) return true
  const suspended = a.availability === 'suspended'
  const quiet = a.state === 'idle' ? !a.availability : suspended
  // 434 B: an idle agent still waiting on a hand-off it sent is not quiet: its card stays, saying on whom it waits.
  if (!quiet || a.waitingOn || a.handoffWait || a.interrupted) return true
  if (leadMembership({ group: a.group, agentIdentity: a.agentIdentity, spawnedBy: a.spawnedBy }) !== null) return true
  if (a.paneId && f.open.has(a.paneId)) return true
  if (withinWindow(a.tabId ? f.recent?.[a.tabId] : undefined, f)) return true
  return !suspended && (withinWindow(a.lastOutputAt, f) || withinWindow(a.activity?.latest?.observedAt, f))
}

/** The group key the map's strips use: `${projectKey}::${group}` (projectKey = projectId, else its name). */
export const asleepGroupKey = (a: Pick<HomeAgent, 'projectId' | 'projectName' | 'group'>): string => `${a.projectId ?? a.projectName ?? 'Unassigned'}::${a.group?.trim() || 'Ungrouped'}`

/** 425: how long a collapsed group may be gone from its project (no agent of it awake, asleep, folded or in the Archived
 *  tier) before its saved "collapsed" choice (`home-collapsed-groups`) is forgotten, so a group that comes back later
 *  arrives expanded. A group that still exists with everyone asleep or archived keeps its choice. */
export const COLLAPSED_STALE_MS = 60_000

/** 266 A1: the chip toggles its groups together: all expanded → all collapse; otherwise all expand. */
export function toggleAsleep(expanded: ReadonlySet<string>, keys: readonly string[]): Set<string> {
  const next = new Set(expanded), open = keys.length > 0 && keys.every(k => expanded.has(k))
  for (const k of keys) if (open) next.delete(k); else next.add(k)
  return next
}

/** Split agents (live and asleep) into the ones drawn and a per-group folded count (`foldedIdle`: of which live) keyed `${projectId}::${group}` (the key the
 *  map's group headers and `retiredCountsByGroup` use). */
export function foldAsleep(agents: HomeAgent[], f: FoldFacts): { shown: HomeAgent[]; folded: Record<string, number>; foldedIdle: Record<string, number>; foldedAgents: HomeAgent[]; archivedTier: HomeAgent[] } {
  const shown: HomeAgent[] = [], folded: Record<string, number> = {}, foldedIdle: Record<string, number> = {}, foldedAgents: HomeAgent[] = [], archivedTier: HomeAgent[] = []
  const showGroup = f.showGroup ?? ((k: string) => !!f.expanded?.has(k))
  for (const a of agents) {
    if (asleepStaysVisible(a, f)) { shown.push(a); continue }
    // 319: the Archived tier is never a card and never counted with the sleepers; the drawer lists it apart.
    if (a.asleep && a.archivedTier) { archivedTier.push(a); continue }
    const k = asleepGroupKey(a)
    folded[k] = (folded[k] ?? 0) + 1
    if (!a.asleep) foldedIdle[k] = (foldedIdle[k] ?? 0) + 1
    // 674: the human's own "show asleep" (global or the group's) still draws every sleeper of the group: his explicit show
    // wins over the age rule, and the drawer's "Show on map" is never a silent no-op (GUIDELINES §11).
    if (showGroup(k)) shown.push(a); else foldedAgents.push(a)
  }
  return { shown, folded, foldedIdle, foldedAgents, archivedTier }
}

/** 368 r4: the split BEFORE the fold can be decided (no first snapshot or judge owners yet): the map as the saved layout drew
 *  it. `drawn`: the saved layout's card keys (undefined: no saved map, everything is drawn). A live agent is a card; a
 *  sleeper is one only if the saved layout drew it, else it is folded into its group (counted, listed) exactly as the fold
 *  will have it, so its group's header and "N asleep" cell are there from the first frame. The Archived tier stays apart. */
export function savedFold(agents: HomeAgent[], drawn: ReadonlySet<string> | undefined): ReturnType<typeof foldAsleep> {
  const shown: HomeAgent[] = [], folded: Record<string, number> = {}, foldedAgents: HomeAgent[] = [], archivedTier: HomeAgent[] = []
  for (const a of agents) {
    if (!drawn || !a.asleep || drawn.has(`node:${JSON.stringify(['pane', a.paneId])}`)) { shown.push(a); continue }
    if (a.archivedTier) { archivedTier.push(a); continue }
    const k = asleepGroupKey(a)
    folded[k] = (folded[k] ?? 0) + 1
    foldedAgents.push(a)
  }
  return { shown, folded, foldedIdle: {}, foldedAgents, archivedTier }
}

/** hotfix-r4 (Leo, P2): the panes a receipt packet may still be drawn between. A receipt animates when first seen within
 *  HISTORIC_MS of its last change and then runs for at most `packetAnimationMs` (a failure's doubled run + glow); a pending
 *  receipt is a parked packet for as long as it is pending. Its ends stay cards for exactly that long, then fold again
 *  on the next poll: no history is kept. */
export const PACKET_HOLD_MS = HISTORIC_MS + PACKET_MS * 2 + GLOW_MS
export function packetEndpoints(receipts: readonly AgentInteraction[], now: number): string[] {
  return receipts.filter(r => r.status === 'pending' || now - Math.max(r.at, r.updatedAt || 0) <= PACKET_HOLD_MS)
    .flatMap(r => [r.source.paneId, r.target.paneId]).filter((id): id is string => !!id)
}

/** hotfix-r4b: the pane owners of a `judge.list` answer's pending cards; any answer without a `cards` array is none. */
export function pendingJudgeOwners(r: unknown): string[] {
  const cards = (r as { cards?: unknown } | null | undefined)?.cards
  if (!Array.isArray(cards)) return []
  return cards.filter(c => c?.state === 'pending').map(c => c?.provenance?.paneId).filter((id): id is string => typeof id === 'string' && !!id)
}

/** hotfix-r5 (Leo, P2): every packet the map draws, from ANY source (receipts, the lane feed), keeps both ends as cards
 *  until its run and glow are over (`packetTtl`; a parked packet for the receipt window, its pending receipt holds it longer
 *  through `packetEndpoints`). `holds` is pane id -> until; expired entries are dropped on every update, so it only ever
 *  holds panes with a packet still in the air.
 *  hotfix-r6 (Leo, P2): the run starts when the map first shows the packet (`seenAt`), not at the event's recorded time: the
 *  lane feed delivers events up to 5 s old. Bounded: the map takes no event older than HISTORIC_MS (receipts; the feed's
 *  window is 5 s), so the start is capped there and a stale event holds nothing. */
export const packetHoldUntil = (e: PacketEvent, seenAt = e.at): number => Math.min(Math.max(e.at, seenAt), e.at + HISTORIC_MS) + (e.kind === 'parked' ? PACKET_HOLD_MS : packetTtl(e))
export function holdPacketEnds(holds: Readonly<Record<string, number>>, events: readonly PacketEvent[], now: number): Record<string, number> {
  const next: Record<string, number> = {}
  for (const [id, until] of Object.entries(holds)) if (until > now) next[id] = until
  for (const e of events) {
    const until = packetHoldUntil(e, now)
    if (until > now) for (const id of [e.from, e.to]) next[id] = Math.max(next[id] ?? 0, until)
  }
  return next
}
export const heldPanes = (holds: Readonly<Record<string, number>>, now: number): string[] => Object.keys(holds).filter(id => holds[id] > now)
