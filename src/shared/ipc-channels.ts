// IPC channel definitions — used by main, preload, and renderer
// Keeps all channel names and payload types in one place

export const IPC = {
  AGENT_INTERACTIONS: 'agents:interactions',
  /** 733: both ends of every hand-off still owed by GC's reading (`shared/handoff-owed.ts`): Home and the sidebar keep them. */
  AGENT_OWED_HANDOFF_ENDS: 'agents:owed-handoff-ends',
  /** 213 B: the human marks a delegation/review done on its sender's behalf. */
  AGENT_INTERACTION_DONE: 'agents:interaction-done',
  AGENT_LAST_MESSAGE: 'agents:last-message',
  AGENT_APPROVAL: 'settings:agent-approval',
  MEMORY_REQUEST: 'memory:request',
  // Terminal
  TERMINAL_CREATE: 'terminal:create',
  TERMINAL_WRITE: 'terminal:write',
  /** Type text + a discrete Enter into a pane, GUARDED: input targeting a
   *  claude/codex pane is parked until the agent is provably ready (process
   *  alive + TUI painted), never typed into the bare shell (#91). Resolves on
   *  delivery, rejects if the agent never becomes ready. Use this — not raw
   *  TERMINAL_WRITE — for anything prompt-shaped aimed at an agent pane. */
  TERMINAL_TYPE_SUBMIT: 'terminal:type-submit',
  /** Renderer perf-probe summaries (keystroke→echo percentiles, longtasks) →
   *  main's log, beside the main-loop heartbeat line. Fire-and-forget. */
  PERF_REPORT: 'perf:report',
  /** 329: the map layout store's save state (failing until a write lands) → Health. Fire-and-forget. */
  HOME_LAYOUT_SAVE_STATE: 'home-layout:save-state',
  /** 362: the pane on the founder's screen (a tab's focused pane, or Home's docked agent) → main's notification choke
   *  point, which mutes notices about it while a window is focused. Fire-and-forget. */
  FOUNDER_VIEW: 'founder:view',
  /** 362 r4: the asks the renderer alerted on look-away (still pending in Needs you) → main, for the OS banner when he is
   *  away from the window. Fire-and-forget. */
  FOUNDER_LOOK_AWAY_ALERTED: 'founder:look-away-alerted',
  /** Does a regular file exist at this absolute path? Boolean only — no
   *  content crosses. The wrapped-path link opener uses it as the arbiter
   *  between candidate readings of a terminal-wrapped path. */
  FILE_EXISTS: 'file:exists',
  /** The human focused a project — persist it as the boot landing target
   *  (session state in main's settings file, not renderer localStorage). */
  SESSION_SET_FOCUSED_DOMAIN: 'session:set-focused-domain',
  TERMINAL_OUTPUT: 'terminal:output',
  TERMINAL_RESIZE: 'terminal:resize',
  TERMINAL_KILL: 'terminal:kill',
  TERMINAL_EXIT: 'terminal:exit',
  TERMINAL_LIST: 'terminal:list',
  /** Query which claude sessions are "busy" (mid-response) — drives the
   *  agent-busy confirm before closing a tab/pane. */
  TERMINAL_BUSY_AGENTS: 'terminal:busy-agents',
  /** Running / blocked / idle agent tallies for the bottom status bar. One
   *  in-memory pass over the live PTY sessions — no subprocess, unlike the
   *  agents-pill scan. */
  TERMINAL_AGENT_COUNTS: 'terminal:agent-counts',
  /** Is this agent pane's process alive, and has its TUI painted yet? The
   *  positive signal the spawn curtain lifts on — main watched every byte since
   *  spawn, so it knows even when the pane subscribed too late to see it. */
  TERMINAL_AGENT_PANE_STATE: 'terminal:agent-pane-state',
  /** Nudge a live agent to repaint (SIGWINCH), so a pane revealed on the paint
   *  signal shows the agent's UI instead of whatever stale bytes it holds. */
  TERMINAL_SNAPSHOT: 'terminal:snapshot',
  TERMINAL_NUDGE_REPAINT: 'terminal:nudge-repaint',
  /** Agent tabs ordered by last HUMAN interaction — the sidebar's Recent list. */
  TABS_RECENT_AGENTS: 'tabs:recent-agents',
  /** Per-session agent display state (starting/working/blocked/idle) for every
   *  live agent pane — one call feeds every status dot in the sidebar. */
  TERMINAL_AGENT_STATES: 'terminal:agent-states',
  /** Every live agent pane with its state, project and tab title — ONE pass.
   *  The status bar's counts AND the list behind them both come from this, so a
   *  count can never disagree with what it lists. */
  TERMINAL_AGENT_PANES: 'terminal:agent-panes',
  /** The same rows for the renderer's 2 s poll, packed (shared/agent-panes-wire):
   *  instruments once per reply, and `{ etag }` alone when nothing changed
   *  since the caller's last reply. */
  TERMINAL_AGENT_PANES_POLL: 'terminal:agent-panes-poll',
  /** Startup scheduler: the Home map's viewport panes, ranked (renderer → main, one-way). */
  STARTUP_VIEWPORT: 'startup:viewport',
  /** WS-027: agent messages waiting per pane because a human is at it —
   *  `{ [sessionId]: { count, oldestAt, reason } }`. Feeds the "message waiting" chip. */
  TERMINAL_INBOX: 'terminal:inbox',
  /** WS-027: the human clicked the chip — deliver that pane's waiting messages now. */
  TERMINAL_INBOX_DELIVER: 'terminal:inbox-deliver',
  /** WS-027 r8: the human chose "Keep parked" — no idle redelivery for that pane's waiting messages. */
  TERMINAL_INBOX_KEEP: 'terminal:inbox-keep',
  /** WS-027 r8: the pointer is over the pane — the idle countdown starts over. */
  TERMINAL_INBOX_TOUCH: 'terminal:inbox-touch',
  /** UI preferences (currently the Recent list's visible row count). Written
   *  by BOTH the settings field and the sidebar's drag handle — one value, so
   *  the two can never disagree. */
  SETTINGS_SET_UI: 'settings:set-ui',
  /** Performance prefs (live agent budget, idle suspend). Real settings that
   *  had no UI and no channel — reachable only by hand-editing settings.json. */
  SETTINGS_SET_PERFORMANCE: 'settings:set-performance',

  // Terminal layout persistence (LEGACY — kept until old paths are removed)
  /** Main → renderer: an external request (HTTP API / MCP tool) wants the
   *  renderer to register a fresh tab. The PTY is already spawned in main;
   *  the renderer just needs to add it to the live store. */
  TAB_REMOTE_OPEN: 'tab:remote-open',

  /** ── New authoritative TabStore channels (main owns all writes) ──
   *  Renderer treats its terminalStore as a CACHE. On any tab:changed
   *  broadcast, it fetches the affected row via tabs:get(id) and updates
   *  its local copy. Initial hydration via tabs:snapshot. */
  TABS_SNAPSHOT: 'tabs:snapshot',
  TABS_GET: 'tabs:get',
  TABS_GET_MANY: 'tabs:get-many',
  TABS_CHANGED: 'tabs:changed', // coalesced [{id, kind}] mutation batch
  TAB_CHANGED: 'tab:changed', // broadcast: { id, kind: 'added'|'updated'|'removed' }
  TABS_TIERS_CHANGED: 'tabs:tiers-changed', // 514: TabTiers[] (shared/tab-tiers), one per touched tab, in mutation order
  TABS_ADD: 'tabs:add',
  TABS_SPLIT_PANE: 'tabs:split-pane',
  TABS_CLOSE_PANE: 'tabs:close-pane',
  TABS_REMOVE: 'tabs:remove',
  TABS_REOPEN_LAST: 'tabs:reopen-last',
  TABS_REPLACE_TREE: 'tabs:replace-tree',
  TABS_SET_ACTIVE_TAB: 'tabs:set-active-tab',
  TABS_SET_ACTIVE_PANE: 'tabs:set-active-pane',
  TABS_RENAME: 'tabs:rename',
  TABS_RENAME_BY_USER: 'tabs:rename-by-user',
  TABS_SET_PANE_TITLE: 'tabs:set-pane-title',
  /** Per-pane user rename. Payload: { tabId, paneId, title: string | null }.
   *  When the pane is the sole leaf in its tab, the rename also propagates
   *  to the tab title and marks it user-renamed. */
  TABS_RENAME_PANE: 'tabs:rename-pane',
  /** Per-pane palette color. Payload: { tabId, paneId, colorId: string | null }. */
  TABS_SET_PANE_COLOR: 'tabs:set-pane-color',
  TABS_SET_COLOR: 'tabs:set-color',
  TABS_SET_GROUP: 'tabs:set-group',
  /** Fleet membership for a single pane. Payload:
   *  { tabId, paneId, fleetId: string | null, role?: 'chief' | 'worker' }.
   *  fleetId null clears membership. */
  TABS_SET_FLEET: 'tabs:set-fleet',
  /** Tile a fleet's chief + workers into one tab. Payload: { fleetId }.
   *  Returns { ok, tabId } | { ok: false }. */
  FLEET_TILE: 'fleet:tile',
  /** A3 (358): the terminal grid's size and cell, one-way, sent by TerminalGrid when either changes. Payload:
   *  { widthPx, heightPx, cellWidthPx, cellHeightPx }. Tile fleet reads the last one (terminal-grid-area.ts). */
  TERMINAL_GRID_AREA: 'terminal:grid-area',
  /** Reorder tabs within a domain. Payload: { domainId, tabIds: string[] }
   *  where tabIds is the new order of all tabs in that domain. */
  TABS_REORDER: 'tabs:reorder',
  /** Drag-merge: dissolve a source tab and graft its tree into a target tab
   *  at a specific pane as a new split. Source PTYs are preserved. */
  TABS_MERGE_INTO_PANE: 'tabs:merge-into-pane',
  /** Eject a single pane out of its split into a brand-new tab (the inverse of
   *  a drag-merge). Payload: { tabId, paneId }. The pane's PTY is preserved —
   *  the leaf is re-homed, not closed. Returns the new tab so the renderer can
   *  navigate to it. */
  TABS_EJECT_PANE: 'tabs:eject-pane',
  /** Cross-project drag: re-home a tab to another domain. PTYs preserved. */
  TABS_MOVE_TO_DOMAIN: 'tabs:move-to-domain',
  /** Best-effort one-shot detection of `claudeSessionId` for every currently
   *  alive Claude pane. Used to populate ids for panes that pre-date the
   *  tracking code, so the next restart can `claude --resume <id>` cleanly. */
  TABS_CAPTURE_CLAUDE_SESSIONS: 'tabs:capture-claude-sessions',
  /** Re-spawn a single leaf's PTY after a failed restore. Used by the
   *  in-pane "retry" button when boot-time restore couldn't spawn it. */
  TABS_RESPAWN_PANE: 'tabs:respawn-pane',
  /** Flag a leaf as exited/respawn-failed instead of removing it. Used when an
   *  agent pane's PTY dies abnormally, so the tab (and its resumable Claude
   *  conversation) survives with the in-pane "retry" UI rather than vanishing. */
  TABS_MARK_PANE_EXITED: 'tabs:mark-pane-exited',
  // Pane archive (founder.139): archived panes hold no PTY.
  TABS_ARCHIVE_PANE: 'tabs:archive-pane',
  TABS_UNARCHIVE_PANE: 'tabs:unarchive-pane',
  /** 308: the human looked at a held pane from its map card (restore-queued, budget-held, suspended until shown). */
  TABS_REVEAL_PANE: 'tabs:reveal-pane',
  /** 709: why each live agent slot is held (the queued tally's hover). */
  TABS_SLOT_HOLDS: 'tabs:slot-holds',
  /** 645 r2: the panes pinned on Home ("Keep visible", Inspector pin/lock), so the Archived tier never hides them. */
  TABS_MAP_PINNED_PANES: 'tabs:map-pinned-panes',
  /** 375: Open on a Needs-you item whose asker is not live: wake / resume it, else its transcript and who answers. */
  TABS_OPEN_ASKER: 'tabs:open-asker',
  TABS_SET_KEEP_ALIVE: 'tabs:set-keep-alive',
  ARCHIVE_PREVIEW: 'archive:preview',
  RETIRE_DRY_RUN: 'retire:dry-run',
  RETIRE_RUN: 'retire:run',
  RETIRE_RECORDS: 'retire:records',
  RETIRE_PREFS_GET: 'retire:prefs-get',
  RETIRE_PREFS_SET: 'retire:prefs-set',
  ARCHIVE_RUN: 'archive:run',
  ARCHIVE_COUNTS: 'archive:counts',
  /** User-driven "restart this pane" — kill the live PTY and respawn
   *  with the same params. Distinct from respawn (post-failure retry):
   *  this one kills first. */
  TABS_RESTART_PANE: 'tabs:restart-pane',
  /** Restart every pane in a tab. Wired to the tab right-click menu. */
  TABS_RESTART_TAB: 'tabs:restart-tab',
  /** Restart every claude/codex pane across all tabs (re-themes running
   *  agents after a light↔dark switch). */
  TABS_RESTART_AGENT_PANES: 'tabs:restart-agent-panes',
  /** Main → renderer: open one of the workspace's overlays (agents radar,
   *  Claude sessions, usage stats, settings, shortcuts). Fired by the
   *  agent-facing `workspace.layout.openOverlay` tool — the workspace claims to
   *  be agent-operable, and until this existed an agent could split panes and
   *  author UI but could not open the very surface that lists its siblings.
   *  Payload: { overlay: OverlayName }. */
  WINDOW_OPEN_OVERLAY: 'window:open-overlay',
  /** 376: the window's native full-screen state. Main → renderer `boolean` on every enter/leave; renderer → main
   *  invoke for the current value at mount. In full screen macOS hides the traffic lights, so the top row drops the
   *  inset it keeps for them (index.css `[data-fullscreen]`). */
  WINDOW_FULLSCREEN_CHANGED: 'window:fullscreen-changed',
  WINDOW_FULLSCREEN_GET: 'window:fullscreen-get',
  /** P-V1 `workspace.layout.frame`. Main → renderer { requestId, request: FrameRequest }: move the Home map camera
   *  (eased) and/or set the focus spotlight. The map answers on MAP_FRAME_RESULT { requestId, result: FrameResult }. */
  MAP_FRAME: 'map:frame',
  MAP_FRAME_RESULT: 'map:frame-result',
  /** invoke (preload `layout.frame`) raw request body → FrameResult, through the same broker as the API. */
  MAP_FRAME_REQUEST: 'map:frame-request',
  /** Workspace Health (founder.140). invoke → the current HealthReport. */
  HEALTH_REPORT: 'health:report',
  /** invoke { refresh: true } → evaluate now, then the report. */
  HEALTH_REFRESH: 'health:refresh',
  /** invoke { findingId, actionId, apply } → HealthActResult. */
  HEALTH_ACT: 'health:act',
  /** invoke { findingId } → hide it for its TTL. */
  HEALTH_DISMISS: 'health:dismiss',
  /** 651: invoke { ids } → HealthClearResult: hide the listed rows until their condition clears (the human's Clear all). */
  HEALTH_CLEAR_ALL: 'health:clear-all',
  /** 651: invoke { ids } → { shown }: Clear all's Undo. */
  HEALTH_RESTORE: 'health:restore',
  /** main → renderer: a new HealthReport after every evaluation. */
  HEALTH_UPDATED: 'health:updated',
  /** Restart-resume (D38): agents whose turn the restart cut off.
   *  invoke → the current InterruptedReport. */
  INTERRUPTED_REPORT: 'interrupted:report',
  /** invoke { paneId } → ContinueResult: type "continue" (draft-safe). */
  INTERRUPTED_CONTINUE: 'interrupted:continue',
  /** invoke { paneIds? } → ContinueResult[]: every interrupted pane, in order. */
  INTERRUPTED_CONTINUE_ALL: 'interrupted:continue-all',
  /** main → renderer: a new InterruptedReport after a scan, refresh or Continue. */
  INTERRUPTED_UPDATED: 'interrupted:updated',
  /** invoke { autoContinueInterrupted?, autoResumeScheduledGraphNodes?, keepAwakeOnPower? } → RestorePrefs. */
  SETTINGS_SET_RESTORE: 'settings:set-restore',
  /** 319: the sleep and Archived-tier thresholds (ArchivePrefs). */
  SETTINGS_SET_ARCHIVE: 'settings:set-archive',
  /** WS-027 r8: `agentInbox.idleRedeliverMin` — minutes a touched pane must be quiet before a parked message is typed (0 = never). */
  SETTINGS_SET_IDLE_REDELIVER: 'settings:set-idle-redeliver',
  /** main → renderer: the OS appearance flipped (nativeTheme 'updated').
   *  The renderer re-applies when it's in 'auto' mode. */
  OS_THEME_UPDATED: 'os-theme:updated',
  /** Persist a branch's split ratio after the user drags a resize handle.
   *  Payload: { tabId, branchId, ratioA }. */
  TABS_SET_BRANCH_RATIO: 'tabs:set-branch-ratio',
  /** Create a view-pane tab (no PTY; renders a registered React view). */
  TABS_CREATE_VIEW_PANE: 'tabs:create-view-pane',
  /** Shallow-patch a view leaf's viewState. */
  TABS_UPDATE_VIEW_STATE: 'tabs:update-view-state',
  TABS_OPEN_VIEW_BESIDE: 'tabs:open-view-beside',
  /** Open (or jump to) a file preview in a layout region (the right panel). */
  TABS_OPEN_PREVIEW_IN_REGION: 'tabs:open-preview-in-region',
  /** Main → renderer: focus a given preview tab in the right panel. */
  PREVIEW_ACTIVATE: 'preview:activate',
  /** Main → renderer broadcast: switch the user's view to this project/tab.
   *  Fired by the agent-driven `workspace.layout.activateTab` MCP tool so
   *  any window listening can re-use the same navigate handler the toast
   *  click-through already uses. Payload: { domainId, tabId }. */
  WINDOW_REQUEST_NAVIGATE: 'window:request-navigate',
  WINDOW_NAVIGATE_RESULT: 'window:navigate-result',
  /** Main → renderer (419): a mouse's back/forward as Electron's `app-command` (browser-backward / -forward; Windows
   *  and Linux only). Payload: 'back' | 'forward'. The renderer routes it like a thumb-button press. */
  WINDOW_APP_COMMAND: 'window:app-command',
  /** Renderer → main: the applied light/dark theme. Main writes a flag file +
   *  injects env into new shells so prompts (p10k) can follow the app theme. */
  TERMINAL_SET_COLOR_SCHEME: 'terminal:set-color-scheme',
  /** Renderer → main: a TerminalPane has subscribed for this session's output;
   *  run its deferred auto-command now (used by restored claude/codex panes). */
  TERMINAL_TRIGGER_AUTOCOMMAND: 'terminal:trigger-autocommand',
  TERMINAL_SET_VISIBLE: 'terminal:set-visible',

  // Plan files (per-project PLAN.md)
  PLAN_LOAD: 'plan:load',
  PLAN_SAVE: 'plan:save',
  PLAN_EXISTS: 'plan:exists',

  // Workspace-wide timeline aggregator (tasks + plan-item dates across projects)
  TIMELINE_AGGREGATE: 'timeline:aggregate',

  // Git status per project (branch, ahead/behind, dirty count)
  GIT_STATUS: 'git:status',
  /** Renderer → main: the paths whose Git chips are on screen (replaces that window's set). */
  GIT_WATCH: 'git:watch',
  /** Main → renderer: a watched checkout's status changed ({ root, status }). */
  GIT_STATUS_CHANGED: 'git:status-changed',

  // First-run + on-demand project scanner
  PROJECTS_SCAN: 'projects:scan',
  // Resolve the scan root + report whether it exists (for the scan empty-state)
  PROJECTS_SCAN_ROOT_INFO: 'projects:scan-root-info',

  // Live agent activity — every currently-alive Claude pane + its context
  AGENTS_ACTIVE: 'agents:active',
  /** 211: the map's one-click "Make lead" (tabStore.promoteLead: Lead group + a user-sourced Lead role). */
  AGENTS_PROMOTE_LEAD: 'agents:promote-lead',
  /** 335: the card's one-click "Remove as lead" (tabStore.demoteLead: back to the group and role it was promoted from). */
  AGENTS_DEMOTE_LEAD: 'agents:demote-lead',
  /** 211c: a Lead shell pane's candidate conversations (this project's, by the title it last showed). Read on click. */
  AGENTS_RESUME_CANDIDATES: 'agents:resume-candidates',
  /** 211c: resume the one the human picked, in that pane (re-checked in main). */
  AGENTS_RESUME_IN_PANE: 'agents:resume-in-pane',

  // Licensing (direct-sale trial + one-time purchase; flag-gated)
  LICENSE_STATUS: 'license:status',
  LICENSE_ACTIVATE: 'license:activate',

  // Read-only conversation viewer (tail any claude session's jsonl)
  CONVERSATION_RESOLVE_PATH: 'conversation:resolve-path',
  CONVERSATION_READ: 'conversation:read',
  /** Read-only tree of in-process Agent/Task-tool subagents a claude session
   *  spawned. Payload: { sessionId, cwd? } → SubagentTree. */
  SUBAGENTS_TREE: 'subagents:tree',
  // Live agent-graph run state for the hub view (read-only).
  OBLIGATION_STATUS: 'obligation:status',
  OBLIGATION_RECOVER: 'obligation:recover',
  GRAPH_STATUS: 'graph:status',
  INSTANCE_INFO: 'instance:info',
  GRAPH_LEDGER: 'graph:ledger',
  GRAPH_MEASURES: 'graph:measures',
  GRAPH_ORG_MEASURES: 'graph:org-measures',
  GRAPH_STOP: 'graph:stop',
  GRAPH_ARCHIVE: 'graph:archive',
  GRAPH_CREATE_TEMPLATE: 'graph:create-template',
  GRAPH_LIST: 'graph:list',
  GRAPH_RUN: 'graph:run',

  // Background agent discovery (~/.claude/agents/*.md)
  AGENTS_LIST_REGISTERED: 'agents:list-registered',

  /** Returns the list of agent adapters (claude, codex, ...) plus
   *  whether each adapter's CLI binary is installed in PATH. The UI
   *  uses this to grey out / hide unavailable agents in the new-tab
   *  menu. */
  AGENTS_LIST_ADAPTERS: 'agents:list-adapters',

  /** Claude usage stats — scans ~/.claude/projects/, aggregates by
   *  project + day + model. Returns the summarized shape; the renderer
   *  doesn't see raw per-turn rows. */
  CLAUDE_STATS_SUMMARY: 'claude-stats:summary',

  // Project visual customisation
  DOMAINS_SET_COLOR: 'domains:set-color',
  DOMAINS_DETECT_ICON: 'domains:detect-icon',
  DOMAINS_SET_ICON: 'domains:set-icon',
  DOMAINS_DELETE: 'domains:delete',
  /** 383 r2: a project that is a git worktree of another project's repository: what it could move into, the move, and the way back. */
  DOMAINS_WORKTREE_INFO: 'domains:worktree-info',
  DOMAINS_WORKTREE_MERGE: 'domains:worktree-merge',
  ISSUES_LIST: 'issues:list',
  /** Login of the signed-in issue-provider user (GitHub `gh`), or null.
   *  Drives the issue views' "mine + unassigned" default filter. */
  ISSUES_CURRENT_USER: 'issues:current-user',
  PREVIEW_STAT: 'preview:stat',
  /** List image files in a directory (non-recursive), for the Gallery view.
   *  Returns absolute paths sorted by filename. Cheap enough to poll on a
   *  short interval for auto-refresh. */
  GALLERY_LIST_IMAGES: 'gallery:list-images',
  DAILY_LIST: 'daily:list',
  DAILY_SUMMARY: 'daily:summary',
  DAILY_ADD: 'daily:add',
  DAILY_UPDATE: 'daily:update',
  DAILY_DELETE: 'daily:delete',
  DAILY_CHANGED: 'daily:changed',

  // Shell helpers — open in Finder / external editor / browser
  SHELL_REVEAL_IN_FINDER: 'shell:reveal-in-finder',
  SHELL_OPEN_IN_EDITOR: 'shell:open-in-editor',
  /** List the GUI editors detected on this machine (VS Code, JetBrains, …)
   *  so the Preview pane can offer an "Open in…" picker. */
  EDITORS_LIST: 'editors:list',
  SHELL_QUICK_LOOK: 'shell:quick-look',
  /** `open(1)`-style: route a path to the system default app via
   *  LaunchServices (macOS) / xdg-open (linux). Used for bare-path
   *  terminal link clicks — images → Preview, PDFs → Preview, text →
   *  default editor, etc. Same UX as iTerm's Cmd+Click. */
  SHELL_OPEN_PATH: 'shell:open-path',
  /** Read a text file for the Preview view. Same safety checks as
   *  SHELL_OPEN_PATH (realpath + executable-bit + extension allowlist),
   *  plus a 4 MB size cap because the renderer mounts the result in a
   *  scrollable block — anything bigger should open in the editor. */
  SHELL_READ_TEXT_FILE: 'shell:read-text-file',
  SHELL_OPEN_EXTERNAL_URL: 'shell:open-external-url',
  SHELL_OPEN_EXTERNAL_TERMINAL: 'shell:open-external-terminal',

  /** Read the persisted scrollback for a given paneId. Returns raw PTY
   *  output (ANSI escapes preserved) — caller writes it directly to xterm
   *  before the live PTY stream takes over. */
  SCROLLBACK_READ: 'scrollback:read',

  // Judge cards (J1): the founder's taste decisions. list/get/decide/viewed
  // are renderer → main; JUDGE_UPDATED is main → renderer with one card.
  JUDGE_LIST: 'judge:list',
  JUDGE_GET: 'judge:get',
  JUDGE_DECIDE: 'judge:decide',
  JUDGE_VIEWED: 'judge:viewed',
  JUDGE_UPDATED: 'judge:updated',
  /** main → renderer: put the pending decisions in front of the human (API, MCP, native notification). */
  JUDGE_OPEN: 'judge:open',
  /** 441 r2: a pane's "Allow for this agent" rules: list / remove are renderer → main; UPDATED (main → renderer) carries
   *  the pane id whose rules changed. */
  AGENT_ALLOW_LIST: 'agent-allow:list',
  AGENT_ALLOW_REMOVE: 'agent-allow:remove',
  AGENT_ALLOW_UPDATED: 'agent-allow:updated',

  // Agent surfaces (view cards on agents). list/get/seen/pin/viewers are
  // renderer → main; SURFACES_UPDATED / SURFACES_OPEN are main → renderer.
  SURFACES_LIST: 'surfaces:list',
  SURFACES_GET: 'surfaces:get',
  SURFACES_COUNTS: 'surfaces:counts',
  SURFACES_SEEN: 'surfaces:seen',
  SURFACES_PIN: 'surfaces:pin',
  SURFACES_VIEWERS: 'surfaces:viewers',
  SURFACES_UPDATED: 'surfaces:updated',
  // Agent reports (lane 338). list/get/seen/rules are renderer → main;
  // UPDATED / RULES_UPDATED / ARRIVAL are main → renderer.
  REPORTS_LIST: 'reports:list',
  REPORTS_GET: 'reports:get',
  REPORTS_SEEN: 'reports:seen',
  REPORTS_RELEASE: 'reports:release',
  REPORTS_RULES_GET: 'reports:rules:get',
  REPORTS_RULES_SET: 'reports:rules:set',
  REPORTS_UPDATED: 'reports:updated',
  REPORTS_RULES_UPDATED: 'reports:rules:updated',
  REPORTS_ARRIVAL: 'reports:arrival',
  MONITORS_LIST: 'monitors:list',
  MONITORS_PAUSE: 'monitors:pause',
  MONITORS_RUN_NOW: 'monitors:run-now',
  MONITORS_ACK: 'monitors:ack',
  // Lanes v1 (docs/PLAN-LANES.md): the renderer's WORK rows / hourglass read the lane store.
  LANES_LIST: 'lanes:list',
  LANES_UPDATED: 'lanes:updated',
  /** 435 S5a r2: the human's Merge of a ready branch lane in the checkout holding its base. { id } → LaneResult. */
  LANES_MERGE_IN_CHECKOUT: 'lanes:merge-in-checkout',
  // Project Pulse (lane 360): the threads board; the founder's actions (set state, ask for an update, interrupt).
  PULSE_LIST: 'pulse:list',
  PULSE_CHANGED: 'pulse:changed',
  PULSE_SET_STATE: 'pulse:set-state',
  PULSE_NUDGE: 'pulse:nudge',
  PULSE_INTERRUPT: 'pulse:interrupt',
  /** 431: the record of the Mac's sleeps (main's, from 428), for the window's own "long enough awake?" rules: read
   *  once, then pushed whenever a sleep begins or ends. */
  POWER_SLEEP_SPANS: 'power:sleep-spans',
  POWER_SLEEP_SPANS_CHANGED: 'power:sleep-spans-changed',
  PULSE_ACK: 'pulse:ack',
  SURFACES_OPEN: 'surfaces:open',

  // Toast notifications broadcast from main → renderer
  TOAST_PUSH: 'toast:push',
  /** 373 r2: renderer → main, one-way: this page subscribed to TOAST_PUSH (true) or dropped it (false). A notice that
   *  must not be lost waits for it (toast-listener.ts). */
  TOAST_LISTENING: 'toast:listening',
  /** Renderer → main when the user clicks an action button inside a
   *  toast. Payload: { toastId, action }. Main dispatches based on the
   *  action string (e.g. 'restart-and-install' triggers autoUpdater). */
  TOAST_ACTION: 'toast:action',

  /** 306: founder secrets. main → renderer: open the masked dialog (metadata only). */
  SECRETS_PROMPT: 'secrets:prompt',
  /** renderer → main: { requestId, value }. The ONLY channel that carries a secret value. */
  SECRETS_SUBMIT: 'secrets:submit',
  /** 587: renderer → main, top frame only: { requestId, path, fields? }. A PATH the human chose; main reads the file on
   *  this call and never before (the renderer never holds its content). */
  SECRETS_SUBMIT_FILE: 'secrets:submit-file',
  /** 587: renderer → main, top frame only: { requestId } → what the agent's proposed path matches (names, sizes). */
  SECRETS_FILE_CANDIDATES: 'secrets:file-candidates',
  SECRETS_DECLINE: 'secrets:decline',
  /** 443 r1: renderer → main, top frame only. A project's stored secrets for the founder's list (names and metadata,
   *  never a value): { projectId } → { secrets: SecretView[] } | { error }. */
  SECRETS_LIST_FOUNDER: 'secrets:list-founder',
  /** 443 r1: renderer → main, top frame only. The founder replaces a stored value himself: { projectId, name } opens the
   *  masked dialog for a rotation he started (no agent). → { ok } | { ok: false, error }. */
  SECRETS_REPLACE: 'secrets:replace',
  /** 439: shared (org) keys, the founder's side. Names and project ids only; no channel here carries a value. */
  SECRETS_ALLOW: 'secrets:allow',
  ORG_KEYS: 'org:keys',
  ORG_USAGE: 'org:usage',
  ORG_PROMOTE: 'org:promote',
  ORG_SHARE: 'org:share',
  ORG_ROTATE: 'org:rotate',
  ORG_REVOKE: 'org:revoke',
  /** 439 s2: the Keys tab's Undo on a lead's share, and its "Founder only" switch (top frame only). */
  ORG_UNDO_SHARE: 'org:undo-share',
  ORG_FOUNDER_ONLY: 'org:founder-only',

  /** 435 S3 r3: worker trees, the human's cleanup (suggest-only). renderer → main, top frame only. list → { rows,
   *  unrecorded }; preview { tree } → what would go + a token; clean-up { trees: [{ tree, token }] } → results. */
  WORKER_TREES_LIST: 'worker-trees:list',
  WORKER_TREES_RECLAIM: 'worker-trees:reclaim',
  WORKER_TREES_PREVIEW: 'worker-trees:preview',
  WORKER_TREES_CLEAN_UP: 'worker-trees:clean-up',
  /** 435 S8: a project's worker-tree choice. get { projectId } → { mode: 'worktree' | 'shared', byDefault };
   *  set { projectId, mode } → the same. */
  WORK_VOLUME_GET: 'work-volume:get',
  WORK_VOLUME_SET: 'work-volume:set',
  /** T-65DHC7: the approvals helper's model (default, and a project's override). */
  APPROVAL_HELPER_MODEL_GET: 'approval-helper-model:get',
  APPROVAL_HELPER_MODEL_SET: 'approval-helper-model:set',
  WORKER_TREES_GET_MODE: 'worker-trees:get-mode',
  WORKER_TREES_SET_MODE: 'worker-trees:set-mode',

  // General settings (scan root, etc.)
  SETTINGS_GET: 'settings:get',
  SETTINGS_CODEX_AUTO_REVIEW: 'settings:codex-auto-review',
  /** 366: a project's built-in subagent escape hatch: { projectId } → { allowed }; set: { projectId, allowed }. */
  SETTINGS_GET_SUBAGENTS: 'settings:get-subagents',
  SETTINGS_SET_SUBAGENTS: 'settings:set-subagents',
  SETTINGS_SET_SCAN_ROOT: 'settings:set-scan-root',
  SETTINGS_SET_RAILWAY_WEBHOOK_SECRET: 'settings:set-railway-webhook-secret',
  SETTINGS_SET_NOTIFICATIONS: 'settings:set-notifications',
  /** Fire a fake toast for the user to verify their preferences. */
  NOTIFICATIONS_TEST: 'notifications:test',
  /** 489 s2: the founder's learned "Not a question" rules (Settings → Notifications), and Undo on one. */
  NEEDS_YOU_LEARNED_LIST: 'needs-you:learned:list',
  NEEDS_YOU_LEARNED_FORGET: 'needs-you:learned:forget',
  /** Returns absolute paths the MCP install helper needs to render its
   *  install snippet (workspace root, mcp server entry). */
  SETTINGS_GET_MCP_PATHS: 'settings:get-mcp-paths',

  /** Inspect whether the workspace is wired into ~/.claude.json + hooks. */
  CLAUDE_CONFIG_STATUS: 'claude-config:status',
  /** F1: the user's answer + the list of changes; allow / decline / remove (undo). */
  GLOBAL_CONFIG_STATE: 'global-config:state',
  GLOBAL_CONFIG_ALLOW: 'global-config:allow',
  GLOBAL_CONFIG_DECLINE: 'global-config:decline',
  GLOBAL_CONFIG_REMOVE: 'global-config:remove',
  GLOBAL_CONFIG_CLAIM_UPDATE: 'global-config:claim-update',
  /** First run: create (or reuse) the fictional sample project; returns its folder. */
  ONBOARDING_SAMPLE_PROJECT: 'onboarding:sample-project',
  /** Install/refresh the workspace MCP entry and (optionally) the
   *  Notification + Stop hooks into Claude's config files. */
  CLAUDE_CONFIG_INSTALL: 'claude-config:install',
  /** Inspect whether the workspace is wired into ~/.codex/config.toml. */
  CODEX_CONFIG_STATUS: 'codex-config:status',
  /** Install/refresh the workspace MCP entry + notify shim into Codex's
   *  config.toml. No-ops when the Codex CLI isn't installed. */
  CODEX_CONFIG_INSTALL: 'codex-config:install',

  // Railway integration (Phase 5.5)
  RAILWAY_SETTINGS_GET: 'railway:settings:get',
  RAILWAY_SETTINGS_SET_TOKEN: 'railway:settings:set-token',
  RAILWAY_LIST_PROJECTS: 'railway:list-projects',
  RAILWAY_LINK_DOMAIN: 'railway:link-domain',
  RAILWAY_GET_STATUS: 'railway:get-status',
  RAILWAY_LIST_DEPLOYMENTS: 'railway:list-deployments',

  // Claude session discovery
  CLAUDE_SESSIONS_LIST: 'claude:sessions-list',
  CLAUDE_PROCESSES_LIST: 'claude:processes-list',
  CLAUDE_KILL_PROCESS: 'claude:kill-process',
  /** Given our internal PTY sessionId for a Claude pane, return the actual
   *  Claude conversation id the pane is currently in (read via lsof). */
  CLAUDE_RESOLVE_SESSION_FOR_PANE: 'claude:resolve-session-for-pane',

  // Domain / Data
  DOMAINS_LIST: 'domains:list',
  DOMAINS_UPDATED: 'domains:updated',
  DOMAINS_CREATE: 'domains:create',
  DOMAINS_UPDATE: 'domains:update',

  // Tasks
  TASKS_LIST: 'tasks:list',
  TASKS_CREATE: 'tasks:create',
  TASKS_UPDATE: 'tasks:update',
  TASKS_DELETE: 'tasks:delete',

  // Signals
  SIGNAL_CREATED: 'signal:created',
  SIGNALS_LIST: 'signals:list',

  // Knowledge
  KNOWLEDGE_LIST: 'knowledge:list',
  KNOWLEDGE_CREATE: 'knowledge:create',
  KNOWLEDGE_UPDATE: 'knowledge:update',
  KNOWLEDGE_SEARCH: 'knowledge:search',

  // Workflow
  WORKFLOW_START: 'workflow:start',
  WORKFLOW_EVENT: 'workflow:event',
  WORKFLOW_CANCEL: 'workflow:cancel',

  // Browser
  BROWSER_OPEN: 'browser:open',
  BROWSER_CAPTURE: 'browser:capture',

  // System
  BACKEND_READY: 'backend:ready',
  APP_GET_PATH: 'app:get-path',
  DIALOG_OPEN_DIRECTORY: 'dialog:open-directory',
  DIALOG_OPEN_IMAGE: 'dialog:open-image',
  DIALOG_OPEN_FILE: 'dialog:open-file',
  SSH_HOSTS_LIST: 'ssh-hosts:list',
  SSH_HOSTS_SAVE: 'ssh-hosts:save',
  SSH_HOSTS_DELETE: 'ssh-hosts:delete',
  /** Forget the interaction record behind the Recent list. */
  THROUGHPUT_PROFILES_LIST: 'throughput:profiles-list',
  THROUGHPUT_PROFILES_CREATE: 'throughput:profiles-create',
  THROUGHPUT_PROFILES_BIND: 'throughput:profiles-bind',
  RECENT_CLEAR: 'recent:clear',
} as const

