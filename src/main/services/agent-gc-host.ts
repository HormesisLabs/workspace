/**
 * The live side of agent GC: builds a GcSnapshot from the real stores and
 * performs suspend/close. Async reads (history) are split from the synchronous
 * live read so a real prune can check and act with no await in between. Every
 * store is used READ-ONLY except the two actions,
 * which go through tab-store's existing paths (suspendLeafToJournal — the same
 * one the live-agent budget uses — and closePane). Pure decisions stay in
 * agent-gc.ts.
 */
import { app } from 'electron'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, writeSync } from 'fs'
import { readFile } from 'fs/promises'
import { join } from 'path'
import { agentLivenessHost } from './agent-liveness-wiring'
import { accountStore } from './accounts/profiles'
import { DEFAULT_CLAUDE_ACCOUNT_ID } from '../../shared/accounts'
import { ptyManager } from './pty-manager'
import { tabStore } from './tab-store'
import { memoryCriticalNow } from './memory-budget'
import { screenLast } from './agent-suspension'
import { permaBindingOf } from './perma-agents/host'
import { interactions } from './agent-interactions'
import { workGoesOn } from '../../shared/answer-line'
import { getRunStatus, graphNodeFacts, restoreRunHistory } from './agent-graph/runner'
import { obligationRuntime } from './agent-graph/review-return/obligation-runtime'
import { findResumableSessionFromCwd } from './claude-discovery'
import { resolveCodexRolloutPath } from './codex-discovery'
import { resolveConversationPath } from './conversation-tail'
import {
  computeWaits, executePrune, pruneSummary, OPEN_INTERACTION_HORIZON_MS, parseOlderThan, PRUNE_PLAN_TTL_MS, recordPlan, selectPruneCandidates, snapshotOf, waitingOnFrom,
  type ClosedAgentRecord, type GcAssignment, type GcGathered, type GcGatherScope, type GcHost, type GcInteraction, type GcLane, type GcPane, type GcRun, type GcSnapshot,
  type PruneScope,
} from './agent-gc'
import { WorkLimit } from './work-limit'
import { ownEditsOf, repoDirtRead, clearOwnEditsCache, trackedDirt, type OwnEdits } from './pane-own-edits'
import { lanes } from './lanes/host'
import { isOpenLane } from './lanes/machine'

interface RunView {
  runId: string
  graph: string
  finished?: { reason?: string; ok?: boolean }
  interrupted?: boolean
  /** Interrupted with nothing left to drive it (runner `orphanedAt`). */
  orphanedAt?: number
  launchedBy?: { paneId?: string; sessionId?: string }
  supervisorOwner?: { paneId?: string }
  parentRunId?: string
  parentNodeId?: string
  nodes: Record<string, { state: GcRun['nodes'][number]['state']; paneId?: string; sessionId?: string; liveSessionId?: string; undelivered?: unknown }>
  verifies?: Record<string, string>
}

function closedLogPath(): string {
  const dir = join(app.getPath('userData'), 'agent-gc')
  mkdirSync(dir, { recursive: true })
  return join(dir, 'closed.jsonl')
}

/** InteractionStore's own file (agent-interactions.ts). `list()` returns only
 *  the newest 200 records; GC needs every handoff inside the horizon. */
const INTERACTIONS_FILE = 'agent-interactions.json'
const INTERACTION_LIST_CAP = 200

type StoredInteraction = Awaited<ReturnType<ReturnType<typeof interactions>['list']>>[number]

const toGc = (i: StoredInteraction): GcInteraction => ({
  id: i.id, at: i.at, updatedAt: i.updatedAt, kind: i.kind, status: i.status, replyTo: i.replyTo, ...(i.closed ? { closed: true } : {}),
  // 724c: read once here, so the snapshot carries no reply text.
  ...(i.kind === 'reply' && workGoesOn(i.text) ? { goesOn: true as const } : {}),
  source: { paneId: i.source.paneId, sessionId: i.source.sessionId, title: i.source.title },
  target: { paneId: i.target.paneId, sessionId: i.target.sessionId, title: i.target.title },
})

/** The full in-horizon interaction history, read-only. `list()` first so the
 *  store's write queue has flushed; then the file it commits to. If the file
 *  cannot be read, the capped list is used and — when it may be truncated —
 *  `interactionsCompleteFrom` makes the selector fail closed. */
async function readInteractionHistory(now: number): Promise<GcGathered> {
  const read = await readInteractionRecords(now - OPEN_INTERACTION_HORIZON_MS)
  if (!read) return { interactions: [], interactionsUnavailable: true }
  return { interactions: read.records.map(toGc), interactionsCompleteFrom: read.completeFrom }
}

/** The stored interaction records from `since` on, as stored (434 B reads their close and report times too): sent
 *  since then, or closed or reported back on since then. r2 (the agent): a task assigned before the window but closed
 *  inside it is recent evidence (its agent finished a turn), so it is kept; GC applies its own age horizon per record.
 *  Undefined when the store cannot be read at all. */
