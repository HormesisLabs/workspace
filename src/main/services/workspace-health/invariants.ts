import type { RuntimeCapability } from '../agent-runtime-capability'
import { KEEPER_CRITICAL, GIB, type KeeperSnapshot } from '../disk-keeper'
import type { LimitStop } from '../../../shared/limit-stop'
import type { LoginStop } from '../../../shared/login-stop'
import { HANDOFF_GRACE_MS, interactionProgress, laneProgress } from '../handoff-progression'
import type { LaneRecord } from '../../../shared/lanes'
/**
 * Workspace Health invariants: PURE. A snapshot of the harness goes in, finding
 * drafts come out. Nothing here reads a file, a PTY, a process table or the
 * clock — the live source (live-source.ts) and the out-of-process probe
 * (scripts/health-live-probe.mjs) both build a HealthSnapshot and hand it here,
 * so the in-app pill and the read-only fleet report run the same rules.
 *
 * Each invariant is one of the silent failures in DOGFOODING-ORCHESTRATOR
 * D20–D30 that ran for hours before a human noticed.
 */
import type { AgentPaneState } from '../../../shared/agent-busy'
import type { HostBar, HostBarEntry } from '../../../shared/host-bar'
import type { HealthAction, HealthFinding, HealthInvariant, HealthSeverity, HealthSubject } from '../../../shared/workspace-health'
import { describeOffender, offenderWhere, programName, shortCommand, type HostGovernorState } from '../../../shared/host-governor'
import { NODE_MISSING_NOTICE, NODE_MISSING_TITLE } from '../../../shared/global-config-consent'
import type { CodeSigningState } from '../code-signing'
import { UNTRACKED_HEALTH_AFTER_SEC, describeUntracked, type UntrackedHeavy } from '../../../shared/heavy-slots'
import type { HomeLayoutSaveState } from '../home-layout-health'
import { FABLE_CAP_PERCENT, fablePercentText, fableShareDetail, fableShareLevel, type FableShare } from '../../../shared/fable-share'

const MIN = 60_000
const HOUR = 60 * MIN

export const HEALTH_THRESHOLDS = {
  /** Terminal budget: share of kern.tty.ptmx_max in use. */
  terminalAmberPct: 0.8,
  terminalRedPct: 0.95,
  /** Leaked /dev/ptmx descriptors worth reporting. */
  leakExcess: 32,
  startingMs: 5 * MIN,
  startingRedMs: HOUR,
  workingQuietMs: 30 * MIN,
  /** A working pane whose transcript turn ended at least this long ago. */
  transcriptEndedMs: 5 * MIN,
  blockedMs: 2 * MIN,
  blockedRedMs: 30 * MIN,
  briefUnconfirmedMs: 3 * MIN,
  briefUnconfirmedRedMs: 15 * MIN,
  /** A transcript prompt this close before the recorded brief time is the brief
   *  (the runner stamps briefedAt after typing and confirming). */
  briefPromptSlackMs: MIN,
  undeliveredMs: 10 * MIN,
  undeliveredRedMs: HOUR,
  verifierIdleMs: 15 * MIN,
  runNoEventMs: 30 * MIN,
  inputPendingMs: 2 * MIN,
  inputPendingRedMs: 15 * MIN,
  inputUnconfirmedMs: 2 * MIN,
  inputUnsupportedMs: 5 * MIN,
  inputFailedWindowMs: 2 * HOUR,
  handoffOpenMs: 30 * MIN,
  /** 265: a coordinator's next-action findings older than this collapse into one line per coordinator. */
  handoffStaleMs: 6 * HOUR,
  /** Handoffs older than this are history, not a live problem. */
  handoffHorizonMs: 24 * HOUR,
  /** A pane spawned this soon after boot was restored by it. */
  restoreWindowMs: 10 * MIN,
  notificationWindowMs: HOUR,
  alertsPerHour: 40,
  unknownRecipientShare: 0.3,
  unknownRecipientMin: 10,
  /** More pane findings than this with one code collapse into one finding. */
  aggregateAt: 5,
} as const

// ── Snapshot ───────────────────────────────────────────────────────────────

export interface HealthPane {
  capability?: RuntimeCapability
  paneId: string
  sessionId: string
  tabId: string
  projectId: string | null
  group: string | null
  title: string
  kind: 'claude' | 'codex' | 'antigravity'
  state: AgentPaneState
  suspended: boolean
  /** Provider conversation id, when the pane has one. */
  conversationId: string | null
  spawnedAt: number
  /** When the agent command was typed into the pane's shell (restored panes
   *  resume later than they spawn). Null when unknown. */
  agentStartedAt: number | null
  lastAgentOutputAt: number
  lastHumanInputAt: number
  /** Notification hook's blocked-at (a permission prompt is up). */
  blockedSince: number | null
  /** When Health first saw the pane in its current state (tracked across
   *  evaluations; null on the first one). */
  stateSince: number | null
  /** Enrichment: an agent process owns the pane tty's foreground. */
  ownsForeground?: boolean | null
  /** 571: the liveness sweep's verdict. `stuck`: up, and it owns no conversation. `relaunchable` false: restarting cannot help. */
  liveness?: { liveness: string; cause?: string | null; detail: string; relaunchable?: boolean } | null
  /** When Health last saw the pane `working` (tracked across evaluations). */
  lastWorkingAt?: number | null
  /** Enrichment: the provider transcript's latest turn; `promptAt` is when its
   *  latest prompt was recorded. null: no transcript exists for the pane. */
  /** K1 r4: `conversationId` is the conversation whose transcript was read (live-source takes it with the path; a cached
   *  answer keeps its own), which a same-PTY switch after sampling makes differ from the pane's `conversationId`. */
  transcript?: { conversationId?: string | null; turnEnded: boolean | null; lastAt: number | null; mtime: number | null; promptAt?: number | null; observedModel?: string; limitStop?: LimitStop; loginStop?: LoginStop; loginOkAt?: number; loginError?: LoginStop; replyAt?: number; interruptAt?: number } | null
  /** Restart-resume's mark (D38): the restart cut this pane's turn off and
   *  nothing has continued it. `at` is when the cut-off turn's last record
   *  was written; `parked` when a Continue was held back for a draft. */
  /** `refused`: why the last Continue could not run; `auto`: that Continue was the automatic one (154). */
  interrupted?: { at: number | null; reason: string; source: 'transcript' | 'graph'; parked?: string; refused?: string; auto?: boolean } | null
  /** 577: a folder-trust prompt is up in this pane. `answerable`: Workspace identified the screen, so Trust can answer it. */
  trustPrompt?: { answerable: boolean; folder: string | null }
  /** 320: a Claude pane that takes its messages through Workspace's hooks, has messages waiting, and has no wake hook
   *  listening (its poll ended: `how`, at `since`; null when none ever came after its turn). Absent otherwise.
   *  452: `resume`: a resumed Claude whose wake hook never started (the route's `resumeNoHook`), since `since`. */
  wakeHookMissing?: { waiting: number; since: number | null; how: 'released' | 'closed' | 'resume' | null }
}

export interface HealthRunNode {
  nodeId: string
  state: 'pending' | 'running' | 'awaiting-verify' | 'passed' | 'failed'
  paneId?: string
  sessionId?: string
  /** The node this one reviews, when it is a verifier. */
  verifies?: string
  briefedAt?: number
  resumedAt?: number
  undelivered?: { at: number; reason: string }
}

export interface HealthRun {
  runId: string
  graph: string
  projectId: string | null
  startedAt: number | null
  finished: boolean
  interrupted: boolean
  lastEventAt: number | null
  nodes: HealthRunNode[]
}

export interface HealthResumeNeed {
  node: string
  paneId?: string
  sessionId?: string
  reason: string
  undelivered?: boolean
  blocked?: string
}

export interface HealthInteraction {
  id: string
  at: number
  updatedAt: number
  kind: 'message' | 'delegation' | 'review' | 'reply'
  status: 'pending' | 'delivered' | 'failed' | 'uncertain' | 'withdrawn'
  /** queueInput receipt: 'transcript' | 'unconfirmed' | 'unsupported' | 'mismatch'. */
  confirmation?: string
  parked?: { draft?: boolean; reason: string }
  sourceTitle: string
  sourceKey: string
  target: { paneId?: string; sessionId?: string; title: string }
  error?: string
  /** A reply interaction answers this one. */
  answered: boolean
}

export interface HealthTerminals {
  /** `/dev/ptmx` descriptors the app process holds (null: not measurable here). */
  ptmxFds: number | null
  /** kern.tty.ptmx_max: the machine's pty DEVICE limit. */
  ptmxMax: number | null
  /** `/dev/ttys*` entries, machine-wide: pty devices in use. */
  systemTtys: number | null
  /** PTYs the app believes are alive (every kind). */
  livePtys: number
  /** PTYs this app process has spawned so far (null: not known, e.g. the probe). */
  spawnedPtys?: number | null
}

/**
 * The bundled node-pty since founder.139 (1.1.0 with the D29 leak patch) holds
 * ONE /dev/ptmx descriptor per live PTY and leaks NONE when a PTY ends.
 * Unpatched 1.1.0 held two and leaked one per ended PTY. Measured with real
 * PTYs in terminals.pty.test.ts, which fails if node-pty changes either number:
 * update these with it.
 */
export const PTMX_FDS_PER_LIVE_PTY = 1
export const PTMX_FDS_LEAKED_PER_ENDED_PTY = 0

/** Descriptors held beyond what the live PTYs account for: the leak. */
export function leakedPtmxFds(t: Pick<HealthTerminals, 'ptmxFds' | 'livePtys'>): number | null {
  return t.ptmxFds == null ? null : Math.max(0, t.ptmxFds - PTMX_FDS_PER_LIVE_PTY * t.livePtys)
}

export interface HealthNotifications {
  windowMs: number
  /** Toasts that actually alerted (not quiet, not duplicate). */
  alerts: number
  /** Of those, agent notices that carry a responder. */
  agentAlerts: number
  unknownRecipient: number
}

export interface HealthScratch {
  dailyDisk?: import('../disk-usage/model').DiskUsageReport | null
  scannedAt: number
  freeBytes: number | null
  totalBytes: number | null
  reclaimableBytes: number
  deletableBytes: number
  sessions: number
  unregistered: number
  /** The scan could not read processes or open files: nothing is deletable. */
  incomplete: boolean
  /** s2: bytes only the human may delete (foreign / unregistered / unknown owner), the undo window, the last run, automation state and disk pressure. */
  reportBytes?: number
  trashBytes?: number
  foreign?: number
  lastRun?: { at: number; freedBytes: number; deleted: number; measured?: boolean } | null
  autoEnabled?: boolean
  pressure?: 'ok' | 'gc' | 'pause'
  /** The one storage line for the panel header: "storage: N GB reclaimable · last GC HH:MM freed X". */
  line?: string
  /** 177 janitor: what a GC would take, NEWEST LAST — the status bar's "Free space" list. */
  preview?: HostBarEntry[]
  /** 231: entries kept because their own open-file check failed (the rest of the scan stood). */
  unchecked?: number
  /** 311: the biggest REGISTERED worker copies (release trees excluded), for the low-disk line and its one-click clean. */
  copies?: Array<{ path: string; bytes: number; ownerName: string | null; reason: string; cleanable: boolean }>
}

/**
 * Disk + load for the status bar's host chip: the governor's last sample and
 * the janitor's last scan, in one pushed object (177 janitor, item 4).
 */
export function hostBar(snap: Pick<HealthSnapshot, 'host' | 'scratch'>): HostBar | null {
  const sample = snap.host?.sample
  if (!sample) return null
  const s = snap.scratch
  return {
    level: snap.host?.level ?? sample.level,
    load1: sample.load1, cores: sample.cores, freeDisk: sample.freeDisk, availableMem: sample.availableMem,
    reclaimableBytes: s?.reclaimableBytes ?? 0, deletableBytes: s?.deletableBytes ?? 0,
    preview: s?.preview ?? [], lastRun: s?.lastRun ?? null, incomplete: s?.incomplete ?? false,
    reportBytes: s?.reportBytes ?? 0, unchecked: s?.unchecked ?? 0,
    totalMem: sample.totalMem, swapUsed: sample.swapUsed ?? null, swapTotal: sample.swapTotal ?? null, memPressure: sample.memPressure ?? null,
    top: sample.top.slice(0, 3).map((p) => ({ name: shortCommand(p.command, 28), exe: programName(p.comm), cpu: p.cpu, rss: p.rss,
      where: offenderWhere(p) })),
  }
}

/** Auto-retire's last dry run as Health reads it (docs/PLAN-AUTO-RETIRE.md). */
export interface HealthRetire {
  at: number
  enabled: boolean
  idleMin: number
  wouldRetire: number
  kept: number
  unknown: number
  keepCounts: Record<string, number>
  names: string[]
  retiredToday: number
}

export interface HealthSnapshot {
  diskKeeper?: KeeperSnapshot | null
  workVolumes?: Array<{ path: string; freeBytes: number | null; issue: string | null }>
  secretExecRuns?: Array<{ runId: string; projectId: string; paneId: string; pid: number | null; supervisorPid: number | null; state: string; startedAt: number; action?: string }>
  /** 529: the Workspace link's restriction store refused new work (full of records it could not prove gone). */
  linkTaintFull?: { kind: 'pane' | 'lane'; since: number; panes: number; lanes: number } | null
  coordinationLanes?: LaneRecord[]
  now: number
  /** Workspace process start. */
  bootAt: number
  panes: HealthPane[]
  runs: HealthRun[]
  interactions: HealthInteraction[]
  /** SQL aggregates cover all history, including rows outside the display page. */
  interactionStore?: { live: number; cap: number; pending: number; oldestPendingAt?: number; unresolvedNotices: number; uncertainNotices?: number; oldestNoticeAt?: number; path: string }
  terminals: HealthTerminals | null
  /** 548: agents queued for a slot, and what held idle agents on the last pass made for them. */
  slots?: { queued: number; idleKept: number; reasons: Record<string, number> }
  /** L1 H: from the last budget sweep's idle-clock shadow (`idle-clock-shadow.ts` `idleNotSleeping`): awake panes idle
   *  by the work clock (turn hooks, human keys) past twice the sleep timer, that nothing the sweep knows of keeps. */
  idleNotSleeping?: { timerMs: number; v2: boolean; at: number; panes: Array<{ sessionId: string; name: string; oldIdleMs: number; newIdleMs: number }> } | null
  /** 711: panes put to sleep as proven stuck for a waiting agent, still asleep. */
  slotsFreed?: ReadonlyArray<{ paneId: string; tabId: string; projectId: string | null; name: string; why: string; at: number }>
  notifications: HealthNotifications | null
  /** Scratch GC's last scan (docs/PLAN-SCRATCH-GC.md); null before the first pass. */
  scratch?: HealthScratch | null
  /** Host governor's latest sample and sticky level; null before the first sample. */
  host?: HostGovernorState | null
  /** 546: heavy jobs running without a slot (heavy-slots.ts `untracked()`); absent before the first sample. */
  untracked?: UntrackedHeavy[] | null
  /** 678: heavy runs queued behind a held admission (heavy-slots.ts `heldQueue()`); null when none wait or it is open. */
  heavyHeld?: { queued: number; since: number; holding: string[]; other?: string[]; cause: { text: string; evidence: string[] } | null } | null
  /** Auto-retire's last dry run (docs/PLAN-AUTO-RETIRE.md); null before the first one. */
  retire?: HealthRetire | null
  /** The packaged app's code signature (main/services/code-signing.ts); null in dev and off macOS. */
  signing?: CodeSigningState | null
  /** Lanes v1: open lanes with their lead pane, and each lead's status-board update time (docs/PLAN-LANES.md addendum). */
  lanes?: Array<{ id: string; leadPaneId: string | null; leadName: string | null; projectId: string | null; createdAt: number }>
  leadBoards?: Record<string, number>
  /** 482: per project with open lanes, its lead and the age of its STATUS.md / whether docs/INDEX.md exists. */
  projectDocs?: Array<{ projectId: string; leadPaneId: string | null; leadName: string | null; statusPath: string; statusAgeMs: number | null; index: string | null }>
  /** Enrichment: graph.resume's own needs for runs a restart may have cut off. */
  resumeNeeds?: Record<string, HealthResumeNeed[]>
  /** Accounts (one per sign-in) with their weekly headroom; null quota = unknown. */
  accounts?: HealthAccount[]
  /** R5c: fleet capacity pressure from the capacity snapshot, when one exists. */
  capacityPressure?: { level: 'ok' | 'tight' | 'exhausting' | 'unknown'; soonestWallAt: number | null; reason: string } | null
  /** Context caps (165): the last tick's top contexts and proposals; null before the first tick. */
  context?: HealthContext | null
  /** 310 r2: scheduled graphs whose due ticks were skipped twice or more in a row for an earlier run's leftover panes (agent-graph/scheduler.ts scheduleHolds). */
  scheduleHolds?: Array<{ root: string; graphId: string; graph: string; count: number; since: number; runId: string; paneIds: string[] }> | null
  /** Map widgets: bound script sources with a problem (widgets/service.ts healthSnapshot). */
  widgets?: Array<{ name: string; projectId: string; problem: 'failing' | 'stale' | 'awaiting-approval' | 'rejected' | 'answered' | 'invalid'; detail: string }> | null
  /** 329: the map layout store's last refused save (main/services/home-layout-health.ts); null while saves land. */
  mapLayout?: HomeLayoutSaveState | null
  /** 411: since when the allowed Claude setup has been held back for want of Node.js (node-runtime.ts); null = it is not. */
  nodeMissingSince?: number | null
  /** 341: agent/system notices that are not asks and belong here (needs-you-reroute.ts): delivery and receipt problems,
   *  and liveness with no owner lead to tell. */
  reroutedNotices?: Array<{ key: string; cls: 'health' | 'liveness'; title: string; detail?: string; agent: string; projectId?: string; paneId?: string; sessionId?: string; at: number; rule: string }>