export type IPCChannel = (typeof IPC)[keyof typeof IPC]

// Payload types for invoke channels (renderer → main → response)
export interface IPCPayloads {
  [IPC.TERMINAL_CREATE]: {
    params: { cwd: string; shell?: string; ssh?: string[] }
    result: string // session ID
  }
  [IPC.TERMINAL_LIST]: {
    params: void
    result: { id: string; cwd: string; kind: string | null; domainId: string | null }[]
  }
  [IPC.DOMAINS_LIST]: {
    params: void
    result: import('./types').Domain[]
  }
  [IPC.DOMAINS_CREATE]: {
    params: { name: string; parentId?: string; icon?: string; projectPath?: string }
    result: import('./types').Domain
  }
  [IPC.TASKS_LIST]: {
    params: { domainId?: string }
    result: import('./types').Task[]
  }
  [IPC.TASKS_CREATE]: {
    params: { domainId: string; title: string; column?: string }
    result: import('./types').Task
  }
  [IPC.TASKS_UPDATE]: {
    params: { id: string; title?: string; status?: string; column?: string; columnPosition?: number }
    result: import('./types').Task
  }
  [IPC.TASKS_DELETE]: {
    params: { id: string }
    result: void
  }
  [IPC.KNOWLEDGE_SEARCH]: {
    params: { query: string }
    result: import('./types').KnowledgeNode[]
  }
}