export async function readInteractionRecords(since: number): Promise<{ records: StoredInteraction[]; completeFrom: number } | undefined> {
  // 532 item 9: the interaction store is SQLite since 499 and holds the whole history: the horizon is read from it. Before,
  // GC read the newest 200 plus the pre-499 JSON file, which 499 renamed to `.migrated`, so the history always looked
  // truncated inside the horizon and EVERY pane was excluded `interactions-unavailable` (1,336 of 1,336 on 326): no idle
  // agent was ever suspended and the live-agent budget never freed. A failed read falls back to the old path (fail closed).
  const store = interactions()
  if (typeof store.historySince === 'function') {
    try { return { records: await store.historySince(since), completeFrom: 0 } } catch { /* the capped list below */ }
  }
  let recent: StoredInteraction[]
  try {
    recent = await interactions().list()
  } catch {
    return undefined
  }
  const byId = new Map(recent.map((i) => [i.id, i]))
  let completeFrom = recent.length >= INTERACTION_LIST_CAP ? Math.min(...recent.map((i) => i.at)) : 0
  try {
    const data = JSON.parse(await readFile(join(app.getPath('userData'), INTERACTIONS_FILE), 'utf8')) as { version?: number; items?: StoredInteraction[] }
    if (data.version !== 1 || !Array.isArray(data.items)) throw new Error('invalid interaction history')
    for (const i of data.items) if (!byId.has(i.id)) byId.set(i.id, i)
    completeFrom = 0
  } catch {
    // Unreadable file: the list alone. Uncapped it is the whole store; capped,
    // `completeFrom` stays at its oldest record and the selector fails closed.
  }
  return { records: [...byId.values()].filter((i) => i.at >= since || (i.closed?.at ?? 0) >= since || (i.reported?.at ?? 0) >= since), completeFrom }
}

/** The per-pane reads (transcript path, resumable path, git dirt) cover `scope` only; the store-wide reads (runs,
 *  interaction history) and the cross-pane facts (who shares a tree) are the same either way. A pane outside the scope has
 *  no evidence in the result, so a decision about it must not be read from this gather. */
export async function gatherGc(scope?: GcGatherScope): Promise<GcGathered> {
  await restoreRunHistory()
  tabStore.indexPaneLookups?.()
  // 544: Antigravity panes are not gathered (no Claude/Codex transcript, no own-edits evidence); 558: `all` still counts shared trees.
  const active = tabStore.listActiveAgentPanes().filter(isGcPane)
  const archived = (tabStore.listArchivedAgentPanes?.() ?? []).filter(isGcPane)
  const all = [...active, ...archived]
  const read = scope
    ? [...active.filter((p) => scope.sessionIds?.has(p.sessionId) || scope.paneIds?.has(p.paneId)), ...archived.filter((p) => scope.paneIds?.has(p.paneId))]
    : all
  await refreshDirtyCache(scope ? read.map(paneCwd).filter((c): c is string => !!c) : undefined)
  const history = await readInteractionHistory(Date.now())
  const [ownEdits, resumability] = await Promise.all([gatherOwnEdits(read, all), gatherResumability(read)])
  return { ...history, ownEdits, resumability }
}

type AgentPaneRow = ReturnType<typeof tabStore.listActiveAgentPanes>[number]
type GcPaneRow = AgentPaneRow & { kind: 'claude' | 'codex' }
const isGcPane = <P extends { kind: string }>(p: P): p is P & { kind: 'claude' | 'codex' } => p.kind !== 'antigravity'

function paneCwd(p: { paneId: string }): string | undefined {
  const found = tabStore.findPaneById(p.paneId)
  return found?.leaf.cwd ?? (found ? tabStore.get(found.tabId)?.cwd : undefined)
}

/** 488: expensive path/provenance reads happen in the asynchronous gather.
 * Retain only paths and ownership identity, not transcript content. */
async function gatherResumability(panes: GcPaneRow[]): Promise<NonNullable<GcGathered['resumability']>> {
  const out = new Map<string, { identity: string; path: string }>()
  for (const pane of panes) {
    // Also yield when every answer is cached or missing; never one microtask chain for the fleet.
    await new Promise<void>(resolve => setImmediate(resolve))
    const found = tabStore.findPaneById(pane.paneId)
    if (!found) continue
    const cwd = found.leaf.cwd ?? tabStore.get(found.tabId)?.cwd
    const id = (pane.kind === 'claude' ? pane.claudeSessionId : pane.codexSessionId) ?? null
    if (!cwd || !id) continue
    const account = found.leaf.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID
    try {
      const root = pane.kind === 'claude' ? accountStore().projectsDirFor(account) : null
      const path = pane.kind === 'claude'
        ? root ? await findResumableSessionFromCwd(cwd, id, root) : null
        : resolveCodexRolloutPath(found.leaf.codexRolloutPath, id)
      if (path) out.set(pane.paneId, { identity: JSON.stringify([pane.kind, id, cwd, account, found.leaf.codexRolloutPath]), path })
    } catch { /* unreadable evidence keeps the pane */ }
  }
  return out
}

