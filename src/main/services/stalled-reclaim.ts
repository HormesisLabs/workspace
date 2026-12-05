/**
 * 711 (founder, 26 Nov: "there's no work being done yet a new agent trying to work has no room"): which STUCK panes may
 * give their slot to a waiting agent. Every rule needs positive proof and fails closed on anything unread (709's two
 * unsafe rounds guessed from a missing conversation id, an old journal line and a state word). Pure: the caller gathers
 * the facts, and gathers them AGAIN in the tick it acts. Nothing here closes or restarts: the pane is put to sleep
 * where it is (tab, title, folder, conversation if any), so a click or a message wakes it.
 */
import type { AgentPaneState } from '../../shared/agent-busy'

/** Rule 1: a permission prompt nobody answered. The pending command never runs; the conversation resumes later. */
export const PERMISSION_WAIT_MS = 2 * 3_600_000
/** Rule 2: a Codex start still on its startup screen, with no PTY output at all for this long. */
export const FAILED_START_QUIET_MS = 30 * 60_000
/** Rule 3: "Starting" / unreadable, with a conversation, silent this long. */
export const STUCK_STARTING_MS = 6 * 3_600_000

/** Codex screens drawn before any conversation exists (`agent-dialogs`). Sign-in, hooks and update screens are not here:
 *  they can come up around a conversation that exists. */
const STARTUP_SCREENS: ReadonlySet<string> = new Set(['trust', 'codex-restricted'])

/** release348 RC (tmp/next191/release348/REVIEW-INTERACTIONS-codex.md): the dialog watch can keep a startup screen
 *  after Codex has repainted its idle composer, so `dialog` is not proof the screen is still up, and a live, healthy
 *  Codex was released as "never started". Off until the acting tick proves the startup screen on a current, readable
 *  display (follow-up 711b). The other two rules are unaffected. */
export const CODEX_FAILED_START_RECLAIM = false

export type StalledRule = 'permission' | 'failed-start' | 'stuck-starting'

/** What the PTY alone knows (`ptyManager.stalledFacts`). */
export interface StalledPtyFacts {
  kind: 'claude' | 'codex' | 'antigravity'
  state: AgentPaneState
  visible: boolean
  suspended: boolean
  /** `ptyManager.composerDraft`: only `false` (untouched since last known clean) proves there is no draft. */
  composerDraft: boolean | undefined
  /** A CLI screen in front of the composer (`AgentDialog.kind`). */
  dialog: string | undefined
  blockedSince: number | null
  startedAt: number
  /** Raw agent output; 0 = it never printed. */
  lastAgentOutputAt: number
  /** The idle clock (618): a footer repaint at rest is not activity. */
  activityAt: number
  /** Since when every reading of this PTY has been Starting or Unknown (`nextStuckRun`); null otherwise. */
  stuckSince: number | null
  /** No turn, hook, typed brief, human submit or resume in this PTY's whole life. */
  neverHadTurn: boolean
}

export interface StalledFacts extends StalledPtyFacts {
  /** The pane records a conversation (any provider id, or a Codex rollout path). */
  hasConversation: boolean
  /** The liveness sweep's current verdict for this PTY is `stuck` / `no-session`. */
  noSessionVerdict: boolean
  /** The founder's permission card for this PTY is open (`toast.permissionCardOpen`). */
  permissionCardOpen: boolean
}

export interface StalledProof { rule: StalledRule; why: string }

const hours = (ms: number) => `${Math.floor(ms / 3_600_000)} h`

/** Readings further apart than this prove nothing about the time between (the budget watchdog reads every minute). */
export const STUCK_SAMPLE_GAP_MS = 5 * 60_000
export interface StuckRun { since: number; seenAt: number }

/** The unbroken run of Starting/Unknown readings, given the next one. In memory: a restart starts it again. */
export function nextStuckRun(prev: StuckRun | undefined, state: AgentPaneState, now: number): StuckRun | undefined {
  if (state !== 'starting' && state !== 'unknown') return undefined
  return { since: prev && now - prev.seenAt <= STUCK_SAMPLE_GAP_MS ? prev.since : now, seenAt: now }
}

export function stalledProof(f: StalledFacts, now: number): StalledProof | null {
  if (f.visible || f.suspended || f.composerDraft !== false) return null
  // Antigravity cannot be woken without a verified conversation (709 r1 #2): none of these rules takes it.
  if (f.kind === 'antigravity') return null

  if (f.state === 'blocked' && !f.dialog) {
    if (!f.hasConversation || !f.permissionCardOpen || f.blockedSince === null) return null
    const waited = now - f.blockedSince
    if (waited < PERMISSION_WAIT_MS || now - f.activityAt < PERMISSION_WAIT_MS) return null
    return { rule: 'permission', why: `its permission prompt went unanswered for ${hours(waited)}; the command did not run` }
  }

  if (f.dialog !== undefined) {
    // Claude gets a conversation id before it starts, so "no id" proves nothing there.
    if (!CODEX_FAILED_START_RECLAIM) return null
    if (f.kind !== 'codex' || !STARTUP_SCREENS.has(f.dialog) || f.hasConversation || !f.noSessionVerdict || !f.neverHadTurn) return null
    const quiet = now - Math.max(f.lastAgentOutputAt, f.startedAt)
    if (!(f.startedAt > 0) || quiet < FAILED_START_QUIET_MS) return null
    return { rule: 'failed-start', why: `it never started: still on Codex's startup screen, silent for ${Math.floor(quiet / 60_000)} min; waking it starts Codex fresh` }
  }

  if (f.state === 'starting' || f.state === 'unknown') {
    // The age of the process and its silence both predate the state: a healthy pane idle all night is old and quiet the
    // moment it first reads Unknown. Only the state's own unbroken run counts.
    if (!f.hasConversation || typeof f.stuckSince !== 'number') return null
    if (now - f.stuckSince < STUCK_STARTING_MS || now - f.activityAt < STUCK_STARTING_MS) return null
    return { rule: 'stuck-starting', why: `it never left "Starting" and did nothing for ${hours(now - f.activityAt)}` }
  }
  return null
}

// ── What was freed (the queued panel and Health) ───────────────────────────

export interface ReclaimedPane { paneId: string; tabId: string; projectId: string | null; name: string; rule: StalledRule; why: string; at: number; archivedAt: number }

const RECLAIMED_CAP = 64
const reclaimed = new Map<string, ReclaimedPane>()

export function noteReclaimed(r: ReclaimedPane): void {
  reclaimed.delete(r.paneId)
  reclaimed.set(r.paneId, r)
  while (reclaimed.size > RECLAIMED_CAP) reclaimed.delete(reclaimed.keys().next().value!)
}

/** Those still asleep from that act: a woken, closed or re-slept pane leaves the list. In memory (the pane and its
 *  archive log line persist). */
export function reclaimedStillAsleep(archivedAtOf: (paneId: string) => number | undefined): ReclaimedPane[] {
  for (const r of [...reclaimed.values()]) if (archivedAtOf(r.paneId) !== r.archivedAt) reclaimed.delete(r.paneId)
  return [...reclaimed.values()]
}

export function __resetReclaimed(): void { reclaimed.clear() }
