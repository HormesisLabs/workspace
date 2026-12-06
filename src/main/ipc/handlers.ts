import { registerStorageSettingsIpc } from '../services/scratch-gc/settings-ipc'
import { registerFilteredMoveHandlers } from '../services/accounts/filtered-move-host'
import { registerFounderBroadcastIpc } from '../services/founder-broadcast-host'
import { registerTranscriptArchiveIpc } from '../services/transcript-archive/host'
import { registerPerfSnapshotIpc } from '../services/perf-snapshot/host'
import { registerNeedsYouLearnedIpc } from '../services/needs-you-learned-ipc'
import { visibleAgentStatus } from '../../shared/agent-visible-status'
import { agentLivenessHost } from '../services/agent-liveness-wiring'
import { CONSENT_REQUIRED_REASON, GlobalConfigConsentRequiredError, GlobalConfigRefusedError, SECONDARY_CONFIG_REASON, isSecondaryInstance } from '../services/instance'
import { allowGlobalConfig, claimConsentUpdate, declineGlobalConfig, globalConfigConsentState, recheckNodeRuntime, removeWorkspaceConfig } from '../services/global-config-consent'
import { lanes } from '../services/lanes/host'
import { packAgentPanesDelta, type AgentPanesSent } from '../../shared/agent-panes-wire'
import { startupScheduler } from '../services/startup-scheduler'
import { obligationRuntime } from '../services/agent-graph/review-return/obligation-runtime'
import { supervisorOwner as obligationOwner } from '../services/agent-graph/supervision/runtime'
import { registerClaudePlanUsageHandlers } from '../services/claude-plan-usage-ipc'
import { registerCodexUsageHandlers } from '../services/codex-usage'
import { registerMapFrameHandlers } from '../services/map-frame-broker'
import { registerWindowChromeHandlers } from '../services/window-chrome'
import { registerAccountsHandlers } from '../services/accounts/accounts-ipc'
import { registerAccountSwitchHandlers } from '../services/accounts/switch-host'
import { pendingMoveOf, registerMoveWhenIdleHandlers } from '../services/accounts/move-when-idle-host'
import { paneWaitOf } from '../services/pane-waits'
import { approvals as permissionApprovals } from '../services/permission-approvals-host'
import type { ApprovalEpisode } from '../services/permission-approvals'
import { leadPendingApprovals } from '../../shared/lead-approvals'
import { DEFAULT_CLAUDE_ACCOUNT_ID } from '../../shared/accounts'
import { registerAccountChipsHandlers } from '../services/accounts/chips-host'
import { registerCapacityHandlers } from '../services/accounts/capacity-host'
import { registerAccountsDiscoverHandlers } from '../services/accounts/discover-host'
import { registerAutoSwitchHandlers } from '../services/accounts/autoswitch-host'
import { registerPlacementHandlers } from '../services/accounts/placement-host'
import { registerTermsAccept } from '../services/terms-accept-host'
import { contextCaps, registerContextCapsHandlers } from '../services/context-caps/live'
import { accountStore } from '../services/accounts/profiles'
import { ClaudeFolderNeededError, noteHumanProject } from '../services/accounts/folder-trust'
import { askForClaudeFolder } from '../services/accounts/folder-trust-host'
import { resolveSpawnAccount } from '../services/accounts/resolve'
import { effectiveDefaultId, signInProblem } from '../services/accounts/identity-host'
import { registerThroughputProfileHandlers } from '../services/agent-activity/profile-api'
import { agentActivity } from '../services/agent-activity'
import { rendererHealthReport, workspaceHealth } from '../services/workspace-health'
import { restartResume } from '../services/restart-resume'
import { handoffWaitsFor, homeReceipts, owedHandoffEndsFor } from '../services/handoff-waits-host'
import type { HandoffWait } from '../../shared/handoff-wait'
import { interactions } from '../services/agent-interactions'
import { setHomeLayoutSaveState } from '../services/home-layout-health'
import { delegationCloses } from '../services/delegation-close-host'
import { memoryRequest } from '../services/memory'
import { ipcMain, app, dialog, BrowserWindow } from 'electron'
import { v4 as uuid } from 'uuid'
import { eq, and, gte, lte, asc, inArray, or } from 'drizzle-orm'
import { homedir } from 'os'
import {
  getDb,
  domains,
  tasks,
  dailyTodos,
  signals,
  knowledgeNodes,
  knowledgeEdges,
  agentMessages,
  integrations,
  integrationEvents,
  terminalSessions,
  terminalTabs,
  analyticsTable,
} from '../services/database'
import { IPC } from '../../shared/ipc-channels'
import { getLogger } from '../services/logger'
import { VIEWER_OPEN_EXTS, SOURCE_EDIT_EXTS } from '../../shared/safe-paths'
import { isTerminalReport, ptyManager, takeHumanKeyInput } from '../services/pty-manager'
import { USER_VIA_WINDOW } from '../services/brief-cover'
import { observeTerminalWrite } from '../services/terminal-input-diagnostics'
import { setColorScheme } from '../services/terminal-theme'
import { killClaudeProcess, resolveSessionIdForPid } from '../services/claude-discovery'
import { tabStore } from '../services/tab-store'
import { noteGridArea } from '../services/terminal-grid-area'
import { keepWorktreeProjectSeparate, mergeProjectIntoOwner, noteHumanReopenedProject, undoProjectMerge, worktreeMergeInfo } from '../services/worktree-project-host'
import { resumeCandidates, resumeInPane } from '../services/lead-resume-host'
import { getLicenseStatus, activateLicense } from '../services/license'
import { LICENSE_EXPIRED_CODE } from '../../shared/license'
import { loadPlanFile, savePlanFile, planExists } from '../services/plan-files'
import { aggregateWorkspaceTimeline } from '../services/workspace-timeline'
import { getGitStatus } from '../services/git-status'
import { GitStatusWatcher, nodeGitWatchDeps } from '../services/git-status-watch'
import { scanForProjects, resolveScanRoot } from '../services/project-scanner'
import {
  listProjects as railwayListProjects,
  listDeployments as railwayListDeployments,
  getStatus as railwayGetStatus,
  resetRailwayCache,
} from '../services/railway'
import {
  getSettings,
  setRailwayWebhookSecret,
  setScanRoot,
  setAgentApproval,
  setRoleModel,
  setCodexAutoReview,
  getHelperModelSettings,
  setHelperModel,
} from '../services/settings'
import { installIntoClaude, getClaudeInstallStatus } from '../services/claude-config'
import { installIntoCodex, getCodexInstallStatus } from '../services/codex-config'
import { pushToast, founderView, lookAwayNative } from '../services/toast'
import { onSleepSpansChanged, sleepSpans } from '../services/awake-clock'
import { noteToastListener } from '../services/toast-listener'
import { decideJudge, getJudge, listJudge, viewJudge } from '../services/judge-service'
import { registerAgentAllowIpc } from '../services/agent-allow-rules-host'
import * as surfaces from '../services/surface-service'
import { reportsService } from '../services/reports/host'
import type { SplitNode, SplitDirection, PaneKind } from '../../shared/splitTree'
import { FEATURES } from '../../shared/feature-flags'
import { linkRailwayProject, setRailwayTokenFounderOnly } from '../services/railway-link'
import { archivePanes, archivedCounts, previewArchive, runArchivePlan, setKeepAlive, setMapPinnedPanes, unarchivePanes } from '../services/pane-archive-host'
import { leaves as treeLeaves } from '../../shared/splitTree'
import { humanSetTabGroup } from '../services/human-lead-filing'

