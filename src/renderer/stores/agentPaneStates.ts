import type { AgentActivitySnapshot } from '../../shared/agent-activity'
import { applyAgentPanes, instrumentKey, type AgentPanesHeld, type AgentPanesPacked } from '../../shared/agent-panes-wire'
import type { ThroughputInstrument } from '../../shared/throughput-instrument'
import { useCallback, useRef, useSyncExternalStore } from 'react'
import type { AgentPaneState } from '../../shared/agent-busy'
import { stableTitleKey } from '../../shared/title-key'

/**
 * Live agent panes — state, project and tab title — polled once for the whole
 * window.
 *
 * One poll, many readers: the sidebar renders a dot per agent row and the
 * Recent list renders more, and N components each polling would mean N IPCs per
 * tick for data that is one map in main. Same useSyncExternalStore idiom as the
 * agent-count and notification stores.
 *
 * A session absent from the map has no live PTY — the caller renders 'gone'.
 * That distinction is the point: an unvisited pane paints nothing, and this is
 * what keeps "running but not yet drawn" from reading as "dead".
 */

export type { AgentPaneState }

/** One live agent pane. The status bar counts these rows and lists these rows,
 *  so a count can never disagree with what it shows you. */
export interface AgentContextFacts {
  perTurn: number
  perHour: number | null
  cacheHit: number | null
  turnsPerHour: number | null
  /** Threshold in tokens (share × the window the harness reported); null when no window was reported (191). */
  cap: number | null
  /** The reported context window; null = not reported. */
  window?: number | null
  level: 'ok' | 'soft' | 'hard'
  role: 'worker' | 'reviewer' | 'lead' | 'monitor'
  at: number | null
  rotation?: { when: 'now' | 'at-boundary' | 'wait-idle' | 'blocked-mid-work'; why: string; deferred: boolean; emergency: boolean; action?: 'compact' | 'rotate' }
}

export interface AgentPaneRow {
  availability?: import('../../shared/agent-visible-status').AgentAvailability
  /** 701: set when the agent's own status report says limit or sign-in (never a question or a permission). */
  reportBlock?: import('../../shared/agent-visible-status').ReportBlock
  /** 308: the live-agent budget a queued pane waits on ("Queued · budget full (60 of 60)"). */
  budget?: import('../../shared/agent-visible-status').BudgetFull
  displayName?: string | null
  agentIdentity?: { name: string; role: string; source?: string } | null
  group?: string | null
  spawnedBy?: string | null
  provider?: 'claude' | 'codex' | 'antigravity'
  nativeSessionId?: string | null
  /** Claude panes: the account profile the agent runs on (S4). */
  accountProfileId?: string | null
  /** When the pane last moved to that account: plan readings observed before it belong to the previous account. */
  accountMovedAt?: number
  /** The account's label, for the card and details (null: the built-in default). */
  accountLabel?: string | null
  /** 511 S4: how that account was chosen at spawn (or the move since), for the badge's "why this account" line. */
  accountPlacement?: Pick<import('../../shared/accounts').AccountPlacement, 'via' | 'why'>
  /** Context caps (165): tokens re-submitted per turn, per hour, cache-hit share, the role's cap, and any proposed rotation. */
  context?: AgentContextFacts
  /** A move waiting for the agent's next idle boundary (move-when-idle). */
  pendingMove?: { toId: string; toLabel: string; requestedAt: number; expiresAt: number; requestedBy: 'human' | 'agent'; requestedByTitle?: string; status: 'pending' | 'awaiting-confirm' | 'moving'; waitingOn?: string }
  activity?: AgentActivitySnapshot
  sessionId: string
  tabId: string
  paneId: string
  projectId: string | null
  projectName: string | null
  title: string
  state: AgentPaneState
  /** 230/233: the kind of Claude screen in front of its composer ('trust', 'login'… main's AgentDialogKind), while one
   *  is up. The dock's Esc goes to Claude then. */
  dialog?: string
  /** When this pane's agent last produced output. 0 = never. Feeds Recent's
   *  "last activity" sort; see lib/recent-sort. */
  lastOutputAt?: number
  /** Restart-resume (D38): the restart cut this pane's turn off and nothing
   *  has continued it. An overlay on `state`, not a state. */
  /** 192: the pane's turn ended on an ask — whom it waits on, since when. Present only while `state` is awaiting. */
  waitingOn?: import('../../shared/pane-wait').PaneWait
  /** 434 B: an idle pane's open hand-off to another agent (shared/handoff-wait.ts). Its display state is `waiting`. */
  handoffWait?: import('../../shared/handoff-wait').HandoffWait
  /** 422: what a `monitoring` pane waits on (main's fixed vocabulary). */
  monitoringOn?: import('../../shared/agent-busy').MonitoringWait
  /** 296: workers' permission prompts waiting on this pane as their lead (its card's chip). */
  pendingApprovals?: import('../../shared/lead-approvals').LeadPendingApproval[]
  interrupted?: { cutAt: number | null; reason: string; run?: { runId: string; nodeId: string; graph: string; scheduled: boolean }; continue?: { at: number; status: 'typed' | 'parked' | 'queued' | 'refused'; detail: string } }
}

