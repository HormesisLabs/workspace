import { drizzle } from 'drizzle-orm/better-sqlite3'
import Database from 'better-sqlite3'
import { sqliteTable, text, integer, real } from 'drizzle-orm/sqlite-core'
import { app } from 'electron'
import { join } from 'path'
import { existsSync, mkdirSync } from 'fs'

// ── Schema ──────────────────────────────────────────────────

export const domains = sqliteTable('domains', {
  id: text('id').primaryKey(),
  parentId: text('parent_id').references(() => domains.id),
  name: text('name').notNull(),
  icon: text('icon'),
  description: text('description'),
  projectPath: text('project_path'),
  isActive: integer('is_active', { mode: 'boolean' }).default(true).notNull(),
  pressure: real('pressure').default(0).notNull(),
  momentum: real('momentum').default(0).notNull(),
  healthStatus: text('health_status').default('healthy').notNull(),
  healthData: text('health_data', { mode: 'json' }),
  lastSignalAt: text('last_signal_at'),
  lastCommitAt: text('last_commit_at'),
  // Railway integration. Each domain optionally links to one Railway
  // service. Project + environment ids are stored alongside so we can
  // query deployments / logs / metrics without a round-trip resolution.
  railwayProjectId: text('railway_project_id'),
  railwayServiceId: text('railway_service_id'),
  railwayEnvironmentId: text('railway_environment_id'),
  /** Optional user-set color (matches the tab palette in shared/tabColors). */
  colorId: text('color_id'),
  /** Optional auto-detected icon, stored as a data: URL so we don't
   *  re-read the source file on every render. Capped to ~32px square. */
  iconDataUrl: text('icon_data_url'),
  /** Default pane kind that "+ New tab" spawns in this project. */
  defaultPaneKind: text('default_pane_kind'),  // 'shell' | 'claude' | 'codex' | 'ssh'
  /** When true, suppress toasts originating from this project's panes. */
  muteToasts: integer('mute_toasts', { mode: 'boolean' }).default(false),
  /** SSH alias / user@host for projects that always work via SSH. The
   *  '+ New claude' action uses this to spawn an SSH pane that
   *  attaches to a tmux session instead of running locally. */
  defaultSshHost: text('default_ssh_host'),
  /** Tmux session name on the remote — pairs with defaultSshHost.
   *  When set, spawn command becomes `ssh -t <host> 'tmux attach -t <name> || tmux new -s <name>'`. */
  defaultTmuxSession: text('default_tmux_session'),
  /** Sort key for sidebar ordering. Higher numbers float to the top.
   *  Default 0 — alphabetical / insertion order fallback. */
  pinOrder: integer('pin_order').default(0),
  /** Last tab the user had active in this project — used on restart so the
   *  pane they were looking at is the one that comes back. */
  lastActiveTabId: text('last_active_tab_id'),
  /** ntfy.sh topic for cross-machine agent notifications scoped to this
   *  project. Agents POST to it via workspace.agents.notify; subscribe on
   *  another machine to receive. Null = notifications need an explicit topic. */
  ntfyTopic: text('ntfy_topic'),
  /** When set (ISO timestamp), the project is in the Trash — a recoverable
   *  staging state before permanent deletion. Null = not trashed. Distinct
   *  from isActive=false (which is the Archive state). */
  trashedAt: text('trashed_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at'),
})