/** 265: every agent pane's own uncommitted edits, read before the synchronous check-and-act. Four at a time.
 *  558: reads `panes`; whether a tree is shared is still counted over `all` (every agent pane, archived ones too). */
async function gatherOwnEdits(panes: GcPaneRow[], all: GcPaneRow[]): Promise<Map<string, OwnEdits>> {
  const cwdOf = (paneId: string) => {
    const found = tabStore.findPaneById(paneId)
    const tab = found ? tabStore.get(found.tabId) : undefined
    return { cwd: found?.leaf.cwd ?? tab?.cwd, leaf: found?.leaf, tabCwd: tab?.cwd, graphRun: tab?.graphRun }
  }
  const counts = new Map<string, number>()
  const sharedDirs = new Set<string>()
  for (const p of all) {
    const { cwd: c, tabCwd } = cwdOf(p.paneId)
    if (c) counts.set(c, (counts.get(c) ?? 0) + 1)
    if (tabCwd) sharedDirs.add(tabCwd)
  }
  for (const [c, n] of counts) if (n > 1) sharedDirs.add(c)
  const out = new Map<string, OwnEdits>()
  let next = 0
  const worker = async () => {
    while (next < panes.length) {
      const p = panes[next++]
      const { cwd, leaf, tabCwd, graphRun } = cwdOf(p.paneId)
      try {
        const kind = p.kind === 'codex' ? 'codex' as const : 'claude' as const
        const conv = kind === 'claude' ? p.claudeSessionId : p.codexSessionId
        const transcriptPath = !conv ? null : kind === 'claude'
          ? await resolveConversationPath({ sessionId: conv, cwd }).catch(() => null)
          : resolveCodexRolloutPath(leaf?.codexRolloutPath, conv)
        // 315: a node pane of a run that is over may be judged by when its shared tree's dirt was made.
        const facts = graphRun ? graphNodeFacts(graphRun.id, graphRun.nodeId) : null
        out.set(p.paneId, await ownEditsOf({
          kind, cwd, transcriptPath, sharedDirs,
          ownTree: !!cwd && !!leaf?.cwd && leaf.cwd !== tabCwd && (counts.get(cwd) ?? 1) === 1,
          ...(facts?.over && facts.startedAt ? { overRun: { runId: facts.runId, startedAt: facts.startedAt } } : {}),
        }))
      } catch {
        out.set(p.paneId, { kind: 'unknown', detail: 'could not read its working tree or transcript; edit ownership unknown' })
      }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()])
  return out
}

/** 640: the pane is a graph node of a run that is over and never received its brief (`graphNodeFacts`: no `briefedAt`). */
function unbriefedNodeOfOverRun(paneId: string): boolean {
  const found = tabStore.findPaneById(paneId)
  const graphRun = found ? tabStore.get(found.tabId)?.graphRun : undefined
  if (!graphRun) return false
  try {
    const facts = graphNodeFacts(graphRun.id, graphRun.nodeId)
    return !!facts?.over && !facts.briefed
  } catch { return false }
}

/** SYNCHRONOUS: every live fact about panes, runs and obligations is read
 *  here, at call time. No await, no deferred read. */
/** A perma-agent binding, read synchronously (cached definitions). */
function permaOf(paneId: string): GcPane['perma'] {
  if (!tabStore.findPaneById(paneId)?.leaf.permaAgentId) return undefined
  const b = permaBindingOf(paneId)
  return b ? { id: b.id, displayName: b.displayName } : undefined
}

/** Open lanes, flattened to their cast; 516: the closed ones apart (`doneLanes`). Unreadable → the caller fails closed. */
function liveLanes(): { lanes: GcLane[]; doneLanes: GcLane[] } | { lanesUnavailable: true } {
  try {
    const all = lanes().list().map((r) => ({
      open: isOpenLane(r),
      lane: {
        id: r.id, state: r.state,
        ownerPaneId: r.owner.paneId, reviewerPaneId: r.reviewer.paneId, additionalReviewerPaneId: r.additionalReviewer?.paneId ?? null,
        integratorPaneId: r.integrator?.paneId ?? null, leadPaneId: r.lead?.paneId ?? null, updatedAt: r.updatedAt,
        emptyAuto: !!r.auto && r.state === 'assigned' && !r.deliveries,
      },
    }))
    return { lanes: all.filter((x) => x.open).map((x) => x.lane), doneLanes: all.filter((x) => !x.open).map((x) => x.lane) }
  } catch {
    return { lanesUnavailable: true }
  }
}