/** Poll authoritative lifecycle evidence; output age does not establish work. */
const POLL_MS = 2000

let rows: AgentPaneRow[] = []
let states: Record<string, AgentPaneState> = {}
/** The last reply's content tag; main answers `{ etag }` alone when it matches, and a delta against it otherwise. */
let etag: string | null = null
/** 655: what this window holds of the poll (packed rows by key), the base main's delta replies apply to. */
let held: AgentPanesHeld<AgentPaneRow> | null = null
// Subscription lifetime and successful response order are separate. Starting a
// newer poll must not starve a successful response slower than POLL_MS.
let pollEpoch = 0
let nextPollId = 0
let settledPollId = 0
let subscriberCount = 0
let timer: ReturnType<typeof setInterval> | null = null
const listeners = new Set<() => void>()

/** Instruments are shared objects within one reply (agent-panes-wire), so a
 *  reply's distinct instruments are compared once, not once per row. */
function sameInstruments(a: AgentPaneRow[], b: AgentPaneRow[]): boolean {
  const distinct = (xs: AgentPaneRow[]) => {
    const seen = new Set<object>()
    const out: unknown[] = []
    for (const r of xs) for (const i of [r.activity?.providerInstrument, r.activity?.accountInstrument]) {
      if (i && !seen.has(i)) { seen.add(i); out.push(i) }
    }
    return out
  }
  const x = distinct(a), y = distinct(b)
  return x.length === y.length && (x.length === 0 || JSON.stringify(x) === JSON.stringify(y))
}

const refOf = (i: ThroughputInstrument | null | undefined): string | null | undefined => (i ? instrumentKey(i) : i)