export const tasks = sqliteTable('tasks', {
  id: text('id').primaryKey(),
  domainId: text('domain_id').references(() => domains.id).notNull(),
  title: text('title').notNull(),
  description: text('description'),
  status: text('status').default('backlog').notNull(),
  priority: integer('priority').default(0).notNull(),
  column: text('column').default('backlog').notNull(),
  columnPosition: integer('column_position').default(0).notNull(),
  source: text('source').default('human').notNull(),
  sourceAgentId: text('source_agent_id'),
  // Execution lane — WHO should do this, distinct from `source` (who created
  // it). 'human' = PO/founder work no agent can do (decisions, demos, customer
  // calls, secrets); 'agent' = codeable; 'either' = unassigned. Drives the
  // Kanban human/coding swimlanes + the agent-escalation loop.
  executor: text('executor').default('either').notNull(),
  completedAt: text('completed_at'),
  createdAt: text('created_at').notNull(),
  // Source-of-truth pointers — when a task was materialised from a PLAN.md
  // list item, these record the file + 1-based line number so the sync
  // service can reconcile across edits idempotently. Null for tasks
  // created manually or via the MCP without a plan tie-in.
  sourceFile: text('source_file'),
  sourceLine: integer('source_line'),
  // Optional reference to a live Claude pane handling this task. Cleared
  // when the pane exits. Used by the kanban to render a ✦ live marker.
  claudePaneId: text('claude_pane_id'),
  // PLAN.md section (parent `## ` heading text) the item lives under, so
  // the kanban can render section chips and filter / group by phase.
  section: text('section'),
  // Parsed from `@YYYY-MM-DD` annotation in the source line. ISO date.
  dueDate: text('due_date'),
})

/** Founder's personal daily log — day-anchored, cross-project (no domain).
 *  Add what you did / need to do, check it off, and look back across days. */
export const dailyTodos = sqliteTable('daily_todos', {
  id: text('id').primaryKey(),
  /** Day this item belongs to, YYYY-MM-DD (local). */
  date: text('date').notNull(),
  text: text('text').notNull(),
  done: integer('done', { mode: 'boolean' }).default(false).notNull(),
  position: integer('position').default(0).notNull(),
  /** 'human' (you) or 'agent' (auto-captured accomplishment). */
  source: text('source').default('human').notNull(),
  sourceAgentId: text('source_agent_id'),
  completedAt: text('completed_at'),
  createdAt: text('created_at').notNull(),
})

export const signals = sqliteTable('signals', {
  id: text('id').primaryKey(),
  domainId: text('domain_id').references(() => domains.id).notNull(),
  source: text('source').notNull(),
  type: text('type').notNull(),
  title: text('title').notNull(),
  magnitude: real('magnitude').default(0.5).notNull(),
  metadata: text('metadata', { mode: 'json' }),
  processed: integer('processed', { mode: 'boolean' }).default(false).notNull(),
  createdAt: text('created_at').notNull(),
})

export const knowledgeNodes = sqliteTable('knowledge_nodes', {
  id: text('id').primaryKey(),
  domainId: text('domain_id').references(() => domains.id),
  title: text('title').notNull(),
  content: text('content').notNull(),
  tags: text('tags', { mode: 'json' }).$type<string[]>().default([]).notNull(),
  triggerPattern: text('trigger_pattern'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at'),
})

export const knowledgeEdges = sqliteTable('knowledge_edges', {
  id: text('id').primaryKey(),
  sourceId: text('source_id').references(() => knowledgeNodes.id).notNull(),
  targetId: text('target_id').references(() => knowledgeNodes.id).notNull(),
  edgeType: text('edge_type').notNull(),
  createdAt: text('created_at').notNull(),
})

export const agents = sqliteTable('agents', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  type: text('type').default('worker').notNull(),
  allowedDomains: text('allowed_domains', { mode: 'json' }).$type<string[]>().default([]).notNull(),
  supervisedDomains: text('supervised_domains', { mode: 'json' }).$type<string[]>().default([]).notNull(),
  reportsTo: text('reports_to').references(() => agents.id),
  apiKeyHash: text('api_key_hash'),
  lastSeenAt: text('last_seen_at'),
  isActive: integer('is_active', { mode: 'boolean' }).default(true).notNull(),
  createdAt: text('created_at').notNull(),
})

export const agentMessages = sqliteTable('agent_messages', {
  id: text('id').primaryKey(),
  fromAgentId: text('from_agent_id').references(() => agents.id),
  toAgentId: text('to_agent_id').references(() => agents.id),
  domainId: text('domain_id').references(() => domains.id),
  type: text('type').notNull(),
  content: text('content').notNull(),
  isRead: integer('is_read', { mode: 'boolean' }).default(false).notNull(),
  createdAt: text('created_at').notNull(),
})