/**
 * Uncommitted work in a pane's cwd.
 *
 * Disk-touching and shelling out, so: asked only for panes nothing cheaper
 * already excludes (`evaluatePane` calls it last), and cached per cwd for the
 * sweep interval — several panes share one project folder, and the sweep runs
 * every minute.
 *
 * A directory that is not a repo is a clean answer (`false`), not a failure:
 * there is no uncommitted work where there is no repo. A git that times out or
 * cannot be run IS a failure, and fails closed — we could not prove the tree
 * is clean, and an agent's half-made edit is worth more than a suspension.
 */
const DIRTY_CACHE_MS = 55_000
const dirtyCache = new Map<string, { at: number; dirty: boolean }>()

/** The synchronous decision never shells out: unknown evidence keeps the pane. */
export function treeIsDirty(cwd: string | undefined, now = Date.now()): boolean {
  if (!cwd) return false
  const hit = dirtyCache.get(cwd)
  return hit && now - hit.at < DIRTY_CACHE_MS ? hit.dirty : true
}

const dirtyReads = new WorkLimit(4)
let dirtyGeneration = 0
/** Async gather, unique cwd and at most four git children per invocation. */
export async function refreshDirtyCache(cwds?: Iterable<string>): Promise<void> {
  const paths = [...new Set(cwds ?? [...tabStore.listActiveAgentPanes().filter((p): p is typeof p & { kind: 'claude' | 'codex' } => p.kind !== 'antigravity'), ...(tabStore.listArchivedAgentPanes?.().filter((p): p is typeof p & { kind: 'claude' | 'codex' } => p.kind !== 'antigravity') ?? [])]
    .map(p => {
      const found = tabStore.findPaneById(p.paneId)
      return found?.leaf.cwd ?? (found ? tabStore.get(found.tabId)?.cwd : undefined)
    }).filter((p): p is string => !!p))]
  let next = 0
  const worker = async () => {
    while (next < paths.length) {
      const cwd = paths[next++]
      const hit = dirtyCache.get(cwd)
      if (hit && Date.now() - hit.at < DIRTY_CACHE_MS) continue
      await dirtyReads.run(cwd, async () => {
        const generation = dirtyGeneration
        const read = repoDirtRead(cwd)
        // The cwd fallback cannot tell whose tree it is: an untracked file outside tmp/ still counts, as on an own tree.
        const dirt = trackedDirt(await read.value, true)
        const dirty = dirt === 'error' || (dirt !== 'not-repo' && dirt.dirty.length > 0)
        if (generation === dirtyGeneration) {
          dirtyCache.set(cwd, { at: read.at, dirty })
          while (dirtyCache.size > 1024) dirtyCache.delete(dirtyCache.keys().next().value!)
        }
      })
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, paths.length) }, worker))
}

/** Test seam + a way to force a re-read after a known commit. */
export function clearDirtyCache(): void {
  dirtyGeneration++
  dirtyCache.clear()
  clearOwnEditsCache()
}

/** 480: the composer's draft latch, when this build's pty manager can say (a test double without it reads nothing). */
function draftOf(sessionId: string): { draft?: boolean } {
  try {
    const draft = ptyManager.composerDraft?.(sessionId)
    return draft === undefined ? {} : { draft }
  } catch { return {} }
}

/** 618: the session's idle clock, when this build's pty manager can say (a test double without it reads the output clocks). */
function activityOf(sessionId: string): { activityAt?: number } {
  try {
    const at = ptyManager.activityAt?.(sessionId)
    return at === undefined ? {} : { activityAt: at }
  } catch { return {} }
}