export function registerIpcHandlers(): void {
  registerFounderBroadcastIpc()
  registerStorageSettingsIpc()
  registerTranscriptArchiveIpc()
  registerPerfSnapshotIpc()
  registerNeedsYouLearnedIpc()
  ipcMain.handle(IPC.OBLIGATION_STATUS, () => {
    const r=obligationRuntime();return {assignments:r.ledger.view(),escalations:r.ledger.snapshot().escalations,nextCheckAt:r.nextCheckAt,monitorError:r.error??null,nativeWakeEnabled:false}
  })
  ipcMain.handle(IPC.OBLIGATION_RECOVER, (_event, p: {id:string;obligationId:string;evidence:string;replacementPtyId?:string;action?:'recover'|'pause'|'resumeTracking'|'cancel'}) => {
    const r=obligationRuntime(), replacement=p.replacementPtyId?obligationOwner(p.replacementPtyId):undefined
    if(p.replacementPtyId&&!replacement)throw Error('Replacement pane is not a live recorded provider owner')
    const assignment=r.ledger.snapshot().assignments.find(a=>a.id===p.id);if(!assignment||assignment.next!==p.obligationId)throw Error('Stale recovery target')
    if(p.action==='pause'||p.action==='resumeTracking')r.ledger.pause(assignment.lead,p.id,p.action==='pause')
    else if(p.action==='cancel')r.ledger.cancel(assignment.lead,p.id)
    else r.ledger.manualRecovery(p.id,p.obligationId,p.evidence,replacement)
    r.changed()
    return {ok:true,nativeWake:false}
  })
  ipcMain.handle('settings:role-model', async (_e, params) => { await setRoleModel(params.role, params.model); return { ok: true } })
  ipcMain.handle(IPC.APPROVAL_HELPER_MODEL_GET, (_e, params?: { projectId?: unknown }) => getHelperModelSettings(typeof params?.projectId === 'string' ? params.projectId : null))
  ipcMain.handle(IPC.APPROVAL_HELPER_MODEL_SET, async (_e, params: { model?: unknown; projectId?: unknown }) => {
    const projectId = typeof params?.projectId === 'string' ? params.projectId : undefined
    await setHelperModel(params?.model as never, projectId)
    return getHelperModelSettings(projectId ?? null)
  })
  const db = getDb()
  ipcMain.handle(IPC.AGENT_APPROVAL, async (_e, params) => { await setAgentApproval(params.agent, params.mode); return { ok: true } })
  ipcMain.handle(IPC.AGENT_INTERACTIONS, () => homeReceipts(interactions()))
  ipcMain.handle(IPC.AGENT_OWED_HANDOFF_ENDS, () => owedHandoffEndsFor())
  ipcMain.handle(IPC.AGENT_INTERACTION_DONE, async (_e, id: unknown) => {
    if (typeof id !== 'string' || !id) return { ok: false, error: 'id required' }
    return (await delegationCloses()?.markDone(id, undefined)) ?? { ok: false, error: 'not ready' }
  })
  // Workspace Health: the renderer only reads the finished report and asks for
  // actions; evaluation stays on main's timer.
  // 381: a window reads the report as this build may show it (a public build: plain wording, no cleanup action).
  ipcMain.handle(IPC.HEALTH_REPORT, () => rendererHealthReport(workspaceHealth().report()))
  ipcMain.handle(IPC.HEALTH_REFRESH, async () => rendererHealthReport(await workspaceHealth().evaluate()))
  ipcMain.handle(IPC.HEALTH_ACT, (_e, p: { findingId: string; actionId: string; apply?: boolean; planId?: string; paneIds?: string[]; paths?: string[] }) =>
    workspaceHealth().act(p.findingId, p.actionId, { apply: p.apply === true, via: 'ui', planId: p.planId, paneIds: p.paneIds, paths: Array.isArray(p.paths) ? p.paths.map(String) : undefined }))
  ipcMain.handle(IPC.HEALTH_DISMISS, (_e, p: { findingId: string }) => ({ ok: workspaceHealth().dismiss(p.findingId) }))
  // 651: the human's Clear all and its Undo; the panel sends the ids it shows. Not offered over MCP or the API.
  const idList = (ids: unknown): string[] => (Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [])
  ipcMain.handle(IPC.HEALTH_CLEAR_ALL, (_e, p: { ids?: unknown }) => workspaceHealth().clearAll(idList(p?.ids)))
  ipcMain.handle(IPC.HEALTH_RESTORE, (_e, p: { ids?: unknown }) => ({ shown: workspaceHealth().restoreCleared(idList(p?.ids)) }))
  // Restart-resume (D38): the Interrupted card reads the report and asks for
  // Continue; detection stays on main's timers.
  ipcMain.handle(IPC.INTERRUPTED_REPORT, () => restartResume().report())
  ipcMain.handle(IPC.INTERRUPTED_CONTINUE, (_e, p: { paneId: string }) => restartResume().continue(String(p?.paneId ?? ''), 'ui'))
  ipcMain.handle(IPC.INTERRUPTED_CONTINUE_ALL, (_e, p: { paneIds?: string[] } | undefined) =>
    restartResume().continueAll('ui', Array.isArray(p?.paneIds) ? p!.paneIds!.map(String) : undefined))
  ipcMain.handle(IPC.SETTINGS_SET_ARCHIVE, async (_e, params: { archiveIdleMinutes?: number; archiveTierHours?: number }) => {
    const { setArchivePrefs } = await import('../services/settings')
    return setArchivePrefs({ archiveIdleMinutes: params?.archiveIdleMinutes, archiveTierHours: params?.archiveTierHours })
  })
  ipcMain.handle(IPC.SETTINGS_SET_RESTORE, async (_e, params: { autoContinueInterrupted?: boolean; autoResumeScheduledGraphNodes?: boolean; keepAwakeOnPower?: boolean }) => {
    const { setRestorePrefs } = await import('../services/settings')
    const prefs = await setRestorePrefs(params ?? {})
    // 428: the keep-awake switch takes effect now, not at the next look at the fleet.
    if (typeof params?.keepAwakeOnPower === 'boolean') void import('../services/keep-awake-host').then((m) => m.keepAwakeSettingChanged()).catch(() => {})
    return prefs
  })
  ipcMain.handle(IPC.SETTINGS_GET_SUBAGENTS, async (_e, params: { projectId?: unknown }) => {
    const { getSubagentsAllowedSync } = await import('../services/settings')
    return { allowed: typeof params?.projectId === 'string' && getSubagentsAllowedSync(params.projectId) }
  })
  ipcMain.handle(IPC.SETTINGS_SET_SUBAGENTS, async (_e, params: { projectId: string; allowed: boolean }) => {
    const { setSubagentsAllowed, getSubagentsAllowedSync } = await import('../services/settings')
    await setSubagentsAllowed(params?.projectId, params?.allowed)
    return { allowed: getSubagentsAllowedSync(params.projectId) }
  })
  ipcMain.handle(IPC.SETTINGS_SET_IDLE_REDELIVER, async (_e, params: { minutes: number }) => {
    const { setIdleRedeliverMin, getIdleRedeliverMsSync } = await import('../services/settings')
    await setIdleRedeliverMin(Number(params?.minutes))
    return { idleRedeliverMin: getIdleRedeliverMsSync() / 60_000 }
  })
  // IPC twin of GET /api/agents/last-message (keyed by PTY sessionId): Home Work closes handoffs on DELIVERED lines.
  ipcMain.handle(IPC.AGENT_LAST_MESSAGE, async (_e, params: { sessionId?: unknown }) => {
    const found = typeof params?.sessionId === 'string' ? tabStore.findPaneByAnyId(params.sessionId) : null // 318: any id it had
    if (!found || (found.leaf.paneKind !== 'claude' && found.leaf.paneKind !== 'codex' && found.leaf.paneKind !== 'antigravity')) return { found: false, conversationId: null, reason: 'no Claude/Codex pane with that session' }
    const { readAgentLastMessage } = await import('../services/agent-last-message')
    return readAgentLastMessage(found.leaf)
  })
  ipcMain.handle(IPC.MEMORY_REQUEST, (_e, request) => memoryRequest(request))

  // ── System ────────────────────────────────────────────

  ipcMain.handle(IPC.APP_GET_PATH, (_e, name: 'home' | 'userData' | 'documents') => {
    if (name === 'home') return homedir()
    return app.getPath(name)
  })

  ipcMain.handle(
    IPC.DIALOG_OPEN_DIRECTORY,
    async (_e, params?: { defaultPath?: string; title?: string }) => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const result = await dialog.showOpenDialog(win, {
        title: params?.title ?? 'Select project folder',
        defaultPath: params?.defaultPath ?? `${homedir()}/Work`,
        properties: ['openDirectory', 'createDirectory'],
      })
      if (result.canceled || !result.filePaths.length) return null
      return result.filePaths[0]
    },
  )

  ipcMain.handle(
    IPC.DIALOG_OPEN_IMAGE,
    async (_e, params?: { defaultPath?: string; title?: string }) => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const result = await dialog.showOpenDialog(win, {
        title: params?.title ?? 'Choose an icon image',
        defaultPath: params?.defaultPath ?? `${homedir()}`,
        properties: ['openFile'],
        filters: [{ name: 'Images', extensions: ['png', 'svg', 'jpg', 'jpeg', 'ico', 'gif', 'webp'] }],
      })
      if (result.canceled || !result.filePaths.length) return null
      return result.filePaths[0]
    },
  )

  // Generic single-file picker — backs the preview panel's "Open file" button.
  // No extension filter (the preview classifies whatever it gets); returns the
  // chosen absolute path or null on cancel.
  ipcMain.handle(
    IPC.DIALOG_OPEN_FILE,
    async (_e, params?: { defaultPath?: string; title?: string }) => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      // Scope the picker to what the preview can actually render — the dialog's
      // type selector shows "Supported files" by default, with "All files" as
      // an escape hatch. Electron wants extensions WITHOUT the leading dot.
      const supported = [...VIEWER_OPEN_EXTS, ...SOURCE_EDIT_EXTS]
        .map((e) => e.replace(/^\./, ''))
        .sort((a, b) => a.localeCompare(b))
      const result = await dialog.showOpenDialog(win, {
        title: params?.title ?? 'Open a file',
        defaultPath: params?.defaultPath ?? homedir(),
        properties: ['openFile'],
        filters: [
          { name: 'Supported files', extensions: supported },
          { name: 'All files', extensions: ['*'] },
        ],
      })
      if (result.canceled || !result.filePaths.length) return null
      return result.filePaths[0]
    },
  )

  // ── Authoritative TabStore IPC ─────────────────────────────────
  // Legacy terminal-tabs:* IPC (load/save/delete) used to live here as a
  // duct-tape replicator for the renderer's in-memory store. Deleted
  // 2026-05-16 — TabStore owns persistence now, the renderer reads via
  // snapshot() + reconciles via TAB_CHANGED broadcasts.
  // Renderer reads via SNAPSHOT (initial) / GET (single tab) and listens for
  // TAB_CHANGED broadcasts. Mutations are fire-and-forget — the broadcast is
  // the only canonical signal to the renderer that state has changed.

  ipcMain.handle(IPC.TABS_SNAPSHOT, () => tabStore.snapshot())
  ipcMain.handle(IPC.TABS_GET, (_e, params: { id: string }) => tabStore.get(params.id) ?? null)
  ipcMain.handle(IPC.TABS_GET_MANY, (_e, params: { ids: string[] }) => {
    if (!Array.isArray(params?.ids) || params.ids.some(id => typeof id !== 'string')) throw new Error('Expected tab IDs')
    return Object.fromEntries([...new Set(params.ids)].map(id => [id, tabStore.get(id) ?? null]))
  })

  ipcMain.handle(
    IPC.TABS_ADD,
    (_e, params: {
      sessionId: string
      domainId: string | null
      cwd: string
      title: string
      paneKind?: PaneKind
      region?: string
      ownerTabId?: string
      tabId?: string
      paneId?: string
      claudeSessionId?: string
      codexSessionId?: string
    }) => tabStore.addTab(params),
  )

  ipcMain.handle(
    IPC.TABS_SPLIT_PANE,
    (_e, params: {
      tabId: string
      paneId: string
      direction: SplitDirection
      newSessionId: string
      newPaneKind?: PaneKind
      newCwd?: string
    }) => tabStore.splitPane(params),
  )

  ipcMain.handle(
    IPC.TABS_CLOSE_PANE,
    (_e, params: { tabId: string; paneId: string }) =>
      tabStore.closePane(params.tabId, params.paneId),
  )

  ipcMain.handle(IPC.TABS_REMOVE, (_e, params: { tabId: string }) => {
    tabStore.removeTab(params.tabId)
  })

  // Undo close: reopen the most-recently-closed tab (respawns its panes; claude
  // panes resume their conversation). Returns the reopened tab so the renderer
  // can navigate to it, or null if the undo stack is empty.
  ipcMain.handle(IPC.TABS_REOPEN_LAST, () => tabStore.reopenLastClosed())

  ipcMain.handle(
    IPC.TABS_REPLACE_TREE,
    (_e, params: { tabId: string; tree: SplitNode; activePaneId: string }) =>
      tabStore.replaceTabTree(params.tabId, params.tree, params.activePaneId),
  )

  ipcMain.handle(
    IPC.TABS_MERGE_INTO_PANE,
    (_e, params: {
      sourceTabId: string
      targetTabId: string
      targetPaneId: string
      direction: SplitDirection
      placement: 'before' | 'after'
    }) => tabStore.mergeTabIntoPane(params),
  )

  ipcMain.handle(
    IPC.TABS_EJECT_PANE,
    (_e, params: { tabId: string; paneId: string }) =>
      tabStore.ejectPane(params.tabId, params.paneId),
  )

  ipcMain.handle(IPC.TABS_CAPTURE_CLAUDE_SESSIONS, () => {
    tabStore.captureClaudeSessionsForActivePanes()
  })

  ipcMain.handle(IPC.TABS_RESPAWN_PANE, (_e, params: { tabId: string; paneId: string }) => {
    tabStore.respawnLeaf(params.tabId, params.paneId)
  })

  ipcMain.handle(IPC.TABS_MARK_PANE_EXITED, (_e, params: { tabId: string; paneId: string }) => {
    tabStore.markPaneExited(params.tabId, params.paneId)
  })

  // Pane archive (founder.139). A human archiving from the tab menu overrides
  // idleness and visibility, never a hard keep (draft, live work, monitor,
  // open work); the refusal comes back with its reasons.
  ipcMain.handle(IPC.TABS_ARCHIVE_PANE, async (_e, params: { tabId: string; paneId: string }) => {
    const [result] = await archivePanes([params.paneId], 'human')
    return result
  })
  // Reveal/click: no fire — the TerminalPane that mounts for the fresh session
  // fires the resume behind its spawn curtain, as a fresh spawn.
  ipcMain.handle(IPC.TABS_UNARCHIVE_PANE, (_e, params: { tabId: string; paneId: string }) => {
    const [result] = unarchivePanes([params.paneId])
    return { ok: result.ok, sessionId: result.sessionId, error: result.error }
  })
  // 308: a held pane's map card selected or opened = a human reveal.
  ipcMain.handle(IPC.TABS_SLOT_HOLDS, () => tabStore.agentSlotHolds())
  ipcMain.handle(IPC.TABS_REVEAL_PANE, (_e, params: { paneId: string }) => tabStore.revealPane(String(params?.paneId ?? '')))
  // 645 r2: Home's pins (renderer localStorage) for the Archived tier, which never hides a pinned pane.
  ipcMain.handle(IPC.TABS_MAP_PINNED_PANES, (_e, params: { paneIds?: unknown }) => ({ ok: true, pinned: setMapPinnedPanes(Array.isArray(params?.paneIds) ? params.paneIds : []) }))
  // 375: Open on a Needs-you item whose asker is not live in a tab.
  ipcMain.handle(IPC.TABS_OPEN_ASKER, async (_e, params: { paneId?: unknown; sessionId?: unknown; projectId?: unknown; name?: unknown; attentionKey?: unknown }) => {
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
    const paneId = str(params?.paneId)
    if (!paneId) return { ok: false, how: 'gone', actor: null, note: 'This item names no pane to open.' }
    return (await import('../services/needs-you-asker-host')).openAskerLive({ paneId, sessionId: str(params.sessionId), projectId: str(params.projectId) ?? null, name: str(params.name), attentionKey: str(params.attentionKey) })
  })
  ipcMain.handle(IPC.TABS_SET_KEEP_ALIVE, (_e, params: { tabId: string; paneId: string | null; on: boolean; reason?: string }) => {
    const tab = tabStore.get(params.tabId)
    if (!tab) return { ok: false, error: 'tab not found' }
    const paneIds = params.paneId ? [params.paneId] : treeLeaves(tab.tree).filter((l) => l.paneKind !== 'view').map((l) => l.id)
    return setKeepAlive(params.tabId, paneIds, params.on ? { reason: params.reason?.trim() || 'kept alive from the tab menu', at: Date.now(), by: 'human' } : null)
  })
  ipcMain.handle(IPC.ARCHIVE_PREVIEW, (_e, params?: { projectId?: string }) => previewArchive({ projectId: params?.projectId }))
  ipcMain.handle(IPC.ARCHIVE_RUN, (_e, params: { planId: string; paneIds: string[] }) => runArchivePlan(params))
  ipcMain.handle(IPC.ARCHIVE_COUNTS, () => archivedCounts())
  // Auto-retire (154): dry run (read-only table with keep reasons), a manual pass on chosen panes, the records, the setting.
  ipcMain.handle(IPC.RETIRE_DRY_RUN, async (_e, params?: { projectId?: string }) => (await import('../services/retire-host')).retireDryRun(undefined, { projectId: params?.projectId }))
  ipcMain.handle(IPC.RETIRE_RUN, async (_e, params: { paneIds?: string[] }) => (await import('../services/retire-host')).runRetirePass(undefined, { paneIds: params?.paneIds }))
  ipcMain.handle(IPC.RETIRE_RECORDS, async (_e, params?: { projectId?: string; query?: string }) => (await import('../services/retire-host')).listRecords(params ?? {}))
  ipcMain.handle(IPC.RETIRE_PREFS_GET, async () => (await import('../services/settings')).getRetirePrefsSync())
  ipcMain.handle(IPC.RETIRE_PREFS_SET, async (_e, patch: { enabled?: boolean; idleMin?: number }) => (await import('../services/settings')).setRetirePrefs(patch))

  ipcMain.handle(IPC.TABS_RESTART_PANE, (_e, params: { tabId: string; paneId: string }) => {
    tabStore.restartLeaf(params.tabId, params.paneId)
  })

  ipcMain.handle(IPC.TABS_RESTART_TAB, (_e, params: { tabId: string }) => {
    tabStore.restartTab(params.tabId)
  })

  ipcMain.handle(IPC.TABS_RESTART_AGENT_PANES, () => ({
    restarted: tabStore.restartAgentPanes(),
  }))

  ipcMain.handle(
    IPC.TABS_SET_BRANCH_RATIO,
    (_e, params: { tabId: string; branchId: string; ratioA: number }) => {
      tabStore.setBranchSplitRatio(params.tabId, params.branchId, params.ratioA)
    },
  )

  ipcMain.handle(
    IPC.TABS_CREATE_VIEW_PANE,
    (
      _e,
      params: {
        viewKind: string
        domainId: string | null
        title?: string
        cwd?: string
        initialState?: Record<string, unknown>
        region?: string
        /** For a region tab: the MAIN tab it belongs to. */
        ownerTabId?: string
      },
    ) => tabStore.createViewPane(params),
  )

  ipcMain.handle(
    IPC.TABS_UPDATE_VIEW_STATE,
    (_e, params: { tabId: string; paneId: string; patch: Record<string, unknown> }) => {
      tabStore.updateViewState(params.tabId, params.paneId, params.patch)
    },
  )

  // Open (or jump to) a file preview in a layout region — the right-side
  // preview panel. Create-or-jump by path so duplicates don't pile up.
  ipcMain.handle(
    IPC.TABS_OPEN_PREVIEW_IN_REGION,
    (
      _e,
      params: {
        path: string
        region?: string
        line?: number
        domainId?: string | null
        /** The MAIN tab this preview belongs to — the tab whose terminal was
         *  clicked, or the tab the user was on when they picked a file. */
        ownerTabId?: string
      },
    ) =>
      tabStore.openPreviewInRegion(
        params.path,
        params.region ?? 'right',
        params.line,
        params.domainId ?? null,
        params.ownerTabId,
      ),
  )

  // Open a view (e.g. Preview) BESIDE a specific source pane — the renderer
  // equivalent of the agent-pane routing in /api/preview. Used when the user
  // clicks a file link in a terminal: the preview must land in THAT terminal's
  // tab, not jump to wherever a preview pane already happens to live. Refreshes
  // a same-kind view already in the source tab; otherwise splits beside the
  // source pane. Returns the target { tabId, paneId } so the renderer navigates.
  ipcMain.handle(
    IPC.TABS_OPEN_VIEW_BESIDE,
    (
      _e,
      params: { tabId: string; paneId: string; viewKind: string; viewState: Record<string, unknown> },
    ) => {
      const inTab = tabStore.findViewPaneInTab(params.tabId, params.viewKind)
      if (inTab) {
        tabStore.updateViewState(inTab.tabId, inTab.paneId, params.viewState)
        tabStore.setActivePane(inTab.tabId, inTab.paneId)
        return inTab
      }
      return tabStore.splitViewBesidePane(
        params.tabId,
        params.paneId,
        params.viewKind,
        params.viewState,
      )
    },
  )

  ipcMain.on(IPC.TERMINAL_SET_COLOR_SCHEME, (_e, scheme: 'light' | 'dark') => {
    if (scheme === 'light' || scheme === 'dark') setColorScheme(scheme)
    // Note: running Claude panes don't re-detect theme. Renderer surfaces a
    // "restart to apply" toast on actual theme flips; users hit that button
    // → `app:relaunch` IPC → app.relaunch + quit → boot reads correct
    // COLORFGBG, prefix wraps every restored pane's autocommand with the
    // current scheme. We don't try /theme PTY-broadcast: claude's /theme
    // command is picker-only (no inline arg) so direct switching isn't
    // possible from outside the running process.
  })

  // Startup scheduler: the Home map reports the panes inside its viewport
  // (needs-you → working → leads → idle); queued ones move up to P1.
  ipcMain.on(IPC.STARTUP_VIEWPORT, (_e, params: { panes?: Array<{ paneId: string; rank: number }> }) => {
    if (Array.isArray(params?.panes)) startupScheduler().reprioritize(params.panes.filter((p) => typeof p?.paneId === 'string').map((p) => ({ id: p.paneId, rank: Number(p.rank) || 0 })))
  })

  ipcMain.handle(IPC.TERMINAL_TRIGGER_AUTOCOMMAND, (_e, params: { id: string }) => {
    return { fired: ptyManager.triggerDeferredAutoCommand(params.id) }
  })

  const outputWindows = new Set<number>()
  ipcMain.handle(IPC.TERMINAL_SET_VISIBLE, (e, params: { id: string; visible: boolean }) => {
    if (!outputWindows.has(e.sender.id)) {
      const id = e.sender.id
      outputWindows.add(id)
      e.sender.once('destroyed', () => { outputWindows.delete(id); ptyManager.forgetOutputWindow(id) })
      e.sender.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
        if (mainFrame && !inPlace) ptyManager.forgetOutputWindow(id)
      })
    }
    ptyManager.setSessionVisible(params.id, params.visible, e.sender.id)
  })

  ipcMain.handle(
    IPC.TABS_MOVE_TO_DOMAIN,
    (_e, params: { tabId: string; targetDomainId: string | null }) =>
      tabStore.moveTabToDomain(params.tabId, params.targetDomainId),
  )

  ipcMain.handle(
    IPC.TABS_SET_ACTIVE_TAB,
    (_e, params: { domainId: string | null; tabId: string; source?: string }) => {
      tabStore.setActiveTab(params.domainId, params.tabId, params.source)
    },
  )

  ipcMain.handle(
    IPC.TABS_SET_ACTIVE_PANE,
    (_e, params: { tabId: string; paneId: string }) => {
      tabStore.setActivePane(params.tabId, params.paneId)
    },
  )

  ipcMain.handle(IPC.TABS_RENAME, (_e, params: { tabId: string; title: string }) => {
    tabStore.renameTab(params.tabId, params.title)
  })

  ipcMain.handle(IPC.TABS_RENAME_BY_USER, (_e, params: { tabId: string; title: string }) => {
    tabStore.renameTabByUser(params.tabId, params.title)
  })

  ipcMain.handle(
    IPC.TABS_SET_PANE_TITLE,
    (_e, params: { tabId: string; paneId: string; title: string }) => {
      // This channel carries xterm OSC titles from the grid — the one caller
      // whose titles need the ownership gate (shell noise from a pane the
      // agent doesn't own yet must not become a name).
      tabStore.setPaneTitle(params.tabId, params.paneId, params.title, { fromTerminal: true })
    },
  )

  ipcMain.handle(IPC.TABS_SET_COLOR, (_e, params: { tabId: string; colorId: string | null }) => {
    tabStore.setTabColor(params.tabId, params.colorId)
  })

  // 674: the human filing a tab under Lead promotes its agents (services/human-lead-filing.ts).
  ipcMain.handle(IPC.TABS_SET_GROUP, (_e, params: { tabId: string; group: string | null }) => {
    humanSetTabGroup(tabStore, params.tabId, params.group)
  })

  ipcMain.handle(
    IPC.TABS_SET_FLEET,
    (
      _e,
      params: {
        tabId: string
        paneId: string
        fleetId: string | null
        role?: 'chief' | 'worker'
      },
    ) => {
      // Gated like the HTTP twin (api-server 404s these when fleet is off) —
      // otherwise the flag-disabled feature can still stamp fleet membership
      // into the persisted tree / restructure tabs via the renderer.
      if (!FEATURES.fleet) return
      tabStore.setFleetMembership(params.tabId, params.paneId, params.fleetId, params.role)
    },
  )

  // A3 (358): what Tile fleet measures a readable pane against, whichever caller tiles (menu, chip, API, MCP).
  // A3 r2 (Codex #3): with the fleet switched off the receiver keeps nothing, whatever a renderer sends.
  ipcMain.on(IPC.TERMINAL_GRID_AREA, (_e, area: unknown) => { if (FEATURES.fleet) noteGridArea(area) })

  ipcMain.handle(IPC.FLEET_TILE, (_e, params: { fleetId: string }) => {
    if (!FEATURES.fleet) return { ok: false, error: 'fleet feature disabled' }
    const tab = tabStore.tileFleet(params.fleetId)
    return tab ? { ok: true, tabId: tab.id } : { ok: false }
  })

  // ── Saved SSH hosts ────────────────────────────────────
  ipcMain.handle(IPC.SSH_HOSTS_LIST, async () => {
    const { listSshHosts } = await import('../services/ssh-hosts')
    return listSshHosts(() => app.getPath('userData'))
  })
  ipcMain.handle(
    IPC.SSH_HOSTS_SAVE,
    async (_e, params: { id?: string; host: Omit<import('../../shared/types').SshHost, 'id' | 'createdAt' | 'updatedAt'> }) => {
      const { saveSshHost } = await import('../services/ssh-hosts')
      return saveSshHost(() => app.getPath('userData'), {
        id: params.id,
        host: params.host,
        now: new Date().toISOString(),
      })
    },
  )
  ipcMain.handle(IPC.SSH_HOSTS_DELETE, async (_e, params: { id: string }) => {
    const { deleteSshHost } = await import('../services/ssh-hosts')
    return { ok: deleteSshHost(() => app.getPath('userData'), params.id) }
  })

  ipcMain.handle(
    IPC.TABS_RENAME_PANE,
    (_e, params: { tabId: string; paneId: string; title: string | null }) => {
      tabStore.setLeafUserTitle(params.tabId, params.paneId, params.title)
    },
  )

  ipcMain.handle(
    IPC.TABS_SET_PANE_COLOR,
    (_e, params: { tabId: string; paneId: string; colorId: string | null }) => {
      tabStore.setLeafColor(params.tabId, params.paneId, params.colorId)
    },
  )

  ipcMain.handle(
    IPC.TABS_REORDER,
    (_e, params: { domainId: string | null; tabIds: string[] }) => {
      tabStore.reorderTabs(params.domainId, params.tabIds)
    },
  )

  // ── Plan files (per-project PLAN.md) ──────────────────────────

  ipcMain.handle(IPC.PLAN_LOAD, async (_e, params: { path: string }) => {
    return loadPlanFile(params.path)
  })

  ipcMain.handle(IPC.PLAN_SAVE, async (_e, params: { path: string; content: string }) => {
    return savePlanFile(params.path, params.content)
  })

  ipcMain.handle(IPC.PLAN_EXISTS, async (_e, params: { path: string }) => {
    return planExists(params.path)
  })

  ipcMain.handle(
    IPC.TIMELINE_AGGREGATE,
    (_e, params?: { pastDays?: number; futureDays?: number }) =>
      aggregateWorkspaceTimeline(params ?? {}),
  )

  ipcMain.handle(IPC.GIT_STATUS, (_e, params: { path: string; force?: boolean }) =>
    getGitStatus(params.path, { force: params.force }),
  )

  // 261: event-driven Git chips. Each window reports the paths it shows; main watches each checkout once and
  // pushes only changes. Window focus re-reads through the cache (catches anything the watchers missed).
  const gitWatcher = new GitStatusWatcher(nodeGitWatchDeps(), (root, status) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(IPC.GIT_STATUS_CHANGED, { root, status })
    }
  })
  const gitSenders = new Set<number>()
  ipcMain.handle(IPC.GIT_WATCH, (e, params: { paths?: unknown }) => {
    const paths = Array.isArray(params?.paths) ? params.paths.filter((p): p is string => typeof p === 'string').slice(0, 500) : []
    const id = e.sender.id
    if (!gitSenders.has(id)) {
      gitSenders.add(id)
      e.sender.once('destroyed', () => { gitSenders.delete(id); gitWatcher.dropSender(id) })
    }
    gitWatcher.setPaths(id, paths)
  })
  app.on('browser-window-focus', () => gitWatcher.refreshAll())
  // 362: what the founder is looking at, for the notification choke point (toast.ts founderView). The renderer reports its
  // pane; main hears every window gaining or losing focus, minimising, hiding or coming back.
  ipcMain.on(IPC.FOUNDER_VIEW, (_e, view: unknown) => founderView.setView(view))
  ipcMain.on(IPC.FOUNDER_LOOK_AWAY_ALERTED, (_e, report: unknown) => lookAwayNative(report))
  ipcMain.on(IPC.TOAST_LISTENING, (e, on: unknown) => noteToastListener(e.sender, on === true))
  // 431: the window's age rules (the bell's two hours, a card's "stalled" ring) count time awake; they read main's record.
  ipcMain.handle(IPC.POWER_SLEEP_SPANS, async () => sleepSpans())
  onSleepSpansChanged((spans) => {
    try { for (const w of BrowserWindow.getAllWindows?.() ?? []) if (!w.isDestroyed()) w.webContents.send(IPC.POWER_SLEEP_SPANS_CHANGED, spans) } catch { /* no window */ }
  })
  app.on('browser-window-focus', () => founderView.windowChanged())
  app.on('browser-window-blur', () => founderView.windowChanged())
  const watchWindow = (w: BrowserWindow) => {
    for (const ev of ['minimize', 'restore', 'hide', 'show'] as const) w.on?.(ev as 'minimize', () => founderView.windowChanged())
  }
  try { BrowserWindow.getAllWindows?.().forEach(watchWindow) } catch { /* no window yet: browser-window-created covers it */ }
  app.on('browser-window-created', (_e, w) => watchWindow(w))
  app.on('will-quit', () => gitWatcher.dispose())

  ipcMain.handle(IPC.PROJECTS_SCAN, (_e, params?: { root?: string; maxDepth?: number }) =>
    scanForProjects(params ?? {}),
  )

  ipcMain.handle(IPC.PROJECTS_SCAN_ROOT_INFO, (_e, params?: { root?: string }) =>
    resolveScanRoot(params ?? {}),
  )

  ipcMain.handle(IPC.AGENTS_ACTIVE, () => tabStore.listActiveClaudePanes())
  // 211: a human's click on the map, the same promotion the MCP tool makes. Null for an unknown or non-agent pane.
  ipcMain.handle(IPC.AGENTS_PROMOTE_LEAD, (_e, params: { paneId?: unknown }) =>
    typeof params?.paneId === 'string' && params.paneId ? tabStore.promoteLead(params.paneId) : null)
  ipcMain.handle(IPC.AGENTS_DEMOTE_LEAD, (_e, params: { paneId?: unknown }) =>
    typeof params?.paneId === 'string' && params.paneId ? tabStore.demoteLead(params.paneId) : null)
  // 211c: Home's "Resume…" on a Lead with no agent running. Both re-derive everything in main from the pane id.
  ipcMain.handle(IPC.AGENTS_RESUME_CANDIDATES, (_e, params: { paneId?: unknown }) =>
    typeof params?.paneId === 'string' && params.paneId ? resumeCandidates(params.paneId) : { ok: false, error: 'paneId required' })
  ipcMain.handle(IPC.AGENTS_RESUME_IN_PANE, (_e, params: { paneId?: unknown; sessionId?: unknown }) =>
    typeof params?.paneId === 'string' && typeof params?.sessionId === 'string' && params.paneId && params.sessionId
      ? resumeInPane(params.paneId, params.sessionId) : { ok: false, error: 'paneId and sessionId required' })

  // ── Conversation viewer (read-only jsonl tail) ───────────────────

  ipcMain.handle(
    IPC.CONVERSATION_RESOLVE_PATH,
    async (_e, params: { sessionId: string; cwd?: string }) => {
      const { resolveConversationPath } = await import('../services/conversation-tail')
      return resolveConversationPath(params)
    },
  )

  ipcMain.handle(
    IPC.CONVERSATION_READ,
    async (_e, params: { path: string; sinceBytes?: number }) => {
      const { readConversation } = await import('../services/conversation-tail')
      return readConversation(params.path, params.sinceBytes)
    },
  )

  // ── In-process subagent tree (read-only) ─────────────────────────
  ipcMain.handle(IPC.GRAPH_LIST, async (_e, params: { root: string }) => {
    if (!FEATURES.agentGraphs) return { graphs: [], disabled: true }
    const { listGraphs } = await import('../services/agent-graph/library')
    const { scheduleStatus } = await import('../services/agent-graph/scheduler')
    const root = params?.root
    if (!root) return { graphs: [] }
    return { graphs: listGraphs(root).map((g) => ({ ...g, schedule: scheduleStatus(root, g.id) })) }
  })

  // The Run button. Same startRun the MCP tool and HTTP route call.
  ipcMain.handle(
    IPC.GRAPH_RUN,
    async (
      _e,
      params: { root: string; graph: string; domainId?: string | null; params?: Record<string, string> },
    ) => {
      if (!FEATURES.agentGraphs) return { errors: ['agent graphs are disabled'] }
      const { startRun } = await import('../services/agent-graph/runner')
      return startRun({
        root: params.root,
        graph: params.graph,
        domainId: params.domainId ?? null,
        params: params.params,
      })
    },
  )

  ipcMain.handle(IPC.GRAPH_CREATE_TEMPLATE, async (_e, params: { root: string; template: string; name?: string; task?: string }) => {
    if (!FEATURES.agentGraphs) return { errors: ['agent graphs are disabled'] }
    if (!params?.root || typeof params.root !== 'string') return { errors: ['Project folder is required'] }
    try {
      const { graphFromTemplate } = await import('../../shared/graph-templates')
      const { createGraph } = await import('../services/agent-graph/library')
      const graph = graphFromTemplate(params.template, params)
      const id = `${params.template}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
      const result = createGraph(params.root, id, graph)
      return result.ok ? { id } : { errors: result.errors }
    } catch (err) { return { errors: [String(err)] } }
  })

  ipcMain.handle(IPC.GRAPH_STOP, async (_e, params: { runId: string }) => {
    if (!FEATURES.agentGraphs) return { stopped: false }
    const { stopRunResult } = await import('../services/agent-graph/runner')
    const r = stopRunResult(params?.runId)
    return { stopped: r.ok, error: r.error }
  })

  // F1: what a run cost (its ledger) and a project's measures (cost per approved result…).
  ipcMain.handle(IPC.GRAPH_LEDGER, async (_e, params: { runId: string }) => {
    if (!FEATURES.agentGraphs || typeof params?.runId !== 'string') return null
    const { computeLedgerForRun } = await import('../services/agent-graph/run-ledger-host')
    const { liveLedgerDeps } = await import('../services/agent-graph/run-ledger-live')
    return computeLedgerForRun(params.runId, liveLedgerDeps())
  })

  ipcMain.handle(IPC.GRAPH_MEASURES, async (_e, params: { root: string; days?: number }) => {
    if (!FEATURES.agentGraphs || typeof params?.root !== 'string' || !params.root) return null
    const days = Math.min(Math.max(Number(params.days) || 28, 1), 366)
    const to = Date.now()
    const { measuresForProject } = await import('../services/agent-graph/run-ledger-host')
    const { liveLedgerDeps } = await import('../services/agent-graph/run-ledger-live')
    return measuresForProject(params.root, to - days * 86_400_000, to, liveLedgerDeps())
  })

  // F1b: every active project's measures and the org's (P-V7).
  ipcMain.handle(IPC.GRAPH_ORG_MEASURES, async (_e, params?: { days?: number }) => {
    if (!FEATURES.agentGraphs) return null
    const days = Math.min(Math.max(Number(params?.days) || 28, 1), 366)
    const to = Date.now()
    const projects = db.select().from(domains).where(eq(domains.isActive, true)).all()
      .flatMap((d) => (d.projectPath ? [{ domainId: d.id, name: d.name, root: d.projectPath }] : []))
    const { orgMeasures } = await import('../services/agent-graph/run-ledger-host')
    const { liveLedgerDeps } = await import('../services/agent-graph/run-ledger-live')
    return orgMeasures(projects, to - days * 86_400_000, to, liveLedgerDeps())
  })

  ipcMain.handle(IPC.GRAPH_ARCHIVE, async (_e, params: { runId: string; reason?: string }) => {
    if (!FEATURES.agentGraphs) return { ok: false, error: 'agent graphs are disabled' }
    const { archiveRun } = await import('../services/agent-graph/runner')
    return archiveRun(params?.runId, { reason: params?.reason })
  })

  ipcMain.handle(
    IPC.GRAPH_STATUS,
    async (_e, params: { runId?: string }) => {
      // Gated like the HTTP routes: with the flag off the view kind is not even
      // registered, but an IPC left open would keep the feature working
      // end-to-end behind a flag that claims it is off.
      if (!FEATURES.agentGraphs) return { runs: [], disabled: true }
      const { getRunStatus, restoreRunHistory } = await import('../services/agent-graph/runner')
      await restoreRunHistory()
      return { runs: getRunStatus(params?.runId) }
    },
  )

  ipcMain.handle(
    IPC.SUBAGENTS_TREE,
    async (_e, params: { sessionId: string; cwd?: string }) => {
      // Gated like GET /api/claude/:sessionId/subagents. This is what the
      // Subagents view polls, so leaving it open kept the feature functional
      // end-to-end with the flag off.
      if (!FEATURES.fleet) return { root: null, disabled: true }
      const { readSubagentTree } = await import('../services/subagent-tree')
      return readSubagentTree(params)
    },
  )

  ipcMain.handle(IPC.AGENTS_LIST_REGISTERED, async () => {
    const { listRegisteredAgents } = await import('../services/background-agents')
    return listRegisteredAgents()
  })

  // ── Railway ────────────────────────────────────────────────────────

  ipcMain.handle(IPC.RAILWAY_SETTINGS_GET, () => getSettings())

  // ── General settings ──────────────────────────────────────────────

  ipcMain.handle(IPC.SETTINGS_GET, () => getSettings())

  ipcMain.handle(
    IPC.SETTINGS_SET_UI,
    async (_e, params: { recentVisibleRows?: number }) => {
      const { setUiPrefs } = await import('../services/settings')
      await setUiPrefs(params ?? {})
      return { ok: true }
    },
  )

  ipcMain.handle(
    IPC.SETTINGS_SET_PERFORMANCE,
    async (_e, params: { liveAgentBudget?: number; idleSuspendMinutes?: number; heavyMemoryFloorPercent?: number }) => {
      const { setPerformancePrefs } = await import('../services/settings')
      // Enforcement follows the change itself (onPerformancePrefsChange, wired in index.ts).
      await setPerformancePrefs(params ?? {})
      return { ok: true }
    },
  )

  ipcMain.handle(IPC.SETTINGS_CODEX_AUTO_REVIEW, async (_e, params: { enabled: boolean }) => {
    await setCodexAutoReview(params.enabled)
    return { ok: true }
  })
  ipcMain.handle(IPC.SETTINGS_SET_SCAN_ROOT, async (_e, params: { path: string | null }) => {
    await setScanRoot(params.path)
    return { ok: true }
  })

  ipcMain.handle(
    IPC.SETTINGS_SET_RAILWAY_WEBHOOK_SECRET,
    async (_e, params: { secret: string | null }) => {
      await setRailwayWebhookSecret(params.secret)
      return { ok: true }
    },
  )

  ipcMain.handle(
    IPC.SETTINGS_SET_NOTIFICATIONS,
    async (
      _e,
      params: {
        nativeEnabled?: boolean
        minSeverity?: 'info' | 'warn' | 'error'
        muteAll?: boolean
      },
    ) => {
      const { setNotificationPrefs } = await import('../services/settings')
      await setNotificationPrefs(params)
      return { ok: true }
    },
  )

  ipcMain.handle(IPC.NOTIFICATIONS_TEST, () => {
    pushToast({
      severity: 'info',
      title: 'Test notification',
      detail:
        'You should see this as a toast in the workspace. If the workspace was unfocused, you should also see an OS notification.',
      // Default 5s TTL, deliberately NOT sticky: a sticky (ttlMs: 0) test folds
      // into the bell as PENDING and sits there until dismissed or 2h stale —
      // a test that leaves residue. The OS path doesn't need sticky either:
      // an info toast at 5s already clears shouldFireNative's 3s cutoff.
    })
    return { ok: true }
  })

  // ── Claude self-install (~/.claude.json + hooks) ─────────────────

  ipcMain.handle(IPC.CLAUDE_CONFIG_STATUS, () => getClaudeInstallStatus())

  // F1: the consent screen. Nothing reaches ~/.claude* / ~/.codex without it.
  // 411: `recheck` is the panel's "Check again" for a missing Node.js (looks again, repairs when it is there).
  ipcMain.handle(IPC.GLOBAL_CONFIG_STATE, async (_e, opts?: { recheck?: boolean }) => {
    if (opts?.recheck === true) await recheckNodeRuntime().catch(() => null)
    return globalConfigConsentState()
  })
  // R2 round 2 (Codex 3): an answer names the question it answers (the update dialog's carries its list version), and
  // main alone decides whether the update question is shown, once.
  // A8 (357 G2b): and the paths the screen listed, so an Allow covers only the CLIs whose files the user saw.
  const consentAnswer = (a: unknown): { update?: number; shown?: string[] } => {
    const { update, shown } = (a ?? {}) as { update?: unknown; shown?: unknown }
    return {
      ...(typeof update === 'number' && Number.isInteger(update) ? { update } : {}),
      ...(Array.isArray(shown) ? { shown: shown.filter((p): p is string => typeof p === 'string') } : {}),
    }
  }
  ipcMain.handle(IPC.GLOBAL_CONFIG_ALLOW, (_e, a?: unknown) => allowGlobalConfig(consentAnswer(a)))
  ipcMain.handle(IPC.GLOBAL_CONFIG_DECLINE, (_e, a?: unknown) => declineGlobalConfig(consentAnswer(a)))
  ipcMain.handle(IPC.GLOBAL_CONFIG_REMOVE, () => removeWorkspaceConfig())
  ipcMain.handle(IPC.GLOBAL_CONFIG_CLAIM_UPDATE, () => claimConsentUpdate())
  ipcMain.handle(IPC.ONBOARDING_SAMPLE_PROJECT, async () => {
    const { ensureSampleProject, SAMPLE_PROJECT_NAME } = await import('../services/sample-project')
    return { path: ensureSampleProject(app.getPath('userData')), name: SAMPLE_PROJECT_NAME }
  })

  ipcMain.handle(
    IPC.CLAUDE_CONFIG_INSTALL,
    // In a secondary instance the writer refuses (instance.ts chokepoint); the
    // button is hidden there, and a stray call gets the reason, not a write.
    (_e, params?: { withHooks?: boolean }) =>
      installIntoClaude({ withHooks: !!params?.withHooks }).catch((err) => {
        if (err instanceof GlobalConfigConsentRequiredError) return { mcp: { status: 'error' as const, message: CONSENT_REQUIRED_REASON }, hooks: { status: 'skipped' as const, message: CONSENT_REQUIRED_REASON } }
        if (!(err instanceof GlobalConfigRefusedError)) throw err
        return { mcp: { status: 'error' as const, message: SECONDARY_CONFIG_REASON }, hooks: { status: 'skipped' as const, message: SECONDARY_CONFIG_REASON } }
      }),
  )

  // ── Codex self-install (~/.codex/config.toml) ────────────────────

  ipcMain.handle(IPC.CODEX_CONFIG_STATUS, () => getCodexInstallStatus())

  ipcMain.handle(IPC.CODEX_CONFIG_INSTALL, () =>
    installIntoCodex().catch((err) => {
      if (err instanceof GlobalConfigConsentRequiredError) return { mcp: { status: 'error' as const, message: CONSENT_REQUIRED_REASON }, notify: { status: 'skipped' as const, message: CONSENT_REQUIRED_REASON } }
      if (!(err instanceof GlobalConfigRefusedError)) throw err
      return { mcp: { status: 'error' as const, message: SECONDARY_CONFIG_REASON }, notify: { status: 'skipped' as const, message: SECONDARY_CONFIG_REASON } }
    }),
  )

  // Which instance this is, so the UI can hide shared-config actions in a secondary (F4-r2).
  ipcMain.handle(IPC.INSTANCE_INFO, () => ({ secondary: isSecondaryInstance(), reason: isSecondaryInstance() ? SECONDARY_CONFIG_REASON : null }))

  // ── MCP install helper paths ──────────────────────────────────────
  // Returns absolute paths the renderer needs to render a
  // copy-pasteable ~/.claude.json snippet for the workspace MCP server.
  // We do path resolution in main because the renderer doesn't know
  // where the app was installed.
  ipcMain.handle(IPC.SETTINGS_GET_MCP_PATHS, () => {
    const appPath = app.getAppPath()
    // app.getAppPath() in dev returns the project root; in packaged
    // builds it returns the asar root. The MCP server entry lives at
    // dist/mcp-server/server.js once built.
    const mcpEntry = `${appPath}/dist/mcp-server/server.js`
    // In dev we also support running via tsx directly from source.
    const mcpEntryDev = `${appPath}/mcp-server/server.ts`
    return {
      appPath,
      mcpEntry,
      mcpEntryDev,
      nodeExecutable: process.execPath, // Electron's bundled node — not portable, but works locally
    }
  })

  ipcMain.handle(IPC.RAILWAY_SETTINGS_SET_TOKEN, async (_e, params: { token: string | null }) => {
    // RC F3: a public build stores no Railway token (railway-link.ts refuses before the write).
    const set = await setRailwayTokenFounderOnly(params.token)
    if (!set.ok) return set
    resetRailwayCache()
    return { ok: true }
  })

  ipcMain.handle(IPC.RAILWAY_LIST_PROJECTS, () => railwayListProjects())

  ipcMain.handle(
    IPC.RAILWAY_LINK_DOMAIN,
    (_e, params: {
      domainId: string
      railwayProjectId: string | null
      railwayServiceId: string | null
      railwayEnvironmentId: string | null
    }) => linkRailwayProject(params.domainId, params), // RC F3: refused in a public build (railway-link.ts)
  )

  ipcMain.handle(IPC.RAILWAY_GET_STATUS, async (_e, params: { domainId: string }) => {
    const project = db.select().from(domains).where(eq(domains.id, params.domainId)).get()
    if (!project?.railwayProjectId || !project.railwayServiceId) return null
    return railwayGetStatus({
      projectId: project.railwayProjectId,
      serviceId: project.railwayServiceId,
      environmentId: project.railwayEnvironmentId,
    })
  })

  ipcMain.handle(IPC.RAILWAY_LIST_DEPLOYMENTS, async (_e, params: { domainId: string; limit?: number }) => {
    const project = db.select().from(domains).where(eq(domains.id, params.domainId)).get()
    if (!project?.railwayProjectId || !project.railwayServiceId) return []
    return railwayListDeployments({
      projectId: project.railwayProjectId,
      serviceId: project.railwayServiceId,
      environmentId: project.railwayEnvironmentId,
      limit: params.limit,
    })
  })

  // ── Claude session discovery ──────────────────────────────────

  ipcMain.handle(IPC.CLAUDE_SESSIONS_LIST, async (_e, params?: { limit?: number }) => {
    // Merge every adapter's on-disk sessions (claude AND codex, plus any
    // future agent) into one list, each row stamped with its `agent` so the
    // browser can badge them. Previously this called claude-discovery directly,
    // so closed Codex conversations never surfaced. One adapter failing (bad
    // storage layout, permissions) must not sink the others — each is caught.
    const { adapters } = await import('../services/agent-adapters')
    const limit = params?.limit ?? 200
    const perAdapter = await Promise.all(
      adapters.map(async (a) => {
        if (!a.listSessions) return []
        try {
          const sessions = await a.listSessions({ limit })
          return sessions.map((s) => ({ ...s, agent: a.name }))
        } catch (err) {
          console.error(`[sessions] ${a.name}.listSessions failed:`, err)
          return []
        }
      }),
    )
    // Interleave by recency, then cap: a single busy agent can't crowd the
    // other out of the top `limit`.
    return perAdapter
      .flat()
      .sort((a, b) => new Date(b.lastActiveAt).getTime() - new Date(a.lastActiveAt).getTime())
      .slice(0, limit)
  })

  ipcMain.handle(IPC.CLAUDE_PROCESSES_LIST, async () => {
    // Now routed through the agent-adapter registry so the renderer
    // gets claude AND codex (and any future agents) in one list, each
    // tagged with its adapter name. Back-compat for renderers that
    // ignore the `agent` field — claude entries still look the same.
    const { listActiveAgentProcesses } = await import('../services/agent-adapters')
    return listActiveAgentProcesses()
  })

  // Adapter availability — which agents have their binary in PATH.
  // `refresh` re-probes: onboarding's "Check again" after the user installs a CLI.
  ipcMain.handle(IPC.AGENTS_LIST_ADAPTERS, async (_e, opts?: { refresh?: boolean }) => {
    const { getAvailability } = await import('../services/agent-adapters')
    return getAvailability({ refresh: !!opts?.refresh })
  })

  // Claude usage stats — token + cost aggregation.
  ipcMain.handle(
    IPC.CLAUDE_STATS_SUMMARY,
    async (_e, params?: { sinceDay?: string; cwdPrefix?: string }) => {
      const { scanClaudeStats, summarize } = await import('../services/claude-stats')
      const rows = await scanClaudeStats({
        sinceDay: params?.sinceDay,
        cwdPrefix: params?.cwdPrefix,
      })
      return summarize(rows)
    },
  )

  ipcMain.handle(IPC.CLAUDE_KILL_PROCESS, (_e, params: { pid: number }) => {
    return killClaudeProcess(params.pid)
  })

  ipcMain.handle(
    IPC.CLAUDE_RESOLVE_SESSION_FOR_PANE,
    async (_e, params: { ptySessionId: string; cwd?: string }) => {
      const pid = ptyManager.getPid(params.ptySessionId)
      if (!pid) return null
      return await resolveSessionIdForPid(pid, params.cwd ?? null)
    },
  )

  // ── Terminals ─────────────────────────────────────────

  // 308: a new agent pane the human opened in the UI is an explicit spawn (foreground demand on the live-agent budget).
  // A deferred create is a mount of an existing pane, never a spawn.
  // 642: …and the human's own start, which the memory admission gate never holds.
  const uiSpawn = (p: { kind?: string; deferAutoCommand?: boolean }): { demand?: 'spawn'; startedBy?: 'human' } =>
    (p.kind === 'claude' || p.kind === 'codex') && !p.deferAutoCommand ? { demand: 'spawn', startedBy: 'human' } : {}
  ipcMain.handle(
    IPC.TERMINAL_CREATE,
    async (e, params: { cwd: string; shell?: string; ssh?: string[]; domainId?: string; autoCommand?: string; kind?: 'shell' | 'ssh' | 'claude' | 'codex' | 'antigravity'; deferAutoCommand?: boolean; accountProfileId?: string }) => {
      // Trial gate (flag-gated; see feature-flags.ts `licensing`). Policy per
      // DECISION-LICENSE-PRICING-2026-07: expiry blocks NEW AI-agent panes
      // only — shells/ssh, existing panes, resume, and the Tools shelf keep
      // working. The gate sits exactly on the value being sold.
      if (FEATURES.licensing && (params.kind === 'claude' || params.kind === 'codex')) {
        // Static import (top of file), NOT require('../services/license'):
        // electron-vite bundles main into one file, so a relative runtime
        // require throws MODULE_NOT_FOUND in a packaged build — and this one
        // isn't wrapped in a catch, so with the licensing flag ON every
        // claude/codex pane would fail to spawn with "Cannot find module".
        if (getLicenseStatus().state === 'expired') {
          // The message carries LICENSE_EXPIRED_CODE because Electron wraps a
          // handler's Error as "Error invoking remote method '…': Error: <msg>"
          // — the class and name are lost across IPC, a substring is not. The
          // renderer matches on it (isLicenseExpiredError) and shows the
          // trial-ended screen instead of a red "something broke" toast.
          throw new Error(
            `${LICENSE_EXPIRED_CODE}: trial expired — activate a license to open new agent panes.`,
          )
        }
      }
      if (params.kind === 'claude') {
        // S4: the human's pick, else where a `--resume` transcript lives, else
        // the current default for new agents. No lineage: the renderer is the human.
        const store = accountStore()
        const account = resolveSpawnAccount(
          { account: params.accountProfileId, autoCommand: params.autoCommand },
          { resolve: (r) => store.resolve(r), profileForClaudeSession: (id) => store.profileForClaudeSession(id), defaultId: () => effectiveDefaultId(), unusable: (p) => signInProblem(p) },
        )
        if (!account.ok) throw new Error(account.error)
        const spawn = { ...params, accountProfileId: account.id, accountPlacement: account.placement, ...uiSpawn(params) }
        try {
          return ptyManager.create(spawn)
        } catch (err) {
          // 577: home or above with no project folder to use: ask, so the trust dialog never appears.
          if (!(err instanceof ClaudeFolderNeededError)) throw err
          const folder = await askForClaudeFolder(BrowserWindow.fromWebContents(e.sender))
          if (!folder) throw err
          return ptyManager.create({ ...spawn, cwd: folder, pickedFolder: true })
        }
      }
      return ptyManager.create({ ...params, accountProfileId: undefined, ...uiSpawn(params) })
    },
  )

  // ── Licensing ─────────────────────────────────────────
  ipcMain.handle(IPC.LICENSE_STATUS, () => getLicenseStatus())
  // Static import (top of file) for the same reason as the gate above: a
  // relative runtime require/import in the bundled main process is how
  // MODULE_NOT_FOUND has bitten twice (a775900). Activation is the one call a
  // paying customer makes — it must not be the one that can fail to resolve.
  ipcMain.handle(IPC.LICENSE_ACTIVATE, (_e, params: { key: string }) =>
    activateLicense(String(params?.key ?? '')),
  )

  // Keystrokes from the renderer ARE the human-interaction signal the Recent
  // list orders by. Throttled in-memory first so a burst of typing doesn't run
  // a tab lookup per character; tab-store throttles the write again.
  const lastTypedBySession = new Map<string, number>()
  const TYPED_STAMP_THROTTLE_MS = 5_000
  // 672b r10: the human-key exemption's one entry, held only here (a second take throws).
  const humanKeyInput = takeHumanKeyInput()
  ipcMain.on(IPC.TERMINAL_WRITE, (_e, payload: { id: string; data: string }) => {
    const session = ptyManager.getSession(payload.id)
    if (!observeTerminalWrite(payload.id, session?.spawnedAt ?? null,
      () => humanKeyInput(payload.id, payload.data), // 672b r10: the human's own keys, the only holder of the exemption
      () => ({
        window: BrowserWindow.fromWebContents(_e.sender)?.isFocused(),
        contents: _e.sender.isFocused(),
      }),
    )) return
    // 335 r6 (R5-F1): the terminal's own answers (OSC colour / cursor / device reports the renderer writes back unasked)
    // are no human's keystroke: they never stamp the interaction clock the Recent list and the main-lead pick read. The same
    // filter as pty-manager's work clock (`isTerminalReport`).
    if (isTerminalReport(payload.data)) return
    const now = Date.now()
    if (now - (lastTypedBySession.get(payload.id) ?? 0) >= TYPED_STAMP_THROTTLE_MS) {
      lastTypedBySession.set(payload.id, now)
      tabStore.markInteractionBySession(payload.id)
    }
  })

  // Boolean existence probe for the wrapped-path link opener: is there a
  // REGULAR FILE at this path? No content crosses this channel, so the only
  // information a caller can extract is exists/not — same class as a shell
  // `test -f`. `~/` expands like the other path-taking handlers.
  ipcMain.handle(IPC.FILE_EXISTS, async (_e, params: { path?: string }) => {
    let p = String(params?.path ?? '')
    if (!p) return false
    if (p.startsWith('~/')) p = `${homedir()}/${p.slice(2)}`
    if (!p.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(p)) return false
    try {
      const { stat } = await import('fs/promises')
      const st = await stat(p)
      return st.isFile()
    } catch {
      return false
    }
  })

  // The boot landing target: which project the human was focused on. Written
  // on every human project switch; getSettings surfaces it for App's boot.
  ipcMain.on(IPC.SESSION_SET_FOCUSED_DOMAIN, (_e, params: { domainId?: string | null }) => {
    void import('../services/settings').then(({ setLastFocusedDomain }) =>
      setLastFocusedDomain(typeof params?.domainId === 'string' ? params.domainId : null),
    )
  })

  // Renderer perf-probe summaries land beside main's own heartbeat line, so
  // one grep of `[perf]` reads both sides of the typing path.
  // 329: the map layout store's save state → Health (a refused save is a finding until a write lands).
  ipcMain.on(IPC.HOME_LAYOUT_SAVE_STATE, (_e, state: unknown) => setHomeLayoutSaveState(state))

  ipcMain.on(IPC.PERF_REPORT, (_e, params: { line?: string }) => {
    const line = String(params?.line ?? '').slice(0, 500)
    if (line) getLogger('perf').info(`[renderer] ${line}`)
  })

  // Guarded typed-submit into a pane. Unlike raw TERMINAL_WRITE, this routes
  // through ptyManager.typeSubmit, which parks input aimed at a claude/codex
  // pane until the agent is provably ready — a prompt is never typed into the
  // bare shell where it would execute (#91). Resolves when delivered; rejects
  // if the agent never became ready (the renderer surfaces that as a toast).
  ipcMain.handle(IPC.TERMINAL_TYPE_SUBMIT, (_e, params: { sessionId: string; text: string }) =>
    // 387: only the app's own window can send this IPC, on the user's click; a long text is typed with a line saying so.
    ptyManager.typeSubmit(String(params?.sessionId ?? ''), String(params?.text ?? ''), { sender: USER_VIA_WINDOW }),
  )

  // WS-027: messages waiting behind a human's draft, and the chip's click.
  ipcMain.handle(IPC.TERMINAL_INBOX, () => ptyManager.getInboxSnapshot())
  // 287: the click is answered with what it did (delivered, inserted, held and why, failed and why): never silent.
  // 595: with a likely draft, the click carries the human's choice: send their draft first, or keep it and deliver after it.
  ipcMain.handle(IPC.TERMINAL_INBOX_DELIVER, (_e, params: { sessionId: string; choice?: string }) =>
    ptyManager.deliverInboxChecked(String(params?.sessionId ?? ''), params?.choice === 'send-draft' || params?.choice === 'after-draft' ? params.choice : undefined),
  )
  ipcMain.handle(IPC.TERMINAL_INBOX_KEEP, (_e, params: { sessionId: string }) =>
    ptyManager.keepInboxParked(String(params?.sessionId ?? '')),
  )
  ipcMain.on(IPC.TERMINAL_INBOX_TOUCH, (_e, params: { sessionId: string }) => {
    ptyManager.touchInbox(String(params?.sessionId ?? ''))
  })

  ipcMain.on(IPC.TERMINAL_RESIZE, (_e, payload: { id: string; cols: number; rows: number }) => {
    ptyManager.resize(payload.id, payload.cols, payload.rows)
    // Remember THIS pane's size on its leaf, so a restart spawns its PTY at the
    // width it will actually keep. No-op unless the size really changed.
    tabStore.setLeafGeometry(payload.id, payload.cols, payload.rows)
  })

  ipcMain.on(IPC.TERMINAL_KILL, (_e, payload: { id: string }) => {
    ptyManager.kill(payload.id)
  })

  ipcMain.handle(IPC.TERMINAL_LIST, () => {
    return ptyManager.listSessions()
  })

  // Which of the given agent sessions warrant a confirm right now, and WHY —
  // 'working' (an in-flight response would be lost) vs 'blocked' (paused at a
  // prompt). The state rides along so the dialog can use the right words
  // instead of calling every busy pane "working" (#102). Derived from the same
  // classifier as the sidebar dots.
  ipcMain.handle(IPC.TERMINAL_BUSY_AGENTS, (_e, params?: { sessionIds?: string[] }) => {
    return ptyManager.getBusyAgents(params?.sessionIds)
  })

  // Status-bar tallies. Pure in-memory pass over live sessions — safe to poll.
  ipcMain.handle(IPC.TERMINAL_AGENT_COUNTS, () => ptyManager.getAgentStateCounts())

  ipcMain.handle(IPC.TERMINAL_AGENT_PANE_STATE, (_e, params: { sessionId: string }) =>
    ptyManager.getAgentPaneState(String(params?.sessionId ?? '')),
  )

  ipcMain.handle(IPC.TABS_RECENT_AGENTS, (_e, params?: { limit?: number }) =>
    tabStore.listRecentAgentTabs(Math.min(Math.max(Number(params?.limit ?? 7), 1), 20)),
  )

  ipcMain.handle(IPC.TERMINAL_AGENT_STATES, () => ptyManager.getAgentStates())

  // A count is a question, not an answer: "2 blocked" is immediately "which
  // two, take me there". So the bar gets ROWS, not tallies, and derives the
  // numbers from them — same in-memory pass over live PTY sessions, no
  // subprocess scan, and no second source that could drift from the number.
  ipcMain.handle(IPC.RECENT_CLEAR, () => ({ cleared: tabStore.clearRecentInteractions() }))

  registerClaudePlanUsageHandlers(ipcMain)
  registerCodexUsageHandlers(ipcMain)
  registerAccountsHandlers(ipcMain)
  registerAccountSwitchHandlers(ipcMain)
  registerFilteredMoveHandlers(ipcMain)
  registerMoveWhenIdleHandlers(ipcMain)
  registerAccountChipsHandlers(ipcMain)
  registerCapacityHandlers(ipcMain)
  registerAccountsDiscoverHandlers(ipcMain)
  registerAutoSwitchHandlers(ipcMain)
  registerPlacementHandlers(ipcMain)
  // 519: Claude's terms screen, training on or off as the human chooses: the human's buttons and setting (app window only).
  registerTermsAccept(ipcMain)
  registerContextCapsHandlers(ipcMain)
  registerMapFrameHandlers(ipcMain)
  registerWindowChromeHandlers(ipcMain, (sender) => BrowserWindow.fromWebContents(sender))
  registerThroughputProfileHandlers(ipcMain, () => tabStore.listActiveAgentPanes().filter((p): p is typeof p & { kind: 'claude' | 'codex' } => p.kind !== 'antigravity'))

  const agentPaneRows = async () => {
    const beforeStates = ptyManager.getAgentStates()
    const nameByDomain = new Map<string, string | null>()
    const panes = tabStore.listActiveAgentPanes()
    const activity = await agentActivity.poll(panes.filter((p): p is typeof p & { kind: 'claude' | 'codex' } => p.kind !== 'antigravity').map(p => ({ ...p, state: p.restoring ? 'starting' as const : beforeStates[p.sessionId] ?? 'gone' })))
    // Activity reads may yield across native hooks, exit or resume. Commit
    // current lifecycle and pane identity, never the pre-await snapshot.
    const states = ptyManager.getAgentStates()
    const lastOutput = ptyManager.getAgentLastOutput()
    // Interrupted (D38) rides on the row so the sidebar badge and Home tile
    // read it from the poll they already make.
    const interrupted = new Map(restartResume().list().map((a) => [a.paneId, a]))
    // The account's label rides on the row too (move-when-idle: the card and
    // details show which subscription a session runs on).
    const labels = new Map<string, string>()
    try { for (const a of accountStore().snapshot().profiles) labels.set(a.id, a.label) } catch { /* accounts unavailable: no labels */ }
    const accountLabel = (id: string | null | undefined): string | null => (id ? labels.get(id) ?? null : labels.get(DEFAULT_CLAUDE_ACCOUNT_ID) ?? null)
    // Context caps (165): the last tick's numbers ride on the row for the card hover and the Inspector.
    const ctx = (() => { try { return contextCaps().last() } catch { return null } })()
    const ctxAgents = new Map((ctx?.agents ?? []).map((a) => [a.paneId, a]))
    // 296: workers' permission prompts waiting on a lead ride on that lead's row (its card's pending-approval chip).
    const leadApprovals = new Map<string, ApprovalEpisode[]>()
    try { for (const e of permissionApprovals().list()) if (e.stage === 'lead' && e.lead && !e.closed) leadApprovals.set(e.lead.sessionId, [...(leadApprovals.get(e.lead.sessionId) ?? []), e]) } catch { /* approvals unavailable: no chip */ }
    const ctxProposals = new Map((ctx?.proposals ?? []).map((x) => [x.paneId, x]))
    // 434 B: an idle pane still waiting on a hand-off it sent says so (shared/handoff-wait.ts); waiting is not idle.
    // r3: code that runs this registration from source with its own injected names (status-visibility-replay, the
    // agent-panes tests) may not supply it; such a run gets no waits, never a ReferenceError.
    const handoffWaits = typeof handoffWaitsFor !== 'function' ? new Map<string, HandoffWait>() : await handoffWaitsFor(panes.map((p) => ({ paneId: p.paneId, sessionId: p.sessionId, state: states[p.sessionId] ?? 'gone', name: p.displayName ?? p.title ?? p.tabTitle ?? '', lastAgentOutputAt: ptyManager.getSession(p.sessionId)?.lastAgentOutputAt ?? 0 }))).catch(() => new Map<string, HandoffWait>())
    const contextOf = (paneId: string) => {
      const a = ctxAgents.get(paneId)
      if (!a || a.contextPerTurn === null) return undefined
      const pr = ctxProposals.get(paneId)
      return { perTurn: a.contextPerTurn, perHour: a.tokensPerHour, cacheHit: a.cacheHitShare, turnsPerHour: a.turnsPerHour, cap: a.verdict.perTurnCap, window: a.contextWindow, level: a.verdict.level, role: a.role, at: a.lastTurnAt, ...(pr ? { rotation: { when: pr.when, why: pr.why, deferred: pr.deferred, emergency: pr.emergency !== null, action: pr.action } } : {}) }
    }
    return tabStore.listActiveAgentPanes().map((p) => {
      if (p.domainId && !nameByDomain.has(p.domainId)) {
        const row = db
          .select({ name: domains.name })
          .from(domains)
          .where(eq(domains.id, p.domainId))
          .get()
        nameByDomain.set(p.domainId, row?.name ?? null)
      }
      return {
        sessionId: p.sessionId,
        tabId: p.tabId,
        paneId: p.paneId,
        projectId: p.domainId,
        projectName: p.domainId ? nameByDomain.get(p.domainId) ?? null : null,
        title: p.title ?? p.tabTitle,
        // 261: the pane's folder, so an agent in a linked worktree shows its own branch.
        cwd: p.cwd,
        displayName: p.displayName,
        agentIdentity: p.agentIdentity,
        group: p.group ?? null,
        spawnedBy: p.spawnedByPaneId ?? null,
        // A pane queued behind the startup scheduler is starting, not gone.
        ...visibleAgentStatus(states[p.sessionId] ?? 'gone', p.restoringAsleep ? 'asleep' : p.restoring, ptyManager.getSession(p.sessionId), agentLivenessHost().livenessOf(p.sessionId)),
        // 701: limit or sign-in, from the agent's own report (flag off: never set). Only the word travels.
        ...((b) => (b ? { reportBlock: b } : {}))(ptyManager.reportBlockOf?.(p.sessionId)),
        lastOutputAt: lastOutput[p.sessionId] ?? 0,
        // 233: 230's dialog detector, so the dock's Esc reaches a Claude screen (folder trust…) the state can't show.
        ...((d) => (d ? { dialog: d.kind, dialogSince: d.since } : {}))(ptyManager.agentDialog?.(p.sessionId)),
        provider: p.kind,
        nativeSessionId: p.kind === 'antigravity' ? p.antigravitySessionId ?? null : p.kind === 'claude' ? p.claudeSessionId : p.codexSessionId,
        accountProfileId: p.accountProfileId,
        accountMovedAt: p.accountMovedAt,
        accountLabel: p.kind === 'claude' ? accountLabel(p.accountProfileId) : undefined,
        // 511 S4: how its account was chosen, for the badge's "why this account" line.
        ...(p.kind === 'claude' && p.accountPlacement ? { accountPlacement: { via: p.accountPlacement.via, ...(p.accountPlacement.why ? { why: p.accountPlacement.why } : {}) } } : {}),
        ...(p.kind === 'claude' && contextOf(p.paneId) ? { context: contextOf(p.paneId) } : {}),
        activity: activity.get(p.sessionId),
        ...(pendingMoveOf(p.paneId) ? { pendingMove: (({ toId, toLabel, requestedAt, expiresAt, requestedBy, requestedByTitle, status, waitingOn }) => ({ toId, toLabel, requestedAt, expiresAt, requestedBy, requestedByTitle, status, waitingOn }))(pendingMoveOf(p.paneId)!) } : {}),
        // 422: a monitoring pane says what it waits on (two fixed words' worth; never the evidence text).
        ...(states[p.sessionId] === 'monitoring' && ptyManager.monitoringWaitOf?.(p.sessionId) ? { monitoringOn: ptyManager.monitoringWaitOf(p.sessionId)! } : {}),
        // 192: a parked pane says on whom it waits, and since when — only while it IS parked.
        ...(states[p.sessionId] === 'awaiting' && paneWaitOf(p.sessionId) ? { waitingOn: (({ kind, on, onPaneId, who, since, why, denial }) => ({ kind, on, onPaneId, who, since, why, denial }))(paneWaitOf(p.sessionId)!) } : {}),
        ...(handoffWaits.has(p.paneId) ? { handoffWait: handoffWaits.get(p.paneId)! } : {}),
        ...(leadApprovals.has(p.sessionId) ? { pendingApprovals: leadPendingApprovals(leadApprovals.get(p.sessionId)!) } : {}),
        ...(interrupted.has(p.paneId) ? { interrupted: (({ cutAt, reason, run, continue: c }) => ({ cutAt, reason, run, continue: c }))(interrupted.get(p.paneId)!) } : {}),
      }
    })
  }
  ipcMain.handle(IPC.TERMINAL_AGENT_PANES, () => agentPaneRows())
  // 655: per window, what its last poll reply carried, so the next reply sends only the rows that changed (a working
  // fleet changes a few of its ~256 rows per 2 s poll; every row used to be cloned across IPC and contextBridge).
  const agentPanesSent = new Map<number, AgentPanesSent>()
  ipcMain.handle(IPC.TERMINAL_AGENT_PANES_POLL, async (e, params?: { since?: string | null }) => {
    const rows = await agentPaneRows()
    const id = e?.sender?.id ?? -1
    const { reply, sent } = packAgentPanesDelta(rows, params?.since, agentPanesSent.get(id))
    if (!agentPanesSent.has(id)) e?.sender?.once?.('destroyed', () => agentPanesSent.delete(id))
    agentPanesSent.set(id, sent)
    return reply
  })

  ipcMain.handle(IPC.TERMINAL_SNAPSHOT, (_e, params: { sessionId?: unknown }) =>
    typeof params?.sessionId === 'string' ? ptyManager.terminalSnapshot(params.sessionId) : null)

  ipcMain.on(IPC.TERMINAL_NUDGE_REPAINT, (_e, params: { sessionId: string }) => {
    ptyManager.nudgeRepaint(String(params?.sessionId ?? ''))
  })

  // ── Domains ────────────────────────────────────────────

  ipcMain.handle(IPC.DOMAINS_LIST, (_e, params?: { includeArchived?: boolean }) => {
    // includeArchived=true returns everything; default returns only
    // active projects so the sidebar stays clean.
    if (params?.includeArchived) {
      return db.select().from(domains).all()
    }
    return db.select().from(domains).where(eq(domains.isActive, true)).all()
  })

  ipcMain.handle(IPC.DOMAINS_CREATE, (_e, params: { name: string; parentId?: string; icon?: string; projectPath?: string }) => {
    const now = new Date().toISOString()
    const domain = {
      id: uuid(),
      name: params.name,
      parentId: params.parentId ?? null,
      icon: params.icon ?? null,
      projectPath: params.projectPath ?? null,
      description: null,
      isActive: true,
      pressure: 0,
      momentum: 0,
      healthStatus: 'healthy',
      healthData: null,
      lastSignalAt: null,
      lastCommitAt: null,
      createdAt: now,
      updatedAt: null,
    }
    // 383 r2: a project the human adds is theirs on purpose, whatever git says about its folder today: recorded as
    // kept separate BEFORE it exists (an id with no project is harmless; a project with no record would be offered a
    // move). A failed write does not stop the human making a project: nothing ever moves without their click.
    if (domain.projectPath) keepWorktreeProjectSeparate(domain.id)
    db.insert(domains).values(domain).run()
    // 577: the one place a project is known to be the human's: an agent registers through the API.
    if (domain.projectPath) noteHumanProject(domain.projectPath)
    // Tell the renderer so the sidebar refreshes immediately
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(IPC.DOMAINS_UPDATED)
    }
    return domain
  })

  ipcMain.handle(
    IPC.DOMAINS_SET_COLOR,
    (_e, params: { domainId: string; colorId: string | null }) => {
      db.update(domains)
        .set({ colorId: params.colorId })
        .where(eq(domains.id, params.domainId))
        .run()
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send(IPC.DOMAINS_UPDATED)
      }
      return { ok: true }
    },
  )

  ipcMain.handle(
    IPC.DOMAINS_UPDATE,
    (_e, params: {
      domainId: string
      name?: string
      projectPath?: string | null
      description?: string | null
      isActive?: boolean
      defaultPaneKind?: 'shell' | 'claude' | 'codex' | 'ssh' | null
      muteToasts?: boolean
      defaultSshHost?: string | null
      defaultTmuxSession?: string | null
      ntfyTopic?: string | null
      pinOrder?: number
      trashedAt?: string | null
    }) => {
      const updates: Record<string, unknown> = { updatedAt: new Date().toISOString() }
      if (typeof params.name === 'string') updates.name = params.name
      if (params.projectPath !== undefined) updates.projectPath = params.projectPath
      if (params.description !== undefined) updates.description = params.description
      if (typeof params.isActive === 'boolean') updates.isActive = params.isActive
      if (params.defaultPaneKind !== undefined) updates.defaultPaneKind = params.defaultPaneKind
      if (typeof params.muteToasts === 'boolean') updates.muteToasts = params.muteToasts
      if (params.defaultSshHost !== undefined) updates.defaultSshHost = params.defaultSshHost
      if (params.defaultTmuxSession !== undefined) updates.defaultTmuxSession = params.defaultTmuxSession
      if (params.ntfyTopic !== undefined) updates.ntfyTopic = params.ntfyTopic
      if (typeof params.pinOrder === 'number') updates.pinOrder = params.pinOrder
      if (params.trashedAt !== undefined) updates.trashedAt = params.trashedAt
      db.update(domains).set(updates).where(eq(domains.id, params.domainId)).run()
      // 383: reopening a project that was merged into its repository's project undoes the merge.
      if (params.isActive === true) noteHumanReopenedProject(params.domainId)
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send(IPC.DOMAINS_UPDATED)
      }
      return { ok: true }
    },
  )

  ipcMain.handle(IPC.DOMAINS_WORKTREE_INFO, (_e, params: { domainId: string }) => worktreeMergeInfo(params.domainId))
  ipcMain.handle(IPC.DOMAINS_WORKTREE_MERGE, (_e, params: { domainId: string; undo?: boolean }) =>
    params.undo ? undoProjectMerge(params.domainId) : mergeProjectIntoOwner(params.domainId))

  ipcMain.handle(IPC.DOMAINS_DELETE, (_e, params: { domainId: string; hard?: boolean }) => {
    const id = params.domainId
    if (!params.hard) {
      // Soft delete (default): just hide from the sidebar via isActive=false —
      // same effect as Archive. Used by the project context-menu's "Delete".
      db.update(domains)
        .set({ isActive: false, updatedAt: new Date().toISOString() })
        .where(eq(domains.id, id))
        .run()
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send(IPC.DOMAINS_UPDATED)
      }
      return { ok: true }
    }

    // Hard delete (from the Archived projects overlay's "Permanently delete"):
    // actually remove the domain and everything that FK-references it. Tear down
    // its tabs through the store first — that kills their PTYs, updates the
    // in-memory cache, deletes the terminal_tabs rows, and broadcasts tab:changed,
    // so main's authoritative state stays consistent.
    const tabIds = tabStore.snapshot().tabsByDomain[id] ?? []
    for (const tabId of [...tabIds]) tabStore.removeTab(tabId)

    // FK enforcement is ON with no ON DELETE CASCADE (see database.ts), so every
    // child row must be removed before the row it references — and the join tables
    // (integration_events → integrations/signals; knowledge_edges → knowledge_nodes)
    // before THEIR parents — or the delete throws a constraint error and rolls the
    // whole thing back. Precompute the id sets those join tables hang off of.
    const sigIds = db
      .select({ id: signals.id })
      .from(signals)
      .where(eq(signals.domainId, id))
      .all()
      .map((r) => r.id)
    const intIds = db
      .select({ id: integrations.id })
      .from(integrations)
      .where(eq(integrations.targetDomainId, id))
      .all()
      .map((r) => r.id)
    const nodeIds = db
      .select({ id: knowledgeNodes.id })
      .from(knowledgeNodes)
      .where(eq(knowledgeNodes.domainId, id))
      .all()
      .map((r) => r.id)
    // Promote any child domains up to this node's own parent so the self-
    // referential FK (domains.parent_id → domains.id) doesn't block the delete.
    const parentRow = db
      .select({ parentId: domains.parentId })
      .from(domains)
      .where(eq(domains.id, id))
      .get()
    const grandparentId = parentRow?.parentId ?? null

    // One transaction so a mid-way failure rolls back rather than half-deleting.
    db.transaction((tx) => {
      // Join tables first.
      if (intIds.length && sigIds.length) {
        tx.delete(integrationEvents)
          .where(
            or(
              inArray(integrationEvents.integrationId, intIds),
              inArray(integrationEvents.signalId, sigIds),
            ),
          )
          .run()
      } else if (intIds.length) {
        tx.delete(integrationEvents).where(inArray(integrationEvents.integrationId, intIds)).run()
      } else if (sigIds.length) {
        tx.delete(integrationEvents).where(inArray(integrationEvents.signalId, sigIds)).run()
      }
      if (nodeIds.length) {
        tx.delete(knowledgeEdges)
          .where(
            or(
              inArray(knowledgeEdges.sourceId, nodeIds),
              inArray(knowledgeEdges.targetId, nodeIds),
            ),
          )
          .run()
      }
      // Direct children of the domain.
      tx.delete(tasks).where(eq(tasks.domainId, id)).run()
      tx.delete(signals).where(eq(signals.domainId, id)).run()
      tx.delete(knowledgeNodes).where(eq(knowledgeNodes.domainId, id)).run()
      tx.delete(agentMessages).where(eq(agentMessages.domainId, id)).run()
      tx.delete(integrations).where(eq(integrations.targetDomainId, id)).run()
      tx.delete(terminalSessions).where(eq(terminalSessions.domainId, id)).run()
      tx.delete(analyticsTable).where(eq(analyticsTable.domainId, id)).run()
      // Any stray terminal_tabs rows the store teardown above didn't cover.
      tx.delete(terminalTabs).where(eq(terminalTabs.domainId, id)).run()
      // Reparent child domains, then remove the domain itself.
      tx.update(domains).set({ parentId: grandparentId }).where(eq(domains.parentId, id)).run()
      tx.delete(domains).where(eq(domains.id, id)).run()
    })

    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(IPC.DOMAINS_UPDATED)
    }
    return { ok: true }
  })

  // ── Shell helpers ────────────────────────────────────────────────

  ipcMain.handle(IPC.SHELL_REVEAL_IN_FINDER, async (_e, params: { path: string }) => {
    const { shell } = await import('electron')
    const { homedir } = await import('os')
    // Expand a leading ~/ — terminal selections often start with it and
    // Finder.showItemInFolder doesn't grok the shell shorthand.
    const expanded = params.path.startsWith('~/')
      ? params.path.replace(/^~/, homedir())
      : params.path === '~'
        ? homedir()
        : params.path
    shell.showItemInFolder(expanded)
    return { ok: true }
  })

  // `open(1)`-style — route the path to the system default app. Same
  // mechanism iTerm uses for Cmd+Click on a path. Hardened against
  // arbitrary-execution: terminal output is attacker-controlled (logs,
  // remote shell, compromised scripts), so a click handler that
  // unconditionally execs anything LaunchServices recognises is a real
  // risk. We:
  //   (a) realpath through symlinks so a `safe.png → /tmp/x.command`
  //       symlink can't smuggle execution past an extension check,
  //   (b) refuse anything with the user-executable bit set,
  //   (c) allowlist viewable extensions (images / docs / data); anything
  //       else returns an error so the renderer can fall back to "reveal
  //       in finder" or just give up. Directories use showItemInFolder
  //       — `openPath` on a folder opens it in Finder, but
  //       showItemInFolder is the more explicit primitive.
  // The renderer mirrors the allowlist in its link-detection regex so
  // dangerous extensions never become clickable in the first place; this
  // is defense in depth.
  ipcMain.handle(IPC.SHELL_OPEN_PATH, async (_e, params: { path: string }) => {
    const { shell } = await import('electron')
    const { homedir } = await import('os')
    const { realpath, stat } = await import('fs/promises')
    const { extname } = await import('path')
    const expanded = params.path.startsWith('~/')
      ? params.path.replace(/^~/, homedir())
      : params.path === '~'
        ? homedir()
        : params.path
    let resolved: string
    try {
      resolved = await realpath(expanded)
    } catch (err) {
      return { ok: false, error: `cannot resolve: ${err instanceof Error ? err.message : String(err)}` }
    }
    let st
    try {
      st = await stat(resolved)
    } catch (err) {
      return { ok: false, error: `cannot stat: ${err instanceof Error ? err.message : String(err)}` }
    }
    if (st.isDirectory()) {
      shell.showItemInFolder(resolved)
      return { ok: true }
    }
    if (!st.isFile()) {
      return { ok: false, error: 'not a regular file' }
    }
    // 0o100 = user-execute bit. Mode tests are best-effort cross-platform;
    // on macOS this catches the obvious shell scripts. Combined with the
    // extension allowlist below, an executable disguised as e.g. `.png`
    // (which xattr quarantine would also catch on first open) still gets
    // rejected here.
    if ((st.mode & 0o100) !== 0) {
      return { ok: false, error: 'refusing to open executable file' }
    }
    const ext = extname(resolved).toLowerCase()
    if (!VIEWER_OPEN_EXTS.has(ext)) {
      // Source-code extensions deliberately excluded — they route through
      // the editor IPC instead. Anything unknown is refused.
      return { ok: false, error: `extension ${ext || '(none)'} not allowed via openPath` }
    }
    const errMsg = await shell.openPath(resolved)
    if (errMsg) return { ok: false, error: errMsg }
    return { ok: true }
  })

  // Read a text file for the Preview view. Same realpath / executable-bit /
  // extension allowlist guards as SHELL_OPEN_PATH, plus a 4 MB cap so a
  // pathological log file can't blow up the renderer.
  ipcMain.handle(IPC.SHELL_READ_TEXT_FILE, async (_e, params: { path: string }) => {
    const { homedir } = await import('os')
    const { realpath, stat, readFile } = await import('fs/promises')
    const { extname } = await import('path')
    const { VIEWER_OPEN_EXTS, SOURCE_EDIT_EXTS } = await import('../../shared/safe-paths')
    const expanded = params.path.startsWith('~/')
      ? params.path.replace(/^~/, homedir())
      : params.path === '~'
        ? homedir()
        : params.path
    let resolved: string
    try {
      resolved = await realpath(expanded)
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
    let st
    try {
      st = await stat(resolved)
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
    if (!st.isFile()) return { ok: false as const, error: 'not a regular file' }
    if ((st.mode & 0o100) !== 0) return { ok: false as const, error: 'refusing to read executable file' }
    const ext = extname(resolved).toLowerCase()
    // Viewer-safe types AND source-code extensions are readable as text here.
    // Reading bytes as UTF-8 into a <pre> never executes them, so the source
    // exts (kept out of the openPath / hw-file allowlist precisely because a
    // user-configured handler could run them) are safe on this read-only path.
    if (!VIEWER_OPEN_EXTS.has(ext) && !SOURCE_EDIT_EXTS.has(ext)) {
      return { ok: false as const, error: `extension ${ext || '(none)'} not allowed` }
    }
    const MAX = 4 * 1024 * 1024
    if (st.size > MAX) {
      return { ok: false as const, error: `file too large (${st.size} bytes; max ${MAX})` }
    }
    try {
      const text = await readFile(resolved, 'utf8')
      return { ok: true as const, text, size: st.size }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle(IPC.SHELL_QUICK_LOOK, async (_e, params: { path: string }) => {
    const { homedir } = await import('os')
    const expanded = params.path.startsWith('~/')
      ? params.path.replace(/^~/, homedir())
      : params.path === '~'
        ? homedir()
        : params.path
    if (process.platform === 'darwin') {
      const { execFile } = await import('child_process')
      // `qlmanage -p` opens the native Quick Look panel and stays alive while
      // it's open — fire-and-forget (don't await) and swallow its noisy
      // stderr. Mirrors hitting Space in Finder.
      const child = execFile('qlmanage', ['-p', expanded], () => undefined)
      child.unref?.()
      return { ok: true }
    }
    // No Quick Look off macOS — open with the default app instead.
    const { shell } = await import('electron')
    await shell.openPath(expanded)
    return { ok: true, fallback: 'openPath' as const }
  })

  // Open the system terminal app at the given cwd. The safety valve for
  // "I need a clean shell outside the workspace for a moment." macOS
  // prefers iTerm if installed, falls back to Terminal.app; Linux uses
  // x-terminal-emulator / gnome-terminal; Windows opens Windows Terminal
  // (`wt`) or falls back to cmd.
  ipcMain.handle(IPC.SHELL_OPEN_EXTERNAL_TERMINAL, async (_e, params: { cwd: string }) => {
    const { execFile } = await import('child_process')
    const { existsSync } = await import('fs')
    const cwd = params.cwd
    if (!cwd || !existsSync(cwd)) {
      return { ok: false, error: 'cwd does not exist' }
    }
    if (process.platform === 'darwin') {
      const hasITerm = existsSync('/Applications/iTerm.app')
      const app = hasITerm ? 'iTerm' : 'Terminal'
      execFile('open', ['-a', app, cwd], () => undefined)
      return { ok: true, used: app }
    }
    if (process.platform === 'win32') {
      // Windows Terminal at the given path; a console window of its own where
      // it is not installed (Win10). See external-terminal.ts.
      const { windowsTerminalLaunches } = await import('../services/external-terminal')
      const { primary, fallback } = windowsTerminalLaunches(cwd, process.env.COMSPEC)
      execFile(primary.file, primary.args, { cwd: primary.cwd }, (err) => {
        if (err) execFile(fallback.file, fallback.args, { cwd: fallback.cwd, windowsHide: true, windowsVerbatimArguments: fallback.verbatim }, () => undefined)
      })
      return { ok: true, used: 'Windows Terminal' }
    }
    // Linux: try a few common terminals in order.
    const candidates: Array<[string, string[]]> = [
      ['x-terminal-emulator', ['--working-directory', cwd]],
      ['gnome-terminal', ['--working-directory', cwd]],
      ['konsole', ['--workdir', cwd]],
      ['xterm', ['-e', `cd "${cwd}" && exec $SHELL`]],
    ]
    for (const [cmd, args] of candidates) {
      try {
        execFile(cmd, args, { env: process.env }, () => undefined)
        return { ok: true, used: cmd }
      } catch {
        /* try next */
      }
    }
    return { ok: false, error: 'no system terminal found' }
  })

  // ── Judge cards (J1) ──
  // The renderer only ever reads cards and records the human's decision;
  // posting, delivery and ack belong to agents through the API.
  ipcMain.handle(IPC.JUDGE_LIST, (_e, filter: { projectId?: string | null; state?: string | string[] } = {}) => {
    const state = filter.state as import('../../shared/judge').JudgeState | import('../../shared/judge').JudgeState[] | undefined
    return { cards: listJudge({ projectId: filter.projectId, state }) }
  })
  ipcMain.handle(IPC.JUDGE_GET, (_e, params: { id: string }) => ({ card: getJudge(String(params?.id ?? '')) }))
  ipcMain.handle(IPC.JUDGE_VIEWED, (_e, params: { id: string }) => ({ card: viewJudge(String(params?.id ?? '')) }))
  ipcMain.handle(IPC.JUDGE_DECIDE, async (_e, params: { id: string; choice: unknown; pick?: unknown; comment?: unknown }) => {
    const r = await decideJudge(String(params?.id ?? ''), { choice: params?.choice, pick: params?.pick, comment: params?.comment }, 'viewer')
    return r.ok ? { ok: true as const, card: r.card } : { ok: false as const, error: r.error }
  })
  // 441 r2: the pane's "Allow for this agent" rules (the founder's list: view and Remove).
  registerAgentAllowIpc()

  // ── Lanes (docs/PLAN-LANES.md) ──
  ipcMain.handle(IPC.LANES_LIST, (_e, filter: { project?: string | null; release?: number | null; state?: string; open?: boolean } = {}) => ({ lanes: lanes().list(filter) }))

  // ── Project Pulse (lane 360): the board reads every project's threads; actions are the founder's (no pane = human) ──
  //    Founder builds only (FEATURES.projectPulse): while off the board lists nothing and every action is refused.
  ipcMain.handle(IPC.PULSE_LIST, async (_e, p: { projectId?: string } = {}) => {
    if (!FEATURES.projectPulse) return { projects: [] }
    const { pulse } = await import('../services/pulse/host')
    const svc = pulse()
    const ids = p.projectId ? [p.projectId] : svc.projects()
    return { projects: ids.map((projectId) => ({ projectId, threads: svc.list(projectId) })) }
  })
  ipcMain.handle(IPC.PULSE_SET_STATE, async (_e, p: { projectId: string; id: string; state: string }) => {
    if (!FEATURES.projectPulse) return { ok: false, error: 'Project Pulse is off in this build' }
    const { pulse } = await import('../services/pulse/host')
    const { isThreadState } = await import('../../shared/pulse')
    if (!isThreadState(p?.state)) return { ok: false, error: 'unknown state' }
    const r = pulse().setState(String(p.projectId ?? ''), String(p.id ?? ''), p.state)
    return r.ok ? { ok: true } : { ok: false, error: r.error }
  })
  ipcMain.handle(IPC.PULSE_NUDGE, async (_e, p: { projectId: string; id: string }) => {
    if (!FEATURES.projectPulse) return { ok: false, error: 'Project Pulse is off in this build' }
    const { pulse } = await import('../services/pulse/host')
    return pulse().nudge(String(p?.projectId ?? ''), String(p?.id ?? ''))
  })
  ipcMain.handle(IPC.PULSE_INTERRUPT, async (_e, p: { projectId: string; id: string }) => {
    if (!FEATURES.projectPulse) return { ok: false, error: 'Project Pulse is off in this build' }
    const { pulse } = await import('../services/pulse/host')
    return pulse().interrupt(String(p?.projectId ?? ''), String(p?.id ?? ''))
  })
  ipcMain.handle(IPC.PULSE_ACK, async (_e, p: { projectId: string; id: string }) => {
    if (!FEATURES.projectPulse) return { ok: false, error: 'Project Pulse is off in this build' }
    const { pulse } = await import('../services/pulse/host')
    const r = pulse().ack(String(p?.projectId ?? ''), String(p?.id ?? ''), { paneId: null, projectId: String(p?.projectId ?? '') })
    return r.ok ? { ok: true } : { ok: false, error: r.error }
  })

  // ── Agent surfaces ──
  ipcMain.handle(IPC.SURFACES_LIST, (_e, filter: Parameters<typeof surfaces.list>[0] = {}) => ({ surfaces: surfaces.list(filter) }))
  ipcMain.handle(IPC.SURFACES_GET, (_e, params: { id: string }) => ({ surface: surfaces.get(String(params?.id ?? '')) }))
  ipcMain.handle(IPC.SURFACES_COUNTS, () => surfaces.counts())
  ipcMain.handle(IPC.SURFACES_SEEN, (_e, params: { id: string }) => ({ surface: surfaces.seen(String(params?.id ?? '')) }))
  ipcMain.handle(IPC.SURFACES_PIN, (_e, params: { id: string; primary: boolean }) => ({ surface: surfaces.pin(String(params?.id ?? ''), params?.primary !== false) }))
  ipcMain.handle(IPC.SURFACES_VIEWERS, (_e, params: { projectId: string | null }) => ({ viewers: surfaces.viewersFor(params?.projectId ?? null) }))

  // ── Agent reports (lane 338): the renderer reads summaries; history on demand ──
  ipcMain.handle(IPC.REPORTS_LIST, (_e, filter: { projectId?: string | null } = {}) => ({ reports: FEATURES.reports ? reportsService().summaries({ projectId: filter?.projectId ?? null }) : [], rules: FEATURES.reports ? reportsService().rules() : {} }))
  ipcMain.handle(IPC.REPORTS_GET, (_e, params: { id: string }) => ({ report: FEATURES.reports ? reportsService().get(String(params?.id ?? '')) : null }))
  ipcMain.handle(IPC.REPORTS_SEEN, (_e, params: { id: string }) => ({ ok: !!(FEATURES.reports && reportsService().markSeen(String(params?.id ?? ''))) }))
  ipcMain.handle(IPC.REPORTS_RELEASE, (_e, params: { id: string }) => ({ ok: !!(FEATURES.reports && reportsService().releaseOwner(String(params?.id ?? ''))) }))
  ipcMain.handle(IPC.REPORTS_RULES_GET, () => ({ rules: FEATURES.reports ? reportsService().rules() : {} }))
  ipcMain.handle(IPC.REPORTS_RULES_SET, (_e, p: { projectId: string; name?: string | null; rule: 'card' | 'reports-only' | 'hidden' | null; threshold?: number | null }) => {
    if (!FEATURES.reports || !p?.projectId) return { ok: false as const, error: 'reports are off or projectId is missing' }
    try { return { ok: true as const, rules: reportsService().setRule({ projectId: p.projectId, name: p.name ?? null }, { rule: p.rule, threshold: p.threshold ?? null }) } }
    catch (err) { return { ok: false as const, error: err instanceof Error ? err.message : String(err) } }
  })
  // Monitors (lane 338 v2): the human's controls. Pausing is human-only (no MCP route), so an agent can't silence its own monitor.
  const monitorsOn = () => FEATURES.reports && FEATURES.monitors
  ipcMain.handle(IPC.MONITORS_LIST, async () => (monitorsOn() ? { monitors: (await import('../services/monitors/host')).monitorsService().list() } : { monitors: [] }))
  ipcMain.handle(IPC.MONITORS_PAUSE, async (_e, p: { projectId: string; name: string; paused: boolean }) => {
    if (!monitorsOn()) return { ok: false as const, error: 'monitors are off' }
    const r = (await import('../services/monitors/host')).monitorsService().setPaused(String(p?.projectId ?? ''), String(p?.name ?? ''), !!p?.paused)
    return r ? { ok: true as const } : { ok: false as const, error: 'no such monitor' }
  })
  ipcMain.handle(IPC.MONITORS_RUN_NOW, async (_e, p: { projectId: string; name: string }) => (monitorsOn() ? (await import('../services/monitors/host')).monitorsService().runNow(String(p?.projectId ?? ''), String(p?.name ?? '')) : { ok: false as const, error: 'monitors are off' }))
  ipcMain.handle(IPC.MONITORS_ACK, async (_e, p: { projectId: string; name: string; incident: string; episode: number }) => (monitorsOn()
    ? (await import('../services/monitors/host')).monitorsService().ack(String(p?.projectId ?? ''), String(p?.name ?? ''), String(p?.incident ?? ''), Number(p?.episode), { paneId: null, human: true })
    : { ok: false as const, error: 'monitors are off' }))

  // Open a URL in the user's default browser. Validates the protocol
  // so a malicious paste can't trigger e.g. file:// or javascript:.
  ipcMain.handle(IPC.SHELL_OPEN_EXTERNAL_URL, async (_e, params: { url: string }) => {
    const { shell } = await import('electron')
    try {
      const parsed = new URL(params.url)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { ok: false, error: `refused: only http(s) allowed, got ${parsed.protocol}` }
      }
      await shell.openExternal(parsed.toString())
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle(
    IPC.SHELL_OPEN_IN_EDITOR,
    async (_e, params: { path: string; line?: number; col?: number; editorId?: string }) => {
      // Delegate to the editor-discovery service. It launches the requested
      // editor (or the best detected one) at the given line/col via an argv
      // array — never a shell string, so an attacker-influenceable path can't
      // inject — and falls back to a plain-text viewer (Notepad on Windows)
      // when nothing else is installed.
      const { openInEditor } = await import('../services/editors')
      const line =
        typeof params.line === 'number' && Number.isFinite(params.line) ? params.line : undefined
      const col =
        typeof params.col === 'number' && Number.isFinite(params.col) ? params.col : undefined
      return openInEditor({ path: params.path, line, col, editorId: params.editorId })
    },
  )

  // Detected GUI editors for the Preview "Open in…" picker. Re-scans on each
  // call so a freshly-installed editor shows up without restarting the app.
  ipcMain.handle(IPC.EDITORS_LIST, async () => {
    const { detectEditors } = await import('../services/editors')
    return { editors: detectEditors(true).editors }
  })

  // Scrollback journal read-back. Renderer calls this when opening a
  // pane to replay any persisted history before the live PTY takes over.
  // readScrollback is async (awaits warm-up on first call) — must await
  // here or we'd serialize a pending Promise across the IPC boundary.
  ipcMain.handle(
    IPC.SCROLLBACK_READ,
    async (_e, params: { paneId: string; maxBytes?: number }) => {
      const { readScrollback } = await import('../services/scrollback-journal')
      return { data: await readScrollback(params.paneId, params.maxBytes) }
    },
  )

  ipcMain.handle(IPC.DOMAINS_DETECT_ICON, async (_e, params: { domainId: string }) => {
    const project = db.select().from(domains).where(eq(domains.id, params.domainId)).get()
    if (!project?.projectPath) return { ok: false, dataUrl: null }
    const { detectProjectIcon } = await import('../services/project-icon')
    const dataUrl = await detectProjectIcon(project.projectPath)
    // Non-destructive: only WRITE when we actually found an icon. A miss must
    // NOT null out an existing icon — that wiped manually-set icons (e.g. a
    // repo whose logo lives at a non-conventional path) the moment anyone hit
    // "Re-detect icon". On a miss, leave whatever's there untouched.
    if (!dataUrl) return { ok: false, dataUrl: null }
    db.update(domains)
      .set({ iconDataUrl: dataUrl })
      .where(eq(domains.id, params.domainId))
      .run()
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(IPC.DOMAINS_UPDATED)
    }
    return { ok: true, dataUrl }
  })

  // Manually set a project's icon from an arbitrary image file the user
  // picked — the escape hatch for repos whose logo isn't at a conventional
  // path (e.g. web/public/logo.svg). Encodes the
  // same way as detection (size cap + extension allowlist enforced inside
  // iconDataUrlFromFile), persists, and broadcasts so the sidebar updates.
  ipcMain.handle(
    IPC.DOMAINS_SET_ICON,
    async (_e, params: { domainId: string; path: string }) => {
      const { iconDataUrlFromFile } = await import('../services/project-icon')
      const dataUrl = await iconDataUrlFromFile(params.path)
      if (!dataUrl) {
        return { ok: false, error: 'unreadable / unsupported / too large (>256KB)' }
      }
      db.update(domains)
        .set({ iconDataUrl: dataUrl })
        .where(eq(domains.id, params.domainId))
        .run()
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send(IPC.DOMAINS_UPDATED)
      }
      return { ok: true }
    },
  )

  // Issues for a project (provider-generic; GitHub via gh today). Resolves the
  // project's folder, delegates to the orchestrator (which detects the provider
  // + caches). Returns an IssueListResult carrying its own ok/reason so the
  // view can render friendly empty-states.
  ipcMain.handle(
    IPC.ISSUES_LIST,
    async (_e, params: { domainId: string; state?: 'open' | 'closed' | 'all'; force?: boolean }) => {
      const project = db.select().from(domains).where(eq(domains.id, params.domainId)).get()
      const { listIssuesForProject } = await import('../services/issues')
      return listIssuesForProject({
        projectPath: project?.projectPath ?? null,
        state: params.state ?? 'open',
        force: params.force,
      })
    },
  )

  // Login of the signed-in issue-provider user (GitHub `gh`), or null. The
  // issue views use it to default their lists to "mine + unassigned".
  ipcMain.handle(IPC.ISSUES_CURRENT_USER, async () => {
    const { getCurrentUser } = await import('../services/issues')
    return getCurrentUser()
  })

  // Lightweight mtime/size probe for the Preview pane's live-refresh poll.
  // Returns null if the path is gone/unreadable (preview then keeps the last
  // frame). Only exposes mtime+size, no contents — cheap to call ~1/sec.
  ipcMain.handle(IPC.PREVIEW_STAT, async (_e, params: { path: string }) => {
    let p = params?.path
    if (!p) return null
    // Accept POSIX-absolute (`/…`) AND Windows drive paths (`D:\…` / `D:/…`),
    // plus the `/D:/…` URL-pathname form. The old `startsWith('/')` guard
    // rejected every Windows path, so the Preview pane's live-refresh poll got
    // null forever and never auto-refreshed on Windows. Mirrors the
    // absolute-path guard in hw-file-protocol.ts.
    if (/^\/[A-Za-z]:[\\/]/.test(p)) p = p.slice(1)
    if (!p.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(p)) return null
    try {
      const { stat } = await import('fs/promises')
      const st = await stat(p)
      if (!st.isFile()) return null
      return { mtimeMs: st.mtimeMs, size: st.size }
    } catch {
      return null
    }
  })

  // Gallery: list image files (non-recursive) in a directory, sorted by
  // filename. Absolute-path only; filters to the shared viewer-image
  // allowlist so the same guarantees that guard hw-file:// apply here too.
  // Cheap enough to poll (~1/2s) — one opendir walk, no recursion.
  ipcMain.handle(IPC.GALLERY_LIST_IMAGES, async (_e, params: { dir: string }) => {
    const { listImagesInDir } = await import('../services/gallery-list')
    return listImagesInDir(params?.dir ?? '')
  })

  // ── Daily log (founder's personal day-anchored todos) ──
  // Gated by FEATURES.daily. The channels stay REGISTERED and report disabled
  // rather than vanishing: an unregistered channel makes every caller reject
  // with "No handler registered for ...", which reads as a crash rather than a
  // switched-off feature. Nothing is dropped from daily_todos.
  const DISABLED_DAILY = { ok: false as const, error: 'daily feature disabled' }
  const DISABLED_TASKS = { ok: false as const, error: 'tasks feature disabled' }
  const broadcastDailyChanged = () => {
    if (!FEATURES.daily) return
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.DAILY_CHANGED)
  }

  ipcMain.handle(IPC.DAILY_LIST, (_e, params: { date: string }) =>
    !FEATURES.daily
      ? []
      : db
      .select()
      .from(dailyTodos)
      .where(eq(dailyTodos.date, params.date))
      .orderBy(asc(dailyTodos.position), asc(dailyTodos.createdAt))
      .all(),
  )

  // Per-day {total, done} rollup over a date range, for the calendar.
  ipcMain.handle(IPC.DAILY_SUMMARY, (_e, params: { from: string; to: string }) => {
    if (!FEATURES.daily) return []
    const rows = db
      .select()
      .from(dailyTodos)
      .where(and(gte(dailyTodos.date, params.from), lte(dailyTodos.date, params.to)))
      .all()
    const byDate = new Map<string, { date: string; total: number; done: number }>()
    for (const r of rows) {
      const d = byDate.get(r.date) ?? { date: r.date, total: 0, done: 0 }
      d.total++
      if (r.done) d.done++
      byDate.set(r.date, d)
    }
    return [...byDate.values()]
  })

  ipcMain.handle(
    IPC.DAILY_ADD,
    (_e, params: { date: string; text: string; done?: boolean; source?: 'human' | 'agent'; sourceAgentId?: string }) => {
      if (!FEATURES.daily) return DISABLED_DAILY
      const now = new Date().toISOString()
      // Append at the end of the day's list — max+1 (not count) so a position
      // can't collide with a surviving row after an earlier delete.
      const existing = db.select().from(dailyTodos).where(eq(dailyTodos.date, params.date)).all()
      const position = existing.reduce((m, r) => Math.max(m, r.position), -1) + 1
      const done = !!params.done
      const row = {
        id: uuid(),
        date: params.date,
        text: params.text,
        done,
        position,
        source: params.source === 'agent' ? 'agent' : 'human',
        sourceAgentId: params.sourceAgentId ?? null,
        completedAt: done ? now : null,
        createdAt: now,
      }
      db.insert(dailyTodos).values(row).run()
      broadcastDailyChanged()
      return row
    },
  )

  ipcMain.handle(IPC.DAILY_UPDATE, (_e, params: { id: string; text?: string; done?: boolean }) => {
    if (!FEATURES.daily) return DISABLED_DAILY
    const updates: Record<string, unknown> = {}
    if (typeof params.text === 'string') updates.text = params.text
    if (typeof params.done === 'boolean') {
      updates.done = params.done
      updates.completedAt = params.done ? new Date().toISOString() : null
    }
    if (Object.keys(updates).length === 0) return { ok: true }
    db.update(dailyTodos).set(updates).where(eq(dailyTodos.id, params.id)).run()
    broadcastDailyChanged()
    return { ok: true }
  })

  ipcMain.handle(IPC.DAILY_DELETE, (_e, params: { id: string }) => {
    if (!FEATURES.daily) return DISABLED_DAILY
    db.delete(dailyTodos).where(eq(dailyTodos.id, params.id)).run()
    broadcastDailyChanged()
    return { ok: true }
  })

  // ── Tasks ──────────────────────────────────────────────

  // ── Tasks — gated by FEATURES.tasks, same registered-but-disabled shape as
  // Daily above. Rows are left untouched; flipping the flag restores them.
  // (declared here so every task handler can reach it)
  ipcMain.handle(IPC.TASKS_LIST, (_e, params: { domainId?: string }) => {
    if (!FEATURES.tasks) return []
    if (params?.domainId) {
      return db.select().from(tasks).where(eq(tasks.domainId, params.domainId)).all()
    }
    return db.select().from(tasks).all()
  })

  ipcMain.handle(
    IPC.TASKS_CREATE,
    (_e, params: { domainId: string; title: string; column?: string; executor?: 'human' | 'agent' | 'either' }) => {
      if (!FEATURES.tasks) return DISABLED_TASKS
      const now = new Date().toISOString()
      const task = {
        id: uuid(),
        domainId: params.domainId,
        title: params.title,
        description: null,
        status: params.column ?? 'backlog',
        priority: 0,
        column: params.column ?? 'backlog',
        columnPosition: 0,
        source: 'human',
        sourceAgentId: null,
        executor: params.executor ?? 'either',
        completedAt: null,
        createdAt: now,
      }
      db.insert(tasks).values(task).run()
      return task
    },
  )

  ipcMain.handle(IPC.TASKS_UPDATE, async (_e, params: {
    id: string
    title?: string
    status?: string
    column?: string
    columnPosition?: number
    claudePaneId?: string | null
    executor?: 'human' | 'agent' | 'either'
  }) => {
    if (!FEATURES.tasks) return DISABLED_TASKS
    // Read the existing row so we can detect a done/un-done transition
    // and propagate it back to PLAN.md when the task was plan-sourced.
    const before = db.select().from(tasks).where(eq(tasks.id, params.id)).get()

    const updates: Record<string, unknown> = {}
    if (params.title !== undefined) updates.title = params.title
    if (params.status !== undefined) updates.status = params.status
    if (params.column !== undefined) updates.column = params.column
    if (params.columnPosition !== undefined) updates.columnPosition = params.columnPosition
    if (params.claudePaneId !== undefined) updates.claudePaneId = params.claudePaneId
    if (params.executor !== undefined) updates.executor = params.executor
    if (params.status === 'done') updates.completedAt = new Date().toISOString()

    db.update(tasks).set(updates).where(eq(tasks.id, params.id)).run()
    const after = db.select().from(tasks).where(eq(tasks.id, params.id)).get()

    // Bidirectional sync: if this task came from a PLAN.md and its done
    // state just changed, flip the checkbox in the source file. Failures
    // are logged at debug level — never surface a UI error for a sync.
    if (
      after?.sourceFile &&
      after.sourceLine != null &&
      before &&
      (before.status === 'done') !== (after.status === 'done')
    ) {
      const { writeTaskCheckedToPlan } = await import('../services/task-sync')
      writeTaskCheckedToPlan({
        sourceFile: after.sourceFile,
        sourceLine: after.sourceLine,
        checked: after.status === 'done',
        expectedTitlePrefix: after.title,
      }).catch(() => {})
    }
    return after
  })

  ipcMain.handle(IPC.TASKS_DELETE, (_e, params: { id: string }) => {
    if (!FEATURES.tasks) return DISABLED_TASKS
    db.delete(tasks).where(eq(tasks.id, params.id)).run()
    return undefined
  })
}