export const integrations = sqliteTable('integrations', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  type: text('type').notNull(),
  targetDomainId: text('target_domain_id').references(() => domains.id),
  config: text('config', { mode: 'json' }),
  isActive: integer('is_active', { mode: 'boolean' }).default(true).notNull(),
  createdAt: text('created_at').notNull(),
})

export const integrationEvents = sqliteTable('integration_events', {
  id: text('id').primaryKey(),
  integrationId: text('integration_id').references(() => integrations.id).notNull(),
  eventType: text('event_type').notNull(),
  payload: text('payload', { mode: 'json' }),
  signalId: text('signal_id').references(() => signals.id),
  createdAt: text('created_at').notNull(),
})

export const terminalTabs = sqliteTable('terminal_tabs', {
  id: text('id').primaryKey(),
  domainId: text('domain_id').references(() => domains.id),
  title: text('title').notNull(),
  cwd: text('cwd').notNull(),
  tree: text('tree', { mode: 'json' }).notNull(),
  activePaneId: text('active_pane_id').notNull(),
  position: integer('position').default(0).notNull(),
  meta: text('meta', { mode: 'json' }).$type<Record<string, unknown>>().default({}).notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at'),
})

export const terminalSessions = sqliteTable('terminal_sessions', {
  id: text('id').primaryKey(),
  domainId: text('domain_id').references(() => domains.id),
  pid: integer('pid'),
  tty: text('tty'),
  kind: text('kind'),
  cwd: text('cwd'),
  title: text('title'),
  isActive: integer('is_active', { mode: 'boolean' }).default(true).notNull(),
  startedAt: text('started_at').notNull(),
  endedAt: text('ended_at'),
})

export const analyticsTable = sqliteTable('analytics', {
  id: text('id').primaryKey(),
  date: text('date').notNull(),
  domainId: text('domain_id').references(() => domains.id),
  focusSeconds: integer('focus_seconds').default(0).notNull(),
  terminalSeconds: integer('terminal_seconds').default(0).notNull(),
  contextSwitches: integer('context_switches').default(0).notNull(),
  commits: integer('commits').default(0).notNull(),
})

export const workflowsTable = sqliteTable('workflows', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  definition: text('definition', { mode: 'json' }).notNull(),
  lastRunAt: text('last_run_at'),
  createdAt: text('created_at').notNull(),
})

// ── Schema export ──────────────────────────────────────────

export const schema = {
  domains, tasks, dailyTodos, signals, knowledgeNodes, knowledgeEdges,
  agents, agentMessages, integrations, integrationEvents,
  terminalSessions, terminalTabs, analytics: analyticsTable, workflows: workflowsTable,
}

// ── Database lifecycle ─────────────────────────────────────

let _db: ReturnType<typeof drizzle> | null = null
let _sqlite: Database.Database | null = null

export function getDbPath(): string {
  const userDataPath = app.getPath('userData')
  if (!existsSync(userDataPath)) mkdirSync(userDataPath, { recursive: true })
  return join(userDataPath, 'workspace.db')
}

export function initDatabase(): ReturnType<typeof drizzle> {
  if (_db) return _db

  const dbPath = getDbPath()
  _sqlite = new Database(dbPath)

  // Performance pragmas
  _sqlite.pragma('journal_mode = WAL')
  _sqlite.pragma('busy_timeout = 5000')
  _sqlite.pragma('synchronous = NORMAL')
  _sqlite.pragma('cache_size = -64000')
  _sqlite.pragma('foreign_keys = ON')

  _db = drizzle(_sqlite, { schema })

  // Create tables (idempotent — CREATE IF NOT EXISTS)
  createTables(_sqlite)

  // Apply column-level migrations for tables that may already exist without
  // newer columns. Each migration is best-effort (try/catch) so re-runs are
  // safe.
  applyColumnMigrations(_sqlite)

  // Seed defaults on first run (now a no-op — see seedDefaults).
  seedDefaults(_sqlite)

  return _db
}

