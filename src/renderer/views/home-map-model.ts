import { cardKey } from '../lib/pane-identity'
import { isSecretaryRole, isSideRole } from '../../shared/lead-membership'
import { afterPartners, placePairs } from './home/lead-placement'
import { compactHomeDefault } from './home-default-layout'
import type { AgentInteraction, InteractionAgent } from '../../shared/agent-interactions'
import type { AgentActivitySnapshot } from '../../shared/agent-activity'
import type { GraphRunView } from './graph-model'
import type { CanvasNode } from './GraphCanvas'
import { homeRunBadges, type RunBadgeModel, type RunGlyph } from './home-run-badges'
import { slotKeep, sharedLeadCell } from './home/group-slots'
import { UNIDENTIFIED, activityCounts, agentWorkState, responderFor, responderLabel, endpointKey, groupAgents, leadWorkplates, messageConnections,
  type ActivityCounts, type LeadWorkplate, type RunOutcome, type MessageConnection, type RunCard, type RunEstimate, type RunProgress, type WorkState } from './home-overview-model'

/** A live agent pane. `displayName`/`agentIdentity` follow console-identity.md and
 *  `activity` follows console-telemetry.md; all are optional until forwarded. */
export type HomeAgent = InteractionAgent & {
  kind?: string
  availability?: import('../../shared/agent-visible-status').AgentAvailability
  reportBlock?: import('../../shared/agent-visible-status').ReportBlock
  budget?: import('../../shared/agent-visible-status').BudgetFull
  projectName?: string | null; state: string; group?: string | null
  /** Load progression (hr-live-2 §2): a saved pane whose process has not reported yet. It holds the
   *  card's place in the layout (so containers paint at their saved boxes from the first frame) but
   *  is drawn as a skeleton slot and counted by no header until the real agent arrives. */
  pending?: boolean
  /** 211: an ARCHIVED pane: no process, no polling. Drawn in its project and group, dimmed, with a one-click wake
   *  (GUIDELINES §32: nothing silent). Its state is 'asleep'; it counts as idle, never as work. */
  asleep?: boolean
  /** 266: an asleep agent's archive time, whether it is retired (retire pass or rotated to a successor), and whether it
   *  is a lead (Lead group, fleet chief or lead identity). Read by the fold rule (home/fold-rule.ts). */
  archivedAt?: number; retired?: boolean; asleepLead?: boolean
  /** 335 r4: archived by the human (`archived.reason === 'manual'`): stays archived, main lead or not. */
  archivedByHand?: boolean
  /** 319: asleep and in the Archived tier (asleep past the archive setting, nothing open, no hard keep): listed apart,
   *  never a map card. */
  archivedTier?: boolean
  /** 674: bound to a permanent agent definition (`LeafNode.permaAgentId`): never folded by age (home/fold-rule.ts). */
  perma?: boolean
  /** 674 r2: a helper the regroup moved out of Lead (`LeafNode.leftLeadAt`): still drawn beside its lead. */
  leftLeadAt?: number
  /** 211c: a Lead-group tab whose pane is a bare shell: the project's lead with no agent running. Its state is
   *  'no-agent'; it counts as idle and heads its project's Leads. `sessionId` is the shell's PTY. */
  noAgent?: boolean
  displayName?: string | null
  /** GAPS 10: the pane that spawned this agent (structural creator → created trace). */
  spawnedBy?: string | null
  /** Wall-clock ms of the pane's last PTY output (GAPS 20: the activity-size model's recency). */
  lastOutputAt?: number
  /** 331 r2 / 335 r2: the pane's genuine work clock (`LeafNode.lastWorkAt`, persisted at sleep and on each archive pass; never
   *  a sleep, an archive or a restore repaint). Filled by 335 from the leaf; read by `mainLeadOf`. */
  lastWorkAt?: number
  /** 335 r4: main's answer to "who is this project's main lead" (the pick main's archive tier pass writes from work
   *  evidence). Filled by 335; `mainLeadOf` returns it first, so main and the map never disagree on who that is. */
  mainLead?: boolean
  /** 435 S6: where the pane works (`LeafNode.isolation`): its own tree on a branch, or shared with the reason. Filled by S6
   *  from the leaf; read by the card's lane chip (home/lane-marks.ts). */
  isolation?: import('../../shared/pane-isolation').PaneIsolationRecord | null
  agentIdentity?: { name: string; role: string; source?: string } | null
  activity?: Partial<AgentActivitySnapshot> | null
  /** Restart-resume (D38): the restart cut this agent's turn off. */
  interrupted?: { cutAt: number | null; reason: string; continue?: { status: 'typed' | 'parked' | 'queued' | 'refused'; detail: string } } | null
  /** The subscription account the session runs on, and when it last moved (move-when-idle). */
  accountProfileId?: string | null
  accountLabel?: string | null
  accountMovedAt?: number
  /** 511 S4: how the account was chosen (`placementLine` turns it into the badge's why line). */
  accountPlacement?: Pick<import('../../shared/accounts').AccountPlacement, 'via' | 'why'>
  /** Context caps (165): what the agent re-submits per turn against its role's cap. */
  context?: import('../stores/agentPaneStates').AgentContextFacts | null
  /** A move waiting for the agent's next idle boundary (move-when-idle). */
  pendingMove?: { toId: string; toLabel: string; requestedAt: number; expiresAt: number; requestedBy: 'human' | 'agent'; requestedByTitle?: string; status: 'pending' | 'awaiting-confirm' | 'moving'; waitingOn?: string } | null
  /** 233/373: the startup screen holding the agent (main's DialogWatch kind: 'login', 'trust', 'codex-update'…). Main
   *  reports such a pane as `blocked`; this says it is a screen to answer, not a permission to approve. */
  dialog?: string | null
  /** 192: its turn ended on an ask — whom it waits on (main's record), since when. Only while awaiting. */
  waitingOn?: import('../../shared/pane-wait').PaneWait | null
  /** 422: what a `monitoring` pane waits on (main's fixed vocabulary). */
  monitoringOn?: import('../../shared/agent-busy').MonitoringWait | null
  /** 434 B: an idle pane's open hand-off to another agent (shared/handoff-wait.ts): its card reads waiting, not idle. */
  handoffWait?: import('../../shared/handoff-wait').HandoffWait | null
  /** 296: workers' permission prompts waiting on this lead. */
  pendingApprovals?: import('../../shared/lead-approvals').LeadPendingApproval[]
  /** 318: the pane's former PTY ids (from its saved leaf), so a record holding one still finds this agent. */
  formerSessionIds?: readonly string[]
}
/** 331 r2: a project's main lead, the one a full Leads slot always draws: the most recently active lead, lane 335's
 *  definition read from what the renderer has: work evidence only, the persisted work clock (`lastWorkAt`) and the human's last
 *  input on its tab (`recent`). Never output (a restore repaint: 319 measured all 27 suspended BirdBite panes sharing one), a
 *  sleep or an archive time. Ties to the saved order. Callers pass leads only: since 335, a Codex pair, reviewer or inspector sits in the Leads group but is
 *  never a lead (no workplate); a full Leads slot draws it right after its partner, or after every lead without one (`slotKeep`). */