function sameRows(a: AgentPaneRow[], b: AgentPaneRow[]): boolean {
  if (a.length !== b.length) return false
  if (!sameInstruments(a, b)) return false
  return a.every((r, i) => {
    const o = b[i]
    // 655: a row the delta reply did not change is the same object as before.
    return r === o || (
      r.sessionId === o.sessionId &&
      r.tabId === o.tabId && r.paneId === o.paneId && r.projectId === o.projectId &&
      r.state === o.state && r.monitoringOn === o.monitoringOn && r.availability === o.availability && r.budget?.live === o.budget?.live && r.budget?.budget === o.budget?.budget &&
      r.budget?.position === o.budget?.position && r.budget?.priority === o.budget?.priority && r.budget?.memory === o.budget?.memory &&
      // Q2 (358): the level, who and why, and (once raised by waiting) the minutes waited the place line shows.
      r.budget?.level === o.budget?.level && r.budget?.by === o.budget?.by && r.budget?.why === o.budget?.why && r.budget?.raised === o.budget?.raised &&
      (!r.budget?.raised || Math.floor((r.budget.waitedMs ?? 0) / 60_000) === Math.floor((o.budget?.waitedMs ?? 0) / 60_000)) &&
      r.displayName === o.displayName && r.group === o.group && r.spawnedBy === o.spawnedBy &&
      JSON.stringify(r.agentIdentity) === JSON.stringify(o.agentIdentity) &&
      r.provider === o.provider && r.nativeSessionId === o.nativeSessionId && r.accountProfileId === o.accountProfileId && r.accountMovedAt === o.accountMovedAt && r.accountLabel === o.accountLabel &&
      r.accountPlacement?.via === o.accountPlacement?.via && r.accountPlacement?.why === o.accountPlacement?.why &&
      refOf(r.activity?.providerInstrument) === refOf(o.activity?.providerInstrument) &&
      refOf(r.activity?.accountInstrument) === refOf(o.activity?.accountInstrument) &&
      r.reportBlock === o.reportBlock &&
      JSON.stringify([r.activity?.latest, r.activity?.compaction, r.activity?.throughput?.quota, r.activity?.throughput?.throttle, r.interrupted, r.pendingMove, r.context, r.waitingOn, r.handoffWait, r.pendingApprovals]) ===
        JSON.stringify([o.activity?.latest, o.activity?.compaction, o.activity?.throughput?.quota, o.activity?.throughput?.throttle, o.interrupted, o.pendingMove, o.context, o.waitingOn, o.handoffWait, o.pendingApprovals]) &&
      // stableTitleKey, not the raw title: a working agent animates a leading
      // spinner glyph in its title several times a second, so raw comparison
      // made every poll "changed" whenever ANY agent was busy — and with a
      // large fleet that is always. The whole point of this identity check is
      // that subscribers do NOT re-render on a tick that carries no news; a
      // spinner frame is not news (the status dot shows working). A real
      // rename still registers.
      stableTitleKey(r.title) === stableTitleKey(o.title) &&
      r.projectName === o.projectName
    )
  })
}

function sameStates(a: Record<string, AgentPaneState>, b: Record<string, AgentPaneState>): boolean {
  const ka = Object.keys(a), kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) => a[k] === b[k])
}

async function poll(): Promise<void> {
  const epoch = pollEpoch
  const pollId = ++nextPollId
  try {
    // Older preloads without the packed endpoint still use plain rows.
    const packed = window.workspace.agentPanesPoll
    const reply = packed ? await packed(etag) : null
    const plain = reply ? null : await window.workspace.agentPanes?.() as AgentPaneRow[] | undefined
    if (epoch !== pollEpoch || pollId < settledPollId) return
    // Fence older responses only after success, even for an unchanged reply.
    // Newer requests still in flight (or failed) do not invalidate this one.
    settledPollId = pollId
    let next: AgentPaneRow[] | null | undefined = plain
    if (reply) {
      // 655: a delta reply applies onto what this window holds; unchanged rows keep their objects.
      const applied = applyAgentPanes(held, reply as unknown as AgentPanesPacked<AgentPaneRow>)
      // A delta against rows we no longer hold (a concurrent reply replaced them): ask again for everything.
      if (applied.kind === 'resync') { etag = null; held = null; pollForChange(); return }
      // Concurrent requests may carry the same old `since` tag. An unchanged
      // reply for that tag cannot replace the tag of different cached rows;
      // the next poll must ask with the tag of the rows we actually have.
      if (applied.kind === 'unchanged') return
      held = applied.held
      etag = reply.etag
      next = applied.rows
    }
    if (!next) return
    // Identity-stable when nothing changed, so subscribers don't re-render on
    // every tick just because a new array arrived.
    if (sameRows(rows, next)) return
    rows = next
    const nextStates: Record<string, AgentPaneState> = {}
    for (const r of next) nextStates[r.sessionId] = r.state
    // `states` keeps its identity while no state changed: a tick that only
    // carries activity (a working fleet changes one every tick) re-renders
    // the row readers, not every status dot in the sidebar.
    if (!sameStates(states, nextStates)) states = nextStates
    for (const l of listeners) l()
  } catch {
    /* main not ready / window closing */
  }
}