  /** 366: built-in subagent calls refused in Workspace panes (subagent-guard.ts), one per pane with its count. */
  subagentDenials?: Array<{ key: string; sessionId: string; paneId?: string; projectId?: string; agent: string; tool: string; description?: string; firstAt: number; lastAt: number; count: number }>
}

export interface HealthContext {
  at: number
  top: Array<{ paneId: string; name: string; role: string; contextPerTurn: number; contextWindow?: number | null; tokensPerHour: number | null; level: 'ok' | 'soft' | 'hard' }>
  proposals: Array<{ paneId: string; tabId: string | null; name: string; role: string; level: 'soft' | 'hard'; action?: 'compact' | 'rotate'; when: 'now' | 'at-boundary' | 'wait-idle' | 'blocked-mid-work'; why: string; deferred: boolean; deferReason: string | null; emergency: boolean; protectedPane: boolean; account: string | null }>
  rotationsToday: number
  /** Live rotation on (contextCaps.rotate); off = proposed (and, at watch+, asked on one card per account) — never done (191). */
  rotate: boolean
  /** PLAN-CAPACITY-ALERTS: the level per account with what the harness is doing about it. */
  /** 525 `laneCover`: the account whose room lets new lanes start while this one is tight. */
  accounts: Array<{ id: string; label: string; level: 'normal' | 'watch' | 'tight' | 'wall'; why: string; since: number; rotated: number; paused: boolean; laneHold: boolean; laneCover?: string | null; cardId: string | null; decision: 'finish' | 'pause' | null; nothingToDecide?: boolean }>
}

export interface HealthAccount {
  id: string
  label: string
  /** 0–100 of the week left; null = no reading. */
  weekLeftPercent: number | null
  /** Unix epoch ms of the weekly reset, when known. */
  resetsAt: number | null
  stale: boolean
  /** Claude panes on this account. */
  agents: number
  /** True when this is where new agents start (the default, or the headroom-routed target). */
  newAgentsHere: boolean
  /** 576: how much of its week went on Fable, when known. */
  fable?: FableShare | null
}

export type FindingDraft = Omit<HealthFinding, 'firstSeenAt' | 'lastSeenAt'> & {
  /** Collapse into one finding when many panes share the code. */
  aggregate?: boolean
  /** 651: a collapsed row's member ids. Clear all hides the row only while no new member joins it. */
  members?: string[]
}

// ── Helpers ────────────────────────────────────────────────────────────────

export function formatDuration(ms: number): string {
  const m = Math.max(0, Math.round(ms / MIN))
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 48) return `${h}h${m % 60 ? ` ${m % 60}m` : ''}`
  return `${Math.floor(h / 24)}d`
}

const clock = (at: number) => new Date(at).toISOString().slice(11, 16) + 'Z'

function draft(
  invariant: HealthInvariant,
  code: string,
  key: string,
  f: Omit<FindingDraft, 'id' | 'invariant' | 'code'>,
): FindingDraft {
  return { id: `${invariant}:${code}:${key}`, invariant, code, ...f }
}

/** 452: "Deliver all waiting": each listed pane's own Deliver now, for the human only (a dry run lists the panes first). */
const deliverWaiting = (sessionIds: string[], label: string): HealthAction => ({
  id: `deliver-waiting:${sessionIds.length === 1 ? sessionIds[0] : '*'}`,
  kind: 'deliver-waiting',
  label,
  mutates: true,
  humanOnly: true,
  params: { sessionIds },
})

/** 579: the button says what it costs. Human only: it ends a turn, and an agent must never do that to another agent. */
const restartHung = (p: { paneId?: string; sessionId?: string }): HealthAction => ({
  id: `restart-hung:${p.paneId ?? p.sessionId}`,
  kind: 'restart-hung',
  label: 'Restart (ends its current turn)',
  mutates: true,
  humanOnly: true,
  params: { paneId: p.paneId },
})

const openPane = (p: { paneId?: string; tabId?: string; projectId?: string | null; sessionId?: string }, label = 'Jump to pane'): HealthAction => ({
  id: `open-pane:${p.paneId ?? p.sessionId}`,
  kind: 'open-pane',
  label,
  mutates: false,
  params: { paneId: p.paneId, tabId: p.tabId, projectId: p.projectId ?? null, sessionId: p.sessionId },
})

/** 571: start the pane's agent again and hand it what never reached it. */
const restartAgent = (p: HealthPane): HealthAction => ({
  id: `restart-agent:${p.paneId}`, kind: 'restart-agent', label: 'Restart', mutates: true, params: { paneId: p.paneId },
})

const paneSubject = (p: HealthPane): HealthSubject => ({
  paneId: p.paneId, sessionId: p.sessionId, tabId: p.tabId, projectId: p.projectId, label: p.title,
})

function paneIndex(snap: HealthSnapshot) {
  const byPane = new Map(snap.panes.map((p) => [p.paneId, p]))
  const bySession = new Map(snap.panes.map((p) => [p.sessionId, p]))
  return (ref: { paneId?: string; sessionId?: string }): HealthPane | undefined =>
    (ref.paneId && byPane.get(ref.paneId)) || (ref.sessionId && bySession.get(ref.sessionId)) || undefined
}

/**
 * Did the agent in this pane actually TAKE a brief sent at `at`? Output alone
 * proves nothing: a brief typed into a bare shell echoes on Enter, and a brief
 * swallowed by a half-booted composer is followed by the rest of the boot
 * paint (D26, D28). Evidence is the pane reaching `working` after it, or the
 * transcript recording a prompt at or after it. 'unknown' until the transcript
 * has been read.
 */
export function briefTaken(pane: HealthPane | undefined, at: number): 'taken' | 'not-taken' | 'unknown' {
  if (!pane) return 'not-taken'
  if ((pane.lastWorkingAt ?? 0) > at) return 'taken'
  // No conversation id: no transcript receipt is possible. A Codex pane only
  // gets its id once Codex has started and written a rollout, so a brief typed
  // into the shell before Codex ran leaves exactly this (D26). Same as having
  // no transcript: not taken.
  if (!pane.conversationId) return 'not-taken'
  if (pane.transcript === undefined) return 'unknown'
  if (pane.transcript && (pane.transcript.promptAt ?? 0) >= at - HEALTH_THRESHOLDS.briefPromptSlackMs) return 'taken'
  return 'not-taken'
}

const agentAge = (p: HealthPane, now: number) => now - (p.agentStartedAt ?? p.spawnedAt)
const restoredAtBoot = (p: HealthPane, bootAt: number) =>
  !!p.conversationId && p.spawnedAt >= bootAt - MIN && p.spawnedAt - bootAt <= HEALTH_THRESHOLDS.restoreWindowMs

/** The newest unanswered delegation/review per OPEN recipient pane: an older
 *  one to the same pane is superseded by the newer brief, not a second problem. */
function latestOpenHandoffByRecipient(snap: HealthSnapshot): Map<string, HealthInteraction> {
  const find = paneIndex(snap)
  const out = new Map<string, HealthInteraction>()
  for (const i of snap.interactions) {
    if ((i.kind !== 'delegation' && i.kind !== 'review') || i.status !== 'delivered' || i.answered) continue
    const pane = find(i.target)
    if (!pane) continue
    const prev = out.get(pane.paneId)
    if (!prev || i.at > prev.at) out.set(pane.paneId, i)
  }
  return out
}

/** Graph nodes a pane is hosting, so a blocked pane can say what it blocks. */
function nodesByPane(snap: HealthSnapshot): Map<string, { run: HealthRun; node: HealthRunNode }> {
  const out = new Map<string, { run: HealthRun; node: HealthRunNode }>()
  for (const run of snap.runs) {
    if (run.finished) continue
    for (const node of run.nodes) if (node.paneId && node.state === 'running') out.set(node.paneId, { run, node })
  }
  return out
}

// ── 1. Terminal budget ─────────────────────────────────────────────────────

/** 548: agents waiting for a slot while idle agents hold them. */
/** 711: what Workspace put to sleep as stuck, one finding each, until it wakes or is closed. */
function slotsFreed(snap: HealthSnapshot): FindingDraft[] {
  return (snap.slotsFreed ?? []).map((r) => draft('terminal-budget', 'slot-reclaimed', r.paneId, {
    severity: 'amber',
    title: `${r.name} was put to sleep to free a slot`,
    detail: `An agent was waiting for a slot and this one was stuck: ${r.why}. The pane is still there; opening it wakes it.`,
    evidence: [`put to sleep ${clock(r.at)}`],
    subject: { label: r.name, paneId: r.paneId, tabId: r.tabId, projectId: r.projectId },
    since: r.at,
    actions: [openPane({ paneId: r.paneId, tabId: r.tabId, projectId: r.projectId }, 'Open and wake')],
  }))
}

function slotQueue(snap: HealthSnapshot): FindingDraft[] {
  const s = snap.slots
  if (!s?.queued) return []
  const counts = Object.entries(s.reasons).sort((a, b) => b[1] - a[1]).map(([code, n]) => `${code} ${n}`)
  const held = s.idleKept ? ` · ${s.idleKept} idle agent${s.idleKept === 1 ? '' : 's'} can't sleep: ${counts.join(', ')}` : ''
  return [draft('terminal-budget', 'slot-queue', 'app', {
    severity: 'amber',
    title: `${s.queued} agent${s.queued === 1 ? '' : 's'} queued for a slot${held}`,
    detail: 'Every live-agent slot is in use. Agents idle 10 minutes that owe nothing sleep to make room, and those counted here are the ones something still holds.',
    evidence: counts,
    subject: { label: 'Agent slots' },
    since: snap.now,
    actions: [],
  })]
}

export function terminalBudget(snap: HealthSnapshot): FindingDraft[] {
  const t = snap.terminals
  if (!t || !t.ptmxMax) return [...slotQueue(snap), ...slotsFreed(snap)]
  const out: FindingDraft[] = []
  const T = HEALTH_THRESHOLDS
  const leaked = leakedPtmxFds(t)
  // The limit is on pty DEVICES, not descriptors: count devices machine-wide,
  // or at least the app's live PTYs plus the ones it leaked.
  const appDevices = t.livePtys + (leaked ?? 0)
  const used = Math.max(t.systemTtys ?? 0, appDevices)
  const pct = used / t.ptmxMax
  const ended = t.spawnedPtys != null ? Math.max(0, t.spawnedPtys - t.livePtys) : null
  const evidence = [
    `machine has ${t.systemTtys ?? 'unknown'} /dev/ttys* of kern.tty.ptmx_max ${t.ptmxMax}`,
    `app has ${t.livePtys} live PTYs${ended != null ? `; ${ended} ended this session` : ''}`,
    `app holds ${t.ptmxFds ?? 'unknown'} /dev/ptmx descriptors; ${PTMX_FDS_PER_LIVE_PTY} per live PTY accounts for ${PTMX_FDS_PER_LIVE_PTY * t.livePtys}${leaked != null ? `, so ${leaked} are leaked` : ''}`,
    ...(ended != null && t.ptmxFds != null ? [`node-pty model (${PTMX_FDS_PER_LIVE_PTY}·live + ${PTMX_FDS_LEAKED_PER_ENDED_PTY}·ended) expects ${PTMX_FDS_PER_LIVE_PTY * t.livePtys + PTMX_FDS_LEAKED_PER_ENDED_PTY * ended}`] : []),
  ]
  if (pct >= T.terminalAmberPct) {
    out.push(draft('terminal-budget', 'ptmx-budget', 'app', {
      severity: pct >= T.terminalRedPct ? 'red' : 'amber',
      title: `Terminals ${used} of ${t.ptmxMax} in use (${Math.round(pct * 100)}%)`,
      detail: 'When the pseudo-terminal budget runs out, new panes and graph nodes sit in `starting` forever or fail with posix_spawnp (D27). Archive idle panes to release live terminals; leaked descriptors are only freed by restarting Workspace (D29).',
      evidence,
      subject: { label: 'Terminal budget' },
      plain: {
        detail: 'Every pane needs a terminal from macOS, and this Mac is close to its limit. When none are left, new panes cannot start. Close panes you no longer need to free theirs; restarting Workspace frees any it still holds for panes that are already closed.',
        evidence: [`${used} of ${t.ptmxMax} terminals in use on this Mac`, `Workspace has ${t.livePtys} open`],
      },
      since: snap.now,
      actions: [
        { id: 'archive-idle', kind: 'archive-idle', label: 'Archive idle panes', mutates: true, params: { olderThan: '2h' } },
        { id: 'restart-app', kind: 'restart-app', label: 'Restart Workspace', mutates: true, humanOnly: true },
      ],
    }))
  }
  if (leaked != null && leaked >= T.leakExcess) {
    out.push(draft('terminal-budget', 'ptmx-leak', 'app', {
      severity: 'amber',
      title: `Terminal leak: ${leaked} descriptors held for PTYs that are gone`,
      detail: 'The app holds more /dev/ptmx descriptors than its live PTYs account for, so something is leaking them (D29: node-pty leaked one per ended PTY before the 139 patch). Leaked descriptors burn terminals until Workspace quits; a restart frees them (restored panes hold only their live descriptors).',
      evidence,
      subject: { label: 'Terminal leak' },
      plain: {
        title: `Workspace is holding ${leaked} terminals for panes that are closed`,
        detail: 'They count against this Mac\'s limit until Workspace quits. Restarting Workspace frees them; your panes and their conversations come back.',
        evidence: [`${t.livePtys} panes open, ${leaked} terminals held beyond them`],
      },
      since: snap.now,
      actions: [{ id: 'restart-app', kind: 'restart-app', label: 'Restart Workspace', mutates: true, humanOnly: true }],
    }))
  }
  return [...out, ...slotQueue(snap), ...slotsFreed(snap)]
}

// ── 2. Stuck states ────────────────────────────────────────────────────────