export function mainLeadOf(leads: readonly HomeAgent[], recentAt: (a: HomeAgent) => number | undefined): HomeAgent | undefined {
  const named = leads.find(a => a.mainLead)
  if (named) return named
  let best: HomeAgent | undefined, at = -Infinity
  for (const a of leads) { const t = Math.max(a.lastWorkAt ?? 0, recentAt(a) ?? 0); if (t > at) { best = a; at = t } }
  return best
}
/** 298: a live pane suspended until shown counts as asleep (idle, retained), never "no updates yet". */
// 416: availability first, as in lib/display-state.ts: suspended counts asleep, the budget queue (launch-deferred) queued.
const asleepAsState = <A extends { state: string; availability?: string }>(a: A): { state: string } => a.availability === 'suspended' ? { state: 'asleep' } : a.availability === 'launch-deferred' ? { state: 'queued' } : a

export interface RelevanceOptions {
  /** Visible panes retained by the view until actually removed; activity is not removal. */
  retainedPaneIds?: string[]
  layoutWidth?: number
  /** Explicit project-local disclosure overrides the default active-run budget. */
  expandedProjects?: string[]
  now?: number; recent?: Record<string, number>; pinned?: string[]; query?: string
  /** Keep an externally inspected pane visible even when it is quiet. */
  selectedPaneId?: string
  /** 266 A1: projects whose every agent is folded. Each keeps a compact header (for its "+N asleep/idle" chip), no cards. */
  foldedProjects?: readonly { id: string | null; title: string }[]
  /** 331: groups whose members are all folded (asleep or quiet, never the Archived tier), with how many. Each keeps its header
   *  and its slot on the map (founder 5 Oct: "groups should always be visible in a project even if all their agents are
   *  asleep"); a group that vanished and came back at a stale anchor is what stretched BirdBite to 8,690 px. */
  foldedGroups?: readonly { projectId: string | null; projectTitle: string; group: string; count: number }[]
  /** 331: draw every folded group (the model an Arrange sizes slots from), not only those that already have a slot. */
  allFoldedGroups?: boolean
  /** 331: a group's saved slot (`${projectKey}::${group}`), set by Arrange: at most cols × rows cards are drawn. */
  slotOf?: (groupKey: string) => import('./home-layout').GroupSlot | undefined
  /** 368: whether a project was arranged under 368 (`compactProjects`): its slots are strict (nothing moves or resizes on its
   *  own), a full slot's "+N" is in its header, and a live group without a slot is not drawn until it is given one. */
  compactOf?: (projectKey: string) => boolean
  /** 368: the page a full slot shows (0 = its most urgent members; the "+N" in its header turns the page). */
  slotPage?: (groupKey: string) => number
  /** 477: Find on map is on: the agents the query names. A full slot draws them before anyone else (the current one first)
   *  and marks itself `findView`. Only the map's drawn view reads such a model (home/find-view.ts); the layout engine never
   *  sees it, so nothing is saved and no rectangle changes; Esc draws the saved page again. */
  findMatch?: (a: HomeAgent) => boolean
  /** 477: the pane of the current Find match (↵), drawn even when its group has more matches than cells. */
  findCurrent?: string
  /** 416 (Reviewer r1 P2-2): the pane owns an open Needs-you item (the app-level hand set); outranks its live state in counts. */
  hasRow?: (paneId: string | undefined) => boolean
  /** Runs shown node by node. Every other run is one compact card. */
  expandedRuns?: string[]
  /** `${projectKey}::${group}` of collapsed agent groups. */
  collapsedGroups?: string[]
  /** hr-live-2 §6: collapsed groups with working members (or with one in the last 30 s) that surface as a one-row
   *  "working only" state: the working members are laid out as cards, the rest stay rolled up in the header counts. */
  surfacedGroups?: string[]
  expandedGroups?: string[]
  collapsedRuns?: string[]
  /** Message arrows older than this are not drawn (history is kept). Default 24h. */
  messageWindowMs?: number
  /** First-seen order of agents, so positions do not churn with activity. */
  order?: Record<string, number>
}
/** Human engagement decays with a 30-minute half-life. Output volume is not an input. */
export function relevance(state: string, lastInteraction: number | undefined, pinned: boolean, now: number) {
  const recency = lastInteraction && lastInteraction <= now ? Math.pow(.5, (now - lastInteraction) / 1_800_000) : 0
  const needs = ['awaiting', 'blocked'].includes(state)
  const score = pinned || needs ? 1 : Math.max(state === 'working' ? .55 : .08, recency * .88)
  return { score, radius: 14 + score * 30, opacity: .48 + score * .52,
    reason: pinned ? 'Pinned by you' : needs ? 'Needs your input' : recency * .88 > .55 ? 'Recently used by you' : state === 'working' ? 'Working now' : recency > .1 ? 'Earlier activity with you' : 'Related work' }
}
export interface HomeMapNode {
  /** 471: slot growth required by a budgeted lane row; shared by paint and arrangement. */
  cardSlotHeight?: number
  cardHasSubject?: boolean
  /** 331: set on a card drawn in a group's slot: the cell's width (the slot's `cellW`), which `cardWidthOf` draws it at. */
  cellWidth?: number
  /** 331: drawn in its group's slot cell (arrangeSaved): settle never moves it inside the group, and it is no arrival. */
  slotted?: boolean
  leadership?: boolean
  /** 335 r4: this card is a Codex pair / reviewer / inspector drawn beside its partner (home/lead-placement, r5 pair-cells):
   *  the `paired` icon, never lead chrome. 331 r3 reads it too (a slot seats a pair beside its partner, `assignCells`). */
  pairedWith?: { paneId: string; name: string }
  /** 683 r3: a one-cell Leads area draws its main lead (0) and the Secretary (1) stacked in that one cell, each one compact row. */
  sharedCell?: 0 | 1
  /** 707: a lead or Secretary beyond the saved cells of a Leads box draws as a compact row (index among those rows) under the cells. */
  extraRow?: number
  /** 335 r4: the pairs drawn beside this card (its partner side of the `paired` icon). */
  pairs?: Array<{ paneId: string; name: string }>
  detailHeight?: number
  /** 209 r4: the width the card was drawn at when its saved anchor was stored (`savedCardWidth`); settle's slot width. */
  savedWidth?: number
  /** 216b: an arrival drawn compressed inside its HELD group (`holdSize`); its drawn place is compression's, so an explicit
   *  write keeps it an arrival. Set by settle, never saved. */
  heldArrival?: boolean
  id: string; title: string; project: string; state: string; x: number; y: number
  kind?: 'agent' | 'run' | 'node' | 'external' | 'group'
  group?: HomeMapHeader
  /** Shape/colour state. Recorded node states win over live pane observations. */
  work?: WorkState
  projectKey?: string; projectId?: string | null; score?: number; radius?: number; opacity?: number; reason?: string;
  agent?: HomeAgent; run?: GraphRunView; node?: CanvasNode; card?: RunCard; expanded?: boolean
  coordinator?: { paneId?: string; title: string; via: 'parent-node' | 'launcher' }
  /** Run cards: stages, gates, retries and subgraphs; estimate only from comparable history. */
  progress?: RunProgress; estimate?: RunEstimate
  /** Full-row runs (with subgraphs or expanded): the lead-level outcome strip. */
  outcome?: RunOutcome
  /** Nesting depth of a run card inside its parent run's boundary. */
  depth?: number; parentCard?: string
  /** Recorded lead evidence for this pane. */
  lead?: LeadWorkplate
  /** Runs this agent owns, drawn as a badge on its card (Addendum 12). Runs are never map nodes. */
  runBadges?: RunBadgeModel[]
  /** This agent is a node of an in-progress run. */
  runGlyph?: RunGlyph
  /** Why a graph node is not moving, from recorded structure only. */
  waitReason?: string
  /** Direct: you interacted with this pane and no identified agent assigned its
   *  current work. Delegated: a graph node, or its latest assignment came from an agent. */
  contact?: 'direct' | 'delegated'
}
export interface HomeMapHeader {
  leadership?: boolean; projectKey?: string; bottom?: number
  hiddenActiveRuns?: number; activeRunTotal?: number; runsExpanded?: boolean
  kind: 'project' | 'group'; key: string; title: string; y: number; projectId?: string | null
  /** Column this header belongs to. */
  x?: number; width?: number
  /** 216b (PM ruling 26 Sep): a saved group an arrival joined with no free space around it keeps this size (its saved box),
   *  as if the human had pinned it; its members draw compressed inside (`homeCompress`). Set by settle, never saved. */
  holdSize?: { width: number; height: number }
  /** 313 r2 (PM, 3 Oct: a project never shrinks unless Arrange is pressed): a project's smallest drawn box, the size it was
   *  last drawn at (`geometry.floors`). A departure, a fold or a regroup leaves the room empty; Arrange (or a human resize) ends it. */
  floorSize?: { width: number; height: number; above?: number; before?: number }
  working?: number; waiting?: number; needs?: number; unknown?: number; total?: number; shown?: number; collapsed?: boolean
  /** hr-live-2 §6 + L2c: the user collapsed this group and a member is working (or was, within the linger). The group
   *  stays collapsed: status never changes a box or moves a neighbour (GUIDELINES §30.14). The header carries the working
   *  accent, and its live working count selects those agents. */
  surfaced?: boolean
  /** Groups: every member by recorded activity (active · idle · unconfirmed), and the members not drawn. Text only, never geometry. */
  activity?: ActivityCounts; hiddenActivity?: ActivityCounts
  /** Groups: saved members still to arrive (hr-live-2 §2). Counts above exclude them. */
  pending?: number
  /** Project headers: stage/agent counts by work state, for the far zoom level. */
  tally?: Partial<Record<WorkState, number>>
  /** 211: project headers of a project with NO lead: its first live agent, the suggested lead. Never applied by
   *  itself — a lead is the human's choice (224: from an agent card's right-click menu, never a header button). */
  makeLead?: { paneId: string; name: string }
  /** 224: the project has no lead — a live fact the header states quietly. */
  noLead?: boolean
  /** 331: groups: the saved slot (Arrange) that fixes this group's box; absent before the first Arrange under 331. */
  slot?: import('./home-layout').GroupSlot
  /** 331: groups: members not drawn because the slot is full (`n`), of which need the human (`needs`): the "+N more" chip.
   *  477: `found`: of those, the ones Find names (the chip reads "+6 more · 2 found"). */
  overflow?: { n: number; needs: number; page?: number; pages?: number; total?: number; listed?: number; found?: number }
  /** 477: groups: Find drew the slot's matches first, so this is not the saved page (home/find-view.ts draws it). */
  findView?: boolean
  /** 477: collapsed groups: members Find names (the header reads "Backend · 3 found"), and their panes. */
  found?: number; foundPanes?: string[]
  /** 368: a project arranged under 368: its live groups that have no place yet (no free room inside the project). Their
   *  agents are listed behind the project's "+N" chip; the next Arrange gives each group its box. */
  unplaced?: { key: string; title: string; awake: number; needs: number }[]
  /** 331 r2: groups: the project's reserved cell (`<project>::@reserve`): drawn only when used. `strip`: two or more groups
   *  without a slot, one row each (their cards are in the chip list), so the project never grows for them. */
  reserve?: boolean
  strip?: { key: string; title: string; awake: number; asleep: number; needs: number }[]
  /** 331 r2: groups: the one group without a slot, drawn in its project's reserved cell (this key's saved anchor). */
  reserveOf?: string
  /** 331: groups: nobody in it is drawn; this many are folded (asleep / quiet). The slot shows "☾ N asleep · wakes here". */
  asleepOnly?: number
  /** 266 A1: project headers: every agent is folded; a compact header carrying the chip, no cards and no room. */
  foldedOnly?: boolean
}
export interface HomeMapLink {
  /** Render-only relationship family; original graph and receipt provenance stays intact. */
  planned?: HomeMapLink[]
  traffic?: HomeMapLink[]
  emerging?: boolean
  from: string; to: string; kind: string
  /** Message connections only. */
  connections?: MessageConnection[]
  key?: string; count?: number; opacity?: number; unresolved?: number; crossProject?: boolean; connection?: MessageConnection
  /** Coordinator links: the coordinated run is still active, so its lead is waiting on it. */
  waiting?: boolean
  /** 580: main says one end still waits on the other (`HandoffWait.open`): the wire stays past the quiet window. */
  waited?: boolean
}
/** A run boundary: a run card, its nested subgraphs and (when expanded) its nodes. */
export interface HomeMapRegion { key: string; runId: string; depth: number; left: number; top: number; right: number; bottom: number }
export const RUN_CARD = { width: 250, height: 140 }
export const OUTCOME_STRIP = 120
const COLUMN = 260, ROW = 200, LEAD_EXTRA = 56, GROUP_HEADER = 44, PER_ROW = 2, PROJECT_GAP = 60