function applyColumnMigrations(sqlite: Database.Database): void {
  const tryAddColumn = (table: string, definition: string) => {
    try {
      sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`)
    } catch {
      // Column already exists — fine
    }
  }
  // terminal_tabs.meta — added for colorId / userRenamed (May 2026)
  tryAddColumn('terminal_tabs', "meta TEXT NOT NULL DEFAULT '{}'")

  // tasks: PLAN.md sync + live Claude pane attachment (May 2026)
  tryAddColumn('tasks', 'source_file TEXT')
  tryAddColumn('tasks', 'source_line INTEGER')
  tryAddColumn('tasks', 'claude_pane_id TEXT')
  // tasks: PLAN.md section hierarchy + dated items (May 2026, second pass)
  tryAddColumn('tasks', 'section TEXT')
  tryAddColumn('tasks', 'due_date TEXT')
  // tasks: human/coding execution lane + agent-escalation loop (Jun 2026)
  tryAddColumn('tasks', "executor TEXT NOT NULL DEFAULT 'either'")
  // domains: ntfy topic for cross-machine agent notifications (Jun 2026)
  tryAddColumn('domains', 'ntfy_topic TEXT')
  // domains: Trash (recoverable pre-delete staging, distinct from Archive) (Jun 2026)
  tryAddColumn('domains', 'trashed_at TEXT')

  // domains: Railway integration (May 2026)
  tryAddColumn('domains', 'railway_project_id TEXT')
  tryAddColumn('domains', 'railway_service_id TEXT')
  tryAddColumn('domains', 'railway_environment_id TEXT')
  // domains: visual customisation (May 2026)
  tryAddColumn('domains', 'color_id TEXT')
  tryAddColumn('domains', 'icon_data_url TEXT')

  // domains: per-project behavior settings (May 2026, second pass)
  tryAddColumn('domains', 'default_pane_kind TEXT')
  tryAddColumn('domains', 'mute_toasts INTEGER DEFAULT 0')
  tryAddColumn('domains', 'default_ssh_host TEXT')
  tryAddColumn('domains', 'default_tmux_session TEXT')
  tryAddColumn('domains', 'pin_order INTEGER DEFAULT 0')
  // domains: per-project UI state (May 2026) — remembers which tab was
  // active in each project so a restart restores the exact pane the user
  // was looking at, not just the project.
  tryAddColumn('domains', 'last_active_tab_id TEXT')

  // (Removed) Earlier seeds inserted emoji icons and a wrong HomeroomFIN path.
  // Those seeds no longer exist (seedDefaults is a no-op) so the cleanup
  // migrations are dead code. Kept as comment for archaeology only.

  // (Removed 27 Sep, PM ruling a) A one-time archive of the legacy demo seed's rows. It named the
  // founder's own ~/Work projects and only ever matched the founder's pre-July dev DB, so it was a no-op
  // for everyone else and shipped those names in every app.
}

export function getDb(): ReturnType<typeof drizzle> {
  if (!_db) throw new Error('Database not initialized. Call initDatabase() first.')
  return _db
}

/** The same connection used by Drizzle; transactional stores must not open a competing app database. */
export function getSqlite(): Database.Database {
  if (!_sqlite) throw new Error('Database not initialized. Call initDatabase() first.')
  return _sqlite
}

export function closeDatabase(): void {
  if (_sqlite) {
    _sqlite.pragma('wal_checkpoint(TRUNCATE)')
    _sqlite.close()
    _sqlite = null
    _db = null
  }
}

// ── Table creation (DDL) ───────────────────────────────────

function createTables(sqlite: Database.Database): void {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS domains (
      id TEXT PRIMARY KEY,
      parent_id TEXT REFERENCES domains(id),
      name TEXT NOT NULL,
      icon TEXT,
      description TEXT,
      project_path TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      pressure REAL NOT NULL DEFAULT 0,
      momentum REAL NOT NULL DEFAULT 0,
      health_status TEXT NOT NULL DEFAULT 'healthy',
      health_data TEXT,
      last_signal_at TEXT,
      last_commit_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      domain_id TEXT NOT NULL REFERENCES domains(id),
      title TEXT NOT NULL,
      description TEXT,
      status TEXT NOT NULL DEFAULT 'backlog',
      priority INTEGER NOT NULL DEFAULT 0,
      "column" TEXT NOT NULL DEFAULT 'backlog',
      column_position INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'human',
      source_agent_id TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS daily_todos (
      id TEXT PRIMARY KEY,
      date TEXT NOT NULL,
      text TEXT NOT NULL,
      done INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'human',
      source_agent_id TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_daily_todos_date ON daily_todos(date);

    CREATE TABLE IF NOT EXISTS signals (
      id TEXT PRIMARY KEY,
      domain_id TEXT NOT NULL REFERENCES domains(id),
      source TEXT NOT NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      magnitude REAL NOT NULL DEFAULT 0.5,
      metadata TEXT,
      processed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS knowledge_nodes (
      id TEXT PRIMARY KEY,
      domain_id TEXT REFERENCES domains(id),
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '[]',
      trigger_pattern TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS knowledge_edges (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL REFERENCES knowledge_nodes(id),
      target_id TEXT NOT NULL REFERENCES knowledge_nodes(id),
      edge_type TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'worker',
      allowed_domains TEXT NOT NULL DEFAULT '[]',
      supervised_domains TEXT NOT NULL DEFAULT '[]',
      reports_to TEXT REFERENCES agents(id),
      api_key_hash TEXT,
      last_seen_at TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_messages (
      id TEXT PRIMARY KEY,
      from_agent_id TEXT REFERENCES agents(id),
      to_agent_id TEXT REFERENCES agents(id),
      domain_id TEXT REFERENCES domains(id),
      type TEXT NOT NULL,
      content TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS integrations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      target_domain_id TEXT REFERENCES domains(id),
      config TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS integration_events (
      id TEXT PRIMARY KEY,
      integration_id TEXT NOT NULL REFERENCES integrations(id),
      event_type TEXT NOT NULL,
      payload TEXT,
      signal_id TEXT REFERENCES signals(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS terminal_tabs (
      id TEXT PRIMARY KEY,
      domain_id TEXT REFERENCES domains(id),
      title TEXT NOT NULL,
      cwd TEXT NOT NULL,
      tree TEXT NOT NULL,
      active_pane_id TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      meta TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_terminal_tabs_domain ON terminal_tabs(domain_id);

    CREATE TABLE IF NOT EXISTS terminal_sessions (
      id TEXT PRIMARY KEY,
      domain_id TEXT REFERENCES domains(id),
      pid INTEGER,
      tty TEXT,
      kind TEXT,
      cwd TEXT,
      title TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      started_at TEXT NOT NULL,
      ended_at TEXT
    );

    CREATE TABLE IF NOT EXISTS analytics (
      id TEXT PRIMARY KEY,
      date TEXT NOT NULL,
      domain_id TEXT REFERENCES domains(id),
      focus_seconds INTEGER NOT NULL DEFAULT 0,
      terminal_seconds INTEGER NOT NULL DEFAULT 0,
      context_switches INTEGER NOT NULL DEFAULT 0,
      commits INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS workflows (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      definition TEXT NOT NULL,
      last_run_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_tasks_domain ON tasks(domain_id);
    CREATE INDEX IF NOT EXISTS idx_signals_domain ON signals(domain_id);
    CREATE INDEX IF NOT EXISTS idx_knowledge_domain ON knowledge_nodes(domain_id);
    CREATE INDEX IF NOT EXISTS idx_terminal_active ON terminal_sessions(is_active);
    CREATE INDEX IF NOT EXISTS idx_analytics_date ON analytics(date);
  `)
}

// ── Seed defaults ─────────────────────────────────────────

function seedDefaults(_sqlite: Database.Database): void {
  // No demo seed. Earlier builds inserted a "Hormesis" parent + 7 fake repos
  // under `$HOME/Work` (the Hormesis team's own project names). On any other
  // machine those folders don't exist, so the sidebar opened full of phantom
  // projects that error on switch — shipped by mistake. A fresh workspace now
  // starts empty and the first-run onboarding wizard handles project setup.
  //
  // The one-time scrub of those leftover seed rows from existing databases is
  // the SOFT-archive pass in applyColumnMigrations (is_active=0, reversible) —
  // never a hard delete.
}