export function stuckStates(snap: HealthSnapshot): FindingDraft[] {
  const T = HEALTH_THRESHOLDS
  const out: FindingDraft[] = []
  const now = snap.now
  for (const p of snap.panes) {
    if (p.transcript?.limitStop) {
      const stop = p.transcript.limitStop
      out.push(draft('stuck-state', 'usage-limit-stop', p.sessionId, {
        severity: 'red', title: `${p.title}: ${stop.model ?? 'usage'} limit reached`,
        detail: 'Automatic moves take it to an account with room when they can; otherwise the notice for its account in Needs you offers the move. Its waiting messages follow it.',
        plain: { detail: 'Automatic moves take it to an account with room when they can; otherwise the notice for its account in Needs you offers the move. Its waiting messages follow it.', evidence: [`Stopped since ${clock(stop.at)}`] },
        evidence: [`Stopped since ${clock(stop.at)}`], subject: paneSubject(p), since: stop.at,
        actions: [openPane(p, 'Open stopped pane')],
      }))
      continue
    }
    if (p.suspended) continue
    if (p.capability?.state === 'runtime-unavailable') {
      out.push(draft('stuck-state', 'runtime-unavailable', p.sessionId, {
        severity: 'amber', title: `${p.title}: execution runtime unavailable`,
        detail: 'The CLI may be live, but its reported execution host is unavailable. Check the runtime; do not resend work, replace the worker, or treat this as a native permission request.',
        evidence: [p.capability.reason, `host: ${p.capability.hostPath ?? 'unknown'}`, `checked: ${clock(p.capability.checkedAt)}`, `CLI state: ${p.state}`],
        plain: {
          title: `${p.title}: the agent cannot run commands right now`,
          detail: 'The agent itself is up, but the environment it runs commands in is not answering. Open the pane to see what it reports; sending the work again will not help until that is back.',
          evidence: [`checked ${clock(p.capability.checkedAt)}`, `agent state: ${p.state}`],
        },
        subject: paneSubject(p), since: p.capability.checkedAt, actions: [openPane(p, 'Inspect runtime')],
      }))
      continue
    }
    const age = agentAge(p, now)
    const reevaluate: HealthAction = { id: `reevaluate:${p.sessionId}`, kind: 'reevaluate', label: 'Re-evaluate', mutates: false, params: { sessionId: p.sessionId } }
    // 571: the liveness sweep's word comes first. An agent up at an empty prompt reads `idle` and owns its terminal, so the
    // checks below pass it by: Health flagged 2 of the ~15 BirdBite panes that agents.list called `stuck` (4 Nov).
    const verdict = p.liveness?.liveness
    // 331 (571 × 579): a hung process with no recorded conversation is also `stuck` (no-session). It stays 579's red
    // agent-hung below: its Dismiss is what releases the slot it holds (service.ts releases only for that code).
    const hungUp = verdict === 'stuck' && p.state === 'hung'
    // 332 (577 × 571): an agent up at a folder-trust prompt also reads `stuck` (no conversation yet), but its one finding
    // is blockedOnHuman's folder-trust-prompt (Trust). "Agent not running → Restart" would only bring the same prompt back.
    const trustWait = verdict === 'stuck' && !!p.trustPrompt
    if ((verdict === 'stuck' || verdict === 'exited') && p.state !== 'working' && !hungUp && !trustWait && !restoredAtBoot(p, snap.bootAt)) {
      const up = verdict === 'stuck'
      out.push(draft('stuck-state', 'agent-not-running', p.sessionId, {
        severity: 'amber',
        title: up ? `${p.title}: its agent is up but has no conversation` : `${p.title}: no agent is running in this pane`,
        detail: `${p.liveness!.detail}.`,
        evidence: [`pane spawned ${clock(p.spawnedAt)}`, `liveness ${verdict}${p.liveness!.cause ? ` (${p.liveness!.cause})` : ''}`, `state reads ${p.state}`],
        plain: {
          detail: up
            ? 'The agent started but nothing reached it: it is waiting at an empty prompt. Open the pane and give it its task.'
            : 'The pane shows a plain shell: its agent has exited or never started. Messages sent to it will wait and never be read. Open the pane to start the agent again.',
          evidence: [`pane opened ${clock(p.spawnedAt)}`, `status reads ${p.state}`],
        },
        subject: paneSubject(p),
        since: p.stateSince ?? p.agentStartedAt ?? p.spawnedAt,
        actions: p.liveness!.relaunchable === false ? [openPane(p), reevaluate] : [restartAgent(p), openPane(p), reevaluate],
        aggregate: true,
      }))
      continue
    }
    // D30: a pane that never proved its prompt ready settles to `unknown`
    // after 90s; the invariant still covers it.
    if ((p.state === 'starting' || p.state === 'unknown') && age > T.startingMs && p.ownsForeground === true) {
      const idleAtPrompt = p.transcript?.turnEnded === true
      // Red only on evidence the agent is NOT simply idle at its prompt: its
      // transcript shows a turn still open while the pane never settled. A
      // resumed idle agent reading "Starting" is a wrong label (D30), and a
      // missing transcript proves nothing (resumes can fork the conversation
      // id) — both amber. A graph node that never started is red under
      // graph-health's brief-not-picked-up.
      const turnOpen = p.transcript?.turnEnded === false
      out.push(draft('stuck-state', 'starting-too-long', p.sessionId, {
        severity: age > T.startingRedMs && turnOpen ? 'red' : 'amber',
        title: `${p.title} has read "Starting" for ${formatDuration(age)}`,
        detail: idleAtPrompt
          ? 'The agent owns its terminal and its last turn ended: it is idle at its prompt, but its state never settled (D30).'
          : 'The agent owns its terminal but never painted as ready. A brief typed now may land in a half-booted composer (D26, D28).',
        evidence: [
          `agent started ${clock(p.agentStartedAt ?? p.spawnedAt)} (${formatDuration(age)} ago)`,
          'agent process owns the pane foreground',
          p.transcript ? `transcript: turn ${p.transcript.turnEnded === true ? 'ended' : p.transcript.turnEnded === false ? 'in progress' : 'unknown'}${p.transcript.lastAt ? ` at ${clock(p.transcript.lastAt)}` : ''}` : 'transcript: not read',
        ],
        plain: {
          detail: idleAtPrompt
            ? 'The agent finished its last turn and is waiting at its prompt; only its status never updated. Check again usually clears it.'
            : 'The agent started but never showed that it was ready. A message sent now may not reach it: open the pane and look before sending work.',
          evidence: [`started ${clock(p.agentStartedAt ?? p.spawnedAt)} (${formatDuration(age)} ago)`],
        },
        subject: paneSubject(p),
        since: p.agentStartedAt ?? p.spawnedAt,
        actions: [reevaluate, openPane(p)],
        aggregate: true,
      }))
      continue
    }
    if (p.ownsForeground === false && age > T.startingMs && p.state !== 'working' && !restoredAtBoot(p, snap.bootAt)) {
      out.push(draft('stuck-state', 'agent-not-running', p.sessionId, {
        severity: 'amber',
        title: `${p.title}: no agent is running in this pane`,
        detail: 'The pane is a bare shell: queued input will park and never be delivered (D20, D23).',
        evidence: [`pane spawned ${clock(p.spawnedAt)}`, 'no claude/codex process owns the pane foreground', `state reads ${p.state}`],
        plain: {
          detail: 'The pane shows a plain shell: its agent has exited or never started. Messages sent to it will wait and never be read. Open the pane to start the agent again.',
          evidence: [`pane opened ${clock(p.spawnedAt)}`, `status reads ${p.state}`],
        },
        subject: paneSubject(p),
        since: p.stateSince ?? p.agentStartedAt ?? p.spawnedAt,
        actions: [restartAgent(p), openPane(p), reevaluate],
        aggregate: true,
      }))
      continue
    }
    // 579: red, one per pane, never aggregated: each needs its own decision. Until a human presses Restart or Dismiss here the
    // pane keeps its budget slot (pty-manager `heldFromSweep`).
    if (p.state === 'hung') {
      out.push(draft('stuck-state', 'agent-hung', p.sessionId, {
        severity: 'red',
        title: `${p.title} is hung: it says it is working, but has done nothing since ${clock(p.lastAgentOutputAt || p.spawnedAt)}`,
        detail: 'Its own status report says working, and it has written no terminal output and no transcript for Pulse\'s hung-turn threshold. It keeps its budget slot until you act. Restart stops the agent and resumes its conversation, which ends the current turn. Dismiss leaves it running and lets the budget sweep take it.',
        evidence: [`last agent output ${p.lastAgentOutputAt ? clock(p.lastAgentOutputAt) : 'never'}`, 'status report (OSC 7501): working'],
        plain: {
          detail: 'The agent says it is working, but it has shown nothing for a long time, and has saved nothing to its conversation. It has probably frozen. Restart stops it and picks its conversation up again, which ends what it was doing. Dismiss leaves it alone.',
          evidence: [`last output ${p.lastAgentOutputAt ? clock(p.lastAgentOutputAt) : 'never'}`],
        },
        subject: paneSubject(p),
        since: p.lastAgentOutputAt || p.spawnedAt,
        actions: [restartHung(p), openPane(p)],
      }))
      continue
    }
    if (p.state !== 'working') continue
    const quiet = now - (p.lastAgentOutputAt || p.agentStartedAt || p.spawnedAt)
    if (quiet > T.workingQuietMs) {
      out.push(draft('stuck-state', 'working-no-output', p.sessionId, {
        severity: 'amber',
        title: `${p.title} reads "working" with no output for ${formatDuration(quiet)}`,
        detail: 'A working state with a silent pane is usually a lifecycle event that never arrived.',
        evidence: [`last agent output ${p.lastAgentOutputAt ? clock(p.lastAgentOutputAt) : 'never'}`],
        plain: {
          detail: 'The agent shows as working but has printed nothing for a while. It may be on a long step, or it may have stopped without saying so. Open the pane to look.',
          evidence: [`last output ${p.lastAgentOutputAt ? clock(p.lastAgentOutputAt) : 'never'}`],
        },
        subject: paneSubject(p),
        since: p.lastAgentOutputAt || p.spawnedAt,
        actions: [reevaluate, openPane(p)],
        aggregate: true,
      }))
      continue
    }
    const tr = p.transcript
    if (tr?.turnEnded === true && tr.lastAt && now - tr.lastAt > T.transcriptEndedMs) {
      out.push(draft('stuck-state', 'turn-ended-still-working', p.sessionId, {
        severity: 'amber',
        title: `${p.title} reads "working" but its turn ended ${formatDuration(now - tr.lastAt)} ago`,
        detail: 'The transcript records the end of the turn; the pane is still emitting output (a monitor, a spinner or a stuck repaint). Coordinators waiting on "idle" will wait forever.',
        evidence: [`transcript turn ended at ${clock(tr.lastAt)}`, `last agent output ${clock(p.lastAgentOutputAt)}`],
        plain: {
          detail: 'The agent finished its turn, but the pane still shows it as working. Anything waiting for it to become idle keeps waiting. Check again usually clears it.',
          evidence: [`turn ended ${clock(tr.lastAt)}`, `last output ${clock(p.lastAgentOutputAt)}`],
        },
        subject: paneSubject(p),
        since: tr.lastAt,
        actions: [reevaluate, openPane(p)],
        aggregate: true,
      }))
    }
  }
  return out
}

// ── 3. Blocked on the human ────────────────────────────────────────────────

/** 577: pre-trust missed this one. No wait before it shows: nothing but this prompt can move the pane. */
function folderTrustFinding(p: HealthPane, now: number): FindingDraft {
  const prompt = p.trustPrompt!
  const since = p.blockedSince ?? p.stateSince ?? now
  const detail = prompt.answerable
    ? `The agent can’t start until this prompt is answered. Trust answers it for ${prompt.folder ?? 'this folder'} only.`
    : 'The agent can’t start until this prompt is answered. Workspace can’t identify the screen, so answer it in the pane.'
  const title = `Waiting on a folder-trust prompt: ${p.title}`
  const evidence = [`prompt up since ${clock(since)}`, ...(prompt.folder ? [`folder ${prompt.folder}`] : [])]
  return draft('blocked-on-human', 'folder-trust-prompt', p.sessionId, {
    severity: 'amber', title, detail, evidence, plain: { title, detail, evidence },
    subject: paneSubject(p), since,
    actions: [
      ...(prompt.answerable ? [{ id: `trust-folder:${p.sessionId}`, kind: 'trust-folder', label: 'Trust', mutates: true, humanOnly: true, oneClick: true, params: { sessionId: p.sessionId } } satisfies HealthAction] : []),
      openPane(p, prompt.answerable ? 'Open pane' : 'Answer in pane'),
    ],
  })
}

export function blockedOnHuman(snap: HealthSnapshot): FindingDraft[] {
  const T = HEALTH_THRESHOLDS
  const out: FindingDraft[] = []
  const hosted = nodesByPane(snap)
  for (const p of snap.panes) {
    if (p.trustPrompt) {
      out.push(folderTrustFinding(p, snap.now))
      continue
    }
    if (p.state !== 'blocked' && p.state !== 'awaiting') continue
    const since = p.state === 'blocked'
      ? p.blockedSince ?? p.stateSince
      : p.stateSince ?? (p.lastAgentOutputAt || null)
    if (since == null) continue
    const age = snap.now - since
    if (age <= T.blockedMs) continue
    const node = hosted.get(p.paneId)
    const blocks = node ? ` — blocks ${node.run.graph} · ${node.node.nodeId}` : ''
    const blocked = p.state === 'blocked'
    out.push(draft('blocked-on-human', blocked ? 'permission' : 'question', p.sessionId, {
      severity: blocked && age > T.blockedRedMs ? 'red' : 'amber',
      title: `Blocked on you: ${p.title} (${blocked ? 'permission' : 'question'}, ${formatDuration(age)})${blocks}`,
      detail: blocked
        ? 'The agent is paused at a prompt only you can answer (D22).'
        : 'The agent ended its turn on a question and is waiting for your answer.',
      evidence: [
        `${blocked ? 'prompt up' : 'question asked'} since ${clock(since)}`,
        ...(node ? [`graph run ${node.run.runId}, node ${node.node.nodeId}`] : []),
        ...(p.group ? [`group ${p.group}`] : []),
      ],
      plain: {
        title: `Waiting for you: ${p.title} (${blocked ? 'permission' : 'question'}, ${formatDuration(age)})`,
        detail: blocked
          ? 'The agent is paused at a permission prompt that only you can answer.'
          : 'The agent ended its turn with a question and is waiting for your answer.',
        evidence: [`${blocked ? 'prompt up' : 'question asked'} since ${clock(since)}`],
      },
      subject: { ...paneSubject(p), runId: node?.run.runId, nodeId: node?.node.nodeId },
      since,
      actions: [openPane(p, 'Answer in pane')],
    }))
  }
  return out
}

// ── 4. Graph health ────────────────────────────────────────────────────────

