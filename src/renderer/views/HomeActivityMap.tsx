import { useTerminalStore } from '../stores/terminalStore'
import { cardKey } from '../lib/pane-identity'
import { FEATURES } from '../../shared/feature-flags'
import { useSharedMapState } from './home/shared-map-state'
import { AGENT_CLIS } from '../../shared/agent-cli'
import { availabilityLabel, availabilityTitle } from '../../shared/agent-visible-status'
import { placementLine } from '../../shared/accounts'
import { agentMenuBlocked, demoteProjectLead, holdsForReveal, makeProjectLead, revealHeldAgent, wakeAsleepAgent } from './home/lead-and-wake'
import { AsleepChip as ProjectAsleepChip, AsleepDrawer, drawerGroups } from './home/AsleepDrawer'
import { ResumePicker } from './home/ResumePicker'
import { homeSelection } from './home-selection'
import { arrowMarkerSize, glyphR, STATUS_GLYPH_BOX_PX, statusGlyphViewBox } from './home/icon-floor'
import { BADGE_INSET, CARD_CHIP, CARD_CHIP_H, SvgDependencyBadges, DependencyBadges, badgeSlotWidth, headerPillScale } from './home/Badges'
import { TREE_GAPS } from './home-tree-metrics'
import { HomeIcon, HomeLegend, IconCount, IconRow, ProviderTile } from '../components/icons/HomeIcon'
import { agentWaits, paneKey, rollUp, waitKeys, type AgentWait, type HumanAction } from './home/human-actions'
import { useWaitAnswers } from './home/useWaitAnswers'
import { paneHasRow, publishAgentWaits, useDependencyBadges, useHandMap, useHands } from './home/dependency-badges-store'
import { HomeInspector } from './home/Inspector'
import { ScopeChip } from './home/ScopeChip'
import { FindBar, type FindBarHandle, type FindResult } from './home/FindBar'
import { FindGlows, FindMarks, FindEdges } from './home/FindMarks'
import { FIND_CAMERA_MS, findClusters, findEdgeHints, findLabelKeys, findLiftKeep, findOrder, findPlateFit, findStep, findZoom, type FindEntry } from './home/find-model'
import { RING_OUTSET_PX, RING_STROKE_PX } from './home/SelectionLayer'
import { withFindView } from './home/find-view'
import './home/find.css'
import { UndoToast } from './home/UndoToast'
import { DragGhost, LiveDragGhost } from './home/DragGhost'
import { agentFound, findHidden, findMatches, findTerm, homeShortcut, inspectorSubject, resolveScope, constraintKey, type FindExtra } from './home/inspector-model'
import { publishHomeConstraints, useHomeConstraints } from './home/constraints-store'
import { KEEP_VISIBLE_KEY, reportMapPins } from './home/map-pins-report'
import { activityIconItems, activitySentence, FIND_COPY, cardStateWord } from './home/home-copy'
import { judgeItemData, needsYouMeta } from './home/needs-you-data'
import { useInboxEntries } from '../stores/inboxStore'
import { useWorkObligations } from '../stores/workObligations'
import { useNeedsYouReveal } from './home/needs-you'
import { openDecisions } from '../components/judge/JudgeHost'
import { ResourceStrip } from './home/ResourceStrip'
import { DrawerChip, HomeDrawer, type HomeDrawerSpec } from './home/HomeDrawer'
import { TASKS_DRAWER_ID, tasksDrawerSpec } from './home/tasks-drawer'
import { drawerChipShown } from './home/drawer-seen'
import { cardEdgeBox } from './home/card-edge-box'
import { PacketLayer } from './home/PacketLayer'
import { PACKET_HALO_PX } from './home/packets'
import { steadyOpacity, TEASER_WIRE_PX, traceLive, useMapMotion } from './home/map-motion'
import { isMotionVisible, motionBoxOf } from './home/motion-visibility'
import { WorkStarts } from '../lib/work-start'
import { Minimap } from './home/Minimap'
import { MINI_H, MINI_W } from './home/minimap-model'
import { COLLAPSED_STALE_MS, asleepGroupKey } from './home/fold-rule'
import { layoutDocument } from './home/layout-store'
import { batchPackets, heartbeat, isStalled, observeReceipts, packetsFromFeed, packetTtl, type PacketEvent, type SeenReceipts } from './home/packets'
import { subscribeFeed } from './home/event-stream'
import { EventFeed } from './home/EventFeed'
import { COUNTER_STATES, fleetCounts, type CounterKey } from './home/resource-strip-model'
import { useJudgeFeed, useLaneFeed } from './home/useEventSources'
import { usePendingJudgeCards } from '../components/judge/DecisionsPill'
import { useHomeWorkSlot, HOME_WORK_REVEAL_EVENT, revealHomeWork } from '../lib/home-work-slot'
import './home-work-rail.css'
import { HomeWorkRail, openWorkPaneInMap, useWorkRailPreferences } from './HomeWorkRail'
import { PulseChip } from '../components/pulse/PulseChip'
import { cleanWorkText, orderedWorkRows, paneRoster, workPromptsOf, workRows, workOwnerName, type WorkRow } from './home-work-model'
import { hostedTaskRows, subjectOf, taskRows, TASK_STATE_WORD, taskAge, type HomeTaskRow } from './home-task-rows'
import { LeadTasks } from './home/LeadTasks'
import { useLanes } from '../stores/lanes'
import { useAgentPaneSelector } from '../stores/agentPaneStates'
import { useArchiveTierStore } from '../stores/archiveTierStore'
import { laneWaits, laneWorkRows, projectsWithOpenLanes } from './home/lane-rows'
import { lanePartyFacts, livePartyRows, sameLivePartyRows } from './home/lane-debtor'
import { useNotificationState } from '../stores/notificationCenter'
import { homeContainers, type HomeContainer } from './home-containers'
import { COLLAPSED_RESIZE_HANDLES, RESIZE_HANDLES, type ResizeHandle } from './home-layout-engine'
import { bandPath, containerBands } from './home-container-bands'
import { createPortal, flushSync } from 'react-dom'
import { useHomeDetailSlot } from '../lib/home-detail-slot'
import { homeArrangeArea } from '../lib/home-dock-width'
import { enterSecret } from '../lib/secret-ask'
import './home-layout.css'
import './home-interaction.css'
import './home-compress.css'
import './home/lod.css'
import './home/hit.css'
import './home/readiness.css'
import './home/traces.css'
import { useArrivals, type HomeReadiness } from './home/readiness'
import './home/working.css'
import './home/type.css'
import './home/lane-marks.css'
import { laneChipText, laneChipFor, laneVerdictFor, type LaneVerdict } from './home/lane-marks'
import './home/tasks.css'
import './home/card-align.css'
import { useSurfacedGroups, WORKING_PULSE_MS } from './home/working'
import { LodAgent, lodCardScale } from './home/LodAgent'
import { createCardCache, dataSignature, identityOf, type CardCache } from './home/card-cache'
import { freshAgents, freshNode, retainModel, type ModelKeeper } from './home/model-retention'
import { LodGroupChip } from './home/LodGroupChip'
import { useLodScene } from './home/useLodScene'
import { STOP_FAR, STOP_NEAR, collapsedTitleScale } from '../lib/home-lod'
import { ContainerHeader } from './home/ContainerHeader'
import { GitChip } from '../components/shared/GitChip'
import { groupResizeFloor } from './home/group-resize'
import { fitCardsOf, groupMembers } from './home-compress'
import { groupChevronHit, headerInsets, headerPresentation } from './home/header-content'
import { SelectionLayer, CardRelation } from './home/SelectionLayer'
import { drawnCardRect, type Rect } from './home/drawn-geometry'
import { hitOverlayEnabled, type HitRect } from './home/hit-model'
import { LinkStateIcon } from './home/LinkStateIcon'
import { PortMarks } from './home/PortMarks'
import { markOnLine, portMarkPx, rollUpEdgeMarks, sideOf, type PortLink } from './home/port-marks'
import { CONTAINER_RADIUS, relatedContainerCounts, selectionRelations } from './home/selection-states'
import { messageRate, relationshipFamilies, relationshipKind, relationshipDirections, relationshipMessageDirection } from './home-message-rate'
import { runPresentation, recordedFailureSummary } from './home-run-presentation'
import { waitingFlow } from './home-waiting-flow'
import { inlineSelectionModel, collapsedGroupBox, contentBox, cardWidthOf, isLeadCard, pointAlongRoute, projectTraffic } from './home-traffic'
import { CARD_BASE_H, cardVariantH, cardVariant, type CardVariant } from './home/card-width'
import { CARD_LAYOUT_ZOOM, TEXT_SCALE_STEP, cardTextScales, statusMinScale } from './home/card-zoom'
import { roundedCornerPx, routeTraces, setTraceCornerPx, setTraceCurved, subscribeTraceFallback, traceFallbackRevision, TRACE_ACTIVE, TRACE_CORNER_PX, TRACE_GLOW, TRACE_HISTORICAL, TRACE_IDLE, type TraceRequest } from './home/trace-routing'
import { TraceStub } from './home/TraceStub'
import { HoverIntent, HoverWires } from './home/HoverWires'
import { nextRouteView, wireInView, wireStays } from './home/wire-decay'
/** A message this recent keeps its trace ACTIVE (HW#110 hierarchy). */
const TRACE_ACTIVE_MS = 10 * 60_000
import { runActive, runActivity } from './graph-model'
import { HOME_SNAP, useHomeLayout } from './useHomeLayout'
import { MapToolPalette } from './home/MapToolPalette'
import { AddAgentPopover, AddAgentRefusal, AgentMenu, CanvasMenu, type AddAgentChoice } from './home/AddAgentPopover'
import { AddAgentGhost, GhostCard, addAgentPointer } from './home/AddAgentGhost'
import { addAgentSpot, effectiveTool, spawnTargetOf, spawnTargetLabel, toolCursor, toolShortcut, type SpawnTargetResult } from './home/map-tools'
import { spawnMapAgent, type MapSpawnBridge } from './home/map-spawn'
import { currentAppliedTheme } from '../lib/theme'
import type { HomeLayout, Point } from './home-layout'
import { SHARED_ROW_H, SLOT_GAP, SLOT_HEAD, SLOT_ROW, compactProjects, drawnPerGroup, loadPeaks, notePeaks, savePeaks, slotCellWidth, slotLookup } from './home/group-slots'
import { SLOT_COPY } from './home/home-copy'
import { SlotsIntro, dismissSlotsIntro, slotsIntroDismissed } from './home/SlotsIntro'
import { afterPaint } from '../lib/after-paint'
import { centreOn, frameArranged, clampZoom, fitBox, frameBox, fullyOffscreen, unionBox, wheelZoomFactor, zoomAbout, zoomAtCentre, type Box, type Camera } from './home-camera'
import { runTween, type Tween } from './home/camera-tween'
import { MAP_STEP_MS, MAP_VIEW_SETTLE_MS, currentMapView, mapBack, mapForward, pushMapView, registerMapStepper, startMapHistory, type MapHistory } from './home/map-history'
import { resolveFrameTarget, type TargetContainer } from './home/map-frame-target'
import { MapSpotlight } from './home/MapSpotlight'
import { kbd } from '../lib/platform'
import { frameZoomValue, type FrameRequest, type FrameResult } from '../../shared/map-frame'
import { CHROME_GAP_PX, insetRect, chromeInsets as computeChromeInsets, membersUnder, minimapRect, paletteRect, safeRect } from './home/chrome-insets'
import { HomeLayoutMenu, LayoutItems } from './HomeLayoutMenu'
import { HomeMapToolbar } from './HomeMapToolbar'
import { containersOf, headerLayoutKey, nodeLayoutKey } from './home-layout'
import { Fragment, memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type SyntheticEvent } from 'react'
import { swatchTripleForColorId } from '../../shared/tabColors'
import { useLiveDrag } from './home/move-store'
import type { AgentInteraction, InteractionAgent } from '../../shared/agent-interactions'
import type { GraphRunView } from './graph-model'
import { homeMapModel, dedupeHomeRuns, type HomeAgent, type HomeMapModel, type HomeMapNode, type HomeMapLink } from './home-map-model'
import { latestHandoff, handoffPurpose, handoffDelivery } from './home-handoff'
import { WORK_STATE_LABEL, activityBucket, conversation, endpointKey, homeOverview, overviewSpawnRequest, replyChain, responderFor, type RunProgress, type WorkState } from './home-overview-model'
import { ProjectIdentity } from '../components/shared/ProjectIdentity'
import { ProviderMark } from '../components/shared/ProviderMark'
import { useProviderOf } from '../lib/provider-of'
import { AccountIcon, AccountMoveIcon, HandIcon, InterruptedIcon, GroupIcon } from '../components/shared/Icons'
import { cancelPendingMoveWithToast } from '../lib/move-agent'
import { useDomainStore } from '../stores/domainStore'
import { requestAddProject, useHome } from '../lib/open-home'
import { requestAgentSpawn } from '../lib/spawn-request'
import { HomeOverview, useOverviewDisclosure } from './HomeOverview'
import { HomeDetailControl } from './HomeDetailControl'
import { RunBadge, RunGlyph } from './home/RunBadge'

/** 228: a card hosting no tasks hands LeadTasks no agents (it draws nothing without rows). */
const NO_AGENTS: HomeAgent[] = []
const WINDOWS = [
  { label: '1h', ms: 3_600_000 },
  { label: '24h', ms: 86_400_000 },
  { label: '7d', ms: 7 * 86_400_000 },
  { label: 'All', ms: Number.MAX_SAFE_INTEGER },
] as const

/** Persisted presentation preferences: which runs are expanded, which groups collapsed. 329 r3: one value per key for
 *  every mounted map (home/shared-map-state.ts) — they shape the model the layout writer reconciles. */
function useStoredList(key: string): [string[], (next: string[]) => void] {
  const [value, setValue] = useSharedMapState<string[]>(`stored-list:${key}`, () => {
    try { const v = JSON.parse(localStorage.getItem(key) ?? '[]'); return Array.isArray(v) ? v.filter(x => typeof x === 'string').slice(0, 500) : [] } catch { return [] }
  })
  return [value, next => {
    setValue(next)
    try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* keep the session preference */ }
  }]
}
const toggle = (list: string[], item: string) => (list.includes(item) ? list.filter(x => x !== item) : [...list, item])
/** 485 A2: a header button's count is bold, its words regular ("+1 more", "+3 · 1 needs you", "2/3"). */
const chipCount = (text: string) => { const m = /^(\+?\d+(?:\/\d+)?)(.*)$/.exec(text); return m ? <><span className="home-slot-more-n">{m[1]}</span>{m[2]}</> : text }

/** A group header's words. 373: the ungrouped agents are "Other agents" only beside other groups; alone in their project
 *  (a new user's first Home) they are just "Agents". `sole`: keys of groups with no other group (Leads included) in their project. */
export const groupLabel = (g: { key: string; leadership?: boolean; title: string }, sole?: ReadonlySet<string>): string =>
  g.leadership ? 'Leads' : g.title === 'Ungrouped' ? (sole?.has(g.key) ? 'Agents' : 'Other agents') : g.title
/** 373: the groups that are alone in their project. */
export function soleGroupKeys(groups: ReadonlyArray<{ kind: string; key: string; projectKey?: string }>): Set<string> {
  const byProject = new Map<string, string[]>()
  for (const g of groups) if (g.kind === 'group' && g.projectKey) byProject.set(g.projectKey, [...(byProject.get(g.projectKey) ?? []), g.key])
  return new Set([...byProject.values()].filter((keys) => keys.length === 1).flat())
}
/** §18.4: what the status line is about, per state — the tool/step, the ask, who it waits for, the reason — and since when. */
const ASK: Record<HumanAction['kind'], string> = { approval: 'approve', question: 'answer', decision: 'decide', escalation: 'escalated', hold: 'resume', message: 'message', monitor: 'monitor failing' }
const statusInputOf = (n: HomeMapNode, row: WorkRow | undefined, work: WorkState, label: string, badges: { human: HumanAction[]; waits: AgentWait[] }, receipts: AgentInteraction[], runs: GraphRunView[]): StatusInput => {
  const latest = n.agent?.activity?.latest
  // R-FLOOR (fix-C): the pane's last output is the fallback "since". Most panes report no tool activity (a Claude pane at
  // its prompt, a suspended one), and without it 55 of 56 founder cards painted no time at all. `lastOutputAt` is on
  // every agentPanes row (0 = never, which stays unknown). A pane that stopped, waits or asks has been in that state
  // since its last output; a WORKING pane's last output is only a moment, so that one line says "ago" (`sinceAgo`).
  const toolAt = latest?.timestamp ? Date.parse(latest.timestamp) : latest?.observedAt
  const outputAt = n.agent?.lastOutputAt || undefined
  const lastActivity = toolAt ?? outputAt
  // The work row's task, else the tool NAME — never a tool's raw summary (Addendum 12: raw tool text stays off the map).
  if (work === 'working') return { work, what: row?.task?.trim() || latest?.toolName, since: row?.at ?? lastActivity, sinceAgo: row?.at == null && toolAt == null }
  // 192: a turn that ended on an ask names who holds it (its owner, its lead, or you) and the ask's age — main's record, never a guess.
  const pw = n.agent?.waitingOn
  if (pw && (work === 'waiting' || work === 'needs-you')) return { work, what: waitingSubject(pw), since: pw.since }
  if (work === 'needs-you') { const h = badges.human[0]; return { work, what: h ? h.ask ?? ASK[h.kind] : undefined, since: h?.at ?? row?.at ?? lastActivity } }
  // 434 B: an idle agent waiting on its own hand-off names main's recipient, and "not delivered" while it is still out.
  const hw = n.agent?.handoffWait
  if (work === 'waiting' && hw) return { work, what: `${hw.on}${hw.more ? ` +${hw.more}` : ''}${hw.undelivered ? ' · not delivered' : ''}`, since: hw.since }
  // Waiting: the agent it waits for — a pending hand-off's recipient, else the lead that will answer its prompt (§16.4).
  if (work === 'waiting') { const wt = badges.waits[0]; const r = !wt && n.agent?.paneId ? responderFor(n.agent.paneId, receipts, runs) : undefined; return { work, what: wt?.otherName ?? (r?.kind === 'lead' ? r.title : undefined), since: wt?.at ?? row?.at ?? lastActivity } }
  if (work === 'failed') return { work, what: row?.reason, label, since: row?.at ?? lastActivity }
  if (work === 'idle') return { work, since: lastActivity }
  // 422: Monitoring names what it waits on, from a fixed table (`Monitoring · scheduled check · 4m`).
  if (work === 'monitoring') return { work, what: monitoringSubject(n.agent?.monitoringOn), label, since: row?.at ?? lastActivity }
  return { work, label, since: row?.at ?? lastActivity }
}
/** 368: the side of a project's persistent resize corner, world px (inside the project's 12 px padding). */
const CORNER_PX = 12
const status = (state: string) => ({ working: 'Working', awaiting: 'Needs you', blocked: 'Needs you', passed: 'Done', failed: 'Failed', pending: 'Not started', 'awaiting-verify': 'In review', idle: 'Idle', asleep: 'Asleep', 'no-agent': 'No agent running', monitoring: 'Monitoring', starting: 'Starting', unknown: 'No updates yet', hung: 'Not responding', gone: 'No updates yet' }[state] ?? state)
const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** Context caps (165, 191): "context 620k/turn · 62 % of 1.0M · threshold 600k · 12M/h · cache 96 %" with the proposed action and where it waits — never mid-work, never while work is open. */
const WHEN_TEXT={now:'at a boundary now','at-boundary':'after this lane','wait-idle':'once idle 10 min with no open work','blocked-mid-work':'after its open work is done (never mid-turn)'} as const
export function ContextChip({c,inline}:{c:NonNullable<HomeAgent['context']>;inline?:boolean}){
  const k=(n:number)=>n>=1_000_000?`${(n/1_000_000).toFixed(1)}M`:n>=1_000?`${Math.round(n/1_000)}k`:String(n)
  const win=c.window?` · ${Math.round(c.perTurn/c.window*100)} % of ${k(c.window)}`:' · window not reported'
  const text=`context ${k(c.perTurn)}/turn${win}${c.cap!==null?` · threshold ${k(c.cap)}`:''}${c.perHour!==null?` · ${k(c.perHour)}/h`:''}${c.cacheHit!==null?` · cache ${Math.round(c.cacheHit*100)} %`:''}`
  const verb=c.rotation?.action==='compact'?'compaction':'hand-off'
  const rot=c.rotation?`${verb} ${WHEN_TEXT[c.rotation.when]}${c.rotation.emergency?' · would exhaust the account before the reset (folded into its level on Health)':''}${c.rotation.deferred?' · deferred once':''}: ${c.rotation.why}`:null
  const Tag=inline?'span':'p'
  return <Tag className={inline?'home-inline-context':'home-inspector-context'} data-level={c.level} title={rot??`${text}${c.at?` · last turn ${new Date(c.at).toLocaleTimeString()}`:''}`}><span>{text}</span>{rot&&<span className="home-context-rotation">{c.rotation!.when==='blocked-mid-work'?`${verb} later`:c.rotation!.when==='now'?`${verb} due`:`${verb} at boundary`}</span>}</Tag>
}
/** The state shape (GUIDELINES §18.4, fixed 2026-09-18). Colour follows the shape, never replaces it: ● filled accent
 *  dot = working · ✋ a hand on the accent disc = needs you · ⌛ hourglass, neutral = waiting on agents · ! in a red
 *  ring = blocked / failed · ○ hollow ring at 60 % = idle · a check = accepted · a half disc = in review. */
export function StateGlyph({ work, x = 0, y = 0, r: base = 7, factor }: { work: StateGlyphKind; x?: number; y?: number; r?: number; /** Screen px per unit here: the glyph grows to the icon floor (§11a R1). */ factor?: number }) {
  const r = factor === undefined ? base : glyphR(work, base, factor)
  const common = { className: 'home-glyph', 'data-work': work } as const
  switch (work) {
    case 'working': return <circle {...common} cx={x} cy={y} r={r} />
    // 416 ◔: monitoring, its own state (founder's pick, card fc90687e): an accent ring with a clock hand, never the working dot.
    case 'monitoring': return <g {...common}><circle cx={x} cy={y} r={r * .85} className="home-glyph-ring" /><path className="home-glyph-mark" d={`M${x},${y} L${x + r * .5},${y - r * .45}`} /><circle cx={x} cy={y} r={r * .2} className="home-glyph-dot" /></g>
    // ✋ 357: THE hand (home-icons HAND_PATHS), the shape the chips, the counts and the status bar draw, in the needs-you colour.
    // It was four strokes on a filled disc: a second hand beside the chip's on the same card. Its box is 2.4 r (the chip's ink).
    case 'needs-you': return <g {...common} transform={`translate(${x - r * 1.2} ${y - r * 1.2}) scale(${r * .1})`}>{HAND_PATHS.map(d => <path key={d} className="home-glyph-hand" d={d} />)}</g>
    // ⌛: two triangles tip to tip, outline only, neutral.
    case 'waiting': return <path {...common} className="home-glyph home-glyph-ring" d={`M${x - r * .6},${y - r * .8} H${x + r * .6} L${x - r * .6},${y + r * .8} H${x + r * .6} Z`} />
    case 'review': return <g {...common}><circle cx={x} cy={y} r={r} className="home-glyph-ring" /><path d={`M${x},${y - r} A${r},${r} 0 0 0 ${x},${y + r}Z`} /></g>
    case 'accepted': return <g {...common}><circle cx={x} cy={y} r={r} /><path className="home-glyph-mark" d={`M${x - r * .5},${y} L${x - r * .1},${y + r * .45} L${x + r * .55},${y - r * .45}`} /></g>
    // !: a red ring with the mark inside (blocked / failed).
    case 'failed': return <g {...common}><circle cx={x} cy={y} r={r} className="home-glyph-ring" /><path className="home-glyph-mark" d={`M${x},${y - r * .5} V${y + r * .1}`} /><circle cx={x} cy={y + r * .42} r={r * .11} className="home-glyph-dot" /></g>
    case 'pending': return <circle {...common} cx={x} cy={y} r={r * .8} strokeDasharray="2 2.5" />
    case 'idle': return <circle {...common} cx={x} cy={y} r={r * .75} />
    // 270 ☾: asleep (archived or suspended at rest) — the Home icon set's moon (home-icons MOON) at .8 r, filled, muted.
    case 'asleep': { const m = r * .8, k = m / 7.5; return <path {...common} d={`M${x},${y - m} a${5 * k},${5 * k} 0 0 0 ${m},${m} A${m},${m} 0 1 1 ${x},${y - m}Z`} /> }
    default: return <g {...common}><circle cx={x} cy={y} r={r * .8} strokeDasharray="1 3" /><circle cx={x} cy={y} r={r * .2} className="home-glyph-dot" /></g>
  }
}
/** Container hover shows its grip's handle. The grip lives in a higher hit layer than the band, so mark it directly (no re-render). */
/** §3.2: 8×8 handles sit 11 screen px outside the selected container's box. the agent's ring uses the same outset. */
const HANDLE_OUTSET_PX = 11
/** 201: a collapsed group (its header row) shows its side and bottom handles only — width, and drag down to expand. */
const handlesOf = (c: { sizeKey: string }): readonly ResizeHandle[] => c.sizeKey.endsWith(':collapsed') ? COLLAPSED_RESIZE_HANDLES : RESIZE_HANDLES
const HANDLE_WORD: Record<ResizeHandle, string> = { n: 'top edge', ne: 'top-right corner', e: 'right edge', se: 'bottom-right corner', s: 'bottom edge', sw: 'bottom-left corner', w: 'left edge', nw: 'top-left corner' }
/** 281: a hovered card shows its ports (ALIGN-BRIEF #1). Marked directly, like the grip below, so a hover re-renders nothing. */
const hoverPorts = (card: Element, ownerId: string, on: boolean) => { for (const mark of (card as SVGElement).ownerSVGElement?.querySelectorAll('[data-port-mark]') ?? []) if (mark.getAttribute('data-owner') === ownerId) mark.toggleAttribute('data-hover', on) }
const hoverGrip = (band: Element, key: string, on: boolean) => { for (const grip of (band as SVGElement).ownerSVGElement?.querySelectorAll('.home-container-grip') ?? []) if (grip.getAttribute('data-container-key') === key) grip.setAttribute('data-hover', String(on)) }
const Glyph = ({ work, size = 12, fit = false }: { work: StateGlyphKind; size?: number; fit?: boolean }) => <svg className="home-glyph-inline" data-work={work} data-fit={fit || undefined} width={fit ? STATUS_GLYPH_BOX_PX : size} height={fit ? STATUS_GLYPH_BOX_PX : size} viewBox={fit ? statusGlyphViewBox(work) : '-9 -9 18 18'} aria-hidden><StateGlyph work={work} /></svg>

/** Factual stage progress: one segment per stage, a gate tick after a reviewed
 *  stage, a notch for each send-back, dashed segments for subgraphs. */
export function StageBar({ progress, label }: { progress: RunProgress; label: string }) {
  return <div className="home-stage-bar" role="img" aria-label={label} title="Solid segments = accepted; striped = in progress or review; empty = pending. This is stage status, not elapsed-time progress.">
    {progress.stages.map(s => <span key={s.id} className="home-stage" data-work={s.state} data-retry={s.sentBack > 0 || (s.gate?.incomplete ?? 0) > 0} title={`${s.id.replace(/_/g, ' ')} · ${WORK_STATE_LABEL[s.state]}${s.sentBack ? ` · sent back ${s.sentBack}×` : ''}${s.gate ? ` · gate ${s.gate.id.replace(/_/g, ' ')}: ${WORK_STATE_LABEL[s.gate.state]}${s.gate.incomplete ? ` (${s.gate.incomplete} incomplete review${s.gate.incomplete === 1 ? '' : 's'})` : ''}` : ''}`}>
      {s.gate && <i className="home-stage-gate" data-work={s.gate.state} />}
    </span>)}
    {progress.subgraphs.map(g => <span key={g.runId} className="home-stage home-stage-subgraph" data-sub={g.state} title={`Subgraph ${g.graph} · ${g.state}`} />)}
  </div>
}

export function progressLabel(p: RunProgress): string {
  const total = p.stages.length
  const parts = [total ? `${p.accepted}/${total} stages accepted` : 'No stages']
  if (p.counts.review) parts.push(`${p.counts.review} in review`)
  if (p.counts['needs-you']) parts.push(`${p.counts['needs-you']} need${p.counts['needs-you'] === 1 ? 's' : ''} you`)
  if (p.counts.failed) parts.push(`${p.counts.failed} failed`)
  if (p.retries) parts.push(`↺ ${p.retries} retr${p.retries === 1 ? 'y' : 'ies'}`)
  return parts.join(' · ')
}

/** A per-agent bar. Measured when stages are recorded (a graph node's work → review →
 *  accepted phases, or a lead's coordinated stages); striped and unlabelled
 *  "indeterminate" for live work with no recorded stages; absent otherwise. */
export function agentBar(n: HomeMapNode): { segments: WorkState[]; indeterminate: boolean; label: string } | undefined {
  if (n.lead?.runs.some(r => r.active)) {
    const stages = n.lead.runs.filter(r => r.active).flatMap(r => r.progress.stages.map(s => s.state))
    return { segments: stages, indeterminate: false, label: `${stages.filter(s => s === 'accepted').length}/${stages.length} coordinated stages accepted` }
  }
  if (n.kind === 'node' && n.run && n.node) {
    const id = Object.keys(n.run.nodes).find(k => `${n.run!.runId}:${k}` === n.id)!
    if (n.run.verifies[id]) return undefined
    const gated = Object.values(n.run.verifies).includes(id)
    const w = n.work ?? 'unknown'
    const phase: WorkState[] = w === 'accepted' ? ['accepted', 'accepted'] : w === 'review' ? ['accepted', 'review'] : w === 'failed' ? ['failed', 'pending'] : w === 'pending' ? ['pending', 'pending'] : [w, 'pending']
    const segments: WorkState[] = gated ? phase : [phase[0]]
    return { segments, indeterminate: false, label: gated ? `Work ${w === 'review' || w === 'accepted' ? 'done' : WORK_STATE_LABEL[phase[0]].toLowerCase()} · review ${w === 'accepted' ? 'passed' : w === 'review' ? 'in progress' : 'not started'}` : WORK_STATE_LABEL[w] }
  }
  if (n.agent?.activity?.compaction?.status === 'compacting') return { segments: [], indeterminate: true, label: 'Compacting · indeterminate (provider reports no percent)' }
  if (n.work === 'working') return { segments: [], indeterminate: true, label: 'Working · no recorded stages (indeterminate)' }
  return undefined
}

import { waitingSubject } from '../../shared/pane-wait'
import { NotificationMode } from './HomeNotificationMode'
import { AllowedForAgent } from '../components/shared/AllowedForAgent'
import { SurfacesBadge, surfacesCardPx, surfacesPaintedPx, surfacesSlotPx } from '../components/surfaces/SurfacesBadge'
import { CARD_GAP, CARD_GAP_MIN, DETAIL_MIN, fitRow, iconCountPx, nameMinPx, tasksChipPx, textPx, type RowFit, type RowItem } from './home/card-row-fit'
import { HAND_PATHS } from '../components/icons/home-icons'
import { ASLEEP_HINT, glyphKind, monitoringSubject, sinceShort, statusLine, type StateGlyphKind, type StatusInput } from './home/status-line'
import { cardRole, leadCrownFits, nameRowFit } from './home/card-name-row'
import { isSecretary, secretaryTag, SECRETARY_MARK_W } from './home/secretary'
import { SecretaryMark, SecretaryTag } from './home/SecretaryMarks'
import { CardName, splitCardTitle } from './home/CardName'
import { CARD_MORE, CARD_TOP_PAD, ICON_ROW_GAP, cardEdgeInsets, cardInterior, iconRowHeight, iconRowSizes, relationRowSlot, relationTrailingSlot } from './home/card-interior'
import { cardRows, auxiliaryRows, rowsPx, statusRowCentrePx, statusRowPx, CARD_OWN_SCALE, CARD_TYPE_PX, CARD_WEIGHT_STATE, type CardRows } from './home/card-layout'
import { openSurfaces, useOpenSurfacesPane, useSurfaceCounts } from '../components/surfaces/SurfacesHost'
import { stageComponent } from '../components/surfaces/ComponentStage'
import { CARD_REACH, cullBox, drawnInCull } from './home/viewport-cull'
import { cardVisibilityFailures, cardVisibilityReporter } from './home/card-visibility'

/** Is the map on screen right now: connected, no `display: none` ancestor, and a non-empty live box. */
function mapShowing(el: HTMLElement | null): boolean {
  if (!el?.isConnected) return false
  for (let n: HTMLElement | null = el; n; n = n.parentElement) if (getComputedStyle(n).display === 'none') return false
  const r = el.getBoundingClientRect()
  return r.width > 0 && r.height > 0
}
export { NotificationMode } from './HomeNotificationMode'

type PulseKind = 'arrival' | 'accepted' | 'resolved' | 'attention' | 'change'
/** What a one-shot pulse means, from the recorded transition only: a stage
 *  accepted, a wait or blocker cleared, a new need for attention, or arrival. */
export function pulseKind(n: Pick<HomeMapNode, 'kind'>, previous: string | undefined, next: string): PulseKind {
  if (previous === undefined) return 'arrival'
  const attention = (sig: string) => /needs-you|waiting|failed/.test(sig.split(':').slice(0, n.kind === 'run' ? 1 : 3).join(':')) || (n.kind === 'run' && Number(sig.split(':')[3]) > 0)
  if (n.kind === 'run') {
    const [, pa] = previous.split(':'), [, na] = next.split(':')
    if (Number(na) > Number(pa)) return 'accepted'
  } else if (next === 'accepted') return 'accepted'
  if (attention(next) && !attention(previous)) return 'attention'
  if (attention(previous) && !attention(next)) return 'resolved'
  return 'change'
}

/** §30.12: while a live move is on the map, a data poll must not re-render it (one render of the fleet costs > 100 ms on
 *  the founder's layout): the map keeps the props it had when the move started and catches up on the drop. */
export function HomeActivityMap(props: Parameters<typeof HomeActivityMapView>[0]) {
  const moving = !!useLiveDrag()
  const held = useRef(props)
  if (!moving) held.current = props
  return <HomeActivityMapMemo {...held.current} />
}

/** 266 A1: a group's folded sleepers: "+N asleep" expands them inline as cards; "Hide N asleep" folds them again. */
function AsleepChip({ n, idle = 0, scope, open, onToggle }: { n: number; idle?: number; scope: string; open: boolean; onToggle?: () => void }) {
  // Rule C: the folded are asleep (archived, no process) and/or idle (live, quiet, untouched for the window).
  const what = idle === 0 ? 'asleep' : idle === n ? 'idle' : 'idle or asleep'
  const asleep = n - idle, parts = [asleep && `asleep, conversation saved: ${asleep}`, idle && `running but quiet: ${idle}`].filter(Boolean).join('; ')
  const title = `Folded in ${scope} (${parts}): no open work, nobody touched them recently. ${open ? 'Click to fold them again.' : 'Click to show them here.'} Nothing is closed; the sidebar still lists every agent.`
  return <button type="button" className="home-group-asleep" data-asleep-folded={n} data-idle-folded={idle || undefined} data-home-control aria-expanded={open} title={title} disabled={!onToggle}
    onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onToggle?.() }}>{open ? `Hide ${n} ${what}` : `+${n} ${what}`}</button>
}

/** 335 r4 (founder 6 Oct: pairs get "some sort of special icon that they're paired"): the `paired` link at the 332 icon
 *  size, after the name; no text, the tooltip names the partner. On the pair's card; `PAIRED_ON_PARTNER` also marks the
 *  partner's card. */
const PAIRED_ON_PARTNER = false
function PairedGlyph({ n }: { n: HomeMapNode }) {
  const names = n.pairedWith ? [n.pairedWith.name] : PAIRED_ON_PARTNER ? (n.pairs ?? []).map(p => p.name) : []
  return names.length ? <HomeIcon id="paired" size={12} label={`Paired with ${names.join(', ')}`} className="home-card-paired" /> : null
}

function HomeActivityMapView({ runs: inputRuns, agents, visibilityAgents, receipts, recent = {}, now = Date.now(), query, onQuery, onInspect, onAgent, onRun, selectedPaneId, toolbar, onMessageLog, readiness = 'live', retired, asleepFolded, asleepIdle, asleepExpanded, asleepShown, onToggleAsleep, foldedAgents, archivedTier, onWoke, onPackets, drawers, visible }: {
  /** 470: authoritative live roster, before folding, so a stale projection cannot hide its own omission from diagnostics. */
  visibilityAgents?: readonly HomeAgent[]
  /** 329 r2: this map is on screen (Home open / its pane's tab active); only a shown or acted-in map writes the layout. */
  visible?: boolean
  /** 319: whether a group's sleepers are drawn (the global setting with the group's override); default: `asleepExpanded`. */
  asleepShown?: (groupKey: string) => boolean
  /** 319: asleep agents in the Archived tier: listed in their project's drawer, apart, never cards. */
  archivedTier?: readonly HomeAgent[]
  /** 319: the human woke this pane from the drawer: the owner keeps it a card from this frame. */
  onWoke?: (paneId: string) => void
  /** 266 A1: groups whose chip is expanded (their sleepers are cards), and the chip's toggle (one group, or a project's
   *  groups that have no strip because every member is folded). */
  asleepExpanded?: ReadonlySet<string>
  /** Rule C: of the folded, how many are live (idle / suspended, untouched), per group key: the chip names them. */
  asleepIdle?: Record<string, number>
  onToggleAsleep?: (groupKeys: string[]) => void
  /** 266: asleep agents folded per group key (`project::group`, home/fold-rule.ts): a plain "+N asleep" on the group strip, never cards. */
  asleepFolded?: Record<string, number>
  /** hotfix-r5: the folded agents themselves (not members): a packet to one lands on its group's strip, else its project's header. */
  foldedAgents?: readonly HomeAgent[]
  /** hotfix-r5: every packet as it starts, from every source, so the owner keeps its ends as cards for the packet's lifetime. */
  onPackets?: (events: PacketEvent[]) => void
  /** Retired agents per group key (`project::group`, docs/PLAN-AUTO-RETIRE.md): a count glyph on the group strip, never a card. */
  retired?: Record<string, number>
  /** Load progression (hr-live-2 §2): `loading` paints the saved layout as a dim skeleton, `hydrating` lets agents enter staggered, `live` is the steady map. */
  readiness?: HomeReadiness
  /** Status and search from the host, rendered in the map's single toolbar row. */
  toolbar?: React.ReactNode
  /** Opens the full message log (contextual; there is no separate tab). */
  onMessageLog?: () => void
  runs: GraphRunView[]; agents: HomeAgent[]; receipts: AgentInteraction[]; recent?: Record<string, number>; now?: number; query: string
  /** Find on map (⌘F): the host owns `query`; when given, the toolbar renders the Find field. */
  onQuery?: (query: string) => void
  /** 223: host lists shown as a count chip in the toolbar row and a drawer in the inspector's slot (open requests, past runs). */
  drawers?: HomeDrawerSpec[]
  onInspect?: (agent?: InteractionAgent) => void
  onMessages?: (message: AgentInteraction) => void
  onAgent: (agent: InteractionAgent) => void; onRun: (run: GraphRunView) => void
  /** The pane selected elsewhere (sidebar/terminal). Home follows it without moving the camera. */
  selectedPaneId?: string
}) {
  const surfaceCounts = useSurfaceCounts()
  const providerOf = useProviderOf()
  // 196: an agent's provider mark in the panels beside the map (not the card: Lane B), from its pane, never its title.
  const endMark = (a?: { paneId?: string; sessionId?: string } | null) => { const p = a ? providerOf(cardKey(a)) : null; return p ? <ProviderMark provider={p} className="pm-gap" /> : null }
  const runs = useMemo(() => dedupeHomeRuns(inputRuns), [inputRuns])
  const workPreferences = useWorkRailPreferences()
  const shell = useRef<HTMLDivElement>(null)
  const narrowWork = false
  const workSlot = useHomeWorkSlot(s => s.element)
  const [workScope, setWorkScope] = useState<string>()
  // 211c: the Lead shell pane whose conversation the human is choosing to resume (null: no picker open).
  const [resumeFor, setResumeFor] = useState<{ paneId: string; name: string } | null>(null)
  const workOrder = useRef(new Map<string, number>())
  const notifications = useNotificationState()
  // 275 r3: one obligations poll for the window, shared with the status bar's Needs-you chip.
  const { obligations, unavailable: workUnavailable } = useWorkObligations()
  useEffect(() => {
    const reveal = () => workPreferences.update({ collapsed: false })
    window.addEventListener(HOME_WORK_REVEAL_EVENT, reveal)
    return () => window.removeEventListener(HOME_WORK_REVEAL_EVENT, reveal)
  }, [workPreferences.update])
  // 275 r4 (G2): the bar's "N need you" chip opens Needs you unscoped, with its group open.
  useNeedsYouReveal(workPreferences.value, workPreferences.update, () => setWorkScope(undefined))
  const inboxEntries=useInboxEntries() // WS-027 r8 #3: parked agent messages older than 2 min are Needs-you items
  const lanes=useLanes()
  const judgeCards=usePendingJudgeCards()
  // 334: the work model is derived from data, never from the selection or the camera; memoised so a switch, a pan or a zoom
  // re-render does not rebuild it (agentWaits alone was ~120 ms per render on the founder's 772 panes: a linear pane
  // resolution and an assignment regex per hand-off row).
  // 713: whether an asker is asleep or closed comes from every tab's panes, never from the agents the map draws.
  const paneTabs=useTerminalStore(s=>s.tabs),panes=useMemo(()=>paneRoster(Object.values(paneTabs)),[paneTabs])
  const workData=useMemo(()=>workRows({runs,agents,panes,receipts,obligations,prompts:workPromptsOf(notifications),judgeCards,inbox:inboxEntries,now}),[runs,agents,panes,receipts,obligations,notifications,judgeCards,inboxEntries,now])
  // 416 (Reviewer r1 P1): the hands are the app-level actionable set (home/hand-set.ts), the same items the status bar,
  // sidebar and toolbar count, whether or not Home is mounted. Home reads them; it no longer produces them.
  const humanAll=useHands(),humanByKey=useHandMap()
  // E1 (357): what each open lane's debtor (the party owing its next move) is doing, from what Home already reads: every
  // live agent row (a folded live pane is not on the map), the map's own cards, every tab's sleep stamps, main's tier
  // stamps and the hands. A lane says "running" only while that party works (home/lane-debtor.ts). No new clock.
  const tierAt=useArchiveTierStore(s=>s.tierAt)
  const liveParties=useAgentPaneSelector(livePartyRows,sameLivePartyRows)
  const laneFacts=useMemo(()=>{const m=lanePartyFacts({lanes,live:[...liveParties,...agents],tabs:Object.values(paneTabs),tierAt,needsYou:id=>paneHasRow(humanByKey,id)});return (id:string)=>m.get(id)},[lanes,liveParties,agents,paneTabs,tierAt,humanByKey])
  // Lanes (docs/PLAN-LANES.md): one WORK row per lane, from the lane store.
  const orderedWork=useMemo(()=>orderedWorkRows([...workData.rows,...laneWorkRows(lanes,now,laneFacts)],workOrder.current),[workData,lanes,now,laneFacts])
  // Dependency badges (§3.8, §18.3): unique items per pane, group and project.
  const domains = useDomainStore(s => s.domains)
  const answeredAt=useWaitAnswers(domains.map(d=>d.projectPath),agents,orderedWork,now)
  const receiptText=useMemo(()=>new Map(receipts.map(r=>[r.id,r.text])),[receipts])
  // founder.137: Home task rows — a pure grouping of the SAME Work items, with the SAME order map, so Home and the
  // Work rail can never disagree about what exists or about what order it is in.
  const taskModel=useMemo(()=>taskRows({rows:orderedWork,runs,agents,lanes,receipts,order:workOrder.current,now}),[orderedWork,runs,agents,lanes,receipts,now])
  // 477 (DESIGN-477 §1.1): Find reads what a card says plus the words that live elsewhere: the lanes it owns or reviews, the
  // tasks it hosts and what it is working on. One matcher for the cards, the agents a slot holds back and the results list.
  // Nothing here runs with an empty (or one-letter) query.
  const findQuery = findTerm(query)
  const findExtra = useMemo<FindExtra | undefined>(() => {
    if (!findQuery) return undefined
    const words = new Map<string, string[]>()
    const add = (paneId: string | undefined, ...w: string[]) => { if (paneId) words.set(paneId, [...(words.get(paneId) ?? []), ...w]) }
    for (const l of lanes) { add(l.owner.paneId, l.id, l.title); if (l.reviewer.paneId !== l.owner.paneId) add(l.reviewer.paneId, l.id, l.title) }
    for (const r of taskModel.rows) add(r.hostPaneId, r.title)
    return paneId => [...(words.get(paneId) ?? []), subjectOf(paneId, { rows: taskModel.rows, items: orderedWork, agents })?.full]
  }, [findQuery, lanes, taskModel, orderedWork, agents])
  // §1.4: the current match (a layout key) is Find's own; it is never the selection. `findCentre`: the camera goes to it once
  // it is drawn (a match a slot held back is drawn by the next model, §1.3).
  const [findCurrent, setFindCurrent] = useState<string>()
  const findCurrentPane = findCurrent?.startsWith('node:["pane",') ? (JSON.parse(findCurrent.slice(5)) as [string, string])[1] : undefined
  // Where a project has open lanes, its hourglass comes from the lane store, not the ledger heuristic.
  const lanedProjects=useMemo(()=>projectsWithOpenLanes(lanes),[lanes])
  const waitsAll=useMemo(()=>[...agentWaits({rows:orderedWork.filter(r=>r.source!=='lane'),agents,runs,now,answeredAt,textOf:id=>receiptText.get(id)}).filter(w=>!lanedProjects.has(w.projectKey)),...laneWaits(lanes,agents)],[orderedWork,agents,runs,now,answeredAt,receiptText,lanedProjects,lanes])
  const waitsByKey=useMemo(()=>rollUp(waitsAll,waitKeys),[waitsAll])
  // The WORK header's board: the lead pane of the newest open lane in the focused project (or any).
  const [boardSurfaces,setBoardSurfaces]=useState<Array<{id:string;paneId:string;seenAt:string|null;updatedAt:string}>>([])
  useEffect(()=>{let disposed=false;const api=(window.workspace as unknown as {surfaces?:{list:(f:unknown)=>Promise<{surfaces:Array<{id:string;provenance:{paneId:string|null};seenAt:string|null;updatedAt:string}>}>;onUpdated?:(cb:()=>void)=>()=>void}}|undefined)?.surfaces;const read=async()=>{if(!api)return;try{const r=await api.list({viewer:'status'});if(!disposed)setBoardSurfaces((r?.surfaces??[]).filter(x=>x.provenance.paneId).map(x=>({id:x.id,paneId:x.provenance.paneId!,seenAt:x.seenAt,updatedAt:x.updatedAt})))}catch{/* no surfaces api */}};void read();const off=api?.onUpdated?.(()=>{void read()});return()=>{disposed=true;off?.()}},[lanes.length])
  const boardLane=[...lanes].filter(l=>l.lead&&!['shipped','dropped'].includes(l.state)).sort((a,b)=>b.updatedAt-a.updatedAt)[0]
  const boardSurface=boardLane?boardSurfaces.find(x=>x.paneId===boardLane.lead!.paneId):undefined
  const workBoard=boardLane&&boardSurface?{paneId:boardLane.lead!.paneId,leadName:boardLane.lead!.name??'Lead',unseen:boardSurface.seenAt===null||boardSurface.seenAt<boardSurface.updatedAt?1:0,onOpen:()=>openSurfaces({paneId:boardLane.lead!.paneId,surfaceId:boardSurface.id})}:undefined
  useEffect(()=>publishAgentWaits(waitsByKey),[waitsByKey]) // the sidebar tree reads the same counts (hr-sidepanel)
  const unionOf=<T extends {id:string}>(lists:Array<T[]|undefined>)=>[...new Map(lists.flatMap(l=>l??[]).map(i=>[i.id,i])).values()]
  const [size, setSize] = useState({ width: 900, height: 550 })
  const sizeRef = useRef(size)
  sizeRef.current = size
  const [measured, setMeasured] = useState(false)
  const domainOf = (id?: string | null) => (id ? domains.find(d => d.id === id) : undefined)
  const [selected, select] = useState<string>()
  const [selectedLink, selectLink] = useState<string>()
  /** The selected TASK (§4). A task selection never resizes a card and never expands a section. */
  const [selectedTask, selectTask] = useState<string>()
  // 272b: the selected task's assignees, ringed on the map (a ring only: no fill, no rect, no dimming of the rest).
  const taskAssignees = useMemo(() => new Set(taskModel.rows.find(r => r.id === selectedTask)?.assignees ?? []), [taskModel.rows, selectedTask])
  /** The hovered row's card, rendered in the screen overlay layer — never in a `foreignObject`, never in a rect. */
  const [taskTip, setTaskTip] = useState<{ row: HomeTaskRow; x: number; y: number } | undefined>()
  /** HW#110: the trace under the pointer — it lights whole, the rest dim to 40 %. */
  const [hoveredTrace, setHoveredTrace] = useState<string>()
  // 580: the card the pointer settled on (its wires show in `HoverWires`), and the area wires are routed for.
  const [hoverIntent] = useState(() => new HoverIntent())
  useEffect(() => () => hoverIntent.clear(), [hoverIntent])
  const routeView = useRef<ReturnType<typeof nextRouteView>>(undefined)
  const [legendOpen, setLegendOpen] = useState(() => { try { return localStorage.getItem('home-map-legend') === 'true' } catch { return false } })
  const setLegend = (open: boolean) => { setLegendOpen(open); try { localStorage.setItem('home-map-legend', String(open)) } catch {} }
  const toggleLegend = () => setLegend(!legendOpen)
  const legendButton = useRef<HTMLButtonElement>(null)
  // QA-15: Esc closes the Legend like the Layout drawer and the menus — from anywhere but a
  // terminal or a text field (Esc belongs to them) — and focus goes back to its button.
  useEffect(() => {
    if (!legendOpen) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      const t = e.target as HTMLElement | null
      if (t?.closest?.('.xterm, input, textarea, select, [contenteditable="true"]')) return
      e.preventDefault()
      setLegend(false)
      legendButton.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [legendOpen])
  const [detailsOpen, setDetailsOpenState] = useState(() => { try { return localStorage.getItem('home-details-expanded') === 'true' } catch { return false } })
  const [detailRevealRequest, requestDetailReveal] = useState(0)
  const setDetailsOpen = (next: boolean) => { setDetailsOpenState(next); if (next) requestDetailReveal(n => n + 1); try { localStorage.setItem('home-details-expanded', String(next)) } catch {} }
  const [records, setRecords] = useState<'unknown' | 'traffic' | 'runs' | 'activity'>()
  const showRecords = (next: typeof records) => { setRecords(next); if (next) requestDetailReveal(n => n + 1) }
  const [activityPane, setActivityPane] = useState<string>()
  const activityAgent=agents.find(a=>a.paneId===activityPane)
  const [pinned, setPinned] = useStoredList(KEEP_VISIBLE_KEY)
  // 645 r2: "Keep visible" also keeps the pane out of main's Archived tier.
  useEffect(() => { reportMapPins() }, [pinned])
  const [expandedProjects, setExpandedProjects] = useStoredList('home-expanded-project-runs')
  const [expandedGroups, setExpandedGroups] = useStoredList('home-expanded-agent-groups')
  const [collapsedGroups, setCollapsedGroups] = useStoredList('home-collapsed-groups')
  const detailSlot = useHomeDetailSlot(s => s.element)
  // Reveal only on an explicit details/records request, after its portal commits.
  // Polling and user scrolling must not continually reset the dock's position.
  useLayoutEffect(() => {
    if (detailRevealRequest && detailSlot?.querySelector('.home-inspector-rail')) detailSlot.scrollTop = 0
  }, [detailRevealRequest, detailSlot])
  const inspectionRequest = useHome(s => s.inspectionRequest)
  const selectionRequest = `${selectedPaneId ?? ''}:${inspectionRequest}`
  const appliedSelection = useRef<string | undefined>(undefined)
  const messageDockRequest = useRef<string | undefined>(undefined)
  const unresolvedSelection = useRef<string | undefined>(undefined)
  if (!selectedPaneId) { appliedSelection.current = undefined; unresolvedSelection.current = undefined }
  const revealSelection = !!selectedPaneId && appliedSelection.current !== selectionRequest
  const [windowLabel, setWindowLabel] = useState<(typeof WINDOWS)[number]['label']>('24h')
  // First-seen order keeps agents where they are as their activity changes.
  const order = useRef<Record<string, number>>({})
  for (const a of agents) { const k = cardKey(a); if (order.current[k] === undefined) order.current[k] = Object.keys(order.current).length }
  const messageWindowMs = WINDOWS.find(w => w.label === windowLabel)!.ms
  // Membership is live: new work appears as it is recorded, appended in first-seen
  // order, while the camera and the selection stay exactly where the user left them.
  const retainedPanes = useRef(new Set<string>())
  const previousPanes = useRef(new Set(agents.map(cardKey)))
  const presentPanes = new Set(agents.map(cardKey))
  for(const key of retainedPanes.current)if(!presentPanes.has(key))retainedPanes.current.delete(key)
  if(selectedPaneId && presentPanes.has(selectedPaneId) && !previousPanes.current.has(selectedPaneId))retainedPanes.current.add(selectedPaneId)
  previousPanes.current=presentPanes
  // hr-live-2 §6: a collapsed group with a working member is surfaced (header accent, 30 s linger); L2c: never re-laid-out.
  const surfacedGroups = useSurfacedGroups(agents, collapsedGroups, now)
  // 201: a re-parented card is in its new group from the drop on — the drop's geometry is committed with the membership
  // it previewed (Design grown around the card), not the old one for the poll or two before `setGroup` reports back (in
  // that gap Testing grew over the card, pushed Leads and Design 380 px down, and that geometry was the one saved).
  // Each entry lives until the poll agrees (or 15 s, when setGroup failed and the poll never will).
  // 329 r3: shared by every mounted map, so a map that takes the layout writer lease within the window reconciles the drop.
  const [pendingGroups, setPendingGroups] = useSharedMapState<Record<string, string | null>>('pending-groups', () => ({}))
  const groupOfAgent = (a: (typeof agents)[number]) => a.group?.trim() || null
  const placedAgents = useMemo(() => Object.keys(pendingGroups).length ? agents.map(a => a.paneId && a.paneId in pendingGroups && groupOfAgent(a) !== pendingGroups[a.paneId] ? { ...a, group: pendingGroups[a.paneId] ?? undefined } : a) : agents, [agents, pendingGroups])
  useEffect(() => {
    const settled = Object.keys(pendingGroups).filter(id => agents.some(a => a.paneId === id && groupOfAgent(a) === pendingGroups[id]))
    if (settled.length) setPendingGroups(p => Object.fromEntries(Object.entries(p).filter(([id]) => !settled.includes(id))))
  }, [agents, pendingGroups])
  useEffect(() => { if (!Object.keys(pendingGroups).length) return; const t = setTimeout(() => setPendingGroups({}), 15000); return () => clearTimeout(t) }, [pendingGroups])
  // 425 (founder, 13 Oct: a pane spawned into a new "Docs" group arrived as a collapsed header): a collapsed choice is saved
  // per group key and outlived its group, so a group that came back long after was born collapsed. A key whose group no
  // longer EXISTS (no agent of it on the roster: awake, asleep, folded or in the Archived tier) for COLLAPSED_STALE_MS is
  // dropped. Never while the roster is loading or empty (a blip is not a departure), and never a group the human collapsed
  // whose agents are all asleep or archived: that group still exists and keeps its choice.
  const collapsedGone = useRef(new Map<string, number>())
  useEffect(() => {
    if (readiness !== 'live' || !collapsedGroups.length || !placedAgents.length) return
    const here = new Set([...placedAgents, ...(foldedAgents ?? []), ...(archivedTier ?? [])].map(asleepGroupKey)), gone = collapsedGone.current
    for (const k of [...gone.keys()]) if (here.has(k) || !collapsedGroups.includes(k)) gone.delete(k)
    for (const k of collapsedGroups) if (!here.has(k) && !gone.has(k)) gone.set(k, now)
    const stale = collapsedGroups.filter(k => gone.has(k) && now - gone.get(k)! >= COLLAPSED_STALE_MS)
    if (!stale.length) return
    for (const k of stale) gone.delete(k)
    setCollapsedGroups(collapsedGroups.filter(k => !stale.includes(k)))
  }, [readiness, collapsedGroups, placedAgents, foldedAgents, archivedTier, now]) // eslint-disable-line react-hooks/exhaustive-deps
  // 425 r2 (PM ruling 13 Oct): a NEW pane spawned into a collapsed group expands that group, once, at the moment it arrives
  // (a person or an agent just started work there; hiding it behind a header was the founder's complaint). A pane the map
  // has known in any tier (awake, asleep, folded, Archived) is not new: an agent that wakes, or everything coming back
  // after a restart (the first live roster is the baseline), never expands a group the human collapsed, and collapsing
  // it again afterwards holds (its panes are known by then).
  const knownPanes = useRef<Set<string> | undefined>(undefined)
  useEffect(() => {
    if (readiness !== 'live') return
    const roster = [...placedAgents, ...(foldedAgents ?? []), ...(archivedTier ?? [])]
    if (!knownPanes.current) { if (placedAgents.length) knownPanes.current = new Set(roster.flatMap(a => a.paneId ? [a.paneId] : [])); return }
    const known = knownPanes.current, born = placedAgents.filter(a => a.paneId && !known.has(a.paneId) && !a.asleep)
    for (const a of roster) if (a.paneId) known.add(a.paneId)
    const open = [...new Set(born.map(asleepGroupKey))].filter(k => collapsedGroups.includes(k))
    if (!open.length) return
    setCollapsedGroups(collapsedGroups.filter(k => !open.includes(k))); setExpandedGroups([...new Set([...expandedGroups, ...open])])
  }, [readiness, placedAgents, foldedAgents, archivedTier, collapsedGroups]) // eslint-disable-line react-hooks/exhaustive-deps
  // 266 A3: what the owner folded (asleep cards and their groups) is not a departure: the settle keeps no room for it.
  const foldedKeys = useMemo(() => new Set((foldedAgents ?? []).flatMap(a => [`node:${JSON.stringify(['pane', a.paneId])}`, headerLayoutKey('group', asleepGroupKey(a))])), [foldedAgents])
  // 266 A1 (Leo, A-r1): a project whose every agent is folded keeps a compact header for its chip; no cards, no room.
  const foldedProjects = useMemo(() => [...new Map((foldedAgents ?? []).map(a => [a.projectId ?? a.projectName ?? 'Unassigned', { id: a.projectId ?? null, title: a.projectName ?? 'Unassigned' }])).values()], [foldedAgents])
  // 331: every group with a folded (asleep or quiet) member, with how many; a group that has a slot stays drawn with them all
  // asleep. The saved slots are read from the shared document (329); their signature re-runs the model after an Arrange.
  const foldedGroups = useMemo(() => [...(foldedAgents ?? []).reduce((m, a) => { const k = asleepGroupKey(a), e = m.get(k); if (e) e.count++; else m.set(k, { projectId: a.projectId ?? null, projectTitle: a.projectName ?? 'Unassigned', group: a.group?.trim() || 'Ungrouped', count: 1 }); return m }, new Map<string, { projectId: string | null; projectTitle: string; group: string; count: number }>()).values()], [foldedAgents])
  const savedSlots = layoutDocument.current.slots, slotsSig = JSON.stringify(savedSlots ?? null)
  /** 368: the page each full slot shows (0 = its first; the "+N" in its header turns it). A view, never saved. */
  const [slotPages, setSlotPages] = useState<Record<string, number>>({})
  const lastActive = useRef(new Map<string, number>())
  const needsYouPanes = useMemo(() => new Set(workData.rows.filter(r => r.group === 'Needs you').map(r => r.owner?.paneId).filter(Boolean)), [workData.rows])
  const variantOf = (n: HomeMapNode): CardVariant | undefined => {
    if (n.kind !== 'agent') return undefined
    // 683 r3: the two cards of a one-cell Leads area are each one compact row (the Asleep form) so both fit the saved cell.
    if (n.sharedCell !== undefined || n.extraRow !== undefined) return 'asleep'
    const lead = isLeadCard(n)
    const work = n.agent?.paneId && needsYouPanes.has(n.agent.paneId) ? 'needs-you' : n.work ?? 'unknown'
    // 281 verdict F1: a card is the 36-px asleep variant exactly when 270's glyph is the moon (one test, `glyphKind`).
    const v = cardVariant({ lead, asleep: glyphKind(work, { archived: n.agent?.asleep, suspended: n.agent?.availability === 'suspended' }) === 'asleep', work, compacting: n.agent?.activity?.compaction?.status === 'compacting', lastActiveAt: lastActive.current.get(n.id), now })
    if (v === 'active' && work !== 'unknown' && cardVariant({ lead: false, asleep: false, work, now }) === 'active') lastActive.current.set(n.id, now)
    // 317 r2: a selected card keeps its variant. (A selected Quiet card used to open to the Active height for its action row,
    // which moved its rows; the actions are now an overlay.) A sleeper stays one row (no Wake: a click on the card wakes it, 270).
    return v
  }
  // 477: `find` only for the model the map draws; Arrange and the slot planner (`slotModel`) never see Find's view (§1.3).
  const modelFor = (slots: HomeLayout['slots'], allFoldedGroups = false, find = false) => {
    const findMatch = find && findQuery ? (a: HomeAgent) => agentFound(a, findQuery, findExtra) : undefined
    const m = homeMapModel(runs, placedAgents, receipts, { retainedPaneIds:[...retainedPanes.current], recent, now, pinned, query, selectedPaneId, layoutWidth: size.width, foldedProjects,
      expandedProjects, expandedGroups,
      collapsedGroups, surfacedGroups, messageWindowMs, order: order.current, foldedGroups, allFoldedGroups, slotOf: slotLookup({ slots }), compactOf: compactProjects({ slots }), slotPage: k => slotPages[k] ?? 0, hasRow: id => paneHasRow(humanByKey, id),
      ...(findMatch ? { findMatch, findCurrent: findCurrentPane } : {}) })
    // 471: give Arrange the same grown slot the budgeted chip will paint into.
    for (const n of m.nodes) if (n.kind === 'agent') {
      const chip = !n.agent?.noAgent && laneChipFor(n.agent, lanes, now)
      const lead = isLeadCard(n)
      if (n.sharedCell !== undefined || n.extraRow !== undefined) { n.cardSlotHeight = SHARED_ROW_H; continue }
      if (!chip && !lead) continue
      const subject = subjectOf(n.agent?.paneId, { rows: taskModel.rows, items: orderedWork, agents })
      n.cardHasSubject = !!subject && cleanWorkText(subject.full, 65) !== workOwnerName(n.agent ?? { title: n.title })
      const height = cardVariantH(variantOf(n) ?? 'active', !!chip, n.cardHasSubject)
      const extra = lead ? auxiliaryRows({ tileScreen: 1, prominent: true, selected: false, contentPx: Infinity }, { work: false, run: !!n.runBadges?.length, pending: !!n.agent?.pendingMove }).reservedPx : 0
      n.cardSlotHeight = n.sharedCell !== undefined ? SHARED_ROW_H : lead ? height + extra : Math.max(CARD_BASE_H.worker, height)
    }
    const folded = m.capped?.length ? new Set([...foldedKeys, ...m.capped]) : foldedKeys
    return folded.size ? { ...m, folded } : m
  }
  const slotModel = useRef(modelFor); slotModel.current = (slots, allFoldedGroups) => modelFor(slots, allFoldedGroups)
  // 331: the 7-day high of cards drawn at once per group, which sizes a group's slot at the next Arrange. Written only on a
  // new high (per viewer, best effort).
  const peaks = useRef<ReturnType<typeof loadPeaks>>(undefined)
  const builtModel = useMemo(() => {
    return modelFor(savedSlots)
    // map-perf s3: not keyed on the selection — homeMapModel never reads it (a newly present selected pane joins through
    // `agents`, which changes anyway), and re-arranging the whole map on every click was 6 ms of each selection.
  }, [runs, placedAgents, receipts, recent, now, pinned, query, expandedProjects, expandedGroups, collapsedGroups, surfacedGroups, messageWindowMs, size.width, foldedKeys, foldedProjects, foldedGroups, slotsSig, slotPages, humanByKey, lanes, taskModel, orderedWork]) // eslint-disable-line react-hooks/exhaustive-deps
  // 655: kept while a poll changed only what cards show as text (an agent's tool step, output clock, context), so Arrange,
  // the LOD scene, containers, hit boxes and routes do not run again for it; cards read those fields fresh (`freshNode`).
  const modelKeeper = useRef<ModelKeeper>({})
  const rawModel = useMemo(() => retainModel(modelKeeper.current, builtModel), [builtModel])
  const liveAgentOf = useMemo(() => freshAgents(builtModel), [builtModel])
  // 477 §1.3: the model Find draws (a full slot's matches first). Only the drawn view reads it (`withFindView`); the layout
  // engine lays out and saves `rawModel` alone, so a query never writes a cell, an anchor or the stored picture.
  const findModel = useMemo(() => findQuery ? modelFor(savedSlots, false, true) : undefined, [rawModel, findQuery, findExtra, findCurrentPane]) // eslint-disable-line react-hooks/exhaustive-deps

  // Kept in memory and saved at most once a minute (and when the map goes away): a poll never writes storage at once.
  const peaksTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => { if (readiness !== 'live') return; peaks.current ??= loadPeaks(); const next = notePeaks(peaks.current, drawnPerGroup(rawModel), Date.now()); if (next !== peaks.current) { peaks.current = next; peaksTimer.current ??= setTimeout(() => { peaksTimer.current = undefined; if (peaks.current) savePeaks(peaks.current) }, 60_000) } }, [rawModel, readiness])
  useEffect(() => { const flush = () => { if (peaksTimer.current) { clearTimeout(peaksTimer.current); peaksTimer.current = undefined; if (peaks.current) savePeaks(peaks.current) } }; window.addEventListener('pagehide', flush); return () => { window.removeEventListener('pagehide', flush); flush() } }, [])
  for(const n of rawModel.nodes)if(n.kind==='agent'&&n.agent)retainedPanes.current.add(cardKey(n.agent))
  // §13 re-parenting: cards dropped into another group's body join that group (their tab's group).
  // Audit item 1 (hit = paint): region selection reads the rect a card is painted at. Set below, once the LOD scene
  // exists; a gesture only ever runs after a render, so the ref is filled by then.
  const paintedBox = useRef<(n: HomeMapNode) => Rect | undefined>(undefined)
  /** 200: a press with the Add agent tool (set below, once the containers exist). */
  const addAgentAt = useRef<(world: Point, screen: Point) => void>(undefined)
  /** A2: the HUD bands an arranged map is framed clear of, on a surface of the arrange area's size (`fitInsets`' rule; whether
   *  the minimap shows is set below). */
  const minimapShown = useRef(false)
  const arrangeInsets = (area: { width: number; height: number }) => computeChromeInsets(area, [minimapShown.current ? minimapRect(area, { width: MINI_W, height: MINI_H }) : null, paletteRect(area)].filter((r): r is NonNullable<typeof r> => !!r))
  const layout = useHomeLayout(rawModel, measured, { visible, membershipReady: readiness === 'live', arrangeArea: homeArrangeArea, arrangeInsets, slotModel: (slots, all) => slotModel.current(slots, all), paintedBox: n => paintedBox.current?.(n), onAddAgentAt: (w, sc) => addAgentAt.current?.(w, sc),
    // 201: a collapsed group's bottom handle pulled down opens it, exactly as its chevron does.
    onExpandGroup: key => { const g = rawModel.groups.find(x => x.kind === 'group' && headerLayoutKey('group', x.key) === key); if (!g?.collapsed) return; setCollapsedGroups(collapsedGroups.filter(k => k !== g.key)); setExpandedGroups([...new Set([...expandedGroups, g.key])]) },
    onReparent: (cardKeys, groupKey) => {
    const name = groupKey.match(/::(.+)"\]$/)?.[1]
    if (!name) return
    const moved = cardKeys.map(key => agents.find(a => a.paneId && key.includes(JSON.stringify(a.paneId)))).filter((a): a is NonNullable<typeof a> => !!a?.tabId && (a.group?.trim() || 'Ungrouped') !== name)
    const previous = moved.map(a => [a.tabId!, a.group?.trim() || null] as const) // captured now: agent objects may be updated in place
    const pending = (to: (a: (typeof moved)[number], i: number) => string | null) => setPendingGroups(p => ({ ...p, ...Object.fromEntries(moved.flatMap((a, i) => a.paneId ? [[a.paneId, to(a, i)]] : [])) }))
    pending(() => name === 'Ungrouped' ? null : name)
    for (const a of moved) void window.workspace.tabs.setGroup?.(a.tabId!, name === 'Ungrouped' ? null : name)
    return () => { pending((_a, i) => previous[i][1]); for (const [tabId, group] of previous) void window.workspace.tabs.setGroup?.(tabId, group) }
  } })
  const overviewDisclosure = useOverviewDisclosure()
  // 228: once per arranged model. It copies every node, so building it per render gave each render new node objects: every
  // memo keyed on the model (LOD scene, traces, arrivals) and the per-node `nodeLayoutKey` cache missed on every tick and camera frame.
  const model = useMemo(() => withFindView(inlineSelectionModel(layout.model, selected), findModel), [layout.model, findModel]) // eslint-disable-line react-hooks/exhaustive-deps
  const soleGroups = useMemo(() => soleGroupKeys(model.groups), [model.groups])
  // P1 W5 (358, the founder's 4 Dec capture: `unitBox` 0.95 s self of 30 s): the per-render passes over wires, packets and
  // port marks looked each end up with a scan of every node. One map per model (and per agent list), first match kept, as
  // `find` returned it.
  const firstBy = <T, K>(items: readonly T[], key: (t: T) => K | undefined) => { const m = new Map<K, T>(); for (const t of items) { const k = key(t); if (k !== undefined && !m.has(k)) m.set(k, t) } return m }
  const nodeById = useMemo(() => firstBy(model.nodes, n => n.id), [model.nodes])
  const groupNodeByKey = useMemo(() => firstBy(model.nodes, n => n.kind === 'group' ? n.group?.key : undefined), [model.nodes])
  const groupByKey = useMemo(() => firstBy(model.groups, g => g.kind === 'group' ? g.key : undefined), [model.groups])
  const agentByPane = useMemo(() => firstBy(agents, a => a.paneId ?? undefined), [agents])
  // Entry/exit (hr-live-2 §2): agents that reported this session enter in layout order; agents gone from the model leave in reverse.
  const arrivedNodes = useMemo(() => model.nodes.filter(n => n.kind === 'agent' && !n.agent?.pending).map(n => ({ id: n.id, x: n.x, y: n.y })), [model.nodes])
  // 368: a card restoring at startup (from its skeleton, or reporting before live) fades in place; only a new agent pops in.
  const skeletons = useRef(new Set<string>())
  useMemo(() => { for (const n of model.nodes) if (n.agent?.pending) skeletons.current.add(n.id) }, [model.nodes])
  const arrivals = useArrivals(arrivedNodes, readiness !== 'loading', undefined, id => readiness !== 'live' || skeletons.current.has(id))
  const families = relationshipFamilies(model.links)
  // One-shot pulses for recorded events only: a node arriving after the first
  // render, or its work state changing. Nothing pulses on a timer.
  const seen = useRef(new Map<string, string>())
  const pulses = useRef(new Map<string, { token: number; at: number; kind: PulseKind }>())
  const primed = useRef(false)
  const pulseCounter = useRef(0)
  {
    const stamp = Date.now()
    for (const n of model.nodes) {
      const signature = n.kind === 'run' ? `${n.card!.state}:${n.progress!.accepted}:${n.progress!.counts.review}:${n.progress!.counts['needs-you']}` : `${n.work ?? n.state}`
      const previous = seen.current.get(n.id)
      // 368: a skeleton turning into its card is a restore (state in place), never an arrival or a state pulse.
      if (previous === 'pending' || signature === 'pending') { seen.current.set(n.id, signature); continue }
      if (previous === undefined ? primed.current : previous !== signature) pulses.current.set(n.id, { token: ++pulseCounter.current, at: stamp, kind: pulseKind(n, previous, signature) })
      seen.current.set(n.id, signature)
    }
    if (model.nodes.length) primed.current = true
    for (const [id, p] of pulses.current) if (stamp - p.at > 8000) pulses.current.delete(id)
  }
  const pulseOf = (id: string) => { const p = pulses.current.get(id); return p && Date.now() - p.at < 8000 ? p : undefined }
  // 553 cut 2 (lib/work-start.ts): the start-of-work motion and the state transitions play only on a REAL change (out of a
  // state held ≥ 60 s); a flapping card changes quietly. One clock per render; cards and wires are tracked by id.
  const [workStarts] = useState(() => new WorkStarts()), [glowStarts] = useState(() => new WorkStarts('on'))
  const motionNow = Date.now()
  useMemo(() => workStarts.retain(new Set(model.nodes.map(n => n.id))), [model.nodes]) // eslint-disable-line react-hooks/exhaustive-deps

  const [camera, setCameraState] = useState<{ x: number; y: number; zoom: number } | undefined>(layout.initialViewport)
  // P-V1: explicit camera moves cancel any pending gesture paint/settle and any animation.
  // 613: pointer and wheel frames use the ref below; React receives the settled camera or a culling refill.
  const tween = useRef<Tween | undefined>(undefined)
  const cameraFrame = useRef(0)
  const wheelEnd = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const cameraMoving = useRef(false)
  const minimapPaint = useRef<((camera: Camera) => void) | undefined>(undefined)
  const motionUpdate = useRef<(() => void) | undefined>(undefined)
  const cameraPaint = useRef<() => void>(() => {})
  const setCamera: typeof setCameraState = next => {
    tween.current?.cancel(); tween.current = undefined
    if (cameraFrame.current) cancelAnimationFrame(cameraFrame.current)
    cameraFrame.current = 0; clearTimeout(wheelEnd.current); cameraMoving.current = false
    const value = typeof next === 'function' ? next(currentView.current) : next
    if (value) { currentView.current = value; applied.current = value; cameraPaint.current() }
    setCameraState(value)
  }
  useEffect(() => () => { cancelAnimationFrame(cameraFrame.current); clearTimeout(wheelEnd.current) }, [])
  useEffect(() => () => tween.current?.cancel(), [])
  // L7: a layout with no saved anchors opens as the tree (once, after the surface is measured; readiness 'live' so the
  // arrival batch is complete). Manual layouts are never touched.
  const treed = useRef(false)
  useEffect(() => {
    if (treed.current || !measured || !layout.fresh || readiness !== 'live' || !model.nodes.some(n => n.kind === 'agent')) return
    treed.current = true; layout.arrangeFresh(size)
  }, [measured, readiness, layout.fresh, model.nodes.length]) // eslint-disable-line react-hooks/exhaustive-deps
  // 477 §1.4: typing in Find never clears the selection (it did: the founder lost what he had selected at the first letter).
  const surface = useRef<HTMLDivElement>(null)
  const marker = useId().replace(/:/g, '')
  // 1d: the spawn trace's stroke is non-scaling (home-layout.css), so it takes the head sized for screen painting.
  const linkHead = (kind: string) => `url(#${marker}${kind === 'spawned' ? '-screen' : ''})`
  useLayoutEffect(() => {
    const element = surface.current
    if (!element) return
    // map-perf s3: re-run on every selection (the dock may open), so an unchanged size must cost nothing — the same
    // object back (React bails out) and no flushSync re-render of the whole map inside the click.
    const same = (w: number, h: number) => (prev: { width: number; height: number }) => prev.width === w && prev.height === h ? prev : { width: w, height: h }
    const initial = element.getBoundingClientRect()
    if (initial.width > 0 && initial.height > 0) { setSize(same(initial.width, initial.height)); setMeasured(true) }
    const observer = new ResizeObserver(([entry]) => {
      const {width,height}=entry.contentRect
      if(width<=0||height<=0)return
      if(width===sizeRef.current.width&&height===sizeRef.current.height)return
      // Commit before this resize is painted: a stale SVG viewBox would visibly rescale the map.
      flushSync(()=>{setSize(same(width,height));setMeasured(true)})
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [selectedPaneId, workPreferences.value.width, workPreferences.value.collapsed, narrowWork, !!model.nodes.length])
  // The default camera is computed once and then held, so arrivals never rescale the map.
  const initialFit = useRef<number | undefined>(undefined)
  // Readable by default (width-fitted, top-aligned, never below the overview level); Fit shows everything.
  const readable = Math.max(.85, Math.min(1.1, size.width / model.width))
  if (initialFit.current === undefined && model.nodes.length && measured) initialFit.current = readable
  const storedView = camera ?? { x: 0, y: 0, zoom: Math.max(.1, initialFit.current ?? readable) }
  // The camera the next wheel event builds on. It runs ahead of `view` while a frame's wheel events are folded;
  // a render caused by something else must not drag it back to the stale state (that jump was part of the
  // sideways zoom on 169) — only a camera set elsewhere (pan, Fit, a jump) re-syncs it.
  const currentView = useRef(storedView)
  const applied = useRef(storedView)
  const lastRendered = useRef(storedView)
  if (storedView !== lastRendered.current) {
    lastRendered.current = storedView
    if (!cameraMoving.current && storedView !== applied.current) { currentView.current = storedView; applied.current = storedView }
  }
  // A data poll during a gesture renders from the live camera, never the settled state.
  const view = currentView.current
  const previewCamera = (next: Camera) => {
    tween.current?.cancel(); tween.current = undefined
    cameraMoving.current = true; currentView.current = next
    lastCameraAt.current = Date.now()
    if (!cameraFrame.current) cameraFrame.current = requestAnimationFrame(() => {
      cameraFrame.current = 0; cameraPaint.current()
    })
  }
  const panCamera = (next: Camera) => {
    if (layout.isGesturing()) previewCamera(next)
    else setCamera(next) // release / cancel, including window-level pointer releases
  }
  // 419: the map's own back/forward (home/map-history). A camera the map SHOWS becomes a view once nothing has written
  // the camera for MAP_VIEW_SETTLE_MS — a wheel, pinch or drag is one view, a Fit or a go-to one more — and never while a
  // pan/arrange gesture is held. The first settled camera starts the history. A back/forward move is a cursor move: its
  // own frames are not views. Selection never is one.
  const mapHistory = useRef<MapHistory | undefined>(undefined)
  const stepTween = useRef<Tween | undefined>(undefined)
  const viewSettle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const recordView = (c: typeof view) => { mapHistory.current = mapHistory.current ? pushMapView(mapHistory.current, c) : startMapHistory(c) }
  const settling = useRef(recordView); settling.current = recordView
  // A wheel burst renders hundreds of cameras: each costs a timestamp here, and ONE timer re-checks until it is quiet.
  const lastCameraAt = useRef(0)
  const pendingView = useRef<typeof view | undefined>(undefined)
  useEffect(() => {
    if (stepTween.current && tween.current === stepTween.current) return
    lastCameraAt.current = Date.now(); pendingView.current = { x: view.x, y: view.y, zoom: view.zoom }
    if (viewSettle.current) return
    const check = () => {
      const left = MAP_VIEW_SETTLE_MS - (Date.now() - lastCameraAt.current)
      if (left > 0 || layout.isGesturing() || cameraMoving.current) { viewSettle.current = setTimeout(check, left > 0 ? left : MAP_VIEW_SETTLE_MS); return }
      viewSettle.current = undefined
      if (pendingView.current) settling.current(pendingView.current)
    }
    viewSettle.current = setTimeout(check, MAP_VIEW_SETTLE_MS)
  }, [view.x, view.y, view.zoom]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => clearTimeout(viewSettle.current), [])

  const wheelRect = useRef<DOMRect | null>(null)
  const motionNodes = model.nodes.map(n => `${n.id}:${n.x},${n.y}`).join('|')
  useEffect(() => {
    const element = surface.current
    if (!element) return
    // Visibility from the camera and the elements' own world boxes (their data-world-* / SVG attributes), not
    // getBoundingClientRect on every node: that read forced layout on every zoom tick (149 ms per sweep).
    // The box read and the overlap test are in `motion-visibility.ts` and tested there: the version that lived
    // here read `x`/`y` off nodes that are <g> elements and have neither, so `Number.isNaN(x)` short-circuited
    // and EVERY agent card reported visible for ever — the off-screen pause never once ran for the cards it
    // was written for, which is the whole reason the idle map repaints a fleet it is not showing.
    const update = () => {
      const v = currentView.current
      const camera = { left: v.x, top: v.y, right: v.x + size.width / v.zoom, bottom: v.y + size.height / v.zoom }
      const hidden = document.hidden
      for (const node of element.querySelectorAll('[data-layout-key]')) {
        const want = String(isMotionVisible(motionBoxOf(name => node.getAttribute(name)), camera, hidden))
        if (node.getAttribute('data-motion-visible') !== want) node.setAttribute('data-motion-visible', want)
      }
    }
    motionUpdate.current = update
    update(); window.addEventListener('scroll', update, true); document.addEventListener('visibilitychange', update)
    return () => { motionUpdate.current = undefined; window.removeEventListener('scroll', update, true); document.removeEventListener('visibilitychange', update) }
  }, [motionNodes, view.x, view.y, view.zoom, size.width, size.height])
  // STARTUP SCHEDULER: tell main which agents are inside the viewport, ranked
  // needs-you → working → leads → idle, so panes still queued for restore come
  // up in that order (main/startup-scheduler.ts). Debounced; nothing to send
  // when no agent is starting.
  useEffect(() => {
    if (!window.workspace.startupViewport || !model.nodes.some(n => n.agent?.state === 'starting')) return
    const timer = setTimeout(() => {
      const v = currentView.current
      const left = v.x, top = v.y, right = v.x + size.width / v.zoom, bottom = v.y + size.height / v.zoom
      const panes = model.nodes
        .filter(n => n.kind === 'agent' && n.agent?.paneId && n.x >= left && n.x <= right && n.y >= top && n.y <= bottom)
        .map(n => ({ paneId: n.agent!.paneId!, rank: n.work === 'needs-you' ? 0 : n.agent!.state === 'working' || n.work === 'working' ? 1 : n.leadership || n.lead ? 2 : 3 }))
      window.workspace.startupViewport(panes)
    }, 300)
    return () => clearTimeout(timer)
  }, [model, view.x, view.y, view.zoom, size.width, size.height])
  useEffect(() => {
    const element = surface.current
    if (!element) return
    const scroll = (event: WheelEvent) => {
      if (event.target instanceof Element && event.target.closest('.home-inline-summary, .home-card-actions')) return
      // 331 r3b (Codex verdict r3 P1): a More-groups strip that overflows scrolls natively under the wheel; a strip that fits
      // zooms the map like the rest of it.
      const strip = event.target instanceof Element ? event.target.closest('.home-slot-strip-rows') : null
      if (strip && strip.scrollHeight > strip.clientHeight) return
      // Keep the point under the cursor fixed while zooming the map.
      event.preventDefault()
      // A captured arrange/pan gesture owns its frozen transform until release.
      if (layout.isGesturing()) return
      const previous = currentView.current
      // §30.9: anchored at the pointer, from the camera the next render uses — not from the SVG's current
      // transform (getScreenCTM), which still shows the previous frame while this frame's events are folded and
      // paired a stale origin with the new scale. The surface's rect is read once per frame (it does not change
      // with the camera); the SVG fills it, so pointer − rect.origin is the anchor in viewport px.
      if (!cameraFrame.current || !wheelRect.current) wheelRect.current = element.getBoundingClientRect()
      const rect = wheelRect.current
      const next = zoomAbout(previous, previous.zoom * wheelZoomFactor(event.deltaY, event.deltaMode, element.clientHeight), { x: event.clientX - rect.left, y: event.clientY - rect.top })
      if (next === previous) return
      previewCamera(next)
      layout.viewport(next, true)
      clearTimeout(wheelEnd.current)
      wheelEnd.current = setTimeout(() => setCamera(currentView.current), 150)
    }
    element.addEventListener('wheel', scroll, { passive: false })
    return () => element.removeEventListener('wheel', scroll)
  }, [])
  // Selection made elsewhere (sidebar, terminal focus) is reflected here; the
  // camera stays where the user left it.
  useEffect(() => {
    if (!revealSelection) return
    if (messageDockRequest.current && messageDockRequest.current === selectedPaneId) { messageDockRequest.current = undefined; appliedSelection.current = selectionRequest; return }
    messageDockRequest.current = undefined
    const selectedAgent = agents.find(a => a.paneId === selectedPaneId)
    let target = model.nodes.find(n => n.agent?.paneId === selectedPaneId || n.node?.paneId === selectedPaneId)
      ?? model.nodes.find(n => n.kind === 'group' && selectedAgent && n.group?.key === `${selectedAgent.projectId ?? selectedAgent.projectName ?? 'Unassigned'}::${selectedAgent.group?.trim() || 'Ungrouped'}`)
    // A hidden worker resolves to the card carrying its run's badge (or an ancestor run's).
    // The visited set also handles malformed/cyclic provenance without reflow.
    const owningRun = runs.find(r => Object.values(r.nodes).some(n => n.paneId === selectedPaneId))
    let run = owningRun
    const visited = new Set<string>()
    while (!target && run && visited.size < 32 && !visited.has(run.runId)) {
      visited.add(run.runId)
      target = model.nodes.find(n => n.runBadges?.some(b => b.runId === run!.runId))
      run = runs.find(r => r.runId === run!.parentRunId)
    }
    if (!target) {
      if (unresolvedSelection.current !== selectionRequest) {
        unresolvedSelection.current = selectionRequest; select(undefined); selectLink(undefined)
        const project=model.groups.find(g=>g.kind==='project'&&g.key===(selectedAgent?.projectId??owningRun?.domainId??owningRun?.root))
        if(project)layout.selectContainer(headerLayoutKey('project',project.key))
      }
      return
    }
    unresolvedSelection.current = undefined
    appliedSelection.current = selectionRequest
    layout.selectContainer(nodeLayoutKey(target)); selectLink(undefined); select(target.id)
  }, [selectedPaneId, selectionRequest, model])
  const active = (n => n && freshNode(n, liveAgentOf))(model.nodes.find(n => n.id === selected)) // 655: its context chip reads the agent fresh
  // Explicit historical inspection is not added to the visible graph or its time window.
  const inspectedRecord = selectedLink?.startsWith('record:') ? receipts.find(m => `record:${m.id}` === selectedLink) : undefined
  const activeLink: HomeMapLink | undefined = families.find(l => l.key === selectedLink || l.traffic?.some(t => t.key === selectedLink)) ?? (inspectedRecord ? {
    key: selectedLink, from: endpointKey(inspectedRecord.source), to: endpointKey(inspectedRecord.target), kind: 'message', count: 1,
    connection: { key: selectedLink!, from: inspectedRecord.source, to: inspectedRecord.target, items: [inspectedRecord], lastAt: inspectedRecord.at, opacity: 1, crossProject: false, unresolved: 0 },
  } : undefined)
  const inspectMessage = (message: AgentInteraction) => {
    selectLink(`record:${message.id}`); setDetailsOpen(true)
    if (!detailSlot && message.target.paneId) { messageDockRequest.current = message.target.paneId; inspect.current?.(message.target) }
  }
  const inspect = useRef(onInspect)
  inspect.current = onInspect
  // Selecting an agent opens it in the dock. Selecting a run card or a message,
  // or the agent dropping out of the activity filter, leaves the dock alone —
  // only an explicit close dismisses it (a disappearing dock loses the user's place).
  const handoff = latestHandoff(receipts, active?.agent?.paneId)
  // Detail follows zoom: far shows project tallies and run bars; overview adds
  // names and shapes; normal adds state and one fact; near adds a second line.
  const overview = view.zoom < .55
  // Toolbar / keyboard zoom is about the viewport centre (§30.9); ⌘0 is 100 %.
  const zoom = (factor: number) => { const next = zoomAtCentre(currentView.current, currentView.current.zoom * factor, size); setCamera(next); layout.viewport(next) }
  const zoomTo = (level: number) => { const next = zoomAtCentre(currentView.current, level, size); setCamera(next); layout.viewport(next) }
  // hr-live-2 §6: a header count is a control. Click selects those N agents (scope chip shows the glyph and count),
  // frames them and pulses their rings once; ⌘/ctrl-click adds to the selection. A count inside a still-collapsed
  // group selects the group itself (its members have no card to select).
  const [countPick, setCountPick] = useState<{ icon: 'needs-you' | 'working' | 'monitoring' | 'starting' | 'waiting' | 'idle' | 'no-updates'; keys: string[] }>()
  const [pulseOnce, setPulseOnce] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => { if (!pulseOnce.size) return; const t = setTimeout(() => setPulseOnce(new Set()), WORKING_PULSE_MS + 100); return () => clearTimeout(t) }, [pulseOnce])
  const pickCount = (scope: (n: HomeMapNode) => boolean, icon: 'needs-you' | 'working' | 'monitoring' | 'starting' | 'waiting' | 'idle' | 'no-updates', e: React.MouseEvent, fallbackKey?: string) => {
    // 416: the same bucket as the counts (activityBucket): a member with an open Needs-you item is in none of these,
    // monitoring and starting are their own, never working.
    const bucket = icon === 'needs-you' ? 'needs' : icon === 'working' ? 'active' : icon === 'no-updates' ? 'unknown' : icon
    const state = (n: HomeMapNode) => !!n.agent && activityBucket({ state: n.agent.availability === 'suspended' ? 'asleep' : n.agent.availability === 'launch-deferred' ? 'queued' : n.agent.state, needs: paneHasRow(humanByKey, n.agent.paneId) }) === bucket
    const picked = model.nodes.filter(n => n.kind === 'agent' && !n.agent?.pending && scope(n) && state(n))
    const keys = picked.length ? picked.map(nodeLayoutKey) : fallbackKey ? [fallbackKey] : []
    if (!keys.length) return
    const add = e.metaKey || e.ctrlKey
    layout.selectKeys(keys, add); select(undefined); setWorkScope(undefined)
    setCountPick(add ? undefined : { icon, keys })
    // 283: a count click SELECTS (and pulses) those agents in place; the camera stays (⇧2 frames the selection).
    if (picked.length) { setCamera(currentView.current); setPulseOnce(new Set(picked.map(n => n.id))) }
  }
  const countPickActive = !!countPick && countPick.keys.length === layout.selectedKeys.size && countPick.keys.every(k => layout.selectedKeys.has(k))
  // map-perf s3 (founder: "selecting another agent is a bit slowish"): the ring first, the rest after it has painted.
  // A human click marks the tile selected in the DOM at once (the same attributes React will commit, so the ring
  // looks exactly the same), then applies the selection — re-render, dock, sidebar — right after that frame paints.
  // Synthetic clicks (tests, keyboard Enter) apply at once.
  const selectNodeNow = (n: HomeMapNode) => { layout.selectContainer(nodeLayoutKey(n)); setWorkScope(undefined); appliedSelection.current = selectionRequest; setCamera(currentView.current); selectLink(undefined); select(n.id); if (n.agent?.paneId) inspect.current?.(n.agent); else if (n.node?.paneId) inspect.current?.({ paneId: n.node.paneId, sessionId: n.node.liveSessionId ?? '', title: n.title }) }
  const selectNode = (n: HomeMapNode, e?: React.MouseEvent) => {
    const tile = e?.nativeEvent.isTrusted ? e.currentTarget as Element : null
    if (!tile) { selectNodeNow(n); return }
    const svg = tile.closest('svg')
    svg?.querySelectorAll('.home-agent-tile[data-selected="true"], .home-agent-tile[data-visual-selected="true"]').forEach(el => { if (el !== tile) { el.setAttribute('data-selected', 'false'); el.setAttribute('data-visual-selected', 'false') } })
    tile.setAttribute('data-selected', 'true'); tile.setAttribute('data-visual-selected', 'true')
    // Queued with the layout's own selection (captureClick): one task, one render; a later click's work runs later.
    afterPaint(() => selectNodeNow(n))
  }

  // Canonical document rectangles are shared by every zoom representation.
  const savedContainers = useMemo(() => homeContainers(model, layout.sizes), [model, layout.sizes]) // 228: not per camera frame
  /* GUIDELINES §3.1: a project's boundary is drawn in the project's OWN colour at .45. Built once,
     keyed exactly as the boundary rect is. A project with no colour of its own stays neutral — see
     swatchTripleForColorId: it returns undefined rather than handing every uncoloured project amber. */
  const projectRgb = useMemo(() => new Map(model.groups.filter(g => g.kind === 'project')
    .flatMap(g => { const rgb = swatchTripleForColorId(domainOf(g.key)?.colorId ?? undefined); return rgb ? [[headerLayoutKey('project', g.key), rgb] as const] : [] })), [model.groups, domains])
  // hr-lod: the zoom stop (with hysteresis) and per-stop in-group packs, view-only (GUIDELINES §11).
  /** The rect a card is DRAWN at (LOD pack point + scale + resize squeeze): the one geometry source for the ring, the related outline and hit probes. */
  // 281: the variant an agent card PAINTS at (card-width.ts `cardVariant`), from the node alone so the paint, the ring,
  // the hit rect and the port/wire box (`drawnBox`) can never disagree. Needs you comes from the Work rows (the same
  // source as the card's glyph); `lastActive` is the 60 s hysteresis, kept per card across renders.
  /** The height a card is PAINTED at: its variant's, inside (and top-anchored in) its class slot. */
  const paintedHeightOf = (n: HomeMapNode, slot: number) => { const v = variantOf(n); return v === 'lead' ? slot : v ? Math.min(slot, cardVariantH(v, !n.agent?.noAgent && !!laneChipFor(n.agent, lanes, now), n.cardHasSubject)) : slot }
  const drawnBox = (n: HomeMapNode) => {
    const lead = isLeadCard(n); const box = contentBox(n), slot = n.cardSlotHeight ?? (lead ? CARD_BASE_H.lead : CARD_BASE_H.worker)
    const r = drawnCardRect({ cx: n.x, cy: n.y, cardW: box.right - box.left, cardH: slot, place: lodView.place(n.id), stop: lodView.renderStop, zoom: lodView.renderZoom, squeeze: squeezeOf(n) })
    // The slot as drawn (LOD pack, Mid scale, squeeze), cut to the painted variant from its top, in the same scale.
    return { ...r, bottom: r.top + (r.bottom - r.top) * paintedHeightOf(n, slot) / slot }
  }
  /** The 141 resize squeeze applies wherever the Near scene is drawn — at EVERY zoom in the default style (K12, "everything
   *  scales down": a compressed member stays compressed, and an uncompressed one stays a card, whatever the zoom). The mock
   *  Far style packs members inside the saved box itself below Near. */
  const squeezeOf = (n: HomeMapNode) => lodView.renderStop === STOP_NEAR ? layout.compression.get(nodeLayoutKey(n)) : undefined
  /** §6: a member that draws nothing at this stop (massed follower, faded to 0) must not take pointer events. */
  const memberPainted = (n: HomeMapNode) => { const place = lodView.place(n.id); if (lodView.renderStop === STOP_NEAR || !place) return true; if (place.mass && place.mass.anchor !== n.id) return false; return (place.opacity ?? 1) > 0 }
  paintedBox.current = n => memberPainted(n) ? drawnBox(n) : undefined
  const [hitDebug] = useState(hitOverlayEnabled)
  // GAPS 21: a manually sized agent (the agent's handles / the Inspector write `sizes[node:…:expanded]`) is a pin for the
  // sizing model — its ratio to the Near card (224) holds across LOD bands.
  const lodView = useLodScene(model, savedContainers, view.zoom, now, n => ({ touchedAt: n.agent?.tabId ? recent[n.agent.tabId] : undefined }), n => layout.compression.get(nodeLayoutKey(n))?.scale, n => { const s = layout.sizes?.[`${nodeLayoutKey(n)}:expanded`]; return s && s.width > 0 ? { ratio: Math.max(0.45, Math.min(2, s.width / 224)) } : undefined })
  // The one geometry the map draws, hit-tests, rings, bands and minimaps. Taking it off the LOD view rather than
  // recomputing it here is deliberate: two calls to `homeContainers` with different boxes would let the drawn rect and
  // the hit rect disagree about where a group is at a packed stop.
  // 331 r2: an unused reserved cell is room the project keeps, never drawn or hit (both read this list).
  const unusedCells = useMemo(() => new Set(model.groups.filter(g => g.reserve && !g.strip?.length).map(g => headerLayoutKey('group', g.key))), [model.groups])
  const containers = useMemo(() => unusedCells.size ? lodView.containers.filter(c => !unusedCells.has(c.key)) : lodView.containers, [lodView.containers, unusedCells])
  // R1: what a group's grip, its resize readout and the Inspector call its minimum is the floor the push stops at
  // (`groupResizeFloor`), never the arranged box's hug, which carries a header anchor left of the cards or a spread row.
  // From the arranged model (not the selection-inlined one), so selecting never changes it.
  const resizeFloors = useMemo(() => { const members = groupMembers(layout.model); return new Map(layout.model.groups.flatMap(g => { const cards = g.kind === 'group' && !g.collapsed ? members.get(g.key) : undefined; return cards?.length ? [[headerLayoutKey('group', g.key), groupResizeFloor(g, fitCardsOf(cards))] as const] : [] })) }, [layout.model])
  const flooredContainers = useMemo(() => containers.map(c => { const f = resizeFloors.get(c.key); return f && !c.sizeKey.endsWith(':collapsed') ? { ...c, minWidth: f.width, minHeight: f.height } : c }), [containers, resizeFloors])
  /** 368: a project's persistent resize corner (not on a collapsed box). It is drawn in the grips layer, above the edge bands
   *  of the project's own groups, and takes the pointer in its 12 px square (as a selected container's handles do). */
  const cornerFree = (c: typeof containers[number]) => !c.sizeKey.endsWith(':collapsed')
  // 200: the tool palette and "add an agent where you click" (judge f03b5720). The tool in force is the Hand while Space
  // is held; the palette's pressed button and the cursor both show it.
  const tool = effectiveTool(layout.dragTool, layout.panMode)
  const spawnProjects = useMemo(() => model.groups.filter(g => g.kind === 'project').map(g => ({ key: g.key, projectId: g.projectId, title: g.title })), [model.groups])
  /** Where a card added at `world` goes: the group a card dropped there would join (203), refused where it would not. */
  const spawnTargetAt = (world: Point) => spawnTargetOf(layout.joinTargetAt(world), containers, spawnProjects)
  /** The popover (screen point relative to the surface; world point = the new card's centre). */
  const [adding, setAdding] = useState<{ world: Point; screen: Point; target: Extract<SpawnTargetResult, { ok: true }>['target'] }>()
  const [refusal, setRefusal] = useState<{ screen: Point; reason: string }>()
  const [canvasMenu, setCanvasMenu] = useState<{ world: Point; screen: Point }>()
  /** 447: ⇧⌘L opens the toolbar's Layout menu (each bump is one open). */
  const [layoutMenuRequest, setLayoutMenuRequest] = useState(0)
  // 447 C (founder: "We should be able to easily access this"): ⇧⌘L works while this map is on screen — from the map, the
  // dock's terminal or anywhere else but a text field (homeShortcut leaves their keys alone). Window-level: the map's other
  // keys need the focus in the map, which a click on the overview or a terminal in the dock does not give it.
  useEffect(() => {
    const open = (e: KeyboardEvent) => {
      if (visible === false || e.defaultPrevented) return
      const target = e.target instanceof Element && e.target.classList.contains('xterm-helper-textarea') ? document.body : e.target
      if (homeShortcut({ key: e.key, code: e.code, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, target }) !== 'layout-menu') return
      // 631: "is the map on screen" forces a layout of the whole window; read it for this one key only, never for every
      // keystroke typed into the dock's terminal (one forced layout per key while Home is open).
      if (!shell.current?.getClientRects().length) return
      e.preventDefault(); setCanvasMenu(undefined); setLayoutMenuRequest(n => n + 1)
    }
    window.addEventListener('keydown', open)
    return () => window.removeEventListener('keydown', open)
  }, [visible])
  /** 224: an agent card's right-click menu (Make lead of <project>). */
  const [agentMenu, setAgentMenu] = useState<{ node: HomeMapNode; screen: Point }>()
  /** Spawned, placed, not on the map yet: the pinned ghost holds the spot until the card draws there. */
  const [arriving, setArriving] = useState<{ paneId: string; world: Point; label: string; at: number }[]>([])
  const surfacePoint = (client: Point): Point => { const r = surface.current?.getBoundingClientRect(); return r ? { x: client.x - r.left, y: client.y - r.top } : client }
  const openAddAgent = (world: Point, client: Point) => {
    const hit = spawnTargetAt(world), screen = surfacePoint(client)
    setCanvasMenu(undefined)
    if (!hit.ok) { setRefusal({ screen, reason: hit.reason }); return }
    setRefusal(undefined); setAdding({ world, screen, target: hit.target })
  }
  addAgentAt.current = openAddAgent
  /** 665 (first-run walk 664, snag 3): the project header's "+ Agent". It makes the Add agent tool's click for the human,
   *  inside that project (`addAgentSpot`: loose space and clear of its cards first), so the popover, the target and the
   *  refusals are the tool's own. The popover opens at the button. */
  const addAgentIn = (projectKey: string, anchor: Point) => {
    const box = containers.find(c => c.kind === 'project' && c.projectKey === projectKey)
    if (!box) return
    const taken = model.nodes.filter(n => n.kind === 'agent' && n.projectKey === projectKey).map(drawnBox)
    const spot = addAgentSpot(box, taken, p => { const r = spawnTargetAt(p); return r.ok && r.target.projectKey === projectKey ? (r.target.group ? 'group' : 'loose') : false })
    openAddAgent(spot ?? { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 }, anchor)
  }
  const cancelAdd = () => { setAdding(undefined); layout.setDragTool('select'); (surface.current?.querySelector('svg[aria-label="Workspace activity map"]') as SVGSVGElement | null)?.focus({ preventScroll: true }) }
  const spawnHere = async (choice: AddAgentChoice) => {
    const a = adding
    if (!a) return
    const cwd = domainOf(a.target.projectId)?.projectPath
    if (!cwd) throw new Error(`${a.target.projectTitle} has no folder to start an agent in`)
    // Past this call the process is running (D1): whatever else fails, the popover closes and never offers Spawn again.
    const { paneId, failed } = await spawnMapAgent({ projectId: a.target.projectId, cwd, projectTitle: a.target.projectTitle, provider: choice.provider, group: a.target.group, name: choice.name, brief: choice.brief },
      window.workspace as unknown as MapSpawnBridge, currentAppliedTheme(),
      id => layout.placeNewCard(id, a.world, [headerLayoutKey('project', a.target.projectKey), headerLayoutKey('group', a.target.groupKey)]))
    if (paneId) setArriving(list => [...list, { paneId, world: a.world, label: `Starting ${choice.name || (choice.provider === 'claude' ? 'Claude' : choice.provider === 'codex' ? 'Codex' : 'Antigravity')}…`, at: Date.now() }])
    layout.agentStarted(failed ? `Agent started, but ${failed.step} failed (${failed.message}) · fix it from its card` : undefined)
    setAdding(undefined); layout.setDragTool('select')
  }
  // The pinned ghost goes when its card draws (or after a minute, if the agent never arrives: the spawn itself succeeded).
  const arrivedIds = useMemo(() => new Set(model.nodes.map(n => n.agent?.paneId).filter(Boolean)), [model.nodes])
  useEffect(() => { if (arriving.some(a => arrivedIds.has(a.paneId))) setArriving(list => list.filter(a => !arrivedIds.has(a.paneId))) }, [arrivedIds, arriving])
  useEffect(() => { if (!arriving.length) return; const t = setTimeout(() => setArriving(list => list.filter(a => Date.now() - a.at < 60_000)), 60_000); return () => clearTimeout(t) }, [arriving])
  useEffect(() => { if (tool !== 'add-agent' || adding) addAgentPointer.set(undefined) }, [tool, adding])
  // Far visuals (group chips, region tint) only with the design-review style; otherwise 147's far switch.
  const far = lodView.farStyle === 'mock' ? lodView.stop >= STOP_FAR : view.zoom < .35
  // hr-live-2 §11c — ONE selection. The ring comes from the map selection (layout.selectedKeys); the inspected card
  // (`selected`: its outline, action row and dock) must be part of it. Before, ⇧-clicking a card out of the selection
  // left it looking selected while the ring moved on, and clearing the map selection brought the ring back onto it
  // wherever it was ("a selected rectangle appears somewhere else", founder.153). Both directions are synced before paint.
  const selectedKeyRef = useRef(layout.selectedKeys)
  useLayoutEffect(() => {
    // Inspection → map selection: selecting from the sidebar, dock or Work rail selects the card on the map too.
    // A member folded into a collapsed group resolves to the group (sidebar / dock reveal): the group header joins the
    // map selection, so it is ringed, counted and cleared like any selection (§11c r2).
    const node = selected ? model.nodes.find(n => n.id === selected) : undefined
    if (node && !layout.selectedKeys.has(nodeLayoutKey(node))) layout.selectContainer(nodeLayoutKey(node))
  }, [selected]) // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    // Map selection → inspection: when the inspected card leaves the map selection (⇧/⌘-click, marquee, Escape,
    // a container picked instead), it is no longer inspected.
    if (selectedKeyRef.current === layout.selectedKeys) return
    selectedKeyRef.current = layout.selectedKeys
    const node = selected ? model.nodes.find(n => n.id === selected) : undefined
    if (node && !layout.selectedKeys.has(nodeLayoutKey(node))) select(undefined)
  }, [layout.selectedKeys]) // eslint-disable-line react-hooks/exhaustive-deps
  const visualSelection = homeSelection(model, containers, layout.selectedKeys, selected)
  // Inspector · scope chip · Find · Undo toast (hr-sidepanel, mock board 1).
  // 223: at most one drawer; it takes the inspector's slot while open (the inspector's own state is kept for when it closes).
  const [drawerId, setDrawerId] = useState<string>()
  // 272b: the Tasks drawer is the map's task view (founder: "where the heck is the task view?"). It is built here because
  // the task model is the map's (taskRows), and it leads the drawer chips.
  // 399 r2 (founder, 10 Oct: "you open it nd it shows all tasks for all agents"): a card's chip opens it SCOPED to that
  // card (only its tasks); the toolbar chip opens every host collapsed, the selected agent's open. `tasksToggled` is what
  // he opened or closed himself in the whole list; it starts empty each time the toolbar chip opens the drawer.
  const [tasksScope, setTasksScope] = useState<string>()
  const [tasksToggled, setTasksToggled] = useState<Record<string, boolean>>({})
  const tasksDrawer = tasksDrawerSpec({ rows: taskModel.rows, agents, now, scope: tasksScope, selectedId: selectedTask, open: drawerId === TASKS_DRAWER_ID,
    expandedHost: active?.agent?.paneId ?? undefined, toggled: tasksToggled, onToggleHost: (key, open) => setTasksToggled(t => ({ ...t, [key]: open })),
    onAllTasks: () => { setTasksScope(undefined); setTasksToggled({}) },
    onSelect: row => { selectTask(t => t === row.id ? undefined : row.id); selectLink(undefined); const shown = row.assignees[0] ?? row.hostPaneId; if (shown) live.current.showPane?.(shown) },
    onOpenInWork: row => { const first = live.current.orderedWork.find(w => row.workRowIds.includes(w.id)); if (first) live.current.selectWork(first) },
    onOpenHostInWork: host => { const node = model.nodes.find(n => n.agent?.paneId === host); if (node) live.current.openLeadTasks(node) } })
  const allDrawers = [tasksDrawer, ...(drawers ?? [])]
  const openTasksFor = (host: string | undefined) => { setTasksScope(host); setTasksToggled({}); setDrawerId(TASKS_DRAWER_ID) }
  const drawer = drawerId ? allDrawers.find(d => d.id === drawerId) : undefined
  // 399 r2: the toolbar chip is the whole list. On a drawer scoped to one card it widens the list and stays open.
  const toggleDrawer = (id: string) => {
    if (id !== TASKS_DRAWER_ID) return setDrawerId(d => d === id ? undefined : id)
    const widen = drawerId === TASKS_DRAWER_ID && tasksScope !== undefined
    setTasksScope(undefined); setTasksToggled({})
    if (!widen) setDrawerId(d => d === id ? undefined : id)
  }
  const [inspectorOpen, setInspectorOpen] = useState(() => { try { return localStorage.getItem('home-inspector') === 'true' } catch { return false } })
  const toggleInspector = () => setInspectorOpen(o => { try { localStorage.setItem('home-inspector', String(!o)) } catch { /* session only */ } return !o })
  const constraints = useHomeConstraints()
  const badgeStore = useDependencyBadges()
  const inspected = inspectorOpen ? inspectorSubject({ active, selectedKeys: layout.selectedKeys, containers: flooredContainers, nodes: model.nodes, fitMode: layout.fitMode, collapsedGroups, constraints, badges: badgeStore, contentBox }) : undefined
  const focusedProject = domainOf(active?.projectId ?? agents.find(a => a.paneId === selectedPaneId)?.projectId)
  const scope = resolveScope({ selectedKeys: layout.selectedKeys, containers, active, focusedProject: focusedProject ? { id: focusedProject.id, name: focusedProject.name } : undefined, projects: model.groups.filter(g => g.kind === 'project').length })
  const [toastDismissed, setToastDismissed] = useState(false)
  useEffect(() => { setToastDismissed(false) }, [layout.lastAction?.id])
  const dismissToast = useCallback(() => setToastDismissed(true), [])
  // Container rectangles are canonical at every stop. LOD changes their contents, never their editability.
  const packed = lodView.stop !== STOP_NEAR
  const toggleConstraint = (which: 'locked' | 'pinned', key: string) => { const set = new Set(constraints[which]); if (set.has(key)) set.delete(key); else set.add(key); publishHomeConstraints({ [which]: set }) }
  const visualNode = (n: HomeMapNode) => visualSelection.keys.has(nodeLayoutKey(n))
  // S1: a selected container emphasises what it holds — a card inside any selected container (at any depth) never dims.
  const held = new Set<string>()
  if (visualSelection.keys.size) { const byId = new Map(model.nodes.map(n => [n.id, n])); for (const n of model.nodes) if (containersOf(n, model, id => id === undefined ? undefined : byId.get(id)).some(k => visualSelection.keys.has(k))) held.add(n.id) }
  const dimNode = (n: HomeMapNode) => visualSelection.keys.size > 0 && !visualNode(n) && !adjacent.has(n.id) && !flow.depth.has(n.id) && !held.has(n.id)
  // The title grows inside its own header strip only. §11.7 allows (project.w + 180) · z, but the extra
  // 180 world reaches the next project's header and cards on the founder fixture (measured), and the
  // no-overlap rule wins.
  /**
   * §11.3d — a header is drawn from the model's SAVED anchor (`g.x`/`g.y`), which is the same thing as its container's
   * top-left only while the container is at its saved place. A packed stop moves the box, so the header is carried by
   * the shift its OWN container took; at Near every shift is (0, 0) and every header rect below is byte-identical to
   * what it was. Without this a header keeps the old world position and lands on whatever the stop packed underneath
   * it, which is the founder.141 rule ("a header is always its container's top-left") failing at Mid and Far.
   */
  const savedByKey = useMemo(() => new Map(savedContainers.map(c => [c.key, c])), [savedContainers])
  /** 228: the drawn container by key (the first with a key, as the `containers.find` calls below had it) — those finds ran per
   *  header, several times each, every render: O(groups × containers) on every tick and camera frame. */
  const containerAt = useMemo(() => { const m = new Map<string, (typeof containers)[number]>(); for (const c of containers) if (!m.has(c.key)) m.set(c.key, c); return m }, [containers])
  const NO_SHIFT = { dx: 0, dy: 0 }
  const shiftOf = (kind: 'group' | 'project', key?: string) => {
    if (containers === savedContainers || !key) return NO_SHIFT
    const k = headerLayoutKey(kind, key), saved = savedByKey.get(k), drawn = containerAt.get(k)
    return saved && drawn ? { dx: drawn.left - saved.left, dy: drawn.top - saved.top } : NO_SHIFT
  }
  // 477 Find on map (§8.5, DESIGN-477 §1). Every match: the cards the query names, the agents a full slot or a project chip
  // holds back (the model draws a slot's first while finding, §1.3) and the collapsed groups whose members it names (one
  // stop each, at the header). ↵ / ⇧↵ / a results row / an edge hint make one current and move the camera to it.
  const findRef = useRef<FindBarHandle>(null)
  // What the drawn view holds back (a full slot's rest, a project's "+N" chip): the Find model's, while finding.
  const heldModel = findModel ?? rawModel
  const findHeld = useMemo(() => { if (!findQuery || !heldModel.capped?.length) return []; const held = new Set(heldModel.capped); return findHidden(placedAgents.filter(a => a.paneId && held.has(`node:${JSON.stringify(['pane', a.paneId])}`)), findQuery, findExtra) }, [findQuery, findExtra, heldModel, placedAgents])
  const findEntries = useMemo((): Array<FindEntry & { node?: HomeMapNode; agent?: HomeAgent; header?: HomeMapModel['groups'][number] }> => {
    if (!findQuery) return []
    const groupOf = (n: HomeMapNode) => headerLayoutKey('group', `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`)
    const paneKeyOf = (paneId: string) => `node:${JSON.stringify(['pane', paneId])}`
    const cards = findMatches(model.nodes, findQuery, findExtra).map(n => ({ key: nodeLayoutKey(n), kind: 'card' as const, project: headerLayoutKey('project', n.projectKey ?? ''), group: n.kind === 'agent' ? groupOf(n) : undefined, box: drawnBox(n), node: n }))
    const held = findHeld.map((a, rank) => {
      const key = paneKeyOf(a.paneId!), at = (heldModel.cappedIn?.[key] ?? '').replace(/::@(listed|unplaced)$/, '')
      return { key, kind: 'held' as const, project: headerLayoutKey('project', at.split('::')[0]), group: at.includes('::') ? headerLayoutKey('group', at) : undefined, rank, agent: a }
    })
    // A collapsed group cannot grow (core rule 7): each member it holds is a stop, at the header, named in the results list.
    const agentOf = new Map(placedAgents.map(a => [a.paneId, a]))
    const collapsed = model.groups.filter(g => g.kind === 'group' && g.collapsed && g.foundPanes?.length).flatMap(g => g.foundPanes!.map((paneId, rank) => ({
      key: paneKeyOf(paneId), kind: 'held' as const, project: headerLayoutKey('project', g.projectKey ?? ''), group: headerLayoutKey('group', g.key), box: containerAt.get(headerLayoutKey('group', g.key)), rank, agent: agentOf.get(paneId), header: g })))
    return [...cards, ...held, ...collapsed]
  }, [findQuery, findExtra, findHeld, model, heldModel, containerAt, placedAgents]) // eslint-disable-line react-hooks/exhaustive-deps
  // §1.6: the ↵ order is the map's reading order, taken once per query and set of matches: a match the next model lifts out
  // of its slot keeps its place in the walk (its key is the same), so "3 of 23" never jumps.
  const findWalk = useRef({ sig: '', keys: [] as string[] })
  const findSig = findEntries.length ? `${findQuery}\u0001${findEntries.map(e => e.key).sort().join('\u0001')}` : ''
  if (findWalk.current.sig !== findSig) findWalk.current = { sig: findSig, keys: findSig ? findOrder(findEntries, k => containerAt.get(k)) : [] }
  const findKeys = findWalk.current.keys
  const findIndex = findCurrent ? findKeys.indexOf(findCurrent) : -1
  const findEntryOf = useMemo(() => new Map(findEntries.map(e => [e.key, e])), [findEntries])
  // Esc returns the camera from before the first ↵ (§8.5); the selection is never Find's to change (§1.4).
  const findReturn = useRef<typeof view | undefined>(undefined)
  const findCentre = useRef<string | undefined>(undefined)
  // A ↵ on the one match there is (after a pan) goes to it again: the tick, not the key, asks for the camera.
  const [findTick, setFindTick] = useState(0)
  // Focus polish: where the results list covers the map (screen px in the map surface), so no plate grows under it.
  const [findListBox, setFindListBox] = useState<{ left: number; top: number; right: number; bottom: number }>()
  const onFindList = useCallback((r: DOMRect | undefined) => { const s = surface.current?.getBoundingClientRect(); setFindListBox(r && s ? { left: r.left - s.left, top: r.top - s.top, right: r.right - s.left, bottom: r.bottom - s.top } : undefined) }, [])
  // While finding, a card that changes group (a click selects it into the sharp group, a query lifts it into the found
  // one) is a new element: the card that had focus keeps it there (a keyboard user's place; drafts stay where they were).
  const findFocus = useRef<Element | undefined>(undefined)
  useLayoutEffect(() => {
    const was = findFocus.current
    if (!was || was.isConnected) return
    findFocus.current = undefined
    if (document.activeElement && document.activeElement !== document.body) return
    const key = was.getAttribute('data-layout-key')
    const now = [...(surface.current?.querySelectorAll<SVGGElement>('[data-home-agent]') ?? [])].find(e => e.getAttribute('data-layout-key') === key)
    now?.focus({ preventScroll: true })
  })
  const goToMatch = (key: string | undefined) => {
    if (!key) return
    if (!findReturn.current) findReturn.current = view
    findCentre.current = key; setFindCurrent(key); setFindTick(t => t + 1)
  }
  const stepFind = (dir: 1 | -1) => goToMatch(findStep(findKeys, findCurrent, dir))
  // §1.5: centre the current match at a readable zoom, never out. Near geometry (zoom ≥ 1 is the Near stop): the saved box.
  // A match a slot held back is drawn by the model this ↵ re-ranked, so this waits for the render that draws it; one a
  // project chip or a page's list holds is centred at its group (else its project), where the chip is.
  useEffect(() => {
    const key = findCentre.current, e = key ? findEntryOf.get(key) : undefined
    if (!key || !e) return
    findCentre.current = undefined
    const box = e.node ? contentBox(e.node) : savedByKey.get(e.group ?? '') ?? savedByKey.get(e.project ?? '') ?? e.box
    if (!box) return
    // r3 (LOOK-CODEX shared spec): the camera moves there in 320 ms, zoom geometric, retargeted from where it is now.
    const from = currentView.current ?? view, next = centreOn(box, size, findZoom(from.zoom), chromeInsets)
    setCamera(currentView.current)
    tween.current = runTween({ from, to: next, size, durationMs: FIND_CAMERA_MS, easing: 'ease-out', reducedMotion,
      onFrame: c => { currentView.current = c; setCameraState(c) },
      onDone: c => { currentView.current = c; setCameraState(c); layout.viewport(c); tween.current = undefined } })
  }, [findTick, findEntryOf]) // eslint-disable-line react-hooks/exhaustive-deps
  const clearFind = () => {
    const back = findReturn.current; findReturn.current = undefined; findCentre.current = undefined
    setFindCurrent(undefined); onQuery?.('')
    if (back) { setCamera(back); layout.viewport(back) }
  }
  // A new query starts a new walk: nothing is current until ↵.
  useEffect(() => { setFindCurrent(undefined); findCentre.current = undefined; if (!findQuery) findReturn.current = undefined }, [findQuery])
  const findStateOf = (key: string): 'current' | 'match' | 'dim' | undefined => !findQuery ? undefined : key === findCurrent ? 'current' : findEntryOf.get(key)?.kind === 'card' ? 'match' : 'dim'
  // 477 r2 (founder: "some sort of size up of them or some sort of glow up"): a match draws over its dimmed neighbours (last),
  // the current one last of all; `.home-find-lift` scales it about its drawn centre (find.css), a render transform only.
  const findLift = (key: string) => { const s = findStateOf(key); return s === 'current' ? 20 : s === 'match' ? 10 : 0 }
  const liftOrigin = (n: HomeMapNode) => findVars(nodeLayoutKey(n), drawnBox(n))
  const findResults = useMemo((): FindResult[] => findKeys.map(key => {
    const e = findEntryOf.get(key), project = (k?: string) => model.groups.find(g => g.kind === 'project' && headerLayoutKey('project', g.key) === k)?.title ?? ''
    const group = (k?: string) => { const g = model.groups.find(h => h.kind === 'group' && headerLayoutKey('group', h.key) === k); return g ? groupLabel(g, soleGroups) : '' }
    const where = (p?: string, g?: string) => [project(p), group(g)].filter(Boolean).join(' › ')
    if (!e) return { key, name: key, where: '' }
    const a = e.node?.agent ?? e.agent
    if (e.header) return { key, name: a ? workOwnerName(a) : key, where: where(e.project, e.group), held: FIND_COPY.inCollapsed }
    const chip = e.kind === 'held' ? model.groups.find(h => h.kind === 'group' && headerLayoutKey('group', h.key) === e.group)?.overflow : undefined
    return { key, name: a ? workOwnerName(a) : e.node?.title ?? key, where: where(e.project, e.group), held: e.kind !== 'held' ? undefined : chip ? FIND_COPY.heldIn(`“${SLOT_COPY.more(chip.n, chip.needs)}”`) : FIND_COPY.notPlaced }
  }), [findKeys, findEntryOf, model, soleGroups]) // eslint-disable-line react-hooks/exhaustive-deps
  const headerLeftOf = (g: { kind?: string; key?: string; x?: number }) =>
    (g.x ?? 0) + 24 + shiftOf(g.kind === 'project' ? 'project' : 'group', g.key).dx
  const headerWidthOf = (g: { width?: number; kind?: string; key?: string; x?: number }) => {
    const strip = Math.max(240, (g.width ?? 320) - 40)
    // §11b: a group sized narrower than its column draws its header inside the box (never past its right edge).
    const c = g.kind === 'group' && g.key ? containerAt.get(headerLayoutKey('group', g.key!)) : undefined
    if (c) return Math.max(0, Math.min(strip, c.right - headerLeftOf(g) - 8))
    // §17: a project's header spans its DRAWN box (a sized / hugged container is wider or narrower than the model's column), so the
    // grip's fixed right slot is the container's right edge, never mid-row.
    const pc = g.kind === 'project' && g.key ? containerAt.get(headerLayoutKey('project', g.key!)) : undefined
    return pc ? Math.max(240, pc.right - headerLeftOf(g) - 8) : strip
  }
  /** 309B (launch blocker B2): undefined until the project HAS a container. On the render where a project first appears
   *  with nothing drawn in it yet (its first agent folded asleep, arriving while Home is on screen) the group exists and its
   *  box does not; the header is skipped for that render and drawn from its container on the next. */
  const projectHeaderSlot = (key: string): Rect | undefined => {
    const c = containerAt.get(headerLayoutKey('project', key))
    if (!c) return undefined
    const bottom = Math.min(c.bottom, ...containers.filter(v => v.kind !== 'project' && v.projectKey === key && v.top > c.top).map(v => v.top))
    return insetRect({ ...c, bottom }, headerInsets(view.zoom))
  }
  const headerFitOf = (g: { key: string; width?: number; title: string }) => {
    const fit = lodView.title(g.key, headerWidthOf(g), g.title), slot = projectHeaderSlot(g.key)
    return slot ? { ...fit, scale: Math.min(fit.scale, Math.max(.1, (slot.bottom-slot.top)/22)) } : fit
  }
  const bands = useMemo(() => containerBands(containers, view.zoom), [containers, view.zoom]) // 228: O(containers²), not per pan frame
  // Header strips as drawn (the foreignObject boxes below read these too), so the hit model and the paint agree.
  const groupHeaderRect = (g: HomeMapModel['groups'][number]) => {
    const c = containerAt.get(headerLayoutKey('group', g.key))
    if (c) return insetRect({ ...c, bottom: Math.min(c.bottom, c.top + 42) }, headerInsets(view.zoom))
    const { dy } = shiftOf('group', g.key), left = headerLeftOf(g)
    return { left, top: g.y - 4 + dy, right: left + headerWidthOf(g), bottom: g.y + 30 + dy }
  }
  const projectHeaderRect = (g: HomeMapModel['groups'][number], _scale: number) => projectHeaderSlot(g.key)
  /** 201: a group's collapse control, centred on its header's slot 1 (`groupChevronHit`: a GROUP_CHEVRON_HIT_PX screen
   *  square that never covers the title's text, which selects). */
  const groupChevronRect = (g: HomeMapModel['groups'][number]) => {
    const r = groupHeaderRect(g)
    return groupChevronHit(r, headerPresentation(r.right - r.left, r.bottom - r.top, view.zoom, false), view.zoom)
  }

  /** §6 hit model, built only for the `?hit` overlay and its fixture test: every pointer-taking rect from the geometry the paint uses. */
  const hitRects = (): HitRect[] => {
    const out: HitRect[] = [], containerOf = (key: string) => containerAt.get(key)
    const projectKeyOf = (projectKey: string) => headerLayoutKey('project', projectKey)
    const groupKeyOf = (n: HomeMapNode) => headerLayoutKey('group', `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`)
    const enclosing = (kind: HomeContainer['kind'], r: Rect) => containers.find(c => c.kind === kind && c.left <= r.left + .5 && c.top <= r.top + .5 && c.right >= r.right - .5 && c.bottom >= r.bottom - .5)?.key
    containers.forEach((c, i) => out.push({ key: c.key, kind: 'container', rect: bands[i].outer, parent: c.kind === 'project' ? undefined : c.kind === 'group' ? projectKeyOf(c.projectKey) : enclosing('run', { left: c.left - 1, top: c.top - 1, right: c.right + 1, bottom: c.bottom + 1 }) ?? projectKeyOf(c.projectKey), painted: true, label: c.title }))
    for (const g of model.groups) {
      const key = headerLayoutKey(g.kind, g.key)
      if (g.reserve) continue // 331 r2: the reserved cell has no header or collapse control (its strip rows are its own buttons)
      if (g.kind === 'project') { const rect = projectHeaderRect(g, headerFitOf(g).scale); if (rect) out.push({ key: `${key}#header`, kind: 'project-header', rect, parent: key, painted: true, label: g.title }) }
      else if (!(far && !g.collapsed && lodView.farStyle === 'mock')) out.push({ key: `${key}#header`, kind: 'group-header', rect: groupHeaderRect(g), parent: containerOf(key) ? key : undefined, painted: true, label: g.title })
      if (g.kind !== 'project' && !g.leadership && !(far && !g.collapsed && lodView.farStyle === 'mock')) out.push({ key: `${key}#chevron`, kind: 'chevron', rect: groupChevronRect(g), parent: `${key}#header`, painted: true, label: `${g.title} collapse` })
    }
    for (const n of model.nodes) {
      if (n.kind === 'group' || (overview && n.kind === 'node' && !visualNode(n))) continue
      const rect = drawnBox(n), parent = n.kind === 'agent' ? groupKeyOf(n) : enclosing('run', rect) ?? (n.projectKey ? projectKeyOf(n.projectKey) : undefined)
      out.push({ key: nodeLayoutKey(n), kind: 'member', rect, parent: containerOf(parent ?? '') ? parent : undefined, painted: memberPainted(n), label: n.title })
    }
    // Handles take a pointer only on the selected container (§3.2 / §6): the 8 resize handles' 16 px hit squares, as drawn.
    // 368: an unselected project's resize corner (world-sized, inside its padding).
    for (const c of containers) if (c.kind === 'project' && !layout.selectedKeys.has(c.key) && cornerFree(c)) out.push({ key: `${c.key}#corner`, kind: 'handle', rect: { left: c.right - CORNER_PX, top: c.bottom - CORNER_PX, right: c.right, bottom: c.bottom }, parent: c.key, painted: true, label: `${c.title} corner` })
    for (const c of containers) if (layout.selectedKeys.has(c.key)) {
      const px = (n: number) => n / view.zoom, o = px(HANDLE_OUTSET_PX), r = px(8), cx = (c.left + c.right) / 2, cy = (c.top + c.bottom) / 2
      const at: Record<ResizeHandle, [number, number]> = { nw: [c.left - o, c.top - o], n: [cx, c.top - o], ne: [c.right + o, c.top - o], e: [c.right + o, cy], se: [c.right + o, c.bottom + o], s: [cx, c.bottom + o], sw: [c.left - o, c.bottom + o], w: [c.left - o, cy] }
      for (const h of handlesOf(c)) { const [x, y] = at[h]; out.push({ key: `${c.key}#handle:${h}`, kind: 'handle', rect: { left: x - r, top: y - r, right: x + r, bottom: y + r }, parent: c.key, painted: true, label: `${c.title} ${h}` }) }
    }
    return out
  }
  const projectRegions = containers.filter(c => c.kind === 'project').map(c => ({ ...c, key: c.projectKey, width: c.right - c.left }))
  const thread = activeLink?.connections ? [...new Map(activeLink.connections.flatMap(c => c.items).map(m=>[m.id,m])).values()].sort((a, b) => a.at - b.at) : activeLink?.connection ? conversation(receipts, endpointKey(activeLink.connection.from), endpointKey(activeLink.connection.to)) : []
  // A creator → created trace (GAPS 10) is structure, not provenance: it never hides a pair's message records.
  const traffic = projectTraffic(model.nodes, families.filter(l=>!l.planned?.some(p=>p.kind!=='spawned')&&l.key!==selectedLink&&wireStays(l,now)).flatMap(l=>l.traffic??[]))
  const unknownCount = model.unknownRecords.length
  const unknownOpen = model.unknownHistory.reduce((n, c) => n + c.unresolved, 0)
  /** Where a wire attaches: the PAINTED rect (`drawnBox` — LOD pack point, Mid scale, resize squeeze), never the saved
   *  slot (founder.151 live finding: wires entered the ring, not the card). A sized run container keeps its box. */
  const containerByKey = useMemo(() => new Map(containers.map(c => [c.key, c])), [containers])
  const edgeBox = (n: HomeMapNode) => { const c = containerByKey.get(nodeLayoutKey(n)); if (c && layout.sizes?.[c.sizeKey]) return c; if (n.kind !== 'group') { const box = drawnBox(n); return cardEdgeBox(box, n.kind === 'agent' && variantOf(n) !== 'asleep' && !n.agent?.noAgent && !!laneChipFor(n.agent, lanes, now), view.zoom, (box.right - box.left) / cardWidthOf(n, isLeadCard(n)), PACKET_HALO_PX) } const g = model.groups.find(g => g.kind === 'group' && g.key === n.group?.key); return g ? groupHeaderRect(g) : contentBox(n) }
  // HW#110: a trace never runs under paint — the obstacles are the hit model's painted rects (members, group and
  // project header strips), the same rects the pointer hits.
  const paintedRects = hitRects().filter(h => h.painted && (h.kind === 'member' || h.kind === 'group-header' || h.kind === 'project-header'))
  const nodesByKey = new Map(model.nodes.map(n => [nodeLayoutKey(n), n]))
  const obstacles = paintedRects.map(h => { const n = h.kind === 'member' ? nodesByKey.get(h.key) : undefined; return n ? edgeBox(n) : h.rect })
  const selectedMessages = families.filter(l => !!l.traffic?.length && (l.from === selected || l.to === selected || l.key === selectedLink))
  const trafficRegions = projectRegions.map(r => ({ ...r, right: r.left + r.width }))
  // 182 (founder: "why are those parts drawn under the other content"): the surface edges permanent chrome owns.
  // The minimap is the ONLY permanent overlay left inside the surface — the resource strip is a grid ROW above it
  // now, and the event feed is deliberately NOT reserved (transient, 30 s; reserving it would make the camera
  // rearrange as events expire, and a fit that moves under you is worse than the occlusion it prevents).
  // Framing uses this; the camera does NOT, so the viewBox still covers the whole surface and a pan may still go
  // under the HUD — that is the user's own doing. What this stops is content coming to REST there.
  const showMinimap = model.nodes.length > 0 || model.groups.length > 0
  const minimapBox = useMemo(() => showMinimap ? minimapRect(size, { width: MINI_W, height: MINI_H }) : null, [showMinimap, size.width, size.height])
  const chromeInsets = useMemo(() => computeChromeInsets(size, minimapBox ? [minimapBox] : []), [size.width, size.height, minimapBox])
  // 396: Fit (the palette's button, the menu, the shortcut, the framing after a map-wide Arrange, the whole-map frame)
  // reserves the tool palette's band as well, so the bottom row never comes to rest under the palette. Only Fit: go-to,
  // centre-on and frame-selection keep the minimap-only safe area above.
  const fitInsets = useMemo(() => computeChromeInsets(size, [minimapBox, paletteRect(size)].filter((r): r is NonNullable<typeof r> => !!r)), [size.width, size.height, minimapBox])
  minimapShown.current = showMinimap
  // ...and the answer to the other half of the defect, *"and nothing says so"*. The minimap is the one overlay that
  // also EATS THE POINTER (no `pointer-events` rule of its own, plus `stopPropagation` in `Minimap.tsx`), so a card
  // beneath it can be neither seen NOR clicked. The safe rect stops content coming to rest there; a hand-pan still
  // can, so the minimap says how much it is hiding instead of hiding it silently.
  const coveredByMinimap = minimapBox ? membersUnder(minimapBox, view, paintedRects.filter(h => h.kind === 'member').map(h => h.rect)) : 0

  const resetView = () => {
    const boxes=[...model.nodes.map(contentBox),...containers]
    // 182: fit into the SAFE rect, not the surface. Anchoring the padded world at the surface's top-left hid its
    // top under the resource strip whenever 24·z < 38 — and the zoom cap is 1.3, so that was every zoom.
    const box=boxes.length?unionBox(boxes)!:{left:0,top:0,right:size.width,bottom:size.height}
    const next=fitBox(box,size,{pad:24,max:1.3,insets:fitInsets});setCamera(next);layout.viewport(next)
  }
  // 266 B3 (FIX-BRIEF B): a map-wide Arrange / Re-arrange all frames its result once drawn (Reset keeps the camera) — the whole map when that is
  // readable, else its width from the top (a narrow window scrolls down, it never shrinks the cards to specks): frameArranged.
  const framedArrange = useRef(layout.fitRequest)
  useEffect(() => {
    if (layout.fitRequest === framedArrange.current) return
    framedArrange.current = layout.fitRequest
    const boxes = [...model.nodes.map(contentBox), ...containers]
    if (!boxes.length || size.width <= 0 || size.height <= 0) return
    // A2 r3: the zoom the person has is kept when the map fits at it (`frameArranged`'s `keep`); a map with no camera yet
    // (its first open) is framed whole.
    const next = frameArranged(unionBox(boxes)!, size, fitInsets, camera ? currentView.current.zoom : undefined); setCamera(next); layout.viewport(next)
  }, [layout.fitRequest]) // eslint-disable-line react-hooks/exhaustive-deps
  // ⇧2: frame the selection (containers and cards), centred; nothing selected → nothing happens.
  const frameSelection = () => {
    const boxes: Box[] = [...containers.filter(c => layout.selectedKeys.has(c.key)), ...model.nodes.filter(n => layout.selectedKeys.has(nodeLayoutKey(n)) || n.id === selected).map(drawnBox)]
    const box = unionBox(boxes)
    if (!box) return
    const next = frameBox(box, size, { max: Math.max(view.zoom, 1), insets: chromeInsets }); setCamera(next); layout.viewport(next)
  }
  const relationships = families.filter(l => !!l.planned?.length || selectedMessages.includes(l))
  const adjacent = new Set(relationships.filter(l => l.from === selected || l.to === selected).flatMap(l => [l.from, l.to]))
  const kindLabel = (kind: string) => ({ manages: 'coordinates', contains: 'contains worker', dependency: 'depends on', verification: 'verifies', message: 'message', spawned: 'created' }[kind] ?? kind)
  const flow = waitingFlow(selected, model, runs, agents, receipts)
  // HW#110 hierarchy: a trace with a message in the last 10 min, a waiting coordinator or a working creation is
  // ACTIVE (accent, 2 px, a moving packet); planned structure is IDLE (1 px); recorded-only history is HISTORICAL
  // (hidden at Far, 20 % otherwise). The higher trace crosses over; the lower one bridges under it.
  // 385: one rate per link per render, shared by the hierarchy below and the glow (`liveTraces`).
  const linkRates = new Map<HomeMapLink, ReturnType<typeof messageRate> | undefined>()
  const linkRate = (l: HomeMapLink) => { if (!linkRates.has(l)) linkRates.set(l, l.traffic?.length ? messageRate([l], messageWindowMs, now, receipts) : undefined); return linkRates.get(l) }
  const traceActivity = (l: HomeMapLink, b?: HomeMapNode): number => {
    const rate = linkRate(l)
    if (l.waiting || (rate && rate.count && now - rate.lastAt < TRACE_ACTIVE_MS) || (b?.work === 'working' && ['dependency', 'verification', 'contains', 'spawned'].includes(l.kind))) return TRACE_ACTIVE
    return l.planned?.length ? TRACE_IDLE : TRACE_HISTORICAL
  }
  const activityName = (priority: number) => priority === TRACE_ACTIVE ? 'active' : priority === TRACE_IDLE ? 'idle' : 'historical'
  // Circuit traces (§7, HW#110): all wires are routed together, spread into lanes at a screen-constant pitch and
  // bridged where they cross; memoised per layout version (endpoints, painted rects, zoom) so a 2 s poll with the same
  // geometry costs a hash. Keys: traffic:<pair>, flow:<i>, link:<key>.
  // Only what is drawn is routed (a hidden wire must not claim a lane or put a bridge on a visible one): the same
  // tests the layer below applies.
  // 580: age and state decide what stays (`wireStays`); a selected card's wires show on demand, a hovered one's in `HoverWires`.
  const onDemand = (l: HomeMapLink) => l.from === selected || l.to === selected || l.key === selectedLink
  const drawnFamily = (l: HomeMapLink, a: HomeMapNode, b: HomeMapNode) => (onDemand(l) || wireStays(l, now)) && !(!l.planned?.length && l.crossProject && !selected && l.key !== selectedLink) && !(overview && (a.kind === 'node' || b.kind === 'node') && a.id !== selected && b.id !== selected)
  const drawnFlow = (edge: { from: string; to: string }, a: HomeMapNode, b: HomeMapNode) => !families.some(l => (l.from === edge.from && l.to === edge.to) || (l.from === edge.to && l.to === edge.from)) && !(overview && (a.kind === 'node' || b.kind === 'node'))
  // 385: the wires that glow (traces.css `.home-map-glow`): LIVE ones only — a hand-off in the last 30 s, a coordinator
  // waiting, or a recipient at work (map-motion.ts `traceLive`). Filled while the requests are built, so it holds exactly
  // the drawn wires and costs no second pass over the links.
  const liveTraces = new Set<string>()
  const liveLink = (l: HomeMapLink, b?: HomeMapNode) => traceLive({ waiting: !!l.waiting, lastAt: linkRate(l)?.lastAt, recipientWorking: b?.work === 'working' && (!!l.traffic?.length || ['dependency', 'verification', 'contains', 'spawned'].includes(l.kind)) }, now)
  // 580: a wire nowhere near the camera skips the router and the DOM (`nextRouteView` says why the area holds still).
  routeView.current = nextRouteView(routeView.current, { left: view.x, top: view.y, right: view.x + size.width / view.zoom, bottom: view.y + size.height / view.zoom })
  const traceRequests: TraceRequest[] = [
    ...(selected ? [] : traffic.flatMap(pair => { const a = trafficRegions.find(r => r.key === pair.from), b = trafficRegions.find(r => r.key === pair.to); if (!a || !b || !wireInView(a, b, routeView.current)) return []; if (pair.links.some(l => liveLink(l))) liveTraces.add(`traffic:${pair.key}`); return [{ key: `traffic:${pair.key}`, from: a, to: b, obstacles: trafficRegions, priority: Math.max(TRACE_HISTORICAL, ...pair.links.map(l => traceActivity(l))) }] })),
    ...flow.edges.flatMap((edge, i) => { const a = nodeById.get(edge.from), b = nodeById.get(edge.to); if (!(a && b && drawnFlow(edge, a, b))) return []; liveTraces.add(`flow:${i}`); return [{ key: `flow:${i}`, from: edgeBox(a), to: edgeBox(b), obstacles, priority: TRACE_ACTIVE }] }),
    ...families.flatMap((l, i) => { const a = nodeById.get(l.from), b = nodeById.get(l.to); if (!(a && b && drawnFamily(l, a, b))) return []; const from = edgeBox(a), to = edgeBox(b); if (!onDemand(l) && !wireInView(from, to, routeView.current)) return []; if (liveLink(l, b)) liveTraces.add(`link:${l.key ?? i}`); return [{ key: `link:${l.key ?? i}`, from, to, obstacles, priority: traceActivity(l, b) }] }),
  ]
  /** 580: the hovered card's wires that are not drawn at rest. None during a drag: the boxes here would go stale under it. */
  const hoverWireRequests = (id: string): TraceRequest[] => layout.isGesturing() ? [] : families.flatMap((l, i) => {
    if (l.from !== id && l.to !== id) return []
    const a = nodeById.get(l.from), b = nodeById.get(l.to)
    return a && b && !drawnFamily(l, a, b) ? [{ key: `hover:${l.key ?? i}`, from: edgeBox(a), to: edgeBox(b), obstacles, priority: TRACE_IDLE }] : []
  })
  // Re-anchored on every LOD change (render stop / zoom, packs) and camera move: `obstacles` is rebuilt from the painted rects each render.
  const fallbackVersion = useSyncExternalStore(subscribeTraceFallback, traceFallbackRevision, traceFallbackRevision)
  // 385 r2: Settings → Wire corners. The router paints with this radius; it is in its memo key and in the two memos below.
  const wireCorners = useMapMotion(s => s.corners)
  // r5 (the agent on r4): a message wire's width is set inline from its message rate, which out-ranked the stylesheet's 1.4 px.
  // Rounded and Curved are the teaser's one thin wire, so there the width is the teaser's; Straight keeps the rate widths.
  const wireWidth = (byRate: number) => wireCorners === 'straight' ? byRate : TEASER_WIRE_PX
  // r6: the hand-off layer's host group and the two places it can sit (see `packetLayer`). Moving a node keeps its
  // script-made animations; the move happens before paint and before the layer's own effects.
  const [packetHost] = useState(() => typeof document === 'undefined' ? null : document.createElementNS('http://www.w3.org/2000/svg', 'g'))
  const packetSlotUnder = useRef<SVGGElement>(null), packetSlotOver = useRef<SVGGElement>(null)
  useLayoutEffect(() => {
    const slot = (wireCorners === 'curved' ? packetSlotUnder : packetSlotOver).current
    if (packetHost && slot && packetHost.parentNode !== slot) slot.appendChild(packetHost)
  })
  setTraceCornerPx(wireCorners === 'rounded' ? roundedCornerPx(view.zoom) : TRACE_CORNER_PX); setTraceCurved(wireCorners === 'curved')
  const traces = useMemo(() => routeTraces(traceRequests, view.zoom, marker), [wireCorners, fallbackVersion, model, families, flow.edges, traffic, trafficRegions, obstacles, lodView.renderStop, lodView.renderZoom, view.zoom, now, selected, selectedLink, overview, routeView.current]) // eslint-disable-line react-hooks/exhaustive-deps
  /** Every trace's outer <g>: its key, activity and hover state; pointer enter/leave light it whole. */
  // pcb-routing r2 (founder, 170): a picked trace keeps its own colour and dash — +1 px and a soft same-colour glow (the
  // `--trace-pick` filter), the rest at 40 % (traces.css); hover is the same at half strength.
  const traceProps = (key: string, picked = false) => { const t = traces.get(key); return { 'data-trace': key, 'data-picked': picked ? 'true' : undefined, 'data-activity': t ? activityName(t.priority) : undefined, 'data-live': t && liveTraces.has(key) ? 'true' : undefined, 'data-hovered': hoveredTrace === key ? 'true' : undefined, onPointerEnter: () => setHoveredTrace(key), onPointerLeave: () => setHoveredTrace(h => h === key ? undefined : h) } }
  /** The moving packet of an ACTIVE trace (§32: activity has a visible trace). */
  // No looping dots (founder, 19 Sep: "constantly going like 1s … I don't think that's accurate"): an active trace is a
  // steady accent line; the only thing that moves on a trace is a one-shot PacketLayer packet for a recorded event.
  /** pcb-routing r2: the picked-trace filter — the stroke dilated by `widthPx`/2 on each side (+`widthPx` screen px) under a
   *  blur of itself at `glow` alpha (3 px, the trace's own colour: no white). User-space region, so a straight trace (a
   *  zero-height bbox) still filters. Screen-constant: every length is divided by the zoom. */
  const traceFilter = (id: string, widthPx: number, glow: number) => <filter id={id} data-trace-filter={id} filterUnits="userSpaceOnUse" x={-1e6} y={-1e6} width={2e6} height={2e6}>
    <feMorphology in="SourceGraphic" operator="dilate" radius={widthPx / 2 / view.zoom} result="wide" />
    <feGaussianBlur in="wide" stdDeviation={1.5 / view.zoom} result="blur" />
    <feComponentTransfer in="blur" result="glow"><feFuncA type="linear" slope={glow} /></feComponentTransfer>
    <feMerge><feMergeNode in="glow" /><feMergeNode in="wide" /></feMerge>
  </filter>
  // Addendum 10: what each object is to the selection (relation icon + sentence), and how many related members each container holds.
  const relations = selectionRelations(selected, model.nodes, relationships, flow.edges, relationshipDirections)
  // 191: where a full card's icon row put its relation slot, in screen px from the card's painted top-left. Filled by
  // the card pass below, read by the related-marks layer after it, so the mark paints exactly where the row reserved.
  const relationRowAt = new Map<string, { dx: number; dy: number; px: number }>()
  const relatedCounts = relatedContainerCounts(relations, model.nodes)
  const rowsForNode=(node:HomeMapNode|undefined)=>{
    if(!node)return []
    const paneId=node.agent?.paneId??node.node?.paneId
    const runIds=new Set([...(node.runBadges?.map(b=>b.runId)??[]),...(node.lead?.runs.map(r=>r.runId)??[])])
    for(let depth=0;depth<16;depth++){let added=false;for(const run of runs)if(run.parentRunId&&runIds.has(run.parentRunId)&&!runIds.has(run.runId)){runIds.add(run.runId);added=true}if(!added)break}
    return orderedWork.filter(row=>row.group!=='Done today'&&(!!paneId&&row.owner?.paneId===paneId||!!row.runId&&runIds.has(row.runId)||node.kind==='group'&&agents.some(a=>a.paneId===row.owner?.paneId&&`${a.projectId??a.projectName??'Unassigned'}::${a.group?.trim()||'Ungrouped'}`===node.group?.key)))
  }
  // 213 E: a lead's Tasks header / `+N more` opens Work filtered to the tasks that card HOSTS — the same `workRowIds`
  // the card counts, including today's done ones, so the list and the number agree.
  const TASKS_SCOPE='tasks:'
  const scopeNodeId=workScope?.startsWith(TASKS_SCOPE)?workScope.slice(TASKS_SCOPE.length):workScope
  const scopeNode=scopeNodeId?model.nodes.find(n=>n.id===scopeNodeId):undefined
  const taskRowsFor=(node:HomeMapNode|undefined)=>{const ids=new Set(hostedTaskRows(taskModel.rows,node?.agent?.paneId).flatMap(r=>r.workRowIds));return orderedWork.filter(w=>ids.has(w.id))}
  const scopedWork=!workScope?orderedWork:workScope.startsWith(TASKS_SCOPE)?taskRowsFor(scopeNode):rowsForNode(scopeNode)
  const openLeadTasks=(node:HomeMapNode)=>{revealHomeWork();setWorkScope(TASKS_SCOPE+node.id);const groups=new Set(taskRowsFor(node).map(r=>r.group));workPreferences.update({collapsed:false,drawerOpen:true,closedGroups:workPreferences.value.closedGroups.filter(g=>!groups.has(g))})}
  const openNodeWork=(node:HomeMapNode)=>{revealHomeWork();setWorkScope(node.id);const groups=new Set(rowsForNode(node).map(r=>r.group));workPreferences.update({collapsed:false,drawerOpen:true,closedGroups:workPreferences.value.closedGroups.filter(g=>!groups.has(g))})}
  // Human-action badge (§3.8): pending human actions only, on the owner's top-right corner, above everything.
  // 283: Find is explicit navigation and always centres (`always`). Any other "go to that agent" (a wait badge, an event
  // feed jump) selects it in place and moves the camera only when its card is entirely off-screen.
  // 272b: bring a pane's card into view WITHOUT selecting it (a task row selects the task, not its lead).
  const showPane=(paneId:string)=>{const node=model.nodes.find(n=>n.agent?.paneId===paneId||n.node?.paneId===paneId);if(!node)return;const box=contentBox(node);if(!fullyOffscreen(box,currentView.current,size,chromeInsets))return;const next=centreOn(box,size,currentView.current.zoom,chromeInsets);setCamera(next);layout.viewport(next)}
  const goToPane=(paneId:string,always=false)=>{const node=model.nodes.find(n=>n.agent?.paneId===paneId||n.node?.paneId===paneId);if(!node)return;select(node.id);const box=contentBox(node);if(!always&&!fullyOffscreen(box,currentView.current,size,chromeInsets)){setCamera(currentView.current);return}const next=centreOn(box,size,currentView.current.zoom,chromeInsets);setCamera(next);layout.viewport(next)}
  // A judge card from a card's badge list opens as the card popover anchored to that card's badge (152 §7).
  const judgeAt=(item:HumanAction)=>{const card=item.paneId?document.querySelector(`[data-home-agent][data-layout-key=${JSON.stringify(nodeLayoutKey({kind:'agent',agent:{paneId:item.paneId}} as unknown as HomeMapNode))}]`):null;const badge=card?.querySelector('.home-dep-badge[data-which="human"]')??card;const r=(e:Element|null|undefined)=>{if(!e)return null;const b=e.getBoundingClientRect();return{x:b.left,y:b.top,width:b.width,height:b.height}};const anchor=r(badge);return anchor?{anchor,avoid:r(card),opener:badge??null}:undefined}
  // 433: a secret request opens the masked dialog, never its asker's card or pane.
  const runHumanAction=(item:HumanAction)=>{if(item.secret)return enterSecret(item.secret);if(item.component&&stageComponent(item.component))return;if(item.judgeCardId)return openDecisions({cardId:item.judgeCardId},judgeAt(item));const run=item.kind==='hold'?runs.find(r=>r.runId===item.runId):undefined;if(run)return onRun(run);const agent=agents.find(a=>a.paneId===item.paneId);if(agent)onAgent(agent)}
  const badgeHandlers={onHumanAction:runHumanAction,onOpenHuman:(item:HumanAction)=>{if(item.secret)return enterSecret(item.secret);if(item.component&&stageComponent(item.component))return;if(item.judgeCardId)return openDecisions({cardId:item.judgeCardId},judgeAt(item));const agent=agents.find(a=>a.paneId===item.paneId);if(agent)onAgent(agent)},onGoToAgent:(item:HumanAction)=>{const agent=agents.find(a=>a.paneId===item.paneId);if(agent)onAgent(agent)},onWake:(item:HumanAction)=>{if(item.gone)void openWorkPaneInMap(item.gone.row).catch(()=>{})},metaOf:(item:HumanAction)=>needsYouMeta(item,key=>domainOf(key)?.name),judgeOf:(item:HumanAction)=>judgeItemData(item,notifications.pending??[],input=>window.workspace.judge.decide(input)),onAgentWait:(w:AgentWait)=>{if(w.otherPaneId)goToPane(w.otherPaneId)}}
  const nodeBadgeItems=(node:HomeMapNode):{human:HumanAction[];waits:AgentWait[]}=>{
    if(node.kind==='run'){const ids=new Set(rowsForNode(node).map(r=>r.id));return{human:humanAll.filter(h=>ids.has(h.id)),waits:[]}}
    if(node.kind==='group'&&node.group)return groupBadgeItems(node.group.key,false,node.projectKey)
    const paneId=node.agent?.paneId??node.node?.paneId
    return paneId?{human:humanByKey.get(paneKey(paneId))??[],waits:waitsByKey.get(paneKey(paneId))??[]}:{human:[],waits:[]}
  }
  // Cockpit lane 5: the fleet counters read the same work states the cards draw; a click selects + frames those units (like ● N in a header).
  const lanesLive = useLaneFeed(); useJudgeFeed()
  const reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  // 385: Settings → Workspace → Map motion (full / subtle / off). One attribute on the map; the styles and PacketLayer read it.
  const mapMotion = useMapMotion(s => s.motion)

  // ── P-V1 / P-V2: `workspace.layout.frame` — the camera as an API, and the focus spotlight ──
  // The subject is re-resolved every render from the request that set it, so the spotlight follows its card when the
  // layout moves and disappears (rather than lighting an empty hole) if the card leaves the map.
  const [spotlight, setSpotlight] = useState<FrameRequest>()
  const frameTargets = () => ({
    nodes: model.nodes.map(n => ({ id: n.id, kind: n.kind, projectKey: n.projectKey, paneId: n.agent?.paneId ?? n.node?.paneId, runId: n.run?.runId,
      groupKey: n.kind === 'agent' ? `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}` : undefined })),
    containers: containers.map((c): TargetContainer => {
      const g = c.kind === 'group' ? model.groups.find(v => v.kind === 'group' && headerLayoutKey(v.kind, v.key) === c.key) : undefined
      // The name the header shows (the same expression the group header renders), then its title.
      return { ...c, groupKey: g?.key, names: g ? [groupLabel(g, soleGroups), g.title] : undefined }
    }),
    human: humanAll,
    agents: agents.flatMap(a => { const projectKey = a.projectId ?? a.projectName ?? 'Unassigned'; return a.paneId ? [{ paneId: a.paneId, projectKey, groupKey: `${projectKey}::${a.group?.trim() || 'Ungrouped'}` }] : [] }),
    boxOf: (id: string) => { const n = model.nodes.find(v => v.id === id); return n ? drawnBox(n) : undefined },
  })
  const frame = (request: FrameRequest): FrameResult => {
    // Home stays MOUNTED when a project tab is in front (WorkspaceLayout hides it with `display: none`), and `measured`
    // / `size` keep their last values while hidden — so "showing" is read from the live DOM at request time, never from
    // state. A hidden map must answer 409, or a recorder waits out `durationMs` and films a terminal.
    if (!mapShowing(surface.current)) return { ok: false, status: 409, error: 'the Home map is not showing; open Home first (workspace.layout.activateTab)' }
    if (!measured || size.width <= 0 || size.height <= 0) return { ok: false, status: 409, error: 'the Home map is not showing (not measured yet)' }
    const from = currentView.current
    if (request.clearFocus) { setSpotlight(undefined); return { ok: true, durationMs: 0, camera: from, subject: { kind: 'map', key: '*' }, focus: false } }
    const target = resolveFrameTarget(request, frameTargets())
    if ('ok' in target) return target
    const level = frameZoomValue(request.zoom)
    let to: Camera
    if (target.box) to = level !== undefined ? centreOn(target.box, size, clampZoom(level), chromeInsets) : frameBox(target.box, size, { max: 1.3, insets: chromeInsets })
    else {
      // The whole map: Fit's own camera (resetView), optionally at a named zoom about its centre.
      const boxes = [...model.nodes.map(contentBox), ...containers]
      const fit = fitBox(boxes.length ? unionBox(boxes)! : { left: 0, top: 0, right: size.width, bottom: size.height }, size, { pad: 24, max: 1.3, insets: fitInsets })
      to = level !== undefined ? zoomAtCentre(fit, clampZoom(level), size) : fit
    }
    const focus = request.focus && target.kind !== 'map'
    setSpotlight(focus ? request : undefined)
    setCamera(currentView.current)
    const durationMs = reducedMotion ? 0 : request.durationMs
    tween.current = runTween({ from, to, size, durationMs, easing: request.easing, reducedMotion,
      onFrame: c => { currentView.current = c; setCameraState(c) },
      onDone: c => { currentView.current = c; setCameraState(c); layout.viewport(c); tween.current = undefined } })
    return { ok: true, durationMs, camera: to, subject: { kind: target.kind, key: target.key }, focus }
  }
  const frameRef = useRef(frame); frameRef.current = frame
  // 419: one step of the map's own history, asked by App's back/forward routing (lib/back-forward-input) when the press
  // belongs to the map. Camera only: setCameraState + layout.viewport, never a layout write. At the start (or end) of the
  // history nothing happens — and nothing else is shown either: the press was the map's.
  const stepView = (dir: 'back' | 'forward') => {
    if (layout.isGesturing()) return
    // A view still settling counts first: Fit, then back at once, returns to before the Fit.
    if (viewSettle.current) { clearTimeout(viewSettle.current); viewSettle.current = undefined; recordView(currentView.current) }
    const history = mapHistory.current
    if (!history) return
    const next = dir === 'back' ? mapBack(history) : mapForward(history)
    if (next === history) return
    mapHistory.current = next
    const to = currentMapView(next)
    setCamera(currentView.current)
    let move: Tween | undefined = undefined
    move = runTween({ from: currentView.current, to, size, durationMs: MAP_STEP_MS, easing: 'ease-in-out', reducedMotion,
      onFrame: c => { currentView.current = c; setCameraState(c) },
      // Reduced motion lands synchronously, before `move` is assigned: then there is nothing to clear.
      onDone: c => { currentView.current = c; setCameraState(c); layout.viewport(c); if (move && tween.current === move) tween.current = undefined; stepTween.current = undefined } })
    // Any other camera write (wheel, drag, Fit, an agent's frame) cancels it through setCamera: the human always wins.
    if (!move.done) { tween.current = move; stepTween.current = move }
  }
  const stepViewRef = useRef(stepView); stepViewRef.current = stepView
  useEffect(() => registerMapStepper(dir => stepViewRef.current(dir)), [])
  useEffect(() => window.workspace?.layout?.onFrame?.(({ requestId, request }) => {
    let result: FrameResult
    try { result = frameRef.current(request) } catch (e) { result = { ok: false, status: 409, error: `the map could not frame: ${e instanceof Error ? e.message : String(e)}` } }
    window.workspace.layout.frameResult(requestId, result)
  }), [])
  const spot = spotlight ? resolveFrameTarget(spotlight, frameTargets()) : undefined
  const spotLit = spot && !('ok' in spot) && spot.box ? spot : undefined
  const spotTraces = spotLit ? (ids => [
    ...families.flatMap((l, i) => ids.has(l.from) || ids.has(l.to) ? [`link:${l.key ?? i}`] : []),
    ...flow.edges.flatMap((e, i) => ids.has(e.from) || ids.has(e.to) ? [`flow:${i}`] : []),
  ].flatMap(k => traces.get(k)?.d ?? []))(new Set(spotLit.nodeIds)) : []
  // 416 (Reviewer r1 P2-2): any open item he can answer (the app-level hand set) outranks the live state, as on every surface.
  const unitWork = (n: HomeMapNode): WorkState => rowsForNode(n).some(row => row.group === 'Needs you') || nodeBadgeItems(n).human.length > 0 ? 'needs-you' : n.work === 'needs-you' ? 'waiting' : n.work ?? 'unknown'
  const units = model.nodes.filter(n => n.kind === 'agent' && !n.agent?.pending)
  const fleet = fleetCounts(units.map(n => ({ work: unitWork(n) })), lanesLive, now)
  const [unitsPick, setUnitsPick] = useState<{ key: CounterKey; keys: string[] }>()
  const [moreOpen, setMoreOpen] = useState<string>()
  const countersActive = unitsPick && unitsPick.keys.length === layout.selectedKeys.size && unitsPick.keys.every(k => layout.selectedKeys.has(k)) ? unitsPick.key : null
  const pickUnits = (key: CounterKey, e: React.MouseEvent) => {
    if (key === 'shipped') { revealHomeWork(); return }
    if (countersActive === key) { layout.selectKeys([], false); setUnitsPick(undefined); return }
    const picked = units.filter(n => COUNTER_STATES[key].includes(unitWork(n)))
    if (!picked.length) return
    const keys = picked.map(nodeLayoutKey), add = e.metaKey || e.ctrlKey
    layout.selectKeys(keys, add); select(undefined); setWorkScope(undefined); setUnitsPick(add ? undefined : { key, keys })
    // 283: selects and pulses in place; the camera stays (⇧2 frames the selection).
    setCamera(currentView.current)
    setPulseOnce(new Set(picked.map(n => n.id)))
  }
  // Cockpit addendum 1 (lane 3): handoff packets on the traces. Sources — the interactions ledger (every new / changed
  // receipt) and the lane feed (delivered / passed / failed); batched per trace; dropped when their run and glow are over.
  const [packets, setPackets] = useState<PacketEvent[]>([])
  // The seen-set lives across renders and polls (hotfix for 170): a receipt animates once, when first observed.
  const receiptsSeen = useRef<SeenReceipts>(new Map())
  const onPacketsRef = useRef(onPackets); onPacketsRef.current = onPackets
  useEffect(() => {
    const fresh = observeReceipts(receiptsSeen.current, receipts, Date.now())
    if (fresh.length) onPacketsRef.current?.(fresh)
    if (fresh.length) setPackets(cur => batchPackets([...cur.filter(p => Date.now() - p.at < packetTtl(p)), ...fresh]))
  }, [receipts])
  // Feed items animate once too: a dropped packet must not come back on the next push while its item is still fresh.
  const feedAnimated = useRef(new Set<string>())
  // Subscribed once: re-subscribing on every lane update would miss the push that the same render's lane effect makes.
  const lanesRef = useRef(lanesLive); lanesRef.current = lanesLive
  useEffect(() => subscribeFeed(items => {
    const lanesById = new Map(lanesRef.current.map(l => [l.id, { owner: l.owner?.paneId, reviewer: l.reviewer?.paneId, integrator: l.integrator?.paneId }]))
    const fresh = packetsFromFeed(items.filter(i => Date.now() - i.at < 5_000), lanesById)
    const add = fresh.filter(p => !feedAnimated.current.has(p.id)); for (const p of add) feedAnimated.current.add(p.id)
    if (add.length) { onPacketsRef.current?.(add); setPackets(cur => batchPackets([...cur, ...add])) }
  }), [])
  const dropPackets = (ids: string[]) => setPackets(cur => cur.filter(p => !ids.includes(p.id)))
  // A unit folded into its group (idle members) is represented by the group's header: the packet lands on the group.
  // Resolving to the group gives the packet a real BOX — a card or a header — which is what the router needs. It used
  // to give only a centre, and a centre is what produced the founder's diagonal into empty space.
  // hotfix-r5: a folded asleep agent is not a member either; it resolves the same way, and when its whole group is folded
  // (no strip) the packet lands on its project's header.
  const foldedById = useMemo(() => new Map((foldedAgents ?? []).map(a => [a.paneId, a])), [foldedAgents])
  // 319: each project's off-map sleepers (its drawer) and its Archived tier, keyed like the project header.
  const asleepByProject = useMemo(() => {
    const out = new Map<string, { asleep: HomeAgent[]; archived: HomeAgent[] }>()
    const at = (a: HomeAgent) => { const k = a.projectId ?? a.projectName ?? 'Unassigned', v = out.get(k) ?? { asleep: [], archived: [] }; out.set(k, v); return v }
    for (const a of foldedAgents ?? []) at(a).asleep.push(a)
    for (const a of archivedTier ?? []) at(a).archived.push(a)
    return out
  }, [foldedAgents, archivedTier])
  // 368: the groups the map draws; a project's ☾ chip counts its asleep groups that are not among them (they take no room).
  // (In a project arranged under 368, where an all-asleep group takes no room; any other project's chip is as it was.)
  const compactNow = compactProjects({ slots: savedSlots })
  const drawnGroupKeys = useMemo(() => new Set(model.groups.filter(g => g.kind === 'group').map(g => g.key)), [model.groups])
  const [asleepDrawer, setAsleepDrawer] = useState<{ project: string; title: string; anchor: HTMLElement } | null>(null)
  const [introHidden, setIntroHidden] = useState(slotsIntroDismissed)
  /** 331: the list behind a full slot's "+N more" chip. */
  const [moreDrawer, setMoreDrawer] = useState<{ group: string; title: string; anchor: HTMLElement; via?: string } | null>(null)
  const cappedAgents = useMemo(() => { const keys = new Set(heldModel.capped ?? []); return placedAgents.filter(a => a.paneId && keys.has(`node:${JSON.stringify(['pane', a.paneId])}`)) }, [heldModel, placedAgents])
  const agentOf = (id: string) => agentByPane.get(id) ?? foldedById.get(id)
  const unitNode = (id: string) => {
    const n = nodeById.get(id); if (n) return n
    const a = agentOf(id); if (!a) return undefined
    const key = `${a.projectId ?? a.projectName ?? 'Unassigned'}::${a.group?.trim() || 'Ungrouped'}`
    return groupNodeByKey.get(key)
  }
  const unitBox = (id: string): Rect | undefined => {
    const n = unitNode(id); if (n) return edgeBox(n)
    const a = agentOf(id); if (!a) return undefined
    const project = a.projectId ?? a.projectName ?? 'Unassigned', key = `${project}::${a.group?.trim() || 'Ungrouped'}`
    const g = groupByKey.get(key)
    if (g && g.x != null && g.y != null) return groupHeaderRect(g)
    return containerAt.has(headerLayoutKey('project', project)) ? projectHeaderSlot(project) : undefined
  }
  const unitName = (id: string) => unitNode(id)?.title ?? agentOf(id)?.title
  /** 196: a unit's provider when it is an agent pane; runs and groups have none. */
  const unitProvider = (id: string) => { const pane = unitNode(id)?.agent?.paneId ?? agentByPane.get(id)?.paneId; return pane ? providerOf(pane) : null }
  /** The camera's world rectangle — the same one `motion-visibility` and the viewBox use. */
  const worldViewport = { left: view.x, top: view.y, right: view.x + size.width / view.zoom, bottom: view.y + size.height / view.zoom }
  // Every packet pair that has no DRAWN trace is routed here, by the same router, the same ports and the same
  // obstacles as a trace — one batched call, memoised on the pairs, so a packet never invents its own geometry.
  const packetPairs = [...new Set(packets.map(p => `${p.from}\u0000${p.to}`))]
  const drawnPacketRoute = (from: string, to: string) => {
    for (const [i, l] of families.entries()) if ((l.from === from && l.to === to) || (l.from === to && l.to === from)) { const r = traces.get(`link:${l.key ?? i}`); if (r && !r.blocked && !r.pending && r.points.length >= 2) return l.from === from ? r.points : [...r.points].reverse() }
    return undefined
  }
  // P1 W3 (358, the founder's 4 Dec capture: this memo was 10.7 s of 30 s): only pairs whose two units can show in the
  // routed area (the view plus one view per side, `nextRouteView`) are routed, as link wires are since 580. A pair wholly
  // outside it is drawn as nothing, neither a line nor an edge marker (`unrouted`, PacketLayer); the render that brings
  // it into the routed area routes it, and its packet carries on from the time it had reached.
  const farPairs = new Set<string>()
  const packetRequests: TraceRequest[] = packetPairs.flatMap(pair => {
    const [from, to] = pair.split('\u0000')
    if (drawnPacketRoute(from, to)) return []
    const a = unitBox(from), b = unitBox(to)
    if (!(a && b && !(a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom))) return []
    if (!wireInView(a, b, routeView.current)) { farPairs.add(pair); return [] }
    return [{ key: `packet:${pair}`, from: a, to: b, obstacles, priority: TRACE_ACTIVE }]
  })
  const packetRoutes = useMemo(() => routeTraces(packetRequests, view.zoom, marker), [wireCorners, fallbackVersion, packetPairs.join('|'), obstacles, view.zoom, lodView.renderStop, lodView.renderZoom, routeView.current]) // eslint-disable-line react-hooks/exhaustive-deps
  /** The routed polyline between two units, either direction: the drawn trace if there is one, else one routed here. */
  const traceOf = (from: string, to: string) => {
    const drawn = drawnPacketRoute(from, to); if (drawn) return drawn
    const forward = packetRoutes.get(`packet:${from}\u0000${to}`); if (forward && !forward.blocked && !forward.pending && forward.points.length >= 2) return forward.points
    const back = packetRoutes.get(`packet:${to}\u0000${from}`); if (back && !back.blocked && !back.pending && back.points.length >= 2) return [...back.points].reverse()
    return undefined
  }
  /** 385: the painted path of that route (rounded corners, bridges), for the packet's lit trace and glow. */
  const tracePathOf = (from: string, to: string) => {
    for (const [i, l] of families.entries()) if ((l.from === from && l.to === to) || (l.from === to && l.to === from)) { const r = traces.get(`link:${l.key ?? i}`); if (r && !r.blocked && !r.pending && r.points.length >= 2) return r.d }
    const r = [packetRoutes.get(`packet:${from}\u0000${to}`), packetRoutes.get(`packet:${to}\u0000${from}`)].find(t => t && !t.blocked && !t.pending && t.points.length >= 2)
    return r?.d
  }
  // Heartbeat: one pulse per output burst (≤ 2 Hz) on working cards; stalled = amber ring, no pulse.
  const beats = useRef(new Map<string, { token: number | null; beatAt: number | null }>())
  const beatOf = (n: HomeMapNode): number | undefined => {
    const observed = n.agent?.activity?.latest?.observedAt ?? (n.agent?.activity?.latest?.timestamp ? Date.parse(n.agent.activity.latest.timestamp) : null)
    const prev = beats.current.get(n.id) ?? { token: null, beatAt: null }
    const next = heartbeat(prev.token, observed, prev.beatAt, now); beats.current.set(n.id, next)
    return next.beatAt ?? undefined
  }
  const leadPanes=new Set(model.nodes.filter(n=>n.leadership&&n.agent?.paneId).map(n=>n.agent!.paneId!))
  // 228: agents' panes by group key, in agent order — built once, not an agents scan per group per call (O(groups × agents)).
  const panesByGroup=useMemo(()=>{const m=new Map<string,string[]>();for(const a of agents)if(a.paneId){const k=`${a.projectId??a.projectName??'Unassigned'}::${a.group?.trim()||'Ungrouped'}`;const l=m.get(k);if(l)l.push(a.paneId);else m.set(k,[a.paneId])}return m},[agents])
  const groupBadgeItems=(groupKey:string,leadership:boolean|undefined,projectKey:string|undefined)=>{
    const panes=leadership?[...leadPanes].filter(p=>model.nodes.some(n=>n.agent?.paneId===p&&n.projectKey===projectKey)):(panesByGroup.get(groupKey)??[]).filter(p=>!leadPanes.has(p))
    return{human:unionOf(panes.map(p=>humanByKey.get(paneKey(p)))),waits:unionOf(panes.map(p=>waitsByKey.get(paneKey(p))))}
  }
  // Screen-constant against the camera AND the owner's own scaling (hr-lod's Mid card scale and the compression squeeze): the badge sits inside those <g>s.
  const humanBadge=(node:HomeMapNode,x:number,y:number,ownerScale=1,screen=1/(view.zoom*ownerScale),height?:number,cardK?:number,gap?:number)=>{const {human,waits}=nodeBadgeItems(node);return (human.length>0||waits.length>0)&&<SvgDependencyBadges x={x} y={y} screen={screen} height={height} cardK={cardK} gap={gap} now={now} scope={node.title} human={human} waits={waits} {...liveBadge} onOpenAll={()=>live.current.openNodeWork(node)}/>}
  // World-px width the badge slot covers on a card, so the title stops short of it (never under a badge).
  const surfacesSlot=(node:HomeMapNode)=>{const paneId=node.agent?.paneId??node.node?.paneId;return paneId?surfacesSlotPx(surfaceCounts.total[paneId]??0,surfaceCounts.unseen[paneId]??0):0}
  // The name gives way to the top-right slots: the dependency badges and, r5, the surfaces glyph inside the corner before them.
  /** The slots in SCREEN px; the card's CSS divides by --tile-screen (map zoom × owner scale), so the
   *  style string on every card is the same at every zoom and a zoom tick rewrites no card (map-perf). */
  // 316: the surfaces glyph as PAINTED (count, glyph and ring), so a row keeps CARD_GAP clear of it.
  const surfacesW=(node:HomeMapNode,cardK?:number)=>{const paneId=node.agent?.paneId??node.node?.paneId;return paneId?(cardK?surfacesCardPx:surfacesPaintedPx)(surfaceCounts.total[paneId]??0,surfaceCounts.unseen[paneId]??0,cardK):0}
  const badgeReserve=(node:HomeMapNode)=>{const {human,waits}=nodeBadgeItems(node);const w=badgeSlotWidth(human.length,waits.length);const s=surfacesSlot(node);return (w||0)+(s?s+4:0)}
  // Surfaces glyph (agent surfaces lane): a card's top-right corner, before the dependency badges; click opens the card's pop-out anchored to it.
  const openSurfacesPane=useOpenSurfacesPane()
  // §11a R1: screen-constant like the dependency badges (its 12 px glyph never drops under the icon floor).
  // card-icons r5 (GAPS 18): the surfaces glyph is drawn ON its owner — (x, y) is the slot's right edge at its vertical
  // centre in world units; `screen` scales the slot to screen px. Never a tile hanging off a chip.
  const surfacesBadge=(node:HomeMapNode,x:number,y:number,screen=1,cardK?:number)=>{const paneId=node.agent?.paneId??node.node?.paneId;if(!paneId)return null;const total=surfaceCounts.total[paneId]??0;return total>0&&<g transform={`translate(${x} ${y}) scale(${screen})`}><SurfacesBadge x={0} y={0} cardK={cardK} total={total} unseen={surfaceCounts.unseen[paneId]??0} open={openSurfacesPane===paneId} onClick={(rect,el)=>{const card=el.closest('[data-home-agent]')?.getBoundingClientRect()??null;const r=(q:DOMRect|null)=>q?{x:q.left,y:q.top,width:q.width,height:q.height}:null;openSurfaces({paneId,anchor:r(rect),avoid:r(card),opener:el})}}/></g>}
  // Open work on the card; waits-on-you lives in the corner badge, so it isn't repeated here.
  const workBadge=(node:HomeMapNode)=>{const rows=rowsForNode(node),open=rows.filter(r=>r.group!=='Needs you').length;return open>0&&<button className="home-work-badge" data-home-control aria-label={`Open ${open} in Work`} onPointerDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();live.current.openNodeWork(node)}}><IconCount icon="running" n={open} label={`${open} open in Work`}/></button>}
  const workNode=(row:WorkRow)=>{
    let found=model.nodes.find(n=>row.owner?.paneId&&(n.agent?.paneId===row.owner.paneId||n.node?.paneId===row.owner.paneId))
    let run=runs.find(r=>r.runId===row.runId),seen=new Set<string>()
    while(!found&&run&&!seen.has(run.runId)&&seen.size<32){seen.add(run.runId);found=model.nodes.find(n=>n.runBadges?.some(b=>b.runId===run!.runId));run=runs.find(r=>r.runId===run!.parentRunId)}
    if(!found){const agent=agents.find(a=>a.paneId===row.owner?.paneId);found=model.nodes.find(n=>n.kind==='group'&&agent&&n.group?.key===`${agent.projectId??agent.projectName??'Unassigned'}::${agent.group?.trim()||'Ungrouped'}`)}
    return found
  }
  const selectWork=(row:WorkRow)=>{const node=workNode(row);selectLink(undefined);if(node)select(node.id);if(row.owner?.paneId)inspect.current?.(row.owner)}
  const workProject=(row:WorkRow)=>projectRegions.find(p=>p.projectKey===(row.projectId??row.owner?.projectId))
  const showWork=(row:WorkRow)=>{const node=workNode(row),project=workProject(row);if(!node&&!project)return;const box=node?contentBox(node):project!;if(!node&&project&&!expandedProjects.includes(project.projectKey))setExpandedProjects([...expandedProjects,project.projectKey]);const next=centreOn(box,size,currentView.current.zoom,chromeInsets);setCamera(next);layout.viewport(next)}
  const showIdle=(group:{projectKey?:string;key:string})=>{const node=model.nodes.find(n=>n.kind==='agent'&&!n.leadership&&n.projectKey===group.projectKey&&`${n.projectKey}::${n.agent?.group?.trim()||'Ungrouped'}`===group.key&&n.agent?.state==='idle');if(!node)return;const next=centreOn(contentBox(node),size,currentView.current.zoom,chromeInsets);setCamera(next);layout.viewport(next)}
  // 707 C: one control per group for its hidden members. Slotted groups keep the overflow chip (its count is the union: the
  // members the slot holds back are the same ones "Show N idle" counted); a group with nothing slotted gets this chip.
  const drawnPanes = useMemo(() => new Set(heldModel.nodes.flatMap(n => n.kind === 'agent' && n.agent?.paneId ? [n.agent.paneId] : [])), [heldModel])
  // 707 D: a member belongs to the group the MODEL put it in (its overflow owner), not the sidebar group: a pair that rides in Leads
  // is Leads' to list, never also Backend's.
  const ownerOf = (a: HomeAgent) => { const at = heldModel.cappedIn?.[`node:${JSON.stringify(['pane', a.paneId])}`]; return at ? at.replace(/::@(listed|unplaced)$/, '') : asleepGroupKey(a) }
  const hiddenOf = (groupKey: string) => placedAgents.filter(a => !a.pending && ownerOf(a) === groupKey && !(a.paneId && drawnPanes.has(a.paneId)))
  const hiddenChip = (g: { key: string; title: string; hiddenActivity?: { total: number; needs?: number } }) => { const n = hiddenOf(g.key).length, needs = hiddenOf(g.key).filter(a => heldModel.needing?.includes(a.paneId!)).length, listKey = `${g.key}::@hidden`
    return <button type="button" className="home-slot-more home-slot-more-inline home-slot-always" data-hidden-chip={g.key} data-needs={needs > 0 || undefined} data-home-control data-home-toggle aria-haspopup="dialog" aria-expanded={moreDrawer?.group === listKey} aria-label={SLOT_COPY.moreAria(n, g.title, needs)} title={SLOT_COPY.hiddenTitle(n, g.title)} onPointerDown={e => e.stopPropagation()}
      onClick={e => { e.stopPropagation(); const anchor = e.currentTarget; setMoreDrawer(d => d?.group === listKey ? null : { group: listKey, title: g.title, anchor }) }}>{chipCount(SLOT_COPY.more(n, needs))}</button> }
  // The members a "+N more" list holds: the group's hidden roster (the chip's own source), or what the slot capped here.
  const moreListOf = (listKey: string) => listKey.endsWith('::@hidden') ? hiddenOf(listKey.slice(0, -'::@hidden'.length)) : cappedAgents.filter(a => heldModel.cappedIn?.[`node:${JSON.stringify(['pane', a.paneId])}`] === listKey)
  // 707 C r2: "Show all on map" centres the first listed member: its card when one is drawn, else its group's box (a fixed box
  // has no cell for it; the list stays the way to it).
  const showAllHeld = (listKey: string, firstPane?: string, via?: string) => {
    const node = firstPane ? model.nodes.find(n => n.agent?.paneId === firstPane) : undefined
    // The member's card when it is drawn; else the box that holds its list: its group's, the project's for an unplaced member,
    // or the project's reserved cell for a row of the reserve strip. Never a box made for a slotless group.
    const base = listKey.replace(/::@(listed|hidden|unplaced)$/, ''), project = base.split('::')[0]
    const keys = via ? [headerLayoutKey('group', via)] : listKey.endsWith('::@unplaced') ? [headerLayoutKey('project', base)] : [headerLayoutKey('group', base), headerLayoutKey('group', `${project}::@reserve`), headerLayoutKey('project', project)]
    const box = node ? contentBox(node) : keys.map(k => containerAt.get(k) ?? savedByKey.get(k)).find(Boolean)
    if (!box) return
    const next = centreOn(box, size, currentView.current.zoom, chromeInsets); setCamera(next); layout.viewport(next)
  }
  // 707 C r2: a loose slot's "+N more" lives in the header too (it was the last cell): one control, its list = the capped members.
  const listChip = (g: { key: string; title: string; leadership?: boolean }, o: { n: number; needs: number; found?: number }) =>
    <button type="button" className="home-slot-more home-slot-more-inline home-slot-always" data-slot-more={g.key} data-needs={o.needs > 0 || undefined} data-found={o.found || undefined} data-home-control data-home-toggle aria-label={SLOT_COPY.moreAria(o.n, g.title, o.needs)} title={SLOT_COPY.moreTitle(o.n, g.title)} aria-haspopup="dialog" aria-expanded={moreDrawer?.group === g.key} onPointerDown={e => e.stopPropagation()}
      onClick={e => { e.stopPropagation(); const anchor = e.currentTarget; setMoreDrawer(d => d?.group === g.key ? null : { group: g.key, title: g.leadership ? 'Leads' : g.title, anchor }) }}>{chipCount(FIND_COPY.withFound(SLOT_COPY.more(o.n, o.needs), o.found))}</button>
  const startAgent=(projectId:string)=>{useHome.getState().hide();window.dispatchEvent(new CustomEvent('workspace-navigate',{detail:{domainId:projectId}}));requestAgentSpawn(overviewSpawnRequest(projectId))}
  const detailBody=useId()
  const showActivity=(agent:InteractionAgent|undefined)=>{if(!agent?.paneId)return;setActivityPane(agent.paneId);showRecords('activity');setDetailsOpen(true);if(!detailSlot){messageDockRequest.current=agent.paneId;inspect.current?.(agent)}}
  // §17: the three primary actions, then the rest (Open terminal, the account, the context). 317 r2: both open from the
  // selected card's "···" pill as a panel over the card, so selecting or opening never moves a row (`.home-card-actions`).
  const missingCli = active?.agent?.availability === 'antigravity-missing' ? AGENT_CLIS.antigravity : active?.agent?.availability === 'claude-missing' ? AGENT_CLIS.claude : active?.agent?.availability === 'codex-missing' ? AGENT_CLIS.codex : null
  const primaryActions = active && active.kind !== 'group' && <>
      {missingCli&&<button className="home-inline-action" onClick={()=>void window.workspace.openExternalUrl(missingCli.installUrl)}>Install {missingCli.name}</button>}
      {(active.agent?.paneId||active.node?.paneId)&&<button className="home-inline-action" onClick={()=>showActivity(active.agent??{paneId:active.node!.paneId,sessionId:active.node!.liveSessionId??'',title:active.title})}>Activity</button>}
      {handoff&&<button className="home-inline-action" onClick={()=>inspectMessage(handoff)}>View messages</button>}
      <button className="home-inline-action" aria-pressed={pinned.includes(active.agent?.paneId??active.id)} onClick={()=>setPinned(toggle(pinned,active.agent?.paneId??active.id))}>{pinned.includes(active.agent?.paneId??active.id)?'Stop keeping visible':'Keep visible'}</button>
  </>
  const secondaryActions = active && active.kind !== 'group' && <>
      {(active.agent?.paneId||active.node?.paneId)&&<button className="home-inline-action" onClick={()=>onAgent(active.agent??{paneId:active.node!.paneId,sessionId:active.node!.liveSessionId??'',title:active.title})}>Open terminal</button>}
      {FEATURES.accounts&&active.agent?.accountLabel&&((why)=><span className="home-inline-account" role="img" aria-label={`Account ${active.agent.accountLabel}${active.agent.accountMovedAt?`, moved here ${new Date(active.agent.accountMovedAt).toLocaleString()}`:''}${why?`. ${why}`:''}`} title={`${active.agent.accountMovedAt?`Account ${active.agent.accountLabel} · moved here ${new Date(active.agent.accountMovedAt).toLocaleString()}`:`Account ${active.agent.accountLabel}`}${why?`\n${why}`:''}`}><AccountIcon size="xs" aria-hidden/><span>{active.agent.accountLabel}</span></span>)(placementLine(active.agent.accountPlacement))}
      {active.agent?.context&&<ContextChip c={active.agent.context} inline/>}
      {active.agent?.cwd&&<GitChip path={active.agent.cwd} variant="agent" worktreeOnly/>}
  </>
  // Relationship paths (traffic, waiting flow, links) are the lowest hit layer: drawn first, under edge bands, headers and cards.
  // Port marks (founder, 21 Sep, `port-marks-stacked.png`). WAS: one glyph per LINK, at that link's own attach point,
  // with the disc CENTRED on the card's border — a card with five open links grew a column of five near-identical
  // hazard triangles, each half outside the card, none on the grid the traces use.
  // NOW: the links that merely lack a reply roll up to ONE mark per (card, edge) which expands on hover to the links
  // themselves (`port-marks.ts` owns every rule; `PortMarks` draws it). A mark stays ON a line only when that line is
  // the one being WAITED on — the hourglass below, which is the case the card's badge cannot stand in for.
  const portLinks: PortLink[] = families.flatMap((l, i) => {
    if (!(l.unresolved || l.waiting)) return []
    const a = nodeById.get(l.from); const route = traces.get(`link:${l.key ?? i}`)
    if (!a || !route || route.pending || route.points.length < 2 || !route.d) return []
    const b = nodeById.get(l.to)
    return [{ key: l.key ?? String(i), ownerId: a.id, peerId: b?.id, at: route.points[0], unresolved: l.unresolved ?? 0, waiting: !!l.waiting,
      title: `${l.unresolved ?? 0} request${l.unresolved === 1 ? '' : 's'} without a recorded reply${b ? ` · ${a.title} — ${b.title}` : ''}` }]
  })
  const portBoxOf = (id: string) => { const n = nodeById.get(id); return n ? edgeBox(n) : undefined }
  const edgeMarks = rollUpEdgeMarks(portLinks, portBoxOf)
  // 273: how much each card text span grows at this zoom to stay readable (card-zoom.ts); 1 at and above 100 %.
  const textK = cardTextScales(view.zoom)
  // 281 (ALIGN-BRIEF #1/#2/#3): a port is centred ON the border (`markCentre`), so at most half a mark (≤ 6.6 px) lies inside
  // the card — inside the content inset (10). It reserves no band: before 281 a port pushed one card's content 7.1 px in
  // (x 17.1 vs 10 in the same column) and shrank its interior until the status row fell to a bare dot.
  const portInsetsFor = (_id: string) => cardEdgeInsets([], 0)
  // The waited-on lines keep their own mark on their own line: their port, snapped to the same grid and inset so the
  // glyph never overhangs, so a hourglass and a roll-up on one edge still agree about where a port is.
  const waitPortAt = (key: string) => {
    const link = portLinks.find(l => l.key === key && l.waiting); if (!link) return undefined
    const box = portBoxOf(link.ownerId); if (!box) return undefined
    const { size, show } = portMarkPx((box.right - box.left) * view.zoom, (box.bottom - box.top) * view.zoom)
    if (show === 'none') return undefined
    const side = sideOf(box, link.at)
    return { ...markOnLine(box, side, view.zoom, link.at, size), size }
  }
  const relationshipLayer = <g className="home-map-traces" data-trace-hover={hoveredTrace ? 'true' : undefined} data-trace-select={selected || selectedLink ? 'true' : undefined} data-trace-far={far ? 'true' : undefined} style={{ ['--trace-pick' as string]: `url(#${marker}-pick)`, ['--trace-hover' as string]: `url(#${marker}-hover)` } as React.CSSProperties}>
        <defs>{traceFilter(`${marker}-pick`, 1, TRACE_GLOW)}{traceFilter(`${marker}-hover`, .5, TRACE_GLOW / 2)}</defs>
        {!selected && traffic.map(pair => {
          const a = trafficRegions.find(r => r.key === pair.from), b = trafficRegions.find(r => r.key === pair.to)
          if (!a || !b) return null
          const intensity = messageRate(pair.links, messageWindowMs, now, receipts)
          const route = traces.get(`traffic:${pair.key}`)
          if (!route || route.pending) return null
          if (route.blocked) return <g key={pair.key} className="home-map-trace" {...traceProps(`traffic:${pair.key}`)}><TraceStub trace={route} zoom={view.zoom} label="Recorded project traffic" onOpen={() => showRecords('traffic')} /></g>
          return <g key={pair.key} data-home-control data-project-traffic className="home-map-trace" {...traceProps(`traffic:${pair.key}`, !!selectedLink && pair.links.some(l => l.key === selectedLink))} role="button" tabIndex={0} aria-label={`${intensity.count} recorded cross-project messages · ${pair.unresolved} open`} onClick={() => showRecords('traffic')} onKeyDown={e => { if (e.key === 'Enter') showRecords('traffic') }}>
            <path className="home-map-hit" d={route.d} fill="none" /><path className="home-map-link home-relationship-base" d={route.d} fill="none" strokeDasharray="4 5" style={{opacity:steadyOpacity(intensity.opacity),strokeWidth:wireWidth(1)}}/>{/* 385 r3: the fade with AGE is on this group, which has no transition; the path's own opacity is the selection dim only, so its 600 ms transition (index.css) runs for a selection and never for time passing. */}<g className="home-map-aged" style={{opacity:steadyOpacity(intensity.opacity)}}><path className="home-map-link home-relationship-traffic" vectorEffect="non-scaling-stroke" data-kind="message" data-open={pair.unresolved > 0} style={{strokeWidth:wireWidth(intensity.width), opacity:selectedLink && !pair.links.some(l => l.key === selectedLink) ? .25 : 1}} d={route.d} fill="none" strokeDasharray="4 5" markerStart={pair.links.some(l=>model.nodes.find(n=>n.id===l.from)?.projectKey===pair.to)?`url(#${marker}-traffic)`:undefined} markerEnd={pair.links.some(l=>model.nodes.find(n=>n.id===l.from)?.projectKey===pair.from)?`url(#${marker}-traffic)`:undefined} /></g>
            <title>Recorded project traffic · {intensity.label} · {pair.unresolved} open</title>
          </g>
        })}
        {flow.edges.map((edge, i) => {
          const a = nodeById.get(edge.from), b = nodeById.get(edge.to)
          if (!a || !b || !drawnFlow(edge, a, b)) return null
          const route = traces.get(`flow:${i}`)
          if (route?.pending) return null
          if (route?.blocked) return <g key={`flow:${i}`} className="home-map-trace" {...traceProps(`flow:${i}`, true)}><TraceStub trace={route} zoom={view.zoom} label={`${a.title} → ${b.title}`} onOpen={() => selectNode(b)} /></g>
          return route && <g key={`flow:${i}`} className="home-map-trace" {...traceProps(`flow:${i}`, true)}><path className="home-map-hit" d={route.d} fill="none" /><path className="home-flow-link" data-wait-flow={edge.depth} d={route.d} markerEnd={`url(#${marker})`}><title>Open ownership or delegation</title></path></g>
        })}
        {families.map((l, i) => {
          const a = nodeById.get(l.from), b = nodeById.get(l.to)
          if (!a || !b || !drawnFamily(l, a, b)) return null
          const structural = ['dependency', 'verification', 'contains', 'spawned'].includes(l.kind)
          const route = traces.get(`link:${l.key ?? i}`)
          if (!route || route.pending) return null
          if (route.blocked) return <g key={l.key ?? i} className="home-map-trace" {...traceProps(`link:${l.key ?? i}`, l.key === selectedLink || selected === a.id || selected === b.id)}><TraceStub trace={route} zoom={view.zoom} label={`${a.title} → ${b.title}`} onOpen={() => { select(undefined); layout.clearSelection(); selectLink(l.key); setDetailsOpen(false) }} /></g>
          const { d } = route
          // 435 S6: PASS / FAIL · r<n> on the worker ↔ reviewer line only, mid-route, while that verdict stands.
          const verdict = laneVerdictFor(a.agent?.paneId, b.agent?.paneId, lanes)
          const verdictMark = verdict && <VerdictMark verdict={verdict} at={pointAlongRoute(route.points, .5)} zoom={view.zoom} />
          const relationshipLabel = relationshipKind(l)
          const isSelected = (l.key && l.key === selectedLink) || selected === a.id || selected === b.id || flow.edges.some(e=>(e.from===l.from&&e.to===l.to)||(e.to===l.from&&e.from===l.to))
          const direction=l.from===selected?'outgoing':l.to===selected?'incoming':undefined
          // r2: selection never recolours a trace or sets its opacity here — traces.css dims the others to 40 %.
          const structureStyle={} as React.CSSProperties; void direction
          const intensity = l.traffic?.length ? messageRate([l], messageWindowMs, now, receipts) : undefined
          if (intensity) {
            const directions=relationshipDirections(l), planned=!!l.planned?.length
            const selectedFamily=isSelected
            const trafficDirection = selected===l.from ? directions.forward&&directions.reverse?'both':directions.forward?'outgoing':'incoming' : selected===l.to ? directions.forward&&directions.reverse?'both':directions.forward?'incoming':'outgoing' : undefined
            const arrow = (destination:string,source:string) => `${marker}-traffic${destination===selected?'-incoming':source===selected?'-outgoing':''}`
            const dim=1
            const badge=pointAlongRoute(route.points,.7)
            // The ⚠ / hourglass belongs to the agent that waits (152 §11a): at the owner's end of the route, not mid-route where
            // an outside route can drop it at the canvas edge far from any card.
            // Only a WAITED-ON line keeps a mark on the line; everything else rolls up into its card's edge mark.
            const waitPort=l.waiting?waitPortAt(l.key ?? String(i)):undefined
            const description=`${relationshipLabel} · ${intensity.label} · ${a.title} → ${b.title}: ${directions.forward}; ${b.title} → ${a.title}: ${directions.reverse}${l.waiting?' · coordinator waiting on this active run':''}${l.unresolved?` · ${l.unresolved} open`:''}`
            return <g key={l.key} data-home-control className="home-map-message home-relationship home-map-trace" {...traceProps(`link:${l.key ?? i}`, !!isSelected)} data-base={planned?'planned':l.emerging?'emerging':'recorded'} role="button" tabIndex={0} aria-label={`${a.title} — ${b.title} · ${relationshipLabel} · ${intensity.count} messages`}
              onClick={()=>{appliedSelection.current=selectionRequest;setCamera(currentView.current);select(undefined);layout.clearSelection();selectLink(l.key);setDetailsOpen(false)}} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();appliedSelection.current=selectionRequest;select(undefined);layout.clearSelection();selectLink(l.key);setDetailsOpen(false)}}}>
              <path d={d} className="home-map-hit" fill="none"/>
              <path d={d} className="home-map-link home-relationship-base" vectorEffect="non-scaling-stroke" data-kind={planned?l.kind:'emerging'} data-direction={selected===l.from?'outgoing':selected===l.to?'incoming':undefined} data-selected={selectedFamily} fill="none" strokeDasharray={planned?undefined:'4 5'} style={{...structureStyle,opacity:(planned ? .65 : steadyOpacity(intensity.opacity))*dim,strokeWidth:wireWidth(1),strokeDasharray:planned?'none':'4 5'}} markerEnd={planned?linkHead(l.kind):undefined}/>
              {/* 385 r3: age on the group (no transition), the path's opacity constant: see the traffic wire above. */}
              <g className="home-map-aged" style={{opacity:steadyOpacity(intensity.opacity)}}><path d={d} className="home-map-link home-relationship-traffic" vectorEffect="non-scaling-stroke" data-kind="message" data-open={!!l.unresolved} data-direction={trafficDirection} data-selected={selectedFamily} fill="none" strokeDasharray={planned?undefined:'4 5'} style={{strokeWidth:wireWidth(intensity.width),opacity:dim}} markerStart={directions.reverse?`url(#${arrow(l.from,l.to)})`:undefined} markerEnd={directions.forward?`url(#${arrow(l.to,l.from)})`:undefined}/></g>
              {/* One mark per card EDGE now lives in the PortMarks layer. What stays ON the line is the hourglass, and
                  only while this line is the one being waited on — sized and inset by the same port rules. */}
              {l.waiting&&waitPort&&<g className="home-map-wait-badge" data-port-glyph data-waiting-line={l.key ?? String(i)} transform={`translate(${waitPort.x},${waitPort.y}) scale(${waitPort.size/18/view.zoom})`}>
                <g role="img" aria-label={`waiting on this run${l.unresolved?` · ${l.unresolved} without a recorded reply`:''}`}><circle r={9}/><path d="M-4,-5 H4 L0,0 L4,5 H-4 L0,0Z"/><title>{`Waiting on this run${l.unresolved?` · ${l.unresolved} request${l.unresolved===1?'':'s'} without a recorded reply`:''}`}</title></g>
              </g>}
              {!l.unresolved&&!l.waiting&&<LinkStateIcon state="delivered" x={badge.x} y={badge.y} title={`${intensity.count} message${intensity.count===1?'':'s'} delivered`}/>}
              {verdictMark}
              <title>{description}</title>
            </g>
          }
          if (l.kind === 'manages') {
            // The badge follows the same obstacle-routed polyline as its link.
            const nested = b.kind === 'run' && b.parentCard && (b.parentCard === a.id || a.run?.runId === b.run?.parentRunId)
            const badge = pointAlongRoute(route.points, .35)
            return <g key={i} className="home-map-manages home-map-trace" {...traceProps(`link:${l.key ?? i}`, !!isSelected)} data-waiting={!!l.waiting}>
            <path className="home-map-hit" d={d} fill="none" />
            <path className="home-map-link" data-kind="manages" style={{...structureStyle,strokeDasharray:'none'}} data-direction={l.from === selected ? 'outgoing' : l.to === selected ? 'incoming' : undefined} data-nested={!!nested} data-waiting={!!l.waiting} data-selected={isSelected} d={d} fill="none" markerEnd={`url(#${marker})`} />
            {l.waiting && <g className="home-map-wait-badge" transform={`translate(${badge.x},${badge.y})`}><circle r={9} /><path d="M-4,-5 H4 L0,0 L4,5 H-4 L0,0Z" /></g>}
            <title>{a.title} → {b.title} · {relationshipLabel} · {l.waiting ? 'coordinator waiting on this active run' : 'recorded provenance'}</title>
          </g>
          }
          return <g key={i} className="home-map-trace" {...traceProps(`link:${l.key ?? i}`, !!isSelected)}><path className="home-map-hit" d={d} fill="none" /><path className="home-map-link" data-kind={l.kind} data-moving={structural && b.work === 'working'} data-selected={isSelected} data-direction={l.from === selected ? 'outgoing' : l.to === selected ? 'incoming' : undefined}
            style={structureStyle} d={d} fill="none" markerEnd={linkHead(l.kind)} strokeDasharray={undefined}><title>{a.title} → {b.title} · {kindLabel(l.kind)}</title></path>{verdictMark}</g>
        })}
        <HoverWires intent={hoverIntent} requests={hoverWireRequests} zoom={view.zoom} scope={marker} />
  </g>
  // 385: the glow of every LIVE wire that is drawn as a line, under the wires. Keyed by trace, so a wire that stays live
  // keeps its element (its fade-in runs once) and one that stops being live just leaves.
  // While something is picked or hovered, a glow steps back with its wire (traces.css dims the unrelated wires to 40 %).
  const glowDims = !!(hoveredTrace || selected || selectedLink)
  const glowPicked = new Set<string>(glowDims ? families.flatMap((l, i) => (!!l.key && l.key === selectedLink) || l.from === selected || l.to === selected ? [`link:${l.key ?? i}`] : []) : [])
  // r6 (the agent on r5): ONE PacketLayer at ONE place in the React tree, whatever the wire style. It renders into a host
  // group that belongs to this map for its whole life; only that DOM node is moved between the slot beneath the cards
  // (Curved) and the slot above them (routed; cockpit addendum 1). Rendering the layer at two places remounted it on a
  // style switch: its runs, timers and the "was still, never replays" set were lost and frozen hand-offs ran again.
  const packetLayer = packetHost && createPortal(<PacketLayer events={packets} traceOf={traceOf} unrouted={(from, to) => farPairs.has(`${from}\u0000${to}`)} pathOf={tracePathOf} boxOf={unitBox} nameOf={unitName} providerOf={unitProvider} viewport={worldViewport} zoom={view.zoom} reducedMotion={reducedMotion} motion={mapMotion} paused={visible === false} onDone={dropPackets} />, packetHost)
  // 553 cut 2: a wire's glow fades in only when it lights after being dark ≥ 60 s (or is first seen lit); a wire that
  // flaps with its recipient's work lights without the fade.
  const glowStart = new Map<string, boolean>(traceRequests.map(r => [r.key, glowStarts.observe(r.key, liveTraces.has(r.key) ? 'on' : 'off', motionNow).start]))
  glowStarts.retain(new Set(glowStart.keys()))
  const glowLayer = <g className="home-map-glows" aria-hidden data-trace-far={far ? 'true' : undefined}>
    {[...liveTraces].map(key => { const t = traces.get(key); return t && !t.blocked && !t.pending && t.d
      ? <g key={t.key} data-glow={t.key} data-glow-start={glowStart.get(t.key) ? '' : undefined} data-dim={glowDims && t.key !== hoveredTrace && !t.key.startsWith('flow:') && !glowPicked.has(t.key) ? 'true' : undefined}><path className="home-map-glow" data-ring="outer" d={t.d} /><path className="home-map-glow" data-ring="inner" d={t.d} /></g> : null })}
  </g>
  // 228: what a cached card's handlers call — always this render's closures (card-cache.ts: a cached card keeps its handlers).
  // 270 (founder, 1 Oct): no Wake button — a plain click or Enter on an asleep card wakes it, and the same click opens it in
  // the dock. Modifier clicks and the click that ends a drag never reach the card (useHomeLayout captureClick). A pane
  // suspended until shown has no archive to undo: opening it in the dock is what starts it.
  // 308: a held card (restore-queued, budget-held, suspended until shown) selected or opened is a human reveal too.
  const wakeOnOpen = (n: HomeMapNode) => { const a = n.agent; if (a?.asleep && a.tabId && a.paneId) void wakeAsleepAgent(a.tabId, a.paneId, a.displayName || n.title); else if (a?.paneId && holdsForReveal(a)) void revealHeldAgent(a.paneId) }
  // 323 (founder, 4 Oct: clicking the BirdBite lead card never switched to its terminal): a click selects and previews in
  // the dock; a DOUBLE-click switches to the agent's own terminal (the inspector's Open terminal), camera untouched. Its
  // two clicks have already woken an asleep card or revealed a held one (wakeOnOpen, one call per pane in flight).
  const openCard = (n: HomeMapNode) => { if (n.agent?.paneId) onAgent(n.agent); else if (n.node?.paneId) onAgent({ paneId: n.node.paneId, sessionId: n.node.liveSessionId ?? '', title: n.title }) }
  const live = useRef({ selectNode, wakeOnOpen, openCard, onAgent, openNodeWork, orderedWork, selectWork, openLeadTasks, runs, onRun, badgeHandlers, showPane, openTasksFor })
  live.current = { selectNode, wakeOnOpen, openCard, onAgent, openNodeWork, orderedWork, selectWork, openLeadTasks, runs, onRun, badgeHandlers, showPane, openTasksFor }
  /** A card's badge handlers, stable, through `live`. */
  const liveBadge = useMemo(() => ({ onHumanAction: (i: HumanAction) => live.current.badgeHandlers.onHumanAction(i), onOpenHuman: (i: HumanAction) => live.current.badgeHandlers.onOpenHuman(i), onGoToAgent: (i: HumanAction) => live.current.badgeHandlers.onGoToAgent(i), onWake: (i: HumanAction) => live.current.badgeHandlers.onWake(i),
    metaOf: (i: HumanAction) => live.current.badgeHandlers.metaOf(i), judgeOf: (i: HumanAction) => live.current.badgeHandlers.judgeOf(i), onAgentWait: (w: AgentWait) => live.current.badgeHandlers.onAgentWait(w) }), [])
  const cull = measured ? cullBox(view, size, model.nodes.length) : undefined
  cameraPaint.current = () => {
    const v = currentView.current
    const svg = surface.current?.querySelector<SVGSVGElement>('svg[aria-label="Workspace activity map"]')
    if (!svg) return
    svg.setAttribute('viewBox', `${v.x} ${v.y} ${size.width / v.zoom} ${size.height / v.zoom}`)
    svg.style.setProperty('--map-zoom', String(v.zoom))
    svg.style.setProperty('--home-pill-scale', String(headerPillScale(v.zoom)))
    minimapPaint.current?.(v); motionUpdate.current?.()
    const w = size.width / v.zoom, h = size.height / v.zoom
    for (const veil of svg.querySelectorAll('.home-spotlight mask, .home-spotlight mask > rect:first-child, .home-spotlight-veil')) {
      for (const [key, value] of Object.entries({ x: v.x - w / 2, y: v.y - h / 2, width: 2 * w, height: 2 * h })) veil.setAttribute(key, String(value))
    }
    const viewport = { left: v.x, top: v.y, right: v.x + size.width / v.zoom, bottom: v.y + size.height / v.zoom }
    // Refill before any previously culled card or wire can enter the visible area.
    const outside = (box: Rect) => viewport.left < box.left || viewport.top < box.top || viewport.right > box.right || viewport.bottom > box.bottom
    if (cameraMoving.current && ((cull && outside({ left: cull.left + CARD_REACH.x, top: cull.top + CARD_REACH.y, right: cull.right - CARD_REACH.x, bottom: cull.bottom - CARD_REACH.y })) || (routeView.current && outside(routeView.current)))) {
      applied.current = v; setCameraState(v)
    }
  }
  const visibilityReport = useRef<ReturnType<typeof cardVisibilityReporter> | undefined>(undefined)
  useEffect(() => {
    if (!FEATURES.founderTools || !measured || visible === false || readiness !== 'live' || overview || layout.grabbing) return
    // Observe after layout effects/entry animations settle; never repair, select or move anything. A new frame cancels
    // the check during manipulation. Only on-camera expected cards pay for a DOM visibility measurement.
    const timer = setTimeout(() => {
      const root = surface.current
      if (!root || !root.getClientRects().length || document.visibilityState === 'hidden') return
      const surfaceRect = root.getBoundingClientRect()
      const elements = new Map([...root.querySelectorAll('[data-home-agent]')].map(e => [e.getAttribute('data-layout-key'), e]))
      visibilityReport.current ??= cardVisibilityReporter(line => console.info(line))
      visibilityReport.current(cardVisibilityFailures({ agents: visibilityAgents ?? agents, projected: placedAgents,
        folded: [...(foldedAgents ?? []), ...(archivedTier ?? [])], raw: rawModel, model, containers,
        layout: layoutDocument.current, viewport: worldViewport, boxOf: drawnBox, painted: memberPainted,
        dom: paneId => {
          const e = elements.get(`node:${JSON.stringify(['pane', paneId])}`)
          if (!e) return 'missing'
          const r = e.getBoundingClientRect(), style = getComputedStyle(e)
          return r.width <= 0 || r.height <= 0 || r.right <= surfaceRect.left || r.left >= surfaceRect.right || r.bottom <= surfaceRect.top || r.top >= surfaceRect.bottom || style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0' ? 'hidden' : 'visible'
        } }))
    }, 500)
    return () => clearTimeout(timer)
  }, [agents, visibilityAgents, placedAgents, foldedAgents, archivedTier, rawModel, model, containers, measured, visible, readiness, overview, layout.grabbing, view.x, view.y, view.zoom, size.width, size.height]) // eslint-disable-line react-hooks/exhaustive-deps
  const cardCacheRef = useRef<CardCache>(undefined)
  /** 424-select-regress: how the map got its focus. `last` is the last focus-moving input anywhere in the window: Tab and
   *  ⌘Esc (back to the map) are the keyboard, a pointer press is the pointer; other keys move no focus and do not count. */
  const toolKeys = useRef<{ last?: 'key' | 'pointer'; focus?: 'key' | 'pointer' }>({})
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Tab' || (e.key === 'Escape' && e.metaKey)) toolKeys.current.last = 'key' }
    const pointer = () => { toolKeys.current.last = 'pointer' }
    window.addEventListener('keydown', key, true); window.addEventListener('pointerdown', pointer, true)
    return () => { window.removeEventListener('keydown', key, true); window.removeEventListener('pointerdown', pointer, true) }
  }, [])
  const cardCache = cardCacheRef.current ??= createCardCache(import.meta.env.MODE === 'test')
  cardCache.begin()
  const cueLabel = records ? `${records} records` : activeLink ? `${relationshipKind(activeLink)} · ${messageRate([activeLink],messageWindowMs,now,receipts).label}` : active?.title
  // 329 r2: a press or key anywhere in this map (cards, toolbar, menus) makes it the layout writer before it acts.
  // 424-select-regress: a pointer press records that the map's focus came from the pointer; focus that arrives by Tab or
  // ⌘Esc records the keyboard (toolKeys).
  // 477 §1.7–1.8: what the marks need this frame: the drawn matches (pins, labels, the current ring), the hints for those
  // beyond the visible area (held matches count where their group is), from the camera and the matches' drawn boxes.
  const findVisible = (() => { const r = safeRect(size, chromeInsets); return { left: r.x, top: r.y, right: r.x + r.width, bottom: r.y + r.height } })()
  // The drawn boxes now (the camera may have moved since the matches were found: a Mid-stop card is smaller and elsewhere).
  const findCards = findEntries.flatMap(e => e.kind === 'card' && e.node ? [{ key: e.key, box: drawnBox(e.node) }] : [])
  // Focus (the founder's pick): far out (under 50 %) a match is drawn as its own small card, for the 40 nearest + the current.
  const findChips = findQuery ? findLabelKeys(findCards, view, findVisible, findCurrent) : new Set<string>()
  // The selection ring wins: a selected card never lifts (it is on no plate), and no plate grows into a selected card's ring.
  const findRings = findQuery ? model.nodes.filter(n => visualNode(n)).map(n => { const b = drawnBox(n), o = (RING_OUTSET_PX + RING_STROKE_PX) / view.zoom; return { key: nodeLayoutKey(n), box: { left: b.left - o, top: b.top - o, right: b.right + o, bottom: b.bottom + o } } }) : []
  const findRingKeys = new Set(findRings.map(r => r.key))
  // LOOK-FABLE §1: matches that would touch lift as one plate (scaled about one origin, so a grid keeps its gaps); the agent's
  // polish: a plate grows from the screen edge it would cross, and stops at the visible area and at the results list.
  const findPlates = findQuery ? findClusters(findCards.filter(c => !findRingKeys.has(c.key)).map(c => ({ ...c, group: findEntryOf.get(c.key)?.group })), 1.28) : undefined
  const findList = findListBox && { left: view.x + findListBox.left / view.zoom, top: view.y + findListBox.top / view.zoom, right: view.x + findListBox.right / view.zoom, bottom: view.y + findListBox.bottom / view.zoom }
  const findWorldVisible = { left: view.x + findVisible.left / view.zoom, top: view.y + findVisible.top / view.zoom, right: view.x + findVisible.right / view.zoom, bottom: view.y + findVisible.bottom / view.zoom }
  const findPlateOf = new Map<string, { ox: number; oy: number; smax: number; keep: number }>()
  for (const p of findPlates?.values() ?? []) {
    const k = `${p.cx},${p.cy}`
    if (findPlateOf.has(k)) continue
    const under = findList && p.box.right > findList.left && p.box.left < findList.right ? { ...findWorldVisible, top: Math.max(findWorldVisible.top, findList.bottom) } : findWorldVisible
    findPlateOf.set(k, { ...findPlateFit(p.box, under, 1.28), keep: findLiftKeep([{ key: k, box: p.box }], findRings, 2).get(k)! })
  }
  /** The CSS a match's lift, shadow and chip read: its plate's origin and room, its offset from that origin (the current
   *  one's own +.08 is about its own centre), its place in the ↵ order (the 16 ms stagger). */
  // The current match's own +.08 stops before a selected card's ring too.
  const findCardKeep = findQuery ? findLiftKeep(findCards, findRings, 2) : undefined
  const findVars = (key: string, box: { left: number; top: number; right: number; bottom: number }) => {
    const p = findPlates?.get(key), f = p && findPlateOf.get(`${p.cx},${p.cy}`), cx = (box.left + box.right) / 2, cy = (box.top + box.bottom) / 2, ox = f?.ox ?? cx, oy = f?.oy ?? cy
    return { ['--find-kc' as string]: (findCardKeep?.get(key) ?? 1).toFixed(4), ['--find-cx' as string]: `${ox.toFixed(2)}px`, ['--find-cy' as string]: `${oy.toFixed(2)}px`, ['--find-dx' as string]: `${(cx - ox).toFixed(2)}px`, ['--find-dy' as string]: `${(cy - oy).toFixed(2)}px`,
      ['--find-ckeep' as string]: (f?.keep ?? 1).toFixed(4), ['--find-smax' as string]: (f?.smax ?? 1).toFixed(4), ['--find-i' as string]: Math.max(0, findKeys.indexOf(key)) }
  }
  const findMarks = findQuery ? findCards.map(c => { const n = findEntryOf.get(c.key)!.node!; return { key: c.key, box: c.box, name: workOwnerName(n.agent ?? { title: n.title }), vars: findVars(c.key, c.box), work: n.work, chip: findChips.has(c.key) || undefined } }) : []
  // The cards draw in three groups: the rest (which Focus blurs and fades as one), the selected cards (sharp, their ring
  // with them), and the found ones over their shadows. The found group draws above the headers and the group chevrons
  // (a lifted card is never crossed by another group's chrome); it is filled here and placed further down, and only while a query stands.
  // The rest and selected groups always exist; with no query every card is in the rest, so selecting one never moves (remounts) it.
  const findFoundIds = new Set(findCards.map(c => findEntryOf.get(c.key)!.node!.id))
  const findKeptIds = new Set(findQuery ? model.nodes.filter(n => visualNode(n)).map(n => n.id) : [])
  const findFound: React.ReactNode[] = []
  const findPartition = (tiles: React.ReactNode[]) => {
    const rest: React.ReactNode[] = [], kept: React.ReactNode[] = []
    findFound.length = 0
    for (const t of tiles) { const id = t && typeof t === 'object' && 'key' in t && t.key != null ? String(t.key) : undefined; (id && findFoundIds.has(id) ? findFound : id && findKeptIds.has(id) ? kept : rest).push(t) }
    return <><g className="home-cards home-cards-rest">{rest}</g><g className="home-cards home-cards-kept">{kept}</g></>
  }
  const findHints = findQuery ? findEdgeHints(findEntries.flatMap(e => { const box = (e.kind === 'card' && e.node ? drawnBox(e.node) : e.box) ?? (e.group ? containerAt.get(e.group) : undefined) ?? (e.project ? containerAt.get(e.project) : undefined); return box ? [{ key: e.key, box }] : [] }), view, findVisible) : []
  return <div ref={shell} className="home-map-shell home-arrange" data-inspector={inspectorOpen} onPointerDownCapture={() => { toolKeys.current.focus = 'pointer'; layout.claimWriter() }} onFocus={() => { toolKeys.current.focus = toolKeys.current.last }} onKeyDownCapture={layout.claimWriter} onKeyDown={e => {
    // 200: V / H / A pick the tool (never while typing — toolShortcut checks the target); Escape leaves Add agent first.
    // 424-select-regress (founder on 294: "Clicking any agent doesn't select it"): after a click the map holds the focus,
    // and a sentence meant for the agent ("hello there") switched it to the Hand tool letter by letter. The letters pick a
    // tool only when the map got its focus from the keyboard; after a pointer press no typed key changes the tool.
    const pick = toolKeys.current.focus === 'pointer' ? undefined : toolShortcut(e)
    if (pick) { e.preventDefault(); setCanvasMenu(undefined); layout.setDragTool(pick); return }
    // 200 (E1): Escape from the map also closes the add popover and the canvas menu, so nothing is left to spawn from.
    if (e.key === 'Escape' && drawer) { e.preventDefault(); setDrawerId(undefined); return }
    if (e.key === 'Escape' && (adding || canvasMenu || agentMenu || layout.dragTool !== 'select')) { e.preventDefault(); setAdding(undefined); setCanvasMenu(undefined); setAgentMenu(undefined); setRefusal(undefined); layout.setDragTool('select'); return }
    const shortcut = homeShortcut(e)
    if (shortcut === 'find' && onQuery) { e.preventDefault(); findRef.current?.focus(); return }
    if (shortcut === 'inspector') { e.preventDefault(); toggleInspector(); return }
    if (shortcut === 'undo') { if (layout.canUndo) { e.preventDefault(); layout.undo() } return }
    // §13 nudge: arrows move the selection one grid unit, ⇧ ten (a focused resize grip keeps its own arrow keys).
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey && !(e.target as Element).closest?.('[data-home-resize], input, textarea, [contenteditable="true"]')) {
      const step = (e.shiftKey ? 10 : 1) * HOME_SNAP, d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key as 'ArrowLeft']
      if (layout.nudge(d[0], d[1])) { e.preventDefault(); return }
    }
    if (shortcut === 'select-all') { e.preventDefault(); layout.selectAllInView(currentView.current, size); return }
    if (shortcut === 'zoom-in') { e.preventDefault(); zoom(1.25); return }
    if (shortcut === 'zoom-out') { e.preventDefault(); zoom(.8); return }
    if (shortcut === 'zoom-100') { e.preventDefault(); zoomTo(1); return }
    if (shortcut === 'zoom-fit') { e.preventDefault(); resetView(); return }
    if (shortcut === 'zoom-selection') { e.preventDefault(); frameSelection(); return }
    if (shortcut === 'arrange-selection' || shortcut === 'tidy-selection') { e.preventDefault(); layout.arrangeSelection(shortcut === 'arrange-selection' ? 'arrange' : 'tidy', size); return }
    if (e.key === 'Escape') { select(undefined); selectLink(undefined); showRecords(undefined); setWorkScope(undefined); setSpotlight(undefined) } }}>
    <HomeMapToolbar
      selection={<>
        {selected && <span className="home-direction-key"><span data-direction="incoming">← In</span> · <span data-direction="outgoing">Out →</span></span>}
        {(activeLink || records) && <span className="home-selection-cue"><span title={cueLabel}>{cueLabel}</span><button className="home-inline-action" disabled={active?.kind === 'group' || !detailSlot && !activeLink?.connection?.to.paneId} title={!detailSlot ? 'Details use the existing terminal dock' : undefined} onClick={() => { if (!detailSlot && activeLink?.connection?.to.paneId) { messageDockRequest.current = activeLink.connection.to.paneId; inspect.current?.(activeLink.connection.to) }; setDetailsOpen(true) }}>Details{!detailSlot && activeLink?.connection?.to.paneId ? ' in terminal dock' : ''}</button></span>}
      </>}
      overlay={legendOpen && <div className="home-map-legend-panel" id="home-map-legend" role="region" data-no-drag aria-label="Map legend">
        <HomeLegend families={['state', 'role', 'dependency', 'work', 'relation', 'link']} />
        <span className="home-message-rate-key"><svg width="24" height="12" aria-hidden="true"><path d="M1 9 H23" stroke="currentColor" strokeWidth="4"/><path d="M1 2 H23" stroke="currentColor" strokeWidth=".8"/></svg>Thicker: more messages per hour · brighter: more recent</span>
      </div>}
      items={[
        ...(toolbar ? [{ id: 'search', label: 'Search and status', node: toolbar }] : []),
        { id: 'scope', label: 'Scope', node: <ScopeChip scope={scope} tag={countPickActive && countPick ? { icon: countPick.icon, n: countPick.keys.length } : undefined} projects={model.groups.filter(g => g.kind === 'project').map(g => ({ id: g.key, name: g.title }))} onPickProject={id => { layout.selectContainer(headerLayoutKey('project', id)); select(undefined) }} onAll={() => { layout.clearSelection(); select(undefined) }} onClearSelection={() => { layout.clearSelection(); select(undefined) }} /> },
        // 223: the four live counters sit in the row after Scope (same meaning, same click: select + frame those units).
        { id: 'counts', label: 'Counters', node: <ResourceStrip counts={fleet} active={countersActive} onPick={pickUnits} /> },
        // 557: a drawer chip shows once its list has had something (drawer-seen.ts); a new workspace has no row of zeros.
        ...allDrawers.filter(d => drawerChipShown(d) || drawerId === d.id).map(d => ({ id: `drawer-${d.id}`, label: `${d.title} · ${d.count}`, node: <DrawerChip spec={d} open={drawerId === d.id} onToggle={() => toggleDrawer(d.id)} /> })),
        ...(onQuery ? [{ id: 'find', label: 'Find on map', node: <FindBar ref={findRef} query={query} onQuery={onQuery} matches={findKeys.length} current={findIndex} onStep={stepFind} onClear={clearFind} results={findResults} onPick={goToMatch} onListBox={onFindList} /> }] : []),
        { id: 'legend', label: 'Legend', node: <button ref={legendButton} aria-expanded={legendOpen} aria-controls="home-map-legend" onClick={toggleLegend}>Legend</button> },
        { id: 'messages', label: 'Message window', node: <label className="text-xs text-[rgb(var(--fg-muted))]">Messages <select aria-label="Message window" value={windowLabel} onChange={e => setWindowLabel(e.target.value as typeof windowLabel)} className="home-map-select">{WINDOWS.map(w => <option key={w.label} value={w.label}>{w.label}</option>)}</select></label> },
        ...(unknownCount ? [{ id: 'unknown', label: 'From outside Workspace', node: <button onClick={() => showRecords(records === 'unknown' ? undefined : 'unknown')}>From outside Workspace · {unknownCount}{unknownOpen ? ` · ${unknownOpen} open` : ''}</button> }] : []),
        ...(traffic.length ? [{ id: 'traffic', label: 'Messages between projects', node: <button onClick={() => showRecords(records === 'traffic' ? undefined : 'traffic')} aria-label={`Messages between projects · ${traffic.length}`} data-menu-label="Cross-project messages ·"><HomeIcon id="sends-to" size={12} />{traffic.length}</button> }] : []),
        ...(runs.length ? [{ id: 'runs', label: 'Runs', node: <button onClick={() => showRecords(records === 'runs' ? undefined : 'runs')}>Runs · {runs.filter(runActive).length} scheduled · {runs.filter(r => !runActive(r)).length} history</button> }] : []),
        ...(onMessageLog ? [{ id: 'message-log', label: 'Message log', node: <button onClick={onMessageLog}>Message log</button> }] : []),
        { id: 'in-view', label: 'In view', node: <span className="text-xs text-[rgb(var(--fg-muted))]">{model.nodes.length} on map</span> },
        // 223: Arrange, Undo and Reset live in one Layout ▾ menu; the Inspector toggle is its panel icon (name in the tooltip).
        // 432: in the "⋯" menu an icon-only control also shows its name ([data-menu-label], home-map-toolbar.css); the
        // founder's words, card e528bae1: "Show inspector", "Cross-project messages · N".
        { id: 'arrange', label: 'Layout', end: true, group: 'layout', node: <HomeLayoutMenu layout={layout} area={size} containers={containers} openRequest={layoutMenuRequest} /> },
        { id: 'inspector', label: 'Inspector', end: true, group: 'inspect', node: <button className="home-toolbar-icon" aria-label="Inspector" aria-pressed={inspectorOpen && !drawer} onClick={() => { if (drawer) { setDrawerId(undefined); if (!inspectorOpen) toggleInspector() } else toggleInspector() }} title={`Inspector · ${kbd('⌥⌘I')}`} data-menu-label="Show inspector"><HomeIcon id="inspector" size={16} /></button> },
      ]} />
    {/* founder.137 §4: the hover card. Screen overlay layer, `pointer-events: none`, never a `foreignObject` and never
        part of any `frame()` rect — hovering a row must leave every rect identical. */}
    {taskTip && <div className="home-task-tip" role="tooltip" style={{ left: taskTip.x + 14, top: taskTip.y + 14 }}>
      <strong>{taskTip.row.title}</strong>
      <dl>
        <dt>State</dt><dd>{taskTip.row.word ?? TASK_STATE_WORD[taskTip.row.state]}</dd>
        <dt>{taskTip.row.direction === 'out' ? 'Waiting on' : 'From'}</dt>
        <dd>{taskTip.row.assignees.length ? taskTip.row.assignees.map((p, i) => <Fragment key={p}>{i > 0 && ', '}{endMark({ paneId: p })}{workOwnerName(agents.find(a => a.paneId === p))}</Fragment>) : 'no assignee'}</dd>
        {taskTip.row.at != null && <><dt>Age</dt><dd>{taskAge(taskTip.row.at, now)}</dd></>}
        {taskTip.row.reason && <><dt>Why</dt><dd>{taskTip.row.reason}</dd></>}
        <dt>In Work</dt><dd>{taskTip.row.workRowIds.length} {taskTip.row.workRowIds.length === 1 ? 'item' : 'items'}</dd>
      </dl>
    </div>}
    {drawer && <HomeDrawer spec={drawer} onClose={() => setDrawerId(undefined)} />}
    {!drawer && inspectorOpen && <HomeInspector subject={inspected} project={domainOf(inspected?.projectId)} now={now} onClose={toggleInspector}
      onMove={(_s, dx, dy) => { layout.nudge(dx, dy) }}
      onResize={(s, w, h) => { if (s.sizeKey) layout.resizeContainer(s.sizeKey, w, h) }}
      onFitMode={(key, mode) => layout.setFitMode(key, mode)}
      onToggleCollapsed={key => { const g = model.groups.find(x => x.kind === 'group' && headerLayoutKey('group', x.key) === key); if (!g) return; if (g.collapsed) { setCollapsedGroups(collapsedGroups.filter(k => k !== g.key)); setExpandedGroups([...new Set([...expandedGroups, g.key])]) } else setCollapsedGroups(toggle(collapsedGroups, g.key)) }}
      onTogglePinned={sub => { const k = sub.kind === 'agent' ? `pane:${sub.key}` : constraintKey({ kind: sub.kind, key: sub.key, projectKey: sub.projectId ?? '' }); if (k) toggleConstraint('pinned', k) }}
      onToggleLocked={sub => { const k = sub.kind === 'agent' ? `pane:${sub.key}` : constraintKey({ kind: sub.kind, key: sub.key, projectKey: sub.projectId ?? '' }); if (k) toggleConstraint('locked', k) }}
      onOpenAll={revealHomeWork} />}
    {/* 331 r2: the one-time offer of the fixed map, while no group has a slot (nothing changes until it is clicked). */}
    {/* 373: the "Keep the map still" card only once there are two groups to keep still (never on a new user's first Home). */}
    {readiness === 'live' && !slotsSig.includes('{') && !introHidden && !layout.arrangeNotice && !(layout.lastAction?.toast && !toastDismissed) && model.groups.filter(g => g.kind === 'group').length > 1 && <SlotsIntro onArrange={() => layout.autoArrange(size)} onDismiss={() => { dismissSlotsIntro(); setIntroHidden(true) }} />}
    {layout.arrangeNotice && <UndoToast key={`notice:${layout.arrangeNotice.id}`} message={layout.arrangeNotice.message} onDismiss={layout.dismissArrangeNotice} />}
    {layout.lastAction?.toast && !toastDismissed && !layout.arrangeNotice && <UndoToast key={layout.lastAction.id} message={layout.lastAction.message} onUndo={layout.lastAction.notice ? undefined : layout.undo} onDismiss={dismissToast} />}
    <div className="home-work-layout" data-sidebar-work="true" data-narrow={narrowWork} style={{'--home-work-width':`${workPreferences.value.collapsed?40:workPreferences.value.width}px`} as React.CSSProperties}>
      {workSlot && createPortal(<HomeWorkRail embedded rows={scopedWork} now={now} preferences={workPreferences.value} update={workPreferences.update} narrow={narrowWork} selectedPaneId={selected?(active?.kind==='run'?undefined:active?.agent?.paneId??active?.node?.paneId??selectedPaneId):undefined} selectedRunId={active?.kind==='run'?active.run?.runId:undefined} selectedTaskRowIds={taskModel.rows.find(r=>r.id===selectedTask)?.workRowIds} onSelect={selectWork} onShow={showWork} canShow={row=>!!workNode(row)||!!workProject(row)} unconfirmedRequests={workData.unconfirmedRequests} unavailable={workUnavailable} onHistory={()=>onMessageLog?.()} scopeLabel={scopeNode&&(workScope!.startsWith(TASKS_SCOPE)?`${scopeNode.title} · tasks`:scopeNode.title)} scopePaneId={scopeNode?.agent?.paneId ?? undefined} onClearScope={()=>setWorkScope(undefined)} onActivity={row=>showActivity(row.owner)} onMessages={row=>{const receipt=receipts.find(r=>r.id===row.receiptId);if(receipt)inspectMessage(receipt)}} board={workBoard}/>, workSlot)}
    <div ref={surface} className="home-map-surface" data-narrow-bottom={size.width < 1060 || undefined} style={{ ['--home-chrome-gap' as string]: `${CHROME_GAP_PX}px` } as React.CSSProperties}>
      {/* Cockpit addendum 2 §4: the minimap — the fleet as dots, the viewport, event pulses; click or drag to pan. */}
      {showMinimap && <Minimap containers={containers.map(c => ({ left: c.left, top: c.top, right: c.right, bottom: c.bottom, kind: c.kind }))} units={units.map(n => ({ id: n.id, x: n.x, y: n.y, work: unitWork(n), paneId: n.agent?.paneId }))} view={view} cameraRef={currentView} paintRef={minimapPaint} size={size} onPan={next => { setCamera(next); layout.viewport(next) }} reducedMotion={reducedMotion} covering={coveredByMinimap} coveringAt={v => minimapBox ? membersUnder(minimapBox, v, paintedRects.filter(h => h.kind === 'member').map(h => h.rect)) : 0} />}
      {/* Cockpit lane 5 (addendum 2 §3): the event feed over the map — icon · time · names; click frames the pane or opens the card. */}
      <MapToolPalette tool={tool} spaceHeld={layout.panMode} zoom={view.zoom} onTool={t => { setCanvasMenu(undefined); if (t !== 'add-agent') setAdding(undefined); layout.setDragTool(t) }}
        onZoomOut={() => zoom(.8)} onZoomIn={() => zoom(1.25)} onZoom100={() => zoomTo(1)} onFit={resetView} />
      {adding && <AddAgentPopover key={`${adding.world.x},${adding.world.y}`} at={adding.screen} surface={size} where={spawnTargetLabel(adding.target)} onSpawn={spawnHere} onCancel={cancelAdd} />}
      {refusal && <AddAgentRefusal at={refusal.screen} reason={refusal.reason} onDone={() => setRefusal(undefined)} />}
      {agentMenu && (m => <AgentMenu at={agentMenu.screen} name={m.agent?.displayName || m.title} project={m.project} onClose={() => setAgentMenu(undefined)}
        lead={!!m.leadership && !m.pairedWith} blocked={agentMenuBlocked(m)}
        onMakeLead={() => { void makeProjectLead(m.agent!.paneId!, m.agent?.displayName || m.title) }}
        onRemoveLead={() => { void demoteProjectLead(m.agent!.paneId!, m.agent?.displayName || m.title) }} />)(agentMenu.node)}
      {canvasMenu && <CanvasMenu at={canvasMenu.screen} onClose={() => setCanvasMenu(undefined)} onAddAgent={() => { const r = surface.current?.getBoundingClientRect(); openAddAgent(canvasMenu.world, { x: canvasMenu.screen.x + (r?.left ?? 0), y: canvasMenu.screen.y + (r?.top ?? 0) }) }}
        onSelectAll={() => layout.selectAllInView(currentView.current, size)} onFit={resetView}
        layout={<LayoutItems layout={layout} area={size} containers={containers} onDone={() => setCanvasMenu(undefined)} />} />}
      <EventFeed now={now} reducedMotion={reducedMotion} onJump={t => { if (t.judgeCardId) openDecisions({ cardId: t.judgeCardId }); else if (t.paneId) goToPane(t.paneId) }} />
      {/* Overview or map follows what the map has placed (panes stay placed through polls), never activity counts. */}
      {!model.nodes.length && !model.groups.length ? <div className="home-map-overview"><HomeOverview overview={homeOverview({ projects: domains, agents, runs, recent, now, order: order.current, selectedPaneId, disclosure: overviewDisclosure.value, doneToday: workData.rows.filter(r => r.group === 'Done today').map(r => ({ id: r.id, task: r.task, at: r.at, projectId: r.projectId })) })}
        now={now} selectedPaneId={selectedPaneId} onSelectAgent={a => inspect.current?.(a)} onAddProject={requestAddProject} onStartAgent={id => id ? startAgent(id) : requestAddProject()}
        onToggleGroup={overviewDisclosure.toggleGroup} onRevealGroup={overviewDisclosure.revealGroup} onToggleDoneToday={overviewDisclosure.toggleDoneToday} /></div> : <svg data-panning={layout.grabbing} data-overview={overview} data-map-motion={mapMotion} data-wire-corners={wireCorners} data-far={far} data-readiness={readiness} data-lod-stop={lodView.visualStop} data-home-packed={packed || undefined} data-finding={findQuery ? '' : undefined} onFocus={e => { findFocus.current = e.target.hasAttribute('data-home-agent') ? e.target : undefined }} aria-label="Workspace activity map" tabIndex={-1} width="100%" height="100%" viewBox={`${view.x} ${view.y} ${size.width / view.zoom} ${size.height / view.zoom}`}
        data-pan-mode={layout.panMode || undefined} data-map-tool={tool}
        style={{ ['--map-zoom' as string]: view.zoom, cursor: toolCursor(tool, { grabbing: layout.grabbing }), touchAction: 'none', '--home-pill-scale': headerPillScale(view.zoom) } as React.CSSProperties}
        onContextMenu={e => {
          // 200: right-click on empty canvas (not on a card, header or band) → "Add agent here" and the canvas commands.
          if ((e.target as Element).closest('[data-layout-key], [data-home-move], [data-home-control], button')) return
          e.preventDefault(); const r = e.currentTarget.getBoundingClientRect()
          setAdding(undefined); setCanvasMenu({ world: { x: currentView.current.x + (e.clientX - r.left) / currentView.current.zoom, y: currentView.current.y + (e.clientY - r.top) / currentView.current.zoom }, screen: surfacePoint({ x: e.clientX, y: e.clientY }) })
        }}
        onPointerLeave={() => addAgentPointer.set(undefined)}
        onKeyDown={e => { if (e.key === 'Escape') { select(undefined); selectLink(undefined); selectTask(undefined) } }}
        onDragStart={e => e.preventDefault()}
        onClickCapture={layout.captureClick} onDoubleClickCapture={layout.captureDoubleClick}
        onClick={e => { if (e.target === e.currentTarget && !e.defaultPrevented) { select(undefined); selectLink(undefined); selectTask(undefined); layout.clearSelection(); setSpotlight(undefined) } }}
        onPointerDown={e => { tween.current?.cancel(); tween.current = undefined; setCamera(currentView.current); layout.down(e, currentView.current, panCamera) }}
        onPointerMove={e => { if (tool === 'add-agent' && !adding) { const r = e.currentTarget.getBoundingClientRect(); addAgentPointer.set({ x: currentView.current.x + (e.clientX - r.left) / currentView.current.zoom, y: currentView.current.y + (e.clientY - r.top) / currentView.current.zoom }) } layout.move(e, panCamera) }}
        onPointerUp={e => layout.up(e, panCamera)} onPointerCancel={e => layout.up(e, panCamera, true)} onLostPointerCapture={e => layout.up(e, panCamera, 'capture-lost')}>
        <defs><marker id={marker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth={arrowMarkerSize(5, view.zoom)} markerHeight={arrowMarkerSize(5, view.zoom)} orient="auto"><path d="M0 0 L10 5 L0 10z" fill="context-stroke" /></marker>{/* 1d: `linkHead` — the spawn trace's head, painted in screen px (icon-floor.ts `arrowMarkerSize`). */}<marker id={`${marker}-screen`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth={arrowMarkerSize(5, view.zoom)} markerHeight={arrowMarkerSize(5, view.zoom)} orient="auto"><path d="M0 0 L10 5 L0 10z" fill="context-stroke" /></marker><marker id={`${marker}-traffic`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth={arrowMarkerSize(6, view.zoom, 'userSpaceOnUse')} markerHeight={arrowMarkerSize(6, view.zoom, 'userSpaceOnUse')} markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10z" fill="context-stroke"/></marker>{(['incoming','outgoing'] as const).map(direction=><marker key={direction} id={`${marker}-traffic-${direction}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth={arrowMarkerSize(6, view.zoom, 'userSpaceOnUse')} markerHeight={arrowMarkerSize(6, view.zoom, 'userSpaceOnUse')} markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10z" fill={`rgb(var(--home-${direction}))`}/></marker>)}</defs>
        {layout.marquee && <rect className="home-marquee" x={Math.min(layout.marquee.from.x, layout.marquee.to.x)} y={Math.min(layout.marquee.from.y, layout.marquee.to.y)} width={Math.abs(layout.marquee.to.x - layout.marquee.from.x)} height={Math.abs(layout.marquee.to.y - layout.marquee.from.y)} />}
        {containers.map(c => c.kind==='run' ? <g key={c.key} className="home-map-run-boundary" data-depth={model.nodes.find(n=>nodeLayoutKey(n)===c.key)?.depth??0} data-state={model.nodes.find(n=>nodeLayoutKey(n)===c.key)?.card?.state}><rect className="home-map-run-region" x={c.left} y={c.top} width={c.right-c.left} height={c.bottom-c.top} rx={12}/></g> : <rect key={c.key} className={`home-container-boundary ${c.kind === 'project' ? 'home-map-region' : ''}`} data-container-key={c.key} data-reserve-cell={c.key.endsWith('::@reserve"]') || undefined} data-container-kind={c.kind} data-collapsed={c.sizeKey.endsWith(':collapsed') || undefined} data-multiselected={layout.selectedKeys.has(c.key)} data-level={c.kind} data-project-colour={projectRgb.get(c.key) ? '' : undefined} style={projectRgb.get(c.key) ? { ['--project-rgb' as string]: projectRgb.get(c.key) } : undefined} x={c.left} y={c.top} width={c.right-c.left} height={c.bottom-c.top} rx={CONTAINER_RADIUS[c.kind]} />)}
        {layout.dragging && <DragGhost drag={layout.dragging} zoom={view.zoom} />}
        <LiveDragGhost zoom={view.zoom} />
        {glowLayer}
        {relationshipLayer}
        {/* 385 r5, Wire style: Curved: a free curve passes behind the cards in its way, and so does the hand-off that rides it. */}
        <g ref={packetSlotUnder} className="home-packet-slot" data-slot="under" />{packetLayer}
        {/* Hit order, bottom → top: links and traffic, edge bands, cards, headers, overflow chips, resize grips (GUIDELINES §6.3).
            Edge bands move their container (D2); relationship paths never take a press a band, header or card draws over. */}
        {containers.map((c,i)=>({c,band:bands[i]})).toSorted((a,b)=>(b.c.right-b.c.left)*(b.c.bottom-b.c.top)-(a.c.right-a.c.left)*(a.c.bottom-a.c.top)).map(({c,band})=>{
          const chosen=layout.selectedKeys.has(c.key),where=c.kind==='project'?'':` in ${model.groups.find(g=>g.kind==='project'&&g.key===c.projectKey)?.title??'its project'}`
          return <g key={`band:${c.key}`} className="home-container-control" data-container-key={c.key} data-container-kind={c.kind} data-selected={chosen} data-locked={constraints.locked.has(constraintKey(c) ?? '') || undefined}>
            <path className="home-container-hit" data-home-move={c.key} onPointerEnter={e=>hoverGrip(e.currentTarget,c.key,true)} onPointerLeave={e=>hoverGrip(e.currentTarget,c.key,false)} d={bandPath(band)} fillRule="evenodd" role="button" tabIndex={0} aria-label={`Select ${c.kind} ${c.title}`} aria-pressed={chosen} onClick={()=>layout.selectContainer(c.key)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();layout.selectContainer(c.key)}}}><title>Click to select {c.kind} {c.title}{where}; drag the edge or the header to move it.</title></path>
          </g>})}
        {/* Addendum 10 + GAPS 9: the selection layer sits UNDER the cards so corner badges are never covered; 1 selected ring (hugs the shape) + check mark, 2 related icon + sentence, 3 everything else dimmed (data-selection-dim). */}
        <SelectionLayer layer="frames" zoom={view.zoom}
          occupied={[
            ...model.groups.flatMap(g => (box => box ? [{ key: `content:${headerLayoutKey(g.kind,g.key)}`, box }] : [])(g.kind === 'project' ? projectHeaderRect(g,headerFitOf(g).scale) : groupHeaderRect(g))),
            ...model.nodes.filter(n => (n.kind === 'agent' || n.kind === 'node') && memberPainted(n)).map(n => ({ key: nodeLayoutKey(n), box: drawnBox(n) })),
          ]}
          frames={visualSelection.frames.map(({key,itemKey,kind,box:full})=>{const n=kind==='agent'||kind==='node'?model.nodes.find(v=>nodeLayoutKey(v)===itemKey):undefined;return {key,itemKey,kind,box:n?drawnBox(n):full}})}
          related={[]} />
        {/* L2: an emphasised card may overhang an idle neighbour's slot; the more relevant tile draws (and hits) on top. */}
        {/* 334: only the cards near the camera are elements (home/viewport-cull.ts); the selected, multiselected, pulsing and
            open-menu cards always are (an entrance off-camera animates nothing, so it is culled too). Geometry, LOD, selection
            and the minimap still see every card. */}
        {findPartition(model.nodes.filter(n => (!overview || n.kind !== 'node' || visualNode(n)) && (drawnInCull(cull, n.x, n.y) || selected === n.id || moreOpen === n.id || layout.selectedKeys.has(nodeLayoutKey(n)) || !!pulseOf(n.id))).toSorted((a, b) => { const rank = (n: HomeMapNode) => (n.kind !== 'agent' ? 0 : lodView.relevance(n.id) + (lodView.place(n.id)?.rep === 'card' && lodView.renderStop !== STOP_NEAR ? 1 : 0)) + (findQuery ? findLift(nodeLayoutKey(n)) : 0); return rank(a) - rank(b) }).map(kept => {
          // 655: the model may be kept from an earlier poll; the card shows its agent as the poll has it now.
          const n = freshNode(kept, liveAgentOf)
          // A collapsed group draws only its header strip (above); there is no second object for it.
          if (n.kind === 'group') return null
          const pulse = pulseOf(n.id)
          const nodeWorkRow=n.kind==='node'?(workData.rows.find(row=>row.source==='activity'&&row.owner?.paneId===n.node?.paneId)??workData.rows.find(row=>row.runId===n.run?.runId&&row.nodeId===n.id.slice(n.run!.runId.length+1))):undefined
          // §18.4: a native approval ask (the agent is blocked at its prompt) is a needs-you too — the corner ✋ and the status glyph agree.
          // A question stays with the responder rule (an agent-answered question is a wait, §16.4).
          const badgeItems=nodeBadgeItems(n)
          const hasHumanPrompt=rowsForNode(n).some(row=>row.group==='Needs you')||badgeItems.human.length>0
          const work = hasHumanPrompt?'needs-you':nodeWorkRow?nodeWorkRow.glyph:n.work==='needs-you'?'waiting':n.work ?? 'unknown'
          const name = n.agent?.displayName || n.agent?.agentIdentity?.name
          const title = workOwnerName(n.agent??{paneId:n.node?.paneId,title:n.title})
          const subtitleCandidate = n.kind === 'node' ? name : n.agent?.agentIdentity?.role
          const subtitle = subtitleCandidate && subtitleCandidate.trim() !== title.trim() ? subtitleCandidate : undefined
          // Recorded leadership (Lead group or run coordinator) is a persistent role mark,
          // independent of work state: a cream crest and a LEAD tag, idle or not.
          const coordinated = n.lead?.runs.map(r => runs.find(v => v.runId === r.runId)).filter((r): r is GraphRunView => !!r) ?? []
          const activeWorkers = coordinated.reduce((sum, run) => sum + runActivity(run, now).working.length, 0)
          const chief = n.lead?.roles.find(role => role.kind === 'lead-group') ? 'Lead' : n.lead?.roles.some(role => role.kind === 'coordinator') ? 'Runs a graph' : undefined
          const baseStateLabel = n.agent?.availability ? availabilityLabel(n.agent)! : n.agent?.activity?.compaction?.status === 'compacting' ? 'Compacting' : n.agent?.interrupted && n.state !== 'working' ? (n.agent.interrupted.continue?.status === 'parked' ? 'Interrupted · send continue' : n.agent.interrupted.continue?.status === 'queued' ? 'Interrupted · continuing' : 'Interrupted · Continue') : (n.node as { needsResume?: boolean } | undefined)?.needsResume ? 'Paused · Resume' : n.kind === 'node' ? nodeWorkRow?.state??status(n.state) : ['unknown','gone'].includes(n.state)&&n.agent?.activity?.latest ? `Last tool · ${n.agent.activity.latest.toolName}` : /* 416: "Needs you" only with a row he can act on; a pane stopped on an ask with no row is Waiting. */ hasHumanPrompt ? 'Needs you' : ['awaiting','blocked'].includes(n.state) ? (n.agent?.waitingOn ? `Waiting on ${waitingSubject(n.agent.waitingOn)}` : 'Waiting') : status(n.state)
          // 701: a blocked report that is a limit or a sign-in prompt is not a question, so it never takes the word Needs you (or a bare Waiting).
          const stateLabel = cardStateWord(baseStateLabel, n.agent?.reportBlock)
          const prominent = !!chief || (!!n.leadership && !n.pairedWith)
          // 667b: the project's Secretary wears its own mark and frame (home/secretary.css); it is still a worker-size card.
          const sec = n.kind === 'agent' && isSecretary(n.agent)
          // Founder's pick on card 84b83e9e: the Secretary's card takes the lead's box (`isLeadCard`), with a worker's rows.
          const width = cardWidthOf(n, prominent || sec), baseHeight = n.cardSlotHeight ?? (prominent || sec ? CARD_BASE_H.lead : CARD_BASE_H.worker)
          const chosen = selected === n.id
          // 471 A: paint follows content rows; the masonry slot follows the grown card.
          // Unchipped workers retain their class slot across quiet/active state changes.
          const variant = variantOf(n), paintedHeight = paintedHeightOf(n, baseHeight)
          // Compressed in its group (display only): scaled about the card's own top-left, full card → chip → dot by scale.
          const squeeze = squeezeOf(n), lod = squeeze?.lod ?? 'full', painted = memberPainted(n)
          const squeezed = squeeze ? `translate(${n.x-width/2},${n.y-baseHeight/2}) scale(${squeeze.scale}) translate(${-(n.x-width/2)},${-(n.y-baseHeight/2)})` : undefined
          const ownerScale = (squeeze?.scale ?? 1) * lodCardScale({ place: lodView.place(n.id), stop: lodView.renderStop, zoom: lodView.renderZoom, cardW: width, cardH: baseHeight })
          // §18.4 (card-icons r5): the status line = glyph · WORD · subject · since — never a bare glyph (R-FLOOR, fix-C).
          // A suspended pane is ASLEEP in the rulebook's words (CARD-RULES R-FLOOR); "Suspended" stays its hover and aria.
          // 270: archived or suspended at rest = ASLEEP: the moon, the word, the time; a click on the card wakes it.
          const glyph = glyphKind(work, { archived: n.agent?.asleep, suspended: n.agent?.availability === 'suspended' }), asleepCard = glyph === 'asleep'
          const motion = workStarts.observe(n.id, glyph, motionNow)
          const line = statusLine({ ...statusInputOf(n, nodeWorkRow, work, stateLabel, badgeItems, receipts, runs), asleep: asleepCard, ...(stateLabel !== baseStateLabel ? { word: stateLabel } : {}) }, now)
          // r3 (Uma, VERDICT-r2): an interruption shows on a pane with a process; asleep wins (moon on the line, the cut in the hover).
          const cutOff = !!n.agent?.interrupted && n.state !== 'working' && !asleepCard
          // §17 addendum: the rows this card draws at its screen scale — the box never clips, rows collapse by priority (card-layout.ts).
          // founder.137 + DESIGN-card-sizing: the work this card HOSTS, and the one job this agent is DOING. Both come
          // from `home-task-rows.ts`, so a task is named the same here, in the Work rail and on a worker's subject row.
          const hostedTasks = hostedTaskRows(taskModel.rows, n.agent?.paneId)
          /**
           * founder §32 — every element states a live fact, and a duplicate is not a fact. `subjectOf()` falls back to
           * the agent's own title when it can find no distinct job, so a card could print the same string as its name
           * AND as its subject. Suppressed HERE rather than at the paint, so the budget does not reserve a row for a
           * line that will not be drawn: a card must not be told it is fuller than it is (22 Sep — the opposite error,
           * `contentPx: baseHeight - 16` against a box painted from `paintedHeight`, is what this lane was fixing).
           * This was invisible until 22 Sep only because the subject row never had the room to appear.
           */
          const subjectRaw = subjectOf(n.agent?.paneId, { rows: taskModel.rows, items: orderedWork, agents })
          // COMPARED AT THE SAME LIMIT, and that is the whole subtlety (the agent, 13:4x): the name is
          // `workOwnerName()` = `cleanWorkText(t, 65)` and the subject is `cleanWorkText(t, 80)`. Comparing those two
          // strings misses every title whose cleaned form runs past 65 — each side is ellipsised at a different point,
          // neither equality holds, and the card prints the same fact twice. Normalise the subject's RAW source to the
          // name's own limit instead. Two strings cleaned at different limits are not two forms of one value.
          const subject = subjectRaw && cleanWorkText(subjectRaw.full, 65) === title ? undefined : subjectRaw
          // 22 Sep: `contentPx` must be the box that is actually PAINTED, which is `paintedHeight - 16` (see the
          // foreignObject below) — NOT `baseHeight - 16`. `height = baseHeight + detailHeight`, so a card with any
          // detail reserve was describing itself to the budget as `detailHeight` px SHORTER than it is drawn, and the
          // budget shed rows the card had room for. Measured on the founder's own fixture: two lead cards, both told
          // 88, actually painted 92 and 102.
          // 273: a card is laid out in its own units at every zoom (card-zoom.ts); the camera scales the picture.
          const tileScreen = CARD_LAYOUT_ZOOM * ownerScale
          const portInsets = portInsetsFor(n.id)
          const laneChip = n.kind === 'agent' && variant !== 'asleep' && !n.agent?.noAgent ? laneChipFor(n.agent, lanes, now) : null
          const workOpen = rowsForNode(n).filter(r=>r.group!=='Needs you').length
          // A saved pane that has not reported holds its place as a skeleton slot: no content, no counts, no badges, not selectable.
          if (n.agent?.pending) return <g key={n.id} className="home-map-agent home-skeleton-slot" data-pending data-layout-key={nodeLayoutKey(n)} data-world-x={n.x} data-world-y={n.y} data-world-w={width} data-world-h={baseHeight} aria-hidden transform={squeezed}><rect x={n.x-width/2} y={n.y-baseHeight/2} width={width} height={baseHeight} rx={9}/></g>
          const enter = arrivals.entering(n.id)
          const beat = glyph === 'working' ? beatOf(n) : undefined // (beatOf keeps per-card state: called once per render, cached or not)
          // 477: Find's state is on the outer element (data-find); a match's body is wrapped in its lift (find.css), outside the
          // cached card, so a query never rebuilds a card.
          const findState = findStateOf(nodeLayoutKey(n)), findHit = findState === 'match' || findState === 'current'
          const openWork = workOpen
          // LeadTasks reads only the assignees' names (workOwnerName: displayName, identity name, title, pane id). It is handed
          // exactly those, not the fleet: the fleet is replaced on every tick and a lead's card would rebuild with it.
          const assignees = hostedTasks.length ? new Set(hostedTasks.flatMap(t => t.assignees)) : undefined
          const taskAgents = assignees ? agents.filter(a => a.paneId && assignees.has(a.paneId)).map(a => ({ paneId: a.paneId, displayName: a.displayName, agentIdentity: a.agentIdentity?.name ? { name: a.agentIdentity.name } : undefined, title: a.title }) as HomeAgent) : NO_AGENTS
          // 228: an unchanged card is the same element, so React skips it. Everything the element below reads is in `sig`
          // (card-cache.ts verifies that in tests); what a selection changes is on the outer element (`outer`), not in `sig`
          // (334). Not cached: the selected card (its action row), a card mid-animation
          // (pulse, entrance). A card's dependency badges read the pending notifications and project names too.
          const uncached = chosen || !!pulse || !!enter || n.kind !== 'agent'
          const badged = badgeItems.human.length > 0 || badgeItems.waits.length > 0
          const paneKeyOf = n.agent?.paneId ?? n.node?.paneId
          const sig = uncached ? '' : [dataSignature(n), work, stateLabel, name, title, subtitle, width, baseHeight, paintedHeight, JSON.stringify(lodView.place(n.id) ?? null),
            lodView.renderStop, lodView.renderZoom, lodView.stop >= STOP_FAR, lodView.relevance(n.id), lodView.delayMs(n.id), view.zoom, prominent, chief, sec, activeWorkers,
            JSON.stringify(line), JSON.stringify(portInsets), variant, cutOff, glyph,
            badgeReserve(n), JSON.stringify(squeeze ?? null), lod, painted, ownerScale, pulseOnce.has(n.id),
            beat, isStalled(work, n.agent?.activity?.latest?.observedAt ?? null, now),
            JSON.stringify(subject ?? null), openWork, JSON.stringify(laneChip), JSON.stringify(relations.get(n.id)),
            JSON.stringify(hostedTasks), hostedTasks.length ? `${now}:${selectedTask}:${JSON.stringify(taskAgents)}` : '', hostedTasks.some(t => t.id === selectedTask), !!n.agent?.paneId && taskAssignees.has(n.agent.paneId),
            n.agent?.interrupted ? now : '', paneKeyOf ? `${surfaceCounts.total[paneKeyOf] ?? 0}:${surfaceCounts.unseen[paneKeyOf] ?? 0}:${openSurfacesPane === paneKeyOf}` : '',
            prominent ? JSON.stringify(domainOf(n.projectId) ?? null) : '', badged ? `${JSON.stringify(badgeItems)}:${now}:${identityOf(notifications.pending)}:${identityOf(domains)}` : ''].join('\u0001')
          // 334 (founder, 5 Oct: freezes when he switches agent): the card's outer element carries what a SELECTION changes
          // (muted, related, wait depth, multiselected, dim, grabbing) and is rebuilt every render (attributes only); its
          // body is the cached element, keyed without the selection, so a switch no longer rebuilds every card on the map.
          const outer = (inner: React.ReactNode) => <g data-visual-selected={visualNode(n)} data-selection-dim={dimNode(n)} data-task-assignee={n.agent?.paneId && taskAssignees.has(n.agent.paneId) ? '' : undefined} data-pulse-once={pulseOnce.has(n.id) ? '' : undefined} data-beat={beat} data-stalled={!asleepCard && isStalled(work, n.agent?.activity?.latest?.observedAt ?? null, now) ? '' : undefined} key={n.id} data-group-key={n.kind === 'agent' ? headerLayoutKey('group', `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`) : undefined} className="home-map-agent home-agent-tile" data-asleep={asleepCard ? '' : undefined} data-secretary={sec ? '' : undefined} data-no-agent={n.agent?.noAgent ? '' : undefined} data-find={findState} data-find-label={findChips.has(nodeLayoutKey(n)) ? '' : undefined} data-world-x={n.x} data-world-y={n.y} data-world-w={width} data-world-h={paintedHeight} data-home-agent data-layout-key={nodeLayoutKey(n)} data-multiselected={layout.selectedKeys.has(nodeLayoutKey(n))} data-related={adjacent.has(n.id)} data-muted={!!selected && !chosen && !adjacent.has(n.id) && !flow.depth.has(n.id)} data-wait-depth={flow.depth.get(n.id)} data-role={chief === 'Lead' ? 'lead' : prominent ? 'coordinator' : 'worker'} data-selected={chosen} data-work={glyph} data-work-start={motion.start ? '' : undefined} data-motion-quiet={motion.quiet ? '' : undefined} data-transition={pulse?.kind} data-lod={squeeze ? lod : undefined} data-compress-scale={squeeze ? +squeeze.scale.toFixed(3) : undefined} transform={squeezed} data-hittable={painted} pointerEvents={painted ? undefined : 'none'} style={{cursor:layout.grabbing?'grabbing':'grab'}} role="button" tabIndex={0} aria-label={`${title}${subtitle ? ` · ${subtitle}` : ''} · ${asleepCard ? `${ASLEEP_HINT.replace(/:/, ' ·')}` : stateLabel}`} aria-pressed={chosen}
            onClick={e => { live.current.selectNode(n, e); live.current.wakeOnOpen(n) }} onDoubleClick={e => { e.stopPropagation(); if (!(e.target as Element).closest('[data-home-toggle], button, [role="button"][data-home-control]')) live.current.openCard(n) }} onKeyDown={e => { if(e.key==='Enter'){e.preventDefault();live.current.selectNode(n);live.current.wakeOnOpen(n)} }}
            onPointerEnter={e => { hoverPorts(e.currentTarget, n.id, true); hoverIntent.enter(n.id) }} onPointerLeave={e => { hoverPorts(e.currentTarget, n.id, false); hoverIntent.leave(n.id) }}
            onContextMenu={n.agent?.paneId ? e => { e.preventDefault(); e.stopPropagation(); setCanvasMenu(undefined); setAgentMenu({ node: n, screen: surfacePoint({ x: e.clientX, y: e.clientY }) }) } : undefined}>{findHit ? <g className="home-find-lift" style={liftOrigin(n)}>{inner}</g> : inner}</g>
          // 613: lookup uses data inputs; fitting runs only on a cache miss (or test verification).
          const card = () => {
          // 317 r2: a related card's mark reserves nothing (it was this inset, only while a neighbour was selected, so selecting
          // card A moved card B's rows). The mark is centred on the card's top edge instead (SelectionLayer `edge`).
          const relationReserve = 0
          const initialInterior = cardInterior({ left: n.x-width/2, right: n.x+width/2, top: n.y-baseHeight/2, bottom: n.y-baseHeight/2+paintedHeight }, tileScreen, relationReserve, portInsets)
          // 191: decided from the card, not its port bands (`iconRowHeight`). 281: from its CLASS slot, not its variant's paint, so a
          // Quiet or Asleep card keeps its provider tag and counters (a 64 px paint is under the 68 px icon-row threshold).
          const chromeRow = iconRowHeight({ left: n.x-width/2, right: n.x+width/2, top: n.y-baseHeight/2, bottom: n.y+baseHeight/2 }, CARD_OWN_SCALE, prominent, relationReserve / tileScreen)
          // 192 (Lena): only a lead draws a dedicated icon row (it always holds the project glyph and crown). A worker's
          // chrome merges into rows it already has — see `relationTrailingSlot`.
          const metaHeight = prominent ? chromeRow : 0
          const interior = chromeRow ? cardInterior({ left: n.x-width/2, right: n.x+width/2, top: n.y-baseHeight/2, bottom: n.y-baseHeight/2+paintedHeight }, tileScreen, 0, portInsets) : initialInterior
          const icons = iconRowSizes(prominent, baseHeight)

          // R-TYPE-ONE / V1 (24 Sep): the card is budgeted in its OWN units — its text scales with it — so the rows it draws
          // depend on its world size, never on zoom. Zooming out shrinks the picture; it never strips a row (case 37).
          // 317 r2 (founder, 4 Oct: "on selection, a card's content must NOT change alignment or position"): the rows are
          // budgeted as if unselected, always, so a selected card keeps every row where it was. Its actions are an overlay
          // (`.home-card-actions` below), never a row of their own.
          const budget = { laneChip: !!laneChip, tileScreen: CARD_OWN_SCALE, headerPx: metaHeight, glyphPx: STATUS_GLYPH_BOX_PX, prominent, selected: false, contentPx: interior.bottom-interior.top, floorPx: CARD_TYPE_PX.status, tasks: hostedTasks.length, subject: !!subject }
          // 281: an Asleep card is ONE row — glyph · name · since · counters (DESIGN §2) — so it is not walked down the ladder.
          const asleepRow = variant === 'asleep'
          const auxiliary = asleepRow ? { work: false, run: false, pending: false, heights: auxiliaryRows(budget, { work: false, run: false, pending: false }).heights, reservedPx: 0 } : auxiliaryRows(budget, { work: false, run: !!n.runBadges?.length, pending: !!n.agent?.pendingMove })
          const rows: CardRows = asleepRow ? { lead: 'inline', name: 'line', status: 'line', actions: 'none', lane: 'none', subject: 'none', tasks: { mode: hostedTasks.length ? 'chip' : 'none', shown: 0 } } : cardRows({ ...budget, reservedPx: auxiliary.reservedPx })
          // 332 r4 (founder, 6 Oct; supersedes 281 ALIGN-BRIEF #5's centring): the rows hang from ONE top padding, `CARD_TOP_PAD`
          // from the card's top edge, for every state and variant, so the tile, tag and name rows line up across a row of cards
          // and nothing moves when a state changes. Centring put a card without a subject lower than one with it, and gave a
          // short active card a deeper top than the asleep card beside it. The spare height is at the bottom. Only a card whose
          // rows would not fit under that padding starts higher (never above the content inset), so nothing leaves its card.
          const rowsH = asleepRow ? statusRowPx(CARD_OWN_SCALE, CARD_TYPE_PX.status) : rowsPx({ ...budget, reservedPx: auxiliary.reservedPx }, rows)
          const bodyTop = Math.max(interior.top, Math.min(n.y - baseHeight / 2 + CARD_TOP_PAD, interior.bottom - rowsH))
          const body = { ...interior, top: bodyTop, bottom: bodyTop + Math.min(rowsH, interior.bottom - bodyTop) }
          const statusCy = asleepRow ? body.top + rowsH / 2 : body.top + statusRowCentrePx({ ...budget, reservedPx: auxiliary.reservedPx }, rows)
          // 281 (ALIGN-BRIEF #4, AUDIT #6): every card's counters ride its STATUS row — the lead's too, which drew them on its
          // project row 21.8 px from the name — one height (CARD_CHIP_H), one centre line.
          const chromeY = statusCy
          // 316 (card-row-fit.ts): what the status row draws at this zoom, from widths in the card's own units at this zoom's
          // text scale, with one CARD_GAP between every two drawn elements (the HTML row and the SVG tail too). The word is never
          // cut; the detail gives way first, then the secondary chips drop whole (surfaces → workers → work), then "since", then
          // the tasks chip's word; the tasks count and ⧗/✋ never drop (316 r2). Before 316, the growing word and "since" pushed
          // the counters under the SVG tail.
          // 332: the ⧗/✋ pills and the surfaces glyph are the card chip; their counts grow with the row's text multiplier `k`.
          const depsAt = (k: number, gap: number) => chromeRow ? Math.max(0, (badgeSlotWidth(badgeItems.human.length, badgeItems.waits.length, k, gap) || BADGE_INSET) - BADGE_INSET) : 0
          // 405: a bare counter leads with the chip's pad (card-align.css), the surfaces glyph in the SVG tail too: its slot is
          // the painted width plus that pad, so its icon sits one gap + one pad after its neighbour like the work and tasks icons.
          const surfAt = (k: number) => { const w = chromeRow ? surfacesW(n, k) : 0; return w ? w + CARD_CHIP.pad - 1 : 0 } // − 1: the painted width's ring px lies in the pad
          const relationOnRow = !!(chromeRow && relationReserve && !prominent)
          const relW = relationOnRow ? Math.max(10, icons.secondary * tileScreen) / tileScreen : 0
          const plainStatus = !cutOff && !n.agent?.noAgent
          const laneText = laneChip && rows.lane === 'row' ? laneChipText(laneChip, body.right - body.left) : null
          const role = sec ? secretaryTag(splitCardTitle(title).name) : n.pairedWith ? null : cardRole(title, prominent)
          const cardProvider = n.agent?.activity?.latest?.provider ?? (FEATURES.antigravity && n.agent?.kind === 'antigravity' ? 'antigravity' : undefined)
          const provider = !prominent && chromeRow > 0 ? cardProvider : undefined
          const nameFit = nameRowFit(title, body.right - body.left, textK.name, role, !!n.pairedWith || (PAIRED_ON_PARTNER && !!n.pairs?.length), provider ? (FEATURES.officialProviderMarks ? 12 : 34) : 0, sec ? SECRETARY_MARK_W : 0)
          const roleLabel = role && nameFit.shown.has('role') ? role : null
          const crownHidden = prominent && !leadCrownFits(title, width, textK.name)
          // The status row's items at a text scale `k` (the word, detail and "since" grow with it; chips and pills don't).
          const statusItemsAt = (k: number, tasksUnit: boolean, gap: number): RowItem[] => {
            const statusPx = CARD_TYPE_PX.status * k, metaPx = CARD_TYPE_PX.meta * k // 332: the word is T2, detail and "since" T3
            const items: RowItem[] = [...(asleepRow ? [{ id: 'card-relation', w: 12, keep: true }] : []), { id: 'glyph', w: STATUS_GLYPH_BOX_PX, keep: true },
              asleepRow ? { id: 'name', w: textPx(splitCardTitle(title).name, CARD_TYPE_PX.name, true), keep: true, min: nameMinPx(splitCardTitle(title).name, CARD_TYPE_PX.name) } : { id: 'word', w: textPx(plainStatus ? line.word : stateLabel, statusPx, CARD_WEIGHT_STATE), keep: true },
              // 707 D: a compact (protected) row keeps its visible word when the agent is at a limit or needs sign-in: the row is the only card the lead has.
              ...(asleepRow && n.agent?.reportBlock ? [{ id: 'word', w: textPx(line.word, statusPx, CARD_WEIGHT_STATE), keep: true }] : [])]
            if (plainStatus && line.text) items.push({ id: 'detail', w: textPx(`· ${line.text}`, metaPx) + statusPx * .35, min: DETAIL_MIN, shrinkFirst: true })
            // The age is the one text that may go (founder brief, 4 Oct): first, and only on a row that can't hold everything at design size.
            if (plainStatus && line.since) items.push({ id: 'since', w: textPx(line.since, metaPx), rank: 0 })
            if (activeWorkers > 0) items.push({ id: 'workers', w: CARD_CHIP.pad + iconCountPx(activeWorkers, k), rank: 2 })
            if (!asleepRow && workOpen > 0) items.push({ id: 'work', w: CARD_CHIP.pad + iconCountPx(workOpen, k), rank: 3 })
            // The tasks count is an essential, like the word and ⧗/✋: it never drops; its "task/tasks" word may.
            if (!asleepRow && rows.tasks.mode === 'chip') items.push({ id: 'tasks', w: tasksChipPx(hostedTasks.length, tasksUnit, k) - CARD_CHIP.pad, keep: true }) // 405: its pad leads only
            if (relW) items.push({ id: 'relation', w: relW, keep: true })
            const surfW = surfAt(k), depsW = depsAt(k, gap)
            if (surfW) items.push({ id: 'surfaces', w: surfW, rank: 1 })
            if (depsW) items.push({ id: 'deps', w: depsW, keep: true })
            return items
          }
          // 316 r2 (founder, 4 Oct: "zooming out it shouldn't lose the icons and the info"; "A · scaled card" on judge
          // 316-compact-essentials): no element is dropped to make room for text that grew. The status text takes the largest
          // ramp step (card-zoom.ts) at which the whole row still fits, down to `statusMinScale`. Below 70 % this layout is
          // frozen and scaled with the card.
          // PM ruling (4 Oct): gain the room first by drawing the tasks chip as icon + number and tightening the gaps to the
          // minimum token; only then step the text down, never under `statusMinScale` (the word reads ≥ 9 px down to 70 %).
          // A row that still can't hold everything there gives up the age (it stays in the row's tooltip); below, see r3 Fix 2.
          const statusRoom = body.right - body.left, kMin = Math.min(textK.state, statusMinScale(view.zoom))
          const tries: Array<{ unit: boolean; gap: number }> = [{ unit: true, gap: CARD_GAP }, { unit: false, gap: CARD_GAP }, { unit: false, gap: CARD_GAP_MIN }]
          // 316 r3 (Timo Y., VERDICT-r2 Fix 1): the detail is `shrinkFirst` and gives way by design, so a pick is accepted when
          // every OTHER item is drawn. Requiring the detail too rejected every "Needs you · approve" row and switched the ramp off.
          const keeps = (items: RowItem[], f: RowFit, spare: (i: RowItem) => boolean) => items.every(i => i.shrinkFirst || spare(i) || f.shown.has(i.id)) && f.used <= statusRoom + 1e-6
          let pick = { k: kMin, unit: false, gap: CARD_GAP_MIN }
          search: for (let k = textK.state; k >= kMin - 1e-9; k -= TEXT_SCALE_STEP) for (const t of tries) {
            const items = statusItemsAt(k, t.unit, t.gap), f = fitRow(statusRoom, items, t.gap)
            if (keeps(items, f, () => false)) { pick = { k, ...t }; break search }
          }
          // 316 r3 (the agent, Fix 2 "B": the founder's rule — no icon or count is ever dropped — beats the 9 px floor): if even
          // the floor pick would drop a count once the age has gone, the text steps on down toward its design size, tight gaps
          // and the chip's bare count, until every icon and count fits.
          const age = (i: RowItem) => i.id === 'since'
          const keepsCounts = (k: number, unit: boolean, gap: number) => { const items = statusItemsAt(k, unit, gap); return keeps(items, fitRow(statusRoom, items, gap), age) }
          if (!keepsCounts(pick.k, pick.unit, pick.gap)) for (let k = pick.k - TEXT_SCALE_STEP; k >= 1 - 1e-9; k -= TEXT_SCALE_STEP)
            if (keepsCounts(k, false, CARD_GAP_MIN)) { pick = { k, unit: false, gap: CARD_GAP_MIN }; break }
          const kState = pick.k, tasksBare = !pick.unit && !asleepRow && rows.tasks.mode === 'chip', rowGap = pick.gap
          const statusFit = fitRow(statusRoom, statusItemsAt(kState, pick.unit, rowGap), rowGap)
          const depsW = depsAt(kState, rowGap), surfW = surfAt(kState)
          // The SVG tail, right to left from the interior's right edge: ⧗/✋, surfaces, the relation mark; CARD_GAP apart.
          const surfShown = statusFit.shown.has('surfaces')
          const tailBadges = (depsW || 0) + (surfShown ? surfW + (depsW ? rowGap : 0) : 0)
          const tailAll = tailBadges + (relW ? relW + (tailBadges ? rowGap : 0) : 0)
          const rowRelation = chromeRow && relationReserve ? (prominent ? relationRowSlot(body, metaHeight, tileScreen, icons.secondary) : relationTrailingSlot(interior, statusCy, tileScreen, icons.secondary, (tailBadges ? tailBadges + rowGap : 0) * tileScreen)) : undefined
          const trailingPad = chromeRow && tailAll ? tailAll + rowGap : 0
          if (rowRelation && lod === 'full' && (lodView.place(n.id)?.rep ?? 'card') === 'card') relationRowAt.set(n.id, { dx: (rowRelation.cx-(n.x-width/2))*tileScreen, dy: (rowRelation.cy-(n.y-baseHeight/2))*tileScreen, px: rowRelation.px * view.zoom / CARD_LAYOUT_ZOOM })
          // 281: the hosted-tasks chip is a COUNTER, so it rides the status row with the others (ALIGN-BRIEF #4; it was a 4th row
          // 18 px below); rows and the count header keep their own section. 272: "Show all" opens the tasks drawer.
          const tasksOf = (mode: CardRows['tasks']['mode']) => <LeadTasks tileScreen={CARD_OWN_SCALE} rows={hostedTasks} mode={mode} unit={!tasksBare} shown={rows.tasks.shown} agents={taskAgents} now={hostedTasks.length ? now : 0}
            narrow={!prominent} selectedId={hostedTasks.length ? selectedTask : undefined}
            onSelect={row => { selectTask(t => row.id === t ? undefined : row.id); selectLink(undefined) }}
            onOpenInWork={row => { const first = live.current.orderedWork.find(w => row.workRowIds.includes(w.id)); if (first) live.current.selectWork(first) }}
            onHover={(row, at) => setTaskTip(row && at ? { row, x: at.x, y: at.y } : undefined)}
            hostName={n.title} opensIn="drawer" onShowAll={() => live.current.openTasksFor(n.agent?.paneId)} />
          return <g className="home-enter-scale" data-enter={enter ? enter.quiet ? 'quiet' : '' : undefined} style={enter ? { ['--enter-delay' as string]: `${enter.delayMs}ms` } : undefined}>
            <LodAgent id={n.id} cx={n.x} cy={n.y} cardW={width} cardH={baseHeight} place={lodView.place(n.id)} stop={lodView.renderStop} zoom={lodView.renderZoom} relevance={lodView.relevance(n.id)} delayMs={lodView.delayMs(n.id)} title={title} shortName={name} working={glyph === 'working'} lead={prominent} screenZoom={view.zoom} relationInset={relationReserve} edgeInsets={portInsets} glyph={(x, y, r, f) => <StateGlyph work={glyph} x={x} y={y} r={r} factor={f} />} corner={(x, y, f) => humanBadge(n, x, y, f / view.zoom)} tail={(x, y, f) => surfacesBadge(n, x, y, 1 / f)} tailPx={surfacesSlot(n)} cornerPx={badgeSlotWidth(badgeItems.human.length,badgeItems.waits.length)} squeezed={lod === 'full' ? undefined : lod}>
            <rect className="home-map-halo home-worker-surface" x={n.x-width/2} y={n.y-baseHeight/2} width={width} height={paintedHeight} rx={9}/>
            {pulse?.kind==='arrival' && <rect key={pulse.token} className="home-map-pulse" data-kind="arrival" x={n.x-width/2} y={n.y-baseHeight/2} width={width} height={paintedHeight} rx={9}/>}
            {pulse?.kind==='accepted' && <rect key={pulse.token} className="home-node-settle" x={n.x-width/2} y={n.y-baseHeight/2} width={width} height={paintedHeight} rx={9}/>}
            {squeeze && lodView.renderStop === STOP_NEAR && <g className="home-compress-dot" data-shown={lod === 'dot'} aria-hidden><rect x={n.x-width/2} y={n.y-baseHeight/2} width={width} height={baseHeight} rx={baseHeight/2}/><StateGlyph work={glyph} x={n.x} y={n.y} r={baseHeight*.26} factor={view.zoom}/></g>}
            <foreignObject className="home-tile-body" x={body.left} y={body.top} width={body.right-body.left} height={body.bottom-body.top}>
              <div className="home-tile-content" data-polish-card data-variant={variant} data-prominent={prominent} data-chosen={chosen} data-rows-lead={rows.lead} data-rows-status={rows.status} data-rows-actions={rows.actions} data-rows-tasks={rows.tasks.mode} data-text-grow={textK.name > 1 || textK.subject > 1 || kState > 1 || undefined} data-within={hostedTasks.some(t => t.id === selectedTask) ? '' : undefined} style={{ ['--k-name' as string]: textK.name, ['--k-subject' as string]: textK.subject, ['--k-state' as string]: kState, ['--icon-primary' as string]: `${icons.primary}px`, ['--icon-secondary' as string]: `${icons.secondary}px`, ['--icon-gap' as string]: `${ICON_ROW_GAP}px`, ['--badge-reserve-px' as string]: `${badgeReserve(n)}px`, ['--meta-h' as string]: `${metaHeight}px`, ['--meta-pad-left' as string]: `${rowRelation && 'reserve' in rowRelation ? rowRelation.reserve : 0}px`, ['--trailing-pad' as string]: `${trailingPad}px`, ['--row-gap' as string]: `${rowGap}px`, ['--tile-owner-scale' as string]: ownerScale, ['--status-floor' as string]: lodView.stop >= STOP_FAR ? '11px' : '12px' }}>
                {metaHeight > 0 && <div className="home-card-metadata">{prominent && <><ProjectIdentity project={domainOf(n.projectId)} fallbackName={n.project} showName={false}/>{chief==='Lead' ? <span className="home-map-label home-lead-tag" role="img" aria-label="Lead"><span className="home-lead-tag-caps">Lead</span></span> : <HomeIcon id="lead" size={12} label="Runs a graph"/>}</>}{cardProvider&&<ProviderTile provider={cardProvider}/>}</div>}
                {!asleepRow && <strong className="home-map-name" title={title}>{sec && <SecretaryMark />}<span className="home-card-name-text" data-crown-hidden={crownHidden ? '' : undefined}><CardName title={title}/></span>{roleLabel && (sec ? <SecretaryTag label={roleLabel} /> : <span className="home-map-label home-card-role-label" title={roleLabel}>{roleLabel}</span>)}<CardRelation relations={relations.get(n.id)} itemKey={nodeLayoutKey(n)} /><PairedGlyph n={n} /><RunGlyph glyph={n.runGlyph} reserve />{provider && <ProviderTile provider={provider}/>}</strong>}
                {/* DESIGN-card-sizing (founder, 21 Sep): "for working agents it should be useful to see what they're
                    actually working on". One line, above the status; the full text is the tooltip and the aria-label;
                    never a guess — `subjectOf` returns nothing rather than a stale tab title. */}
                {rows.subject === 'line' && subject && <div className="home-tile-subject" data-source={subject.source} title={subject.full} aria-label={`Working on ${subject.full}`}>{subject.text}</div>}
                <div className="home-map-state home-tile-state" data-interrupted={cutOff ? '' : undefined} title={asleepCard ? `${ASLEEP_HINT}${n.agent?.interrupted?.reason ? ` Interrupted: ${n.agent.interrupted.reason}.` : ''}` : (n.agent && availabilityTitle(n.agent)) || line.full || undefined} aria-label={(a => asleepCard ? `${a} · its conversation is saved; click to wake` : a)(n.agent?.activity?.compaction?.status === 'compacting' ? 'Compacting · indeterminate (provider reports no percent)' : work === 'waiting' || stateLabel === line.word ? line.full : `${stateLabel} · ${line.full}`)}>{cutOff ? <InterruptedIcon size="xs" className="sidebar-interrupted-glyph" aria-hidden /> : <Glyph work={glyph} fit/>}{asleepRow && <strong className="home-map-name home-tile-asleep-name" title={title}><span className="home-card-name-text"><CardName title={title}/></span></strong>}{asleepRow && <CardRelation relations={relations.get(n.id)} itemKey={nodeLayoutKey(n)} />}{cutOff ? (cut => <><span className="home-tile-word" data-cut="" title={`${n.agent!.interrupted!.reason} — ${n.agent!.interrupted!.continue?.status === 'parked' || n.agent!.interrupted!.continue?.status === 'queued' ? n.agent!.interrupted!.continue.detail : 'Continue from the status bar chip'}`}>{stateLabel}</span>{cut && <span className="home-tile-since" data-sep="">{cut}</span>}</>)(sinceShort(n.agent!.interrupted!.cutAt, now)) : n.agent?.noAgent ? <><span className="home-tile-what">Lead · no agent running</span>{line.since && <span className="home-tile-since" data-sep="">{line.since}</span>}{(a => <><button type="button" className="home-tile-wake" data-home-control aria-label={`Open ${title}'s terminal`} onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); live.current.onAgent(a) }}>Open</button>{a.paneId && <button type="button" className="home-tile-wake" data-home-control aria-label={`Resume ${title}'s conversation…`} title="Find this project's conversation with this title, then pick one to resume" onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); setResumeFor({ paneId: a.paneId!, name: title }) }}>Resume…</button>}</>)(n.agent)}</> : <><span className={asleepRow && !n.agent?.reportBlock ? 'sr-only' : 'home-tile-word'} data-compact-block={asleepRow && n.agent?.reportBlock || undefined}>{line.word}</span>{line.text && statusFit.shown.has('detail') && <span className="home-tile-what" data-sep="">{line.text}</span>}{line.since && statusFit.shown.has('since') && <span className="home-tile-since" data-sep="">{line.since}</span>}</>}<IconCount icon="worker" n={statusFit.shown.has('workers') ? activeWorkers : 0} label={`${activeWorkers} ${activeWorkers===1?'worker':'workers'} working`}/>{(asleepRow || statusFit.shown.has('work')) && workBadge(n)}{rows.tasks.mode === 'chip' && (asleepRow || statusFit.shown.has('tasks')) && tasksOf('chip')}</div>
                {auxiliary.pending && n.agent?.pendingMove && (pm => {
                  // §18: icons, names only as text. Move glyph + account glyph + the target's name;
                  // a hand while the founder has to confirm; nothing to cancel once it is moving.
                  const aria = pm.status === 'awaiting-confirm' ? `${pm.requestedByTitle ?? 'An unnamed agent'} asks to move it to ${pm.toLabel}; waits on your confirmation`
                    : pm.status === 'moving' ? `Moving to ${pm.toLabel} now${pm.waitingOn ? `; ${pm.waitingOn}` : ''}` : `Moves to ${pm.toLabel} at its next idle boundary${pm.waitingOn ? `; ${pm.waitingOn}` : ''}; gives up at ${new Date(pm.expiresAt).toLocaleTimeString()}`
                  return <div className="home-tile-pending-move" style={{height:auxiliary.heights.pending}} data-status={pm.status} role="group" aria-label={aria} title={aria}>
                    <AccountMoveIcon size="xs" className="home-tile-pending-move-glyph" aria-hidden />
                    {pm.status === 'awaiting-confirm' && <HandIcon size="xs" className="home-tile-pending-move-hand" aria-hidden />}
                    <AccountIcon size="xs" className="home-tile-pending-move-account" aria-hidden />
                    <span className="home-tile-pending-move-name">{pm.toLabel}</span>
                    {pm.status !== 'awaiting-confirm' && pm.waitingOn && <span className="home-tile-pending-move-why">{pm.waitingOn}</span>}
                    {pm.status !== 'moving' && <button type="button" className="home-tile-pending-move-cancel" data-home-control aria-label={`Cancel the move to ${pm.toLabel}`} onPointerDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();if(n.agent?.paneId)void cancelPendingMoveWithToast(n.agent.paneId)}}>Cancel</button>}
                  </div>
                })(n.agent.pendingMove)}
                
                {/* founder.137: the tasks this card hosts. `rows.tasks` is the BUDGET's answer — how many fit at this
                    card's class size — so a task arriving or leaving changes what is drawn inside the box and never
                    the box. `onRequestMoreRoom` is deliberately absent until the manual resize factor lands (the agent
                    p2): until then `+N more` opens the list in the overlay, which changes no geometry at all. */}
                {tasksOf(rows.tasks.mode === 'chip' ? 'none' : rows.tasks.mode)}
                <RunBadge badges={auxiliary.run ? n.runBadges : undefined} onOpen={runId => { const run = live.current.runs.find(r => r.runId === runId); if (run) live.current.onRun(run) }} />
                {laneChip && laneText && <div className="home-lane-chip-row"><span className="home-lane-chip" data-tone={laneChip.tone} title={laneChip.full} aria-label={laneChip.full}><svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="4" fill="none" stroke="currentColor" strokeWidth="1" /></svg><span>{laneText}</span></span></div>}
              </div>
            </foreignObject>
            {/* 191: the badge slot's right edge IS the interior's right edge — the same edge the row's `paddingRight` reserve is
                measured from. It was `right − 6 − port band`, 7.6 px further in than the reserve when a right port existed. */}
            {chromeRow > 0 && humanBadge(n, interior.right+BADGE_INSET, chromeY, ownerScale, 1, CARD_CHIP_H, kState, rowGap)}
            {/* r5: before the dependency badges' slot. 405: its count ends ON the slot's right edge (it stopped 1 px short, a
                leftover of the glyph-last badge whose ring painted there), so alone it ends under the provider mark. */}
            {chromeRow > 0 && surfShown && surfacesBadge(n, interior.right-(depsW?depsW+rowGap:0), chromeY, 1, kState)}
            {/* 317 r2: the selected card's actions are an overlay in space every card keeps: a "···" pill at the card's
                bottom edge, keeping a 2 px seam below the content (including baseline rounding), and, while open, a
                panel over the card. Nothing on the card moves when it appears or opens. */}
            {chosen && (open => { const top = n.y-baseHeight/2, bottom = top+paintedHeight, stop = (e: SyntheticEvent) => e.stopPropagation(), keep = { onPointerDown: stop, onClick: stop, onWheel: stop, onKeyDown: (e: ReactKeyboardEvent) => { e.stopPropagation(); if (e.key === 'Escape') setMoreOpen(undefined) } }
              return <g className="home-card-actions" data-open={open || undefined}>
                {open && <foreignObject x={n.x-width/2} y={top} width={width} height={paintedHeight} data-home-control {...keep}><section className="home-card-actions-panel" aria-label="Selected agent" data-more=""><div className="home-inline-row" role="menu" aria-label={`Actions for ${title}`}>{primaryActions}{secondaryActions}</div></section></foreignObject>}
                <foreignObject x={interior.right-CARD_MORE.w} y={Math.max(bottom-CARD_MORE.h/2, body.bottom+2)} width={CARD_MORE.w} height={CARD_MORE.h} data-home-control {...keep}><button type="button" className="home-card-more" aria-haspopup="menu" aria-expanded={open} aria-label={`Actions for ${title}`} title="Actions" onClick={()=>setMoreOpen(open ? undefined : n.id)}>···</button></foreignObject>
              </g> })(moreOpen === n.id)}
            </LodAgent>
            </g>
          }
          return outer(uncached ? card() : cardCache.get(n.id, sig, card))
        }))}
        {/* Removed agents leave with the enter animation reversed: a ghost of the card at its last box, gone after 220 ms. */}
        {arrivals.leaving.map(l => <g key={`leaving:${l.id}`} className="home-map-agent home-leave-ghost" data-leaving aria-hidden><g className="home-enter-scale"><rect x={l.x-112} y={l.y-44} width={224} height={88} rx={9}/></g></g>)}
        {/* Related marks own reserved card space and must paint above opaque compact surfaces. */}
        <SelectionLayer layer="related" zoom={view.zoom} frames={[]} related={[...relations].flatMap(([id,list])=>{const n=model.nodes.find(v=>v.id===id);if(!n||visualNode(n)||n.kind==='agent'||n.kind==='node')return [];const key=nodeLayoutKey(n),c=n.kind==='group'?containers.find(v=>v.key===key):undefined;const box=c??contentBox(n),row=c?undefined:relationRowAt.get(id);return [{id,key,relations:list,container:!!c,edge:false,chromeInsets:portInsetsFor(id),box,row:row&&{x:box.left+row.dx/CARD_LAYOUT_ZOOM,y:box.top+row.dy/CARD_LAYOUT_ZOOM,px:row.px}}]})} />
        {/* Headers sit above cards in hit order: a card dropped over its own header never makes the header ungrabbable. */}
        {model.groups.filter(g => !g.reserve).map(g => g.kind === 'project'
          ? (({ scale: headerScale, text: headerText }, hr) => hr && <foreignObject data-visual-selected={visualSelection.keys.has(headerLayoutKey(g.kind, g.key))} data-layout-key={headerLayoutKey(g.kind, g.key)} data-layout-group key={g.key} x={hr.left} y={hr.top} width={hr.right - hr.left} height={hr.bottom - hr.top} data-home-control>
              <ContainerHeader level="project" className="home-map-project-header" 
                /* 368: live groups with no place yet in a project arranged under 368 (no free room inside it): listed here, never drawn over a sibling; Arrange gives each its box. r6: always visible, whatever the header's metadata does. */
                always={<>{(u => u?.length ? <button type="button" className="home-slot-more home-slot-more-inline home-slot-always" data-unplaced={g.key} data-needs={u.some(x => x.needs > 0) || undefined} data-home-control aria-label={SLOT_COPY.unplacedAria(u.reduce((n, x) => n + x.awake, 0), u.length, g.title)} title={SLOT_COPY.unplacedTitle(u.length, g.title)} aria-haspopup="dialog" aria-expanded={moreDrawer?.group === `${g.key}::@unplaced`} onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); const anchor = e.currentTarget; setMoreDrawer(d => d?.group === `${g.key}::@unplaced` ? null : { group: `${g.key}::@unplaced`, title: g.title, anchor }) }}>{chipCount(SLOT_COPY.unplaced(u.reduce((n, x) => n + x.awake, 0), u.length))}</button> : undefined)(g.unplaced)}
                  {/* 665: a project with a folder always offers another agent on its own frame (the A tool's popover, opened here);
                      the overview's "Start an agent" is gone once the project has one, and the palette's A is unlabelled. */}
                  {g.projectId && <button type="button" className="home-project-add-agent" data-add-agent={g.key} data-home-control aria-label={`Add an agent to ${g.title}`} title={`Add an agent to ${g.title} · or press A and click inside it`} aria-haspopup="dialog" onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); addAgentIn(g.key, { x: r.right, y: r.bottom }) }}><span aria-hidden>+</span><span>Agent</span></button>}</>} zoom={view.zoom} width={hr.right-hr.left} height={hr.bottom-hr.top} data-lod-counts={lodView.titleCounts} data-lod-title={headerText !== g.title ? 'short' : undefined} related={relatedCounts.get(headerLayoutKey(g.kind, g.key))} hs={headerScale} style={{ height: `${hr.bottom-hr.top}px` }}>
                {/* A project has no collapse control: slot 1 is its icon (identity), where a group's chevron sits; the grip is the last slot. */}
                <span className="home-container-grab" role="button" tabIndex={0} aria-label={`Select and move project ${g.title}`} title="Click to select · drag to move" onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();layout.selectContainer(headerLayoutKey(g.kind,g.key))}}}>{g.key === 'external' ? <span className="project-identity-name">{headerText}</span> : <ProjectIdentity project={domainOf(g.projectId)} fallbackName={g.title} displayName={headerText} />}</span>
                {/* 683 (founder: "there's no point to have it"): no "Ask the Secretary" here; the Secretary is always a card (fold-rule.ts). */}
                {/* 458: a pinned project says so on its frame (Arrange keeps it where it is); a click unpins it. */}
                {constraints.pinned.has(`project:${g.key}`) && <button type="button" className="home-project-pin" data-home-control aria-label={`${g.title} is pinned: Arrange keeps it here. Unpin`} title="Pinned: Arrange keeps it here · click to unpin" onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); toggleConstraint('pinned', `project:${g.key}`) }}><HomeIcon id="scope" size={12} tone="muted" /></button>}
                {!!g.hiddenActiveRuns || g.runsExpanded && (g.activeRunTotal ?? 0) > 6 ? <button className="home-project-more" data-home-control aria-expanded={!!g.runsExpanded} onClick={() => { setCamera(currentView.current); setExpandedProjects(toggle(expandedProjects, g.key)) }}>{g.runsExpanded ? 'Show fewer active runs' : `+${g.hiddenActiveRuns} active runs not shown`}</button> : null}
                {/* 485 A3 (AUDIT.md): three clusters in reading order — the state counters, the capacity (☾, no lead), the Git chip —
                    then Pulse, a button; header-row.css spaces the clusters. Tab order follows.
                    A v2: working and waiting are the Home icon set's dot and hourglass, the glyphs a group's counts and the ⧗ pill
                    draw beside them (the map's state glyphs drew a 2 px ring and a smaller, barless hourglass). */}
                {g.tally && <span className="home-map-tally" aria-label={`${g.title} work`}>{(['failed', 'waiting', 'working', 'review', 'accepted', 'pending'] as const).filter(k => g.tally![k]).map(k => k === 'working'
                  ? <button key={k} type="button" data-work={k} data-home-control data-home-toggle className="home-map-tally-pick" title={`${WORK_STATE_LABEL[k]} · click selects them`} aria-label={`Select ${g.tally![k]} working in ${g.title}`} onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); pickCount(n => n.projectKey === g.key, 'working', e) }}><HomeIcon id="working" size={12} />{g.tally![k]}</button>
                  : <span key={k} data-work={k} title={WORK_STATE_LABEL[k]}>{k === 'waiting' ? <HomeIcon id="waiting" size={12} /> : <Glyph work={k} size={12} />}{g.tally![k]}</span>)}</span>}
                <DependencyBadges human={humanByKey.get(`project:${g.key}`) ?? []} waits={waitsByKey.get(`project:${g.key}`) ?? []} scope={g.title} now={now} {...badgeHandlers} onOpenAll={revealHomeWork}/>
                {/* 211: a project with no lead offers one, on the human's click only (no silent auto-promotion). */}
                {/* 319 (option B): the project's sleepers that are off the map, behind one moon chip; its drawer is an overlay. */}
                {(d => d && d.asleep.length + d.archived.length > 0 && <ProjectAsleepChip project={g.title} asleep={d.asleep.length} idle={d.asleep.filter(a => !a.asleep).length} archived={d.archived.length} groups={compactNow(g.key) ? new Set(d.asleep.map(asleepGroupKey).filter(k => !drawnGroupKeys.has(k))).size : 0} open={asleepDrawer?.project === g.key} onToggle={anchor => setAsleepDrawer(o => o?.project === g.key ? null : { project: g.key, title: g.title, anchor })} />)(asleepByProject.get(g.key))}
                {g.noLead && <span className="home-project-no-lead" title="No lead · right-click an agent → Make lead">no lead</span>}
                {/* 261: the project's Git chip (branch · dirty · ↑↓), in the header's metadata; nothing for a non-repo. */}
                {g.key !== 'external' && <GitChip path={domainOf(g.projectId)?.projectPath} variant="map" />}
                {/* 360: the project's Pulse chip (nothing until it has threads); its counts are its own store's, never the map's. */}
                {g.key !== 'external' && <PulseChip projectId={g.projectId} title={g.title} forYou={(humanByKey.get(`project:${g.key}`) ?? []).length} />}
              </ContainerHeader>
            </foreignObject>)(headerFitOf(g), projectHeaderSlot(g.key))
          // Group strips are drawn at EVERY stop (founder, 16 Sep: titles never dropped); only the mock Far style swaps in its chip.
          : far && !g.collapsed && lodView.farStyle === 'mock' ? <LodGroupChip key={g.key} x={(g.x ?? 0) + 24} y={g.y - 4} zoom={view.zoom} stop={lodView.stop} title={g.title} working={g.activity?.active ?? g.working ?? 0} idle={g.activity?.idle ?? 0} glyph={(w, x, y, r) => <StateGlyph work={w} x={x} y={y} r={r} />} /> : (folded => /* a collapsed group is only its header, so it draws at every zoom */ <foreignObject data-visual-selected={folded ? visualNode(folded) : visualSelection.keys.has(headerLayoutKey(g.kind, g.key))} data-selection-dim={folded ? dimNode(folded) : undefined} data-layout-key={headerLayoutKey(g.kind, g.key)} data-layout-group data-collapsed={!!g.collapsed} data-find={g.collapsed && g.foundPanes?.length ? (findCurrentPane && g.foundPanes.includes(findCurrentPane) ? 'current' : 'match') : undefined} key={g.key} {...(r => ({ x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top }))(groupHeaderRect(g))} data-home-control>
              {/* One strip for both states: a collapsed group is this header and nothing else. */}
              <ContainerHeader level="group" className="home-map-group-header" 
                /* 368 r6: a full slot's paging chip is not optional metadata: it stays visible and clickable at every header size. */
                always={(o => !o && !g.leadership && !g.collapsed && hiddenOf(g.key).length > 0 ? hiddenChip(g) : o && !o.pages && !g.collapsed ? listChip(g, o) : o?.pages && !g.collapsed ? <button type="button" className="home-slot-more home-slot-more-inline home-slot-always" data-slot-page={g.key} data-page={o.page} data-needs={o.needs > 0 || undefined} data-found={o.found || undefined} data-home-control aria-label={SLOT_COPY.pageAria(g.leadership ? 'Leads' : g.title, (o.page ?? 0) + 1, o.pages, o.n, o.needs)} title={SLOT_COPY.pageTitle(g.leadership ? 'Leads' : g.title, o.n)} aria-expanded={o.listed ? moreDrawer?.group === `${g.key}::@listed` : undefined} onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); const anchor = e.currentTarget, listKey = `${g.key}::@listed`, last = (o.page ?? 0) + 1 >= o.pages!
                // One click: the next page; after the last one, the list of those no page can hold (a pair in a box too small for it and its partner); then round again.
                if (moreDrawer?.group === listKey) { setMoreDrawer(null); setSlotPages(p => ({ ...p, [g.key]: 0 })) }
                else if (last && o.listed) setMoreDrawer({ group: listKey, title: g.leadership ? 'Leads' : g.title, anchor })
                else setSlotPages(p => ({ ...p, [g.key]: ((o.page ?? 0) + 1) % o.pages! })) }}>{chipCount(FIND_COPY.withFound(SLOT_COPY.page(o.n, o.needs, o.page ?? 0, o.pages), o.found))}</button> : undefined)(g.overflow)} zoom={view.zoom} width={groupHeaderRect(g).right-groupHeaderRect(g).left} height={groupHeaderRect(g).bottom-groupHeaderRect(g).top} collapsed={!!g.collapsed} hs={collapsedTitleScale(view.zoom, groupLabel(g, soleGroups), g.collapsed ? collapsedGroupBox(g.x ?? 0, g.y, g.width).right - (g.x ?? 0) - 32 : headerWidthOf(g), activityIconItems(g.activity ?? { total: g.total ?? 0, active: 0, idle: 0, unknown: 0 }).filter(i => i.n).length)} related={relatedCounts.get(headerLayoutKey(g.kind, g.key))} data-skeleton={g.pending && !g.activity?.total ? '' : undefined} data-pending={g.pending || undefined} data-surfaced={g.surfaced ? '' : undefined}>
                {/* 201: slot 1 is reserved here for every group; the collapse control itself draws in the top layer below
                    (`home-group-chevrons`) so links, cards, halos, ports and packets can never cover it. */}
                <span className="home-header-slot" aria-hidden />
                {/* Slot 2: the group's own glyph, the same one the sidebar tree uses (152 §3). */}
                <GroupIcon name={g.leadership ? 'Lead' : g.title} size="xs" className="home-map-group-glyph" aria-label={`${groupLabel(g, soleGroups)} group`} role="img" />
                <span className={`home-container-grab${folded ? ' home-collapsed-group' : ''}`} data-selected={folded ? selected === folded.id : undefined} data-related={folded ? adjacent.has(folded.id) || flow.depth.has(folded.id) : undefined} role="button" tabIndex={0} aria-pressed={folded ? selected === folded.id : undefined} aria-label={folded ? `Collapsed ${activitySentence(g.activity ?? { total: g.total ?? 0, active: 0, idle: 0, unknown: 0 }, g.title)}` : `Select and move group ${g.title}`} title={`Click to select group ${g.title} in ${model.groups.find(p=>p.kind==='project'&&p.key===g.projectKey)?.title??'its project'} · drag to move`} onClick={() => folded ? selectNode(folded) : layout.selectContainer(headerLayoutKey(g.kind,g.key))} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();if(folded)selectNode(folded);else layout.selectContainer(headerLayoutKey(g.kind,g.key))}}}>
                  <span className="home-map-group-name" data-short={groupLabel(g, soleGroups).length < 8 && !g.found || undefined} title={g.title}>{groupLabel(g, soleGroups)}{g.found ? ` · ${FIND_COPY.found(g.found)}` : ''}</span>
                  <span className="home-map-group-counts">{/* 357 (founder, 4 Dec: a red "!" with a 1, then the hand chip with a 1): the hand chip beside these counts is the group's Needs-you mark, with its list; the counts no longer say it a second time in a second shape and colour. */}<IconRow items={activityIconItems(g.activity ?? { total: g.total ?? 0, active: 0, idle: 0, unknown: 0 }).filter(i => i.icon !== 'needs-you' || !groupBadgeItems(g.key, g.leadership, g.projectKey).human.length)} subject={g.leadership ? 'Leads' : g.title} onPick={(icon, _n, e) => pickCount(n => n.projectKey === g.projectKey && (g.leadership ? !!n.leadership : !n.leadership && `${n.projectKey}::${n.agent?.group?.trim() || 'Ungrouped'}` === g.key), icon as 'working' | 'monitoring' | 'starting' | 'waiting' | 'idle' | 'no-updates', e, headerLayoutKey('group', g.key))}/>{/* 331 r2: a full Leads slot keeps every cell for a lead (its main lead always among them); the rest ride in this chip. */}{!g.leadership && !!retired?.[g.key] && <IconCount icon="archived" n={retired[g.key]} label={`${retired[g.key]} retired in ${g.title}`} />}{!g.leadership && !!asleepFolded?.[g.key] && (asleepShown ? asleepShown(g.key) : !!asleepExpanded?.has(g.key)) && <AsleepChip n={asleepFolded[g.key]} idle={asleepIdle?.[g.key] ?? 0} scope={g.title} open onToggle={onToggleAsleep && (() => onToggleAsleep([g.key]))} />}</span>
                  {/* 392 (B1): the group's "needs you" / "waits" badges are not optional metadata. They sat inside the counts
                      above and vanished with them on a narrow header (a one-column group after Arrange hid a Needs-you
                      badge); beside the counts they keep their place and no header size hides them. */}
                  {(b => <DependencyBadges human={b.human} waits={b.waits} scope={g.leadership ? 'Leads' : g.title} now={now} {...badgeHandlers} onOpenAll={()=>{const node=model.nodes.find(n=>n.kind==='group'&&n.group?.key===g.key);if(node)openNodeWork(node);else revealHomeWork()}}/>)(groupBadgeItems(g.key, g.leadership, g.projectKey))}
                </span>
                {/* 707 C: no "Show N idle" beside the chip: the group's one control for hidden members is the "+N more" chip (its list has Show all on map). */}
                {!g.leadership && !g.collapsed && !g.hiddenActivity?.total && expandedGroups.includes(g.key) && !!g.activity?.idle && <button className="home-group-reveal" aria-label={`Show idle agents in ${g.title} on map`} title="Centres the first retained idle agent at the current zoom" data-home-control onPointerDown={e=>e.stopPropagation()} onClick={() => showIdle(g)}>{'Show idle on map'}</button>}
              </ContainerHeader>
            </foreignObject>)(g.collapsed ? model.nodes.find(n => n.kind === 'group' && n.group?.key === g.key) : undefined))}
        {/* 331: a group's slot. Nobody awake: its reserved cells say so quietly (hairline dashed, fg-muted, never a veil). Full:
            its "+N more" chip is in the group's header (707 C), which lists the rest. Neither ever resizes. */}
        <g className="home-slot-marks">{model.groups.filter(g => g.kind === 'group' && g.slot && !g.collapsed && (g.asleepOnly || g.strip?.length)).map(g => {
          const c = containerAt.get(headerLayoutKey('group', g.key)), slot = g.slot!
          if (!c) return null
          // 331 r2: the reserved cell holding two or more groups without a slot: one row each; a row lists that group's agents.
          // r3 (Codex verdict P1-2): every row, in a list that scrolls inside the cell's fixed footprint (DESIGN §4), never a
          // "+N more groups" line that left groups unreachable. The wheel scrolls the list, not the map.
          if (g.strip?.length) { const rows = g.strip
            return <foreignObject key={`strip:${g.key}`} x={c.left} y={c.top} width={c.right - c.left} height={c.bottom - c.top} data-slot-strip={g.key} data-home-control>
              <div className="home-slot-strip" title={SLOT_COPY.stripTitle}>
                <div className="home-slot-strip-head home-map-label">{SLOT_COPY.stripHead(rows.length)}</div>
                <div className="home-slot-strip-rows">
                {rows.map(r => <button key={r.key} type="button" className="home-slot-strip-row" data-needs={r.needs > 0 || undefined} aria-label={SLOT_COPY.stripRowAria(r.title, r.awake, r.asleep, r.needs)} aria-haspopup="dialog" aria-expanded={moreDrawer?.group === r.key}
                  onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); const anchor = e.currentTarget; setMoreDrawer(d => d?.group === r.key ? null : { group: r.key, title: r.title, anchor, via: g.key }) }}>
                  <span className="home-slot-strip-name">{r.title}</span><span className="home-slot-strip-n">{SLOT_COPY.stripCounts(r.awake, r.asleep, r.needs)}</span></button>)}
                </div>
              </div>
            </foreignObject> }
          const w = slotCellWidth(slot), cell = (i: number) => ({ left: c.left + TREE_GAPS.cardPad + (i % slot.cols) * (w + SLOT_GAP), top: c.top + SLOT_HEAD + Math.floor(i / slot.cols) * SLOT_ROW })
          const r = cell(0)
          return <foreignObject key={`reserve:${g.key}`} x={r.left} y={r.top} width={slot.cols * w + (slot.cols - 1) * SLOT_GAP} height={slot.rows * SLOT_ROW - SLOT_GAP} data-slot-reserve={g.key} aria-hidden>
            <div className="home-slot-reserve" title={SLOT_COPY.reserveTitle(g.asleepOnly!, g.title)}><HomeIcon id="asleep" size={12} /><span>{SLOT_COPY.reserve(g.asleepOnly!)}</span></div>
          </foreignObject>
        })}</g>
        {/* Resize grips sit above everything they could share a pixel with. The hit square and the handle are screen-sized
            (counter-scaled by 1/zoom): a 24 px hit around an 8 px handle centred 11 px outside the corner (GUIDELINES §3.2). */}
        <g className="home-container-grips">
        {/* Handles belong to the thing you selected (§4): eight §3.2 squares on the selected container's own box, 11 screen px
            outside it, never on an ancestor or a neighbour. A collapsed group (201) is its header row: side handles set its width,
            a bottom handle pulled down opens it on release. */}
        {flooredContainers.toSorted((a,b)=>(b.right-b.left)*(b.bottom-b.top)-(a.right-a.left)*(a.bottom-a.top)).map(c=>{
          const chosen=layout.selectedKeys.has(c.key),where=c.kind==='project'?'':` in ${model.groups.find(g=>g.kind==='project'&&g.key===c.projectKey)?.title??'its project'}`
          const resize=(e:React.KeyboardEvent)=>{const delta=e.shiftKey?40:10;if(['ArrowRight','ArrowDown','ArrowLeft','ArrowUp'].includes(e.key)){e.preventDefault();layout.resizeContainer(c.sizeKey,c.right-c.left+(e.key==='ArrowRight'?delta:e.key==='ArrowLeft'?-delta:0),c.bottom-c.top+(e.key==='ArrowDown'?delta:e.key==='ArrowUp'?-delta:0),e.altKey)}}
          // Never a silent stop: while the pointer asks for less than the container can be, light the held edge and say why.
          const sizing=layout.resizing?.key===c.key?layout.resizing:undefined,limit=layout.resizeLimit?.key===c.key?layout.resizeLimit:undefined
          // §11b: "at the limit" is what the reflow said, never the request compared with the drawn box (a left/top handle
          // shifts the box, so that comparison lit the limit on every frame while the edge followed the pointer).
          const heldWidth=!!sizing&&!!limit?.width,heldHeight=!!sizing&&!!limit?.height,held=heldWidth||heldHeight
          const reason=held?(heldWidth&&limit?.width)||(heldHeight&&limit?.height)||undefined:undefined
          const minW=sizing?.min?.width??c.minWidth,minH=sizing?.min?.height??c.minHeight,west=!!sizing?.handle.includes('w'),north=!!sizing?.handle.includes('n')
          const px=(n:number)=>n/view.zoom,out=px(HANDLE_OUTSET_PX),cx=(c.left+c.right)/2,cy=(c.top+c.bottom)/2
          const at:Record<ResizeHandle,[number,number]>={nw:[c.left-out,c.top-out],n:[cx,c.top-out],ne:[c.right+out,c.top-out],e:[c.right+out,cy],se:[c.right+out,c.bottom+out],s:[cx,c.bottom+out],sw:[c.left-out,c.bottom+out],w:[c.left-out,cy]}
          const corner=`translate(${c.right},${c.bottom}) scale(${1/view.zoom})`
          const pushing=layout.groupResize?.key===c.key?layout.groupResize:undefined
          const folded=c.sizeKey.endsWith(':collapsed'),expand=layout.expanding?.key===c.key?layout.expanding:undefined
          return <g key={`grip:${c.key}`} className="home-container-grip" data-home-resize data-container-key={c.key} data-container-kind={c.kind} data-selected={chosen} data-resizing={!!sizing} data-at-limit={held} data-resize-mode={pushing?.mode} data-layout-key={c.key} data-size-key={c.sizeKey} data-width={c.right-c.left} data-height={c.bottom-c.top} data-min-width={c.minWidth} data-min-height={c.minHeight} role={chosen?'button':undefined} tabIndex={chosen?0:undefined} aria-hidden={chosen?undefined:true} aria-label={chosen?`Resize ${c.kind} ${c.title}`:undefined} onKeyDown={chosen?resize:undefined}>
            {/* 194: at the stop, the cards the edge rests on light up (the edge line says which side); insisting shows where
                the push lands — a ghost box and ghost cards — while nothing real moves until the release (CAD). */}
            {pushing?.mode==='stop'&&model.nodes.filter(n=>pushing.blocking.includes(nodeLayoutKey(n))).map(n=>{const r=drawnBox(n);return <rect key={`block:${nodeLayoutKey(n)}`} className="home-resize-blocking" data-resize-blocking={nodeLayoutKey(n)} x={r.left} y={r.top} width={r.right-r.left} height={r.bottom-r.top} rx={6}/>})}
            {pushing?.mode==='push'&&<g className="home-resize-ghosts" data-resize-ghosts>
              <rect className="home-resize-ghost-box" x={pushing.box.left} y={pushing.box.top} width={pushing.box.right-pushing.box.left} height={pushing.box.bottom-pushing.box.top} rx={CONTAINER_RADIUS.group}/>
              {pushing.ghosts.map(gh=><rect key={gh.key} className="home-resize-ghost" data-resize-ghost={gh.key} x={gh.rect.left} y={gh.rect.top} width={gh.rect.right-gh.rect.left} height={gh.rect.bottom-gh.rect.top} rx={6}/>)}
            </g>}
            {heldWidth&&<line className="home-resize-limit-edge" x1={west?c.left:c.right} y1={c.top} x2={west?c.left:c.right} y2={c.bottom}/>}
            {heldHeight&&<line className="home-resize-limit-edge" x1={c.left} y1={north?c.top:c.bottom} x2={c.right} y2={north?c.top:c.bottom}/>}
            {expand&&<rect className="home-resize-ghost-box" data-resize-expand x={expand.box.left} y={expand.box.top} width={expand.box.right-expand.box.left} height={expand.box.bottom-expand.box.top} rx={CONTAINER_RADIUS.group}/>}
            {chosen&&handlesOf(c).map(h=>{const [x,y]=at[h],label=folded&&h.includes('s')?`Expand ${c.title} (drag the bottom edge down)`:`Resize ${c.title} (${HANDLE_WORD[h]})`
              return <g key={h} className="home-container-grip-glyph" data-handle={h} data-container-key={c.key} transform={`translate(${x},${y}) scale(${1/view.zoom})`} role="button" tabIndex={-1} aria-label={label}>
                <title>{label}. Drag to resize{where}; Escape cancels. Arrow keys resize; Shift uses larger steps.</title>
                <rect className="home-container-grip-hit" x={-8} y={-8} width={16} height={16}/><rect className="home-container-grip-handle" x={-4} y={-4} width={8} height={8}/>
              </g>})}
            {/* 368 item 9 (founder, 8 Oct: "a ton of free space in some projects yet can't resize them!?"): every project box
                shows a corner it can be resized by without selecting it first (the 8 handles above need a selection). World-sized,
                inside the box's own padding, so it never covers a group or a neighbour. The resize stops at the content. */}
            {!chosen&&c.kind==='project'&&cornerFree(c)&&<g className="home-container-corner" data-handle="se" data-corner data-container-key={c.key} transform={`translate(${c.right},${c.bottom})`} role="button" tabIndex={-1} aria-label={`Resize ${c.title}`}>
              <title>{`Drag to resize ${c.title}: it stops at its content. Arrange shrinks it to fit.`}</title>
              <rect className="home-container-corner-hit" x={-CORNER_PX} y={-CORNER_PX} width={CORNER_PX} height={CORNER_PX}/><path className="home-container-corner-mark" d="M-9,-3 L-3,-9 M-5.5,-3 L-3,-5.5"/>
            </g>}
            {sizing&&<foreignObject className="home-resize-readout" transform={corner} x={22} y={22} width={300} height={held?64:30}><div role="status" className="home-resize-readout-pill" data-at-limit={held}><span>{Math.round(c.right-c.left)} × {Math.round(c.bottom-c.top)}{held&&!limit?.edge?` · min ${Math.round(minW)} × ${Math.round(minH)}`:''}</span>{held&&reason&&<span className="home-resize-readout-reason">{reason}</span>}</div></foreignObject>}
          </g>})}
        </g>
        {/* §6 debug overlay (`?hit`): every pointer-taking rect at this stop, from the same geometry as the paint; unpainted ones hatched. */}
        {hitDebug && <g className="home-hit-overlay" data-home-hit-overlay aria-hidden>
          {hitRects().map(r => <rect key={r.key} data-hit-rect data-hit-kind={r.kind} data-hit-key={r.key} data-hit-parent={r.parent} data-hit-painted={r.painted} x={r.rect.left} y={r.rect.top} width={Math.max(0, r.rect.right - r.rect.left)} height={Math.max(0, r.rect.bottom - r.rect.top)} vectorEffect="non-scaling-stroke"><title>{r.kind} · {r.label ?? r.key}{r.painted ? '' : ' · NOT PAINTED'}</title></rect>)}
        </g>}
        {/* Port marks draw ABOVE the cards (GAPS 9, as the corner badges do): a mark on a card's edge must never be
            covered by the card next to it, and the hover fan-out lifts above everything. */}
        <PortMarks marks={edgeMarks} boxOf={portBoxOf} zoom={view.zoom} hot={m => m.ownerId === selected || m.links.some(l => (!!selected && l.peerId === selected) || l.key === selectedLink || `link:${l.key}` === hoveredTrace)} onPickLink={key => { select(undefined); layout.clearSelection(); selectLink(key); setDetailsOpen(false) }} />
        {/* Cockpit addendum 1: the packet layer draws above the cards — a dot travelling the trace, the glow, a parked packet at the port. */}
        <g ref={packetSlotOver} className="home-packet-slot" data-slot="over" />
        {/* 200: the card an Add agent click will make (under the pointer), the one the popover is for, and the ones starting. */}
        {tool === 'add-agent' && !adding && <AddAgentGhost containers={containers} resolve={spawnTargetAt} />}
        {adding && <GhostCard at={adding.world} containers={containers} resolve={spawnTargetAt} label="+ New agent" pinned />}
        {arriving.map(a => <GhostCard key={a.paneId} at={a.world} containers={containers} resolve={spawnTargetAt} label={a.label} pinned />)}
        {/* 201 (founder on 200, `50.png`: "collapse button is hidden for groups behind other shit"): every collapsible group's
            collapse control is the LAST thing painted, above links, cards, halos, port marks and packets, centred on its header's
            slot 1 (same place in every header), a 24 px screen hit square, the glyph in the header text's colour. */}
        <g className="home-group-chevrons" data-home-group-chevrons>
          {model.groups.filter(g => g.kind !== 'project' && !g.leadership && !g.reserve && !(far && !g.collapsed && lodView.farStyle === 'mock')).map(g => {
            const r = groupChevronRect(g), font = headerPresentation(groupHeaderRect(g).right - groupHeaderRect(g).left, groupHeaderRect(g).bottom - groupHeaderRect(g).top, view.zoom, false).font
            return <foreignObject key={g.key} className="home-group-chevron-hit" data-chevron-for={headerLayoutKey(g.kind, g.key)} x={r.left} y={r.top} width={r.right - r.left} height={r.bottom - r.top} data-home-control style={{ ['--header-font' as string]: `${font}px` }}>
              <button data-home-toggle className="home-map-chevron home-group-chevron" aria-label={g.collapsed ? `Expand ${g.title}` : `${g.title} · Collapse group`} aria-expanded={!g.collapsed} title={g.collapsed ? `Expand ${g.title}` : `Collapse ${g.title}`} onClick={() => g.collapsed ? (setCollapsedGroups(collapsedGroups.filter(key => key !== g.key)), setExpandedGroups([...new Set([...expandedGroups, g.key])])) : setCollapsedGroups(toggle(collapsedGroups, g.key))}><svg viewBox="0 0 16 16" aria-hidden><path d={g.collapsed ? 'M6 3.5 10.5 8 6 12.5' : 'M3.5 6 8 10.5 12.5 6'} /></svg></button>
            </foreignObject>
          })}
        </g>
        {/* 477 Focus: while a query stands, the found cards over their shadows, above every header and chevron (card 40720f56);
            then their far-out chips. With no query none of it exists, so the chevrons stay the top layer (201). */}
        {findQuery && <>
          <FindGlows marks={findMarks} current={findCurrent} />
          <g className="home-cards home-cards-found">{findFound}</g>
          <FindMarks marks={findMarks} current={findCurrent} />
        </>}
        {/* P-V2: the focus spotlight, above every map layer (MapSpotlight.tsx). */}
        {spotLit && <MapSpotlight viewport={worldViewport} subject={spotLit.box!} traces={spotTraces} zoom={view.zoom} />}
      </svg>}
      <FindEdges hints={findHints} viewport={findVisible} onGo={goToMatch} />
    </div>
    </div>
    {detailSlot && (activeLink || records) && createPortal(<aside className="home-inspector-rail" aria-label="Activity panel" hidden={(!active || active.kind === 'group') && !activeLink && !records}>
    {(activeLink || records) && <HomeDetailControl className="home-dock-expand" expanded={detailsOpen} controls={detailBody} onClick={() => setDetailsOpen(!detailsOpen)} />}
    {records && <section className="home-map-inspector" aria-label={records === 'unknown' ? 'Unresolved origin history' : records === 'runs' ? 'Run history and active work' : records === 'activity' ? 'Native activity' : 'Recorded project traffic'}>
      <header><strong>{records === 'unknown' ? `From outside Workspace · ${unknownCount} records · ${unknownOpen} open` : records === 'runs' ? 'Active runs and history' : records === 'activity' ? <>{endMark(activityAgent)}{workOwnerName(activityAgent)}</> : 'Recorded project traffic'}</strong><button onClick={() => showRecords(undefined)} aria-label="Close records">×</button></header>
      <div id={records ? detailBody : undefined} hidden={!detailsOpen}>
      {records === 'activity' && <>
        <p>{activityAgent?.state==='working'?'Working':'Current activity not confirmed'}</p>
        {activityAgent?.activity?.latest ? <><p>{activityAgent.activity.latest.toolName} · {activityAgent.activity.latest.status==='started'?'Started':activityAgent.activity.latest.status==='error'?'Error reported':'Result received'}{activityAgent.activity.latest.summary?` · ${activityAgent.activity.latest.summary}`:''}</p><p>{activityAgent.activity.latest.evidenceSource} · Result receipt does not establish task success.</p></>:<p>No native tool activity reported</p>}
        {activityAgent?.activity?.compaction&&<p>{activityAgent.activity.compaction.status==='compacting'?'Compacting · indeterminate':activityAgent.activity.compaction.status==='completed'?'Compacted':'Compaction status unknown'}</p>}
        {activityAgent?.activity?.historyLimited&&<p>History limited</p>}
        {FEATURES.accounts&&activityAgent?.accountLabel&&<p className="home-inspector-account" title={activityAgent.accountMovedAt?`Moved here ${new Date(activityAgent.accountMovedAt).toLocaleString()}`:undefined}><AccountIcon size="xs" aria-hidden/><span>{activityAgent.accountLabel}</span>{activityAgent.accountMovedAt&&<span className="home-inspector-account-when">{new Date(activityAgent.accountMovedAt).toLocaleString()}</span>}</p>}
        {FEATURES.accounts&&activityAgent?.accountLabel&&placementLine(activityAgent.accountPlacement)&&<p className="home-inspector-account-why">{placementLine(activityAgent.accountPlacement)}</p>}
        {activityAgent?.context&&<ContextChip c={activityAgent.context}/>}
        {activityAgent?.cwd&&<GitChip path={activityAgent.cwd} variant="agent" worktreeOnly/>}
        {activityAgent?.pendingMove&&<p className="home-inspector-account" data-status={activityAgent.pendingMove.status}><AccountMoveIcon size="xs" aria-hidden/>{activityAgent.pendingMove.status==='awaiting-confirm'&&<HandIcon size="xs" aria-hidden/>}<AccountIcon size="xs" aria-hidden/><span>{activityAgent.pendingMove.toLabel}</span><span className="home-inspector-account-when">{activityAgent.pendingMove.status==='awaiting-confirm'?'waits on your confirmation':activityAgent.pendingMove.status==='moving'?activityAgent.pendingMove.waitingOn??'moving now':activityAgent.pendingMove.waitingOn??'when idle'}</span>{activityAgent.pendingMove.status!=='moving'&&<button className="home-inline-action" onClick={()=>{ if (activityAgent.paneId) void cancelPendingMoveWithToast(activityAgent.paneId) }}>Cancel</button>}</p>}
        {activityPane&&<NotificationMode agentKey={`pane:${activityPane}`}/>}
        {activityPane&&<AllowedForAgent paneId={activityPane} showEmpty/>}
      </>}
      {records === 'unknown' && <><p>These messages came from outside Workspace, not from a live agent. Open requests stay open until a reply is linked.</p>{model.unknownRecords.map(m => <details key={m.id}><summary>{time(m.at)} · From outside Workspace · {endMark(m.target)}{m.target.title} · {handoffDelivery(m)}</summary><p>{m.text}</p><small>Record {m.id}</small><button onClick={() => inspectMessage(m)}>View record</button></details>)}</>}
      {records === 'traffic' && traffic.map(pair => <details key={pair.key}><summary>{model.groups.find(g => g.kind === 'project' && g.key === pair.from)?.title} → {model.groups.find(g => g.kind === 'project' && g.key === pair.to)?.title} · {pair.count} messages · {pair.unresolved} open</summary>{pair.links.map(l => <button key={l.key} className="home-inline-action" onClick={() => { select(undefined); layout.clearSelection(); selectLink(l.key) }}>{endMark(l.connection?.from)}{l.connection?.from.title} → {endMark(l.connection?.to)}{l.connection?.to.title} · {l.count} messages · {l.unresolved ?? 0} open</button>)}</details>)}
      {records === 'runs' && runs.map(r => <details key={r.runId}><summary>{r.graph} · {runPresentation(r, now).label}</summary><p>{r.finished ? `${new Date(r.finished.at).toLocaleString()} · scheduling ended` : 'Scheduling enabled'} · {r.root}</p>{runPresentation(r, now).state === 'failed' && <p>{recordedFailureSummary(r)}</p>}{Object.entries(r.nodes).filter(([, n]) => n.state === 'failed' || n.lastVerdict).map(([id, n]) => <details key={id}><summary>{id}{n.attempts != null ? ` · attempt ${n.attempts}` : ''}</summary>{n.lastVerdict && <p>{n.lastVerdict}</p>}</details>)}<p><button className="home-inline-action" onClick={() => onRun(r)}>{r.graph}</button> · {r.root} · {runPresentation(r, now).label} · {r.runId}</p></details>)}
      </div>
    </section>}
    {activeLink?.connection && <section className="home-map-inspector" aria-label="Selected messages">
      <header><div><strong>{endMark(activeLink.connection.from)}{model.nodes.find(n => n.id === activeLink.from)?.title ?? activeLink.connection.from.title} — {endMark(activeLink.connection.to)}{model.nodes.find(n => n.id === activeLink.to)?.title ?? activeLink.connection.to.title}</strong>
        <span className="home-map-inspector-projects"><ProjectIdentity project={domainOf(activeLink.connection.from.projectId)} fallbackName={activeLink.connection.from.projectId ? undefined : 'No project'} size="xs" /> → <ProjectIdentity project={domainOf(activeLink.connection.to.projectId)} fallbackName={activeLink.connection.to.projectId ? undefined : 'No project'} size="xs" /></span>
      </div><button aria-label="Close message details" onClick={() => selectLink(undefined)}>×</button></header>
      <p className="home-evidence-label">{relationshipKind(activeLink)} · {messageRate([activeLink], inspectedRecord ? Number.MAX_SAFE_INTEGER : messageWindowMs, now, receipts).label} · both recorded directions</p>
      <ol id={records ? undefined : detailBody} className="home-thread" aria-label="Conversation" hidden={!detailsOpen}>
        {thread.map(m => <li key={m.id} data-direction={relationshipMessageDirection(activeLink,m)}>
          <p className="home-evidence-label">{time(m.at)} · {endMark(m.source)}{m.source.title} → {endMark(m.target)}{m.target.title} · {handoffPurpose(m)} · {handoffDelivery(m)}{m.replyTo ? ` · reply to ${replyChain(receipts, m)[0]?.source.title ?? 'an earlier request'}` : ''}</p>
          <details><summary>{m.text.replace(/\s+/g, ' ').slice(0, 120)}{m.text.length > 120 ? '…' : ''}</summary><p className="whitespace-pre-wrap break-words">{m.text}</p>{m.truncated && <p className="home-evidence-label">Excerpt · full message remains in the receiving agent’s conversation.</p>}</details>
        </li>)}
      </ol>
    </section>}

    </aside>, detailSlot)}
    {resumeFor && <ResumePicker key={resumeFor.paneId} paneId={resumeFor.paneId} name={resumeFor.name} onClose={() => setResumeFor(null)} />}
    {moreDrawer && <AsleepDrawer key={`more:${moreDrawer.group}`} more anchor={moreDrawer.anchor} project={moreDrawer.title} groups={drawerGroups([...moreListOf(moreDrawer.group),
      // 331 r3 (Codex verdict P2-4): a strip row counts its sleepers, so its list holds them too (double-click wakes, as in the ☾ drawer).
      ...(model.groups.some(g => g.strip?.some(r => r.key === moreDrawer.group)) ? (foldedAgents ?? []).filter(a => asleepGroupKey(a) === moreDrawer.group) : [])])} archived={[]}
      shownGroup={() => false} onToggleGroup={() => {}} onShowAll={() => { const key = moreDrawer.group.replace(/::@(listed|hidden|unplaced)$/, ''); if (key.includes('::')) setExpandedGroups([...new Set([...expandedGroups, key])]); showAllHeld(moreDrawer.group, moreListOf(moreDrawer.group)[0]?.paneId, moreDrawer.via); setMoreDrawer(null) }} onInspect={a => onInspect?.(a)} onOpen={a => onAgent(a)} selectedPaneId={selectedPaneId} onClose={() => setMoreDrawer(null)} />}
    {asleepDrawer && (d => d && <AsleepDrawer key={asleepDrawer.project} anchor={asleepDrawer.anchor} project={asleepDrawer.title} groups={drawerGroups(d.asleep, model.groups.filter(v => v.kind === 'group').map(v => v.key))} archived={d.archived}
      shownGroup={k => asleepShown ? asleepShown(k) : !!asleepExpanded?.has(k)} onToggleGroup={k => onToggleAsleep?.([k])} onWoke={onWoke} onInspect={a => onInspect?.(a)} onOpen={a => onAgent(a)} selectedPaneId={selectedPaneId} onClose={() => setAsleepDrawer(null)} />)(asleepByProject.get(asleepDrawer.project))}
  </div>
}

const HomeActivityMapMemo = memo(HomeActivityMapView)

/** 435 S6: a lane verdict on its worker ↔ reviewer line: a green ✓ "PASS" or a red ✕ "FAIL · r<n>", the same screen size at
 *  every zoom (lane-marks.css). */
function VerdictMark({ verdict, at, zoom }: { verdict: LaneVerdict; at: { x: number; y: number }; zoom: number }) {
  const pass = verdict.kind === 'pass'
  return <g className="home-lane-verdict" data-verdict={verdict.kind} data-lane={verdict.laneId} transform={`translate(${at.x},${at.y}) scale(${1 / Math.max(zoom, .05)})`} role="img" aria-label={pass ? 'Review passed' : `Review failed, round ${verdict.round}`}>
    <circle r={9} />
    <path d={pass ? 'M-4,0.5 L-1.2,3.4 L4.2,-3' : 'M-3.4,-3.4 L3.4,3.4 M3.4,-3.4 L-3.4,3.4'} />
    <text x={13} y={4}>{verdict.text}</text>
    <title>{pass ? 'Review passed' : `Review failed in round ${verdict.round}: the worker is fixing it`}</title>
  </g>
}