export function dedupeHomeRuns(runs: GraphRunView[]): GraphRunView[] {
  const unique = new Map<string, GraphRunView>()
  for (const run of runs) { const previous = unique.get(run.runId); if (!previous || (run.activityCheckedAt ?? 0) >= (previous.activityCheckedAt ?? 0)) unique.set(run.runId, run) }
  return [...unique.values()]
}

export interface HomeMapModel {
  /** 266 A3: layout keys of what the map FOLDED (asleep cards in a "+N asleep" chip, and their groups): not departures, so
   *  216c keeps no room for them; the next settle reflows their group to its visible content (PM ruling 30 Sep). */
  folded?: ReadonlySet<string>
  /** 331: layout keys of members a full slot does not draw (in its "+N more" chip): folded like sleepers, not departures. */
  capped?: readonly string[]
  /** 331 r2: the group (`project::group`) each capped key rides in, for its chip's list (a Leads chip lists only leads). */
  cappedIn?: Readonly<Record<string, string>>
  /** 707 D: the panes that need the human by the card's rule (`needsYouOf`): what every chip's "needing you" counts. */
  needing?: readonly string[]
  containerGeometry?: { sizes: string; containers: import('./home-containers').HomeContainer[] }; nodes: HomeMapNode[]; links: HomeMapLink[]; groups: HomeMapHeader[]; regions: HomeMapRegion[]; unknownHistory: MessageConnection[]; unknownRecords: AgentInteraction[]; width: number; height: number; expandedLayout?: HomeMapModel; layoutDisclosure?: string }
