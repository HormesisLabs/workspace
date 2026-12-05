/**
 * Workspace Health (founder.140): the report shape shared by main, the
 * renderer's pill + panel, the HTTP API and the MCP tools.
 *
 * A finding is a harness invariant that is currently broken — a terminal leak,
 * a pane stuck `starting`, a graph node that never picked up its brief — with
 * the evidence that shows it, how long it has been true, and the actions that
 * address it. Findings are derived; nothing here is stored as truth.
 */
import type { HostBar } from './host-bar'
import { UNNAMED_PROGRAM } from './host-governor'

export type HealthInvariant =
  | 'secret-exec'
  | 'terminal-budget'
  | 'stuck-state'
  | 'blocked-on-human'
  | 'graph-health'
  | 'handoff'
  | 'restart-fallout'
  | 'notification-noise'
  /** Disk: dead sessions' scratch that could be reclaimed, low free space (docs/PLAN-SCRATCH-GC.md). */
  | 'scratch-disk'
  /** Host governor: load, RAM and disk with the processes eating them (shared/host-governor.ts). */
  | 'host-load'
  /** Auto-retire: idle agents past the retire window, retired today, why the rest stay (docs/PLAN-AUTO-RETIRE.md). */
  | 'auto-retire'
  /** Code signing: an ad-hoc (unsigned) build re-asks macOS permissions after every install (main/services/code-signing.ts). */
  | 'code-signing'
  | 'account-headroom'
  /** Context caps (165, 191): agents over their share of the reported window, with the proposed action and where it waits. */
  | 'context-caps'
  /** Map widgets (172): script sources bound to a widget that fail, went stale, or wait for your approval. */
  | 'widget-sources'
  /** Map layout (329): the saved Home layout is refused by storage, so layout edits won't survive a restart. */
  | 'map-layout'

export const HEALTH_INVARIANTS: readonly HealthInvariant[] = [
  'secret-exec',
  'terminal-budget',
  'stuck-state',
  'blocked-on-human',
  'graph-health',
  'handoff',
  'restart-fallout',
  'notification-noise',
  'scratch-disk',
  'host-load',
  'auto-retire',
  'code-signing',
  'account-headroom',
  'context-caps',
  'widget-sources',
  'map-layout',
]

export type HealthSeverity = 'amber' | 'red'
export type HealthStatus = 'green' | HealthSeverity

export type HealthActionKind =
  /** Jump to the pane (activates its tab). Never types anything. */
  | 'open-pane'
  /** workspace.graph.resume for the run (optionally some nodes). */
  | 'graph-resume'
  /** workspace.graph.recover for an interrupted run. */
  | 'graph-recover'
  /** Agent GC close of idle panes, which releases their terminals. */
  | 'archive-idle'
  /** Re-type an unconfirmed or undelivered queueInput into its target. */
  | 'resend-input'
  /** Ask a pane to repaint and evaluate again (a stale state may settle). */
  | 'reevaluate'
  /** 571: start a pane's agent again (its conversation if it has one) and resend the brief that never reached it. */
  | 'restart-agent'
  /** Relaunch Workspace, which frees leaked terminals. Human only. */
  | 'restart-app'
  /** Restart-resume's Continue for a pane the restart cut off (draft-safe). */
  | 'continue-interrupted'
  /** 579: stop a hung pane's agent and resume its conversation. Ends the turn; human only. */
  | 'restart-hung'
  /** Open notification settings. */
  | 'open-settings'
  /** Scratch GC: delete dead sessions' scratch (dry run = the list; apply = rm, logged). Human only. */
  | 'scratch-gc'
  /** 311: clean the named registered lane copies (dry run = the list; apply = archive what git lacks, verify, rm). Human only. */
  | 'scratch-clean-copies'
  /** Auto-retire: the current dry-run table — who would retire, who is kept and why. Read only. */
  | 'retire-preview'
  /** Auto-retire: turn the 5-minute pass on (retire.enabled). Human only. */
  | 'retire-enable'
  /** Auto-retire: retire the current candidates now, through the live policy (dry run = the names; apply = record + archive). Human only. */
  | 'retire-now'
  /** 452: Deliver now for every listed pane whose waiting messages no hook can take (dry run = the panes and counts;
   *  apply = each pane's own Deliver now, with its gates: the whole queue as one typed message). Human only. */
  | 'deliver-waiting'
  /** Human acknowledgement of saved delivery notices; message history is retained. */
  | 'acknowledge-interaction-notices'
  /** 577: answer the folder-trust prompt up in a pane, for that folder only, when its screen is identified. Human only. */
  | 'trust-folder'

