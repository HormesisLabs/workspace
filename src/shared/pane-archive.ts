/**
 * Pane archive — the shapes main and the renderer share (founder.139).
 *
 * An ARCHIVED pane holds no PTY and no process; it keeps its tab, layout and
 * conversation, and resumes on reveal or queued input. The archive GC decides
 * which idle panes to archive: HARD KEEPS are never archived (not even under
 * PTY pressure), eligible panes are ordered by a KEEP-SCORE (lowest first), and
 * every decision carries human-readable reasons so the preview can show
 * "Will archive / Keeping / Archived recently".
 */
import type { AgentPaneState } from './agent-busy'
import type { ArchiveReason } from './splitTree'

export type { ArchiveReason }

/** Why a pane is kept. Every code is a hard keep except `recent-activity`,
 *  which the pressure tier relaxes (idle floor 2h → 30m). */
export type KeepCode =
  | 'visible'
  | 'focused-tab'
  | 'last-used-in-project'
  | 'caller'
  | 'pinned'
  | 'keep-alive'
  | 'perma-agent'
  | 'human-input'
  | 'recent-human-input'
  | 'live-state'
  | 'monitor-or-loop'
  | 'coordinator'
  | 'waiting-on-others'
  | 'needs-attention'
  | 'waited-on'
  | 'unanswered-handoff'
  | 'pending-messages'
  | 'graph-node-open'
  | 'open-obligation'
  | 'open-lane'
  | 'lanes-unavailable'
  | 'unstaged-work'
  | 'obligations-unavailable'
  | 'interactions-unavailable'
  | 'not-resumable'
  | 'shell-busy'
  | 'ssh-session'
  | 'recent-activity'
  /** 319, narrowed by 335, widened again by 645: the Archived tier never takes a lead (any lead, not only the main one). */
  | 'lead'
  /** 335 (tier only): agents it spawned are still live. */
  | 'live-workers'
  /** 335 (tier only): a worker's question or approval waits on it; 645: or a pending judge card or Needs-you item of its own. */
  | 'needs-you'
  /** 645 (tier only): the reviewer or integrator of a lane that is still open. */
  | 'lane-party'
  /** 645 (automatic sleep passes): woken by a message or the human within `WAKE_GRACE_MS`. */
  | 'recent-wake'
  /** 645 r2 (tier only): what keeps a pane visible cannot be read yet (Home's pins not reported, or the judge / Needs-you
   *  store unreadable), so the tier hides nothing new. Not a release keep: a pane already hidden stays where it is. */
  | 'visibility-unverified'

export interface KeepReason {
  code: KeepCode
  detail: string
}

/** The archive GC's tiers. 1: the normal timer (idle > setting). 2: PTY
 *  pressure ≥80% (idle floor 30m). 3: still over budget — spawns are refused
 *  with a list of what is holding terminals. */
export type ArchiveTier = 1 | 2 | 3

export type ArchivablePaneKind = 'claude' | 'codex' | 'shell'

export interface ArchivePreviewItem {
  paneId: string
  tabId: string
  title: string
  projectId: string | null
  group: string | null
  kind: ArchivablePaneKind
  state: AgentPaneState | 'shell'
  idleMs: number
  /** Lower = archived sooner. Absent for kept panes. */
  keepScore?: number
  /** For a candidate: why it is archivable and how the score was built. */
  reasons: string[]
  /** For a kept pane: every reason it is kept. */
  keeps: KeepReason[]
}

export interface ArchivedPaneItem {
  paneId: string
  tabId: string
  title: string
  projectId: string | null
  group: string | null
  kind: ArchivablePaneKind
  archivedAt: number
  reason: ArchiveReason
  restoreReview?: import('./splitTree').ArchiveRestoreReview
}

export interface PtyUsageView {
  used: number
  max: number | null
  level: 'ok' | 'high' | 'full'
}

export interface ArchivePreview {
  /** Pass to archive to act on exactly these candidates (re-checked first). */
  planId: string
  tier: ArchiveTier
  olderThanMs: number
  pty: PtyUsageView
  willArchive: ArchivePreviewItem[]
  keeping: ArchivePreviewItem[]
  archivedRecently: ArchivedPaneItem[]
  summary: string
}

export interface ArchiveOutcome {
  paneId: string
  title?: string
  outcome: 'archived' | 'skipped' | 'failed'
  detail: string
  keeps?: KeepReason[]
}