/** 201: a tab change (a pane added, removed, or a shell promoted to the agent running in it) is polled for at once,
 *  not on the next 2 s tick — a new agent is on the map within a second. Changes arriving together (a fleet's titles
 *  update in bursts) share one poll: at most one per CHANGE_POLL_MS, trailing. */
export const CHANGE_POLL_MS = 400
let changeTimer: ReturnType<typeof setTimeout> | null = null
let lastChangePollAt = 0
let offTabChange: (() => void) | null = null
function pollForChange(): void {
  if (changeTimer) return
  const wait = Math.max(0, lastChangePollAt + CHANGE_POLL_MS - Date.now())
  changeTimer = setTimeout(() => { changeTimer = null; lastChangePollAt = Date.now(); void poll() }, wait)
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb)
  subscriberCount++
  if (subscriberCount === 1) {
    void poll()
    timer = setInterval(() => void poll(), POLL_MS)
    offTabChange = window.workspace.tabs?.onChange?.(pollForChange) ?? null
  }
  return () => {
    listeners.delete(cb)
    subscriberCount--
    // Last reader gone (sidebar collapsed, window closing) → stop the timer.
    if (subscriberCount === 0 && timer) {
      pollEpoch++ // An obsolete reply cannot populate a future subscription.
      clearInterval(timer)
      timer = null
      offTabChange?.(); offTabChange = null
      if (changeTimer) { clearTimeout(changeTimer); changeTimer = null }
    }
  }
}

/** 233: non-React readers (a keydown decides synchronously). `subscribeAgentPanes` keeps the poll running for them. */
export const agentPaneRowsNow = (): readonly AgentPaneRow[] => rows
/** 233: which reads were asked and which settled, as poll ids (asked in order). A reader asks "was the newest settled
 *  read asked AFTER what the human just did?" by comparing ids, never clock times: a read asked in the same millisecond as
 *  a keystroke may still predate it (233-flake). */
export const agentPanesReadMarks = (): { asked: number; settled: number } => ({ asked: nextPollId, settled: settledPollId })
export const subscribeAgentPanes = (cb: () => void): (() => void) => subscribe(cb)
/** Ask for a fresh read soon (coalesced with tab changes, at most one per CHANGE_POLL_MS). */
export const requestAgentPanesPoll = (): void => pollForChange()

const getSnapshot = (): Record<string, AgentPaneState> => states
const getRows = (): AgentPaneRow[] => rows

/** Every live agent pane. Counts in the status bar are derived from THIS, so
 *  the number and the list it opens are the same data. */
export function useAgentPaneRows(): AgentPaneRow[] {
  return useSyncExternalStore(subscribe, getRows)
}

/** Live map of sessionId → state. Absent = no live PTY. */
export function useAgentPaneStates(): Record<string, AgentPaneState> {
  return useSyncExternalStore(subscribe, getSnapshot)
}

/** 655: a view's own projection of the rows, the same value until `equal` says it changed. A view that shows only part
 *  of each row (a count, an order, a dot) renders on a poll only when its part changed, not on every changed row.
 *  `select` must read nothing but the rows (it re-runs only when they change). */
export function useAgentPaneSelector<T>(select: (rows: readonly AgentPaneRow[]) => T, equal: (a: T, b: T) => boolean): T {
  const kept = useRef<{ rows: readonly AgentPaneRow[]; value: T } | null>(null)
  const latest = useRef({ select, equal }); latest.current = { select, equal }
  const get = useCallback((): T => {
    const k = kept.current
    if (k && k.rows === rows) return k.value
    const value = latest.current.select(rows)
    kept.current = { rows, value: k && latest.current.equal(k.value, value) ? k.value : value }
    return kept.current.value
  }, [])
  return useSyncExternalStore(subscribe, get)
}

/** 270 r2: session ids of panes suspended until shown (availability 'suspended': no process yet, conversation saved).
 *  The same Set object until the membership changes, so a row re-renders only when one is suspended or woken. */