export function graphHealth(snap: HealthSnapshot): FindingDraft[] {
  const T = HEALTH_THRESHOLDS
  const out: FindingDraft[] = []
  const now = snap.now
  const find = paneIndex(snap)
  for (const run of snap.runs) {
    if (run.finished || run.interrupted) continue
    const label = (nodeId: string) => `${run.graph} · ${nodeId}`
    let anyActive = false
    for (const node of run.nodes) {
      if (node.state !== 'running' || !node.paneId) continue
      const pane = find(node)
      const state = pane?.state
      // A node monitoring its own background work (D30) is active, not stalled.
      if (state === 'working' || state === 'blocked' || state === 'awaiting' || state === 'monitoring') anyActive = true
      const subject: HealthSubject = { runId: run.runId, nodeId: node.nodeId, paneId: node.paneId, sessionId: pane?.sessionId ?? node.sessionId, tabId: pane?.tabId, projectId: pane?.projectId ?? run.projectId, label: label(node.nodeId) }
      const jump = openPane({ ...subject }, 'Jump to node')
      const resume: HealthAction = { id: `graph-resume:${run.runId}:${node.nodeId}`, kind: 'graph-resume', label: 'Resume node', mutates: true, params: { runId: run.runId, nodes: [node.nodeId] } }
      const lastWorkspaceInput = Math.max(node.briefedAt ?? 0, node.resumedAt ?? 0)
      const taken = briefTaken(pane, lastWorkspaceInput)

      if (node.undelivered && (node.resumedAt ?? 0) < node.undelivered.at) {
        const age = now - node.undelivered.at
        if (age > T.undeliveredMs && state !== 'working') {
          out.push(draft('graph-health', 'undelivered-hold', `${run.runId}:${node.nodeId}`, {
            severity: age > T.undeliveredRedMs ? 'red' : 'amber',
            title: `${label(node.nodeId)} held as NOT DELIVERED for ${formatDuration(age)}`,
            detail: 'The node ended a turn without delivering; its reviewer is not started and nothing will move until someone resumes or re-scopes it (D24).',
            evidence: [`held at ${clock(node.undelivered.at)}: ${node.undelivered.reason}`, `agent is ${state ?? 'not reporting'}`],
            subject, since: node.undelivered.at, actions: [resume, jump],
          }))
        }
        continue
      }
      if (!node.briefedAt || node.briefedAt < snap.bootAt) continue // a restart cut it off: restart fallout
      const sinceBrief = now - lastWorkspaceInput
      if (taken === 'not-taken' && sinceBrief > T.briefUnconfirmedMs && state !== 'working' && state !== 'blocked' && state !== 'awaiting') {
        out.push(draft('graph-health', 'brief-not-picked-up', `${run.runId}:${node.nodeId}`, {
          severity: sinceBrief > T.briefUnconfirmedRedMs ? 'red' : 'amber',
          title: `${label(node.nodeId)} was briefed ${formatDuration(sinceBrief)} ago and never started`,
          detail: 'The agent never took the brief: it has not worked since, and its transcript records no prompt at or after it. The brief may have been typed into the shell before the agent booted, swallowed by a half-booted composer, or the pane never got a terminal (D26, D27, D28). Re-brief or reassign the node.',
          evidence: [
            `briefed ${clock(lastWorkspaceInput)}`,
            pane ? `pane state ${pane.state}; not seen working since the brief; last agent output ${pane.lastAgentOutputAt ? clock(pane.lastAgentOutputAt) : 'never'} (output alone is not receipt)` : 'node pane is not open',
            ...(pane ? [!pane.conversationId ? 'no conversation id recorded for the pane (its agent never started, or the id was never detected)' : pane.transcript === null ? 'no transcript exists for the pane' : `transcript's latest prompt ${pane.transcript?.promptAt ? clock(pane.transcript.promptAt) : 'none'}`] : []),
            ...(pane?.ownsForeground === false ? ['no agent process owns the pane foreground'] : []),
          ],
          subject, since: lastWorkspaceInput, actions: [jump],
        }))
        continue
      }
      if (node.verifies && taken === 'taken' && pane && pane.lastAgentOutputAt > lastWorkspaceInput && (state === 'idle' || state === 'awaiting' || state === 'starting' || state === 'unknown')) {
        const quiet = now - pane.lastAgentOutputAt
        if (quiet > T.verifierIdleMs) {
          out.push(draft('graph-health', 'verifier-idle', `${run.runId}:${node.nodeId}`, {
            severity: 'amber',
            title: `Verifier ${label(node.nodeId)} idle for ${formatDuration(quiet)} with no verdict`,
            detail: `It reviews ${node.verifies}. The graph has not received a verdict, so the producer stays in awaiting-verify.`,
            evidence: [`briefed ${clock(lastWorkspaceInput)}`, `last agent output ${clock(pane.lastAgentOutputAt)}`, `pane state ${state}`],
            subject, since: pane.lastAgentOutputAt, actions: [resume, jump],
          }))
        }
      }
    }
    if (!anyActive && run.lastEventAt && now - run.lastEventAt > T.runNoEventMs && run.nodes.some((n) => n.state === 'running' || n.state === 'awaiting-verify')) {
      const tally = run.nodes.reduce<Record<string, number>>((acc, n) => ((acc[n.state] = (acc[n.state] ?? 0) + 1), acc), {})
      out.push(draft('graph-health', 'run-no-progress', run.runId, {
        severity: 'amber',
        title: `${run.graph} "running" with no event for ${formatDuration(now - run.lastEventAt)}`,
        detail: 'No node is working, blocked or asking, and the run has recorded nothing. It will not finish on its own.',
        evidence: [`last event ${clock(run.lastEventAt)}`, `nodes: ${Object.entries(tally).map(([s, n]) => `${n} ${s}`).join(', ')}`],
        subject: { runId: run.runId, projectId: run.projectId, label: run.graph },
        since: run.lastEventAt,
        actions: [{ id: `graph-resume:${run.runId}`, kind: 'graph-resume', label: 'Resume run', mutates: true, params: { runId: run.runId } }],
      }))
    }
  }
  // 310 r2 (F1 ii): a schedule held by an earlier run's leftover panes, two due ticks in a row. Clears when it fires.
  for (const h of snap.scheduleHolds ?? []) {
    out.push(draft('graph-health', 'schedule-held', `${h.root}::${h.graphId}`, {
      severity: 'amber',
      title: `Scheduled graph "${h.graph}" skipped ${h.count} runs in a row`,
      detail: `Its earlier run ${h.runId} is over but still holds live pane${h.paneIds.length === 1 ? '' : 's'} ${h.paneIds.join(', ')}, so each due tick is skipped instead of starting a run beside ${h.paneIds.length === 1 ? 'it' : 'them'}. The archive policy archives idle leftovers (resumable); archive ${h.paneIds.length === 1 ? 'it' : 'them'} now or check why ${h.paneIds.length === 1 ? 'it stays' : 'they stay'} busy. This clears when the graph fires.`,
      evidence: [`graph ${h.graphId} in ${h.root}`, `run ${h.runId}`, ...h.paneIds.map((p) => `pane ${p}`), `skipped ${h.count} due tick${h.count === 1 ? '' : 's'} since ${new Date(h.since).toISOString()}`],
      subject: { runId: h.runId, paneId: h.paneIds[0], label: h.graph }, since: h.since, actions: [],
    }))
  }
  return out
}

// ── 5. Handoffs ────────────────────────────────────────────────────────────

/** A lead with open lanes and no `status` board published or updated in 2 h (EXPECTED_SURFACES.lead). */
export const LEAD_BOARD_STALE_MS = 2 * HOUR
export function leadBoards(snap: HealthSnapshot): FindingDraft[] {
  const out: FindingDraft[] = []
  const byLead = new Map<string, { name: string | null; projectId: string | null; lanes: number; oldest: number }>()
  for (const l of snap.lanes ?? []) {
    if (!l.leadPaneId) continue
    const cur = byLead.get(l.leadPaneId) ?? { name: l.leadName, projectId: l.projectId, lanes: 0, oldest: l.createdAt }
    cur.lanes++; cur.oldest = Math.min(cur.oldest, l.createdAt)
    byLead.set(l.leadPaneId, cur)
  }
  for (const [paneId, lead] of byLead) {
    if (snap.now - lead.oldest < LEAD_BOARD_STALE_MS) continue
    const boardAt = snap.leadBoards?.[paneId]
    if (boardAt !== undefined && snap.now - boardAt < LEAD_BOARD_STALE_MS) continue
    out.push(draft('handoff', 'lead-board-stale', paneId, {
      severity: 'amber',
      title: `${lead.name ?? 'A lead'} has ${lead.lanes} open lane${lead.lanes === 1 ? '' : 's'} and no status board`,
      detail: boardAt === undefined ? 'The board is generated from the lane store on every lane event; none was published, so the harness could not reach its surface.' : `Its board was last updated ${formatDuration(snap.now - boardAt)} ago.`,
      evidence: [`${lead.lanes} open lanes, oldest ${formatDuration(snap.now - lead.oldest)}`, boardAt === undefined ? 'no `status` surface on the lead pane' : `status board updated ${formatDuration(snap.now - boardAt)} ago`],
      subject: { paneId, projectId: lead.projectId, label: lead.name ?? paneId }, since: lead.oldest,
      actions: [{ id: 'open-pane', kind: 'open-pane', label: 'Open the lead', mutates: false, params: { paneId } }],
    }))
  }
  return out
}

/** 482: a project's STATUS.md older than this (or docs/INDEX.md missing) is a Health finding naming its lead. */
export const DOCS_STALE_MS = 48 * HOUR
export function docsFreshness(snap: HealthSnapshot): FindingDraft[] {
  const out: FindingDraft[] = []
  for (const d of snap.projectDocs ?? []) {
    const stale = d.statusAgeMs === null || d.statusAgeMs > DOCS_STALE_MS
    if (!stale && d.index) continue
    const lead = d.leadName ?? 'its lead'
    const what = [stale && (d.statusAgeMs === null ? 'STATUS.md is missing' : `STATUS.md is ${formatDuration(d.statusAgeMs)} old`), !d.index && 'docs/INDEX.md is missing'].filter(Boolean).join(' and ')
    out.push(draft('handoff', 'docs-stale', d.projectId, {
      severity: 'amber',
      title: `${what}: ${lead} keeps the project's docs`,
      detail: `Leads lose track of work when the project's status and docs index drift. ${lead} updates STATUS.md (Current state, In progress, Known bugs, Roadmap) and keeps docs/INDEX.md listing every plan and module note; Workspace shows both at every lead wake.`,
      evidence: [d.statusAgeMs === null ? `no ${d.statusPath}` : `${d.statusPath} last changed ${formatDuration(d.statusAgeMs)} ago`, d.index ? `index: ${d.index}` : 'no docs/INDEX.md'],
      subject: { ...(d.leadPaneId ? { paneId: d.leadPaneId } : {}), projectId: d.projectId, label: lead },
      since: d.statusAgeMs === null ? snap.now : snap.now - d.statusAgeMs,
      actions: d.leadPaneId ? [{ id: 'open-pane', kind: 'open-pane', label: 'Open the lead', mutates: false, params: { paneId: d.leadPaneId } }] : [],
    }))
  }
  return out
}

/** 320: how long messages may wait in a pane with no wake hook before Health says so. */
export const WAKE_HOOK_MISSING_MS = 2 * 60_000

/** 320: messages wait for an agent that nothing can wake: its wake poll ended and no turn has re-armed one. Workspace
 *  cannot start a hook in Claude, so the finding says what will happen and what the human can do. */
export function wakeHooksMissing(snap: HealthSnapshot): FindingDraft[] {
  const out: FindingDraft[] = []
  for (const p of snap.panes) {
    const w = p.wakeHookMissing
    if (!w || p.kind !== 'claude' || p.suspended) continue
    if (w.since !== null && snap.now - w.since < WAKE_HOOK_MISSING_MS) continue
    const resumed = w.how === 'resume'
    out.push(draft('handoff', 'wake-hook-missing', p.sessionId, {
      severity: 'amber',
      title: resumed
        ? `${w.waiting} message${w.waiting === 1 ? '' : 's'} for ${p.title} cannot wake it: it resumed, but its wake hook never started`
        : `${w.waiting} message${w.waiting === 1 ? '' : 's'} for ${p.title} cannot wake it: no wake hook is listening`,
      // 452: one click delivers the whole queue (one typed message), not the first message only.
      detail: `${resumed ? 'The agent resumed, but no wake hook from its session reached Workspace' : 'The agent is idle and its wake poll has ended'}, so Workspace cannot hand the messages over until its next turn (nothing is typed on its own). Deliver waiting messages (or Deliver now in the pane): with its composer empty and no prompt up, every waiting message is typed as one message and sent, and that turn re-arms the wake hook.`,
      evidence: [resumed ? `resumed; no wake hook by ${clock(w.since ?? snap.now)}` : w.since !== null ? `wake poll ${w.how === 'released' ? 'released to wake it' : 'ended unanswered'} ${clock(w.since)}` : 'no wake poll arrived after its last turn', `${w.waiting} waiting`],
      subject: paneSubject(p), since: w.since ?? snap.now, actions: [deliverWaiting([p.sessionId], 'Deliver waiting messages'), openPane(p)],
      // 452: past HEALTH_THRESHOLDS.aggregateAt panes they are ONE row with one "Deliver all waiting" (14 rows on 22 Oct).
      aggregate: true,
    }))
  }
  return out
}

/**
 * L1 H (lifecycle consults, 3 Dec): the promise "an idle agent sleeps" measured on its outcome. A pane idle by the work
 * clock past twice the timer with no keep should be asleep. With `idleClockV2` off this names the panes the old clock
 * reads as fresh (the 230 s wake-poll re-post, a hookless pane's footer); with it on, a pane here is a sleep that failed.
 * Founder tools only (no public wording): it is a diagnostic for the PM, with no action of its own.
 */
export function idleNotSleepingHealth(snap: HealthSnapshot): FindingDraft[] {
  const s = snap.idleNotSleeping
  if (!s || !s.panes.length) return []
  return s.panes.map((x) => {
    const p = snap.panes.find((q) => q.sessionId === x.sessionId)
    return draft('stuck-state', 'idle-not-sleeping', x.sessionId, {
      severity: 'amber',
      title: `${p?.title ?? x.name} has been idle ${formatDuration(x.newIdleMs)} and nothing keeps it awake`,
      detail: s.v2
        ? `Its last turn, tool or keystroke was ${formatDuration(x.newIdleMs)} ago, past twice the ${formatDuration(s.timerMs)} sleep timer, and the budget sweep found no reason to keep it. It should have been put to sleep.`
        : `Its last turn, tool or keystroke was ${formatDuration(x.newIdleMs)} ago, but the current idle clock reads ${formatDuration(x.oldIdleMs)} (its wake poll or its screen keeps that clock fresh), so the ${formatDuration(s.timerMs)} sleep timer never picks it. The new clock (idleClockV2, off) would.`,
      evidence: [`work clock idle ${formatDuration(x.newIdleMs)}`, `old clock idle ${formatDuration(x.oldIdleMs)}`, `sweep ${clock(s.at)}`],
      subject: p ? paneSubject(p) : { label: x.name, sessionId: x.sessionId },
      since: snap.now - Math.max(0, x.newIdleMs - 2 * s.timerMs),
      actions: p ? [openPane(p)] : [],
      aggregate: true,
    })
  })
}

/** 341: what used to reach Needs you as an "ask" but is a delivery, receipt or liveness problem: one amber finding each,
 *  never a question to the founder ("Roboshop · vânzări noi asks: typed, but the agent read none of it"). */
export function reroutedNotices(snap: HealthSnapshot): FindingDraft[] {
  return (snap.reroutedNotices ?? []).map((r) => draft('handoff', r.cls === 'liveness' ? 'agent-liveness' : 'agent-delivery', r.key, {
    severity: 'amber',
    title: r.title.startsWith(r.agent) ? r.title : `${r.agent}: ${r.title}`,
    detail: r.cls === 'liveness'
      ? 'The agent is late or stopped and has no lead to tell. Workspace keeps it here instead of asking you: open it to restart or re-brief it.'
      : 'A delivery or receipt problem for this agent. It is not a question for you, so it is here, not in Needs you; the agent or its schedule retries on its own.',
    evidence: [r.detail ?? r.title, `${clock(r.at)} · rule ${r.rule}`],
    subject: { ...(r.paneId ? { paneId: r.paneId } : {}), ...(r.sessionId ? { sessionId: r.sessionId } : {}), ...(r.projectId ? { projectId: r.projectId } : {}), label: r.agent },
    since: r.at,
    actions: r.paneId ? [openPane({ paneId: r.paneId, sessionId: r.sessionId, projectId: r.projectId })] : [],
  }))
}

/** 366: an agent tried to delegate to its CLI's built-in subagents, which the human cannot see. Workspace refused each
 *  call and told the agent to use a visible pane; one finding per pane says so, with how often. */
export function subagentDenials(snap: HealthSnapshot): FindingDraft[] {
  return (snap.subagentDenials ?? []).map((d) => draft('handoff', 'hidden-subagent', d.key, {
    severity: 'amber',
    title: `${d.agent} tried to use hidden subagents (${d.count} call${d.count === 1 ? '' : 's'} refused)`,
    detail: 'Built-in subagents run inside one pane where nobody can see them. Workspace refused each call and told the agent to delegate to a visible pane (workspace.openClaudePane, then queueInput). Allow them for a project in Project settings → Behavior.',
    evidence: [`${d.tool}${d.description ? `: ${d.description}` : ''}`, `first ${clock(d.firstAt)}, last ${clock(d.lastAt)}`],
    subject: { ...(d.paneId ? { paneId: d.paneId } : {}), sessionId: d.sessionId, ...(d.projectId ? { projectId: d.projectId } : {}), label: d.agent },
    since: d.firstAt,
    actions: d.paneId ? [openPane({ paneId: d.paneId, sessionId: d.sessionId, projectId: d.projectId })] : [],
  }))
}