export interface KeepAlive {
  reason: string
  /** Epoch ms; absent = until turned off. */
  until?: number
  at: number
  by: 'agent' | 'human'
}

export interface ArchivedCounts {
  total: number
  /** Keyed by project id; panes with no project under '__global__'. */
  byProject: Record<string, number>
  pty: PtyUsageView
}

/** 516 item 4: the action an Undo on a budget sweep's notice fires; the sweep's batch id follows it. */
export const SWEEP_UNDO_ACTION = 'archive-sweep-undo:'

/** 516 item 4: the one notice a budget sweep that slept something posts: who slept, and Undo. A card that flashes for
 *  15 s with no sound and no OS banner. r2 (28 Oct): never `quiet`, which the renderer only records and never shows.
 *  r3: an automatic act, so it goes through the attention policy (class `routine`, admitted by its Undo), never the
 *  exemption for a confirmation of his own click: Focus, off-hours and his routing rules apply to it. */
/** 711: `stuck`: the batch is the reclaim of proven-stuck panes, which were not idle agents. */
export function sweepNotice(names: readonly string[], batchId: string, neverStarted: readonly string[] = [], stuck = false) {
  const list = (n: readonly string[]) => `${n.slice(0, 3).join(', ')}${n.length > 3 ? ` +${n.length - 3}` : ''}`
  const who = list(names)
  // 711: a start that never ran has nowhere to have left off. Short, and no names twice: the card shows three lines, and
  // a longer sentence was cut off before the part that mattered (711 stills).
  const fresh = Math.min(neverStarted.length, names.length)
  const wake = !fresh ? 'Each wakes on a click or a message, where it left off.'
    : fresh === names.length ? `Never started: a click or a message starts ${fresh === 1 ? 'it' : 'them'} fresh.`
      : `A click or message wakes each; ${fresh} never started, so ${fresh === 1 ? 'starts' : 'start'} fresh.`
  return {
    severity: 'info' as const, silent: true, nativeFallback: false as const, attentionClass: 'routine' as const, offersUndo: true,
    title: `Slept ${names.length} ${stuck ? 'stuck' : 'idle'} agent${names.length === 1 ? '' : 's'} to make room`,
    detail: `${who}${/[.!?]$/.test(who) ? '' : '.'} ${wake}`, // "the agent" takes no second period
    ttlMs: 15_000,
    actions: [{ label: 'Undo', action: `${SWEEP_UNDO_ACTION}${batchId}` }],
  }
}

/** Is a keep-alive in force at `now`? */
export function keepAliveActive(k: KeepAlive | undefined, now: number): boolean {
  return !!k && (k.until === undefined || k.until > now)
}

/** Plain-language label per keep code, for grouped UI. */
export const KEEP_LABELS: Record<KeepCode, string> = {
  visible: 'On screen',
  'focused-tab': 'Focused tab',
  'last-used-in-project': 'Last used in its project',
  caller: 'The pane asking',
  pinned: 'Pinned',
  'keep-alive': 'Keep alive',
  'perma-agent': 'Permanent agent',
  'human-input': 'Unsent draft',
  'recent-human-input': 'You typed here in the last 2h',
  'live-state': 'Working, blocked or asking',
  'monitor-or-loop': 'Monitor or loop',
  coordinator: 'Coordinates a running run',
  'waiting-on-others': 'Waiting on other agents',
  'needs-attention': 'Needs attention',
  'waited-on': 'Another agent is waiting on it',
  'unanswered-handoff': 'Unanswered handoff or review',
  'pending-messages': 'Messages waiting for it',
  'graph-node-open': 'Open graph node',
  'open-obligation': 'Open obligation',
  'open-lane': 'Owes the next move on a lane',
  'lanes-unavailable': 'Lanes unreadable',
  'unstaged-work': 'Uncommitted work in its tree',
  'obligations-unavailable': 'Obligations unreadable',
  'interactions-unavailable': 'Handoff history unreadable',
  'not-resumable': 'Conversation not resumable',
  'shell-busy': 'Shell running a process',
  'ssh-session': 'SSH session',
  'recent-activity': 'Recently active',
  lead: 'Lead',
  'live-workers': 'Live workers',
  'needs-you': 'Needs you',
  'lane-party': 'Reviewer or integrator on an open lane',
  'recent-wake': 'Woken or restarted recently',
  'visibility-unverified': "Can't check yet what keeps it visible",
}
