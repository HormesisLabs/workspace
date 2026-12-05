// Core domain types shared between main and renderer

export interface Domain {
  id: string
  parentId: string | null
  name: string
  icon: string | null
  description: string | null
  projectPath: string | null
  isActive: boolean
  pressure: number
  momentum: number
  healthStatus: HealthStatus
  healthData: HealthData | null
  lastSignalAt: string | null
  lastCommitAt: string | null
  /** Railway integration: when set, the sidebar polls deploy status and
   *  the project popover surfaces recent deployments + logs. */
  railwayProjectId: string | null
  railwayServiceId: string | null
  railwayEnvironmentId: string | null
  /** User-set or auto-assigned color from the shared tab palette. */
  colorId: string | null
  /** Optional auto-detected icon as a data: URL (capped ~32px square). */
  iconDataUrl: string | null
  /** What kind of pane does "+ New tab" spawn for this project by default. */
  defaultPaneKind: 'shell' | 'claude' | 'codex' | 'antigravity' | 'ssh' | null
  /** Suppress toasts originating from this project's panes. */
  muteToasts: boolean
  /** Default SSH alias / user@host for projects that always work via SSH. */
  defaultSshHost: string | null
  /** Default tmux session name on the remote (pairs with defaultSshHost). */
  defaultTmuxSession: string | null
  /** ntfy.sh topic for cross-machine agent notifications (workspace.agents.notify). */
  ntfyTopic?: string | null
  /** Sidebar sort key — higher floats to top, default 0. */
  pinOrder: number
  /** ISO timestamp when the project was moved to Trash (recoverable staging
   *  before permanent deletion). Null = not trashed. */
  trashedAt: string | null
  createdAt: string
  updatedAt: string | null
  children?: Domain[]
}

export type HealthStatus = 'healthy' | 'attention' | 'at_risk' | 'blocked' | 'dormant'

export interface HealthData {
  stalenessDays: number
  stalenessPressure: number
  deadlineDate?: string
  deadlineDays?: number
  deadlinePressure: number
  blockerCount: number
  blockerPressure: number
  signalMomentum: number
}

export interface Task {
  id: string
  domainId: string
  title: string
  description: string | null
  status: TaskStatus
  priority: number
  column: string
  columnPosition: number
  source: 'human' | 'agent' | 'spec' | 'plan'
  sourceAgentId: string | null
  /** Execution lane — who should DO this (vs `source` = who created it).
   *  'human' = PO/founder work no agent can do (decisions, demos, customer
   *  calls, secrets); 'agent' = codeable; 'either' = unassigned. */
  executor: 'human' | 'agent' | 'either'
  /** Set when the task was materialised from a PLAN.md line. Together
   *  with sourceLine this is the back-reference the sync service uses
   *  to reconcile across edits. */
  sourceFile: string | null
  sourceLine: number | null
  /** Live Claude pane handling this task, when one is attached. Cleared
   *  by the PTY exit handler. Drives the ✦ marker in the kanban. */
  claudePaneId: string | null
  /** Parent `##` heading from PLAN.md ("Phase 5.5 — Railway", "Now",
   *  "Phase 4 — Knowledge graph"). Null for tasks not sourced from a plan. */
  section: string | null
  /** ISO YYYY-MM-DD parsed from `@YYYY-MM-DD` annotation. Null when
   *  undated. Used by the kanban + timeline to position the task. */
  dueDate: string | null
  completedAt: string | null
  createdAt: string
}

export type TaskStatus = 'backlog' | 'todo' | 'in_progress' | 'done' | 'cancelled'

/** Founder's personal daily-log item (day-anchored, cross-project). */
export interface DailyTodo {
  id: string
  /** YYYY-MM-DD (local day). */
  date: string
  text: string
  done: boolean
  position: number
  source: 'human' | 'agent'
  sourceAgentId: string | null
  completedAt: string | null
  createdAt: string
}

/** Per-day rollup for the daily-log calendar. */
export interface DailySummaryDay {
  date: string
  total: number
  done: number
}

/** A saved SSH host (remote instance) for one-click connect + claude. */
export interface SshHost {
  id: string
  /** Display label, e.g. "prod box". Falls back to target. */
  label: string
  /** Anything `ssh` accepts as first positional: user@host or a config alias. */
  target: string
  /** Remote working directory to cd into / set as tmux start dir. */
  cwd?: string
  /** Wrap in `tmux new -A -s <name>` so the session survives disconnects. */
  tmux?: boolean
  /** tmux session name (default 'hw' when tmux is on). */
  tmuxName?: string
  /** Launch `claude` on connect. */
  runClaude?: boolean
  createdAt: string
  updatedAt: string
}

export interface Signal {
  id: string
  domainId: string
  source: string
  type: SignalType
  title: string
  magnitude: number
  metadata: Record<string, unknown> | null
  processed: boolean
  createdAt: string
}

export type SignalType = 'status_update' | 'completion' | 'blocker' | 'pressure_up' | 'pressure_down'

export interface KnowledgeNode {
  id: string
  domainId: string | null
  title: string
  content: string
  tags: string[]
  triggerPattern: string | null
  createdAt: string
  updatedAt: string | null
}

export interface KnowledgeEdge {
  id: string
  sourceId: string
  targetId: string
  edgeType: 'references' | 'extends' | 'contradicts' | 'related'
  createdAt: string
}

export interface Agent {
  id: string
  name: string
  type: 'worker' | 'mini_chief' | 'big_chief'
  allowedDomains: string[]
  supervisedDomains: string[]
  reportsTo: string | null
  lastSeenAt: string | null
  isActive: boolean
  createdAt: string
}

export interface TerminalSession {
  id: string
  domainId: string | null
  pid: number | null
  tty: string | null
  kind: 'claude' | 'ssh' | 'shell' | 'codex' | 'antigravity' | null
  cwd: string | null
  title: string | null
  isActive: boolean
  startedAt: string
  endedAt: string | null
}