export function handoffs(snap: HealthSnapshot): FindingDraft[] {
  const T = HEALTH_THRESHOLDS
  const out: FindingDraft[] = []
  const now = snap.now
  const store = snap.interactionStore
  const uncertain = store?.uncertainNotices ?? 0
  const failed = (store?.unresolvedNotices ?? 0) - uncertain
  if (store && failed > 0) out.push(draft('handoff', 'interactions-expired-at-restart', 'restart', {
    severity: 'amber', title: `${failed} ${failed === 1 ? 'message needs' : 'messages need'} delivery review`,
    detail: 'These messages were not confirmed as delivered. Their text is saved. Check the conversation before resending. Workspace will keep trying to notify each sender.',
    evidence: [store.path, `${failed} saved delivery notices`], subject: { label: 'Messages' }, since: store.oldestNoticeAt ?? now, actions: [{ id: 'review-notices', kind: 'acknowledge-interaction-notices', label: 'Mark reviewed', mutates: true, humanOnly: true, params: { uncertain: false } }],
  }))
  if (store && uncertain > 0) out.push(draft('handoff', 'interaction-reply-uncertain', 'replies', {
    severity: 'amber', title: `${uncertain} ${uncertain === 1 ? 'reply needs' : 'replies need'} a delivery check`,
    detail: 'These replies may already have reached the other agent. Their full text is saved, and Workspace will not send them again automatically. Check the conversation before resending.',
    evidence: [store.path, `${uncertain} saved replies`], subject: { label: 'Replies' }, since: store.oldestNoticeAt ?? now, actions: [{ id: 'review-notices', kind: 'acknowledge-interaction-notices', label: 'Mark reviewed', mutates: true, humanOnly: true, params: { uncertain: true } }],
  }))
  if (store && (store.pending >= store.cap * .8 || (store.oldestPendingAt !== undefined && now - store.oldestPendingAt > 3600000))) out.push(draft('handoff', 'interaction-store-full', 'store', {
    severity: store.pending >= store.cap ? 'red' : 'amber', title: `${store.pending} messages still waiting for delivery`,
    detail: 'Waiting messages are saved, and new messages are still accepted. Check the waiting conversations before resending anything.',
    evidence: [store.path, `${store.live} total messages`, `Waiting since ${store.oldestPendingAt ? new Date(store.oldestPendingAt).toISOString() : 'unknown'}`], subject: { label: 'Message history' }, since: store.oldestPendingAt ?? now, actions: [],
  }))
  const find = paneIndex(snap)
  const targetKey = (i: HealthInteraction) => i.target.paneId ?? i.target.sessionId ?? i.target.title
  const latestOpen = latestOpenHandoffByRecipient(snap)
  // 265: 94 amber rows on 30 Sep, most of them hours-old "awaits coordinator review". Past handoffStaleMs they are
  // one line per coordinator: still visible, no longer a wall.
  const stale = new Map<string, { coordinator: string; owner?: HealthPane; items: Array<{ i: HealthInteraction; reason: string; since: number }> }>()
  for (const lane of snap.coordinationLanes ?? []) {
    const progress = laneProgress(lane, now)
    if (!progress?.actionable) continue
    const owner = snap.panes.find(p => p.paneId === progress.nextOwner)
    out.push(draft('handoff', 'coordinator-next-action', progress.key, {
      severity: 'amber', title: `${lane.id}: ${progress.reason}`,
      detail: `Stage ${progress.stage}; next owner ${progress.nextOwnerRole === 'human' ? 'human' : progress.nextOwner ?? 'unassigned — coordinator must assign'}. Inspect the recorded outcome and take the next lane action; no work is automatically replayed.`,
      evidence: [`round ${lane.round}`, `report: ${lane.artifacts.report ?? 'none'}`, `review: ${lane.artifacts.review ?? 'none'}`],
      subject: { paneId: progress.nextOwner ?? undefined, tabId: owner?.tabId, projectId: owner?.projectId, label: lane.title },
      since: progress.since, actions: owner ? [openPane(owner, 'Open next owner')] : [],
    }))
  }
  for (const i of snap.interactions) {
    if (i.kind === 'reply' || now - i.at > T.handoffHorizonMs) continue
    const pane = find(i.target)
    if (i.kind === 'delegation' || i.kind === 'review') {
      const latest = latestOpen.get(pane?.paneId ?? '')
      if (latest && latest.id !== i.id && latest.at > i.at) continue
      const progress = interactionProgress(i, pane, now)
      if (progress?.actionable) {
        const owner = snap.panes.find(p => p.paneId === progress.nextOwner || p.sessionId === progress.nextOwner)
        if (now - progress.since > T.handoffStaleMs) {
          const key = i.sourceKey || i.sourceTitle
          const g = stale.get(key) ?? { coordinator: i.sourceTitle, owner, items: [] }
          g.owner ??= owner
          g.items.push({ i, reason: progress.reason, since: progress.since })
          stale.set(key, g)
          continue
        }
        out.push(draft('handoff', 'coordinator-next-action', progress.key, {
          severity: 'amber', title: `${i.kind} to ${i.target.title}: ${progress.reason}`,
          detail: `Stage ${progress.stage}; coordinator ${i.sourceTitle} owns the next action. Check the receipt/outcome before retrying; parked drafts and native permission/capacity gates remain in force. A finished turn is not a successful result.`,
          evidence: [`assignment: ${i.id}`, `confirmation: ${i.confirmation ?? 'none'}`, `next owner: ${progress.nextOwner ?? 'unassigned'}`],
          subject: { interactionId: i.id, paneId: owner?.paneId ?? progress.nextOwner ?? undefined, sessionId: owner?.sessionId, tabId: owner?.tabId, projectId: owner?.projectId, label: i.sourceTitle },
          since: progress.since, actions: owner ? [openPane(owner, 'Open coordinator')] : [],
        }))
      }
      continue
    }
    if (i.at < snap.bootAt) continue // ordinary message restart fallout
    const subject: HealthSubject = { interactionId: i.id, paneId: pane?.paneId ?? i.target.paneId, sessionId: pane?.sessionId ?? i.target.sessionId, tabId: pane?.tabId, projectId: pane?.projectId, label: i.target.title }
    const resend: HealthAction = { id: `resend-input:${i.id}`, kind: 'resend-input', label: 'Resend', mutates: true, params: { interactionId: i.id } }
    const actions = pane ? [resend, openPane(pane, 'Jump to recipient')] : [resend]
    // Never offer Resend for input that may still be queued, unsubmitted.
    const checkOnly = pane ? [openPane(pane, 'Check recipient')] : []
    const noOutputSince = !pane || pane.lastAgentOutputAt <= i.updatedAt
    const evidence = [`${i.kind} from ${i.sourceTitle} at ${clock(i.at)}`, pane ? `recipient state ${pane.state}; last agent output ${pane.lastAgentOutputAt ? clock(pane.lastAgentOutputAt) : 'never'}` : 'recipient pane is not open']

    if (i.status === 'pending' && now - i.at > T.inputPendingMs) {
      out.push(draft('handoff', 'input-not-received', i.id, {
        severity: now - i.at > T.inputPendingRedMs ? 'red' : 'amber',
        title: `${i.kind} to ${i.target.title} was never submitted (${formatDuration(now - i.at)})`,
        detail: 'The recipient was not reading input: the text was parked or left in the composer. A restored pane whose agent never resumed looks like this (D20, D23). It may still be queued there, so check the pane rather than resending.',
        evidence: [...evidence, ...(i.error ? [`error: ${i.error}`] : [])],
        subject, since: i.at, actions: checkOnly,
      }))
      continue
    }
    if (i.status === 'delivered' && noOutputSince && (
      (i.confirmation === 'unconfirmed' && now - i.updatedAt > T.inputUnconfirmedMs) ||
      (i.confirmation === 'unsupported' && now - i.updatedAt > T.inputUnsupportedMs))) {
      out.push(draft('handoff', 'input-unconfirmed', i.id, {
        severity: 'amber',
        title: `${i.kind} to ${i.target.title} typed but not confirmed, and the recipient has not reacted`,
        detail: i.confirmation === 'unsupported'
          ? 'Codex panes cannot confirm receipt from a transcript; the recipient produced nothing since (D25).'
          : 'The text never appeared in the recipient transcript and the recipient produced nothing since (D20). Treat it as not received.',
        evidence: [...evidence, `confirmation: ${i.confirmation}`],
        subject, since: i.updatedAt, actions,
      }))
      continue
    }
    if (i.status === 'failed' && now - i.updatedAt < T.inputFailedWindowMs) {
      const retried = snap.interactions.some((j) => j.at > i.at && j.status === 'delivered' && j.sourceKey === i.sourceKey && targetKey(j) === targetKey(i))
      if (!retried) {
        out.push(draft('handoff', 'input-failed', i.id, {
          severity: 'amber',
          title: `${i.kind} to ${i.target.title} failed and was not retried`,
          detail: 'Delivery failed and no later handoff from the same sender reached this recipient.',
          evidence: [...evidence, ...(i.error ? [`error: ${i.error}`] : [])],
          subject, since: i.updatedAt, actions,
        }))
      }
      continue
    }

  }
  for (const [key, g] of stale) {
    const items = g.items.sort((a, b) => a.since - b.since)
    out.push(draft('handoff', 'stale-handoffs', key, {
      severity: 'amber',
      title: `${g.coordinator}: ${items.length} handoff${items.length === 1 ? '' : 's'} waiting over ${formatDuration(T.handoffStaleMs)} for the coordinator's next action`,
      detail: 'Delegations and reviews whose recorded outcome has waited more than six hours for the coordinator. Close the ones that are done; the rest need the next lane action.',
      evidence: items.slice(0, 10).map(({ i, reason, since }) => `${i.kind} to ${i.target.title}: ${reason} (${formatDuration(now - since)})`)
        .concat(items.length > 10 ? [`…and ${items.length - 10} more`] : []),
      subject: { paneId: g.owner?.paneId, sessionId: g.owner?.sessionId, tabId: g.owner?.tabId, projectId: g.owner?.projectId, label: g.coordinator },
      since: items[0].since, actions: g.owner ? [openPane(g.owner, 'Open coordinator')] : [],
    }))
  }
  return out
}

// ── 6. Restart fallout ─────────────────────────────────────────────────────

export function restartFallout(snap: HealthSnapshot): FindingDraft[] {
  const T = HEALTH_THRESHOLDS
  const out: FindingDraft[] = []
  const now = snap.now
  const bootLabel = clock(snap.bootAt)
  for (const run of snap.runs) {
    if (run.finished) continue
    if (run.interrupted) {
      const running = run.nodes.filter((n) => n.state === 'running' || n.state === 'awaiting-verify')
      out.push(draft('restart-fallout', 'run-interrupted', run.runId, {
        severity: 'amber',
        title: `${run.graph} was interrupted by the restart at ${bootLabel}`,
        detail: 'Its scheduling is paused until someone recovers it; nodes keep reading "running" meanwhile.',
        evidence: [`run ${run.runId} started ${run.startedAt ? clock(run.startedAt) : 'unknown'}`, `${running.length} node(s) in flight: ${running.map((n) => n.nodeId).join(', ') || 'none'}`],
        subject: { runId: run.runId, projectId: run.projectId, label: run.graph },
        since: snap.bootAt,
        actions: [{ id: `graph-recover:${run.runId}`, kind: 'graph-recover', label: 'Recover run', mutates: true, params: { runId: run.runId } }],
      }))
      continue
    }
    const needs = snap.resumeNeeds?.[run.runId] ?? []
    const restartNeeds = needs.filter((n) => !n.undelivered)
    if (restartNeeds.length) {
      out.push(draft('restart-fallout', 'nodes-need-resume', run.runId, {
        severity: 'amber',
        title: `${run.graph}: ${restartNeeds.length} node(s) stopped by the restart never resumed`,
        detail: 'The restart ended their turns and nothing told them to continue.',
        evidence: restartNeeds.map((n) => `${n.node}: ${n.reason}${n.blocked ? ` (by hand: ${n.blocked})` : ''}`),
        subject: { runId: run.runId, projectId: run.projectId, label: run.graph },
        since: snap.bootAt,
        actions: [{ id: `graph-resume:${run.runId}`, kind: 'graph-resume', label: 'Resume nodes', mutates: true, params: { runId: run.runId, nodes: restartNeeds.filter((n) => !n.blocked).map((n) => n.node) } }],
      }))
    }
  }
  for (const p of snap.panes) {
    if (p.suspended || !restoredAtBoot(p, snap.bootAt)) continue
    if (p.ownsForeground !== false || agentAge(p, now) <= T.startingMs || p.state === 'working') continue
    out.push(draft('restart-fallout', 'pane-not-resumed', p.sessionId, {
      severity: 'amber',
      title: `${p.title} was restored at ${bootLabel} but its agent never resumed`,
      detail: 'The pane is a bare shell holding the conversation. Queued input will not reach it (D20, D23). Opening the pane resumes it.',
      evidence: [`pane restored ${clock(p.spawnedAt)}`, 'no agent process owns the pane foreground', `conversation ${p.conversationId}`],
      plain: {
        detail: 'The pane came back after the restart, but its agent has not been started again. Its conversation is kept. Opening the pane resumes it.',
        evidence: [`pane restored ${clock(p.spawnedAt)}`],
      },
      subject: paneSubject(p),
      since: p.spawnedAt,
      actions: [openPane(p, 'Open to resume')],
      aggregate: true,
    }))
  }
  // Interrupted by the restart (D38): the transcript ends mid-turn before the
  // boot and the agent has done nothing since. Graph nodes are reported with
  // their run above (nodes-need-resume), not twice.
  for (const p of snap.panes) {
    if (!p.interrupted || p.interrupted.source === 'graph' || p.state === 'working') continue
    out.push(draft('restart-fallout', 'pane-interrupted', p.paneId, {
      severity: 'amber',
      title: p.interrupted.refused
        ? `${p.title} could not be continued after the restart at ${bootLabel}`
        : `${p.title} was interrupted by the restart at ${bootLabel}`,
      detail: p.interrupted.refused
        ? `Its turn was cut off (${p.interrupted.reason}). ${p.interrupted.auto ? 'The automatic Continue' : 'Continue'} could not run: ${p.interrupted.refused}.`
        : p.interrupted.parked
        ? `Its turn was cut off (${p.interrupted.reason}). Continue was held back: ${p.interrupted.parked}.`
        : `Its turn was cut off (${p.interrupted.reason}) and nothing has told it to continue. Continue asks it to pick up where it left off — typed only if nobody has a draft in the pane.`,
      evidence: [`transcript last written ${p.interrupted.at != null ? clock(p.interrupted.at) : 'before the restart'}`, `agent ${p.state} since the restart`, ...(p.conversationId ? [`conversation ${p.conversationId}`] : [])],
      plain: {
        detail: p.interrupted.refused
          ? 'The restart cut the agent off in the middle of its work, and Continue could not run. Open the pane and tell it to continue.'
          : p.interrupted.parked
          ? 'The restart cut the agent off in the middle of its work. Continue is waiting because there is an unsent draft in the pane: send or clear the draft first.'
          : 'The restart cut the agent off in the middle of its work and nothing has told it to carry on. Continue asks it to pick up where it left off; it is typed only if there is no draft in the pane.',
        evidence: [`last activity ${p.interrupted.at != null ? clock(p.interrupted.at) : 'before the restart'}`, `agent ${p.state} since the restart`],
      },
      subject: paneSubject(p),
      since: p.interrupted.at ?? snap.bootAt,
      actions: [
        { id: `continue-interrupted:${p.paneId}`, kind: 'continue-interrupted', label: 'Continue', mutates: true, params: { paneId: p.paneId } },
        openPane(p),
      ],
      aggregate: true,
    }))
  }
  const latestOpen = latestOpenHandoffByRecipient(snap)
  for (const [paneId, i] of latestOpen) {
    if (i.kind === 'delegation' || i.kind === 'review') continue // durable coordinator item survives restart
    if (i.at >= snap.bootAt || now - i.at > T.handoffHorizonMs) continue
    const pane = snap.panes.find((p) => p.paneId === paneId)!
    if (pane.lastAgentOutputAt > snap.bootAt || (pane.transcript?.mtime ?? 0) > snap.bootAt) continue
    // Only a turn the transcript shows still open was cut off. A finished turn,
    // an unread transcript, or a closed recipient is not reported.
    if (pane.transcript?.turnEnded !== false) continue
    out.push(draft('restart-fallout', 'interrupted-handoff', i.id, {
      severity: 'amber',
      title: `${i.kind} to ${i.target.title} was cut off by the restart at ${bootLabel}`,
      detail: 'The recipient was mid-turn when Workspace restarted and has done nothing since. No verdict or reply arrived (D23).',
      evidence: [`${i.kind} from ${i.sourceTitle} at ${clock(i.at)}`, `recipient state ${pane.state}; transcript turn still open${pane.transcript?.lastAt ? ` since ${clock(pane.transcript.lastAt)}` : ''}`],
      subject: { interactionId: i.id, paneId: pane.paneId, sessionId: pane.sessionId, tabId: pane.tabId, projectId: pane.projectId, label: i.target.title },
      since: i.at,
      actions: [
        { id: `resend-input:${i.id}`, kind: 'resend-input', label: 'Resend', mutates: true, params: { interactionId: i.id } },
        openPane(pane, 'Jump to recipient'),
      ],
      aggregate: true,
    }))
  }
  return out
}