export interface HealthAction {
  /** Unique within the finding. */
  id: string
  kind: HealthActionKind
  label: string
  /** True when the action changes something. Such actions dry-run unless
   *  `apply` is passed, so a coordinator can see what would happen first. */
  mutates: boolean
  /** Only the human may run it from the UI (never over MCP). */
  humanOnly?: boolean
  /** 577: the panel applies it on the click, with no preview step: the card itself says what it does. */
  oneClick?: boolean
  params?: Record<string, unknown>
}

export interface HealthSubject {
  paneId?: string
  sessionId?: string
  tabId?: string
  projectId?: string | null
  runId?: string
  nodeId?: string
  interactionId?: string
  /** Human-readable name of the subject (pane title, graph name). */
  label?: string
}

/**
 * 381: a finding's wording for the PUBLIC build's panel — plain words, no path, no internal name. A finding that
 * carries none is the founder's own tooling and never reaches a public renderer (`publicHealthReport`).
 */
export interface HealthPlain {
  /** Replaces the title; omitted when the title is already plain. */
  title?: string
  detail: string
  evidence: string[]
}

export interface HealthFinding {
  /** Stable dedup key: invariant + code + subject. The same problem keeps the
   *  same id across evaluations, so age and dismissal survive re-evaluation. */
  id: string
  invariant: HealthInvariant
  /** Machine code within the invariant, e.g. `starting-too-long`. */
  code: string
  severity: HealthSeverity
  title: string
  detail: string
  evidence: string[]
  subject: HealthSubject
  /** When the underlying condition began, when that is known (a pane's
   *  blocked-at, a node's brief time); otherwise when Health first saw it. */
  since: number
  /** When Health first reported this finding id. */
  firstSeenAt: number
  lastSeenAt: number
  actions: HealthAction[]
  /** 381: the public build's wording; absent = founder-only. Never in a tool result (report.ts strips it). */
  plain?: HealthPlain
}

export interface HealthReport {
  dailyDisk?: import('./disk-usage').DiskUsageReport | null
  attention?: { channels: Record<string, number>; interrupts: number; bySource: Record<string, number>; outcomes: Record<string, number>; since: number; auditError?: boolean }
  evaluatedAt: number
  /** How long the evaluation took, for the `[health]` log line. */
  durationMs: number
  status: HealthStatus
  counts: { red: number; amber: number }
  findings: HealthFinding[]
  /** Sources that could not be read this round (the rest still evaluated). */
  sourceErrors: string[]
  /** Findings the human hid: one by one until their TTL runs out, or by Clear all until their condition clears (651). */
  dismissed: number
  /** Disk + load for the status bar's host chip, with what a GC would take (177 janitor); null before the first sample. */
  host?: HostBar | null
}

export interface HealthActResult {
  ok: boolean
  applied: boolean
  /** What happened, or what would happen on apply. */
  summary: string
  result?: unknown
  error?: string
  /** A dry run that can be applied: pass these back with `apply: true` so the
   *  apply acts on exactly what was previewed (archive-idle's prune plan). */
  applyWith?: { planId: string; paneIds: string[]; paths?: string[] }
}

