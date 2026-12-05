import { retainAgentProjection, type AgentProjection } from './home/stable-agent-projection'
import { useAgentPaneRows, type AgentPaneRow } from '../stores/agentPaneStates'
import { displayStateOf } from '../lib/display-state'
import { handsOn, paneHasRow, useHandMap, useHands } from './home/dependency-badges-store'
import { savedDrawnCards } from './home/layout-store'
import { placePairs } from './home/lead-placement'
import { HomeActivityMap } from './HomeActivityMap'
import { openDecisions } from '../components/judge/JudgeHost'
import { usePendingJudgeCards } from '../components/judge/DecisionsPill'
import { useNotificationState } from '../stores/notificationCenter'
import { useAsleepPrefs } from './home/asleep-prefs'
import { matchesFilter } from './home/AsleepDrawer'
import { asleepShownFor, foldAsleep, savedFold, heldPanes, holdPacketEnds, packetEndpoints, pendingJudgeOwners, readFoldWindowMs, FOLD_WINDOW_KEY } from './home/fold-rule'
import { runHostPane } from './home-run-badges'
import type { PacketEvent } from './home/packets'
import { asleepAgents, leadShellAgents, expectedAgentPanes, homeReadiness, pendingAgents, HYDRATING_POLL_MS, HYDRATION_BUDGET_MS, LIVE_POLL_MS, RESTORE_HOLD_MS } from './home/readiness'
import { ProjectIdentity } from '../components/shared/ProjectIdentity'
import { openRequests, runCoordinator } from './home-overview-model'
import { OPEN_INTERACTION_HORIZON_MS, owedHandoffEnds } from '../../shared/handoff-owed'
import { handoffPurpose, handoffDelivery } from './home-handoff'
import { drawerAge, type HomeDrawerGroup, type HomeDrawerSpec } from './home/HomeDrawer'
import { HomeIcon } from '../components/icons/HomeIcon'
import { useHome } from '../lib/open-home'
import { FEATURES } from '../../shared/feature-flags'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import type { AgentInteraction, InteractionAgent } from '../../shared/agent-interactions'
import { runLabel, runActive, runActivity, type GraphRunView } from './graph-model'
import { registerView, type ViewPaneProps } from './registry'
import { useDomainStore } from '../stores/domainStore'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { useArchiveTierStore } from '../stores/archiveTierStore'
import { useLanes } from '../stores/lanes'
import { laneCardPanes } from '../lib/asleep-age'
import { mapPinnedKeyNow } from './home/map-pins-report'

/** 514 (release325): Home polls every LIVE_POLL_MS (HYDRATING_POLL_MS while it hydrates). A poll that brings nothing new
 *  sets no data state: before, each one set fresh arrays, so the whole map re-rendered on every poll, every 250 ms while
 *  hydrating. The map's clock (`checked`, its `now`) still steps as before 514: on a change, else every LIVE_POLL_MS, so
 *  time-based states flip as they did. Exact per-state timing is the 325.1 follow-up
 *  (tmp/next191/514-renderer-commit-cost/CLOCK-PLAN.md). The toolbar's last-poll time is painted outside React. */
const MAP_CLOCK_STEP_MS = LIVE_POLL_MS
const usePollClock = create<{ at: number }>(() => ({ at: 0 }))
function PollClock({ agents }: { agents: number }) {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const paint = (at: number) => { if (ref.current) ref.current.textContent = `${agents} agents${at ? ` · ${new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}` : ''}` }
    paint(usePollClock.getState().at)
    return usePollClock.subscribe((s) => paint(s.at))
  }, [agents])
  return <span ref={ref} className="home-checked" />
}
import { cardKey, formerSessionIdsByPane, withFormerSessionIds } from '../lib/pane-identity'
import { leaves } from '../utils/splitTree'
import { useArchivedCounts } from '../stores/archiveCounts'
import { retiredCountsByGroup } from '../lib/retired-tabs'
import { ProviderMark } from '../components/shared/ProviderMark'
import { useProviderOf } from '../lib/provider-of'