// ── 7. Notification noise ──────────────────────────────────────────────────

export function notificationNoise(snap: HealthSnapshot): FindingDraft[] {
  const n = snap.notifications
  if (!n || n.windowMs <= 0) return []
  const T = HEALTH_THRESHOLDS
  const out: FindingDraft[] = []
  const perHour = n.alerts / (n.windowMs / HOUR)
  const settings: HealthAction = { id: 'open-settings', kind: 'open-settings', label: 'Notification settings', mutates: false }
  if (perHour > T.alertsPerHour) {
    out.push(draft('notification-noise', 'alert-rate', 'app', {
      severity: 'amber',
      title: `${Math.round(perHour)} alerts per hour`,
      detail: 'At this rate alerts stop being read, and the one that matters is missed.',
      evidence: [`${n.alerts} alerts in the last ${formatDuration(n.windowMs)}`],
      subject: { label: 'Notifications' }, since: snap.now, actions: [settings],
    }))
  }
  if (n.agentAlerts >= T.unknownRecipientMin && n.unknownRecipient / n.agentAlerts > T.unknownRecipientShare) {
    out.push(draft('notification-noise', 'unknown-recipient', 'app', {
      severity: 'amber',
      title: `${Math.round((100 * n.unknownRecipient) / n.agentAlerts)}% of agent alerts have no known recipient`,
      detail: 'Alerts whose responder is unknown reach the human by default, whether or not a lead owns them.',
      evidence: [`${n.unknownRecipient} of ${n.agentAlerts} agent alerts in the last ${formatDuration(n.windowMs)} routed to recipient: unknown`],
      subject: { label: 'Notifications' }, since: snap.now, actions: [settings],
    }))
  }
  return out
}

/** Disk free below 20 GB warns (5 GB: red); dead sessions' scratch above 512 MB is offered for one-click cleanup. */
export const SCRATCH_THRESHOLDS = { warnFreeBytes: 20 * 1024 ** 3, redFreeBytes: 5 * 1024 ** 3, reportMinBytes: 512 * 1024 ** 2, copiesFreeBytes: 30 * 1024 ** 3 } as const

/** 311: how many copies the low-disk line names (and its one-click clean offers). */
export const LOW_DISK_COPIES_SHOWN = 5

const gb = (n: number) => `${n >= 10 * 1024 ** 3 ? Math.round(n / 1024 ** 3) : Math.round((n / 1024 ** 3) * 10) / 10} GB`

/** The one storage line (scratch-gc s2, brief item 3): "storage: N GB reclaimable · last GC 11:00 freed 9.2 GB". */
export function storageLine(s: HealthScratch): string {
  const hhmm = (t: number) => new Date(t).toTimeString().slice(0, 5)
  const parts = [`storage: ${gb(s.reclaimableBytes)} reclaimable`]
  if (s.lastRun) parts.push(`last GC ${hhmm(s.lastRun.at)} freed ${gb(s.lastRun.freedBytes)}`)
  else parts.push(s.autoEnabled === false ? 'first GC waits for your confirm' : 'no GC yet')
  if (s.trashBytes) parts.push(`${gb(s.trashBytes)} in the undo window`)

  return parts.join(' · ')
}

export function scratchDisk(snap: HealthSnapshot): FindingDraft[] {
  const out: FindingDraft[] = (snap.workVolumes ?? []).filter((v) => v.issue || v.freeBytes === null || v.freeBytes < 10e9).map((v) => draft('scratch-disk', 'work-volume', v.path, {
    severity: 'amber', title: v.path + ': ' + (v.issue ?? (v.freeBytes === null ? 'free space unknown' : gb(v.freeBytes) + ' free')),
    detail: 'Reconnect the drive or free space on this volume before starting new work. Existing projects and pane paths are kept.',
    evidence: [v.path, v.freeBytes === null ? 'No disk reading' : String(v.freeBytes) + ' bytes free'], subject: { label: v.path }, since: snap.now, actions: [],
  }))
  const s = snap.scratch
  const keeper = snap.diskKeeper
  const keeperLow = keeper && keeper.freeBytes < KEEPER_CRITICAL
  if (keeperLow) {
    const largest = Object.entries(s?.dailyDisk?.classes ?? {}).filter((e): e is [string, number] => e[1] !== null && e[1] > 0)
      .sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, bytes]) => `${name} ${(bytes / GIB).toFixed(1)} GB`).join(', ')
    const title = `Disk low: ${(keeper.freeBytes / GIB).toFixed(1)} GB free; thinned ${(keeper.thinnedBytes / GIB).toFixed(1)} GB${largest ? `; biggest: ${largest}` : ''}`
    const detail = 'New heavy jobs wait below 15 GB. Workspace thins local snapshots at most once every 10 minutes, then rescues eligible registered copies. Deleted files may still be held by snapshots; only a rise in free space counts as freed. Docker, simulators, session temp and your files are left alone.'
    const evidence = [`Free space checked ${new Date(keeper.at).toISOString()}`, ...(s?.dailyDisk ? [`Largest categories estimated by daily census ${s.dailyDisk.day}; shared APFS blocks can overlap.`] : []), ...keeper.errors]
    out.push(draft('scratch-disk', 'disk-keeper-low', 'app', {
      severity: 'red', title, detail, evidence, plain: { detail, evidence },
      subject: { label: 'Disk' }, since: keeper.at, actions: [],
    }))
  }
  if (!s) return out
  for (const p of s.dailyDisk?.projects ?? []) {
    if (!p.exceeded || p.bytes === null) continue
    const lead = snap.coordinationLanes?.filter(l => l.project === p.id && l.lead).sort((a, b) => b.createdAt - a.createdAt)[0]?.lead
    out.push(draft('scratch-disk', 'project-disk-budget', p.id, {
      severity: 'amber', title: `${p.name}: ${(p.bytes / 1e9).toFixed(1)} GB of ${(p.budgetBytes / 1e9).toFixed(1)} GB disk budget`,
      detail: 'Worker trees, registered scratch and session temp exceed this project’s disk budget. The project lead should close finished work and review rescued cleanup. APFS shared blocks are counted in these estimates.',
      evidence: [`worker trees: ${p.workerTrees} bytes`, `registered scratch: ${p.scratch} bytes`, `session temp: ${p.sessionTemp} bytes`, `measured ${s.dailyDisk!.day}; budget: .hormesis/disk-budget.json`],
      subject: { projectId: p.id, paneId: lead?.paneId, label: lead?.name ?? p.name }, since: s.dailyDisk!.at, actions: [],
    }))
  }
  const line = storageLine(s)
  const gc: HealthAction = { id: 'scratch-gc', kind: 'scratch-gc', label: s.autoEnabled === false ? `Confirm the first GC (${(s.deletableBytes / 1e9).toFixed(2)} GB)` : `Run GC now (${gb(s.deletableBytes)})`, mutates: true, humanOnly: true }
  const actions = s.deletableBytes > 0 && !s.incomplete ? [gc] : []
  const yourCall = s.reportBytes ? `${gb(s.reportBytes)} needs your call (${s.foreign ? `${s.foreign} foreign session${s.foreign === 1 ? '' : 's'}` : ''}${s.foreign && s.unregistered ? ', ' : ''}${s.unregistered ? `${s.unregistered} unregistered hw dir${s.unregistered === 1 ? '' : 's'}` : ''}).` : ''
  const pressure = s.pressure ?? (s.freeBytes !== null && s.freeBytes < SCRATCH_THRESHOLDS.warnFreeBytes ? 'gc' : 'ok')
  if (!keeperLow && pressure !== 'ok' && s.freeBytes !== null) {
    out.push(draft('scratch-disk', 'disk-low', 'app', {
      severity: pressure === 'pause' ? 'red' : 'amber',
      title: pressure === 'pause' ? `${gb(s.freeBytes)} free on disk — new lanes and harnesses paused` : `${gb(s.freeBytes)} free on disk — GC runs now`,
      detail: `${line}. ${s.autoEnabled === false ? 'Automatic GC waits for your first confirm.' : 'Policy GC runs every 15 min while under pressure.'} ${yourCall}`.trim(),
      evidence: [`${gb(s.freeBytes)} free of ${s.totalBytes !== null ? gb(s.totalBytes) : '?'}`, line, ...(pressure === 'pause' ? ['below 10 GB: workspace.lanes.create is refused (disk-pressure) and harness spawns wait'] : []), ...(s.incomplete ? ['scan incomplete: processes or open files could not be read, nothing is deletable'] : []), ...(s.unchecked ? [`${s.unchecked} entr${s.unchecked === 1 ? 'y' : 'ies'} kept: open files could not be checked`] : [])],
      subject: { label: 'Disk' }, since: snap.now, actions,
    }))
  } else if (s.autoEnabled === false && s.deletableBytes >= SCRATCH_THRESHOLDS.reportMinBytes) {
    out.push(draft('scratch-disk', 'first-gc-confirm', 'app', {
      severity: 'amber',
      title: `${(s.deletableBytes / 1e9).toFixed(2)} GB of scratch is past its retention — confirm the first GC`,
      detail: `${line}. Candidate sizes are decimal GB; rescue archives and shared disk blocks affect actual savings. After you confirm, hourly cleanup rescues closed-lane copies, old known review copies and ended session temp before removal. Unpushed commits are kept as git bundles, uncommitted work as patches and files, with a SHA-256 receipt. Running sessions and open files are kept. Expired caches and verified test artifacts also go. Release trees, unknown copies and foreign sessions stay listed for your review. Transcripts have a separate setting. Turn automatic cleanup off in Settings → Storage. ${yourCall}`.trim(),
      evidence: [line, ...(s.freeBytes !== null ? [`${gb(s.freeBytes)} free`] : [])],
      subject: { label: 'Storage' }, since: s.scannedAt, actions,
    }))
  } else if (s.deletableBytes >= SCRATCH_THRESHOLDS.reportMinBytes || (s.reportBytes ?? 0) >= SCRATCH_THRESHOLDS.reportMinBytes) {
    // Findings are amber/red only: the storage line itself lives on the snapshot (`line`); a finding appears when something is actionable.
    out.push(draft('scratch-disk', 'storage', 'app', {
      severity: 'amber',
      title: line,
      detail: `${s.deletableBytes ? `${gb(s.deletableBytes)} goes at the next hourly pass.` : 'Nothing past its retention.'} ${yourCall}`.trim(),
      evidence: [...(s.freeBytes !== null ? [`${gb(s.freeBytes)} free`] : []), ...(s.lastRun ? [`last run deleted ${s.lastRun.deleted} entr${s.lastRun.deleted === 1 ? 'y' : 'ies'}`] : [])],
      subject: { label: 'Storage' }, since: s.scannedAt, actions,
    }))
  }
  // 311 (founder, 3 Oct: "we keep running out of disk"): below 30 GB free, name the biggest registered lane copies and offer
  // one click to clean them — a dry run first (what goes, what is archived), then archive-then-delete on the confirm.
  const copies = (s.copies ?? []).slice(0, LOW_DISK_COPIES_SHOWN)
  if (s.freeBytes !== null && s.freeBytes < SCRATCH_THRESHOLDS.copiesFreeBytes && copies.length) {
    const cleanable = copies.filter((c) => c.cleanable)
    const held = copies.reduce((n, c) => n + c.bytes, 0)
    out.push(draft('scratch-disk', 'low-disk-copies', 'app', {
      severity: pressure === 'pause' ? 'red' : 'amber',
      title: `${gb(s.freeBytes)} free — the ${copies.length} biggest lane cop${copies.length === 1 ? 'y holds' : 'ies hold'} ${gb(held)}`,
      detail: `Registered lane copies go on their own once their pane is closed: at once on a closed lane, otherwise after 24 h untouched. A sleeping or archived pane keeps its copy. These are the biggest now. Clean archives every file git does not already hold into userData/scratch-gc/archive, checks the archive, then deletes the copy. A copy with a file open, a running owner, an existing pane or a release tree is skipped. Sizes count shared clone blocks, so the disk gains less than their sum.`,
      evidence: copies.map((c) => `${gb(c.bytes)} ${c.path} — ${c.ownerName ?? 'owner unknown'} · ${c.cleanable ? c.reason : `kept: ${c.reason}`}`),
      subject: { label: 'Disk' }, since: snap.now,
      actions: cleanable.length ? [{ id: 'scratch-clean-copies', kind: 'scratch-clean-copies', label: `Clean ${cleanable.length} cop${cleanable.length === 1 ? 'y' : 'ies'} (${gb(cleanable.reduce((n, c) => n + c.bytes, 0))})`, mutates: true, humanOnly: true, params: { paths: cleanable.map((c) => c.path) } }] : [],
    }))
  }
  // 231, founder rule "make sure we don't lose any work": what may hold unique work is never reaped by a pass —
  // it is LISTED. Under disk pressure that list is a Needs-you item (red), otherwise an amber Health line.
  const review = (s.preview ?? []).filter((e) => e.needsConfirm)
  if ((s.reportBytes ?? 0) >= SCRATCH_THRESHOLDS.reportMinBytes) {
    out.push(draft('scratch-disk', 'cleanup-review', 'app', {
      severity: pressure !== 'ok' ? 'red' : 'amber',
      title: `Cleanup: ${gb(s.reportBytes!)} can be freed — review`,
      detail: `Nothing on this list is deleted without you: lane copies, clones, worktrees, agents' scratchpads, anything holding a git repository, test output with more than known artifacts, dist-packs, DMGs, edit snapshots — each line says what it holds (uncommitted changes, commits on no remote, files not in its base, its size). Status bar → Host → Free space lists them; confirming a path deletes only that path. ${yourCall}`.trim(),
      evidence: [...review.slice(-5).reverse().map((e) => `${gb(e.bytes)} ${e.path} — ${e.reason}`), ...(review.length > 5 ? [`…and ${review.length - 5} more`] : [])],
      subject: { label: 'Storage' }, since: s.scannedAt, actions: [],
    }))
  }
  return out
}

/** The host governor's verdict as a finding: red = the Needs-you item naming the top offenders. */
export function memoryBrake(snap: HealthSnapshot): FindingDraft[] {
  if (!snap.host?.memoryBrake) return []
  const asleep = snap.panes.filter(p => p.suspended && (p.kind === 'claude' || p.kind === 'codex' || p.kind === 'antigravity')).length
  const title = `Memory full: new heavy jobs wait, ${asleep} idle agents asleep`
  const detail = 'Background wakes wait too. Idle agents sleep gradually; protected panes stay awake. New heavy jobs can start again when swap falls below 75% or memory pressure is normal.'
  return [draft('host-load', 'memory-brake', 'host', {
    severity: 'amber', title, detail, plain: { title, detail, evidence: [] },
    evidence: [], subject: { label: 'Host' }, actions: [], since: snap.host.sample?.at ?? snap.now,
  })]
}

export function hostLoad(snap: HealthSnapshot): FindingDraft[] {
  const h = snap.host
  if (!h?.sample || h.level === 'green') return []
  const s = h.sample
  const counts = `chromium ${s.counts.chromium} · vitest ${s.counts.vitest} · tsc ${s.counts.tsc} · VM ${s.counts.vm} · node ${s.counts.node} · agents ${s.counts.agent}`
  // 381 r2: the level is sticky (red needs HOST_CLEAR_SAMPLES samples under the line to clear), so the sample in hand
  // can be healthy and carry no reason. That state has its own wording; a missing reason is never interpolated.
  const why = s.reasons[0]
  return [draft('host-load', h.level === 'red' ? 'overloaded' : 'busy', 'host', {
    severity: h.level,
    title: !why ? 'Host recovering: the last sample is under the limits' : h.level === 'red' ? `Host overloaded: ${why}` : `Host busy: ${why}`,
    detail: h.level === 'red'
      ? `New harness and test spawns through the API are refused until amber${h.refused ? ` (${h.refused} refused so far)` : ''}. Stop or pause the top offenders below; the VM and idle Chromium harnesses first.`
      : 'Under the red line, but headroom is thin: avoid starting another harness or a full test run.',
    evidence: [...s.reasons, counts, ...s.top.map(describeOffender), ...(s.errors.length ? [`reads failed: ${s.errors.join('; ')}`] : [])],
    plain: {
      title: !why ? 'This Mac is recovering from overload' : h.level === 'red' ? `This Mac is overloaded: ${why}` : `This Mac is busy: ${why}`,
      detail: !why
        ? 'The last reading is back to normal. Workspace holds back new test and build commands that agents ask it to start until the next reading, about half a minute away, confirms it. Then this line goes away; there is nothing to do.'
        : h.level === 'red'
        ? 'While this lasts, Workspace holds back new test and build commands that agents ask it to start, so the machine can recover. The busiest programs are listed under Evidence: stop or pause what you do not need.'
        : 'Still usable, but there is little room left. Workspace holds back new test and build commands that agents ask it to start until this clears.',
      evidence: [...s.reasons, ...s.top.map((p) => `${programName(p.comm)} · ${p.cpu.toFixed(0)}% CPU · ${Math.round(p.rss / 1024 ** 2)} MB · ${offenderWhere(p)}`)],
    },
    subject: { label: 'Host' }, since: h.redSince ?? s.at,
    // One button per owning pane (two Chromium helpers under one agent are one pane).
    actions: [...new Map(s.top.filter((p) => p.owner).map((p) => [p.owner!.paneId, p.owner!])).values()].slice(0, 3).map((o) => openPane({ paneId: o.paneId, tabId: o.tabId }, `Open “${o.title}”`)),
  })]
}