/**
 * 651: what the panel's Clear all leaves in place. Clear all only hides rows. These rows stay, each with its own button:
 * a limit stop (its Dismiss also closes the stop's Needs-you notice, 570), a hung pane (its Dismiss hands the pane to the
 * budget sweep, 579) and anything blocked on the human (a permission, a question or a trust prompt still waiting).
 */
export function clearAllKeeps(f: Pick<HealthFinding, 'code' | 'invariant'>): boolean {
  return f.code === 'usage-limit-stop' || f.code === 'agent-hung' || f.invariant === 'blocked-on-human'
}

/** 651: what one Clear all hid (the ids its Undo shows again) and how many listed rows it left in place. */
export interface HealthClearResult {
  cleared: string[]
  kept: number
}

export function statusOf(findings: Pick<HealthFinding, 'severity'>[]): HealthStatus {
  if (findings.some((f) => f.severity === 'red')) return 'red'
  return findings.length ? 'amber' : 'green'
}

export const EMPTY_HEALTH_REPORT: HealthReport = {
  host: null,
  evaluatedAt: 0,
  durationMs: 0,
  status: 'green',
  counts: { red: 0, amber: 0 },
  findings: [],
  sourceErrors: [],
  dismissed: 0,
}

// ── 381: the public build's view ────────────────────────────────────────────

/**
 * The actions a public build may offer. Nothing here deletes or closes anything: open-pane and reevaluate only look,
 * restart-app, restart-hung (701: a hung pane's Restart, whose label says it ends the turn) and continue-interrupted dry-run before their Confirm, and trust-folder (577) is the key press the prompt
 * itself asks for, sent only to a screen Workspace identifies. Cleanup (scratch-gc, scratch-clean-copies),
 * archive-idle (it CLOSES panes), retire and graph actions are the founder's.
 */
export const PUBLIC_HEALTH_ACTION_KINDS: ReadonlySet<HealthActionKind> = new Set<HealthActionKind>(['open-pane', 'reevaluate', 'restart-app', 'restart-hung', 'continue-interrupted', 'trust-folder'])

const PUBLIC_ACTION_LABEL: Partial<Record<HealthActionKind, string>> = { reevaluate: 'Check again' }

/** A program's name with nothing after it: a command line's arguments can carry a path. */

/**
 * What a public build's renderer receives (founder card 64fc6ac6, 8 Oct: host health ships in the public build).
 * Pure: the service's report is never changed, and the founder's renderer and the tools keep reading it whole.
 *  - findings: only those with `plain` wording, in that wording, their actions cut to the public kinds;
 *  - status and counts: recomputed, so the pill counts what the panel lists;
 *  - host: the machine's numbers and its top programs by name; no path, no cleanup list or figures;
 *  - source errors: how many, never their text.
 */
export function publicHealthReport(report: HealthReport): HealthReport {
  const findings: HealthFinding[] = report.findings.filter((f) => f.plain).map(({ plain, ...f }) => ({
    ...f,
    title: plain!.title ?? f.title,
    detail: plain!.detail,
    evidence: plain!.evidence,
    actions: f.actions.filter((a) => PUBLIC_HEALTH_ACTION_KINDS.has(a.kind)).map((a) => (PUBLIC_ACTION_LABEL[a.kind] ? { ...a, label: PUBLIC_ACTION_LABEL[a.kind]! } : a)),
  }))
  const h = report.host
  const errors = report.sourceErrors.length
  return {
    ...report,
    findings,
    status: statusOf(findings),
    counts: { red: findings.filter((f) => f.severity === 'red').length, amber: findings.filter((f) => f.severity === 'amber').length },
    sourceErrors: errors ? [`${errors} check${errors === 1 ? '' : 's'} could not be read this time`] : [],
    host: h ? {
      ...h, plain: true,
      reclaimableBytes: 0, deletableBytes: 0, preview: [], lastRun: null, reportBytes: 0, unchecked: 0,
      top: h.top?.map((c) => ({ name: c.exe ?? UNNAMED_PROGRAM, cpu: c.cpu, rss: c.rss, where: c.where })),
    } : h,
  }
}
