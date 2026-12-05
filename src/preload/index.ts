import { STORAGE_SETTINGS_IPC, type StorageSettingsStatus } from '../shared/storage-settings'
import { FILTERED_MOVE_IPC, type MoveFilter, type FilteredMovePreview, type FilteredMoveResult, type FilteredMoveBatch } from '../shared/filtered-move'
import { FOUNDER_BROADCAST_IPC, type BroadcastResult, type BroadcastSend } from '../shared/founder-broadcast'
import { TRANSCRIPT_ARCHIVE_IPC, type TranscriptArchivePolicy, type TranscriptArchiveStatus, type TranscriptArchiveCandidate } from '../shared/transcript-archive'
import { PERF_SNAPSHOT_IPC, PERF_SNAPSHOT_SAMPLE, PERF_SNAPSHOT_SAMPLE_REPLY, PERF_SNAPSHOT_STATUS_EVENT, type PerfRendererReport, type PerfSnapshotStartResult, type PerfSnapshotStatus } from '../shared/perf-snapshot'
import { FEATURES } from '../shared/feature-flags'
import type { ArchiveOutcome, ArchivePreview, ArchivedCounts } from '../shared/pane-archive'
import type { TabTiers } from '../shared/tab-tiers'
import { CLAUDE_PLAN_USAGE_IPC } from '../shared/claude-plan-usage'
import { CODEX_USAGE_IPC } from '../shared/codex-usage'
import { CONTEXT_CAPS_IPC } from '../shared/context-caps'
import { ACCOUNTS_IPC, ACCOUNT_SWITCH_IPC, ACCOUNT_CHIPS_IPC, CAPACITY_IPC, ACCOUNTS_CHANGED_EVENT, ACCOUNT_DETAILS_IPC, ACCOUNTS_DISCOVER_IPC, AUTO_SWITCH_IPC, ACCOUNT_PLACEMENT_IPC } from '../shared/accounts'
import { TERMS_AUTO_IPC } from '../shared/terms-accept'
import type { AgentActivitySnapshot } from '../shared/agent-activity'
import type { DeliverNowOutcome } from '../shared/inbox-outcome'
import type { ApprovalAgent, ApprovalMode } from '../shared/agent-approval'
import type { MemoryRequest } from '../shared/memory'
import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron'
import type { AgentPanesPacked } from '../shared/agent-panes-wire'
import { IPC } from '../shared/ipc-channels'

// Central TERMINAL_OUTPUT dispatch. Every pane used to install its own
// ipcRenderer listener and filter by sessionId, which was O(panes) work per
// PTY byte — at 30+ active PTYs that starves the JS thread and makes the
// visible pane's scroll feel sluggish. We now install ONE listener on the
// channel and dispatch to just the pane whose sessionId matches. Everything
// downstream (unsubscribe semantics, per-pane callback identity) is
// preserved via the panes' unsubscribe fns.
const outputSubscribers = new Map<string, Set<(data: string, offset?: number) => void>>()
let outputListenerInstalled = false
function ensureOutputListener(): void {
  if (outputListenerInstalled) return
  outputListenerInstalled = true
  ipcRenderer.on(
    IPC.TERMINAL_OUTPUT,
    (_e, payload: { id: string; data: string; offset?: number }) => {
      const set = outputSubscribers.get(payload.id)
      if (!set || set.size === 0) return
      for (const cb of set) cb(payload.data, payload.offset)
    },
  )
}
// Legacy fanout listeners (any call to onTerminalOutput without a sessionId)
// go through this cap; the per-session path above uses ONE listener no
// matter how many panes are open.
ipcRenderer.setMaxListeners(100)

// 487: while the founder's performance snapshot records, main asks each window once a second for its heap and
// DOM size. Counts only, never a node's text. Answered here so a wedged React tree still reports (late).
if (FEATURES.founderTools) {
  ipcRenderer.on(PERF_SNAPSHOT_SAMPLE, (_e, request: { id: number }) => {
    try {
      const heap = process.getHeapStatistics()
      const blink = process.getBlinkMemoryInfo()
      const report: PerfRendererReport = {
        heapUsedKB: heap.usedHeapSize, heapTotalKB: heap.totalHeapSize, heapLimitKB: heap.heapSizeLimit, mallocedKB: heap.mallocedMemory,
        blinkAllocatedKB: blink.allocated, blinkTotalKB: blink.total,
        cpuPercent: process.getCPUUsage().percentCPUUsage,
        domNodes: document.getElementsByTagName('*').length,
        terminals: document.getElementsByClassName('xterm').length,
        canvases: document.getElementsByTagName('canvas').length,
        iframes: document.getElementsByTagName('iframe').length,
      }
      ipcRenderer.send(PERF_SNAPSHOT_SAMPLE_REPLY, { id: request.id, report })
    } catch { /* main records this window as late */ }
  })
}

// Expose a minimal, typed API to the renderer.
// Each method maps to one IPC channel — no raw ipcRenderer exposed.

/** One live agent pane as TERMINAL_AGENT_PANES reports it (and the 2 s poll
 *  packs it — shared/agent-panes-wire). */
export interface AgentPaneWireRow {
  availability?: import('../shared/agent-visible-status').AgentAvailability
  /** 701: set when the agent's own status report says limit or sign-in (never a question or a permission). */
  reportBlock?: import('../shared/agent-visible-status').ReportBlock
  sessionId: string
  tabId: string
  paneId: string
  projectId: string | null
  projectName: string | null
  title: string
  displayName?: string | null
  agentIdentity?: import('../shared/splitTree').LeafNode['agentIdentity']
  provider?: 'claude' | 'codex' | 'antigravity'
  nativeSessionId?: string | null
  activity?: AgentActivitySnapshot
  lastOutputAt?: number
  dialog?: string
  dialogSince?: number
  /** Sidebar group (Lead, Backend, …) or null. */
  group?: string | null
  /** GAPS 10: pane id of the agent that spawned this one, or null. */
  spawnedBy?: string | null
  state: 'starting' | 'working' | 'blocked' | 'awaiting' | 'idle' | 'monitoring' | 'unknown' | 'gone'
  /** Restart-resume (D38): the restart cut this pane's turn off. */
  interrupted?: Pick<import('../shared/restart-resume').InterruptedAgent, 'cutAt' | 'reason' | 'run' | 'continue'>
}