export function homeMapModel(runs: GraphRunView[], agents: HomeAgent[], receipts: AgentInteraction[], options: RelevanceOptions = {}): HomeMapModel {
  const countable = (a: HomeAgent) => ({ ...asleepAsState(a), needs: !!options.hasRow?.(a.paneId) })
  runs = dedupeHomeRuns(runs)
  // Archived panes hold no process and main leaves them out of the pane list;
  // the check here keeps one out of every group count if it is ever forwarded.
  // 335 r4: a Codex pair / reviewer / inspector sits in its partner's group, right after it (home/lead-placement).
  const pairing = placePairs(agents.filter(a => cardKey(a) !== UNIDENTIFIED && !(a as HomeAgent & { archived?: boolean }).archived), receipts)
  agents = pairing.agents
  const partnerOf = (a: HomeAgent) => (a.paneId ? pairing.partner.get(a.paneId) : undefined)
  const pairsOf = new Map<string, HomeAgent[]>()
  for (const a of agents) { const p = partnerOf(a); if (p?.paneId) pairsOf.set(p.paneId, [...(pairsOf.get(p.paneId) ?? []), a]) }
  const nameOf = (a: HomeAgent) => a.displayName || a.agentIdentity?.name || a.title || a.paneId || ''
  const pairFacts = (a: HomeAgent): Pick<HomeMapNode, 'pairedWith' | 'pairs'> => {
    const p = partnerOf(a), mine = a.paneId ? pairsOf.get(a.paneId) : undefined
    return { ...(p?.paneId ? { pairedWith: { paneId: p.paneId, name: nameOf(p) } } : {}), ...(mine?.length ? { pairs: mine.map(m => ({ paneId: m.paneId!, name: nameOf(m) })) } : {}) }
  }
  const now = options.now ?? Date.now()
  const recentAt = (a: HomeAgent) => options.recent?.[a.tabId ?? '']
  // 707 D: ONE "needs you" rule for every chip (a slot's, Leads', the strip's, the project's) and the card. The card says "Needs you"
  // only for an open human row (a work row in "Needs you" or a human badge): the live state alone never does, so a blocked pane
  // with no row reads "Waiting", and an idle or working pane with an open question needs you. When the caller hands the model the
  // open-row evidence (`hasRow`, the app) that evidence is decisive; a caller without it (a model-only caller) falls back to the
  // state rule, where a limit or sign-in report (`reportBlock`) is not a question.
  const needsYouOf = (a: HomeAgent) => options.hasRow
    ? !!options.hasRow(a.paneId)
    : agentWorkState(a.state, responderFor(a.paneId, receipts, runs, recentAt(a))) === 'needs-you' && !a.reportBlock
  const collapsed = new Set(options.collapsedGroups ?? [])
  const surfaced = new Set(options.surfacedGroups ?? [])
  const projectKeyOf = (projectId: string | null | undefined, fallback: string) => projectId ?? fallback

  // Runs are never map nodes (Addendum 12). An in-progress run rides as a badge on
  // its owner's card; finished, stopped, archived and stale runs stay off Home.
  const runBadges = homeRunBadges(runs, now)
  // 331 r3 (the agent's ruling, 6 Oct): a full slot draws a pair right after its partner (`slotKeep`), from 335's `pairing` above.

  // Every non-archived agent is a member of its group on the map; low-relevance
  // members are compressed in place (hr-lod), never hidden behind "Show N idle".
  const relevant = [...agents]
  const addAgent = (paneId?: string) => {
    const peer = paneId ? agents.find(a => a.paneId === paneId) : undefined
    if (peer && !relevant.includes(peer)) relevant.push(peer)
  }
  // A badge's owner is on the map, so the run is reachable from Home.
  for (const host of runBadges.byHost.keys()) addAgent(host)
  for (const a of agents) if (a.group?.trim().toLowerCase() === 'lead') addAgent(a.paneId)
  // Cross-project traffic and unanswered requests in the window are current work
  // in themselves: both ends join the map. Other peers join only when the
  // other end is already on it.
  const connections = messageConnections(receipts.filter(r => r.status === 'delivered' || r.status === 'uncertain'), { now, windowMs: options.messageWindowMs ?? 86_400_000 })
  const onMap = () => new Set(relevant.map(cardKey))
  for (const c of connections) {
    const present = onMap()
    const from = endpointKey(c.from), to = endpointKey(c.to)
    const salient = c.crossProject || c.unresolved > 0
    if (salient || present.has(from)) addAgent(c.to.paneId)
    if (salient || present.has(to)) addAgent(c.from.paneId)
  }
  const leads = leadWorkplates(agents, runs, receipts, now)

  const sharedPanes = new Map<string, 0 | 1>(), extraRows = new Map<string, number>()
  const nodes: HomeMapNode[] = [], links: HomeMapLink[] = [], groups: HomeMapHeader[] = [], regions: HomeMapRegion[] = [], capped: string[] = [], cappedIn: Record<string, string> = {}
  const byPane = new Map<string, HomeMapNode>()
  const projectName = new Map<string, string>()
  for (const a of agents) if (a.projectId && a.projectName) projectName.set(a.projectId, a.projectName)
  const projects = new Map<string, { id: string | null; title: string; runs: GraphRunView[]; agents: HomeAgent[] }>()
  const projectFor = (id: string | null | undefined, fallback: string) => {
    const key = projectKeyOf(id, fallback)
    if (!projects.has(key)) projects.set(key, { id: id ?? null, title: (id && projectName.get(id)) ?? fallback, runs: [], agents: [] })
    return projects.get(key)!
  }
  for (const agent of relevant) projectFor(agent.projectId, agent.projectName ?? 'Unassigned').agents.push(agent)
  for (const p of options.foldedProjects ?? []) projectFor(p.id, p.title)

  // Projects are side-by-side columns, so a wide window shows more of them at a
  // readable zoom; within a project, content flows downwards.
  let y = 80, width = 640, left = 0, bottom = 80
  const keys = [...projects.keys()].sort((a, b) => projects.get(a)!.title.localeCompare(projects.get(b)!.title))
  for (const key of keys) {
    const project = projects.get(key)!
    y = 80
    const columnLeft = left
    groups.push({ kind: 'project', key, title: project.title, projectId: project.id, y: y - 50, x: columnLeft, width: PER_ROW * COLUMN + 40, ...(project.agents.length ? {} : { foldedOnly: true }) })
    y += 10
    // Agents by their sidebar group. A collapsed group keeps its counts.
    // 335: a side role (Codex pair, reviewer, inspector) is never in Leadership, not even as a run's coordinator.
    const leadsOnly = project.agents.filter(a => a.paneId && !isSideRole(a.agentIdentity) && leads.get(a.paneId)?.roles.some(r => r.kind === 'lead-group' || r.kind === 'coordinator'))
    // r4: a lead's pair is drawn in Leads after it, but it is not a lead: the Leads counts are the leads' alone.
    const leadIds = new Set(leadsOnly.map(a => a.paneId))
    // 707: protected = an actual lead (the leadership roster above, never a side role that merely holds a workplate) or a Secretary.
    // A Leads box protects both; any other group protects its Secretary alone.
    const isProt = (a: HomeAgent, leadsBox: boolean) => !!a.paneId && (isSecretaryRole(a.agentIdentity) || (leadsBox && leadIds.has(a.paneId)))
    const leadership = leadsOnly.length ? afterPartners([...leadsOnly, ...project.agents.filter(a => leadIds.has(partnerOf(a)?.paneId))], pairing.partner) : []
    const grouped = groupAgents(project.agents.filter(a => !leadership.includes(a)), options.order).map(g => ({ ...g, agents: afterPartners(g.agents, pairing.partner) }))
    if (leadership.length) grouped.unshift({ name: '@leadership', agents: leadership, working: 0, needs: 0, unknown: 0 })
    else if (project.agents.length) {
      // 373: "no lead" only once there is more than one agent to lead; a new user's single agent needs no lead (369 shot 08).
      if (project.agents.filter(a => !a.noAgent).length > 1) groups.at(-1)!.noLead = true
      const first = grouped.flatMap(g => g.agents).find(a => a.paneId && !a.pending && !a.asleep && !a.noAgent)
      if (first?.paneId) groups.at(-1)!.makeLead = { paneId: first.paneId, name: first.displayName || first.agentIdentity?.name || first.title }
    }
    // 331: a group whose members are all folded keeps its header and slot (never the Archived tier: foldAsleep keeps it apart).
    // Before its first Arrange under 331 a group has no slot and an all-asleep one stays off the map as before: drawing it now
    // would put it at its stale saved anchor (BirdBite Design: y 13,478), which is exactly the stretch 331 removes.
    // 331 r2: groups with no slot in a project that has its reserved cell (an Arrange gave it one): one is drawn in the cell,
    // two or more become the cell's "More groups" strip. Not in the model an Arrange plans with (`allFoldedGroups`).
    const reserveCell = options.slotOf?.(`${key}::@reserve`), reserveSlot = options.allFoldedGroups ? undefined : reserveCell
    // r3 (Codex verdict P1-3): a group with no slot of its own whose members all went to sleep keeps its place in the reserved
    // cell (its asleep row, or its strip row), as a slotted group keeps its slot: it never vanishes from its project.
    for (const f of options.foldedGroups ?? []) if (projectKeyOf(f.projectId, f.projectTitle) === key && f.group !== '@leadership' && !grouped.some(g => g.name === f.group) && (options.allFoldedGroups || options.slotOf?.(`${key}::${f.group}`) || reserveSlot)) grouped.push({ name: f.group, agents: [], working: 0, needs: 0, unknown: 0 } as (typeof grouped)[number])
    const foldedCount = (name: string) => (options.foldedGroups ?? []).find(f => projectKeyOf(f.projectId, f.projectTitle) === key && f.group === name)?.count ?? 0
    const unslotted = reserveSlot ? grouped.filter(g => !options.slotOf?.(`${key}::${g.name}`) && !(g.name !== '@leadership' && collapsed.has(`${key}::${g.name}`))) : []
    const borrower = unslotted.length === 1 ? unslotted[0].name : undefined, stripped = new Set(unslotted.length > 1 ? unslotted.map(g => g.name) : [])
    const strip: NonNullable<HomeMapHeader['strip']> = []
    // 368 (PM ruling 9 Oct, strict): in a project arranged under 368 nothing moves or resizes on its own.
    const compact = !options.allFoldedGroups && !reserveCell && !!options.compactOf?.(key)
    const unplaced: NonNullable<HomeMapHeader['unplaced']> = []
    const needsYou = needsYouOf
    for (let rolled of grouped) {
      const groupKey = `${key}::${rolled.name}`
      if (stripped.has(rolled.name)) {
        // 707: a lead or Secretary of a strip group is drawn (as an ordinary group); its helpers stay in the strip.
        const keepHere = rolled.agents.filter(a => isProt(a, rolled.name === '@leadership')), rest = rolled.agents.filter(a => !keepHere.includes(a))
        for (const a of rest) { const k = a.paneId ? `node:${JSON.stringify(['pane', a.paneId])}` : `ephemeral:${a.sessionId}`; capped.push(k); cappedIn[k] = groupKey }
        if (rest.length || !keepHere.length) strip.push({ key: groupKey, title: rolled.name === '@leadership' ? 'Leadership' : rolled.name, awake: rest.length, asleep: foldedCount(rolled.name), needs: rest.filter(needsYou).length })
        if (!keepHere.length) continue
        rolled = { ...rolled, agents: keepHere }
      }
      // 368: a live group with no slot in a compact project has no box yet (drawn, it would push its siblings). The membership
      // pass gives it a slot in free room inside the project (`withPlacedGroups`); until then its agents are in the project's
      // "+N" chip. A collapsed group is a header at its saved place, as before.
      if (compact && rolled.agents.length && !options.slotOf?.(groupKey) && !(rolled.name !== '@leadership' && collapsed.has(groupKey))) {
        // 707: the leads and Secretaries of a group with no box yet are drawn (as an ordinary group, which the placement pass
        // later gives a box when it finds room); only the rest ride in the chip.
        const keepHere = rolled.agents.filter(a => isProt(a, rolled.name === '@leadership')), rest = rolled.agents.filter(a => !keepHere.includes(a))
        for (const a of rest) { const k = a.paneId ? `node:${JSON.stringify(['pane', a.paneId])}` : `ephemeral:${a.sessionId}`; capped.push(k); cappedIn[k] = `${key}::@unplaced` }
        if (rest.length) unplaced.push({ key: groupKey, title: rolled.name === '@leadership' ? 'Leadership' : rolled.name, awake: rest.length, needs: rest.filter(needsYou).length })
        if (!keepHere.length) continue
        rolled = { ...rolled, agents: keepHere }
      }
      // A collapsed group with working members is marked, never re-laid-out: surfacing them as cards grew the box and
      // pushed every sibling group and project below it on each status flip (L2c, founder 17 Sep: "containers move on their own").
      // 331: a full slot draws its most urgent members (needs you, then working, then the rest), in their saved order; the rest
      // ride in the "+N more" chip in the slot's last cell.
      // 331 r2 (verifier P8, the agent's ruling 5 Oct): Leadership caps too, so a lead arriving after Arrange never grows the project.
      // Its project's main lead is always drawn; every cell holds a lead and the chip sits in the header (a 1 × 1 Leads slot
      // keeps its lead). DESIGN §2 amendment.
      const slot = options.slotOf?.(groupKey) ?? (rolled.name === borrower ? reserveSlot : undefined)
      // 683 r3: a one-cell Leads area holding a Secretary beside its lead draws both inside that cell, never in "+N".
      // The lead it shares with is the one the map draws first (`mainLeadOf`), not the Secretary's recorded partner, which
      // falls back to the first listed lead when no main lead is saved (r3b: the two choices must be the same card).
      const mainLead = slot && rolled.name === '@leadership' ? mainLeadOf(rolled.agents.filter(a => a.paneId && leadIds.has(a.paneId)), recentAt) : undefined
      const shared = slot && mainLead?.paneId ? sharedLeadCell(slot, rolled.agents, mainLead.paneId) : undefined
      const secPane = shared ? [...shared.keys()][1] : undefined
      // The pairing the cap, the pages and Find read: the Secretary follows that lead.
      const partnerMap: ReadonlyMap<string, { paneId?: string }> = shared && secPane && mainLead ? new Map(pairing.partner).set(secPane, mainLead) : pairing.partner
      if (shared) {
        // The Secretary is its lead's first pair (an earlier helper of that lead is capped, never the Secretary).
        const leadPane = mainLead!.paneId!, sec = rolled.agents.find(a => a.paneId === secPane)!
        const rest = rolled.agents.filter(a => a !== sec), at = rest.findIndex(a => a.paneId === leadPane)
        rolled = { ...rolled, agents: [...rest.slice(0, at + 1), sec, ...rest.slice(at + 1)] }
      }
      // The chip rides in the header when the project is strict, or when the box has one cell only (a chip in it would cover the card).
      const headerChip = compact || (!!slot && slot.cols * slot.rows === 1)
      let group = rolled, overflow: HomeMapHeader['overflow'], findView = false, groupSlot: import('./home-layout').GroupSlot | undefined = slot && slot.compact ? (({ compact: _c, ...rest }) => rest)(slot) : slot
      // 707 (founder, card d78ab94d: "Leads and Secretaries never hidden"): a lead or a Secretary is exempt from the cap of a
      // Leads box. The first `cells` of them hold the saved cells (the main lead first, its Secretary next); the rest draw as
      // compact rows under the cells (the box grows by those rows, `slot.compact`). Pairs and helpers fill the cells that are left
      // and otherwise ride behind the chip. Worker groups keep the cap.
      const leadsBox = rolled.name === '@leadership', isProtected = (a: HomeAgent) => isProt(a, leadsBox)
      if (slot && rolled.agents.some(isProtected) && rolled.agents.length > slot.cols * slot.rows + (shared ? 1 : 0)) {
        const cells = slot.cols * slot.rows
        const needsYou = needsYouOf
        const urgency = (a: HomeAgent) => needsYou(a) ? 0 : a.state === 'working' ? 1 : 2
        const prot = rolled.agents.filter(isProtected), others = rolled.agents.filter(a => !isProtected(a))
        const secretary = prot.find(a => isSecretaryRole(a.agentIdentity))
        const body = prot.filter(a => a !== mainLead && a !== secretary).map((a, i) => ({ a, i })).sort((x, y) => urgency(x.a) - urgency(y.a) || x.i - y.i).map(e => e.a)
        const ordered = [...(mainLead ? [mainLead] : []), ...(secretary ? [secretary] : []), ...body.filter(a => a !== mainLead)]
        const inCell = shared ? ordered.slice(0, 2) : ordered.slice(0, cells), extra = ordered.filter(a => !inCell.includes(a))
        const room = shared ? 0 : Math.max(0, cells - prot.length)
        const keptOthers = slotKeep(others, room, a => urgency(a), partnerMap)
        const drawnSet = new Set<HomeAgent>([...prot, ...keptOthers])
        const hidden = others.filter(a => !keptOthers.has(a))
        extra.forEach((a, i) => extraRows.set(a.paneId!, i))
        if (shared) for (const [pane, i] of shared) sharedPanes.set(pane, i)
        if (extra.length) groupSlot = { ...slot, compact: Math.ceil(extra.length / slot.cols) }
        const found = options.findMatch ? hidden.filter(options.findMatch).length : 0
        if (hidden.length) {
          overflow = { n: hidden.length, needs: hidden.filter(needsYou).length, ...(headerChip ? { page: 0, pages: 1, total: rolled.agents.length, listed: hidden.length } : {}), ...(found ? { found } : {}) }
          for (const a of hidden) { const k = a.paneId ? `node:${JSON.stringify(['pane', a.paneId])}` : `ephemeral:${a.sessionId}`; capped.push(k); cappedIn[k] = headerChip ? `${groupKey}::@listed` : groupKey }
        }
        group = { ...rolled, agents: rolled.agents.filter(a => drawnSet.has(a)) }
      } else if (slot && rolled.agents.length > slot.cols * slot.rows + (shared ? 1 : 0)) {
        // 368: in a compact project the chip is in the header for every group, so every cell holds a card (founder, 8 Oct: a
        // 1 × 1 slot with two live agents drew none, only "+2 more").
        const isLeads = rolled.name === '@leadership', cap = slot.cols * slot.rows + (shared ? 1 : 0) - 0, main = isLeads ? mainLeadOf(rolled.agents.filter(a => a.paneId && leads.has(a.paneId)), recentAt) : undefined
        const needs = needsYouOf
        const urgency = (a: HomeAgent) => needs(a) ? 0 : a.state === 'working' ? 1 : a.paneId && leads.has(a.paneId) ? 2 : 3
        // r3 (Lena, 6 Oct): in Leads, an agent that is not a lead (a pair without its partner here) ranks after every lead.
        const rank = (a: HomeAgent) => a === main ? -1 : isLeads && !(a.paneId && leads.has(a.paneId)) ? 4 + urgency(a) / 4 : urgency(a)
        // 683 r3: the extra place is the first page's alone (the lead and its Secretary); every other page and Find fit the saved capacity.
        const baseCap = cap - (shared ? 1 : 0)
        const first = slotKeep(rolled.agents, cap, rank, partnerMap)
        // 368: the box never grows; it pages through the rest in place. Page 0 is the most urgent `cap`; the others follow in
        // the group's order. Paging is a view: the saved cells are page 0's (`withSlotOccupancy` skips a turned page).
        // r6 (REVIEW-codex r5 P2): every page is chosen by the same pair-aware rule as the first (`slotKeep`; 335, PM rule
        // 6 Oct: a pair is never drawn without its partner): the members no page has shown yet rank first, and a pair still
        // follows its partner, which is drawn again beside it. A member that can never be drawn so (a pair in a box too small
        // for it and its partner) is on no page: it is `listed`, behind the same chip's list, as a full Leads slot's rest was.
        // r7 (REVIEW-codex r6 P2): a lead and its pairs page TOGETHER. A partner with a pair no page has shown ranks first
        // though the partner itself was shown, and its unseen pairs come before its seen ones, so every pair that fits beside
        // its partner gets a page (L1, L2 + P2, L3 + P3 in two cells: [L1, L2], [L2, P2], [L3, P3]). Only a pair in a one-cell
        // box can never fit; it alone is `listed`.
        const all: Array<Set<HomeAgent>> = [first], seen = new Set(first)
        const here = new Set(rolled.agents.map(a => a.paneId)), partnerOf = (a: HomeAgent) => { const q = a.paneId ? partnerMap.get(a.paneId)?.paneId : undefined; return q && q !== a.paneId && here.has(q) ? q : undefined }
        // r8 (REVIEW-codex r7 P2): no page limit. Every pass adds someone or stops, so the roster's size bounds it.
        if (headerChip && baseCap > 0) while (seen.size < rolled.agents.length) {
          const order = [...rolled.agents.filter(a => !(seen.has(a) && partnerOf(a))), ...rolled.agents.filter(a => seen.has(a) && partnerOf(a))]
          const owing = new Set<string>(); if (baseCap >= 2) for (const q of rolled.agents) { const lead = seen.has(q) ? undefined : partnerOf(q); if (lead) owing.add(lead) }
          const owed = (a: HomeAgent) => !seen.has(a) || (!!a.paneId && owing.has(a.paneId))
          let next = slotKeep(order, baseCap, a => (owed(a) ? 0 : 1000) + rank(a), partnerMap), fresh = [...next].filter(a => !seen.has(a))
          // A record slotKeep reads differently (a partner that is itself a pair): fall back to each member's own rank.
          if (!fresh.length) { next = slotKeep(rolled.agents, baseCap, a => (seen.has(a) ? 1000 : 0) + rank(a), partnerMap); fresh = [...next].filter(a => !seen.has(a)) }
          if (!fresh.length) break
          all.push(next); for (const a of fresh) seen.add(a)
        }
        const pages = all.length, page = pages > 1 ? Math.max(0, Math.floor(options.slotPage?.(groupKey) ?? 0)) % pages : 0
        let keep = all[page], listed = headerChip ? rolled.agents.filter(a => !seen.has(a)) : []
        // 477: while Find is on, a match this page holds back is drawn in place of the least urgent non-match (the current
        // match first, then the other matches, each by its own rank; slotKeep keeps a pair with its partner): `findView`.
        const find = options.findMatch
        if (find && rolled.agents.some(a => find(a) && !keep.has(a))) {
          // Finding the Secretary from another page reveals it in the shared cell, with its lead.
          keep = secPane && rolled.agents.some(a => a.paneId === secPane && find(a)) && !rolled.agents.some(a => a.paneId === options.findCurrent && a.paneId !== secPane) ? first : slotKeep(rolled.agents, baseCap, a => (a.paneId && a.paneId === options.findCurrent ? -30 : find(a) ? -20 : 0) + rank(a), partnerMap)
          findView = true
        }
        const hidden = rolled.agents.filter(a => !keep.has(a)), found = find ? hidden.filter(find).length : 0
        // A compact slot in the Find view has one page: its header chip lists everyone the view holds back (no page to turn).
        if (findView) listed = headerChip ? hidden : []
        overflow = { n: hidden.length, needs: hidden.filter(needs).length, ...(headerChip ? { page: findView ? 0 : page, pages: findView ? 1 : pages, total: rolled.agents.length, ...(listed.length ? { listed: listed.length } : {}) } : {}), ...(found ? { found } : {}) }
        for (const a of hidden) { const k = a.paneId ? `node:${JSON.stringify(['pane', a.paneId])}` : `ephemeral:${a.sessionId}`; capped.push(k); cappedIn[k] = listed.includes(a) ? `${groupKey}::@listed` : groupKey }
        group = { ...rolled, agents: rolled.agents.filter(a => keep.has(a)) }
      }
      // Compact rows only while the cards drawn are the lead and its Secretary.
      if (shared && [...shared.keys()].every(p => group.agents.some(a => a.paneId === p))) for (const [pane, i] of shared) sharedPanes.set(pane, i)
      const isCollapsed = group.name !== '@leadership' && collapsed.has(groupKey)
      const isSurfaced = isCollapsed && surfaced.has(groupKey) && rolled.agents.some(a => a.state === 'working')
      const all = agents.filter(a => projectKeyOf(a.projectId, a.projectName ?? 'Unassigned') === key && (a.group?.trim() || 'Ungrouped') === group.name)
      groups.push({ kind: 'group', projectKey: key, leadership: group.name === '@leadership', key: groupKey, title: group.name === '@leadership' ? 'Leadership' : group.name, y: y - 6, x: columnLeft, width: PER_ROW * COLUMN + 40, collapsed: isCollapsed, shown: group.agents.length, total: all.filter(a => !a.pending).length,
        working: all.filter(a => a.state === 'working' && !countable(a).needs).length, waiting: all.filter(a => !countable(a).needs && ['waiting', 'needs-you'].includes(agentWorkState(a.state, responderFor(a.paneId, receipts, runs, recentAt(a)), a.handoffWait))).length, needs: all.filter(a => countable(a).needs).length, unknown: all.filter(a => ['starting', 'unknown', 'gone'].includes(a.state) && a.availability !== 'suspended').length,
        activity: activityCounts((group.name === '@leadership' ? leadsOnly : all).filter(a => !a.pending).map(countable)), hiddenActivity: activityCounts((group.name === '@leadership' ? [] : all.filter(a => !a.pending && !group.agents.includes(a))).map(countable)),
        pending: (group.name === '@leadership' ? leadsOnly : all).filter(a => a.pending).length, ...(isSurfaced ? { surfaced: true } : {}),
        ...(groupSlot ? { slot: groupSlot } : {}), ...(overflow ? { overflow } : {}), ...(findView ? { findView } : {}), ...(isCollapsed && options.findMatch && all.some(options.findMatch) ? (f => ({ found: f.length, foundPanes: f.flatMap(a => a.paneId ? [a.paneId] : []) }))(all.filter(options.findMatch)) : {}), ...(rolled.name === borrower ? { reserveOf: `${key}::@reserve` } : {}), ...(!group.agents.length && foldedCount(group.name) ? { asleepOnly: foldedCount(group.name) } : {}) })
      y += GROUP_HEADER
      if (isCollapsed) {
        const header = groups.at(-1)!
        const container: HomeMapNode = { id: `group:${groupKey}`, kind: 'group', group: header, title: group.name, project: project.title, projectKey: key, projectId: project.id, state: 'group', x: columnLeft, y: header.y }
        nodes.push(container)
        for (const a of all) if (a.paneId) byPane.set(a.paneId, container)
        continue
      }
      // A row holding a lead grows to fit its workplate.
      let rowTop = y + 40
      for (let row = 0; row * PER_ROW < group.agents.length; row++) {
        const members = group.agents.slice(row * PER_ROW, (row + 1) * PER_ROW)
        const hasLead = members.some(a => a.paneId && leads.has(a.paneId))
        members.forEach((agent, index) => {
          const node: HomeMapNode = { leadership: group.name === '@leadership', ...pairFacts(agent), ...(agent.paneId && sharedPanes.has(agent.paneId) ? { sharedCell: sharedPanes.get(agent.paneId) } : {}), ...(agent.paneId && extraRows.has(agent.paneId) ? { extraRow: extraRows.get(agent.paneId) } : {}), id: cardKey(agent), kind: 'agent', title: agent.title, project: project.title, projectKey: key, projectId: project.id, state: agent.state,
            work: 'unknown', x: columnLeft + 140 + index * COLUMN, y: rowTop, agent,
            // 335 r3 (verifier R2-F3): a side role carries no lead workplate, not even a run coordinator's, so it never gets
            // lead chrome; the graph it launched stays on it as its run badges (below), the facts without the chrome.
            lead: agent.paneId && !isSideRole(agent.agentIdentity) ? leads.get(agent.paneId) : undefined,
            ...(agent.paneId && runBadges.byHost.has(agent.paneId) ? { runBadges: runBadges.byHost.get(agent.paneId) } : {}),
            ...(agent.paneId && runBadges.glyphs.has(agent.paneId) ? { runGlyph: runBadges.glyphs.get(agent.paneId) } : {}) }
          const responder = agent.state === 'awaiting' ? responderFor(agent.paneId, receipts, runs, recentAt(agent)) : undefined
          node.work = agentWorkState(agent.state, responder, agent.handoffWait)
          const assignedBy = responderFor(agent.paneId, receipts, runs, recentAt(agent))
          node.contact = assignedBy.kind === 'lead' ? 'delegated' : recentAt(agent) && now - recentAt(agent)! < 86_400_000 ? 'direct' : undefined
          if (node.work === 'waiting') node.waitReason = responder ? responderLabel(responder) : agent.handoffWait ? `Waiting for ${agent.handoffWait.on}` : undefined
          nodes.push(node); if (agent.paneId) byPane.set(agent.paneId, node)
          width = Math.max(width, node.x + 160)
        })
        rowTop += ROW + (hasLead ? LEAD_EXTRA : 0)
      }
      y = rowTop - 30
    }
    // 331 r2: the reserved cell, unless a group borrowed it: empty (drawn as nothing) or the "More groups" strip.
    if (reserveCell && !borrower) { groups.push({ kind: 'group', projectKey: key, key: `${key}::@reserve`, title: 'More groups', y: y - 6, x: columnLeft, width: PER_ROW * COLUMN + 40, shown: 0, total: 0, slot: reserveCell, reserve: true, ...(strip.length ? { strip } : {}) }); y += GROUP_HEADER }
    const members = nodes.filter(n => n.projectKey === key)
    const columnRight = Math.max(columnLeft + PER_ROW * COLUMN + 40, ...members.map(n => n.x + 160))
    const header = groups[groups.findIndex(g => g.kind === 'project' && g.key === key)]
    header.width = columnRight - columnLeft
    if (unplaced.length) header.unplaced = unplaced
    const tally: Partial<Record<WorkState, number>> = {}
    for (const n of members) {
      if (n.kind === 'group') { for (const [state, count] of [['working', n.group!.working], ['waiting', n.group!.waiting], ['needs-you', n.group!.needs]] as const) if (count) tally[state] = (tally[state] ?? 0) + count }
      else if (n.work) tally[n.work] = (tally[n.work] ?? 0) + 1
    }
    header.tally = tally
    bottom = Math.max(bottom, y)
    left = columnRight + PROJECT_GAP
  }
  width = Math.max(width, left - PROJECT_GAP)

  // Message connections fade; repeated traffic is one arrow with a count.
  const resolve = (agent: InteractionAgent) => agent.paneId ? byPane.get(agent.paneId) : undefined
  for (const c of connections) {
    const from = resolve(c.from), to = resolve(c.to)
    if (!from || !to || from === to) continue
    const aggregate = from.kind === 'group' || to.kind === 'group'
    const previous = aggregate ? links.find(l => l.kind === 'message' && l.from === from.id && l.to === to.id) : undefined
    if (previous) {
      previous.connections!.push(c); previous.count = (previous.count ?? 0) + c.items.length; previous.unresolved = (previous.unresolved ?? 0) + c.unresolved
      previous.connection = { ...previous.connection!, items: [...previous.connection!.items, ...c.items] }
    } else links.push({ from: from.id, to: to.id, kind: 'message', key: aggregate ? `collapsed:${JSON.stringify([from.id, to.id])}` : c.key, count: c.items.length, opacity: c.opacity, unresolved: c.unresolved, crossProject: c.crossProject, connection: c, connections: aggregate ? [c] : undefined })
  }
  // GAPS 10 (founder 17 Sep, "the link between a new agent and its creator is not visible"): one structural (580: drawn by home/wire-decay.ts)
  // trace creator → created per agent — from the spawn record, else the first delegation it received. Distinct from
  // message traffic; a collapsed group keeps the trace to its port (byPane resolves members to the group node).
  for (const a of agents) {
    if (!a.paneId) continue
    const to = byPane.get(a.paneId); if (!to) continue
    let creator: string | undefined = a.spawnedBy ?? undefined
    if (!creator) creator = receipts.filter(r => r.kind === 'delegation' && r.target.paneId === a.paneId && r.source.paneId && r.source.paneId !== a.paneId).sort((x, y) => x.at - y.at)[0]?.source.paneId
    const from = creator ? byPane.get(creator) : undefined
    if (!from || from === to) continue
    links.push({ from: from.id, to: to.id, kind: 'spawned', key: `spawned:${a.paneId}` })
  }
  // 580: per pair of cards, so a collapsed group keeps the wire to its port.
  const cardPair = (a: string, b: string) => JSON.stringify([a, b].sort()), waitedPairs = new Set<string>()
  for (const a of agents) for (const w of a.handoffWait?.open ?? []) {
    const from = a.paneId ? byPane.get(a.paneId) : undefined, to = byPane.get(w.paneId)
    if (from && to && from !== to) waitedPairs.add(cardPair(from.id, to.id))
  }
  for (const l of links) if (waitedPairs.has(cardPair(l.from, l.to))) l.waited = true
  for (const n of nodes) if (n.kind === 'agent' || n.kind === 'node') Object.assign(n, relevance(n.state, n.agent && recentAt(n.agent), options.pinned?.includes(n.agent?.paneId ?? n.id) ?? false, now))
  const unknownRecords = receipts.filter(r => endpointKey(r.source) === UNIDENTIFIED || endpointKey(r.target) === UNIDENTIFIED)
  const unknownHistory = messageConnections(receipts, { now }).filter(c => endpointKey(c.from) === UNIDENTIFIED || endpointKey(c.to) === UNIDENTIFIED)
  const model: HomeMapModel = compactHomeDefault({ nodes, links, groups, regions, unknownHistory, unknownRecords, width, height: Math.max(260, bottom) }, options.layoutWidth)
  if (capped.length) { model.capped = capped; model.cappedIn = cappedIn }
  { const needing = agents.filter(a => a.paneId && needsYouOf(a)).map(a => a.paneId!); if (needing.length) model.needing = needing }
  model.layoutDisclosure = JSON.stringify([(options.collapsedGroups ?? []).toSorted(), (options.collapsedRuns ?? []).toSorted(), (options.expandedRuns ?? []).toSorted()])
  if (collapsed.size) model.expandedLayout = homeMapModel(runs, agents, receipts, { ...options, expandedGroups: [...new Set([...(options.expandedGroups ?? []), ...(options.collapsedGroups ?? [])])], collapsedGroups: [], collapsedRuns: [] })
  return model
}