export function liveGcSnapshotNow(gathered: GcGathered): GcSnapshot {
  tabStore.indexPaneLookups?.()
  const now = Date.now()
  const states = ptyManager.getAgentStates(now)
  const susp = new Map(ptyManager.getSuspensionSnapshot(now).map((r) => [r.sessionId, r]))
  const sessions = new Map(ptyManager.listSessions().map((s) => [s.id, s]))
  const panes: GcPane[] = tabStore.listActiveAgentPanes().filter((p): p is typeof p & { kind: 'claude' | 'codex' } => p.kind !== 'antigravity').map((p) => {
    const s = sessions.get(p.sessionId)
    const r = susp.get(p.sessionId)
    return {
      paneId: p.paneId, sessionId: p.sessionId, tabId: p.tabId, kind: p.kind,
      title: p.displayName, projectId: p.domainId, group: p.group,
      // 640: stopped at a usage limit or a sign-in prompt is a turn that is over, not a prompt the agent waits on: its limit
      // menu read `blocked`, a hard keep, so no lead could archive it. Its waiting messages still keep it from every
      // automatic pass (`pending-messages`); a lead's archive keeps them on disk (630 `keepUndelivered`).
      state: (states[p.sessionId] === 'hung' && ptyManager.hungReleased(p.sessionId)) || ptyManager.capacityStopOf?.(p.sessionId, now) ? 'idle' : states[p.sessionId] ?? 'gone',
      suspended: r?.suspended ?? false,
      visible: r?.visible ?? false,
      // No pin exists for agent panes in this build; the selector honours one
      // as soon as a UI records it.
      pinned: false,
      perma: permaOf(p.paneId),
      conversationId: (p.kind === 'claude' ? p.claudeSessionId : p.codexSessionId) ?? null,
      lastAgentOutputAt: s?.lastAgentOutputAt ?? 0,
      // 516 A: the human's own keys (409's `lastHumanActedAt`); `lastHumanInputAt` also carries xterm's focus and cursor
      // replies, which read as "you typed here" on panes nobody typed in.
      lastHumanInputAt: s?.lastHumanActedAt ?? 0,
      lastOutputAt: s?.lastOutputAt ?? 0,
      ...activityOf(p.sessionId),
      ...draftOf(p.sessionId),
      ...(p.restoringAsleep ? { asleep: true } : {}),
    }
  })
  // Archived panes (founder.139) have no PTY but are still agents: a handoff
  // addressed to one is waiting on a finished agent, not a gone one, and the
  // archive stamp stands in for its last output (it was idle until then).
  for (const p of tabStore.listArchivedAgentPanes?.().filter((p): p is typeof p & { kind: 'claude' | 'codex' } => p.kind !== 'antigravity') ?? []) {
    panes.push({
      paneId: p.paneId, sessionId: p.sessionId, tabId: p.tabId, kind: p.kind,
      title: p.displayName, projectId: p.domainId, group: p.group,
      state: 'idle', suspended: true, archived: true, visible: false, pinned: false,
      perma: permaOf(p.paneId),
      conversationId: (p.kind === 'claude' ? p.claudeSessionId : p.codexSessionId) ?? null,
      lastAgentOutputAt: p.archivedAt, lastHumanInputAt: 0, lastOutputAt: p.archivedAt,
    })
  }

  const runs: GcRun[] = ((getRunStatus() as RunView[] | null) ?? []).map((v) => ({
    runId: v.runId, graph: v.graph,
    // Unfinished is active. A restart marks every in-flight run `interrupted`
    // until someone recovers it; that is recoverable work, not a finished run.
    // 310: an ORPHANED run (interrupted, and boot recovery found nothing that will ever drive it) is not: like a
    // finished (abandoned, failed, stopped) run it no longer holds its node panes, which the archive policy may then
    // archive (conversation kept, resumable). Stop and archive also release a run.
    active: !v.finished && !v.orphanedAt,
    outcome: v.finished ? v.finished.reason ?? (v.finished.ok ? 'completed' : 'failed') : v.orphanedAt ? 'interrupted, orphaned' : v.interrupted ? 'interrupted, unfinished' : undefined,
    launchedBy: v.launchedBy ? { paneId: v.launchedBy.paneId, sessionId: v.launchedBy.sessionId } : undefined,
    supervisorPaneId: v.supervisorOwner?.paneId,
    parentRunId: v.parentRunId, parentNodeId: v.parentNodeId,
    nodes: Object.entries(v.nodes ?? {}).map(([nodeId, n]) => ({
      nodeId, state: n.state, paneId: n.paneId, sessionId: n.liveSessionId || n.sessionId, undelivered: !!n.undelivered, verifies: v.verifies?.[nodeId],
    })),
  }))

  let assignments: GcAssignment[] = []
  let obligationsUnavailable = false
  try {
    const d = obligationRuntime().ledger.snapshot()
    assignments = d.assignments.map((a) => {
      const o = d.obligations.find((x) => x.id === a.next)
      return {
        id: a.id, state: a.state, leadPaneId: a.lead.paneId,
        next: o ? { id: o.id, ownerPaneId: o.owner.paneId, kind: o.kind, state: o.state, capability: o.capability.state } : undefined,
      }
    })
  } catch {
    obligationsUnavailable = true
  }

  const cwdByPane = new Map(panes.map(pane => {
    const found = tabStore.findPaneById(pane.paneId)
    return [pane.paneId, found?.leaf.cwd ?? (found ? tabStore.get(found.tabId)?.cwd : undefined)] as const
  }))
  const cwdCounts = new Map<string, number>()
  for (const cwd of cwdByPane.values()) if (cwd) cwdCounts.set(cwd, (cwdCounts.get(cwd) ?? 0) + 1)
  return {
    now, panes, runs, assignments, obligationsUnavailable, ...liveLanes(), ...gathered,
    unstagedWorkDetail: pane => {
      const own = gathered.ownEdits?.get(pane.paneId)
      if (own && own.kind !== 'clean') return own.detail
      const cwd = cwdByPane.get(pane.paneId)
      const count = cwd ? cwdCounts.get(cwd) ?? 1 : 1
      return count > 1
        ? `uncommitted changes in shared working tree (${count} panes); edit ownership unknown`
        : 'uncommitted changes in working tree; edit ownership unknown'
    },
    unstagedWorkSharers: pane => {
      const cwd = cwdByPane.get(pane.paneId)
      return cwd ? cwdCounts.get(cwd) ?? 1 : 1
    },
    hasUnstagedWork: (pane) => {
      // 265: the pane's OWN edits when the gather read them; shared dirt it did not write never holds it.
      const own = gathered.ownEdits?.get(pane.paneId)
      if (own) return own.kind !== 'clean'
      const found = tabStore.findPaneById(pane.paneId)
      return treeIsDirty(found?.leaf.cwd ?? (found ? tabStore.get(found.tabId)?.cwd : undefined), now)
    },
    // 192: the liveness sweep's own verdict — agent process gone — plus no
    // conversation id is a pane with nothing to resume. 'unknown' never counts.
    // 193: a claude id nothing ever wrote (pre-assigned `--session-id`) counts as none.
    // Liveness first: the disk scan runs only for panes whose agent is gone.
    // 640: or a graph node's pane whose run is over and never briefed it, and that holds no conversation: the run gave up
    // waiting for a slot, the pane started afterwards anyway and sits at an empty prompt (measured 14 Nov: ~10 of 34 live
    // panes on the founder's fleet). Nothing was ever said to it, so closing it loses nothing; `not-resumable` held it for good.
    neverStarted: (pane) => !pane.archived
      && (agentLivenessHost().livenessOf(pane.sessionId)?.liveness === 'exited' || unbriefedNodeOfOverRun(pane.paneId))
      && (!pane.conversationId || (pane.kind === 'claude' && accountStore().profileForClaudeSession(pane.conversationId) === null)),
    // 571: the same, or an agent up with no conversation (`stuck`: an empty prompt, a picker): nothing was ever said to it.
    noConversation: (pane) => !pane.archived
      && ['exited', 'stuck'].includes(agentLivenessHost().livenessOf(pane.sessionId)?.liveness ?? '')
      && (!pane.conversationId || (pane.kind === 'claude' && accountStore().profileForClaudeSession(pane.conversationId) === null)),
    isResumable: (pane) => {
      const found = tabStore.findPaneById(pane.paneId)
      if (!found || !pane.conversationId) return false
      const cwd = found.leaf.cwd ?? tabStore.get(found.tabId)?.cwd
      if (!cwd) return false
      const evidence = gathered.resumability?.get(pane.paneId)
      const identity = JSON.stringify([pane.kind, pane.conversationId, cwd, found.leaf.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID, found.leaf.codexRolloutPath])
      // No restore/adoption in a synchronous policy decision. Recheck the pane's
      // account/conversation and existence at the act, so stale evidence cannot archive it.
      return !!evidence && evidence.identity === identity && existsSync(evidence.path)
    },
  }
}