const identity = (agent: InteractionAgent) => cardKey(agent)
/** 196: an interaction end's provider mark, from its pane; run endpoints (no pane) get none. */
function EndMark({ agent }: { agent: InteractionAgent }) {
  const providerOf = useProviderOf()
  const p = agent.paneId ? providerOf(identity(agent)) : null
  return p ? <ProviderMark provider={p} className="pm-gap" /> : null
}
type Isolation = NonNullable<ReturnType<typeof leaves>[number]['isolation']>
/** A live row with its leaf's stamps (655: built once per row and stamps, see `stampedCards`). */
function stampCard<A extends AgentPaneRow>(a: A, former: readonly string[] | undefined, workAt: number | undefined, isMainLead: boolean, isolation: Isolation | undefined, leftLeadAt?: number) {
  const [withFormer] = withFormerSessionIds([a], former && a.paneId ? new Map([[a.paneId, former]]) : new Map<string, readonly string[]>())
  return workAt !== undefined || isMainLead || isolation || leftLeadAt ? { ...withFormer, ...(workAt !== undefined ? { lastWorkAt: workAt } : {}), ...(isMainLead ? { mainLead: true } : {}), ...(isolation ? { isolation } : {}), ...(leftLeadAt ? { leftLeadAt } : {}) } : withFormer
}
export function AgentInteractions({ visible }: ViewPaneProps) {
  const marker = useId().replace(/:/g, '')
  const [runs, setRuns] = useState<GraphRunView[]>([])
  const liveAgents = useAgentPaneRows()
  const providerOf = useProviderOf()
  const [section, setSection] = useState<'overview' | 'connections'>('overview')
  const [items, setItems] = useState<AgentInteraction[]>([])
  const [selected, select] = useState<string>()
  const [error, setError] = useState('')
  const [checked, setChecked] = useState(0)
  const lastPoll = useRef<{ runs?: string; recent?: string; items?: string; at: number }>({ at: 0 })
  const [crossOnly, setCrossOnly] = useState(false)
  const [recent, setRecent] = useState<Record<string, number>>({})
  const [query, setQuery] = useState('')
  const domains = useDomainStore(s => s.domains)
  const inspected = useHome(s => s.terminal)
  const domainOf = (id?: string | null) => (id ? domains.find(d => d.id === id) : undefined)
  // Archived panes hold no process, so main's pane list (liveAgents) already
  // leaves them out of "working" and the agent count. They are reported beside
  // the live totals, never folded into them.
  const archivedTotal = useArchivedCounts()?.total ?? 0
  const [foldWindowMs] = useState(() => { try { return readFoldWindowMs(localStorage.getItem(FOLD_WINDOW_KEY)) } catch { return readFoldWindowMs(null) } })
  // Load progression (hr-live-2 §2): the saved tabs say which agent panes will come up; snapshots
  // arrive in fast batches while they do (one layout per batch), then settle to the steady poll.
  const tabs = useTerminalStore(s => s.tabs)
  // 514: the tier stamps and main's main-lead pick, which the rows no longer carry (stores/archiveTierStore).
  const tierAt = useArchiveTierStore(s => s.tierAt), mainLead = useArchiveTierStore(s => s.mainLead)
  const retiredByGroup = useMemo(() => retiredCountsByGroup(Object.values(tabs)), [tabs])
  const expected = useMemo(() => expectedAgentPanes(Object.values(tabs)), [tabs])
  const [snapshotAt, setSnapshotAt] = useState<number | null>(null)
  const [, bump] = useState(0)
  const readiness = homeReadiness({ tabsHydrated: true, expected: expected.total, arrived: liveAgents.filter(a => a.paneId && expected.paneIds.has(a.paneId)).length, snapshot: snapshotAt != null, firstSnapshotAt: snapshotAt, now: Date.now() })
  useEffect(() => {
    // The budget can run out with no new snapshot: re-evaluate once when it does.
    if (readiness !== 'hydrating' || snapshotAt == null) return
    const t = setTimeout(() => bump(v => v + 1), Math.max(0, snapshotAt + HYDRATION_BUDGET_MS - Date.now()) + 5)
    return () => clearTimeout(t)
  }, [readiness, snapshotAt])
  const readinessRef = useRef(readiness); readinessRef.current = readiness
  // 368: the restore window: saved panes that have not reported keep their skeletons until it closes (re-evaluated once then).
  const restoring = readiness !== 'live' || (snapshotAt != null && Date.now() - snapshotAt < RESTORE_HOLD_MS)
  useEffect(() => {
    if (!restoring || snapshotAt == null) return
    const t = setTimeout(() => bump(v => v + 1), Math.max(0, snapshotAt + RESTORE_HOLD_MS - Date.now()) + 5)
    return () => clearTimeout(t)
  }, [restoring, snapshotAt])
  // Until live, saved panes that have not reported hold their card's place as skeleton slots, so
  // every container paints at its saved box from the first frame and no header shows an empty 0.
  // 211: archived panes are on the map too, asleep (from the saved tabs: no process, no poll). A pane being woken is
  // live the moment main lists it, so the live row wins.
  // 266: only the asleep agents that matter are cards (a lead, an end of open work, active in the last 2 h); the rest fold
  // into their group's "+N asleep" count (home/fold-rule.ts). 215 drew every archived pane: 568 cards against 33 live.
  // Never folded (hotfix-r2, the agent's verdict): both ends of open delegations/reviews; every node AND the recorded coordinator
  // (parent-run node, else launcher: `runCoordinator`, the leadership resolver's source) of an active graph run; and the
  // owner of any outstanding human decision (a pending judge card, or a pending approval/question notice: its owner is the
  // canonical `agentNotice.paneId` that Needs you reads, plus the notice's `source.paneId` destination), from the same
  // records Needs you reads. Until the judge store has answered once, nothing folds (an owner is never hidden while it hydrates).
  // hotfix-r4 (Leo): an active run's badge host through parent chains (`runHostPane`, where `homeRunBadges` draws it), and
  // both ends of a receipt whose packet may still be animating or parked (`packetEndpoints`: fresh or pending only).
  const judgeCards = usePendingJudgeCards()
  const notifications = useNotificationState()
  const [polledJudgeOwners, setPolledJudgeOwners] = useState<string[] | undefined>()
  // 733: main's owed hand-off ends over GC's whole horizon (`owedHandoffEnds`), newline-joined so an unchanged poll keeps it.
  // Like the judge owners: until main has answered once, nothing folds (an owed worker is never hidden while it loads).
  const [owedEnds, setOwedEnds] = useState<string | undefined>()
  // hotfix-r5: the ends of every packet the map starts (receipts AND the lane feed) until its run and glow are over.
  const [packetHolds, setPacketHolds] = useState<Record<string, number>>({})
  // 319 (option B): sleepers are off the map unless the global setting or a group's own toggle shows them (asleep-prefs).
  const asleepOnMap = useAsleepPrefs(s => s.onMap), asleepGroups = useAsleepPrefs(s => s.groups), onToggleAsleep = useAsleepPrefs(s => s.toggleGroups)
  const showGroup = useMemo(() => asleepShownFor(asleepOnMap, asleepGroups), [asleepOnMap, asleepGroups])
  const asleepExpanded = useMemo(() => new Set(Object.keys(asleepGroups).filter(showGroup)), [asleepGroups, showGroup])
  // 319: an agent the human wakes from the drawer is a card on the same frame (in its own slot), before any poll says so,
  // and stays one for the fold window like any agent they touched.
  const [woken, setWoken] = useState<Record<string, number>>({})
  const onWoke = useCallback((paneId: string) => setWoken(w => ({ ...Object.fromEntries(Object.entries(w).filter(([, until]) => until > Date.now())), [paneId]: Date.now() + foldWindowMs })), [foldWindowMs])
  const onPackets = useCallback((events: PacketEvent[]) => setPacketHolds(h => holdPacketEnds(h, events, Date.now())), [])
  // 514: the agent-pane rows bring stamps of their own (a woken agent's lastOutputAt), and the fold rule reads a stamp newer
  // than its `now` as not yet happened; before 514 the 250 ms hydrating polls hid that. So the map's time is read afresh
  // when those rows change (identity-stable when unchanged: no extra render), else it is `checked`.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const mapNow = useMemo(() => (checked ? Math.max(checked, Date.now()) : 0), [checked, liveAgents])
  // 674 (PM ruling 2): an open lane's owner (while it works) and reviewers (while they review) never fold; one string so a
  // lane update that changes no party leaves the fold alone. Projects with a live agent decide whether a sleeping lead folds.
  const lanes = useLanes()
  // …and a pane the human pinned on Home ("Keep visible", the Inspector's pin or lock), as main's tier (645 r2). Read each
  // render (a localStorage read): a pin set between polls applies at the next one.
  const pinKey = mapPinnedKeyNow()
  // 732: …for a day after the lane last moved (`LANE_KEEPS_MS`), on the map's clock, so a lane that crosses the day releases
  // its parties at the next clock step; the string keeps every memo below still while the kept set is the same.
  const laneKeep = useMemo(() => [...new Set([...laneCardPanes(lanes, mapNow || Date.now()), ...(pinKey ? pinKey.split('\n') : [])])].sort().join('\n'), [lanes, pinKey, mapNow])
  const liveProjectKeys = useMemo(() => [...new Set(liveAgents.map(a => a.projectId ?? a.projectName ?? 'Unassigned'))].sort().join('\n'), [liveAgents])
  const liveProjects = useMemo(() => new Set(liveProjectKeys ? liveProjectKeys.split('\n') : []), [liveProjectKeys])
  // 733: …and both ends of every hand-off still owed by GC's reading (an "ACK, waiting" reply answers nothing; inside GC's
  // horizon), as the sidebar keeps them (`stores/never-fold.ts`): a lead GC keeps awake never loses its worker from the map.
  // Main's list covers what Home's ledger (the newest receipts) no longer holds.
  const openPanes = useMemo(() => new Set([...openRequests(items).filter(r => (mapNow || Date.now()) - r.at <= OPEN_INTERACTION_HORIZON_MS).flatMap(r => [r.source.paneId, r.target.paneId]), ...owedHandoffEnds(items, mapNow || Date.now()), ...(owedEnds ? owedEnds.split('\n') : []),
    ...runs.filter(r => runActive(r)).flatMap(r => [...Object.values(r.nodes).map(n => n.paneId), runCoordinator(r, runs)?.paneId, runHostPane(r, runs)]),
    ...packetEndpoints(items, mapNow || Date.now()), ...heldPanes(packetHolds, Date.now()),
    ...judgeCards.map(c => c?.provenance?.paneId), ...(polledJudgeOwners ?? []),
    ...(notifications.pending ?? []).filter(n => n.pending !== false).flatMap(n => [n.agentNotice?.paneId, n.source?.paneId]),
    // Rule C: the pane the human is inspecting is never folded out from under them.
    inspected?.paneId, ...heldPanes(woken, Date.now()), ...(laneKeep ? laneKeep.split('\n') : [])].filter((id): id is string => !!id)), [items, runs, judgeCards, polledJudgeOwners, notifications.pending, mapNow, packetHolds, inspected?.paneId, woken, laneKeep, owedEnds])
  // …and not before the first snapshot (the human's recent touches arrive with it: a touched agent never folds meanwhile).
  const foldReady = polledJudgeOwners !== undefined && owedEnds !== undefined && checked > 0
  // Inspection changes fold membership, not the tab-derived agent data.
  // 655: the tab-derived half (sleepers, lead shells, the leaves' stamps) is built when the tabs change, not on every
  // agent poll. It was rebuilt with the live rows every 2 s: ~2,700 new sleeper objects at the founder's shape, so the
  // fold, its folded list and every map memo keyed on it (foldedKeys, foldedGroups, foldedById…) reran on every poll.
  const tabSide = useMemo(() => {
    const projectName = (id: string | null) => (id ? domains.find(d => d.id === id)?.name : null)
    const tabList = Object.values(tabs)
    // 456 s2: every leaf once per pass (this memo reran four walks of all tabs on each tab change).
    const allLeaves = tabList.flatMap(t => leaves(t.tree))
    const tier = { tierAt, mainLead }
    return {
      tabList, projectName, tier,
      allSleepers: asleepAgents(tabList, projectName, tier),
      allLeadShells: leadShellAgents(tabList, projectName),
      // 318: each card carries every PTY id its pane has had, so a record holding an old one still finds it.
      formerByPane: formerSessionIdsByPane(allLeaves),
      // 335 r2: a live card carries its leaf's persisted work clock too (persisted without a broadcast, so it may lag a pass).
      workAt: new Map(allLeaves.filter(l => l.lastWorkAt).map(l => [l.id, l.lastWorkAt!])),
      // 335 r4: main's main-lead pick rides on the card too (331's Leads slot cap keeps that lead first).
      mainLeadIds: new Set(Object.keys(mainLead)),
      // 435 S6: the card's chip says where the pane works (its own tree, or shared and why), from the leaf's record.
      isolationOf: new Map(allLeaves.filter(l => l.isolation).map(l => [l.id, l.isolation!])),
      // 674 r2: a helper the regroup moved out of Lead is still drawn beside its lead (home/lead-placement).
      leftLeadAt: new Map(allLeaves.filter(l => l.leftLeadAt).map(l => [l.id, l.leftLeadAt!])),
    }
  }, [tabs, domains, tierAt, mainLead])
  // 655: a live row with its leaf's stamps is the same card object while neither the row nor its stamps change, so an
  // agent poll that changed a few rows changes only those cards.
  const stampedCards = useRef(new WeakMap<object, { former?: readonly string[]; workAt?: number; isMainLead: boolean; isolation?: Isolation; leftLeadAt?: number; card: ReturnType<typeof stampCard> }>())
  const { pool, sleepers, leadShells, pending } = useMemo(() => {
    const t = tabSide
    const live = new Set(liveAgents.map(a => a.paneId))
    const sleepers = t.allSleepers.filter(a => !live.has(a.paneId ?? ''))
    const liveCards = liveAgents.map(a => {
      const id = a.paneId
      const former = id ? t.formerByPane.get(id) : undefined, workAt = id ? t.workAt.get(id) : undefined
      const isMainLead = !!id && t.mainLeadIds.has(id), isolation = id ? t.isolationOf.get(id) : undefined, leftLeadAt = id ? t.leftLeadAt.get(id) : undefined
      const hit = stampedCards.current.get(a)
      if (hit && hit.former === former && hit.workAt === workAt && hit.isMainLead === isMainLead && hit.isolation === isolation && hit.leftLeadAt === leftLeadAt) return hit.card
      const card = stampCard(a, former, workAt, isMainLead, isolation, leftLeadAt)
      stampedCards.current.set(a, { former, workAt, isMainLead, isolation, leftLeadAt, card })
      return card
    })
    // 335 r4: a Codex pair folds and counts in its partner's group, as the map draws it (home/lead-placement).
    const pool = placePairs([...liveCards, ...sleepers], items).agents
    return { pool, sleepers, leadShells: t.allLeadShells.filter(a => !live.has(a.paneId ?? '')),
      pending: pendingAgents(t.tabList, liveAgents.map(a => a.paneId), t.projectName, t.tier) }
  }, [liveAgents, tabSide, items])
  const previousProjection = useRef<AgentProjection | undefined>(undefined)
  const { mapAgents, asleepFolded, asleepIdle, foldedAgents, archivedTier } = useMemo(() => {
    // Rule C (PM 30 Sep): live agents fold too when quiet and untouched for the window (`liveStaysVisible`).
    // 319: Find on map finds sleepers too: one the query names is drawn in its slot while the query stands (nothing moves).
    const q = query.trim(), found = q.length >= 2 ? [...liveAgents, ...sleepers].filter(a => matchesFilter(a, q)).map(a => a.paneId).filter((id): id is string => !!id) : []
    const open = found.length ? new Set([...openPanes, ...found]) : openPanes
    const { shown, folded, foldedIdle, foldedAgents, archivedTier } = foldReady ? foldAsleep(pool, { now: mapNow || Date.now(), windowMs: foldWindowMs, recent, open, showGroup, liveProjects })
      // 368: until the fold can be decided (first snapshot + judge owners) the map is the saved one: a sleeper is a card only
      // if the saved layout drew it, and every other sleeper is FOLDED into its group, as it was when the layout was saved
      // (its group's header and its "N asleep" cell are drawn, r4: with no folded members those groups vanished for the first
      // frames and the project drew its spare cell instead; the agent, REVIEW-codex r3 P2: 30 headers missing, 3 boxes too many).
      // Before 368 every sleeper was a card in a free cell for the first frames, then folded away. With no saved map (a
      // first run) every sleeper is drawn, as before: nothing to keep, and an owner is never hidden while it hydrates.
      : savedFold(pool, savedDrawnCards())
    const cards = [...shown, ...leadShells]
    // 368: until a saved pane reports it holds its cell as a skeleton, past the map going live (RESTORE_HOLD_MS).
    const next = retainAgentProjection(previousProjection.current, { asleepFolded: folded, asleepIdle: foldedIdle, foldedAgents, archivedTier, mapAgents: !restoring ? cards : [...cards, ...pending] })
    previousProjection.current = next
    return next
  }, [restoring, liveAgents, pool, sleepers, leadShells, pending, mapNow, recent, openPanes, foldReady, showGroup, query, liveProjects])
  useEffect(() => {
    if (!visible) return
    let disposed = false, timer: ReturnType<typeof setTimeout>
    let owedRead = 0, lastOwedAnswer = 0
    const load = async () => {
      try {
        const [messages, recentTabs] = await Promise.all([window.workspace.agentInteractions(), window.workspace.recentAgentTabs?.(100) ?? Promise.resolve([])])
        // Keep the last good list on IPC failure. On a first failure the local ledger still protects known ends.
        const read = ++owedRead
        void Promise.resolve().then(() => window.workspace.owedHandoffEnds?.()).then(ends => {
          if (!disposed && read > lastOwedAnswer) {
            lastOwedAnswer = read
            setOwedEnds(Array.isArray(ends) ? ends.filter(e => typeof e === 'string').sort().join('\n') : '')
          }
        }, () => { if (!disposed) setOwedEnds(previous => previous ?? '') })
        // hotfix-r2: the judge store's pending owners, polled with the snapshot (the live hook above adds updates between polls).
        // No judge API at all (never answers) counts as answered-empty; a failed call leaves the fold off until one succeeds.
        // hotfix-r4b: an answer without a `cards` array (undefined, malformed) is answered-empty too, never a crash.
        const judge = window.workspace.judge
        if (typeof judge?.list !== 'function') { if (!disposed) setPolledJudgeOwners(p => p ?? []) }
        // 514: the same owners keep the same array (a fresh one each poll re-rendered the map).
        else void Promise.resolve().then(() => judge.list({ state: 'pending' })).then(r => { if (!disposed) { const owners = pendingJudgeOwners(r); setPolledJudgeOwners(p => p && p.join('\n') === owners.join('\n') ? p : owners) } }, () => {})
        const status = FEATURES.agentGraphs ? await window.workspace.graph.status() : { runs: [] }
        const runs: GraphRunView[] = Array.isArray(status.runs) ? status.runs as unknown as GraphRunView[] : []
        const delegated: AgentInteraction[] = runs.filter(r => r.parentRunId).map(r => {
          const parent = runs.find(p => p.runId === r.parentRunId)
          const worker = parent?.nodes[r.parentNodeId ?? '']
          return { id: `run:${r.runId}`, at: r.startedAt ?? 0, updatedAt: r.startedAt ?? 0, kind: 'delegation', status: 'delivered', truncated: false,
            source: { sessionId: `run:${r.parentRunId}:${r.parentNodeId ?? ''}`, paneId: worker?.paneId, title: r.parentNodeId ?? parent?.graph ?? 'Parent run', projectId: parent?.domainId },
            target: { sessionId: `run:${r.runId}`, title: r.graph, projectId: r.domainId },
            text: `Child run ${r.runId}\nParent run ${r.parentRunId}\nAssignment: ${r.params?.task ?? 'See run instructions'}` }
        })
        if (!disposed) {
          // 514: apply only what changed (the previous poll's JSON), so an unchanged poll renders nothing.
          const now = Date.now(), last = lastPoll.current
          const next = { runs, recent: Object.fromEntries(recentTabs.map(t => [t.tabId, t.lastInteractionAt])), items: [...messages, ...delegated].sort((a, b) => b.at - a.at) }
          const keys = { runs: JSON.stringify(next.runs), recent: JSON.stringify(next.recent), items: JSON.stringify(next.items) }
          if (keys.runs !== last.runs) setRuns(next.runs)
          if (keys.recent !== last.recent) setRecent(next.recent)
          if (keys.items !== last.items) setItems(next.items)
          const changed = keys.runs !== last.runs || keys.recent !== last.recent || keys.items !== last.items
          const tick = changed || now - last.at >= MAP_CLOCK_STEP_MS
          if (tick) setChecked(now)
          lastPoll.current = { ...keys, at: tick ? now : last.at }
          usePollClock.setState({ at: now })
          setError(e => (e ? '' : e)); setSnapshotAt(at => at ?? now)
        }
      // 334: a failed poll still counts as the first snapshot attempt, so the hydration budget runs out and the map goes live.
      // Without it a poll that kept throwing held Home in `hydrating` forever: no stored geometry, a full arrange on every render
      // (48 % renderer CPU at idle on the founder's 772 panes, tmp/next191/334-perf/TOP5.md F0).
      } catch (e) { if (!disposed) { setError(String(e)); setSnapshotAt(at => at ?? Date.now()) } }
      // Fast batches until the map is live, then the steady cadence.
      if (!disposed) timer = setTimeout(load, readinessRef.current === 'live' ? LIVE_POLL_MS : HYDRATING_POLL_MS)
    }
    void load()
    return () => { disposed = true; clearTimeout(timer) }
  }, [visible])
  const shown = items.filter(i => !crossOnly || (i.source.projectId && i.target.projectId && i.source.projectId !== i.target.projectId)).slice(0, 100)
  const agents = [...new Map(shown.flatMap(i => [i.source, i.target]).map(a => [identity(a), a])).values()]
  const projects = [...new Set(agents.map(a => a.projectId ?? 'unknown'))]
  const projectName = (id?: string | null) => domains.find(d => d.id === id)?.name ?? 'Unknown project'
  const positions = new Map(agents.map(a => {
    const column = projects.indexOf(a.projectId ?? 'unknown')
    const row = agents.filter(b => (b.projectId ?? 'unknown') === (a.projectId ?? 'unknown')).indexOf(a)
    return [identity(a), { x: 30 + column * 330, y: 65 + row * 100 }]
  }))
  const active = shown.find(i => i.id === selected) ?? shown[0]
  const openAgent = async (a: InteractionAgent) => {
    if (!a.paneId) {
      const run = runs.find(r => `run:${r.runId}` === a.sessionId || a.sessionId.startsWith(`run:${r.runId}:`))
      if (run) await openRun(run).catch(e => setError(String(e)))
      else setError('This interaction endpoint has no open pane')
      return
    }
    try {
      const snapshot = await window.workspace.tabs.snapshot()
      const tab = (Object.values(snapshot.tabs) as TerminalTab[]).find(t => leaves(t.tree).some(p => p.id === a.paneId))
      if (!tab) throw new Error('This agent pane is no longer open')
      useHome.getState().hide()
      await window.workspace.tabs.setActivePane(tab.id, a.paneId)
      await useTerminalStore.getState().setActiveTab(tab.domainId, tab.id)
      window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: tab.domainId, tabId: tab.id } }))
    } catch (e) { setError(String(e)) }
  }
  const receipt = (i: AgentInteraction) => i.status === 'pending' && mapNow - i.at > 90_000 ? 'Delivery uncertain' : i.status === 'delivered' ? 'Delivered' : i.status
  const openRun = async (r: GraphRunView) => {
    const snapshot = await window.workspace.tabs.snapshot()
    const existing = (Object.values(snapshot.tabs) as TerminalTab[]).find(t => t.domainId === (r.domainId ?? null) && leaves(t.tree).some(p => p.viewKind === 'agent-graph'))
    const pane = existing && leaves(existing.tree).find(p => p.viewKind === 'agent-graph')
    let targetTabId = existing?.id
    if (existing && pane) {
      await window.workspace.tabs.updateViewState(existing.id, pane.id, { runId: r.runId, navigationAt: Date.now() })
      await window.workspace.tabs.setActivePane(existing.id, pane.id)
      await useTerminalStore.getState().setActiveTab(existing.domainId, existing.id)
    } else {
      const tab = await window.workspace.tabs.createViewPane({ viewKind: 'agent-graph', domainId: r.domainId ?? null, cwd: r.root, initialState: { runId: r.runId }, title: 'Agent graphs' })
      targetTabId = tab.id
      await useTerminalStore.getState().setActiveTab(r.domainId ?? null, tab.id)
    }
    window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: r.domainId ?? null, tabId: targetTabId } }))
  }
  const matches = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase())
  const filteredAgents = liveAgents.filter(a => matches(`${a.title} ${a.projectName ?? ''} ${a.state}`))
  // 416: one display state with every other surface (lib/display-state.ts): working = mid-task only, monitoring its own
  // count (founder's pick, card fc90687e), a pane with an item he can answer is neither. "N need you" counts ITEMS from the
  // app-level hand set (Reviewer r1 P2-3: two questions from one pane are 2, as in Needs you); a Find query narrows it to
  // the items of the agents it matches.
  const decisions = judgeCards.length
  const hands = useHandMap(), handItems = useHands()
  const displayed = filteredAgents.map(a => displayStateOf(a, paneHasRow(hands, a.paneId)))
  const needs = query.trim() ? handsOn(handItems, new Set(filteredAgents.map(a => a.paneId).filter((id): id is string => !!id))) : handItems
  const working = filteredAgents.filter((_, i) => displayed[i] === 'working')
  const monitoring = filteredAgents.filter((_, i) => displayed[i] === 'monitoring')
  // 223 (founder addendum 2): open requests and past runs are toolbar count chips that open a drawer (grouped by project, own
  // search) — nothing is rendered below the map. The drawer searches on its own, so the lists ignore the map's Find query.
  const requests = openRequests(items)
  const currentRuns = runs.filter(r => runActive(r) || runActivity(r).working.length || runActivity(r).waiting.length)
  const pastRuns = runs.filter(r => !currentRuns.includes(r))
  const byProject = <T,>(rows: T[], projectOf: (row: T) => string | null | undefined, row: (r: T) => HomeDrawerGroup['rows'][number]): HomeDrawerGroup[] => {
    const groups = new Map<string, T[]>()
    for (const r of rows) { const k = projectOf(r) ?? ''; groups.set(k, [...(groups.get(k) ?? []), r]) }
    return [...groups].sort(([a], [b]) => projectName(a).localeCompare(projectName(b))).map(([k, rs]) => ({ key: k || 'none',
      head: <ProjectIdentity project={domainOf(k)} fallbackName={k ? undefined : 'No project'} size="xs" showName />, rows: rs.map(row) }))
  }
  const drawers: HomeDrawerSpec[] = [
    { id: 'requests', title: 'Open requests', unit: 'open', icon: 'sends-to', count: requests.length, hint: 'open requests: delegations and review requests without a delivered reply (delivered is not done)', empty: 'No open requests.',
      groups: byProject(requests, r => r.source.projectId, r => ({ id: r.id, text: `${r.source.title} ${r.target.title} ${projectName(r.source.projectId)} ${projectName(r.target.projectId)} ${handoffPurpose(r)} ${handoffDelivery(r)}`,
        node: <button type="button" onClick={() => { setCrossOnly(false); select(r.id); setSection('connections') }}>
          <span className="home-drawer-line"><EndMark agent={r.source} />{r.source.title}</span>
          <span className="home-drawer-line home-drawer-to"><span aria-label="to">→</span>{r.target.projectId !== r.source.projectId && <ProjectIdentity project={domainOf(r.target.projectId)} fallbackName={r.target.projectId ? undefined : 'No project'} size="xs" showName={false} />}<EndMark agent={r.target} />{r.target.title}</span>
          <span className="home-drawer-meta"><span>{handoffPurpose(r)} · {handoffDelivery(r)}</span><span className="home-drawer-age" title={new Date(r.at).toLocaleString()}>{drawerAge(r.at, mapNow || Date.now())}</span></span>
        </button> })) },
    // 557: graph runs exist only with agent graphs on; without them "0 past runs" named a feature this build does not have.
    ...(!FEATURES.agentGraphs ? [] : [{ id: 'runs', title: 'Past runs', unit: 'past runs', icon: 'schedule', count: pastRuns.length, hint: 'finished or interrupted graph runs', empty: 'No past runs.',
      groups: byProject([...pastRuns].sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0)), r => r.domainId, r => ({ id: r.runId, text: `${r.graph} ${projectName(r.domainId)} ${r.root} ${runLabel(r)}`,
        node: <button type="button" onClick={() => void openRun(r).catch(e => setError(String(e)))}>
          <span className="home-drawer-line"><HomeIcon id={r.interrupted ? 'interrupted' : r.finished && (r.finished.reason === 'completed' || r.finished.ok) ? 'passed' : 'failed'} size={12} /><strong>{r.graph}</strong></span>
          <span className="home-drawer-meta"><span>{runLabel(r)}</span><span className="home-drawer-age" title={r.startedAt ? new Date(r.startedAt).toLocaleString() : undefined}>{drawerAge(r.startedAt, mapNow || Date.now())}</span></span>
        </button> })) } satisfies HomeDrawerSpec]),
  ]
  return <section className="hormesis-home h-full flex flex-col min-h-0 px-3 pb-3 pt-0 gap-2 text-sm" aria-label="Hormesis Home">
    {/* 223: the window's top row in the message log (no blank band above Home): draggable wherever a control is not. */}
    {section === 'connections' && <header className="home-connections-bar draggable-region select-none">
      <button className="home-inline-action" onClick={() => setSection('overview')}>← Back to map</button><strong>Message log</strong><label className="text-xs"><input type="checkbox" checked={crossOnly} onChange={e => setCrossOnly(e.target.checked)} /> Cross-project only</label><span className="ml-auto text-xs text-[rgb(var(--fg-muted))]">{shown.length} of {items.length} interactions{checked ? ` · Checked ${new Date(checked).toLocaleTimeString()}` : ''}</span></header>}
    {error && <p role="alert">{error}</p>}
    {section === 'overview' && <div className="home-overview flex-1 min-h-0 flex flex-col gap-3 overflow-auto">
      <HomeActivityMap visibilityAgents={liveAgents} visible={visible} readiness={readiness} retired={retiredByGroup} asleepFolded={asleepFolded} asleepIdle={asleepIdle} foldedAgents={foldedAgents} archivedTier={archivedTier} onWoke={onWoke} onPackets={onPackets} asleepExpanded={asleepExpanded} asleepShown={showGroup} onToggleAsleep={onToggleAsleep} toolbar={<><div className="home-totals" aria-label="Workspace status">{decisions > 0 ? <button type="button" className="home-totals-decide" data-attention onClick={() => openDecisions({})} title={`${decisions} ${decisions === 1 ? 'decision waits' : 'decisions wait'} on you — open`}><strong>{needs.length}</strong> need you</button> : <span data-attention={needs.length > 0}><strong>{needs.length}</strong> need you</span>}<span><strong>{working.length}</strong> working</span>{monitoring.length > 0 && <span data-monitoring-total><strong>{monitoring.length}</strong> monitoring</span>}<span><strong>{currentRuns.length}</strong> active runs</span>{archivedTotal > 0 && <span data-archived-total title="Archived panes: saved, not running; each resumes when opened"><strong>{archivedTotal}</strong> archived</span>}</div><PollClock agents={liveAgents.length} /></>} drawers={drawers} onMessageLog={() => { setCrossOnly(false); setSection('connections') }} runs={runs} agents={mapAgents} receipts={items} recent={recent} now={mapNow} query={query} onQuery={setQuery} selectedPaneId={inspected?.paneId} onMessages={message => { setCrossOnly(false); select(message.id); setSection('connections') }} onInspect={a => {
        if (a?.paneId) useHome.getState().inspect({ paneId: a.paneId, tabId: a.tabId ?? '', title: a.title }, true)
        else useHome.getState().inspect(undefined)
      }} onAgent={a => void openAgent(a)} onRun={r => void openRun(r).catch(e => setError(String(e)))} />
    </div>}
    {section === 'connections' && <>
    {!shown.length && <p className="text-[rgb(var(--fg-muted))]">No recorded interactions yet.</p>}
    <div className="flex-1 min-h-0 flex flex-wrap gap-3 overflow-auto">
      <div className="flex-1 min-w-72 overflow-auto rounded border border-[rgb(var(--border))] bg-[rgb(var(--bg))]">
        <svg aria-label="Cross-project interaction map" width={Math.max(600, projects.length * 330)} height={Math.max(360, ...projects.map(p => agents.filter(a => (a.projectId ?? 'unknown') === p).length * 100 + 80))}>
          <defs><marker id={marker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0 L10 5 L0 10z" fill="context-stroke" /></marker></defs>
          {projects.map((id, n) => <foreignObject key={id} x={30 + n * 330} y="10" width="300" height="26"><div className="home-map-project-header"><ProjectIdentity project={domainOf(id)} fallbackName={id === 'unknown' ? 'No project recorded' : projectName(id)} size="xs" /></div></foreignObject>)}
          {shown.map(i => {
            const a = positions.get(identity(i.source))!, b = positions.get(identity(i.target))!
            return <path key={i.id} d={`M${a.x + 260},${a.y + 32} C${a.x + 300},${a.y + 32} ${b.x - 40},${b.y + 32} ${b.x},${b.y + 32}`} fill="none" stroke={active?.id === i.id ? 'rgb(var(--accent))' : 'rgb(var(--border))'} strokeWidth={active?.id === i.id ? 3 : 1} markerEnd={`url(#${marker})`}><title>{i.source.title} → {i.target.title}: {i.kind}</title></path>
          })}
          {agents.map(a => { const p = positions.get(identity(a))!; return <g key={identity(a)} role="button" tabIndex={0} aria-label={`Open ${a.title}`} onClick={() => void openAgent(a)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void openAgent(a) } }} style={{ cursor: a.paneId ? 'pointer' : 'default' }}>
            <rect x={p.x} y={p.y} width="260" height="64" rx="8" fill="rgb(var(--bg-panel))" stroke="rgb(var(--border))" />
            {a.paneId && providerOf(identity(a)) && <g transform={`translate(${p.x + 12} ${p.y + 16})`} style={{ fontSize: 14, color: 'rgb(var(--fg))' }}><ProviderMark provider={providerOf(identity(a))} inSvg /></g>}
            <text x={p.x + (a.paneId ? 30 : 12)} y={p.y + 28} fill="rgb(var(--fg))" fontSize="14">{a.title.slice(0, 29)}{a.title.length > 29 ? '…' : ''}</text><title>{a.title}</title>
            <text x={p.x + 12} y={p.y + 48} fill="rgb(var(--fg-muted))" fontSize="11">{a.paneId ? 'Agent pane' : 'Run / unresolved endpoint'}</text>
          </g> })}
        </svg>
      </div>
      <aside className="w-80 max-w-full space-y-2 overflow-auto" aria-label="Interaction history">
        {shown.map(i => <button key={i.id} aria-pressed={active?.id === i.id} onClick={() => select(i.id)} className={`block w-full text-left p-2 rounded border break-words ${active?.id === i.id ? 'border-[rgb(var(--accent))]' : 'border-[rgb(var(--border))]'}`}>
          <span className="block font-medium"><EndMark agent={i.source} />{i.source.title} → <EndMark agent={i.target} />{i.target.title}</span><span className="text-xs text-[rgb(var(--fg-muted))]">{i.kind} · {receipt(i)} · {new Date(i.at).toLocaleTimeString()}</span>
          {!i.id.startsWith('run:') && ['delegation', 'review'].includes(i.kind) && i.status === 'delivered' && !items.some(reply => reply.replyTo === i.id && reply.status === 'delivered') && <span className="block text-xs text-[rgb(var(--accent))]">No linked reply</span>}
        </button>)}
      </aside>
    </div>
    {active && <details open className="max-h-56 overflow-auto border-t border-[rgb(var(--border))] pt-2"><summary>{active.kind} · {receipt(active)} · {new Date(active.at).toLocaleString()}</summary><p className="flex flex-wrap items-center gap-1.5 text-xs text-[rgb(var(--fg-muted))]"><ProjectIdentity project={domainOf(active.source.projectId)} fallbackName={projectName(active.source.projectId)} size="xs" /> → <ProjectIdentity project={domainOf(active.target.projectId)} fallbackName={projectName(active.target.projectId)} size="xs" /> · {active.id}</p><pre className="whitespace-pre-wrap break-words font-sans mt-2">{active.text}</pre>{active.truncated && <p>Excerpt · full message remains in the receiving agent’s conversation.</p>}{active.error && <p role="alert">{active.error}</p>}{active.replyTo && <button className="underline" onClick={() => select(active.replyTo)}>Original request</button>}</details>}
    </>}
  </section>
}
registerView({ kind: 'agent-interactions', displayName: 'Hormesis Home', component: AgentInteractions, initialState: () => ({}) })