/** 678: how long runs must have waited behind a held admission before Health says so (two governor samples: not a blip). */
export const HEAVY_HELD_AFTER_MS = 60_000

/**
 * 678 (founder, 21 Nov: "Why the heck is it still waiting for a new slot?"): heavy runs queued behind a held admission
 * had no line anywhere he looks (a queue nobody can see, GUIDELINES §32.6). Amber, read-only: how many wait and since
 * when, what drives it in plain words (`shared/heavy-hold-cause.ts`), and what clears it. The memory brake has its own
 * line (`memoryBrake`); this one stays silent then, so the same wait is not said twice.
 */
export function heavyHeld(snap: HealthSnapshot): FindingDraft[] {
  const h = snap.heavyHeld
  if (!h || !h.queued || snap.host?.memoryBrake || snap.now - h.since < HEAVY_HELD_AFTER_MS) return []
  const min = Math.round((snap.now - h.since) / 60_000)
  const title = `${h.queued} heavy run${h.queued === 1 ? ' has' : 's have'} waited ${min} min to start`
  // r1 (review): the memory cause only explains memory signals; anything else holding (a stale governor, the recovery
  // window, the disk floor) is named in its own words, so the detail never diagnoses memory for another signal.
  const other = h.cause ? h.other ?? [] : h.holding
  const sentence = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? '' : '.'}`
  const detail = `${[...(h.cause ? [h.cause.text] : []), ...other.map(sentence)].join(' ')} The queued runs start by themselves when this eases; nothing is stopped or lost.`
  const evidence = [...h.holding, ...(h.cause?.evidence ?? [])]
  return [draft('host-load', 'heavy-held', 'host', {
    severity: 'amber', title, detail, plain: { title, detail, evidence },
    evidence, subject: { label: 'Heavy queue' }, actions: [], since: h.since,
  })]
}

/** 546: heavy jobs running without a slot, busy (>= 25 % CPU) for two minutes in a row. Read-only: it names them, never stops one. Founder wording only (no `plain`). */
export function untrackedHeavy(snap: HealthSnapshot): FindingDraft[] {
  const rows = (snap.untracked ?? []).filter((r) => r.busySec >= UNTRACKED_HEALTH_AFTER_SEC)
  if (!rows.length) return []
  const owned = [...new Map(rows.filter((r) => r.owner).map((r) => [r.owner!.paneId, r.owner!])).values()]
  return [draft('host-load', 'untracked-heavy', 'host', {
    severity: 'amber',
    title: describeUntracked(rows),
    detail: 'These started without asking the heavy slot, so the queue cannot count them and the machine is slower for everyone. Nothing is stopped for you: ask the owning agent to wait for a slot, or quit the app yourself.',
    evidence: rows.map((r) => `${r.kind} · pid ${r.pid} · ${r.cpu.toFixed(0)}% CPU · ${r.rssMb} MB · ${Math.round(r.ageSec / 60)} min · ${r.owner ? `${r.owner.project ? `${r.owner.project}, ` : ''}pane “${r.owner.title}”` : 'outside any pane'}`),
    subject: { label: 'Untracked' }, since: snap.now - Math.max(...rows.map((r) => r.busySec)) * 1000,
    actions: owned.slice(0, 3).map((o) => openPane({ paneId: o.paneId, tabId: o.tabId }, `Open “${o.title}”`)),
  })]
}

/** Per-account headroom (capacity awareness, docs/PLAN-CAPACITY.md): an account under 10 % of its
 *  week is amber, at 0 % red — with what runs on it and where new agents go instead. Unknown quota is
 *  never a finding (it is not a "0 %"). */
export const HEADROOM_THRESHOLDS = { amberBelowPercent: 10 } as const

export function accountHeadroom(snap: HealthSnapshot): FindingDraft[] {
  const out: FindingDraft[] = []
  // R5c: the fleet's burn exhausts every account before its reset — a WIP problem, not one account's.
  const p = snap.capacityPressure
  if (p && p.level === 'exhausting') {
    out.push(draft('account-headroom', 'fleet-exhausting', 'fleet', {
      severity: 'red', title: 'Every account hits its wall before it resets at the current burn',
      detail: `${p.reason}. Tighten the WIP limit or add an account; new agents keep starting on the account with the most headroom.`,
      evidence: [p.reason, ...(p.soonestWallAt ? [`first wall in ${formatDuration(Math.max(0, p.soonestWallAt - snap.now))}`] : [])],
      subject: { label: 'Capacity' }, since: snap.now, actions: [],
    }))
  }
  for (const a of snap.accounts ?? []) {
    if (a.weekLeftPercent === null || a.weekLeftPercent >= HEADROOM_THRESHOLDS.amberBelowPercent) continue
    const red = a.weekLeftPercent === 0
    const reset = a.resetsAt ? `resets ${formatDuration(Math.max(0, a.resetsAt - snap.now))} from now` : 'reset time unknown'
    const elsewhere = (snap.accounts ?? []).filter((o) => o.id !== a.id && o.weekLeftPercent !== null && o.weekLeftPercent >= HEADROOM_THRESHOLDS.amberBelowPercent)
    out.push(draft('account-headroom', red ? 'exhausted' : 'low', a.id, {
      severity: red ? 'red' : 'amber',
      title: red ? `${a.label} is out of its week: ${a.agents} agent${a.agents === 1 ? '' : 's'} on it will stall` : `${a.label} has ${a.weekLeftPercent} % of its week left`,
      detail: `${a.agents} agent${a.agents === 1 ? '' : 's'} on it; ${reset}.${a.newAgentsHere ? ' New agents still start here — pick another default or let headroom routing choose.' : ''}${elsewhere.length ? ` With headroom: ${elsewhere.map((o) => `${o.label} ${o.weekLeftPercent} %`).join(', ')}.` : ' No other account has headroom.'}`,
      evidence: [`${a.weekLeftPercent} % of the week left${a.stale ? ' (old reading)' : ''}`, reset, ...elsewhere.map((o) => `${o.label}: ${o.weekLeftPercent} % left`)],
      subject: { label: a.label }, since: snap.now, actions: [],
    }))
  }
  return out
}

/** 576: one line per account past its Fable threshold: amber at 40 % of the week, red at the 50 % share, where Fable costs
 *  usage credits or needs another model. Unknown is no finding; an estimate says it is one. */
export function fableShareFindings(snap: HealthSnapshot): FindingDraft[] {
  return (snap.accounts ?? []).flatMap((a) => {
    const level = fableShareLevel(a.fable)
    if (level === 'normal') return []
    const red = level === 'red'
    const reset = a.fable!.resetsAt ? `resets ${formatDuration(Math.max(0, a.fable!.resetsAt - snap.now))} from now` : a.resetsAt ? `week resets ${formatDuration(Math.max(0, a.resetsAt - snap.now))} from now` : 'reset time unknown'
    return [draft('account-headroom', red ? 'fable-over-cap' : 'fable-near-cap', a.id, {
      severity: red ? 'red' : 'amber',
      title: red ? `${a.label} is at its Fable limit: Fable now costs usage credits or needs another model` : `${a.label} has used ${fablePercentText(a.fable)} of its week on Fable (limit ${FABLE_CAP_PERCENT} %)`,
      detail: `${a.agents} agent${a.agents === 1 ? '' : 's'} on it; ${reset}.`,
      evidence: [fableShareDetail(a.fable)!, reset],
      subject: { label: a.label }, since: snap.now, actions: [],
    })]
  })
}

/** Capacity levels (PLAN-CAPACITY-ALERTS): one line per account above `normal` — what the harness does, who is over cap on it.
 *  Per-agent facts are evidence here and rows in the capacity table, never separate findings. Red only at the wall. */
/** Map widgets: a bound script source that fails, is stale, is invalid or waits for approval (one finding each). */
export function widgetSources(snap: HealthSnapshot): FindingDraft[] {
  const TITLE = { failing: 'is failing', stale: 'went stale', 'awaiting-approval': 'waits for your approval', rejected: 'was rejected', answered: 'was answered in text, not approved', invalid: 'has an invalid manifest' } as const
  return (snap.widgets ?? []).map((w) => draft('widget-sources', w.problem, 'app', {
    severity: 'amber',
    title: `Widget source ${w.name} ${TITLE[w.problem]}`,
    detail: `${w.detail}. The source is .hormesis/widgets/${w.name}.json in its project; its widgets keep their last value${w.problem === 'awaiting-approval' ? '; the approval card is in Needs you' : ''}.`,
    evidence: [`project ${w.projectId}`, `run log: userData/widgets/runs.jsonl`],
    subject: { label: `Widget ${w.name}`, projectId: w.projectId }, since: snap.now, actions: [],
  }))
}

export function contextCaps(snap: HealthSnapshot): FindingDraft[] {
  const c = snap.context
  if (!c) return []
  const k = (n: number) => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${Math.round(n / 1_000)}k` : String(n)
  const WHEN: Record<HealthContext['proposals'][number]['when'], string> = {
    now: 'at a boundary now', 'at-boundary': 'after its current lane', 'wait-idle': 'once idle 10 min with no open work', 'blocked-mid-work': 'after its open work is done (never mid-turn)',
  }
  // 191: a level never rotates by itself — rotation needs Rotate live or the human's OK on the card.
  const rotation = c.rotate ? 'over-threshold agents rotate at their next boundary (Rotate live is on)' : 'over-threshold agents are proposed on one card; nothing rotates without your OK'
  const ACTION: Record<HealthContext['accounts'][number]['level'], string> = {
    normal: '', watch: `thresholds drop to the watch share of each window; ${rotation}; new agents go to the account with headroom`,
    tight: `no new lane starts on it, running lanes finish; idle agents move to accounts with headroom; ${rotation}`,
    wall: "new turns paused except the lead's and the running lanes'; one card asks: let the running lanes finish (default in 30 min) or pause now",
  }
  return c.accounts.filter((a) => a.level !== 'normal').map((a) => {
    const mine = c.proposals.filter((p) => p.account === a.id)
    const over = mine.map((p) => `${p.name}: ${p.level}, ${p.action === 'compact' ? 'compaction' : 'hand-off'} ${p.deferred ? 'deferred once' : WHEN[p.when]}${p.emergency ? ', would exhaust the account' : ''}`)
    // 450: a wall nobody is on is state, not an alarm (red toasts the founder's build every hour): amber, and no card is claimed.
    if (a.level === 'wall' && a.nothingToDecide) return draft('context-caps', a.level, a.id, {
      severity: 'amber',
      title: `Capacity: ${a.label} wall — nothing runs on it`,
      detail: `${a.why}. No agent or lane uses it, so there is nothing to decide; an agent that lands on it waits for the reset.`,
      evidence: [`${a.level} since ${new Date(a.since).toLocaleTimeString()}`],
      subject: { label: a.label }, since: a.since, actions: [],
    })
    // 525: a tight account the fleet covers has no WIP hold; its line says so and names the account with room.
    const action = a.level === 'tight' && !a.laneHold ? `New lanes still start: ${a.laneCover ?? 'another account'} has room until this account resets; running lanes finish; idle agents move to accounts with headroom; ${rotation}` : ACTION[a.level]
    return draft('context-caps', a.level, a.id, {
      severity: a.level === 'wall' ? 'red' : 'amber',
      title: `Capacity: ${a.label} ${a.level} — ${a.laneHold ? 'WIP held, ' : ''}${a.rotated} rotated${a.paused ? ', new turns paused' : ''}${a.cardId ? a.decision ? ` · ${a.decision === 'pause' ? 'paused now' : 'running lanes finish'}` : ' · card open' : ''}`,
      detail: `${a.why}. ${action}. ${mine.length} agent${mine.length === 1 ? '' : 's'} over threshold on it.`,
      evidence: [`${a.level} since ${new Date(a.since).toLocaleTimeString()}`, ...over, ...c.top.filter((t) => mine.some((p) => p.paneId === t.paneId)).map((t) => `${t.name}: ${k(t.contextPerTurn)}/turn${t.contextWindow ? ` of ${k(t.contextWindow)}` : ''}${t.tokensPerHour !== null ? `, ${k(t.tokensPerHour)}/h` : ''}`), `${c.rotationsToday} rotated today`],
      subject: { label: a.label }, since: a.since,
      actions: mine.filter((p) => p.tabId).slice(0, 3).map((p) => openPane({ paneId: p.paneId, tabId: p.tabId! }, `Open “${p.name}”`)),
    })
  })
}

/** Idle agents past the retire window are reported, with who is kept and why; the pass itself is opt-in (retire.enabled, default off). */
export const RETIRE_THRESHOLDS = { reportMin: 3 } as const

const KEEP_WORDS: Record<string, string> = {
  'recently-active': 'active', 'needs-you': 'need you', 'human-draft': 'have a draft', 'parked-message': 'have a parked message',
  'open-lane': 'own an open lane', 'open-delegation': 'have an open delegation', 'open-graph-node': 'hold a graph node', lead: 'lead',
  'monitor-or-loop': 'monitor', 'perma-agent': 'are permanent', pinned: 'are pinned', 'scheduled-graph-node': 'wait on a schedule',
  'evidence-missing': 'have no evidence yet', caller: 'called', disabled: 'disabled',
}

export function autoRetire(snap: HealthSnapshot): FindingDraft[] {
  const r = snap.retire
  if (!r) return []
  if (r.wouldRetire < RETIRE_THRESHOLDS.reportMin && r.retiredToday === 0) return []
  const kept = Object.entries(r.keepCounts).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([code, n]) => `${n} ${KEEP_WORDS[code] ?? code}`).join(', ')
  const who = r.names.length ? `${r.names.join(', ')}${r.wouldRetire > r.names.length ? `, +${r.wouldRetire - r.names.length}` : ''}` : 'nobody'
  const preview: HealthAction = { id: 'retire-preview', kind: 'retire-preview', label: 'Show who would retire and why the rest stay', mutates: false }
  const enable: HealthAction = { id: 'retire-enable', kind: 'retire-enable', label: `Enable auto-retire (every 5 min, idle ${formatDuration(r.idleMin * 60_000)})`, mutates: true, humanOnly: true }
  const now: HealthAction = { id: 'retire-now', kind: 'retire-now', label: `Retire ${r.wouldRetire} now`, mutates: true, humanOnly: true }
  const actions = [preview, ...(r.enabled ? [] : [enable]), ...(r.wouldRetire > 0 ? [now] : [])]
  return [draft('auto-retire', r.enabled ? 'retire-pending' : 'retire-off', 'app', {
    severity: 'amber',
    title: r.enabled
      ? `${r.retiredToday} retired today, ${r.wouldRetire} pending`
      : `${r.wouldRetire} idle agent${r.wouldRetire === 1 ? '' : 's'} would retire · auto-retire is off`,
    detail: `${r.wouldRetire} idle past ${formatDuration(r.idleMin * 60_000)} with nothing open: ${who}. ${r.kept} kept${kept ? ` (${kept})` : ''}${r.unknown ? `; ${r.unknown} with unknown idle stay` : ''}. A retired agent's record (lanes, files, last words) stays in the Retired row; Resume brings it back.`,
    evidence: [`${r.wouldRetire} would retire, ${r.kept} kept, ${r.unknown} unknown at ${new Date(r.at).toLocaleTimeString()}`, `${r.retiredToday} retired today`, `retire.enabled = ${r.enabled}`],
    subject: { label: 'Retire' }, since: r.at, actions,
  })]
}