async function prepareClose(paneId: string): Promise<{ cwd?: string; transcriptPath: string | null; accountProfileId: string | null }> {
  const found = tabStore.findPaneById(paneId)
  if (!found) throw new Error('pane no longer resolvable; not closed')
  const cwd = found.leaf.cwd ?? tabStore.get(found.tabId)?.cwd
  const kind = found.leaf.paneKind
  const transcriptPath = kind === 'claude' && found.leaf.claudeSessionId
    ? await resolveConversationPath({ sessionId: found.leaf.claudeSessionId, cwd }).catch(() => null)
    : kind === 'codex' && found.leaf.codexSessionId
      ? resolveCodexRolloutPath(found.leaf.codexRolloutPath, found.leaf.codexSessionId)
      : null
  // 375 r2: the account the conversation lives on, so a later resume (Open on its Needs-you item) runs on it.
  return { cwd, transcriptPath, accountProfileId: kind === 'claude' ? found.leaf.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID : null }
}

/** SYNCHRONOUS and durable: a crash between this and the close leaves an open
 *  pane with a record, never a closed pane without one. */
function commitClosed(record: ClosedAgentRecord): void {
  const fd = openSync(closedLogPath(), 'a', 0o600)
  try {
    writeSync(fd, `${JSON.stringify(record)}\n`)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

export const liveGcHost: GcHost = {
  gather: gatherGc,
  snapshotNow: liveGcSnapshotNow,
  prepareClose,
  commitClosed,
  // Suspend archives since founder.139, so it passes the archive hard keeps
  // too (monitor/loop, keep-alive, 24h input, last-used, waited-on), checked
  // in the same synchronous block as the T3 re-check. Imported lazily:
  // pane-archive-host imports this module.
  // 653: critical memory (critical pressure or 642's recovery window), read live from the governor's last sample.
  memoryCritical: () => memoryCriticalNow(),
  // 653 r2: on screen (647: the renderer's word) and focused, read live, for the prune's act order at critical memory.
  screenOf: (paneId) => {
    const sessionId = tabStore.findPaneById(paneId)?.leaf.sessionId
    return {
      visible: !!sessionId && ptyManager.getSessionRuntime?.(sessionId)?.visible === true,
      focused: !!sessionId && sessionId === (tabStore.focusedPaneSessionId?.() ?? null),
    }
  },
  previewSuspend: async (paneIds, olderThanMs, opts) => {
    const archive = await import('./pane-archive-host')
    const { evaluateAgentForArchive, evaluationContext } = await import('./pane-archive')
    // 558: the preview judges these panes alone; their own evidence is all the gather needs.
    const g = await archive.gatherArchive(archive.liveArchiveDeps, new Set(paneIds), { gcOnly: true })
    const snap = archive.archiveSnapshotNow(g)
    const ctx = evaluationContext(snap)
    return new Map(paneIds.map(id => {
      const pane = snap.gc.panes.find(p => p.paneId === id)
      const keeps = pane ? evaluateAgentForArchive(snap, pane, { olderThanMs, rules: opts?.memoryCritical ? 'memory' : 'policy' }, ctx).keeps
        : [{ code: 'gone', detail: 'pane is gone' }]
      return [id, keeps.map(k => ({ code: 'archive-keep' as const, detail: `${k.code}: ${k.detail}` }))]
    }))
  },
  prepareSuspend: async (paneId) => {
    const archive = await import('./pane-archive-host')
    return { archive, gathered: await archive.gatherArchive(archive.liveArchiveDeps, new Set([paneId]), { gcOnly: true }) }
  },
  suspend: (sessionId, ctx) => {
    const prepared = ctx?.prepared as { archive: typeof import('./pane-archive-host'); gathered: import('./pane-archive-host').ArchiveGathered } | undefined
    if (!prepared) return { ok: false, detail: 'archive evidence not gathered; cannot prove no hard keep' }
    const found = tabStore.findPaneBySessionId(sessionId)
    if (!found) return { ok: false, detail: 'pane is gone' }
    // 653: at critical memory (re-read by executePrune at this act) the `memory` rules: an idle pane on screen may sleep.
    const out = ctx?.memoryCritical
      ? prepared.archive.checkAndArchiveNow(prepared.gathered, found.leaf.id, ctx.olderThanMs, 'memory', 'suspend', { source: 'agent', why: `agents.prune at critical memory: ${ctx.memoryCritical}` })
      : prepared.archive.checkAndArchiveNow(prepared.gathered, found.leaf.id, ctx?.olderThanMs ?? 0, 'policy', 'suspend')
    if (out.outcome === 'archived') return true
    return { ok: false, detail: out.keeps?.length ? `kept: ${out.keeps.map((k) => `${k.code} (${k.detail})`).join('; ')}` : out.detail }
  },
  close: (tabId, paneId) => { tabStore.closePane(tabId, paneId) },
}

/** A full snapshot: async reads first, then every live fact read synchronously. */
export function liveGcSnapshot(): Promise<GcSnapshot> {
  return snapshotOf(liveGcHost)
}

/** 558: the same snapshot with per-pane evidence for `scope` only (every pane is still in `panes`, so waits and shared
 *  trees read the same). Only an evaluation of a pane IN the scope may be read from it. */
export async function liveGcSnapshotScoped(scope: GcGatherScope): Promise<GcSnapshot> {
  return liveGcSnapshotNow(await gatherGc(scope))
}

/** Agents closed by GC, newest first — each with the command that resumes it. */
export async function listClosedAgents(limit = 200): Promise<ClosedAgentRecord[]> {
  let text: string
  try {
    text = await readFile(closedLogPath(), 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
  const out: ClosedAgentRecord[] = []
  for (const line of text.split('\n').reverse()) {
    if (!line.trim()) continue
    try { out.push(JSON.parse(line)) } catch { /* torn trailing line */ }
    if (out.length >= limit) break
  }
  return out
}

export interface RouteResult { status: number; body: unknown }

/** 653: what a suspend prune does at critical memory, in its summary and `memoryCritical.rule`. */
export const CRITICAL_PRUNE_RULE = 'Critical memory: idle agents on screen may be suspended too (they stay in place asleep, keep their messages, and wake on a click, a key or a message); leads, panes with a pending card, working agents and panes typed in within the last 2 min are never suspended, and the pane you are focused on is listed and acted on last.'

/** POST /api/agents/prune. Dry run unless `dryRun === false`; a real run needs
 *  the dry run's planId and an explicit subset of its candidate paneIds. */
export async function handlePruneRequest(raw: unknown, callerSessionId: string | null, host: GcHost = liveGcHost): Promise<RouteResult> {
  const body = (raw && typeof raw === 'object' ? raw : {}) as { dryRun?: unknown; olderThan?: unknown; scope?: unknown; action?: unknown; planId?: unknown; paneIds?: unknown }
  const action = body.action ?? 'suspend'
  if (action !== 'suspend' && action !== 'close') return { status: 400, body: { error: "action must be 'suspend' or 'close'" } }

  if (body.dryRun === false) {
    if (typeof body.planId !== 'string' || !Array.isArray(body.paneIds) || !body.paneIds.every((id) => typeof id === 'string')) {
      return { status: 400, body: { error: 'dryRun:false requires planId and paneIds (string[]) from a dry run' } }
    }
    const result = await executePrune(host, { planId: body.planId, paneIds: body.paneIds as string[], action: body.action === undefined ? undefined : action, callerSessionId })
    return { status: result.ok ? 200 : 409, body: { dryRun: false, ...result } }
  }

  const olderThanMs = parseOlderThan(body.olderThan)
  if (olderThanMs === undefined) return { status: 400, body: { error: "olderThan must be milliseconds or a duration like '2h', '90m'" } }
  let scope: PruneScope | undefined
  if (body.scope === 'project' || body.scope === 'group') {
    const found = callerSessionId ? tabStore.findPaneBySessionId(callerSessionId) : null
    const tab = found ? tabStore.get(found.tabId) : undefined
    if (!tab) return { status: 400, body: { error: `scope '${body.scope}' needs a calling workspace pane; pass { projectId } or { group } instead` } }
    if (body.scope === 'project') {
      if (!tab.domainId) return { status: 400, body: { error: 'calling pane has no project' } }
      scope = { projectId: tab.domainId }
    } else {
      if (!tab.group) return { status: 400, body: { error: 'calling pane has no group' } }
      scope = { group: tab.group }
    }
  } else if (body.scope && typeof body.scope === 'object') {
    const s = body.scope as Record<string, unknown>
    scope = {
      projectId: typeof s.projectId === 'string' ? s.projectId : undefined,
      group: typeof s.group === 'string' ? s.group : undefined,
      runId: typeof s.runId === 'string' ? s.runId : undefined,
    }
  } else if (body.scope !== undefined && body.scope !== 'all') {
    return { status: 400, body: { error: "scope must be 'all', 'project', 'group' or { projectId, group, runId }" } }
  }

  const snap = await snapshotOf(host)
  // 653: a suspend at critical memory follows the budget's critical rule (the archive's `memory` rules) and says so.
  const critical = action === 'suspend' ? host.memoryCritical?.() ?? null : null
  const proposal = selectPruneCandidates(snap, { action, olderThanMs, scope, callerSessionId, ...(critical ? { memoryCritical: true } : {}) })
  if (action === 'suspend' && host.previewSuspend && proposal.candidates.length) {
    const ids = proposal.candidates.map(c => c.paneId)
    const keeps = critical ? await host.previewSuspend(ids, olderThanMs, { memoryCritical: true }) : await host.previewSuspend(ids, olderThanMs)
    proposal.candidates = proposal.candidates.filter(c => {
      const held = keeps.get(c.paneId)
      if (!held?.length) return true
      proposal.excluded.push({ ...c, category: null, reasons: [], exclusions: held })
      return false
    })
    proposal.summary = pruneSummary(action, proposal.candidates, proposal.excluded)
  }
  if (critical) {
    proposal.summary = `${CRITICAL_PRUNE_RULE} ${proposal.summary}`
    // The same order as the budget's critical pass: off screen first, then on screen, the focused pane last.
    const focused = tabStore.focusedPaneSessionId?.() ?? null
    const onScreen = new Set(snap.panes.filter((p) => p.visible).map((p) => p.paneId))
    proposal.candidates = screenLast(proposal.candidates.map((c) => ({ c, visible: onScreen.has(c.paneId), focused: c.sessionId === focused }))).map((x) => x.c)
  }
  const plan = recordPlan(proposal, scope, snap.now)
  const excludedBy: Record<string, number> = {}
  for (const e of proposal.excluded) for (const x of e.exclusions) excludedBy[x.code] = (excludedBy[x.code] ?? 0) + 1
  return {
    status: 200,
    body: {
      dryRun: true,
      planId: plan.planId,
      expiresAt: plan.createdAt + PRUNE_PLAN_TTL_MS,
      action,
      olderThanMs,
      scope: scope ?? 'all',
      summary: proposal.summary,
      ...(critical ? { memoryCritical: { why: critical, rule: CRITICAL_PRUNE_RULE } } : {}),
      candidates: proposal.candidates.map((c) => ({ paneId: c.paneId, title: c.title, projectId: c.projectId, group: c.group, state: c.state, suspended: c.suspended, idleMs: c.idleMs, category: c.category, reasons: c.reasons })),
      excludedBy,
      excluded: proposal.excluded.map((e) => ({ paneId: e.paneId, title: e.title, group: e.group, state: e.state, exclusions: e.exclusions })),
    },
  }
}

/** GET /api/agents/waiting-on: one pane, or every pane with an open wait. */
export async function handleWaitingOnRequest(paneId: string | undefined, snapshot: () => Promise<GcSnapshot> = liveGcSnapshot): Promise<unknown> {
  const snap = await snapshot()
  const waits = computeWaits(snap)
  if (paneId) return waitingOnFrom(snap, paneId, waits)
  return { panes: [...waits.keys()].map((id) => waitingOnFrom(snap, id, waits)) }
}