const api = {
  windowsPty: process.platform === 'win32'
    ? { backend: 'conpty' as const, buildNumber: Number(process.getSystemVersion().split('.')[2]) || undefined }
    : undefined,
  storage: {
    workerTrees: () => ipcRenderer.invoke(IPC.WORKER_TREES_RECLAIM, { action: 'list' }) as Promise<import('../shared/worker-tree-reclaim').ReclaimPreview[]>,
    reclaimPreview: (tree: string) => ipcRenderer.invoke(IPC.WORKER_TREES_RECLAIM, { action: 'preview', tree }) as Promise<import('../shared/worker-tree-reclaim').ReclaimPreview>,
    reclaimExecute: (tree: string, token: string) => ipcRenderer.invoke(IPC.WORKER_TREES_RECLAIM, { action: 'execute', tree, token }) as Promise<import('../shared/worker-tree-reclaim').ReclaimResult>,
    status: () => ipcRenderer.invoke(STORAGE_SETTINGS_IPC, { action: 'status' }) as Promise<StorageSettingsStatus>,
    setEnabled: (enabled: boolean) => ipcRenderer.invoke(STORAGE_SETTINGS_IPC, { action: 'setEnabled', enabled }) as Promise<StorageSettingsStatus>,
  },
  transcriptArchive: {
    status: () => ipcRenderer.invoke(TRANSCRIPT_ARCHIVE_IPC, { action: 'status' }) as Promise<{ status: TranscriptArchiveStatus; policy: TranscriptArchivePolicy }>,
    setPolicy: (policy: Partial<TranscriptArchivePolicy>) => ipcRenderer.invoke(TRANSCRIPT_ARCHIVE_IPC, { action: 'policy', policy }) as Promise<TranscriptArchivePolicy>,
    dryRun: () => ipcRenderer.invoke(TRANSCRIPT_ARCHIVE_IPC, { action: 'dryRun' }) as Promise<TranscriptArchiveCandidate[]>,
    restore: (tabId: string, paneId: string) => ipcRenderer.invoke(TRANSCRIPT_ARCHIVE_IPC, { action: 'restore', tabId, paneId }) as Promise<{ restored: number }>,
  },
  /** 487: the founder's 30 s performance snapshot (Workspace Health). Started only by its button. */
  perfSnapshot: {
    status: () => ipcRenderer.invoke(PERF_SNAPSHOT_IPC, { action: 'status' }) as Promise<PerfSnapshotStatus>,
    start: () => ipcRenderer.invoke(PERF_SNAPSHOT_IPC, { action: 'start' }) as Promise<PerfSnapshotStartResult>,
    reveal: () => ipcRenderer.invoke(PERF_SNAPSHOT_IPC, { action: 'reveal' }) as Promise<{ ok: boolean }>,
    onStatus: (cb: (status: PerfSnapshotStatus) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, status: PerfSnapshotStatus) => cb(status)
      ipcRenderer.on(PERF_SNAPSHOT_STATUS_EVENT, handler)
      return () => { ipcRenderer.removeListener(PERF_SNAPSHOT_STATUS_EVENT, handler) }
    },
  },
  // System
  getPath: (name: 'home' | 'userData' | 'documents') =>
    ipcRenderer.invoke(IPC.APP_GET_PATH, name) as Promise<string>,
  openDirectoryDialog: (params?: { defaultPath?: string; title?: string }) =>
    ipcRenderer.invoke(IPC.DIALOG_OPEN_DIRECTORY, params) as Promise<string | null>,
  openImageDialog: (params?: { defaultPath?: string; title?: string }) =>
    ipcRenderer.invoke(IPC.DIALOG_OPEN_IMAGE, params) as Promise<string | null>,
  openFileDialog: (params?: { defaultPath?: string; title?: string }) =>
    ipcRenderer.invoke(IPC.DIALOG_OPEN_FILE, params) as Promise<string | null>,
  /** 454: the window's zoom (View → Zoom In / Out). Chromium divides wheel deltas by it, and the
   *  terminal undoes that to tell a mouse notch from a trackpad. */
  zoomFactor: (): number => webFrame.getZoomFactor(),

  // Licensing (trial + one-time purchase; UI/enforcement flag-gated in main)
  license: {
    status: () =>
      ipcRenderer.invoke(IPC.LICENSE_STATUS) as Promise<
        import('../shared/license').LicenseStatus
      >,
    activate: (key: string) =>
      ipcRenderer.invoke(IPC.LICENSE_ACTIVATE, { key }) as Promise<
        | { ok: true; status: import('../shared/license').LicenseStatus }
        // `reason` is the machine-readable failure class; the sentence shown
        // to the human is built in the renderer from shared/license.ts copy.
        | {
            ok: false
            error: string
            reason: import('../shared/license').LicenseFailureReason
          }
      >,
  },

  // Saved SSH hosts
  sshHosts: {
    list: () =>
      ipcRenderer.invoke(IPC.SSH_HOSTS_LIST) as Promise<import('../shared/types').SshHost[]>,
    save: (params: {
      id?: string
      host: Omit<import('../shared/types').SshHost, 'id' | 'createdAt' | 'updatedAt'>
    }) => ipcRenderer.invoke(IPC.SSH_HOSTS_SAVE, params) as Promise<import('../shared/types').SshHost>,
    delete: (id: string) =>
      ipcRenderer.invoke(IPC.SSH_HOSTS_DELETE, { id }) as Promise<{ ok: boolean }>,
  },

  // Domains
  listDomains: (opts?: { includeArchived?: boolean }) =>
    ipcRenderer.invoke(IPC.DOMAINS_LIST, opts),
  createDomain: (params: { name: string; parentId?: string; icon?: string; projectPath?: string }) =>
    ipcRenderer.invoke(IPC.DOMAINS_CREATE, params),
  setDomainColor: (params: { domainId: string; colorId: string | null }) =>
    ipcRenderer.invoke(IPC.DOMAINS_SET_COLOR, params) as Promise<{ ok: true }>,
  detectDomainIcon: (params: { domainId: string }) =>
    ipcRenderer.invoke(IPC.DOMAINS_DETECT_ICON, params) as Promise<{
      ok: boolean
      dataUrl: string | null
    }>,
  setDomainIcon: (params: { domainId: string; path: string }) =>
    ipcRenderer.invoke(IPC.DOMAINS_SET_ICON, params) as Promise<{
      ok: boolean
      error?: string
    }>,
  listIssues: (params: { domainId: string; state?: 'open' | 'closed' | 'all'; force?: boolean }) =>
    ipcRenderer.invoke(IPC.ISSUES_LIST, params) as Promise<import('../shared/issues').IssueListResult>,
  /** Login of the signed-in `gh` user, or null. Drives the issue views'
   *  "mine + unassigned" default filter. */
  getIssuesUser: () => ipcRenderer.invoke(IPC.ISSUES_CURRENT_USER) as Promise<string | null>,
  previewStat: (path: string) =>
    ipcRenderer.invoke(IPC.PREVIEW_STAT, { path }) as Promise<{ mtimeMs: number; size: number } | null>,
  listGalleryImages: (dir: string) =>
    ipcRenderer.invoke(IPC.GALLERY_LIST_IMAGES, { dir }) as Promise<
      { ok: true; files: string[] } | { ok: false; error: string }
    >,

  // Founder's daily log
  daily: {
    list: (date: string) =>
      ipcRenderer.invoke(IPC.DAILY_LIST, { date }) as Promise<import('../shared/types').DailyTodo[]>,
    summary: (from: string, to: string) =>
      ipcRenderer.invoke(IPC.DAILY_SUMMARY, { from, to }) as Promise<
        import('../shared/types').DailySummaryDay[]
      >,
    add: (params: { date: string; text: string; done?: boolean }) =>
      ipcRenderer.invoke(IPC.DAILY_ADD, params) as Promise<import('../shared/types').DailyTodo>,
    update: (params: { id: string; text?: string; done?: boolean }) =>
      ipcRenderer.invoke(IPC.DAILY_UPDATE, params) as Promise<{ ok: boolean }>,
    delete: (id: string) => ipcRenderer.invoke(IPC.DAILY_DELETE, { id }) as Promise<{ ok: boolean }>,
    onChanged: (cb: () => void) => {
      const handler = () => cb()
      ipcRenderer.on(IPC.DAILY_CHANGED, handler)
      return () => { ipcRenderer.removeListener(IPC.DAILY_CHANGED, handler) }
    },
  },
  updateDomain: (params: {
    domainId: string
    name?: string
    projectPath?: string | null
    description?: string | null
    isActive?: boolean
    defaultPaneKind?: 'shell' | 'claude' | 'codex' | 'antigravity' | 'ssh' | null
    muteToasts?: boolean
    defaultSshHost?: string | null
    defaultTmuxSession?: string | null
    ntfyTopic?: string | null
    pinOrder?: number
    trashedAt?: string | null
  }) => ipcRenderer.invoke(IPC.DOMAINS_UPDATE, params) as Promise<{ ok: true }>,
  deleteDomain: (params: { domainId: string; hard?: boolean }) =>
    ipcRenderer.invoke(IPC.DOMAINS_DELETE, params) as Promise<{ ok: true }>,
  /** 383 r2: what this project could move into (its folder is a git worktree of that project's repository), or what it was moved into. */
  worktreeMergeInfo: (params: { domainId: string }) =>
    ipcRenderer.invoke(IPC.DOMAINS_WORKTREE_INFO, params) as Promise<{ canMerge: { ownerId: string; ownerName: string; worktree: string } | null; merged: { ownerId: string; ownerName: string } | null }>,
  /** 383 r2: move the project into its repository's project (`undo`: move it back). The human's click only. */
  worktreeMerge: (params: { domainId: string; undo?: boolean }) =>
    ipcRenderer.invoke(IPC.DOMAINS_WORKTREE_MERGE, params) as Promise<{ ok: true; projectId: string; parentId: string; parentName: string; tabs: number } | { ok: false; error: string }>,
  revealInFinder: (path: string) =>
    ipcRenderer.invoke(IPC.SHELL_REVEAL_IN_FINDER, { path }) as Promise<{ ok: true }>,
  quickLook: (path: string) =>
    ipcRenderer.invoke(IPC.SHELL_QUICK_LOOK, { path }) as Promise<{ ok: boolean }>,
  /** Route a path to the system default app (Preview for images, default
   *  editor for text, Finder for dirs). Use for plain link clicks in the
   *  terminal — matches iTerm's Cmd+Click. */
  openPath: (path: string) =>
    ipcRenderer.invoke(IPC.SHELL_OPEN_PATH, { path }) as Promise<{ ok: boolean; error?: string }>,
  /** Read a text file for the Preview view. Same safety as openPath plus
   *  a 4 MB size cap. Returns `{ok:false, error}` on any rejection. */
  readTextFile: (path: string) =>
    ipcRenderer.invoke(IPC.SHELL_READ_TEXT_FILE, { path }) as Promise<
      { ok: true; text: string; size: number } | { ok: false; error: string }
    >,
  openExternalUrl: (url: string) =>
    ipcRenderer.invoke(IPC.SHELL_OPEN_EXTERNAL_URL, { url }) as Promise<{ ok: boolean; error?: string }>,
  toastAction: (params: { toastId: string; action: string }) =>
    // 438 r2: a Needs-you clearing action's `reason` says why it did not happen.
    ipcRenderer.invoke(IPC.TOAST_ACTION, params) as Promise<{ ok: boolean; reason?: string }>,
  openExternalTerminal: (cwd: string) =>
    ipcRenderer.invoke(IPC.SHELL_OPEN_EXTERNAL_TERMINAL, { cwd }) as Promise<{
      ok: boolean
      used?: string
      error?: string
    }>,
  openInEditor: (path: string, opts?: { line?: number; col?: number; editorId?: string }) =>
    ipcRenderer.invoke(IPC.SHELL_OPEN_IN_EDITOR, { path, ...opts }) as Promise<{
      ok: boolean
      used?: string
      error?: string
    }>,
  /** GUI editors detected on this machine, for the Preview "Open in…" picker. */
  listEditors: () =>
    ipcRenderer.invoke(IPC.EDITORS_LIST) as Promise<{ editors: { id: string; name: string }[] }>,
  /** `maxBytes` bounds what the renderer has to PARSE. Omit it for the full
   *  journal (the ⌘⇧↑ history overlay); the pane's first open passes a small
   *  cap so first paint isn't a multi-hundred-ms synchronous burst. */
  /** Forget which panes were used recently. Clears the interaction stamps —
   *  that record IS the Recent list — and returns how many tabs were affected. */
  clearRecent: () => ipcRenderer.invoke(IPC.RECENT_CLEAR) as Promise<{ cleared: number }>,
  readScrollback: (paneId: string, maxBytes?: number) =>
    ipcRenderer.invoke(IPC.SCROLLBACK_READ, { paneId, maxBytes }) as Promise<{ data: string }>,

  // Tasks
  listTasks: (params?: { domainId?: string }) => ipcRenderer.invoke(IPC.TASKS_LIST, params),
  createTask: (params: {
    domainId: string
    title: string
    column?: string
    executor?: 'human' | 'agent' | 'either'
  }) => ipcRenderer.invoke(IPC.TASKS_CREATE, params),
  updateTask: (params: {
    id: string
    title?: string
    status?: string
    column?: string
    columnPosition?: number
    claudePaneId?: string | null
    executor?: 'human' | 'agent' | 'either'
  }) => ipcRenderer.invoke(IPC.TASKS_UPDATE, params),
  deleteTask: (params: { id: string }) => ipcRenderer.invoke(IPC.TASKS_DELETE, params),

  // Terminals (Phase 1)
  createTerminal: (params: {
    cwd: string
    shell?: string
    ssh?: string[]
    domainId?: string
    autoCommand?: string
    kind?: 'shell' | 'ssh' | 'claude' | 'codex' | 'antigravity'
    /** Defer `autoCommand` until a TerminalPane subscribes and calls
     *  triggerTerminalAutoCommand — keeps the spawn echo inside the covered
     *  pane so the "Starting Claude…" curtain masks it. */
    deferAutoCommand?: boolean
    /** Claude account profile (S4); omitted = the default for new agents. */
    accountProfileId?: string
  }) => ipcRenderer.invoke(IPC.TERMINAL_CREATE, params) as Promise<string>,

  // (legacy terminal-tabs:* persistence API removed — see TabStore)

  // Claude session discovery
  listClaudeSessions: (params?: { limit?: number }) =>
    ipcRenderer.invoke(IPC.CLAUDE_SESSIONS_LIST, params) as Promise<Array<{
      sessionId: string
      cwd: string
      createdAt: string
      lastActiveAt: string
      preview: string
      messageCount: number
      filePath: string
      /** Which agent recorded this session — 'claude' | 'codex' | 'antigravity' | ... */
      agent?: string
    }>>,
  listActiveClaudeProcesses: () =>
    ipcRenderer.invoke(IPC.CLAUDE_PROCESSES_LIST) as Promise<Array<{
      /** Adapter name: 'claude' | 'codex' | 'antigravity' | future agents. Older
       *  renderers that ignore this still get every entry. */
      agent: string
      pid: number
      cwd: string | null
      ppid: number | null
      command: string
      sessionId?: string | null
      /** True when this process descends from the HW main pid. The
       *  agents pill uses this to bucket workspace vs external; older
       *  main binaries omit it (the renderer falls back to sessionId
       *  dedup in that case). */
      workspaceOwned?: boolean
      /** Session `.jsonl` mtime (ms) — when this agent's conversation was
       *  last written to. Drives most-recently-active ordering. */
      lastActivityMs?: number | null
    }>>,
  listAgentAdapters: (opts?: { refresh?: boolean }) =>
    ipcRenderer.invoke(IPC.AGENTS_LIST_ADAPTERS, opts) as Promise<Array<{
      name: string
      displayName: string
      available: boolean
      binaryPath: string | null
    }>>,
  claudeStatsSummary: (opts?: { sinceDay?: string; cwdPrefix?: string }) =>
    ipcRenderer.invoke(IPC.CLAUDE_STATS_SUMMARY, opts) as Promise<{
      /** Priced turns only; `unpricedTurns` are left out (unknown model: "price unknown"). */
      totalCostUsd: number
      unpricedTurns: number
      totalInputTokens: number
      totalOutputTokens: number
      totalCacheReadTokens: number
      totalCacheWriteTokens: number
      totalTurns: number
      byProject: Array<{
        cwd: string
        costUsd: number
        inputTokens: number
        outputTokens: number
        cacheReadTokens: number
        cacheWriteTokens: number
        turns: number
        unpricedTurns: number
        byFamily: Record<'opus' | 'sonnet' | 'haiku' | 'other', number>
      }>
      byDay: Array<{ day: string; costUsd: number; turns: number; unpricedTurns: number }>
      byFamily: Record<'opus' | 'sonnet' | 'haiku' | 'other', number>
    }>,
  killClaudeProcess: (pid: number) =>
    ipcRenderer.invoke(IPC.CLAUDE_KILL_PROCESS, { pid }) as Promise<boolean>,
  /** For a pane our app is currently hosting, look up the Claude conversation
   *  id the underlying process is in. Returns null if not a claude pane or
   *  lsof can't see the open jsonl. */
  resolveClaudeSessionForPane: (ptySessionId: string, cwd?: string) =>
    ipcRenderer.invoke(IPC.CLAUDE_RESOLVE_SESSION_FOR_PANE, { ptySessionId, cwd }) as Promise<string | null>,
  /** External (HTTP/MCP) request to open a new tab around an already-spawned
   *  PTY. LEGACY — replaced by the `tabs.*` API below. Kept until renderer is
   *  fully migrated. */
  onTabRemoteOpen: (
    cb: (payload: {
      tabId: string
      paneId: string
      sessionId: string
      domainId: string | null
      cwd: string
      kind: 'shell' | 'claude' | 'codex' | 'antigravity' | 'ssh'
      title: string
    }) => void,
  ) => {
    const handler = (_e: Electron.IpcRendererEvent, payload: Parameters<typeof cb>[0]) =>
      cb(payload)
    ipcRenderer.on(IPC.TAB_REMOTE_OPEN, handler)
    return () => { ipcRenderer.removeListener(IPC.TAB_REMOTE_OPEN, handler) }
  },

  /** ── Authoritative TabStore API ──
   *  Main is the single source of truth. Use `tabs.snapshot()` once on
   *  mount, then listen to `tabs.onChange()` for diff broadcasts. Each
   *  mutation method is fire-and-forget — the renderer should NOT
   *  optimistically update its own store; wait for the broadcast and
   *  reconcile via `tabs.get(id)`. */
  tabs: {
    snapshot: () =>
      ipcRenderer.invoke(IPC.TABS_SNAPSHOT) as Promise<{
        tabs: Record<string, unknown>
        tabsByDomain: Record<string, string[]>
        activeTabByDomain: Record<string, string | null>
      }>,
    get: (id: string) =>
      ipcRenderer.invoke(IPC.TABS_GET, { id }) as Promise<unknown | null>,
    getMany: (ids: string[]) =>
      ipcRenderer.invoke(IPC.TABS_GET_MANY, { ids }) as Promise<Record<string, unknown | null>>,
    onBatchChange: (cb: (changes: { id: string; kind: 'added' | 'updated' | 'removed' }[]) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, changes: Parameters<typeof cb>[0]) => cb(changes)
      ipcRenderer.on(IPC.TABS_CHANGED, handler)
      return () => { ipcRenderer.removeListener(IPC.TABS_CHANGED, handler) }
    },
    onChange: (
      cb: (change: { id: string; kind: 'added' | 'updated' | 'removed' }) => void,
    ) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: Parameters<typeof cb>[0]) =>
        cb(payload)
      ipcRenderer.on(IPC.TAB_CHANGED, handler)
      return () => { ipcRenderer.removeListener(IPC.TAB_CHANGED, handler) }
    },
    /** 514: archive-tier / main-lead stamps, one projection per touched tab (shared/tab-tiers), never inside rows. */
    onTiersChanged: (cb: (tiers: TabTiers[]) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, tiers: TabTiers[]) => cb(tiers)
      ipcRenderer.on(IPC.TABS_TIERS_CHANGED, handler)
      return () => { ipcRenderer.removeListener(IPC.TABS_TIERS_CHANGED, handler) }
    },

    // Mutations — all fire and forget; broadcast is the canonical signal.
    add: (params: {
      sessionId: string
      domainId: string | null
      cwd: string
      title: string
      paneKind?: import('../shared/splitTree').PaneKind
      region?: string
      /** For a region tab: the MAIN tab whose dock it belongs to. */
      ownerTabId?: string
      /** Caller-supplied ids so the renderer can activate the new tab
       *  immediately instead of waiting on the change broadcast. */
      tabId?: string
      paneId?: string
      /** Persist the resumed conversation id on the leaf so restore uses
       *  `claude --resume <id>` (see tab-store.addTab). */
      claudeSessionId?: string
      /** Codex analog — persist so restore uses `codex resume <id>`. */
      codexSessionId?: string
    }) => ipcRenderer.invoke(IPC.TABS_ADD, params),
    splitPane: (params: {
      tabId: string
      paneId: string
      direction: 'right' | 'down'
      newSessionId: string
      newPaneKind?: import('../shared/splitTree').PaneKind
      newCwd?: string
    }) => ipcRenderer.invoke(IPC.TABS_SPLIT_PANE, params),
    closePane: (params: { tabId: string; paneId: string }) =>
      ipcRenderer.invoke(IPC.TABS_CLOSE_PANE, params),
    remove: (tabId: string) => ipcRenderer.invoke(IPC.TABS_REMOVE, { tabId }),
    reopenLast: () =>
      ipcRenderer.invoke(IPC.TABS_REOPEN_LAST) as Promise<{
        tabId: string
        domainId: string | null
      } | null>,
    replaceTree: (params: { tabId: string; tree: unknown; activePaneId: string }) =>
      ipcRenderer.invoke(IPC.TABS_REPLACE_TREE, params),
    /** `source` distinguishes the human focusing a tab from an agent or a
     *  boot restore doing it — only the human's counts as engagement. */
    setActiveTab: (domainId: string | null, tabId: string, source?: string) =>
      ipcRenderer.invoke(IPC.TABS_SET_ACTIVE_TAB, { domainId, tabId, source }),
    setActivePane: (tabId: string, paneId: string) =>
      ipcRenderer.invoke(IPC.TABS_SET_ACTIVE_PANE, { tabId, paneId }),
    rename: (tabId: string, title: string) =>
      ipcRenderer.invoke(IPC.TABS_RENAME, { tabId, title }),
    renameByUser: (tabId: string, title: string) =>
      ipcRenderer.invoke(IPC.TABS_RENAME_BY_USER, { tabId, title }),
    setPaneTitle: (tabId: string, paneId: string, title: string) =>
      ipcRenderer.invoke(IPC.TABS_SET_PANE_TITLE, { tabId, paneId, title }),
    setColor: (tabId: string, colorId: string | null) =>
      ipcRenderer.invoke(IPC.TABS_SET_COLOR, { tabId, colorId }),
    setGroup: (tabId: string, group: string | null) =>
      ipcRenderer.invoke(IPC.TABS_SET_GROUP, { tabId, group }),
    /** Fleet membership for a single pane. fleetId null clears it; role
     *  defaults to 'worker' when a fleetId is given. */
    setFleet: (
      tabId: string,
      paneId: string,
      fleetId: string | null,
      role?: 'chief' | 'worker',
    ) => ipcRenderer.invoke(IPC.TABS_SET_FLEET, { tabId, paneId, fleetId, role }),
    /** Tile a fleet (chief + workers) into one tab. Resolves { ok, tabId? }. */
    tileFleet: (fleetId: string) =>
      ipcRenderer.invoke(IPC.FLEET_TILE, { fleetId }) as Promise<{ ok: boolean; tabId?: string }>,
    /** A3 (358): the terminal grid's size and cell, so Tile fleet keeps every pane readable. Fire-and-forget. */
    reportGridArea: (area: { widthPx: number; heightPx: number; cellWidthPx: number; cellHeightPx: number }) =>
      ipcRenderer.send(IPC.TERMINAL_GRID_AREA, area),
    /** User rename of a single pane (leaf). Pass null to clear. When the
     *  pane is the sole leaf in its tab, the rename propagates to the tab
     *  title and marks it user-renamed (so dynamic titles stop fighting it). */
    renamePane: (tabId: string, paneId: string, title: string | null) =>
      ipcRenderer.invoke(IPC.TABS_RENAME_PANE, { tabId, paneId, title }),
    /** User-supplied palette color for a single pane. Null clears it. */
    setPaneColor: (tabId: string, paneId: string, colorId: string | null) =>
      ipcRenderer.invoke(IPC.TABS_SET_PANE_COLOR, { tabId, paneId, colorId }),
    reorder: (domainId: string | null, tabIds: string[]) =>
      ipcRenderer.invoke(IPC.TABS_REORDER, { domainId, tabIds }),
    mergeIntoPane: (params: {
      sourceTabId: string
      targetTabId: string
      targetPaneId: string
      direction: 'right' | 'down'
      placement: 'before' | 'after'
    }) => ipcRenderer.invoke(IPC.TABS_MERGE_INTO_PANE, params),
    /** Eject a single pane out of its split into a brand-new tab (undo an
     *  accidental drag-merge). The pane's PTY is preserved. Resolves to the
     *  new tab so the caller can navigate to it, or null if the pane is
     *  already alone in its tab (nothing to eject). */
    ejectPane: (tabId: string, paneId: string) =>
      ipcRenderer.invoke(IPC.TABS_EJECT_PANE, { tabId, paneId }) as Promise<{
        newTab: { id: string; domainId: string | null }
      } | null>,
    captureClaudeSessions: () =>
      ipcRenderer.invoke(IPC.TABS_CAPTURE_CLAUDE_SESSIONS) as Promise<void>,
    moveToDomain: (tabId: string, targetDomainId: string | null) =>
      ipcRenderer.invoke(IPC.TABS_MOVE_TO_DOMAIN, { tabId, targetDomainId }),
    respawnPane: (tabId: string, paneId: string) =>
      ipcRenderer.invoke(IPC.TABS_RESPAWN_PANE, { tabId, paneId }) as Promise<void>,
    /** Flag a pane as exited (keeps the tab, shows the "retry" UI) instead of
     *  removing it. Used when an agent pane's PTY dies abnormally so a
     *  resumable Claude conversation isn't silently destroyed. */
    markPaneExited: (tabId: string, paneId: string) =>
      ipcRenderer.invoke(IPC.TABS_MARK_PANE_EXITED, { tabId, paneId }) as Promise<void>,
    /** Archive a pane: release its PTY and process, keep the pane. Refused
     *  (outcome 'skipped', with reasons) for a pane the archive GC must keep. */
    archivePane: (tabId: string, paneId: string) =>
      ipcRenderer.invoke(IPC.TABS_ARCHIVE_PANE, { tabId, paneId }) as Promise<ArchiveOutcome>,
    /** Spawn a fresh PTY for an archived pane; its resume fires when the
     *  TerminalPane mounts (spawn curtain, no journal replay). */
    unarchivePane: (tabId: string, paneId: string) =>
      ipcRenderer.invoke(IPC.TABS_UNARCHIVE_PANE, { tabId, paneId }) as Promise<{ ok: boolean; sessionId?: string; error?: string }>,
    /** 709: who holds the live-agent slots and why (the queued tally's read-only hover). */
    slotHolds: () =>
      ipcRenderer.invoke(IPC.TABS_SLOT_HOLDS) as Promise<import('../shared/slot-holds').SlotHolds>,
    /** 308: the human selected or opened a held pane's map card: a reveal, as a click on its tab is (origin=human). */
    revealPane: (paneId: string) =>
      ipcRenderer.invoke(IPC.TABS_REVEAL_PANE, { paneId }) as Promise<{ ok: boolean; action: 'restore' | 'started' | 'queued' | 'none'; error?: string }>,
    /** 645 r2: every pane pinned on Home (localStorage lives here, the Archived tier in main): reported at start and on change. */
    reportMapPins: (paneIds: string[]) =>
      ipcRenderer.invoke(IPC.TABS_MAP_PINNED_PANES, { paneIds }) as Promise<{ ok: boolean; pinned: number }>,
    /** 375: Open on a Needs-you item whose asker's pane is asleep or closed: wakes or resumes it, else opens its
     *  transcript and names who acts on the answer. Never a silent no-op: every result carries a note. */
    openAsker: (target: import('../shared/needs-you-asker').AskerTarget) =>
      ipcRenderer.invoke(IPC.TABS_OPEN_ASKER, target) as Promise<import('../shared/needs-you-asker').AskerOpenResult>,
    /** Turn a pane's keep-alive on or off. paneId null = every pane in the tab. */
    setKeepAlive: (tabId: string, paneId: string | null, on: boolean, reason?: string) =>
      ipcRenderer.invoke(IPC.TABS_SET_KEEP_ALIVE, { tabId, paneId, on, reason }) as Promise<{ ok: boolean; error?: string }>,
    /** Kill the running PTY in this pane and respawn it with the same
     *  params (cwd, paneKind, claudeSessionId). Distinct from respawnPane
     *  which is the post-failure retry path. Wired to the pane right-click
     *  "Restart pane" item. */
    restartPane: (tabId: string, paneId: string) =>
      ipcRenderer.invoke(IPC.TABS_RESTART_PANE, { tabId, paneId }) as Promise<void>,
    /** Restart every pane in a tab. Wired to the tab right-click. */
    restartTab: (tabId: string) =>
      ipcRenderer.invoke(IPC.TABS_RESTART_TAB, { tabId }) as Promise<void>,
    /** Restart every claude/codex pane across all tabs — re-themes running
     *  agents after a light↔dark switch. Returns how many were restarted. */
    restartAgentPanes: () =>
      ipcRenderer.invoke(IPC.TABS_RESTART_AGENT_PANES) as Promise<{ restarted: number }>,
    /** Persist a branch's split ratio after a manual drag-resize. */
    setBranchRatio: (tabId: string, branchId: string, ratioA: number) =>
      ipcRenderer.invoke(IPC.TABS_SET_BRANCH_RATIO, { tabId, branchId, ratioA }) as Promise<void>,
    /** Create a tab hosting a view pane (React component, no PTY). */
    createViewPane: (params: {
      viewKind: string
      domainId: string | null
      title?: string
      cwd?: string
      initialState?: Record<string, unknown>
      /** Layout region — 'right' puts the tab in the right-side dock. */
      region?: string
      /** For a region tab: the MAIN tab whose dock it belongs to. */
      ownerTabId?: string
    }) =>
      ipcRenderer.invoke(IPC.TABS_CREATE_VIEW_PANE, params) as Promise<{ id: string; title: string }>,
    /** Shallow-patch a view leaf's persisted viewState. */
    updateViewState: (tabId: string, paneId: string, patch: Record<string, unknown>) =>
      ipcRenderer.invoke(IPC.TABS_UPDATE_VIEW_STATE, { tabId, paneId, patch }) as Promise<void>,
    openViewBeside: (params: {
      tabId: string
      paneId: string
      viewKind: string
      viewState: Record<string, unknown>
    }) =>
      ipcRenderer.invoke(IPC.TABS_OPEN_VIEW_BESIDE, params) as Promise<{
        tabId: string
        paneId: string
      } | null>,
    /** Open (or jump to) a file preview in a layout region — the right panel. */
    openPreviewInRegion: (params: {
      path: string
      region?: string
      line?: number
      domainId?: string | null
      /** MAIN tab this preview belongs to; the dock shows one owner at a time. */
      ownerTabId?: string
    }) =>
      ipcRenderer.invoke(IPC.TABS_OPEN_PREVIEW_IN_REGION, params) as Promise<{
        tabId: string
        paneId: string
        reused: boolean
      }>,
  },

  // Plan files (per-project PLAN.md)
  plan: {
    load: (path: string) =>
      ipcRenderer.invoke(IPC.PLAN_LOAD, { path }) as Promise<string | null>,
    save: (path: string, content: string) =>
      ipcRenderer.invoke(IPC.PLAN_SAVE, { path, content }) as Promise<boolean>,
    exists: (path: string) =>
      ipcRenderer.invoke(IPC.PLAN_EXISTS, { path }) as Promise<boolean>,
  },

  // Scan a directory for plausible project folders (used by the
  // onboarding wizard and the "+ Bulk add" flow).
  projects: {
    scan: (params?: { root?: string; maxDepth?: number }) =>
      ipcRenderer.invoke(IPC.PROJECTS_SCAN, params) as Promise<
        Array<{
          path: string
          name: string
          markers: string[]
          hasPlanFile: boolean
          hasClaudeMd: boolean
        }>
      >,
    // Resolve + check the scan root (the real path scanning would use, and
    // whether it exists) so the empty-state can show the path and tell a
    // missing folder apart from an empty one.
    scanRootInfo: (params?: { root?: string }) =>
      ipcRenderer.invoke(IPC.PROJECTS_SCAN_ROOT_INFO, params) as Promise<{
        root: string
        exists: boolean
      }>,
  },

  // General settings
  settings: {
    get: () => ipcRenderer.invoke(IPC.SETTINGS_GET) as Promise<{
      railway: { hasToken: boolean; hasWebhookSecret: boolean }
      general: { roleModels?: import('../shared/agent-model').RoleModels; scanRoot: string | null; codexAutoReview: boolean; agentApprovals: Record<ApprovalAgent, ApprovalMode>; agentInbox?: { idleRedeliverMin: number } }
      notifications: {
        nativeEnabled: boolean
        minSeverity: 'info' | 'warn' | 'error'
        agentRelationships?: Record<string, 'user' | 'auto'>
        agentModes?: Record<string, 'auto' | 'follow' | 'quiet'>
        muteAll: boolean
      }
      ui: {
        recentVisibleRows: number
        revealActiveInProjects: boolean
        revealActiveInRecent: boolean
        sidebarAutoCollapse: boolean
        recentSort: 'stable' | 'interaction' | 'activity'
        projectsSort: 'manual' | 'name' | 'activity' | 'attention'
        recentSortReversed: boolean
        projectsSortReversed: boolean
        showGroupsInTabStrip: boolean
      }
      session: { lastFocusedDomainId: string | null }
      performance: {
        heavyMemoryFloorPercent?: number
        liveAgentBudget: number
        idleSuspendMinutes: number
        scrollbackMB: number
      }
      restore?: { autoContinueInterrupted: boolean; autoResumeScheduledGraphNodes: boolean; keepAwakeOnPower: boolean }
      /** 319: minutes idle before an agent sleeps; hours asleep (nothing open) before it is archived. */
      archive?: { autoArchive: boolean; archiveIdleMinutes: number; archiveTierHours: number }
    }>,
    /** Persist UI prefs. The Recent drag handle writes through here too, so the
     *  handle and the settings field are one value. */
    setUi: (patch: {
      recentVisibleRows?: number
      revealActiveInProjects?: boolean
      revealActiveInRecent?: boolean
      sidebarAutoCollapse?: boolean
      recentSort?: 'stable' | 'interaction' | 'activity'
      projectsSort?: 'manual' | 'name' | 'activity' | 'attention'
      recentSortReversed?: boolean
      projectsSortReversed?: boolean
      showGroupsInTabStrip?: boolean
    }) =>
      ipcRenderer.invoke(IPC.SETTINGS_SET_UI, patch) as Promise<{ ok: true }>,
    setPerformance: (patch: {
      heavyMemoryFloorPercent?: number
      liveAgentBudget?: number
      idleSuspendMinutes?: number
      scrollbackMB?: number
    }) =>
      ipcRenderer.invoke(IPC.SETTINGS_SET_PERFORMANCE, patch) as Promise<{ ok: true }>,
    setArchive: (patch: { archiveIdleMinutes?: number; archiveTierHours?: number }) =>
      ipcRenderer.invoke(IPC.SETTINGS_SET_ARCHIVE, patch) as Promise<{ autoArchive: boolean; archiveIdleMinutes: number; archiveTierHours: number }>,
    setRestore: (patch: { autoContinueInterrupted?: boolean; autoResumeScheduledGraphNodes?: boolean; keepAwakeOnPower?: boolean }) =>
      ipcRenderer.invoke(IPC.SETTINGS_SET_RESTORE, patch) as Promise<{ autoContinueInterrupted: boolean; autoResumeScheduledGraphNodes: boolean; keepAwakeOnPower: boolean }>,
    /** WS-027 r8: minutes a touched pane must be quiet before a parked message is typed; 0 = never. */
    setIdleRedeliver: (minutes: number) =>
      ipcRenderer.invoke(IPC.SETTINGS_SET_IDLE_REDELIVER, { minutes }) as Promise<{ idleRedeliverMin: number }>,
    setRoleModel: (role: import('../shared/agent-model').ModelRole, model: string) => ipcRenderer.invoke('settings:role-model', { role, model }),
    setAgentApproval: (agent: ApprovalAgent, mode: ApprovalMode) => ipcRenderer.invoke(IPC.AGENT_APPROVAL, { agent, mode }),
    /** T-65DHC7: the approvals helper's model: the default and, with a project, its override (null = follows the default). */
    getApprovalHelperModel: (projectId?: string) => ipcRenderer.invoke(IPC.APPROVAL_HELPER_MODEL_GET, { projectId }) as Promise<{ model: import('../shared/agent-model').HelperModel; project: import('../shared/agent-model').HelperModel | null }>,
    setApprovalHelperModel: (model: import('../shared/agent-model').HelperModel | null, projectId?: string) => ipcRenderer.invoke(IPC.APPROVAL_HELPER_MODEL_SET, { model, projectId }) as Promise<{ model: import('../shared/agent-model').HelperModel; project: import('../shared/agent-model').HelperModel | null }>,
    setCodexAutoReview: (enabled: boolean) => ipcRenderer.invoke(IPC.SETTINGS_CODEX_AUTO_REVIEW, { enabled }) as Promise<{ ok: true }>,
    /** 366: may this project's panes use the CLI's built-in subagents? Default false (refused by the PreToolUse hook). */
    getSubagentsAllowed: (projectId: string) => ipcRenderer.invoke(IPC.SETTINGS_GET_SUBAGENTS, { projectId }) as Promise<{ allowed: boolean }>,
    setSubagentsAllowed: (projectId: string, allowed: boolean) => ipcRenderer.invoke(IPC.SETTINGS_SET_SUBAGENTS, { projectId, allowed }) as Promise<{ allowed: boolean }>,
    /** 435 S8: does an agent-spawned worker in this project get its own git worktree? On by default for a git project. */
    getWorkVolume: (projectId: string) => ipcRenderer.invoke(IPC.WORK_VOLUME_GET, { projectId }) as Promise<'internal' | 'ssd' | null>,
    setWorkVolume: (projectId: string, volume: 'internal' | 'ssd') => ipcRenderer.invoke(IPC.WORK_VOLUME_SET, { projectId, volume }) as Promise<'internal' | 'ssd' | null>,
    getWorkerTreesMode: (projectId: string) => ipcRenderer.invoke(IPC.WORKER_TREES_GET_MODE, { projectId }) as Promise<{ mode: 'worktree' | 'shared'; byDefault: boolean } | null>,
    setWorkerTreesMode: (projectId: string, mode: 'worktree' | 'shared') => ipcRenderer.invoke(IPC.WORKER_TREES_SET_MODE, { projectId, mode }) as Promise<{ mode: 'worktree' | 'shared'; byDefault: boolean; superseded?: true; by?: number } | null>,
    setScanRoot: (path: string | null) =>
      ipcRenderer.invoke(IPC.SETTINGS_SET_SCAN_ROOT, { path }) as Promise<{ ok: true }>,
    setRailwayWebhookSecret: (secret: string | null) =>
      ipcRenderer.invoke(IPC.SETTINGS_SET_RAILWAY_WEBHOOK_SECRET, { secret }) as Promise<{
        ok: true
      }>,
    setNotifications: (patch: {
      agentRelationships?: Record<string, 'user' | 'auto'>
      nativeEnabled?: boolean
      minSeverity?: 'info' | 'warn' | 'error'
      agentModes?: Record<string, 'auto' | 'follow' | 'quiet'>
      muteAll?: boolean
    }) =>
      ipcRenderer.invoke(IPC.SETTINGS_SET_NOTIFICATIONS, patch) as Promise<{ ok: true }>,
    testNotification: () =>
      ipcRenderer.invoke(IPC.NOTIFICATIONS_TEST) as Promise<{ ok: true }>,
    /** 489 s2: learned "Not a question" rules, newest first, and Undo on one. */
    learnedNotAsk: () =>
      ipcRenderer.invoke(IPC.NEEDS_YOU_LEARNED_LIST) as Promise<import('../shared/needs-you-class').LearnedRuleRow[]>,
    forgetLearnedNotAsk: (agent: string, kind: string) =>
      ipcRenderer.invoke(IPC.NEEDS_YOU_LEARNED_FORGET, { agent, kind }) as Promise<{ ok: boolean }>,
    getMcpPaths: () =>
      ipcRenderer.invoke(IPC.SETTINGS_GET_MCP_PATHS) as Promise<{
        appPath: string
        mcpEntry: string
        mcpEntryDev: string
        nodeExecutable: string
      }>,
    /** F1: what Workspace would change in the user's Claude/Codex setup, and their answer. */
    getGlobalConfigConsent: (opts?: { recheck?: boolean }) =>
      ipcRenderer.invoke(IPC.GLOBAL_CONFIG_STATE, opts) as Promise<import('../shared/global-config-consent').GlobalConfigConsentState>,
    /** "Allow these changes": records consent, then installs. */
    allowGlobalConfig: (answer?: import('../shared/global-config-consent').GlobalConfigAnswer) =>
      ipcRenderer.invoke(IPC.GLOBAL_CONFIG_ALLOW, answer) as Promise<{ ok: boolean; message?: string; nodeMissing?: boolean; stale?: boolean }>,
    /** "Not now": records the answer; nothing is written. */
    declineGlobalConfig: (answer?: import('../shared/global-config-consent').GlobalConfigAnswer) =>
      ipcRenderer.invoke(IPC.GLOBAL_CONFIG_DECLINE, answer) as Promise<{ ok: boolean; message?: string; stale?: boolean }>,
    /** R2 round 2: true once, for the one window that shows the update question; main records it before answering. */
    claimConsentUpdate: () => ipcRenderer.invoke(IPC.GLOBAL_CONFIG_CLAIM_UPDATE) as Promise<boolean>,
    /** The undo: removes every Workspace entry (a .bak of each file first). */
    removeGlobalConfig: () => ipcRenderer.invoke(IPC.GLOBAL_CONFIG_REMOVE) as Promise<{ ok: boolean; message?: string }>,
    /** First run: the fictional sample project's folder (created on first call). */
    sampleProject: () => ipcRenderer.invoke(IPC.ONBOARDING_SAMPLE_PROJECT) as Promise<{ path: string; name: string }>,
    /** Inspect whether the workspace is wired into ~/.claude.json + hooks. */
    getClaudeInstallStatus: () =>
      ipcRenderer.invoke(IPC.CLAUDE_CONFIG_STATUS) as Promise<{
        mcp: 'installed' | 'not-installed' | 'error'
        hooks: 'installed' | 'not-installed' | 'error'
      }>,
    /** Idempotent merge of the workspace MCP entry into ~/.claude.json
     *  and (optionally) the Notification + Stop hooks into
     *  ~/.claude/settings.json. Writes a .bak before any change. */
    installIntoClaude: (params: { withHooks: boolean }) =>
      ipcRenderer.invoke(IPC.CLAUDE_CONFIG_INSTALL, params) as Promise<{
        mcp: { status: 'installed' | 'updated' | 'unchanged' | 'error'; message?: string }
        hooks: {
          status: 'installed' | 'updated' | 'unchanged' | 'skipped' | 'error'
          message?: string
        }
      }>,
    /** Inspect whether the workspace is wired into ~/.codex/config.toml,
     *  and whether the Codex CLI is even installed on this machine. */
    getCodexInstallStatus: () =>
      ipcRenderer.invoke(IPC.CODEX_CONFIG_STATUS) as Promise<{
        codexPresent: boolean
        mcp: 'installed' | 'not-installed' | 'error'
        notify: 'installed' | 'not-installed' | 'error'
      }>,
    /** Idempotent merge of the workspace MCP entry + notify shim into
     *  ~/.codex/config.toml. Writes a .bak before any change; no-ops
     *  when Codex isn't installed. */
    installIntoCodex: () =>
      ipcRenderer.invoke(IPC.CODEX_CONFIG_INSTALL) as Promise<{
        mcp: {
          status: 'installed' | 'updated' | 'unchanged' | 'skipped' | 'error'
          message?: string
        }
        notify: {
          status: 'installed' | 'updated' | 'unchanged' | 'skipped' | 'error'
          message?: string
        }
        skill?: { status: 'installed' | 'updated' | 'unchanged' | 'skipped' | 'error'; message?: string }
        hooks?: {
          status: 'installed' | 'updated' | 'unchanged' | 'skipped' | 'error'
          message?: string
        }
      }>,
  },

  // Railway integration — settings, project picker, status, deployments
  railway: {
    getSettings: () =>
      ipcRenderer.invoke(IPC.RAILWAY_SETTINGS_GET) as Promise<{
        railway: { hasToken: boolean; hasWebhookSecret: boolean }
      }>,
    setToken: (token: string | null) =>
      ipcRenderer.invoke(IPC.RAILWAY_SETTINGS_SET_TOKEN, { token }) as Promise<{ ok: true }>,
    listProjects: () =>
      ipcRenderer.invoke(IPC.RAILWAY_LIST_PROJECTS) as Promise<Array<{
        id: string
        name: string
        services: Array<{ id: string; name: string }>
        environments: Array<{ id: string; name: string }>
      }>>,
    linkDomain: (params: {
      domainId: string
      railwayProjectId: string | null
      railwayServiceId: string | null
      railwayEnvironmentId: string | null
    }) => ipcRenderer.invoke(IPC.RAILWAY_LINK_DOMAIN, params) as Promise<{ ok: true }>,
    getStatus: (domainId: string) =>
      ipcRenderer.invoke(IPC.RAILWAY_GET_STATUS, { domainId }) as Promise<{
        status: string
        deployedAt: string | null
        url: string | null
      } | null>,
    listDeployments: (domainId: string, limit?: number) =>
      ipcRenderer.invoke(IPC.RAILWAY_LIST_DEPLOYMENTS, { domainId, limit }) as Promise<Array<{
        id: string
        status: string
        createdAt: string
        staticUrl: string | null
        meta: Record<string, unknown> | null
      }>>,
  },

  // Read-only conversation viewer — tail any claude session's jsonl
  // without interfering with the running process.
  conversation: {
    resolvePath: (params: { sessionId: string; cwd?: string }) =>
      ipcRenderer.invoke(IPC.CONVERSATION_RESOLVE_PATH, params) as Promise<string | null>,
    read: (path: string, sinceBytes?: number) =>
      ipcRenderer.invoke(IPC.CONVERSATION_READ, { path, sinceBytes }) as Promise<{
        lines: string[]
        mtimeMs: number
        sizeBytes: number
        truncated: boolean
      } | null>,
  },

  // Live agent-graph run state — read-only; the engine advances from the Stop
  // hook in main, never from the renderer.
  agentInteractions: (): Promise<import('../shared/agent-interactions').AgentInteraction[]> => ipcRenderer.invoke(IPC.AGENT_INTERACTIONS),
  /** 733: the panes at either end of a hand-off still owed (GC's reading, its 72 h horizon): never folded on Home or in the sidebar. */
  owedHandoffEnds: (): Promise<string[]> => ipcRenderer.invoke(IPC.AGENT_OWED_HANDOFF_ENDS),
  /** 213 B: mark a delegation/review done (the human, on the sender's behalf). */
  markInteractionDone: (id: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke(IPC.AGENT_INTERACTION_DONE, id),
  /** Workspace Health: harness invariants evaluated in main every minute. */
  health: {
    report: () => ipcRenderer.invoke(IPC.HEALTH_REPORT) as Promise<import('../shared/workspace-health').HealthReport>,
    refresh: () => ipcRenderer.invoke(IPC.HEALTH_REFRESH) as Promise<import('../shared/workspace-health').HealthReport>,
    act: (params: { findingId: string; actionId: string; apply?: boolean; planId?: string; paneIds?: string[]; paths?: string[] }) =>
      ipcRenderer.invoke(IPC.HEALTH_ACT, params) as Promise<import('../shared/workspace-health').HealthActResult>,
    dismiss: (findingId: string) => ipcRenderer.invoke(IPC.HEALTH_DISMISS, { findingId }) as Promise<{ ok: boolean }>,
    /** 651: Clear all: hide these rows until their condition clears. */
    clearAll: (ids: string[]) => ipcRenderer.invoke(IPC.HEALTH_CLEAR_ALL, { ids }) as Promise<import('../shared/workspace-health').HealthClearResult>,
    /** 651: Clear all's Undo. */
    restore: (ids: string[]) => ipcRenderer.invoke(IPC.HEALTH_RESTORE, { ids }) as Promise<{ shown: number }>,
    onUpdated: (cb: (report: import('../shared/workspace-health').HealthReport) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, report: import('../shared/workspace-health').HealthReport) => cb(report)
      ipcRenderer.on(IPC.HEALTH_UPDATED, handler)
      return () => { ipcRenderer.removeListener(IPC.HEALTH_UPDATED, handler) }
    },
  },
  /** Restart-resume (D38): agents whose turn the restart cut off, and Continue. */
  interrupted: {
    report: () => ipcRenderer.invoke(IPC.INTERRUPTED_REPORT) as Promise<import('../shared/restart-resume').InterruptedReport>,
    continue: (paneId: string) => ipcRenderer.invoke(IPC.INTERRUPTED_CONTINUE, { paneId }) as Promise<import('../shared/restart-resume').ContinueResult>,
    continueAll: (paneIds?: string[]) => ipcRenderer.invoke(IPC.INTERRUPTED_CONTINUE_ALL, { paneIds }) as Promise<import('../shared/restart-resume').ContinueResult[]>,
    onUpdated: (cb: (report: import('../shared/restart-resume').InterruptedReport) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, report: import('../shared/restart-resume').InterruptedReport) => cb(report)
      ipcRenderer.on(IPC.INTERRUPTED_UPDATED, handler)
      return () => { ipcRenderer.removeListener(IPC.INTERRUPTED_UPDATED, handler) }
    },
  },
  /** What an agent pane said last and whether its turn ended (PTY sessionId). */
  agentLastMessage: (sessionId: string) => ipcRenderer.invoke(IPC.AGENT_LAST_MESSAGE, { sessionId }) as Promise<
    { found: boolean; text?: string | null; timestamp?: number | null; turnEnded?: boolean | null; turnStartedAt?: number | null }>,
  memory: { request: (request: MemoryRequest) => ipcRenderer.invoke(IPC.MEMORY_REQUEST, request) },
  obligations: {
    status: () => ipcRenderer.invoke(IPC.OBLIGATION_STATUS) as Promise<import('../shared/obligations').ObligationStatus>,
    recover: (params: {id:string;obligationId:string;evidence:string;replacementPtyId?:string;action?:'recover'|'pause'|'resumeTracking'|'cancel'}) => ipcRenderer.invoke(IPC.OBLIGATION_RECOVER, params) as Promise<{ok:boolean;nativeWake:false}>,
  },
  // Which Workspace instance this is (F4-r2). A secondary (e.g. a customer demo)
  // hides every action that would write the shared Claude/Codex config.
  instance: {
    info: () => ipcRenderer.invoke(IPC.INSTANCE_INFO) as Promise<{ secondary: boolean; reason: string | null }>,
  },

  graph: {
    createTemplate: (params: { root: string; template: string; name?: string; task?: string }) =>
      ipcRenderer.invoke(IPC.GRAPH_CREATE_TEMPLATE, params) as Promise<{ id?: string; errors?: string[] }>,
    list: (params: { root: string }) =>
      ipcRenderer.invoke(IPC.GRAPH_LIST, params) as Promise<{
        graphs: Array<{
          id: string
          path: string
          graph: {
            name: string
            schedule?: string
            catchUp?: boolean
            params?: Record<string, { description?: string; default?: string }>
            nodes: Record<string, { agent: string; brief: string; cwd?: string; gate?: string }>
          } | null
          errors: string[]
          edges: Record<string, string[]>
          verifies: Record<string, string>
          schedule: { queued: boolean; lastFiredMinute?: number }
        }>
        disabled?: boolean
      }>,
    stop: (params: { runId: string }) =>
      ipcRenderer.invoke(IPC.GRAPH_STOP, params) as Promise<{ stopped: boolean; error?: string }>,
    archive: (params: { runId: string; reason?: string }) =>
      ipcRenderer.invoke(IPC.GRAPH_ARCHIVE, params) as Promise<{ ok: boolean; archivedTo?: string; error?: string }>,
    run: (params: { root: string; graph: string; domainId?: string | null; params?: Record<string, string> }) =>
      ipcRenderer.invoke(IPC.GRAPH_RUN, params) as Promise<{ runId?: string; errors?: string[] }>,
    /** F1: what the run cost, attempt by attempt; null when unknown. */
    ledger: (params: { runId: string }) =>
      ipcRenderer.invoke(IPC.GRAPH_LEDGER, params) as Promise<import('../shared/run-cost').RunLedger | null>,
    /** F1: a project's cost per approved result, time to approval, rework and needs-a-person trend. */
    measures: (params: { root: string; days?: number }) =>
      ipcRenderer.invoke(IPC.GRAPH_MEASURES, params) as Promise<import('../shared/run-cost').ProjectMeasuresView | null>,
    orgMeasures: (params?: { days?: number }) =>
      ipcRenderer.invoke(IPC.GRAPH_ORG_MEASURES, params) as Promise<import('../shared/run-cost').OrgMeasuresView | null>,
    status: (params?: { runId?: string }) =>
      ipcRenderer.invoke(IPC.GRAPH_STATUS, params ?? {}) as Promise<{
        runs: Array<{
          runId: string
          graph: string
          nodes: Record<string, { state: string; attempts: number; lastVerdict?: string; paneId?: string }>
          finished?: { ok: boolean; at: number; reason?: 'completed' | 'failed' | 'stopped' | 'abandoned' }
        }>
        disabled?: boolean
      }>,
  },

  // Read-only tree of the in-process Agent/Task-tool subagents a claude
  // session spawned (no PTY — inspect-only).
  subagents: {
    tree: (params: { sessionId: string; cwd?: string }) =>
      ipcRenderer.invoke(IPC.SUBAGENTS_TREE, params) as Promise<import('../shared/subagent-tree').SubagentTree>,
  },

  // Live agent surface — every Claude pane currently alive across all
  // projects with its conversation id, project context, and where it
  // sits in the tab tree.
  agents: {
    active: () => ipcRenderer.invoke(IPC.AGENTS_ACTIVE) as Promise<Array<{
      tabId: string
      paneId: string
      sessionId: string
      claudeSessionId: string | null
      domainId: string | null
      cwd: string
      title: string | null
      tabTitle: string
      tabColorId: string | null
      lastActivityMs: number
    }>>,
    /** 211: make this agent pane its project's lead (Lead group + a user-sourced Lead role). Null: not an agent pane. */
    /** 211c: the conversations a Lead shell pane could resume (this project's, by the title it last showed). */
    resumeCandidates: (paneId: string) => ipcRenderer.invoke(IPC.AGENTS_RESUME_CANDIDATES, { paneId }) as Promise<
      { ok: true; shownTitle: string; candidates: Array<{ sessionId: string; title: string; lastActivityAt: number; firstLine: string | null }> } | { ok: false; error: string }>,
    /** 211c: resume the picked conversation in that pane. */
    resumeInPane: (paneId: string, sessionId: string) => ipcRenderer.invoke(IPC.AGENTS_RESUME_IN_PANE, { paneId, sessionId }) as Promise<{ ok: true; sessionId: string } | { ok: false; error: string }>,
    promoteLead: (paneId: string) => ipcRenderer.invoke(IPC.AGENTS_PROMOTE_LEAD, { paneId }) as Promise<{ tabId: string; paneId: string; group: string; changed: boolean } | null>,
    demoteLead: (paneId: string) => ipcRenderer.invoke(IPC.AGENTS_DEMOTE_LEAD, { paneId }) as Promise<{ tabId: string; paneId: string; group: string | null; changed: boolean } | null>,
    listRegistered: () => ipcRenderer.invoke(IPC.AGENTS_LIST_REGISTERED) as Promise<Array<{
      name: string
      description: string | null
      tools: string | null
      configPath: string
      mtimeMs: number
    }>>,
  },

  // Per-project git status (branch + ahead/behind + dirty count)
  git: {
    status: (path: string, force = false) =>
      ipcRenderer.invoke(IPC.GIT_STATUS, { path, force }) as Promise<import('../shared/git-status').GitChipStatus | null>,
    /** 261: the paths whose Git chips are on screen; main watches their checkouts and pushes changes. */
    watch: (paths: string[]) => ipcRenderer.invoke(IPC.GIT_WATCH, { paths }) as Promise<void>,
    onChanged: (cb: (change: import('../shared/git-status').GitStatusChange) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, change: import('../shared/git-status').GitStatusChange) => cb(change)
      ipcRenderer.on(IPC.GIT_STATUS_CHANGED, handler)
      return () => { ipcRenderer.removeListener(IPC.GIT_STATUS_CHANGED, handler) }
    },
  },

  // Workspace timeline aggregator (cross-project)
  timeline: {
    aggregate: (params?: { pastDays?: number; futureDays?: number }) =>
      ipcRenderer.invoke(IPC.TIMELINE_AGGREGATE, params) as Promise<
        Array<{
          id: string
          label: string
          date: string | null
          kind: 'task-completed' | 'task-created' | 'plan-edited' | 'plan-item'
          status: 'past' | 'today' | 'future' | 'done'
          projectId: string | null
          projectName: string
          projectColorId?: string
        }>
      >,
  },
  writeTerminal: (id: string, data: string) => ipcRenderer.send(IPC.TERMINAL_WRITE, { id, data }),
  /** Type text into a pane and submit it as a discrete Enter, via main's
   *  guarded typeSubmit: input aimed at a claude/codex pane is parked until
   *  the agent is actually ready, never typed into the bare shell (#91).
   *  Resolves once delivered; rejects (with the pty-manager's message) if the
   *  agent never became ready — the text was NOT typed anywhere. */
  typeSubmitTerminal: (id: string, text: string) =>
    ipcRenderer.invoke(IPC.TERMINAL_TYPE_SUBMIT, { sessionId: id, text }) as Promise<void>,
  /** WS-027: agent messages waiting per pane because a human is at it. */
  terminalInbox: () =>
    ipcRenderer.invoke(IPC.TERMINAL_INBOX) as Promise<Record<string, { count: number; oldestAt: number; reason: string; parkedSince?: number; redeliverAt?: number; draft?: boolean; kept?: boolean; dialog?: string; prompt?: { rule: string; line: string; seenAt?: number }; plumbing?: boolean }>>,
  /** WS-027: deliver a pane's waiting messages now (the human clicked). 287: resolves to what the click did — delivered,
   *  inserted, or held/failed with the reason — so the chip never stays silent. */
  deliverTerminalInbox: (sessionId: string, choice?: 'send-draft' | 'after-draft') =>
    ipcRenderer.invoke(IPC.TERMINAL_INBOX_DELIVER, choice ? { sessionId, choice } : { sessionId }) as Promise<DeliverNowOutcome>,
  /** WS-027 r8: "Keep parked" — cancel the idle countdown for this pane's waiting messages. */
  keepTerminalInbox: (sessionId: string) =>
    ipcRenderer.invoke(IPC.TERMINAL_INBOX_KEEP, { sessionId }) as Promise<number>,
  /** WS-027 r8: the pointer is over this pane — its countdown starts over. Fire-and-forget. */
  touchTerminalInbox: (sessionId: string) => ipcRenderer.send(IPC.TERMINAL_INBOX_TOUCH, { sessionId }),
  /** Perf-probe summary line → main's log (grep `[perf]`). */
  perfReport: (line: string) => ipcRenderer.send(IPC.PERF_REPORT, { line }),
  /** 362: the pane on the founder's screen, or none. Fire-and-forget. */
  reportFounderView: (view: { paneId?: string; tabId?: string }) => ipcRenderer.send(IPC.FOUNDER_VIEW, view),
  /** 362 r4: the asks alerted on look-away, for main's OS banner. Fire-and-forget. */
  reportLookAwayAlerted: (report: { paneId: string; requestId: string; asks: Array<Record<string, unknown>> }) => ipcRenderer.send(IPC.FOUNDER_LOOK_AWAY_ALERTED, report),
  /** 329: the map layout store reports refused saves (and the first one that lands again) to Health. */
  homeLayout: {
    saveState: (state: { failing: boolean; attempts: number; since?: number; error?: string; bytes?: number; geometryDropped?: boolean }) => ipcRenderer.send(IPC.HOME_LAYOUT_SAVE_STATE, state),
  },
  /** Is there a regular file at this absolute (or ~/) path? Boolean only. */
  fileExists: (path: string) =>
    ipcRenderer.invoke(IPC.FILE_EXISTS, { path }) as Promise<boolean>,
  /** Persist the focused project as the boot landing target. Fire-and-forget. */
  setLastFocusedProject: (domainId: string | null) =>
    ipcRenderer.send(IPC.SESSION_SET_FOCUSED_DOMAIN, { domainId }),
  setTerminalColorScheme: (scheme: 'light' | 'dark') =>
    ipcRenderer.send(IPC.TERMINAL_SET_COLOR_SCHEME, scheme),
  triggerTerminalAutoCommand: (id: string) =>
    ipcRenderer.invoke(IPC.TERMINAL_TRIGGER_AUTOCOMMAND, { id }) as Promise<{ fired: boolean }>,
  /** Report a pane's on-screen state so main can batch hidden panes' output
   *  aggressively (keeps 50 background sessions from stalling the UI thread). */
  setTerminalVisible: (id: string, visible: boolean) =>
    ipcRenderer.invoke(IPC.TERMINAL_SET_VISIBLE, { id, visible }) as Promise<void>,
  onTerminalOutput: (cb: (id: string, data: string) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, payload: { id: string; data: string }) =>
      cb(payload.id, payload.data)
    ipcRenderer.on(IPC.TERMINAL_OUTPUT, handler)
    return () => { ipcRenderer.removeListener(IPC.TERMINAL_OUTPUT, handler) }
  },
  /** Hot-path subscribe for one pane's PTY output. Skips the fanout that
   *  `onTerminalOutput` incurs when many panes are alive at once. Prefer
   *  this in TerminalPane; the fanout variant stays for MCP/audit callers
   *  that legitimately need every session's stream. */
  onTerminalOutputForSession: (
    sessionId: string,
    cb: (data: string, offset?: number) => void,
  ): (() => void) => {
    ensureOutputListener()
    let set = outputSubscribers.get(sessionId)
    if (!set) {
      set = new Set()
      outputSubscribers.set(sessionId, set)
    }
    set.add(cb)
    return () => {
      const s = outputSubscribers.get(sessionId)
      if (!s) return
      s.delete(cb)
      if (s.size === 0) outputSubscribers.delete(sessionId)
    }
  },
  resizeTerminal: (id: string, cols: number, rows: number) =>
    ipcRenderer.send(IPC.TERMINAL_RESIZE, { id, cols, rows }),
  killTerminal: (id: string) => ipcRenderer.send(IPC.TERMINAL_KILL, { id }),
  listTerminals: () => ipcRenderer.invoke(IPC.TERMINAL_LIST),
  /** Of the given session ids, which agent panes warrant a confirm before
   *  closing — with the STATE that makes each one worth confirming about, so
   *  the dialog can say "working" or "waiting on you" rather than guessing. */
  busyAgents: (sessionIds?: string[]) =>
    ipcRenderer.invoke(IPC.TERMINAL_BUSY_AGENTS, { sessionIds }) as Promise<
      Array<{ sessionId: string; state: 'working' | 'blocked' }>
    >,
  /** Live running / blocked / awaiting / idle tallies across every claude pane.
   *  Cheap enough for the status bar to poll on a short interval. */
  agentStateCounts: () =>
    ipcRenderer.invoke(IPC.TERMINAL_AGENT_COUNTS) as Promise<{
      running: number
      blocked: number
      awaiting: number
      idle: number
    }>,
  /** Positive liveness signal for an agent pane: is the process alive, and has
   *  its TUI painted? Lets a pane that subscribed after the paint stop guessing
   *  from output it will never receive. */
  agentPaneState: (sessionId: string) =>
    ipcRenderer.invoke(IPC.TERMINAL_AGENT_PANE_STATE, { sessionId }) as Promise<{
      alive: boolean
      painted: boolean
      paintedAt: number
      hasOutput: boolean
      lastOutputAt: number
      /** A claude/codex process is running under this PTY right now. */
      agentProcessAlive: boolean
      /** Suspended, or resumed and not yet painted: it will reprint itself. */
      resumePending: boolean
    }>,
  terminalSnapshot: (sessionId: string) => ipcRenderer.invoke(IPC.TERMINAL_SNAPSHOT, { sessionId }) as Promise<{ data: string; cols: number; rows: number; offset: number } | null>,
  /** Ask a live agent to redraw its UI (PTY size nudge). */
  nudgeTerminalRepaint: (sessionId: string) =>
    ipcRenderer.send(IPC.TERMINAL_NUDGE_REPAINT, { sessionId }),
  /** Every live agent pane with state + project + title, in one pass. The
   *  status bar counts these rows rather than asking for tallies separately —
   *  a count that can't show you what it counted is a dead end. */
  /** Account-level Codex usage: newest rollout `rate_limits` per Codex home (undocumented field). */
  codexUsage: () => ipcRenderer.invoke(CODEX_USAGE_IPC.read) as Promise<import('../shared/codex-usage').CodexUsageSnapshot>,
  claudePlanUsageStatus: () => ipcRenderer.invoke(CLAUDE_PLAN_USAGE_IPC.status) as Promise<import('../shared/claude-plan-usage').ClaudePlanUsageStatus>,
  accounts: {
    list: () => ipcRenderer.invoke(ACCOUNTS_IPC.list) as Promise<import('../shared/accounts').AccountsResult>,
    create: (label: string) => ipcRenderer.invoke(ACCOUNTS_IPC.create, { label }) as Promise<import('../shared/accounts').AccountsResult>,
    rename: (id: string, label: string) => ipcRenderer.invoke(ACCOUNTS_IPC.rename, { id, label }) as Promise<import('../shared/accounts').AccountsResult>,
    setDefault: (id: string) => ipcRenderer.invoke(ACCOUNTS_IPC.setDefault, { id }) as Promise<import('../shared/accounts').AccountsResult>,
    /** Claude config folders already signed in on this Mac that aren't accounts yet. */
    discover: () => ipcRenderer.invoke(ACCOUNTS_DISCOVER_IPC.discover) as Promise<import('../shared/accounts').DiscoveredAccount[]>,
    /** Import a found folder as an account, in place (nothing is moved). */
    importFound: (dir: string, label?: string) =>
      ipcRenderer.invoke(ACCOUNTS_DISCOVER_IPC.importFound, { dir, label }) as Promise<import('../shared/accounts').AccountsResult & { attributed?: number }>,
    /** Automatic moves between accounts (founder setting; see AUTO_SWITCH_POLICY_TEXT). */
    autoSwitch: {
      get: () => ipcRenderer.invoke(AUTO_SWITCH_IPC.get) as Promise<import('../shared/accounts').AutoSwitchSettings>,
      set: (patch: { enabled?: boolean; profileIds?: string[]; thresholdPercent?: number; acceptPolicy?: boolean; routeNewAgentsByHeadroom?: boolean; placement?: import('../shared/accounts').AccountPlacementMode; allAccounts?: boolean }) =>
        ipcRenderer.invoke(AUTO_SWITCH_IPC.set, patch) as Promise<{ ok: boolean; error?: string; settings: import('../shared/accounts').AutoSwitchSettings }>,
    },
    /** 511 S4: spreading new workers across accounts: the global state with the next pick, a project's own choice. */
    placement: {
      status: (projectId?: string | null) => ipcRenderer.invoke(ACCOUNT_PLACEMENT_IPC.status, { projectId: projectId ?? null }) as Promise<import('../shared/accounts').PlacementStatus>,
      setProject: (projectId: string, mode: import('../shared/accounts').ProjectAccountPlacement) =>
        ipcRenderer.invoke(ACCOUNT_PLACEMENT_IPC.setProject, { projectId, mode }) as Promise<{ ok: boolean; error?: string; status: import('../shared/accounts').PlacementStatus }>,
    },
    /** 519: accept new Claude terms by themselves, with the training chosen there (founder setting; app window only, OFF
     *  by default, no choice preselected; main refuses on without a choice). */
    termsAuto: {
      get: () => ipcRenderer.invoke(TERMS_AUTO_IPC.get) as Promise<import('../shared/terms-accept').TermsAutoSettings>,
      set: (patch: { enabled?: boolean; training?: import('../shared/terms-accept').TermsTraining }) =>
        ipcRenderer.invoke(TERMS_AUTO_IPC.set, patch) as Promise<{ ok: boolean; error?: string; settings: import('../shared/terms-accept').TermsAutoSettings }>,
    },
    /** Today's trend and recent moves for one account (details view). */
    details: (id: string) => ipcRenderer.invoke(ACCOUNT_DETAILS_IPC.details, { id }) as Promise<import('../shared/accounts').AccountDetails>,
    /** Main says an account's sign-in state (or the list) changed. */
    onChanged: (cb: () => void) => {
      const handler = () => cb()
      ipcRenderer.on(ACCOUNTS_CHANGED_EVENT, handler)
      return () => { ipcRenderer.removeListener(ACCOUNTS_CHANGED_EVENT, handler) }
    },
    openLogin: (params: { id: string; cwd: string; domainId: string | null }) =>
      ipcRenderer.invoke(ACCOUNTS_IPC.openLogin, params) as Promise<import('../shared/accounts').AccountsResult & { tabId?: string }>,
    /** Move a Claude pane's agent to another account, conversation intact. */
    filteredMovePreview: () => ipcRenderer.invoke(FILTERED_MOVE_IPC.preview) as Promise<FilteredMovePreview>,
    moveFiltered: (filter: MoveFilter, paneIds: string[], account: string) => ipcRenderer.invoke(FILTERED_MOVE_IPC.start, { filter, paneIds, account }) as Promise<FilteredMoveResult>,
    filteredMoveStatus: (id: string) => ipcRenderer.invoke(FILTERED_MOVE_IPC.status, id) as Promise<FilteredMoveBatch | null>,
    undoFilteredMove: (id: string) => ipcRenderer.invoke(FILTERED_MOVE_IPC.undo, id) as Promise<FilteredMoveResult>,
    changeModel: (paneId: string, model: string) => ipcRenderer.invoke(ACCOUNT_SWITCH_IPC.switch, { paneId, model }) as Promise<import('../shared/accounts').AccountSwitchResult>,
    moveAgent: (paneId: string, account: string, opts?: { discardDraft?: boolean; confirmLowQuota?: number }) =>
      ipcRenderer.invoke(ACCOUNT_SWITCH_IPC.switch, { paneId, account, discardDraft: opts?.discardDraft === true, confirmLowQuota: opts?.confirmLowQuota }) as Promise<import('../shared/accounts').AccountSwitchResult>,
    forPane: (paneId: string) => ipcRenderer.invoke(ACCOUNT_SWITCH_IPC.forPane, { paneId }) as Promise<import('../shared/accounts').PaneAccounts>,
    /** Queue the move for the agent's next idle boundary (move-when-idle); runs at once if it is idle now. */
    moveAgentWhenIdle: (paneId: string, account: string, opts?: { timeoutHours?: number; confirmLowQuota?: number }) =>
      ipcRenderer.invoke(ACCOUNT_SWITCH_IPC.whenIdle, { paneId, account, timeoutHours: opts?.timeoutHours, confirmLowQuota: opts?.confirmLowQuota }) as Promise<import('../shared/accounts').MoveWhenIdleResult>,
    cancelPendingMove: (paneId: string) => ipcRenderer.invoke(ACCOUNT_SWITCH_IPC.cancelPending, { paneId }) as Promise<import('../shared/accounts').CancelPendingMoveResult>,
    pendingMoves: () => ipcRenderer.invoke(ACCOUNT_SWITCH_IPC.pending) as Promise<import('../shared/accounts').PendingMove[]>,
    /** statusbar-v2: dropped moves, for the Accounts row (Retry = moveAgentWhenIdle again). */
    droppedMoves: () => ipcRenderer.invoke(ACCOUNT_SWITCH_IPC.dropped) as Promise<import('../shared/accounts').DroppedMove[]>,
    /** Per-account status-bar chips: identity (hashed), freshest plan reading, workers. */
    chips: () => ipcRenderer.invoke(ACCOUNT_CHIPS_IPC.chips) as Promise<import('../shared/accounts').AccountChipsSnapshot>,
    /** Capacity per account: estimated weekly budget, burn rate, time-to-wall (docs/PLAN-CAPACITY.md R5a). */
    capacity: () => ipcRenderer.invoke(CAPACITY_IPC.snapshot) as Promise<import('../shared/accounts').CapacitySnapshot>,
    /** Part 3: add an account — a fresh, dedicated folder, sign-in pane opened; nothing existing is touched. */
    add: (input: { cwd: string; domainId: string; label?: string }) => ipcRenderer.invoke(ACCOUNTS_IPC.add, input) as Promise<import('../shared/accounts').AccountsResult & { tabId?: string }>,
    /** Part 3: re-sign a profile in a fresh folder; same identity adopts it, a different one becomes a new account. */
    resign: (input: { id: string; cwd: string; domainId: string }) => ipcRenderer.invoke(ACCOUNTS_IPC.resign, input) as Promise<import('../shared/accounts').AccountsResult & { tabId?: string }>,
    /** 730: sign an expired folder in again in place (~/.claude included); its stopped agents carry on once it works. */
    renewLogin: (input: { id: string; cwd: string; domainId: string }) => ipcRenderer.invoke(ACCOUNTS_IPC.renewLogin, input) as Promise<import('../shared/accounts').AccountsResult & { tabId?: string }>,
    /** 730: per profile, its folder and the agents stopped at a sign-in by the folder they run in. */
    signInPlans: () => ipcRenderer.invoke(ACCOUNTS_IPC.signInPlans) as Promise<import('../shared/sign-in-plan').SignInPlans>,
    /** statusbar-v2: forget a profile (folder untouched); refused for the default or while agents run on it. */
    remove: (id: string) => ipcRenderer.invoke(ACCOUNTS_IPC.remove, { id }) as Promise<import('../shared/accounts').AccountsResult>,
    /** statusbar-v2: "Move all agents to…" — a move-when-idle per agent on `from`. */
    moveAllWhenIdle: (from: string, to: string, opts?: { confirmLowQuota?: number; check?: boolean }) => ipcRenderer.invoke(ACCOUNTS_IPC.moveAll, { from, to, confirmLowQuota: opts?.confirmLowQuota, ...(opts?.check ? { check: true } : {}) }) as Promise<import('../shared/accounts').MoveAllResult>,
    /** The human confirms the account now signed in on a profile. */
    acceptIdentity: (id: string) => ipcRenderer.invoke(ACCOUNT_CHIPS_IPC.acceptIdentity, { id }) as Promise<import('../shared/accounts').AccountsResult>,
  },
  /** Context caps (165): live context per agent, proposals, dry run, caps. */
  contextCaps: {
    snapshot: () => ipcRenderer.invoke(CONTEXT_CAPS_IPC.snapshot) as Promise<import('../shared/context-caps').ContextCapsSnapshot>,
    dryRun: () => ipcRenderer.invoke(CONTEXT_CAPS_IPC.dryRun) as Promise<Array<{ paneId: string; name: string; role: string; level: string; contextPerTurn: number | null; tokensPerHour: number | null; state: string; lanes: string; action: string; why: string }>>,
    freshStarts: () => ipcRenderer.invoke(CONTEXT_CAPS_IPC.freshStarts) as Promise<import('../shared/context-caps').FreshStartRow[]>,
    freshStart: (paneId: string) => ipcRenderer.invoke(CONTEXT_CAPS_IPC.freshStart, paneId) as Promise<{ ok: true } | { ok: false; reason: string }>,
    freshStartAuto: (paneId: string, on: boolean) => ipcRenderer.invoke(CONTEXT_CAPS_IPC.freshStartAuto, paneId, on) as Promise<void>,
    /** N4 (359): the suggestion's ×: hidden for this conversation until its cost grows a step. */
    freshStartClose: (paneId: string, conversationId: string | null) => ipcRenderer.invoke(CONTEXT_CAPS_IPC.freshStartClose, paneId, conversationId) as Promise<{ ok: true } | { ok: false; reason: string }>,
    prefs: () => ipcRenderer.invoke(CONTEXT_CAPS_IPC.prefs) as Promise<{ caps: import('../shared/context-caps').ContextCaps; rotate: boolean }>,
    set: (patch: Partial<import('../shared/context-caps').ContextCaps> & { rotate?: boolean }) => ipcRenderer.invoke(CONTEXT_CAPS_IPC.setCaps, patch) as Promise<{ caps: import('../shared/context-caps').ContextCaps; rotate: boolean }>,
  },
  setClaudePlanUsage: (enabled: boolean) => ipcRenderer.invoke(CLAUDE_PLAN_USAGE_IPC.setEnabled, { enabled }) as Promise<import('../shared/claude-plan-usage').ClaudePlanUsageSetResult>,
  throughputProfiles: () => ipcRenderer.invoke(IPC.THROUGHPUT_PROFILES_LIST) as Promise<
    { ok: true; value: import('../shared/throughput-profile').ThroughputProfile[] } | { ok: false; error: string }>,
  createThroughputProfile: (input: import('../shared/throughput-profile').CreateThroughputProfile) =>
    ipcRenderer.invoke(IPC.THROUGHPUT_PROFILES_CREATE, input) as Promise<
      { ok: true; value: import('../shared/throughput-profile').ThroughputProfile } | { ok: false; error: string }>,
  bindThroughputProfile: (input: { sessionId: string; nativeSessionId: string; profileId: string }) =>
    ipcRenderer.invoke(IPC.THROUGHPUT_PROFILES_BIND, input) as Promise<
      { ok: true; value: import('../shared/throughput-profile').ThroughputProfileBinding } | { ok: false; error: string }>,
  /** The archive GC: preview (Will archive / Keeping / Archived recently),
   *  run a previewed plan, and the archived + PTY counts for the status bar. */
  archive: {
    preview: (opts?: { projectId?: string }) =>
      ipcRenderer.invoke(IPC.ARCHIVE_PREVIEW, opts ?? {}) as Promise<ArchivePreview>,
    run: (planId: string, paneIds: string[]) =>
      ipcRenderer.invoke(IPC.ARCHIVE_RUN, { planId, paneIds }) as Promise<{ ok: boolean; error?: string; results: ArchiveOutcome[] }>,
    counts: () => ipcRenderer.invoke(IPC.ARCHIVE_COUNTS) as Promise<ArchivedCounts>,
  },
  /** Auto-retire (154): who would retire and why the rest stay (read-only), a manual pass, the records, the setting (OFF by default). */
  retire: {
    dryRun: (opts?: { projectId?: string }) => ipcRenderer.invoke(IPC.RETIRE_DRY_RUN, opts ?? {}) as Promise<import('../shared/retire').RetireDryRun>,
    run: (paneIds?: string[]) => ipcRenderer.invoke(IPC.RETIRE_RUN, { paneIds }) as Promise<{ ok: boolean; outcomes: import('../shared/retire').RetireOutcome[]; skipped?: string }>,
    records: (opts?: { projectId?: string; query?: string }) => ipcRenderer.invoke(IPC.RETIRE_RECORDS, opts ?? {}) as Promise<import('../shared/retire').RetirementRecord[]>,
    getPrefs: () => ipcRenderer.invoke(IPC.RETIRE_PREFS_GET) as Promise<{ enabled: boolean; idleMin: number }>,
    setPrefs: (patch: { enabled?: boolean; idleMin?: number }) => ipcRenderer.invoke(IPC.RETIRE_PREFS_SET, patch) as Promise<{ enabled: boolean; idleMin: number }>,
  },
  agentPanes: () => ipcRenderer.invoke(IPC.TERMINAL_AGENT_PANES) as Promise<Array<AgentPaneWireRow>>,
  /** The same rows, packed for the 2 s poll (shared/agent-panes-wire): the
   *  throughput instruments travel once per reply, not once per row, and a
   *  reply that matches `since` is `{ etag }` alone. */
  agentPanesPoll: (since?: string | null) =>
    ipcRenderer.invoke(IPC.TERMINAL_AGENT_PANES_POLL, { since }) as Promise<AgentPanesPacked<AgentPaneWireRow>>,
  /** Startup scheduler: which panes the Home map has in its viewport, ranked
   *  needs-you(0) → working(1) → lead(2) → idle(3); queued ones restore first. */
  startupViewport: (panes: Array<{ paneId: string; rank: number }>) => ipcRenderer.send(IPC.STARTUP_VIEWPORT, { panes }),
  /** Display state per agent session — drives the sidebar status dots. */
  agentPaneStates: () =>
    ipcRenderer.invoke(IPC.TERMINAL_AGENT_STATES) as Promise<
      Record<string, 'starting' | 'working' | 'blocked' | 'awaiting' | 'idle' | 'monitoring' | 'unknown' | 'gone'>
    >,
  /** Agent tabs the human most recently engaged with, newest first. */
  recentAgentTabs: (limit?: number) =>
    ipcRenderer.invoke(IPC.TABS_RECENT_AGENTS, { limit }) as Promise<
      Array<{
        tabId: string
        domainId: string | null
        projectName: string | null
        title: string
        /** N3 (359): a role lead's last task (its row is named by its role). */
        task?: string
        lastInteractionAt: number
        sessionIds: string[]
      }>
    >,
  onTerminalExit: (cb: (id: string, exitCode: number) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, payload: { id: string; exitCode: number }) =>
      cb(payload.id, payload.exitCode)
    ipcRenderer.on(IPC.TERMINAL_EXIT, handler)
    return () => { ipcRenderer.removeListener(IPC.TERMINAL_EXIT, handler) }
  },

  // Toast notifications (main → renderer)
  onToast: (
    cb: (payload: {
      id: string
      severity: 'info' | 'warn' | 'error'
      title: string
      detail?: string
      ttlMs?: number
    }) => void,
  ) => {
    const handler = (_e: Electron.IpcRendererEvent, payload: Parameters<typeof cb>[0]) =>
      cb(payload)
    ipcRenderer.on(IPC.TOAST_PUSH, handler)
    // 373 r2: tell main a listener exists now; a notice sent before this reached nobody.
    ipcRenderer.send(IPC.TOAST_LISTENING, true)
    return () => {
      ipcRenderer.removeListener(IPC.TOAST_PUSH, handler)
      if (ipcRenderer.listenerCount(IPC.TOAST_PUSH) === 0) ipcRenderer.send(IPC.TOAST_LISTENING, false)
    }
  },

  // Judge cards (J1). The viewer decides; main stores first, then replies to
  // the posting agent. JUDGE_UPDATED carries every state change (post,
  // decision, delivery, supersede, expiry) so open surfaces stay live.
  /** 306: founder secrets. `submit` is the only call that carries a value, renderer → main. */
  secrets: {
    submit: (params: { requestId: string; value: string }) =>
      ipcRenderer.invoke(IPC.SECRETS_SUBMIT, params) as Promise<import('../shared/secrets').SecretSubmitResult>,
    decline: (params: { requestId: string }) =>
      ipcRenderer.invoke(IPC.SECRETS_DECLINE, params) as Promise<{ ok: boolean }>,
    /** 443 r1: a project's stored secrets for the founder's list. Names and metadata only. */
    listForFounder: (params: { projectId: string }) =>
      ipcRenderer.invoke(IPC.SECRETS_LIST_FOUNDER, params) as Promise<{ secrets: import('../shared/secrets').FounderSecretRow[] } | { error: string }>,
    /** 443 r1: the founder's own rotation (Project settings → Secrets → Replace…): opens the masked dialog. A name only (guards count this block's one SUBMIT path). */
    replace: (params: { projectId: string; name: string }) =>
      ipcRenderer.invoke(IPC.SECRETS_REPLACE, params) as Promise<{ ok: true } | { ok: false; error: string }>,
    /** 439: let one project use a shared key (nothing secret travels). */
    allow: (params: { requestId: string; shareAll?: boolean }) =>
      ipcRenderer.invoke(IPC.SECRETS_ALLOW, params) as Promise<{ ok: true } | { ok: false; error: string }>,
    /** 587: a file secret's Save carries a PATH the human chose; main reads the file then, so the renderer never holds it. */
    submitFile: (params: import('../shared/secrets').SecretFileSubmit) =>
      ipcRenderer.invoke(IPC.SECRETS_SUBMIT_FILE, params) as Promise<import('../shared/secrets').SecretSubmitResult>,
    /** 587: what the agent's proposed path matches: names, sizes and dates only. */
    fileCandidates: (params: { requestId: string }) =>
      ipcRenderer.invoke(IPC.SECRETS_FILE_CANDIDATES, params) as Promise<{ ok: true; candidates: import('../shared/secrets').SecretFileCandidate[] } | { ok: false; error: string }>,
    /** 587: where a dropped or picked file is on disk (Electron's webUtils; File.path is gone). '' when unknown. */
    pathForFile: (file: File): string => { try { return webUtils.getPathForFile(file) } catch { return '' } },
    onPrompt: (cb: (meta: import('../shared/secrets').SecretPromptMeta) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, meta: import('../shared/secrets').SecretPromptMeta) => cb(meta)
      ipcRenderer.on(IPC.SECRETS_PROMPT, handler)
      return () => { ipcRenderer.removeListener(IPC.SECRETS_PROMPT, handler) }
    },
  },

  /** 439: the Org page's shared keys, the founder's side (main refuses anything but the app's top frame). */
  founderBroadcast: {
    list: (): Promise<BroadcastResult> => ipcRenderer.invoke(FOUNDER_BROADCAST_IPC.list),
    send: (p: BroadcastSend): Promise<BroadcastResult> => ipcRenderer.invoke(FOUNDER_BROADCAST_IPC.send, p),
    retry: (p: { id: string; paneId: string }): Promise<BroadcastResult> => ipcRenderer.invoke(FOUNDER_BROADCAST_IPC.retry, p),
  },
  org: {
    keys: () =>
      ipcRenderer.invoke(IPC.ORG_KEYS) as Promise<({ ok: true; orgName: string } & import('../shared/secrets').OrgKeysSnapshot) | { ok: false; error: string }>,
    usage: (params: { name: string }) =>
      ipcRenderer.invoke(IPC.ORG_USAGE, params) as Promise<{ ok: true; lines: import('../shared/secrets').OrgUsageLine[] } | { ok: false; error: string }>,
    promote: (params: { projectId: string; name: string; share: import('../shared/secrets').OrgShare }) =>
      ipcRenderer.invoke(IPC.ORG_PROMOTE, params) as Promise<{ ok: true } | { ok: false; error: string }>,
    share: (params: { name: string; share: import('../shared/secrets').OrgShare }) =>
      ipcRenderer.invoke(IPC.ORG_SHARE, params) as Promise<{ ok: true } | { ok: false; error: string }>,
    rotate: (params: { name: string }) =>
      ipcRenderer.invoke(IPC.ORG_ROTATE, params) as Promise<{ ok: true } | { ok: false; error: string }>,
    revoke: (params: { name: string }) =>
      ipcRenderer.invoke(IPC.ORG_REVOKE, params) as Promise<{ ok: true; queued: boolean } | { ok: false; error: string }>,
    /** 439 s2: undo a lead's share; mark a key "founder only" (projectId '#org' for a shared key). */
    undoShare: (params: { id: string }) =>
      ipcRenderer.invoke(IPC.ORG_UNDO_SHARE, params) as Promise<{ ok: true } | { ok: false; error: string }>,
    founderOnly: (params: { projectId: string; name: string; on: boolean }) =>
      ipcRenderer.invoke(IPC.ORG_FOUNDER_ONLY, params) as Promise<{ ok: true } | { ok: false; error: string }>,
  },

  judge: {
    list: (filter?: { projectId?: string | null; state?: string | string[] }) =>
      ipcRenderer.invoke(IPC.JUDGE_LIST, filter ?? {}) as Promise<{ cards: import('../shared/judge').JudgeCard[] }>,
    get: (id: string) =>
      ipcRenderer.invoke(IPC.JUDGE_GET, { id }) as Promise<{ card: import('../shared/judge').JudgeCard | null }>,
    decide: (params: { id: string; choice: 'approve' | 'reject' | 'pick' | 'answer'; pick?: string; comment?: string }) =>
      ipcRenderer.invoke(IPC.JUDGE_DECIDE, params) as Promise<{ ok: true; card: import('../shared/judge').JudgeCard } | { ok: false; error: string }>,
    viewed: (id: string) =>
      ipcRenderer.invoke(IPC.JUDGE_VIEWED, { id }) as Promise<{ card: import('../shared/judge').JudgeCard | null }>,
    onUpdated: (cb: (payload: { card: import('../shared/judge').JudgeCard }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: Parameters<typeof cb>[0]) => cb(payload)
      ipcRenderer.on(IPC.JUDGE_UPDATED, handler)
      return () => { ipcRenderer.removeListener(IPC.JUDGE_UPDATED, handler) }
    },
    /** §14: main asks the renderer to open the pending decisions (one card, or the deck). */
    onOpen: (cb: (scope: { cardId?: string | null; projectId?: string | null; size?: import('../shared/surfaces').OpenSize }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, scope: Parameters<typeof cb>[0]) => cb(scope)
      ipcRenderer.on(IPC.JUDGE_OPEN, handler)
      return () => { ipcRenderer.removeListener(IPC.JUDGE_OPEN, handler) }
    },
  },

  /** 441 r2: a pane's "Allow for this agent" rules and their latest uses; Remove makes the next such call ask again. */
  agentAllow: {
    list: (paneId: string) =>
      ipcRenderer.invoke(IPC.AGENT_ALLOW_LIST, paneId) as Promise<{ rules: import('../shared/agent-allow-rules').AgentAllowRule[]; receipts: import('../shared/agent-allow-rules').AgentAllowReceipt[] }>,
    remove: (ruleId: string) => ipcRenderer.invoke(IPC.AGENT_ALLOW_REMOVE, ruleId) as Promise<{ ok: boolean }>,
    onUpdated: (cb: (payload: { paneId: string }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: { paneId: string }) => cb(payload)
      ipcRenderer.on(IPC.AGENT_ALLOW_UPDATED, handler)
      return () => { ipcRenderer.removeListener(IPC.AGENT_ALLOW_UPDATED, handler) }
    },
  },

  /** 376: native full screen (macOS hides the traffic lights, so the top row drops their inset). */
  windowChrome: {
    isFullScreen: () => ipcRenderer.invoke(IPC.WINDOW_FULLSCREEN_GET) as Promise<boolean>,
    onFullScreen: (cb: (on: boolean) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, on: boolean) => cb(on === true)
      ipcRenderer.on(IPC.WINDOW_FULLSCREEN_CHANGED, handler)
      return () => { ipcRenderer.removeListener(IPC.WINDOW_FULLSCREEN_CHANGED, handler) }
    },
  },
  /** P-V1 / P-V2: the Home map camera. `frame` is the same call as POST /api/layout/frame (validated in main, answered
   *  by the map); `onFrame` / `frameResult` are the map's side of it. */
  layout: {
    frame: (request: Partial<Omit<import('../shared/map-frame').FrameRequest, 'zoom'>> & { zoom?: import('../shared/map-frame').FrameRequest['zoom'] }) =>
      ipcRenderer.invoke(IPC.MAP_FRAME_REQUEST, request) as Promise<import('../shared/map-frame').FrameResult | { ok: false; status: 400; error: string }>,
    onFrame: (cb: (payload: { requestId: string; request: import('../shared/map-frame').FrameRequest }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: Parameters<typeof cb>[0]) => cb(payload)
      ipcRenderer.on(IPC.MAP_FRAME, handler)
      return () => { ipcRenderer.removeListener(IPC.MAP_FRAME, handler) }
    },
    frameResult: (requestId: string, result: import('../shared/map-frame').FrameResult) => ipcRenderer.send(IPC.MAP_FRAME_RESULT, { requestId, result }),
  },

  // Agent surfaces: view cards on agents. The renderer reads, marks seen and
  // pins; publishing belongs to agents through the API.
  // Lanes v1: structured handoffs (docs/PLAN-LANES.md). Read-only here; agents act through MCP.
  lanes: {
    list: (filter?: { project?: string | null; release?: number | null; state?: string; open?: boolean }) =>
      ipcRenderer.invoke(IPC.LANES_LIST, filter ?? {}) as Promise<{ lanes: import('../shared/lanes').LaneRecord[] }>,
    onUpdated: (cb: (payload: { lane: import('../shared/lanes').LaneRecord }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: Parameters<typeof cb>[0]) => cb(payload)
      ipcRenderer.on(IPC.LANES_UPDATED, handler)
      return () => { ipcRenderer.removeListener(IPC.LANES_UPDATED, handler) }
    },
  },
  reports: {
    list: (filter?: { projectId?: string | null }) =>
      ipcRenderer.invoke(IPC.REPORTS_LIST, filter ?? {}) as Promise<{ reports: import('../shared/reports').Report[]; rules: import('../shared/reports').ReportRules }>,
    get: (id: string) =>
      ipcRenderer.invoke(IPC.REPORTS_GET, { id }) as Promise<{ report: import('../shared/reports').Report | null }>,
    seen: (id: string) => ipcRenderer.invoke(IPC.REPORTS_SEEN, { id }) as Promise<{ ok: boolean }>,
    release: (id: string) => ipcRenderer.invoke(IPC.REPORTS_RELEASE, { id }) as Promise<{ ok: boolean }>,
    setRule: (p: { projectId: string; name?: string | null; rule: import('../shared/reports').ArrivalRule | null; threshold?: number | null }) =>
      ipcRenderer.invoke(IPC.REPORTS_RULES_SET, p) as Promise<{ ok: true; rules: import('../shared/reports').ReportRules } | { ok: false; error: string }>,
    onUpdated: (cb: (payload: { report: import('../shared/reports').Report }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: Parameters<typeof cb>[0]) => cb(payload)
      ipcRenderer.on(IPC.REPORTS_UPDATED, handler)
      return () => { ipcRenderer.removeListener(IPC.REPORTS_UPDATED, handler) }
    },
    onRules: (cb: (payload: { rules: import('../shared/reports').ReportRules }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: Parameters<typeof cb>[0]) => cb(payload)
      ipcRenderer.on(IPC.REPORTS_RULES_UPDATED, handler)
      return () => { ipcRenderer.removeListener(IPC.REPORTS_RULES_UPDATED, handler) }
    },
    onArrival: (cb: (payload: import('../shared/reports').ReportArrival) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: Parameters<typeof cb>[0]) => cb(payload)
      ipcRenderer.on(IPC.REPORTS_ARRIVAL, handler)
      return () => { ipcRenderer.removeListener(IPC.REPORTS_ARRIVAL, handler) }
    },
  },
  monitors: {
    list: () => ipcRenderer.invoke(IPC.MONITORS_LIST) as Promise<{ monitors: import('../shared/monitors').MonitorListRow[] }>,
    setPaused: (p: { projectId: string; name: string; paused: boolean }) => ipcRenderer.invoke(IPC.MONITORS_PAUSE, p) as Promise<{ ok: true } | { ok: false; error: string }>,
    runNow: (p: { projectId: string; name: string }) => ipcRenderer.invoke(IPC.MONITORS_RUN_NOW, p) as Promise<{ ok: true } | { ok: false; error: string }>,
    ack: (p: { projectId: string; name: string; incident: string; episode: number }) => ipcRenderer.invoke(IPC.MONITORS_ACK, p) as Promise<{ ok: true; leaseUntil: number } | { ok: false; error: string }>,
  },
  // 431: when the Mac slept (main's record), so the window's "long enough?" rules count time awake.
  power: {
    sleepSpans: () => ipcRenderer.invoke(IPC.POWER_SLEEP_SPANS) as Promise<import('../shared/awake-age').SleepSpan[]>,
    onSleepSpans: (cb: (spans: import('../shared/awake-age').SleepSpan[]) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, spans: import('../shared/awake-age').SleepSpan[]) => cb(spans)
      ipcRenderer.on(IPC.POWER_SLEEP_SPANS_CHANGED, handler)
      return () => { ipcRenderer.removeListener(IPC.POWER_SLEEP_SPANS_CHANGED, handler) }
    },
  },
  // Project Pulse (lane 360): threads per project, pushed on change; the founder's actions. Agents act through MCP.
  pulse: {
    list: (projectId?: string) =>
      ipcRenderer.invoke(IPC.PULSE_LIST, projectId ? { projectId } : {}) as Promise<{ projects: Array<{ projectId: string; threads: import('../shared/pulse').ThreadRecord[] }> }>,
    onChanged: (cb: (payload: { projectId: string; threads: import('../shared/pulse').ThreadRecord[] }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: Parameters<typeof cb>[0]) => cb(payload)
      ipcRenderer.on(IPC.PULSE_CHANGED, handler)
      return () => { ipcRenderer.removeListener(IPC.PULSE_CHANGED, handler) }
    },
    setState: (projectId: string, id: string, state: import('../shared/pulse').ThreadState) =>
      ipcRenderer.invoke(IPC.PULSE_SET_STATE, { projectId, id, state }) as Promise<{ ok: boolean; error?: string }>,
    nudge: (projectId: string, id: string) =>
      ipcRenderer.invoke(IPC.PULSE_NUDGE, { projectId, id }) as Promise<{ ok: boolean; status?: string; error?: string }>,
    interrupt: (projectId: string, id: string) =>
      ipcRenderer.invoke(IPC.PULSE_INTERRUPT, { projectId, id }) as Promise<{ ok: boolean; error?: string }>,
    ack: (projectId: string, id: string) =>
      ipcRenderer.invoke(IPC.PULSE_ACK, { projectId, id }) as Promise<{ ok: boolean; error?: string }>,
  },
  surfaces: {
    list: (filter?: { paneId?: string; projectId?: string | null; runId?: string; viewer?: string; all?: boolean }) =>
      ipcRenderer.invoke(IPC.SURFACES_LIST, filter ?? {}) as Promise<{ surfaces: import('../shared/surfaces').Surface[] }>,
    get: (id: string) =>
      ipcRenderer.invoke(IPC.SURFACES_GET, { id }) as Promise<{ surface: import('../shared/surfaces').Surface | null }>,
    counts: () =>
      ipcRenderer.invoke(IPC.SURFACES_COUNTS) as Promise<{ unseen: Record<string, number>; total: Record<string, number> }>,
    seen: (id: string) =>
      ipcRenderer.invoke(IPC.SURFACES_SEEN, { id }) as Promise<{ surface: import('../shared/surfaces').Surface | null }>,
    pin: (id: string, primary: boolean) =>
      ipcRenderer.invoke(IPC.SURFACES_PIN, { id, primary }) as Promise<{ surface: import('../shared/surfaces').Surface | null }>,
    viewers: (projectId: string | null) =>
      ipcRenderer.invoke(IPC.SURFACES_VIEWERS, { projectId }) as Promise<{ viewers: import('../shared/surfaces').ViewerDef[] }>,
    onUpdated: (cb: (payload: { surface: import('../shared/surfaces').Surface }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: Parameters<typeof cb>[0]) => cb(payload)
      ipcRenderer.on(IPC.SURFACES_UPDATED, handler)
      return () => { ipcRenderer.removeListener(IPC.SURFACES_UPDATED, handler) }
    },
    onOpen: (cb: (payload: { surfaceId: string; size?: import('../shared/surfaces').OpenSize }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: Parameters<typeof cb>[0]) => cb(payload)
      ipcRenderer.on(IPC.SURFACES_OPEN, handler)
      return () => { ipcRenderer.removeListener(IPC.SURFACES_OPEN, handler) }
    },
  },

  // Events (main → renderer subscriptions)
  onDomainsUpdated: (cb: () => void) => {
    ipcRenderer.on(IPC.DOMAINS_UPDATED, cb)
    return () => { ipcRenderer.removeListener(IPC.DOMAINS_UPDATED, cb) }
  },
  /** OS appearance flipped (main-driven via nativeTheme). The renderer
   *  re-applies the theme when it's in 'auto' mode. */
  onOsThemeUpdated: (cb: (info: { dark: boolean }) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, info: { dark: boolean }) => cb(info)
    ipcRenderer.on(IPC.OS_THEME_UPDATED, handler)
    return () => { ipcRenderer.removeListener(IPC.OS_THEME_UPDATED, handler) }
  },
  onSignalCreated: (cb: (signal: unknown) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, signal: unknown) => cb(signal)
    ipcRenderer.on(IPC.SIGNAL_CREATED, handler)
    return () => { ipcRenderer.removeListener(IPC.SIGNAL_CREATED, handler) }
  },
  /** Main-pushed navigation request — fired when an agent calls
   *  `workspace.layout.activateTab` (or a future programmatic source).
   *  The renderer routes this through the same `workspace-navigate`
   *  CustomEvent the toast click-through uses, so the actual focus
   *  logic stays in one place. */
  onRequestNavigate: (
    cb: (payload: { domainId: string | null; tabId?: string; paneId?: string; navigationId?: string }) => void,
  ) => {
    const handler = (
      _e: Electron.IpcRendererEvent,
      payload: { domainId: string | null; tabId?: string; paneId?: string; navigationId?: string },
    ) => cb(payload)
    ipcRenderer.on(IPC.WINDOW_REQUEST_NAVIGATE, handler)
    return () => { ipcRenderer.removeListener(IPC.WINDOW_REQUEST_NAVIGATE, handler) }
  },
  reportNavigationResult: (navigationId: string, result: { ok: boolean; reason?: string }) =>
    ipcRenderer.send(IPC.WINDOW_NAVIGATE_RESULT, { navigationId, ...result }),
  /** Main-pushed (419): a mouse back/forward button as Electron's app-command. Windows and Linux only; never on a Mac. */
  onAppCommand: (cb: (dir: 'back' | 'forward') => void) => {
    const handler = (_e: Electron.IpcRendererEvent, dir: 'back' | 'forward') => cb(dir)
    ipcRenderer.on(IPC.WINDOW_APP_COMMAND, handler)
    return () => { ipcRenderer.removeListener(IPC.WINDOW_APP_COMMAND, handler) }
  },
  /** Main-pushed: an agent asked for one of the overlays (agents radar,
   *  sessions, stats, settings, shortcuts) via workspace.layout.openOverlay. */
  onOpenOverlay: (
    cb: (payload: { overlay: 'agents' | 'sessions' | 'stats' | 'settings' | 'shortcuts' }) => void,
  ) => {
    const handler = (
      _e: Electron.IpcRendererEvent,
      payload: { overlay: 'agents' | 'sessions' | 'stats' | 'settings' | 'shortcuts' },
    ) => cb(payload)
    ipcRenderer.on(IPC.WINDOW_OPEN_OVERLAY, handler)
    return () => { ipcRenderer.removeListener(IPC.WINDOW_OPEN_OVERLAY, handler) }
  },
  /** Main-pushed: focus a preview tab in the right panel (agent openPreview). */
  onPreviewActivate: (cb: (payload: { tabId: string; ownerTabId?: string }) => void) => {
    const handler = (
      _e: Electron.IpcRendererEvent,
      payload: { tabId: string; ownerTabId?: string },
    ) => cb(payload)
    ipcRenderer.on(IPC.PREVIEW_ACTIVATE, handler)
    return () => { ipcRenderer.removeListener(IPC.PREVIEW_ACTIVATE, handler) }
  },
}

contextBridge.exposeInMainWorld('workspace', api)

// Type declaration for renderer
export type WorkspaceAPI = typeof api