// 456 s2: getSnapshot runs in EVERY subscriber on every notify and render (one per sidebar row); the set is derived once
// per `rows` (identity-stable while a poll carries no change), not once per call.
let suspendedKey = '', suspendedSet: ReadonlySet<string> = new Set(), suspendedRows: readonly AgentPaneRow[] | null = null
const getSuspended = (): ReadonlySet<string> => {
  if (suspendedRows === rows) return suspendedSet
  suspendedRows = rows
  const ids = rows.filter(r => r.availability === 'suspended').map(r => r.sessionId).sort()
  const key = ids.join('\n')
  if (key !== suspendedKey) { suspendedKey = key; suspendedSet = new Set(ids) }
  return suspendedSet
}
export function useSuspendedSessionIds(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, getSuspended)
}

/** 631: the rows' provider marks only (pane id, PTY id, provider, in row order), the same array until one of them changes.
 *  Every Work rail row, Needs-you row and status-board line draws its agent's mark from this (lib/provider-of): with the
 *  whole rows they all redrew on every 2 s poll (a state, an activity step, a clock), though a mark changes only when an
 *  agent comes, goes or changes provider. */
export type AgentProviderRow = Pick<AgentPaneRow, 'paneId' | 'sessionId' | 'provider'>
let providerKey = '', providerRows: readonly AgentProviderRow[] = [], providerSource: readonly AgentPaneRow[] | null = null
const getProviderRows = (): readonly AgentProviderRow[] => {
  if (providerSource === rows) return providerRows
  providerSource = rows
  const next = rows.map(r => ({ paneId: r.paneId, sessionId: r.sessionId, provider: r.provider }))
  const key = next.map(r => `${r.paneId ?? ''}\u0000${r.sessionId ?? ''}\u0000${r.provider ?? ''}`).join('\n')
  if (key !== providerKey) { providerKey = key; providerRows = next }
  return providerRows
}
export function useAgentProviderRows(): readonly AgentProviderRow[] {
  return useSyncExternalStore(subscribe, getProviderRows)
}

/** 434 B: pane ids of idle panes still waiting on a hand-off they sent (`handoffWait`), for surfaces that hold only a
 *  state and pane ids (the sidebar). The same Set object until the membership changes. */
let handoffKey = '', handoffSet: ReadonlySet<string> = new Set(), handoffRows: readonly AgentPaneRow[] | null = null
const getHandoffWaiting = (): ReadonlySet<string> => {
  if (handoffRows === rows) return handoffSet
  handoffRows = rows
  const ids = rows.filter(r => r.handoffWait).map(r => r.paneId).sort()
  const key = ids.join('\n')
  if (key !== handoffKey) { handoffKey = key; handoffSet = new Set(ids) }
  return handoffSet
}
export const handoffWaitingNow = getHandoffWaiting
export function useHandoffWaitingPaneIds(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, getHandoffWaiting)
}

/**
 * The state to show for a row that owns several agent panes: the one most
 * worth acting on. A tab with a blocked pane and a working pane is, to the
 * human, blocked — that's the one that needs them.
 */
const SALIENCE: AgentPaneState[] = ['blocked', 'awaiting', 'working', 'monitoring', 'starting', 'unknown', 'idle', 'gone']

export function mostSalientState(
  sessionIds: readonly string[],
  states: Record<string, AgentPaneState>,
): AgentPaneState {
  if (sessionIds.length === 0) return 'gone'
  let best: AgentPaneState = 'gone'
  let bestRank = SALIENCE.length
  for (const id of sessionIds) {
    const s = states[id] ?? 'gone'
    const rank = SALIENCE.indexOf(s)
    if (rank < bestRank) {
      bestRank = rank
      best = s
    }
  }
  return best
}

/** Test hook — reset module state between cases. */
export function __resetAgentPaneStates(): void {
  pollEpoch++
  if (changeTimer) { clearTimeout(changeTimer); changeTimer = null }
  lastChangePollAt = 0
  states = {}
  rows = []
  suspendedKey = ''; suspendedSet = new Set(); suspendedRows = null
  handoffKey = ''; handoffSet = new Set(); handoffRows = null
  providerKey = ''; providerRows = []; providerSource = null
  etag = null
  held = null
}