/** 329: the saved map layout is refused by storage (or saved without its geometry): edits live in memory only. */
export function mapLayout(snap: HealthSnapshot): FindingDraft[] {
  const m = snap.mapLayout
  if (!m) return []
  const kb = m.bytes ? `${Math.round(m.bytes / 1024)} KB` : 'unknown size'
  return [draft('map-layout', m.geometryDropped ? 'geometry-dropped' : 'save-refused', 'app', {
    severity: m.geometryDropped ? 'amber' : 'red',
    title: m.geometryDropped ? 'Map layout saved without its geometry — the map re-settles at restart' : 'Map layout is not being saved — edits are lost at restart',
    detail: m.geometryDropped
      ? `Card and container positions are saved, but the drawn geometry did not fit (${kb}). The next launch settles the map again from the saved positions.`
      : `The app's storage refused the Home layout (${m.error ?? 'unknown error'}, ${kb}). Moves, resizes and arranges work for this session but are lost at restart. The map retries the save on its own; this clears when one lands.`,
    evidence: [`${m.attempts} attempt${m.attempts === 1 ? '' : 's'} since ${clock(m.since)}`, ...(m.error ? [m.error] : []), 'storage key hw.home.layout.v1'],
    subject: { label: 'Map layout' }, since: m.since, actions: [],
  })]
}

/**
 * 411: no Node.js, so Workspace's hooks and tools were not written into the user's Claude setup. Agents still run and
 * the map still draws them from their output, which is why this is red: nothing else on screen shows that "needs
 * you", permission cards and the tools are off. Public wording included: this is a new user's first-run problem.
 */
export function nodeMissing(snap: HealthSnapshot): FindingDraft[] {
  const since = snap.nodeMissingSince
  if (since === null || since === undefined) return []
  const detail = `${NODE_MISSING_NOTICE} Until then agents still run in their panes, but Workspace cannot tell when one needs you or asks for permission, and agents cannot use Workspace tools.`
  const evidence = ['No Node.js was found in the usual install folders or on your PATH.', 'Nothing was added to your Claude or Codex settings that would need it.']
  return [draft('handoff', 'node-missing', 'app', {
    severity: 'red',
    title: NODE_MISSING_TITLE,
    detail,
    evidence,
    subject: { label: 'Node.js' }, since,
    actions: [{ id: 'reevaluate:node-runtime', kind: 'reevaluate', label: 'Check again', mutates: false, params: { what: 'node-runtime' } }],
    plain: { detail, evidence },
  })]
}

/** An ad-hoc build is one amber line: macOS keys permissions to the code identity, and an ad-hoc identity changes every build. */
export function codeSigning(snap: HealthSnapshot): FindingDraft[] {
  const s = snap.signing
  if (!s || s.error || s.signed) return []
  return [draft('code-signing', 'unsigned', 'app', {
    severity: 'amber',
    title: 'Unsigned build — permissions re-ask after install',
    detail: `This build is ad-hoc signed (identifier ${s.identifier ?? 'unknown'}, no Team ID), so macOS ties Screen Recording, Accessibility and file access to this exact binary; the next install asks for them again. A founder build signed with the Developer ID identity keeps them across installs.`,
    evidence: [`identifier ${s.identifier ?? 'unknown'}`, 'signature ad-hoc, TeamIdentifier not set', `hardened runtime ${s.hardenedRuntime ? 'on' : 'off'}`, `checked ${new Date(s.checkedAt).toLocaleTimeString()}`],
    subject: { label: 'App' }, since: s.checkedAt, actions: [],
  })]
}

/** 529 r3 (lead ruling): new link work is refused because the restriction store is full; only the human can clear it. */
export function linkTaintFullHealth(snap: HealthSnapshot): FindingDraft[] {
  const f = snap.linkTaintFull
  if (!f) return []
  return [draft('blocked-on-human', 'link-taint-full', f.kind, {
    severity: 'red',
    title: 'Messages from the linked Workspace are refused',
    detail: `The link has tracked ${f.panes} agents and ${f.lanes} lanes shaped by messages from another machine, its limit. It never forgets one by itself, so it now refuses new messages, delegations and spawns from that work. Ask the PM; nothing already restricted is lost.`,
    evidence: [`store full: ${f.kind}s`, `panes ${f.panes}`, `lanes ${f.lanes}`],
    plain: { detail: `The link has tracked ${f.panes.toLocaleString('en-US')} agents, so it refuses new work from your other machine. Ask the PM; nothing is lost.`, evidence: [`Tracked agents: ${f.panes}`] },
    subject: { label: 'Workspace link' }, since: f.since, actions: [],
  })]
}

// ── Evaluation ─────────────────────────────────────────────────────────────

export function secretExecHealth(snap: HealthSnapshot): FindingDraft[] {
  return (snap.secretExecRuns ?? []).map(r => draft('secret-exec', r.state, r.runId, {
    severity: r.state === 'running' ? 'amber' : 'red',
    title: r.state === 'running' ? 'Command using secrets is running' : 'Command outcome unknown after connection loss',
    detail: r.state === 'running' ? 'Workspace is tracking this command and will stop its process group on quit.' : r.action ?? 'Do not repeat the command until its effects have been checked.',
    evidence: [`run ${r.runId}`, `pid ${r.pid ?? 'pending'}`, `supervisor ${r.supervisorPid ?? 'pending'}`, `state ${r.state}`],
    plain: {
      detail: r.state === 'running' ? 'A command using a secret is still running. Closing Workspace stops it.' : 'The command outcome could not be confirmed. Check its effects before running it again.',
      evidence: [`Run ${r.runId}`, `Process ${r.pid ?? 'not recorded'}`, `Status ${r.state}`],
    },
    subject: { projectId: r.projectId, paneId: r.paneId, label: 'Secret command' }, since: r.startedAt, actions: [],
  }))
}

export const INVARIANTS: Record<HealthInvariant, (snap: HealthSnapshot) => FindingDraft[]> = {
  'secret-exec': secretExecHealth,
  'terminal-budget': terminalBudget,
  'stuck-state': (snap) => [...stuckStates(snap), ...idleNotSleepingHealth(snap)],
  'blocked-on-human': (snap) => [...blockedOnHuman(snap), ...linkTaintFullHealth(snap)],
  'graph-health': graphHealth,
  handoff: (snap) => [...nodeMissing(snap), ...handoffs(snap), ...leadBoards(snap), ...docsFreshness(snap), ...wakeHooksMissing(snap), ...reroutedNotices(snap), ...subagentDenials(snap)],
  'restart-fallout': restartFallout,
  'notification-noise': notificationNoise,
  'scratch-disk': scratchDisk,
  'host-load': (snap) => [...hostLoad(snap), ...memoryBrake(snap), ...heavyHeld(snap), ...untrackedHeavy(snap)],
  'auto-retire': autoRetire,
  'code-signing': codeSigning,
  'account-headroom': (snap) => [...accountHeadroom(snap), ...fableShareFindings(snap)],
  'context-caps': contextCaps,
  'widget-sources': widgetSources,
  'map-layout': mapLayout,
}

const GROUP_TITLES: Record<string, (n: number) => string> = {
  'starting-too-long': (n) => `${n} panes stuck reading "Starting"`,
  'agent-not-running': (n) => `${n} panes with no agent running`,
  'working-no-output': (n) => `${n} panes "working" with no output`,
  'turn-ended-still-working': (n) => `${n} panes "working" after their turn ended`,
  'pane-not-resumed': (n) => `${n} restored panes whose agent never resumed`,
  'pane-interrupted': (n) => `${n} agents interrupted by the restart`,
  'handoff-not-picked-up': (n) => `${n} delegations or reviews nobody picked up`,
  'wake-hook-missing': (n) => `${n} panes with messages waiting and no wake hook listening`,
  'interrupted-handoff': (n) => `${n} delegations or reviews cut off by the restart`,
  'idle-not-sleeping': (n) => `${n} idle agents that nothing keeps awake are not asleep`,
}

/** 381: the public build's wording for a group; a group is public only when every member is and its code is here. */
const GROUP_PLAIN: Record<string, string> = {
  'starting-too-long': 'Each of these agents started but its status never left "Starting". Some are simply waiting at their prompt; one that never became ready may not receive messages. Open a pane to look.',
  'agent-not-running': 'Each of these panes has no working agent: it exited, never started, or never got a conversation. Open a pane to start its agent again or give it its task.',
  'working-no-output': 'Each of these agents shows as working but has printed nothing for a while. Open a pane to look.',
  'turn-ended-still-working': 'Each of these agents finished its turn, but its pane still shows it as working.',
  'pane-not-resumed': 'Each of these panes came back after the restart, but its agent has not been started again. Opening a pane resumes it.',
  'pane-interrupted': 'The restart cut each of these agents off in the middle of its work. The Interrupted chip in the status bar lists them with Continue and Continue all.',
}

const GROUP_DETAILS: Record<string, string> = {
  'starting-too-long': 'Each agent owns its terminal but its state never left "Starting". Resumed agents idle at their prompt stay there until their next turn (D30); one that never painted may have eaten its brief (D26, D28). Evidence lists each pane.',
  'turn-ended-still-working': 'Each transcript records the end of the turn while the pane keeps emitting output. Coordinators waiting on "idle" will wait forever.',
  'pane-interrupted': 'Each transcript ends mid-turn before the restart and the agent has done nothing since. The Interrupted chip in the status bar lists them with Continue and Continue all.',
  'wake-hook-missing': 'Each agent has messages waiting and no wake hook listening (its wake poll ended, or its resumed session\'s hook never started), so Workspace cannot hand them over until its next turn (nothing is typed on its own). Deliver all waiting shows the panes first; on Confirm, each pane whose composer is empty and has no prompt up gets every waiting message typed as one message and sent, and each pane says what happened.',
}

/** Many panes failing the same way are one problem, not twenty rows. */
export function aggregateDrafts(drafts: FindingDraft[], at: number = HEALTH_THRESHOLDS.aggregateAt): FindingDraft[] {
  const groups = new Map<string, FindingDraft[]>()
  const out: FindingDraft[] = []
  for (const d of drafts) {
    if (!d.aggregate) { out.push(d); continue }
    const key = `${d.invariant}:${d.code}`
    groups.set(key, [...(groups.get(key) ?? []), d])
  }
  for (const [key, group] of groups) {
    if (group.length <= at) { out.push(...group); continue }
    const severity: HealthSeverity = group.some((d) => d.severity === 'red') ? 'red' : 'amber'
    const oldest = group.reduce((a, b) => (b.since < a.since ? b : a))
    out.push({
      id: `${key}:*`,
      invariant: group[0].invariant,
      code: group[0].code,
      severity,
      title: (GROUP_TITLES[group[0].code] ?? ((n: number) => `${n} panes: ${group[0].code}`))(group.length),
      detail: GROUP_DETAILS[group[0].code] ?? group[0].detail,
      evidence: group.slice(0, 25).map((d) => `${d.subject.label ?? d.subject.sessionId}: ${d.evidence[0] ?? ''}`)
        .concat(group.length > 25 ? [`…and ${group.length - 25} more`] : []),
      subject: { label: `${group.length} ${group[0].invariant === 'handoff' || group[0].code === 'interrupted-handoff' ? 'handoffs' : 'panes'}` },
      since: oldest.since,
      members: group.map((d) => d.id),
      ...(GROUP_PLAIN[group[0].code] && group.every((d) => d.plain) ? { plain: {
        detail: GROUP_PLAIN[group[0].code],
        evidence: group.slice(0, 25).map((d) => `${d.subject.label ?? 'pane'}: ${d.plain!.evidence[0] ?? ''}`).concat(group.length > 25 ? [`…and ${group.length - 25} more`] : []),
      } } : {}),
      actions: [
        // 452: one click for every pane of the group (the founder: "any way without going through them manually?").
        ...(group[0].code === 'wake-hook-missing' ? [deliverWaiting(group.flatMap((d) => (d.subject.sessionId ? [d.subject.sessionId] : [])), `Deliver all waiting (${group.length} panes)`)] : []),
        ...group.slice(0, 3).flatMap((d) => d.actions.filter((a) => a.kind === 'open-pane').map((a) => ({ ...a, label: `Jump to ${d.subject.label ?? 'pane'}` }))),
      ],
    })
  }
  return out
}

export function evaluateInvariants(snap: HealthSnapshot, errors: string[] = []): FindingDraft[] {
  const drafts: FindingDraft[] = []
  for (const [name, check] of Object.entries(INVARIANTS)) {
    try {
      drafts.push(...check(snap))
    } catch (err) {
      errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  const seen = new Set<string>()
  return aggregateDrafts(drafts).filter((d) => (seen.has(d.id) ? false : (seen.add(d.id), true)))
}

/**
 * Which panes and runs are worth an expensive look this round. The live source
 * and the probe both honour it, so a 250-pane fleet costs a handful of ps
 * lookups and at most `transcriptCap` bounded tail reads per minute.
 */
export function enrichmentPlan(snap: HealthSnapshot, transcriptCap = 12): { foreground: string[]; transcript: string[]; resumeRuns: string[] } {
  const T = HEALTH_THRESHOLDS
  const foreground: string[] = []
  const transcript: string[] = []
  for (const p of snap.panes) {
    if (p.suspended || p.state === 'working' || p.state === 'blocked' || p.state === 'awaiting') continue
    if (agentAge(p, snap.now) > T.startingMs) foreground.push(p.sessionId)
  }
  const want = (sessionId: string) => { if (transcript.length < transcriptCap && !transcript.includes(sessionId)) transcript.push(sessionId) }
  // Idle panes can be stopped on a provider limit without any hook or queued handoff.
  // Rotate the bounded sweep so panes beyond the cap are not starved.
  const candidates = snap.panes.filter(p => p.conversationId)
  const leaders = candidates.filter(p => /\blead\b/i.test(p.group ?? ''))
  const others = candidates.filter(p => !leaders.includes(p))
  const sweep = (panes: HealthPane[], count: number) => {
    const offset = panes.length ? Math.floor(snap.now / 60_000) * count % panes.length : 0
    for (const p of [...panes.slice(offset), ...panes.slice(0, offset)].slice(0, count)) want(p.sessionId)
  }
  // Reserve half of the live source's 12 fresh reads for existing graph/receipt checks below.
  sweep(leaders, 3)
  sweep(others, 6 - Math.min(3, leaders.length))
  // First: graph nodes whose brief receipt is still in question — their
  // finding cannot be decided without the transcript.
  const nodePane = paneIndex(snap)
  for (const run of snap.runs) {
    if (run.finished || run.interrupted) continue
    for (const node of run.nodes) {
      if (node.state !== 'running' || !node.paneId || !node.briefedAt || node.briefedAt < snap.bootAt || node.undelivered) continue
      const at = Math.max(node.briefedAt, node.resumedAt ?? 0)
      const p = nodePane(node)
      if (p?.conversationId && snap.now - at > T.briefUnconfirmedMs && p.state !== 'working' && (p.lastWorkingAt ?? 0) <= at) want(p.sessionId)
    }
  }
  for (const p of snap.panes) {
    if (!p.conversationId || p.suspended) continue
    if ((p.state === 'starting' || p.state === 'unknown') && agentAge(p, snap.now) > T.startingMs) want(p.sessionId)
  }
  const byPane = new Map(snap.panes.map((p) => [p.paneId, p]))
  for (const [paneId, i] of latestOpenHandoffByRecipient(snap)) {
    if (snap.now - i.at > T.handoffHorizonMs || snap.now - i.at < HANDOFF_GRACE_MS) continue
    const p = byPane.get(paneId)
    if (p?.conversationId) want(p.sessionId)
  }
  for (const p of snap.panes) {
    if (p.state === 'working' && p.conversationId && p.stateSince != null && snap.now - p.stateSince > T.workingQuietMs / 3) want(p.sessionId)
  }
  const resumeRuns = snap.runs
    .filter((r) => !r.finished && !r.interrupted && r.nodes.some((n) => n.state === 'running' && n.briefedAt != null && n.briefedAt < snap.bootAt))
    .map((r) => r.runId)
  return { foreground, transcript, resumeRuns }
}
