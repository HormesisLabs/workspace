import { internalWorkFallback, workRootFor } from './work-volume/host'
import { installSlotPriorityApi, slotPriorityRequest } from './slot-priority-request'
import { paneModelFor } from './agent-model-host'
import { canonicalResumeRequest } from './canonical-resume-api'
import { parseFrameRequest } from '../../shared/map-frame'
import { mapFrameBroker } from './map-frame-broker'
import { requestedResume, ResumeConflict, resumeCommand } from './canonical-resume'
import { apiPort } from './instance'
import { registerParkedInteractionReader } from './interaction-parked-reader'
import { settleCoordinatorPermission } from './permission-coordinator'
import { clearNativePermissionSlot, resolvePaneQuestion } from './toast'
import { installObligationApi } from './agent-graph/review-return/obligation-api'
import { installPermaAgentApi } from './perma-agents/routes'
import { scratchCopyRootsLive } from './scratch-gc/host'
import { installScratchGcApi } from './scratch-gc/routes'
import { installLaneCopyApi } from './lane-copy/routes'
import { laneCopy } from './lane-copy/host'
import { installLanesApi } from './lanes/routes'
import { installPulseApi } from './pulse/routes'
import { pulse } from './pulse/host'
import { installSecretsApi } from './secrets/routes'
import { installLinkRoutes } from './link/routes'
import { secretsApiHost } from './secrets/host'
import { secretsCallerOf } from './secrets/caller'
import { redactResponses } from './secrets/redact-response'
import { installRolesApi, resolveForSend, vacancyStatus, type RolesApiHost } from './agent-roles-api'
import { roles } from './agent-roles'
import { lanes } from './lanes/host'
import { reuseSuggestionFor } from './builder-reuse-host'
import { prepareResumeAccount } from './accounts/resume-account-host'
import { scratchGc, scratchRegistry } from './scratch-gc/host'
import { workerTree, type WorkerTreeOutcome } from './worker-trees/host'
import { diskPressureAt } from './worker-trees/disk'
import { installWorkerTreesApi } from './worker-trees/live'
import { treeUnderRemoval } from './worker-trees/lock'
import { isolationBriefLine } from './worker-trees/plan'
import { codexScratchBriefLine, codexSpawnBranch } from './codex-worktree-roots'
import { afterQueuedSpawn } from './queued-spawn-brief'
import { archiveOverride } from './archive-override'
import { SIDE_ROLE } from '../../shared/lead-membership'
import { randomUUID } from 'crypto'
import { NO_REPLY_HEADER, noReplyGrant, noReplyGranted } from './no-reply-grant'
import { permaRoots, permaSupervisor } from './perma-agents/host'
import { obligationRuntime, stopObligationRuntime } from './agent-graph/review-return/obligation-runtime'
import { supervisorOwner as obligationOwner } from './agent-graph/supervision/runtime'
import { pushAttributedAgentToast } from './agent-toast-routing'
import { installAttentionApi } from './attention-routes'
import { installQuestionApi } from './question-routes'
import { installApprovalApi } from './approval-routes'
import { codexLeadReview } from './codex-lead-review-host'
import { hookCaller, installHookInboxApi } from './hook-inbox-routes'
import { installFreshStartApi } from './context-caps/fresh-start-route'
import { installSubagentGuardApi } from './subagent-guard'
import { approvals } from './permission-approvals-host'
import { installWidgetsApi } from './widgets/routes'
import { installReportsApi } from './reports/routes'
import { installMonitorsApi } from './monitors/routes'
import { monitorsService } from './monitors/host'
import { reportsService, resolveReportCaller } from './reports/host'
import { widgetsService } from './widgets/host'
import { attentionPolicyHost } from './attention-policy-host'
import { notificationContext, type NotificationRun } from '../../shared/agent-notification-policy'
import { handleAgentCompaction } from './agent-activity/route'
import { claudePlanUsage, createClaudePlanUsageHandler } from './agent-activity/claude-plan-usage'
import { createContextWindowHandler } from './context-caps/windows'
import { getClaudePlanUsageSync, getWorkerTreesModeSync } from './settings'
import { interactions } from './agent-interactions'
import { delegationCloses } from './delegation-close-host'
import type { AgentInteraction, InteractionParked } from '../../shared/agent-interactions'
import { setGcSnapshotSource } from './agent-gc'
import { handlePruneRequest, handleWaitingOnRequest, liveGcSnapshot, listClosedAgents } from './agent-gc-host'
import { getAgentApprovalSync, setAgentApproval, getSubagentsAllowedSync } from './settings'
import { memoryRequest } from './memory'
import { deliverPublishedUpdate, settleBeforeAcknowledge } from './memory/update-delivery-host'
import type { ContextUpdate } from './memory/context-delivery'
import express, { type Express, type Request as ExpressRequest, type Response, type NextFunction } from 'express'
import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { salvageMissingPath } from './preview-path'
import { externalPathIssue } from './work-volume/availability'
import { heavyDestinationProblem } from './work-volume/destination'
import { HEAVY_FLOORS } from '../../shared/heavy-slots'
import { basename } from 'path'
import { v4 as uuid } from 'uuid'
import { eq, sql, like } from 'drizzle-orm'
import { BrowserWindow, app as electronApp } from 'electron'
import { getDb, domains, tasks, dailyTodos } from './database'
import { IPC } from '../../shared/ipc-channels'
import { getLogger } from './logger'
import { ptyManager, AgentExitedError, AgentNotReadyError, AgentQueuedError, sanitizePasteBody } from './pty-manager'
import { budgetQueuedText } from '../../shared/agent-visible-status'
import { raiseBriefNotReceived } from './brief-not-received'
import { tellSender } from './delivery-plumbing'
import { deliveryOf, parkedDelivery, parkedResponse, queueInputOutcome, watchForLateReceipt } from './queue-input-confirm'
import { withTaskLine } from '../../shared/task-id'
import { transcriptTargetForPane, watchAgentTranscript } from './agent-receipt'
import { agentLivenessHost } from './agent-liveness-wiring'
import { hookSender } from './hook-envelope'
import { autoReplies } from './agent-auto-reply'
import { startAutoReplies, stopAutoReplies, autoReplyStop, autoReplyMemory } from './agent-auto-reply-host'
import { workspaceHealth } from './workspace-health'
import { hostGovernor } from './host-governor'
import { founderAsked, heavySlots, heavySpawn, heavyCaller, setHeavyCaller } from './heavy-slots'
import { installHeavyApi } from './heavy-routes'
import { installInboxWithdrawApi } from './inbox-withdraw-routes'
import { answerOwnInboxRead } from './inbox-read'
import { restartResume } from './restart-resume'
import { filterHealthReport } from './workspace-health/report'
import { resolvePaneIds, resolveTabPane } from './pane-ref'
import { archivePanes as archivePanesNow, archivedCounts, evaluatePanes as evaluateArchivePanes, handleKeepAliveRequest, previewArchive, runArchivePlan, unarchivePanes } from './pane-archive-host'
import { tabStore } from './tab-store'
import { accountFactsOf } from './accounts/account-truth-host'
import { escalationOpen, pushToast, supersedeEscalation } from './toast'
import { handleAgentState, applyCodexLifecycle, setCodexLeadFirst } from './agent-state-route'
import { callerSessionId } from './caller-identity'
import {
  onAgentStopped as graphAgentStopped,
  onAgentFailed as graphAgentFailed,
  noteStopSuppressed as graphStopSuppressed,
  startRun as graphStartRun,
  getRunStatus as graphStatus,
  restoreRunHistory,
  validateGraphFile as graphValidate,
} from './agent-graph/runner'
import { FEATURES } from '../../shared/feature-flags'
import { setupNeedOf } from './agent-setup-need'
import { exitedAgentError, findAgents, noTerminalError, resolveAgentTarget, unknownTargetError, type TargetPane } from './agent-target'
import { leadNamesOfSession, ownerSpokeLast } from './lead-ownership'
import { componentForHumanNotice } from '../../shared/component-for-human'
import { isAuthorized } from './api-auth'
import { processIdentity, readKeyGate } from './api-read-auth'
import { isBlockingNotification, isQuestionNotification, isResumeIdleNudge } from '../../shared/agent-busy'
import { finalMessageAsksQuestion, awaitingToast } from '../../shared/agent-question'
import { handlePermissionDenied, refusalToast, refusalToolRan, stopRefusal } from './permission-refusal-host'
import { PERMISSION_DENIED_EVENT, refusalIncident } from '../../shared/permission-refusal'
import { resolveSpawnLead, fleetRequestError } from './lead-spawn'
import { appHandbook, firstBriefs } from './agent-handbook-host'
import { roleForSpawn, selectGuide } from '../../shared/agent-handbook'
// Static import (NOT `await import`) — a dynamic import of this newly-added
// module didn't resolve in the packaged electron-vite bundle and the
// promise never settled, hanging /api/components* forever. Static import
// inlines it into the main bundle, no chunk resolution needed.
import { saveComponent, listComponents, getComponent } from './component-store'
import { ackJudge, awaitJudge, getJudge, judgeGate, listJudge, openJudgeDeck, postJudgeCard } from './judge-service'
import type { JudgeState } from '../../shared/judge'
import { parseOpenSize } from '../../shared/surfaces'
import * as surfaces from './surface-service'
import { resolveProject, type ProjectResolution } from './caller-project'
import { linkedWorktreeOf, ownerProjectForPath, pathInside, spawnTargetFor, type ProjectRow } from './worktree-project'
import { keepWorktreeProjectSeparate, mergeProjectIntoOwner, undoProjectMerge } from './worktree-project-host'
import { buildAgentList, parseAgentListQuery } from './agent-list'
import { readAgentLastMessage, clampMaxChars } from './agent-last-message'
import { resourceLedger } from './resources/ledger-live'
import { usageReport } from './resources/usage-live'
import { parseSinceParam } from './resources/ledger'
import { accountStore } from './accounts/profiles'
import { resolveSpawnAccount } from './accounts/resolve'
import { effectiveDefaultId, signInProblem } from './accounts/identity-host'
import { accountSignInView } from '../../shared/accounts'

// All routes below use scalar named parameters (Express 4), never wildcard arrays.
type Request = ExpressRequest<Record<string, string>>

/** Express middleware: gate an endpoint behind bearer-token auth. Writes use it per route, and every request goes
 *  through it by default via `readKeyGate` (SEC-3, api-read-auth.ts), except GET health, feature flags and view kinds. */
function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (isAuthorized(req.headers.authorization)) {
    next()
    return
  }
  res.status(401).json({ error: 'unauthorized — include Authorization: Bearer <api-key>' })
}

type PaneKind = 'shell' | 'claude' | 'codex' | 'antigravity' | 'ssh'

const logger = getLogger('api-server')

/** Local-time YYYY-MM-DD (the day the founder's log items are keyed on). */
function todayLocal(): string {
  const d = new Date()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

/** The CALLING agent's own pane/tab, resolved from the `x-hormesis-source-pane`
 *  header (its PTY session id, stamped by the MCP server). Lets agent-driven
 *  view opens (preview/issues/component) land in the agent's OWN tab instead of
 *  the user's active tab. Null when the caller isn't a workspace pane. */
function graphWorkerRequest(req: Request): boolean {
  const caller = resolveAgentPane(req)
  return !!(caller && tabStore.snapshot().tabs[caller.tabId]?.graphRun)
}

/** The calling pane's PTY session id: the explicit header, or the nearest
 *  ancestor PTY of the MCP server's process when the env var was scrubbed. */
function callerSession(req: Request): string | null {
  return callerSessionId((name) => req.header(name), () => ptyManager.listSessions())
}

/** 360: a `thread` field on another call (judge.request, tasks.escalate, openClaudePane) links that object to the
 *  caller's Project Pulse thread. Best effort: it never fails or delays the call it rides on. Route probes that transpile
 *  a route's source alone reach it through a `typeof linkPulseThread === 'function'` guard. */
function linkPulseThread(req: Request, projectId: string | null, raw: unknown, what: { ask?: { kind: 'judge' | 'incident'; id: string }; helperPaneId?: string }): void {
  if (!FEATURES.projectPulse || typeof raw !== 'string' || !raw.trim()) return
  try { pulse().link(projectId, raw.trim(), what, resolveAgentPane(req)?.paneId ?? null) } catch (err) { logger.warn(`[pulse] thread link failed: ${err}`) }
}

/** 435 S1: a worker's own git worktree, decided and made before its PTY starts (worker-trees/). Never throws: any
 *  failure is a shared pane with its reason. Route probes that transpile `/api/panes` alone skip it through a
 *  `typeof workerTreeFor === 'function'` guard, so the route is unchanged for them. */
async function workerTreeFor(input: { cwd: string; projectId: string | null; kind: string; isolate?: boolean; lead: boolean; role?: string; group?: string; spawnedByAgent: boolean; label: string; customCommand?: boolean; baseBranch?: string }): Promise<WorkerTreeOutcome> {
  return workerTree({
    ...input,
    fallbackRoot: typeof internalWorkFallback === 'function' ? (reason) => internalWorkFallback(input.projectId, reason) : undefined,
    resolveRoot: typeof workRootFor === 'function' ? () => workRootFor(input.projectId) : undefined,
    // S8: the project's choice (Project settings → Behavior); none = on by default for a git project.
    // (Guarded: route probes slice this function with their own bindings.)
    project: typeof getWorkerTreesModeSync === 'function' ? getWorkerTreesModeSync(input.projectId) : undefined,
    sideRole: !!input.role && SIDE_ROLE.test(input.role),
    resume: false,
    unique: randomUUID().slice(0, 8),
    base: electronApp.getPath('userData'),
    // r2 (F1): the tree's own volume, read now. r3: its level (not the temp volume's) starts scratch-gc's pass before the
    // tree is added, under scratch-gc's own gap and policy; never awaited.
    pressure: (destination) => diskPressureAt(destination, { kick: (level) => { scratchGc().pressureFrom(level, destination)?.catch(() => undefined) } }),
    log: logger,
  })
}

/** 435 S5b: the automatic lane for an isolated worker a lead spawned (lanes/auto-lane.ts). Never throws: no lane on any
 *  failure (said in the log), and the spawn goes on. Route probes skip it through a `typeof autoLaneFor` guard. */
async function autoLaneFor(input: { role?: string; ownerPaneId: string; leadPaneId: string; isolation: { tree: string; branch: string; main: string; baseBranch?: string }; title: string; projectId: string | null; brief?: string | null }): Promise<{ id: string; line: string } | null> {
  try {
    const { autoLaneForSpawn } = await import('./lanes/auto-lane')
    return await autoLaneForSpawn({ ...input, userData: electronApp.getPath('userData') })
  } catch (err) {
    logger.warn(`[lanes] automatic lane failed for ${input.ownerPaneId}: ${err}`)
    return null
  }
}

function resolveAgentPane(req: Request): { tabId: string; paneId: string } | null {
  const sess = callerSession(req)
  return sess ? tabStore.findLeafBySession?.(sess) ?? null : null
}

/**
 * WHO is calling, and WHICH project they belong to.
 *
 * An agent cannot know its own project id, so every project-scoped call used to
 * require it to GUESS one — and a wrong guess is a raw "FOREIGN KEY constraint
 * failed". The practical result was that agents stopped filing tasks and daily
 * entries at all, and both features looked abandoned when in fact their feed was
 * broken.
 *
 * The identity is already on the wire: pty-manager stamps HORMESIS_PANE_ID into
 * every agent's env, the MCP server forwards it as x-hormesis-source-pane, and
 * resolveAgentPane() maps it to the pane's tab. This resolves that ONCE per
 * request so every endpoint can default the project the same way.
 */
interface CallerContext {
  /** The calling agent's tab, when the caller is a workspace pane. */
  tabId: string | null
  paneId: string | null
  /** That tab's project. */
  projectId: string | null
}

/** 439 s1 r2 (security fix, 306 too): the secrets routes' caller, from the pane token alone (secrets/caller.ts). The
 *  pane/pid headers stay what they are, a hint for views; they never decide whose secrets a call may use. */
function secretsCaller(req: Request): { paneId: string | null; sessionId: string | null; projectId: string | null } {
  return secretsCallerOf((name) => req.header(name), {
    leafForSession: (sessionId) => tabStore.findLeafBySession?.(sessionId) ?? null,
    projectForTab: (tabId) => tabStore.getTabDomainId(tabId) ?? null,
  })
}

function resolveCallerContext(req: Request): CallerContext {
  const pane = resolveAgentPane(req)
  if (!pane) return { tabId: null, paneId: null, projectId: null }
  const domainId = tabStore.getTabDomainId(pane.tabId) ?? null
  return { tabId: pane.tabId, paneId: pane.paneId, projectId: domainId }
}

/** Does this project id exist? Cheap indexed get; guards every insert that
 *  would otherwise fail with a foreign-key error the caller can't act on. */
function projectExists(id: string): boolean {
  try {
    return !!getDb().select({ id: domains.id }).from(domains).where(eq(domains.id, id)).get()
  } catch {
    return false
  }
}

/**
 * The project a project-scoped request should act on. Priority rule (explicit →
 * calling pane → cwd, never a guess) lives in caller-project.ts so it can be
 * tested on its own; this wires the real lookups to it.
 */
function resolveProjectForRequest(req: Request, explicit?: string | null): ProjectResolution {
  const cwd = req.header('x-hormesis-source-cwd') ?? (req.body as { cwd?: string } | undefined)?.cwd
  return resolveProject({
    explicit,
    paneProjectId: resolveCallerContext(req).projectId,
    cwdProjectId: typeof cwd === 'string' && cwd ? bestProjectForCwd(cwd)?.id ?? null : null,
    projectExists,
  })
}

/** True if `ip` is loopback / link-local / private / unspecified — i.e. a
 *  target an SSRF should never be allowed to reach. Handles IPv4, IPv6, and
 *  IPv4-mapped IPv6. */
function isBlockedAddress(ip: string): boolean {
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip)
  if (v4) {
    const a = Number(v4[1])
    const b = Number(v4[2])
    if (a === 0 || a === 127) return true // unspecified / loopback
    if (a === 10) return true // private
    if (a === 172 && b >= 16 && b <= 31) return true // private
    if (a === 192 && b === 168) return true // private
    if (a === 169 && b === 254) return true // link-local (incl. cloud metadata)
    if (a === 100 && b >= 64 && b <= 127) return true // CGNAT
    if (a >= 224) return true // multicast / reserved
    return false
  }
  const low = ip.toLowerCase()
  if (low === '::1' || low === '::' || low === '0:0:0:0:0:0:0:1') return true
  if (low.startsWith('fe80')) return true // link-local
  if (low.startsWith('fc') || low.startsWith('fd')) return true // unique-local
  const mapped = /::ffff:(\d+\.\d+\.\d+\.\d+)/.exec(low)
  if (mapped) return isBlockedAddress(mapped[1])
  return false
}

/** Validate an agent-supplied ntfy server URL: http(s) only, and the host must
 *  not resolve to a loopback/private/link-local address (SSRF defense). */
async function assertSafeNotifyServer(
  server: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  let url: URL
  try {
    url = new URL(server)
  } catch {
    return { ok: false, error: 'invalid server URL' }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, error: 'server must be http(s)' }
  }
  // Block IP-literal hosts up front (covers the obvious metadata/loopback case
  // without DNS), then resolve names and block private resolutions.
  if (isBlockedAddress(url.hostname.replace(/^\[|\]$/g, ''))) {
    return { ok: false, error: 'server resolves to a blocked address' }
  }
  try {
    const { lookup } = await import('dns/promises')
    const results = await lookup(url.hostname, { all: true })
    if (results.some((r) => isBlockedAddress(r.address))) {
      return { ok: false, error: 'server resolves to a blocked address' }
    }
  } catch {
    return { ok: false, error: 'could not resolve server host' }
  }
  return { ok: true }
}

/**
 * Local HTTP API for external tools (the workspace MCP server, future
 * webhook receivers, etc.) Bound to 127.0.0.1 only — never exposed
 * on the network. Same SQLite, same business rules as the renderer.
 *
 * Why HTTP instead of direct SQLite from the MCP server: the MCP server
 * runs in plain Node, but our SQLite native binding is compiled against
 * Electron's Node. HTTP avoids the version-mismatch entirely and keeps
 * Electron as the single source of truth.
 */

const PORT = apiPort()

let app: Express | null = null
let server: ReturnType<Express['listen']> | null = null

/** A row of the projects table as the lookups below read it (drizzle types this self-referencing table loosely). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DomainRow = ProjectRow & { [column: string]: any }

/** 383: the project a caller at `cwd` belongs to, and how: its folder, or a linked worktree of its repository
 *  (worktree-project.ts). Open projects first; an archived one only when nothing open owns the path. */
function ownerForCwd(cwd: string) {
  const all = getDb()
    .select()
    .from(domains)
    .where(sql`${domains.projectPath} IS NOT NULL`)
    .all() as DomainRow[]
  return ownerProjectForPath(cwd, all)
}

function bestProjectForCwd(cwd: string) {
  return ownerForCwd(cwd)?.project ?? null
}

/** The OPEN project a caller at `cwd` works in (383: worktrees included), for routes that default to it. */
function openProjectIdForCwd(cwd: string): string | null {
  const open = getDb().select().from(domains).where(eq(domains.isActive, true)).all() as DomainRow[]
  return ownerProjectForPath(cwd, open)?.project.id ?? null
}

function taskCountsFor(domainId: string) {
  const db = getDb()
  const rows = db
    .select({ status: tasks.status, count: sql<number>`count(*)`.as('count') })
    .from(tasks)
    .where(eq(tasks.domainId, domainId))
    .groupBy(tasks.status)
    .all()
  const counts = { todo: 0, in_progress: 0, done: 0, total: 0 }
  for (const r of rows) {
    const n = Number(r.count)
    counts.total += n
    if (r.status === 'in_progress') counts.in_progress += n
    else if (r.status === 'done') counts.done += n
    else if (r.status !== 'cancelled') counts.todo += n
  }
  return counts
}

function broadcastTasksUpdated() {
  // The renderer auto-refreshes when DOMAINS_UPDATED fires; reuse it as a
  // generic "data changed, re-fetch" signal so the kanban + sidebar update
  // when an agent mutates state.
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send(IPC.DOMAINS_UPDATED)
  }
}

export function startApiServer(): void {
  if (server) return
  app = express()
  startAutoReplies()

  // DNS-rebinding guard. The server binds 127.0.0.1, but a malicious web page
  // the user visits can rebind a hostname it controls to 127.0.0.1 and POST to
  // this port from the browser. Routes still need the bearer token (which a
  // page can't read), but the keyless discovery GETs (health, feature flags,
  // view kinds) would otherwise answer it. Requiring a loopback Host
  // header blocks the rebind: the attacker's page must send its own Origin's
  // host, never `localhost`/`127.0.0.1`. Native/CLI callers set Host correctly.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const host = (req.headers.host ?? '').split(':')[0].toLowerCase()
    const ok = host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1'
    if (!ok) {
      res.status(403).json({ error: 'forbidden host' })
      return
    }
    next()
  })

  // SEC-3 (359): every request needs the key by default, except GET health, feature flags and view kinds. One gate
  // before any route, so an alias, a derived view, a route module or a route added later never answers keyless.
  app.use(readKeyGate((req, res, next) => requireAuth(req as Request, res, next)))

  app.use(express.json({ limit: '256kb' }))
  // 306: every response body is redacted of stored secret values (the path tool output takes to agents).
  app.use(redactResponses)
  // 529: the Workspace link's effect boundary, BEFORE every route it guards (approve, review, stage, merge, ship,
  // secrets; queue-input and panes carry the taint), and the link routes. No-op unless FEATURES.workspaceLink.
  installLinkRoutes(app, (req, res, next) => requireAuth(req as Request, res, next), (req) => callerSession(req as Request))

  installObligationApi(app, (req,res,next) => requireAuth(req as Request,res,next), { runtime: obligationRuntime, owner: obligationOwner, caller: req => obligationOwner(callerSessionId(name => req.header(name), () => ptyManager.listSessions()) ?? undefined), history: async (runId,nodeId) => { await restoreRunHistory(); const status = graphStatus(runId) as { nodes?: Record<string,unknown> } | null; return !!status?.nodes?.[nodeId] } })
  // Restore deadlines and unresolved delivery before any native adapter is enabled.
  try { obligationRuntime() } catch (error) { logger.error('Supervision storage unavailable', error) }
  // Perma agents (P1): `.hormesis/agents/<id>.json` — list, validate, run now.
  installPermaAgentApi(app, (req, res, next) => requireAuth(req as Request, res, next), {
    supervisor: permaSupervisor,
    resolveProject: (req, explicit) => resolveProjectForRequest(req as Request, explicit),
    rootOf: (projectId) => permaRoots().find((r) => r.domainId === projectId)?.root ?? null,
  })
  // Lanes v1 (docs/PLAN-LANES.md): structured handoffs; the caller's pane is the identity.
  // Agent reports (lane 338): one keyed report per (project, name); caller from main's records.
  if (FEATURES.reports) installReportsApi(app, (req, res, next) => requireAuth(req as Request, res, next), {
    service: reportsService,
    project: (req, explicit) => resolveProjectForRequest(req as Request, explicit),
    caller: (req, projectId) => resolveReportCaller(resolveAgentPane(req as Request)?.paneId ?? null, projectId),
  })
  // Monitors (lane 338 v2): project scripts Workspace runs on a schedule, no agent; agents author, validate, submit and ack.
  if (FEATURES.reports && FEATURES.monitors) installMonitorsApi(app, (req, res, next) => requireAuth(req as Request, res, next), {
    service: monitorsService,
    project: (req, explicit) => resolveProjectForRequest(req as Request, explicit),
    callerPaneId: (req) => resolveAgentPane(req as Request)?.paneId ?? null,
  })
  installWidgetsApi(app, (req, res, next) => requireAuth(req as Request, res, next), { service: widgetsService, caller: (req) => { const c = resolveCallerContext(req as Request); return { paneId: resolveAgentPane(req as Request)?.paneId ?? null, projectId: c.projectId ?? null } } })
  installAttentionApi(app, (req, res, next) => requireAuth(req as Request, res, next), { host: attentionPolicyHost, callerPaneId: (req) => resolveAgentPane(req as Request)?.paneId ?? null })
  installQuestionApi(app, (req, res, next) => requireAuth(req as Request, res, next), { callerPaneId: (req) => resolveAgentPane(req as Request)?.paneId ?? null })
  // 384 Part A: a Codex request the auto-review hold could not settle goes to the pane's lead first.
  setCodexLeadFirst({ route: (paneId, callKey, command, toHuman) => codexLeadReview().route(paneId, callKey, command, toHuman), sweep: (paneId) => codexLeadReview().sweep(paneId), withdraw: (paneId, callKey) => codexLeadReview().withdraw(paneId, callKey) })
  installApprovalApi(app, (req, res, next) => requireAuth(req as Request, res, next), { approvals, codexReviews: () => codexLeadReview(), callerSessionId: (req) => callerSession(req as Request) })
  // 439 s1 r2: secrets know their caller by the pane token only (secrets/caller.ts), never by the pane/pid headers or the
  // cwd, and act only on that caller's own project (routes.ts passes it as the explicit id).
  installSecretsApi(app, (req, res, next) => requireAuth(req as Request, res, next), secretsApiHost({
    caller: (req) => secretsCaller(req as Request),
    project: (_req, explicit) => explicit && projectExists(explicit) ? { ok: true, projectId: explicit, via: 'explicit' } : { ok: false, error: 'the calling pane belongs to no project' },
  }))
  // 366: the subagent guard's question (hook-toast.js `subagent`, PreToolUse on Agent|Task). The hook names the pane by its
  // PTY session id (HORMESIS_PANE_ID); the project's escape hatch is in settings.
  installSubagentGuardApi(app, (req, res, next) => requireAuth(req as Request, res, next), {
    pane: (id) => {
      const p = tabStore.listActiveAgentPanes().find((r) => r.sessionId === id || r.paneId === id || r.formerSessionIds?.includes(id))
      return p ? { paneId: p.paneId, sessionId: p.sessionId, projectId: p.domainId, title: p.displayName || p.title || p.tabTitle } : null
    },
    allowed: (projectId) => getSubagentsAllowedSync(projectId),
  })
  installHookInboxApi(app, (req, res, next) => requireAuth(req as Request, res, next), { poll: (paneId, info, reply) => ptyManager.inboxPoll(paneId, info, reply), turnStart: (paneId, caller, prompt) => ptyManager.noteTurnStart(paneId, caller, prompt) })
  installFreshStartApi(app, (req, res, next) => requireAuth(req as Request, res, next), (paneId, caller) => ptyManager.hookProvesPanesClaude(paneId, caller))
  installLanesApi(app, (req, res, next) => requireAuth(req as Request, res, next), {
    service: lanes,
    callerPaneId: (req) => resolveAgentPane(req as Request)?.paneId ?? null,
    linkThread: (projectId, thread, laneId, callerPaneId) => { if (FEATURES.projectPulse) pulse().link(projectId, thread, { lane: laneId }, callerPaneId) },
  })
  // Project Pulse (lane 360): workspace.threads.*; the caller's pane is the identity, its project the board. Founder builds
  // only (FEATURES.projectPulse): while off the routes are not installed, and the MCP server hides the tools.
  if (FEATURES.projectPulse) installPulseApi(app, (req, res, next) => requireAuth(req as Request, res, next), {
    service: pulse,
    callerPaneId: (req) => resolveAgentPane(req as Request)?.paneId ?? null,
    project: (req, explicit) => { const r = resolveProjectForRequest(req as Request, explicit); return r.ok ? r.projectId : null },
  })
  /**
   * Role addressing (fleet continuity slice 1): "the reviewer" resolves to
   * whichever pane holds that role NOW. The roster is gathered FRESH on every
   * call — lanes for the cast they already name, the registry for the roles no
   * lane names, and the live pane list for who actually exists. A roster read
   * a second ago is a guess, and a guess here types someone's ruling into a
   * pane that stopped being the reviewer.
   */
  const rolesHost: RolesApiHost = {
    roster: (callerPaneId) => ({
      lanes: lanes().list(),
      claims: roles().list(),
      // Archived panes are holders too: their recorded session id resolves the
      // pane and queue-input wakes it before delivering. Leaving them out would
      // read an agent that is merely asleep as a vacancy.
      panes: [
        ...tabStore.listActiveAgentPanes().map((p) => ({ paneId: p.paneId, sessionId: p.sessionId, name: p.displayName })),
        ...(tabStore.listArchivedAgentPanes?.() ?? []).map((p) => ({ paneId: p.paneId, sessionId: p.sessionId, name: p.displayName, dormant: true })),
      ],
      callerPaneId,
    }),
    claim: (input) => roles().claim(input, (paneId) =>
      tabStore.listActiveAgentPanes().some((p) => p.paneId === paneId) ||
      (tabStore.listArchivedAgentPanes?.() ?? []).some((p) => p.paneId === paneId)),
    release: (role, paneId) => roles().release(role, paneId),
    callerPaneId: (req) => resolveAgentPane(req as Request)?.paneId ?? null,
    paneOf: (paneId) => {
      const p = tabStore.listActiveAgentPanes().find((x) => x.paneId === paneId)
        ?? (tabStore.listArchivedAgentPanes?.() ?? []).find((x) => x.paneId === paneId)
      return p ? { sessionId: p.sessionId, name: p.displayName, projectId: p.domainId } : null
    },
  }
  installRolesApi(app, (req, res, next) => requireAuth(req as Request, res, next), rolesHost)
  // Scratch GC (docs/PLAN-SCRATCH-GC.md): registerScratch + the report / confirm-delete.
  installScratchGcApi(app, (req, res, next) => requireAuth(req as Request, res, next), {
    service: scratchGc,
    registry: scratchRegistry,
    copyRoots: scratchCopyRootsLive,
    callerSessionId: (req) => callerSession(req as Request),
    // 311: the owning pane and agent, so the janitor can tell a closed or archived owner from a live one after a restart.
    callerPane: (req) => {
      const at = resolveAgentPane(req as Request)
      if (!at) return null
      const leaf = tabStore.findPaneById(at.paneId)?.leaf
      return { paneId: at.paneId, name: leaf?.agentIdentity?.name ?? leaf?.userTitle ?? leaf?.title ?? null }
    },
    // 311-r2 (VERDICT-311 F1): who may re-register a copy, and whether the caller made it.
    ownerActive: (reg) => {
      if (ptyManager.getSession(reg.ownerSessionId)) return true
      const p = reg.ownerPaneId ? tabStore.findPaneById(reg.ownerPaneId) : null
      return !!p && !p.leaf.archived
    },
    callerStartedAt: (req) => { const s = callerSession(req as Request); return s ? ptyManager.getSession(s)?.spawnedAt ?? null : null },
    pathBornAt: async (path) => { try { return (await stat(path)).birthtimeMs || null } catch { return null } },
  })
  // The supported lane copy (BRIEF-janitor.md item 1): src + configs, node_modules from the shared
  // toolchain store, registered to the calling pane and lane so the janitor can reap it.
  installLaneCopyApi(app, (req, res, next) => requireAuth(req as Request, res, next), {
    copy: (input) => laneCopy(input),
    projectId: (req, base) => bestProjectForCwd(base)?.id ?? (() => {
      const session = callerSession(req as unknown as Request)
      const pane = session ? tabStore.findPaneBySessionId(session) : null
      return pane ? tabStore.getTabDomainId(pane.tabId) ?? null : null
    })(),
    callerSessionId: (req) => callerSession(req as Request),
    callerPaneId: (req) => resolveAgentPane(req as Request)?.paneId ?? null,
  })
  // 435 S3: the worker trees and what the sweep would do with each (read-only; no delete route).
  installWorkerTreesApi(app, (req, res, next) => requireAuth(req as Request, res, next))
  // 451: the heavy slot (workspace.heavy.*). The owner of a ticket is the calling pane; whether the human asked for
  // the work is read from that pane's own keys (Q4), never from the request.
  setHeavyCaller((sessionId) => {
    const p = sessionId ? tabStore.listActiveAgentPanes().find((r) => r.sessionId === sessionId) : undefined
    const paneId = p?.paneId ?? (sessionId ? tabStore.findLeafBySession(sessionId)?.paneId ?? null : null)
    const title = p ? p.displayName || p.title || p.tabTitle || null : null
    return {
      owner: { role: paneId ? `pane:${paneId}` : sessionId ? `session:${sessionId}` : 'api', paneId, title },
      founder: !!sessionId && founderAsked(ptyManager.humanKeyAt(sessionId), Date.now()),
      paneId,
    }
  })
  // 524: a sender takes back a message still waiting in a pane's inbox (workspace.agents.inbox withdraw).
  installInboxWithdrawApi(app, (req, res, next) => requireAuth(req as Request, res, next), {
    caller: (req) => secretsCaller(req),
    interaction: (id) => interactions().get(id),
    pane: (anyId) => { const p = tabStore.findPaneByAnyId(anyId); return p ? { paneId: p.leaf.id, sessionId: p.leaf.sessionId } : null },
    withdraw: (sessionId, interactionId) => ptyManager.withdrawInboxItem(sessionId, { interactionId }, 'sender'),
    record: (interactionId, reason) => interactions().withdraw(interactionId, 'sender', reason),
  })
  // Q2 (358) r2: workspace.agents.priority, the level of an existing agent (slot-priority-request.ts).
  installSlotPriorityApi(app, (req, res, next) => requireAuth(req as Request, res, next))
  installHeavyApi(app, (req, res, next) => requireAuth(req as Request, res, next), {
    broker: heavySlots,
    caller: (req) => callerSession(req as Request),
    resolve: heavyCaller,
    // 528: the caller pane's folder is where its run writes (bound to the ticket at acquire); its drive's free space
    // counts when it is not the app's own disk. The broker asks this before every grant (528 r1).
    destinationOf: (sessionId) => tabStore.findPaneBySessionId(sessionId)?.leaf.cwd ?? null,
    destinationProblem: (cwd) => heavyDestinationProblem(cwd, { internal: electronApp.getPath('userData'), floorBytes: HEAVY_FLOORS.freeDisk }),
    // 640: why each live agent slot is held.
    agentSlots: () => tabStore.agentSlotHolds(),
  })


  // ── Health ─────────────────────────────────────────────────────────
  app.get('/health', (_req: Request, res: Response) => {
    res.json({ ok: true, version: '0.1.0' })
  })

  // ── Background agents — queue input into a pane's PTY ─────────────
  // External orchestrators call this to send a queued message to a
  // claude pane (typically one hosting a long-running background agent).
  // typeSubmit (NOT write(prompt + '\n')): Claude's paste detection
  // treats a glued newline as pasted content, leaving the brief sitting
  // unsubmitted in the composer. The split write + delayed discrete \r
  // registers as a real Enter.
  // Delivery is GATED (#91): against a claude/codex pane whose agent hasn't
  // provably booted (deferred autoCommand, slow spawn, failed start), the text
  // is parked and typed only once the agent is ready — never into the bare
  // shell, where a brief would execute/mangle. The response is held until
  // delivery (usually instant; a booting pane a few seconds) and reports a 504
  // if the agent never comes up, so the caller knows the input was dropped.
  // The response reports how far delivery got (WS-023): `typed` (the body went
  // into the pty), `submitted` (so did the Enter) and, for a Claude pane,
  // `confirmed` — the brief appeared INTACT in the agent's transcript. A
  // transcript that recorded only a fragment answers 502 so the caller resends;
  // one that can't be checked is `confirmation: 'unconfirmed'`, never a claim.
  app.post('/api/agents/queue-input', requireAuth, async (req: Request, res: Response) => {
    const body = req.body as { sessionId?: string; paneId?: string; claudeSessionId?: string; role?: string; prompt?: string; interactionKind?: 'message' | 'delegation' | 'review' | 'reply'; noReply?: boolean; replyTo?: string; /** 414: the task this brief continues (a retry, a follow-up on the same work). */ continuesTask?: string; /** 414: the task this brief takes the place of. */ replacesTask?: string; /** Verified founder relay: complete sentences the human typed in the CALLER's pane, checked by Workspace (human-prompts.ts). */ founderQuote?: string }
    /**
     * `role` in place of `sessionId` (fleet continuity slice 1): "the
     * reviewer", "integrator of 180/fleet-continuity", "Release Integrator".
     * Resolved HERE, at send time, against the live roster — a session id a
     * caller wrote down minutes ago may belong to a pane that has since
     * rotated, been suspended or died, and typing into it is indistinguishable
     * from delivery. A role that resolves to nobody answers 409 with the last
     * holder and its handoff pointer; it is never parked, because a parked
     * message addressed to a pane that no longer exists is how ten finished
     * patches queued behind a role that did not exist.
     */
    let addressedRole: string | undefined
    let resolvedPaneId: string | undefined // 239: the pane an id resolved to, for the no-terminal answer
    if (typeof body.role === 'string' && body.role.trim()) {
      if (body.sessionId) return void res.status(400).json({ error: 'pass role OR sessionId, not both' })
      // The route probes transpile this slice with STUB bindings (see the
      // `inboxItems` note below). A stub without the roster must answer "I
      // cannot resolve a role", never throw: an exception here would take out
      // ordinary sessionId delivery, which is the one path that must not break.
      if (typeof resolveForSend !== 'function' || typeof rolesHost === 'undefined') {
        return void res.status(503).json({ error: 'role addressing is unavailable in this process; pass sessionId' })
      }
      let resolved: ReturnType<typeof resolveForSend>
      try {
        resolved = resolveForSend(rolesHost, req, body.role)
      } catch (err) {
        return void res.status(503).json({ error: `roster unreadable: ${err instanceof Error ? err.message : String(err)}` })
      }
      if (!resolved.ok) return void res.status(vacancyStatus(resolved)).json(resolved)
      body.sessionId = resolved.sessionId
      addressedRole = resolved.role
    }
    // 222: any id of the pane addresses it — its PTY session id, its paneId, or its
    // Claude/Codex conversation id — resolved to the LIVE PTY here, at send time.
    // Q2 (358): a message may carry the level the pane it wakes waits at for a slot; checked before anything is woken.
    const slotAsk = typeof slotPriorityRequest === 'function' ? slotPriorityRequest(body as { priority?: unknown; priorityReason?: unknown }, (name: string) => req.header(name)) : { ok: true as const, priority: null }
    if (!slotAsk.ok) return void res.status(slotAsk.status).json({ error: slotAsk.error, code: slotAsk.code })
    const anyId = [body.sessionId, body.paneId, body.claudeSessionId].find((v): v is string => typeof v === 'string' && v.trim() !== '')
    if (anyId && !addressedRole && typeof resolveAgentTarget === 'function') {
      const target = resolveAgentTarget(anyId, targetPanes())
      if (target) { body.sessionId = target.sessionId; resolvedPaneId = target.paneId }
      // r2 F2 (MCP ids arrive as sessionId): 404 unless a live PTY has it; 239: it names the id to use.
      else if (!body.sessionId || (typeof ptyManager.getSession === 'function' && !ptyManager.getSession(body.sessionId))) return void res.status(404).json({ error: unknownTargetError(anyId), code: 'unknown-target' })
    }
    if (!body.sessionId || typeof body.sessionId !== 'string') {
      return void res.status(400).json({ error: 'sessionId or role required' })
    }
    if (!body.prompt || typeof body.prompt !== 'string') {
      return void res.status(400).json({ error: 'prompt required' })
    }
    if (body.interactionKind && !['message', 'delegation', 'review', 'reply'].includes(body.interactionKind)) return void res.status(400).json({ error: 'Invalid interactionKind' })
    if (body.replyTo !== undefined && typeof body.replyTo !== 'string') return void res.status(400).json({ error: 'replyTo must be an interaction ID' })
    // An ARCHIVED target wakes first (fresh PTY, resume fired), so everything
    // below — endpoint identity, transcript receipt, typing — sees a live pane.
    try {
      const woke = tabStore.wakeArchivedSession?.(body.sessionId)
      if (woke) body.sessionId = woke
    } catch (err) {
      return void res.status(503).json({ error: err instanceof Error ? err.message : String(err), archived: true })
    }
    // 239 (QA-27): a resolved pane with no running terminal (restoring, or closed since the listing) is answered
    // here, before anything is recorded — never as the inbox's bare 500 "no PTY session".
    if (resolvedPaneId && typeof ptyManager.getSession === 'function' && !ptyManager.getSession(body.sessionId)) {
      return void res.status(503).json({ error: noTerminalError(resolvedPaneId, body.sessionId), code: 'no-terminal', paneId: resolvedPaneId, sessionId: body.sessionId, retry: true })
    }
    // 241: its agent has EXITED (the liveness sweep's verdict): say so at once, before anything is recorded or typed —
    // not a 60 s wait ending in "agent never became ready". Same answer if it exits while the brief waits (catch below).
    const exitedAnswer = (sessionId: string, reason?: string) => {
      const p = targetPanes().find(t => t.sessionId === sessionId)
      return { error: reason ?? ptyManager.getSession?.(sessionId)?.launchFailure ?? exitedAgentError(p?.displayName ?? p?.title ?? 'This pane'), code: 'agent-exited', paneId: p?.paneId ?? resolvedPaneId, sessionId, retry: false }
    }
    if (typeof ptyManager.agentExitedNow === 'function' && await ptyManager.agentExitedNow(body.sessionId)) return void res.status(409).json(exitedAnswer(body.sessionId))
    // Verified founder relay: the quote is checked against Workspace's own record of what the human typed in the
    // caller's pane BEFORE anything is recorded or sent; the caller is the pane its token proves. A quote that fails is
    // refused outright (422): the message is never sent as an ordinary, unverified one. A process without the check
    // refuses too. The ledger keeps the verified sentences, their time and an opaque reference: no other prompt text.
    let founderRelay: { quote: string; at: number; ref: string } | undefined
    let relaySender: string | undefined
    let paneTokenHeader: string | undefined
    // ALIGN r3: a public build verifies no relay (`founder-quote-off`): the quote is ignored, the message goes as an ordinary
    // one, and the answer says so (`founderQuote: 'ignored'`).
    let founderQuoteIgnored = false
    if (body.founderQuote !== undefined) {
      paneTokenHeader = req.header('x-hormesis-pane-token')
      const checked = typeof ptyManager.verifyFounderRelay === 'function' ? ptyManager.verifyFounderRelay({ token: paneTokenHeader, claimed: callerSession(req) }, body.sessionId, body.founderQuote) : { ok: false as const, code: 'founder-quote-unavailable', error: 'founderQuote cannot be verified in this process. Nothing was sent.' }
      if (!checked.ok && checked.code === 'founder-quote-off') founderQuoteIgnored = true
      else if (!checked.ok) return void res.status(422).json({ error: checked.error, code: checked.code, founderQuote: 'refused', sent: false })
      else {
        founderRelay = { quote: checked.relay.quote, at: checked.relay.at, ref: checked.relay.ref }
        relaySender = checked.sender
      }
    }
    // 308: the answer if a hold reaches a caller as an error. 571: a held pane's message parks in its inbox instead (202,
    // `queued for a slot`) and goes when the pane starts, so this is only for a port that still throws it.
    const queuedAnswer = (sessionId: string) => {
      const p = targetPanes().find(t => t.sessionId === sessionId)
      const hold = typeof ptyManager.budgetHold === 'function' ? ptyManager.budgetHold(sessionId) : null
      const name = p?.displayName ?? p?.title ?? 'This pane'
      return { error: `${name} is queued: ${budgetQueuedText(hold)}. It starts by itself when a slot frees; nothing was typed. Send it again once it has started.`,
        code: 'agent-queued', queued: true, paneId: p?.paneId ?? resolvedPaneId, sessionId, retry: true, ...(hold ? { budget: { live: hold.live, budget: hold.budget } } : {}) }
    }
    // 451 r4 (PM ruling 2): a pane held only by the MEMORY gate is woken by this message (it carries something); only
    // the configured live-agent budget may still hold it, with the 308 answer below.
    if (typeof ptyManager.budgetHold === 'function' && ptyManager.budgetHold(body.sessionId)?.memory) ptyManager.exemptFromMemoryGate?.(body.sessionId)
    const panes = tabStore.listActiveAgentPanes()
    // The ledger records the ROLE alongside the session, so the interaction map
    // reads "the reviewer answered the owner" and still means something after
    // both panes are gone. Two dead session ids mean nothing to anybody.
    //
    // Best-effort, and deliberately so: this runs on EVERY queue-input,
    // including plain sessionId ones. A registry that cannot be read costs the
    // ledger one label; it must never cost the message its delivery.
    const roleOfPane = (paneId: string | undefined): string | undefined => {
      if (!paneId || typeof roles !== 'function') return undefined
      try { return roles().list().find((c) => c.paneId === paneId)?.label } catch { return undefined }
    }
    const endpoint = (sessionId: string, role?: string) => {
      const p = panes.find(p => p.sessionId === sessionId)
      return { sessionId, paneId: p?.paneId, tabId: p?.tabId, projectId: p?.domainId, title: p?.title ?? p?.tabTitle ?? 'Unidentified caller', cwd: p?.cwd, role: role ?? roleOfPane(p?.paneId) }
    }
    const targetPane = panes.find(p => p.sessionId === body.sessionId)
    let interactionId: string | undefined
    let delivered = false
    try {
      const item = await interactions().begin({ source: endpoint(relaySender ?? callerSession(req) ?? 'external'), target: endpoint(body.sessionId, addressedRole), text: body.prompt, kind: body.replyTo ? 'reply' : body.interactionKind ?? 'message', replyTo: body.replyTo, ...(body.noReply === true && typeof noReplyGranted === 'function' && noReplyGranted(req.header(NO_REPLY_HEADER)) ? { noReply: true as const } : {}), ...(typeof body.continuesTask === 'string' ? { taskId: body.continuesTask } : {}), ...(typeof body.replacesTask === 'string' ? { replaces: body.replacesTask } : {}), ...(founderRelay ? { founderRelay } : {}) })
      interactionId = item.id
      // 213 B: the assignee telling its SENDER "DELIVERED …" / "DONE …" closes that sender's hand-offs to it.
      // Best-effort like `roles` above: a close that cannot be recorded never costs the message its delivery.
      if (typeof delegationCloses === 'function') void delegationCloses()?.assigneeSaid({ from: item.source, to: item.target, text: body.prompt, via: 'message' })
      // Track 9: a pane Workspace spawned gets its role guide with its first brief; the ledger above keeps the brief as sent.
      if (typeof firstBriefs !== 'undefined') body.prompt = firstBriefs.take(body.sessionId, body.prompt)?.prompt ?? body.prompt
      // 414: the brief ends with its task id and the closing line that names it; the ledger above keeps the brief as sent.
      if (item.taskId && typeof withTaskLine === 'function') body.prompt = withTaskLine(body.prompt, item.taskId)
      // Both providers have a receipt: Claude's transcript, Codex's rollout.
      // One resolver, so a provider cannot be silently left without one again.
      const receipt = () => {
        // A waiting message can cross an account/provider replacement (501).
        // Resolve by stable pane identity immediately before delivery.
        const currentPanes = tabStore.listActiveAgentPanes()
        const current = currentPanes.find(p => targetPane?.paneId ? p.paneId === targetPane.paneId : p.sessionId === body.sessionId)
        return transcriptTargetForPane(current, current || !targetPane ? ptyManager.getAssignedClaudeSessionId(current?.sessionId ?? body.sessionId!) : null, (id) => currentPanes.some(p => p.paneId !== current?.paneId && p.claudeSessionId === id))
      }
      // WS-027 r7: the pane's inbox types this only into an UNTOUCHED composer.
      // A touched one parks it until the human clicks "Deliver now" or the agent
      // takes it at a hook boundary. The transcript receipt is anchored right
      // before the bytes go out (beforeDeliver), however long it waited.
      let watch: Awaited<ReturnType<typeof watchAgentTranscript>> | null = null
      let parked = false
      let recorded = false
      const handle = ptyManager.queueInput(body.sessionId, body.prompt, {
        interactionId: item.id,
        source: hookSender(panes.find(p => p.sessionId === callerSession(req))),
        from: { sessionId: relaySender ?? callerSession(req), kind: body.replyTo ? 'reply' : body.interactionKind, ...(founderRelay ? { founderQuote: body.founderQuote, founderToken: paneTokenHeader } : {}) },
        // Q2 (358) r2: the level the wake this message causes waits at, bound to this message once the inbox accepts it.
        ...(slotAsk.priority ? { slotPriority: slotAsk.priority } : {}),
        onHandover: () => { if (typeof autoReplies === 'function') autoReplies()?.handed(item, Date.now()) },
        beforeDeliver: async () => {
          const target = receipt()
          watch = target ? await watchAgentTranscript(target).catch(() => null) : null
          if (typeof autoReplies === 'function') autoReplies()?.handed(item, Date.now())
        },
        onUndeliverable: async (reason: string) => {
          if (!parked || recorded) return // the synchronous path reports its own failure
          recorded = true
          await interactions().finish(item.id, 'failed', `${reason} — not delivered`).catch(() => {})
          // 282: the sender's to resend or drop, never a founder toast.
          void tellSender({ event: 'message-not-delivered', senderSessionId: item.source.sessionId, text: `Your waiting message to ${item.target.title} was not delivered (${reason}). Resend it if it is still needed.` })
        },
      })
      const settle = async (result: Awaited<typeof handle.delivery>) => {
        if (typeof autoReplies === 'function' && (result.submitted || result.method === 'hook')) autoReplies()?.replied(item.source, item.target)
        const w = watch as Awaited<ReturnType<typeof watchAgentTranscript>> | null
        const confirmation = result.submitted && w
          ? await w.confirm(sanitizePasteBody(body.prompt!.replace(/[\r\n]+$/, '')))
          : null
        const outcome = queueInputOutcome(item.id, result, confirmation)
        if (outcome.interaction !== 'pending' && !recorded) {
          recorded = true
          // The receipt (transcript | unconfirmed | unsupported | hook | …) is recorded so Workspace Health can see it later.
          // 524: a withdrawn message is settled too, by whoever withdrew it.
          try { if (outcome.interaction === 'withdrawn') await interactions().withdraw(item.id, (outcome.body.withdrawnBy ?? 'workspace') as 'sender' | 'human' | 'workspace'); else await interactions().finish(item.id, outcome.interaction, outcome.error, outcome.body.confirmation as 'transcript' | 'unconfirmed' | 'unsupported' | 'mismatch' | 'hook' | undefined) } catch { /* Pending receipt means uncertain delivery; never invite duplicate input. */ }
          if (typeof autoReplies === 'function') void autoReplies()?.retry()
        }
        // 414: a delivered brief that names the task it replaces closes it now, not at the next sweep.
        if (item.taskId && outcome.interaction === 'delivered') {
          // The turn this brief starts or lands in, for the close rules; then what it explicitly replaces closes now.
          const how = typeof deliveryOf === 'function' ? deliveryOf(result) : undefined
          try { if (how) await interactions().noteDelivery?.(item.id, how) } catch { /* the receipt stays without a delivery mode: no turn evidence, no guess */ }
          if (how?.atStop && typeof delegationCloses === 'function') delegationCloses()?.handedAtStop?.(item.id) // r2: the order of this handover among the pane's turn ends
          if (typeof delegationCloses === 'function') void delegationCloses()?.followUps()
        }
        // Lane 201: a receipt that lands after the window still settles the ledger.
        if (confirmation?.status === 'unconfirmed' && w) {
          const sent = sanitizePasteBody(body.prompt!.replace(/[\r\n]+$/, ''))
          void watchForLateReceipt(w, sent).then(async (ok) => {
            if (ok) { await interactions().upgradeConfirmation(item.id, 'transcript'); if (typeof autoReplies === 'function') void autoReplies()?.retry() } else void raiseBriefNotReceived({ sessionId: item.target.sessionId, text: sent, interactionId: item.id, senderSessionId: item.source.sessionId, why: confirmation.reason })
          }).catch(() => {})
        }
        return outcome
      }
      const decision = await handle.decided
      parked = decision.parked
      if (typeof autoReplies === 'function' && decision.parked) autoReplies()?.replied(item.source, item.target)
      if (decision.parked) {
        delivered = true
        void handle.delivery.then(settle, async (err: unknown) => {
          if (recorded) return
          recorded = true
          const msg = err instanceof Error ? err.message : String(err)
          // 524 (RC327 R1): false when its sender withdrew it: the store keeps the withdrawal, and no "not delivered" goes back.
          if (await interactions().finish(item.id, 'failed', msg).catch(() => true) !== false) void tellSender({ event: 'message-not-delivered', senderSessionId: item.source.sessionId, text: `Your waiting message to ${item.target.title} was not delivered (${msg}). Resend it if it is still needed.` })
        })
        parkedInteractions.set(item.id, { sessionId: body.sessionId, inboxItemId: handle.itemId })
        // r11: then(done, done), not finally() — finally() returns a promise that re-rejects with no handler
        // (a pane that closes or an app that quits → unhandled rejection). The failure itself is recorded below.
        const forget = () => { parkedInteractions.delete(item.id) }
        handle.delivery.then(forget, forget)
        return void res.status(202).json({ ...parkedResponse(item.id, handle.itemId, decision, inboxItems(body.sessionId).find(i => i.id === handle.itemId), { kind: targetPane?.kind, paneId: resolvedPaneId ?? targetPane?.paneId }, setupNeedFor(body.sessionId, targetPane)), ...(item.taskId ? { taskId: item.taskId } : {}), ...(founderQuoteIgnored ? { founderQuote: 'ignored', founderQuoteNote: 'Verified relays are off in this build: the message went as an ordinary one and carries no go from the user.' } : {}) })
      }
      const outcome = await settle(await handle.delivery)
      delivered = true
      res.status(outcome.httpStatus).json({ ...outcome.body, ...(item.taskId ? { taskId: item.taskId } : {}), ...(founderQuoteIgnored ? { founderQuote: 'ignored', founderQuoteNote: 'Verified relays are off in this build: the message went as an ordinary one and carries no go from the user.' } : {}) })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (interactionId && !delivered) await interactions().finish(interactionId, 'failed', msg).catch(() => {})
      if (!delivered && typeof firstBriefs !== 'undefined') firstBriefs.untake(body.sessionId, body.prompt) // the next brief still owes the guide
      if (!res.writableEnded) {
        if (typeof AgentExitedError !== 'undefined' && err instanceof AgentExitedError) return void res.status(409).json(exitedAnswer(body.sessionId, msg === 'agent exited before ready' ? msg : undefined))
        if (typeof AgentQueuedError !== 'undefined' && err instanceof AgentQueuedError) return void res.status(503).json(queuedAnswer(body.sessionId))
        // 415: the wait ended on a setup screen: the answer says which, so the sender does not read "never became ready".
        const need = err instanceof AgentNotReadyError ? setupNeedFor(body.sessionId, targetPane) : null
        res.status(err instanceof AgentNotReadyError ? 504 : 500).json({ error: msg, ...(need ? { code: 'needs-human', needsHuman: true, ...need } : {}) })
      } else {
        // Caller is gone (disconnected during the bounded wait). 282: it is still the sender's to know, never the
        // founder's: its pane hears it at its next prompt (or nobody, logged, when the pane is gone too).
        void tellSender({ event: 'message-not-delivered', senderSessionId: callerSession(req), text: `Your message to session ${body.sessionId.slice(0, 8)} was not delivered (${msg}). Resend it if it is still needed.` })
      }
    }
  })

  /** WS-027 r8 #3: pending interactions still parked at a pane (this process only; a
   *  restart rejects the parked queue, so nothing here outlives it). */
  // r9: declared here, after the route, on purpose — the route probes transpile the slice queue-input…interactions
  // with stub bindings; a stub without the inbox reader means "no facts", never a 500.
  const inboxItems = (sessionId: string) => (typeof ptyManager.getInboxItems === 'function' ? ptyManager.getInboxItems(sessionId) : [])
  const parkedInteractions = new Map<string, { sessionId: string; inboxItemId: string }>()
  /** 222: every agent pane an id can address, live first (a stub tab-store may lack the archived list). */
  function targetPanes(): TargetPane[] {
    return [...tabStore.listActiveAgentPanes(), ...(tabStore.listArchivedAgentPanes?.() ?? [])]
  }
  /** 415: the setup screen this live pane sits on (Claude's folder trust, a sign-in), for every answer its spawner
   *  reads. Null when there is none, and in a process without the dialog watch. */
  function setupNeedFor(sessionId: string, pane?: { cwd?: string | null; kind?: string | null }) {
    if (typeof setupNeedOf !== 'function' || typeof ptyManager.agentDialog !== 'function') return null
    try { return setupNeedOf(ptyManager.agentDialog(sessionId), pane ?? {}) } catch { return null }
  }
  const withParked = (list: AgentInteraction[]): AgentInteraction[] => list.map(x => {
    if (x.status !== 'pending') return x
    const at = parkedInteractions.get(x.id)
    const item = at ? inboxItems(at.sessionId).find(i => i.id === at.inboxItemId) : undefined
    if (!item) return x
    const parked: InteractionParked = { inboxItemId: item.id, queuePosition: item.queuePosition, parkedSince: item.parkedSince, redeliverAt: item.redeliverAt, draft: item.draft, kept: item.kept, reason: item.reason }
    return { ...x, parked }
  })
  if (typeof registerParkedInteractionReader === 'function') registerParkedInteractionReader(withParked)
  app.get('/api/agents/interactions', requireAuth, async (req, res) => {
    try {
      const id = typeof req.query.id === 'string' ? req.query.id : undefined
      if (id) { const item = await interactions().get(id); return void res.json({ interactions: withParked(item ? [item] : []) }) }
      const rows = await interactions().list({ limit: Number(req.query.limit) || 200, before: typeof req.query.before === 'string' ? req.query.before : undefined,
        taskId: typeof req.query.taskId === 'string' ? req.query.taskId : undefined, target: typeof req.query.target === 'string' ? req.query.target : undefined,
        status: ['pending', 'delivered', 'failed', 'uncertain', 'withdrawn'].includes(String(req.query.status)) ? req.query.status as AgentInteraction['status'] : undefined, archived: req.query.archived === '1' })
      res.json({ interactions: withParked(rows), nextCursor: rows[0]?.id })
    } catch (e) { res.status(500).json({ error: String(e) }) }
  })
  app.get('/api/agents/interaction-notices', requireAuth, async (req, res) => {
    try { res.json({ notices: await interactions().notices({ after: typeof req.query.after === 'string' ? req.query.after : undefined, limit: Number(req.query.limit) || 200 }), stats: await interactions().stats() }) }
    catch (e) { res.status(500).json({ error: String(e) }) }
  })
  // 213 B: the SENDER marks its own delegation/review done (the human does it over IPC).
  app.post('/api/agents/interactions/:id/done', requireAuth, async (req: Request, res: Response) => {
    const caller = callerSession(req)
    if (!caller) return void res.status(403).json({ error: 'only the sending agent pane can mark its hand-off done' })
    const host = delegationCloses()
    if (!host) return void res.status(503).json({ error: 'not ready' })
    try {
      const r = await host.markDone(String(req.params.id), { sessionId: caller })
      res.status(r.ok ? 200 : 409).json(r)
    } catch (e) { res.status(500).json({ error: String(e) }) }
  })

  // WS-027 r8 #3: a pane's parked queue, for the sender who was told "parked" —
  // position, when it was parked, when the idle countdown types it, and why it waits.
  app.get('/api/agents/inbox', requireAuth, (req: Request, res: Response) => {
    const asked = typeof req.query.sessionId === 'string' ? req.query.sessionId.trim() : typeof req.query.paneId === 'string' ? req.query.paneId.trim() : ''
    if (!asked) return void res.status(400).json({ error: 'paneId or sessionId (from agents.list) required' })
    // 318: any id the pane ever had; the parked queue lives on its CURRENT PTY.
    const pane = tabStore.findPaneByAnyId(asked)
    if (!pane) return void res.status(404).json({ error: `no workspace pane with id ${asked}` })
    const sessionId = pane.leaf.sessionId
    // 582: the pane's OWN agent (by its pane token) is handed its waiting messages whole, and they count as delivered.
    if (answerOwnInboxRead(res, { paneId: pane.leaf.id, sessionId }, { caller: () => secretsCaller(req), remaining: (s) => inboxItems(s).length,
      read: (s) => typeof ptyManager.readOwnInbox === 'function' ? ptyManager.readOwnInbox(s) : null })) return
    const items = inboxItems(sessionId).map(i => ({ ...i, text: i.text.length > 400 ? `${i.text.slice(0, 400)}…` : i.text }))
    const head = items[0]
    const delivery = head ? parkedDelivery({ kind: pane.leaf.paneKind, paneId: pane.leaf.id }, head) : null
    res.json({
      sessionId, count: items.length, items,
      status: !head ? 'empty' : head.draft ? 'draft' : head.kept ? 'kept' : head.redeliverAt !== undefined ? 'countdown' : 'waiting',
      // 366: the same promise as the parked answer — it WILL be delivered, and on which events.
      ...(delivery ? { willDeliver: true, deliverOn: delivery.deliverOn, note: `${delivery.text} Do not resend.` } : { note: 'Nothing is waiting at this pane.' }),
    })
  })

  // ── Agent graphs ───────────────────────────────────────────────────
  // Same engine as the MCP tools — one implementation, two doors. This one
  // exists so a script, CI job or another machine can drive a run, not only an
  // agent over MCP. Nodes are CLI panes on the human's subscription, so a run
  // is fire-and-observe: `run` returns a runId immediately and `status` is how
  // you watch it.
  function graphRootFrom(body: { cwd?: string; projectId?: string }): string | null {
    if (body.cwd) return body.cwd
    if (!body.projectId) return null
    const row = getDb()
      .select({ projectPath: domains.projectPath })
      .from(domains)
      .where(eq(domains.id, body.projectId))
      .get()
    return row?.projectPath ?? null
  }

  // An agent's way to BUILD a graph. It hands over the object; this validates
  // it with the same parser the runner uses and writes .hormesis/graphs/<id>.json
  // only if it is clean — so a graph on disk is always a graph that can run.
  // Refuses to overwrite unless asked: a lead agent regenerating a graph should
  // not silently clobber one a human edited.
  // An agent's way to BUILD a graph — see createGraph for the guarantees.
  app.post('/api/agent-approvals', requireAuth, async (req: Request, res: Response) => {
    try {
      if (req.body.agent !== undefined) await setAgentApproval(req.body.agent, req.body.mode)
      res.json({ claude: getAgentApprovalSync('claude'), codex: getAgentApprovalSync('codex') })
    } catch (err) { res.status(400).json({ error: String(err) }) }
  })
  app.post('/api/memory', requireAuth, async (req: Request, res: Response) => {
    let result: unknown
    // 434a2: an acknowledge right after Workspace delivered the update (hook or transcript receipt) finds it delivered.
    await settleBeforeAcknowledge(req.body)
    // 509 item 9: a context inbox full of OPEN updates is a retry (503 + code), never a plain refusal.
    try { result = await memoryRequest(req.body); res.json(result) } catch (err) { return void res.status((err as { retry?: boolean })?.retry ? 503 : 400).json({ error: String(err), ...((err as { retry?: boolean })?.retry ? { code: 'context-full', retry: true } : {}) }) }
    // 434: an update an agent publishes to a pane is delivered to it like a message: through queueInput's own route, as
    // the publisher (its auth and caller identity), so it is recorded, parked and receipted like any message. The answer
    // above is not held for it. Workspace's own producers call memoryRequest directly and never come through here.
    if ((req.body as { action?: string } | undefined)?.action === 'publishUpdate' && result && typeof result === 'object') {
      const caller = callerSession(req)
      if (typeof autoReplyMemory === 'function') autoReplyMemory(caller, result as ContextUpdate)
      const send = async (input: { paneId: string; prompt: string }) => {
        const r = await fetch(`http://127.0.0.1:${PORT}/api/agents/queue-input`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: req.header('authorization') ?? '', ...(caller ? { 'x-hormesis-source-pane': caller } : {}), [NO_REPLY_HEADER]: noReplyGrant() },
          body: JSON.stringify({ paneId: input.paneId, prompt: input.prompt, interactionKind: 'message', noReply: true }),
        })
        const body = await r.json().catch(() => ({})) as { interactionId?: string; error?: string }
        if (!r.ok && r.status !== 202 && !body.interactionId) throw new Error(body.error ?? `queue-input answered ${r.status}`)
        return { interactionId: body.interactionId }
      }
      void deliverPublishedUpdate(result as ContextUpdate, caller, send)
    }
  })

  app.get('/api/graph/templates', requireAuth, async (_req: Request, res: Response) => {
    if (!FEATURES.agentGraphs) return void res.status(501).json({ error: 'agent graphs are disabled' })
    const { GRAPH_TEMPLATES, graphFromTemplate } = await import('../../shared/graph-templates')
    return void res.json({ templates: GRAPH_TEMPLATES.map(t => ({ id: t.id, name: t.name, description: t.description, graph: graphFromTemplate(t.id) })) })
  })

  app.post('/api/graph/create', requireAuth, async (req: Request, res: Response) => {
    if (!FEATURES.agentGraphs) return void res.status(501).json({ error: 'agent graphs are disabled' })
    const body = (req.body ?? {}) as {
      id?: string
      graph?: unknown
      overwrite?: boolean
      cwd?: string
      projectId?: string
    }
    const root = graphRootFrom(body)
    if (!root) return void res.status(400).json({ error: 'cwd or projectId required' })
    const { createGraph } = await import('./agent-graph/library')
    const r = createGraph(root, String(body.id ?? ''), body.graph, { overwrite: body.overwrite === true })
    if (!r.ok) return void res.status(r.conflict ? 409 : 400).json(r)
    res.json({ ok: true, id: body.id, path: r.path })
  })

  app.post('/api/graph/validate', requireAuth, (req: Request, res: Response) => {
    if (!FEATURES.agentGraphs) return void res.status(501).json({ error: 'agent graphs are disabled' })
    const body = (req.body ?? {}) as { graph?: string; cwd?: string; projectId?: string }
    const root = graphRootFrom(body)
    if (!root || !body.graph) return void res.status(400).json({ error: 'graph and cwd|projectId required' })
    res.json(graphValidate(root, body.graph))
  })

  app.post('/api/graph/run', requireAuth, async (req: Request, res: Response) => {
    if (!FEATURES.agentGraphs) return void res.status(501).json({ error: 'agent graphs are disabled' })
    const body = (req.body ?? {}) as {
      graph?: string
      cwd?: string
      projectId?: string
      params?: Record<string, string>
      parentRunId?: string
      parentNodeId?: string
      requestKey?: string
      /** Claude account (id or label) for this run's nodes (S4). */
      account?: string
    }
    const root = graphRootFrom(body)
    if (!root || !body.graph) return void res.status(400).json({ error: 'graph and cwd|projectId required' })
    const caller = callerSession(req)
    const callerPane = caller ? tabStore.listActiveAgentPanes().find((p) => p.sessionId === caller) : undefined
    let account: string | undefined
    if (body.account !== undefined && body.account !== null && body.account !== '') {
      const profile = typeof body.account === 'string' ? accountStore().resolve(body.account) : null
      if (!profile) return void res.status(400).json({ errors: [`unknown account "${String(body.account)}" (see workspace.accounts.list)`] })
      const problem = signInProblem(profile)
      if (problem) return void res.status(400).json({ errors: [problem] })
      account = profile.id
    }
    const result = await graphStartRun({
      root,
      graph: body.graph,
      domainId: body.projectId ?? null,
      params: body.params, parentRunId: body.parentRunId, parentNodeId: body.parentNodeId, requestKey: body.requestKey,
      account, callerAccountId: caller ? tabStore.findPaneBySessionId(caller)?.leaf.accountProfileId ?? null : null,
      launchedBy: caller ? { sessionId: caller, paneId: callerPane?.paneId, tabId: callerPane?.tabId, projectId: callerPane?.domainId ?? null, title: callerPane?.title ?? callerPane?.tabTitle } : undefined,
    })
    if (!result.runId) return void res.status(400).json({ errors: result.errors })
    res.json({ runId: result.runId })
  })

  // The project's graph LIBRARY: every .hormesis/graphs/*.json parsed, with
  // errors kept rather than dropped (a broken graph must be visible as broken)
  // and each one's schedule state. What the viewer lists and the Run button
  // starts from.
  app.get('/api/graph/list', requireAuth, async (req: Request, res: Response) => {
    if (!FEATURES.agentGraphs) return void res.status(501).json({ error: 'agent graphs are disabled' })
    const root = graphRootFrom({
      cwd: typeof req.query.cwd === 'string' ? req.query.cwd : undefined,
      projectId: typeof req.query.projectId === 'string' ? req.query.projectId : undefined,
    })
    if (!root) return void res.status(400).json({ error: 'cwd or projectId required' })
    const { listGraphs } = await import('./agent-graph/library')
    const { scheduleStatus } = await import('./agent-graph/scheduler')
    res.json({
      root,
      graphs: listGraphs(root).map((g) => ({ ...g, schedule: scheduleStatus(root, g.id) })),
    })
  })

  // Supervision delivery uses the caller's pending MCP tool response, never
  // queueInput. Owner identity is resolved from the actual calling PTY.
  app.post('/api/graph/supervision', requireAuth, async (req: Request, res: Response) => {
    if (!FEATURES.agentGraphs) return void res.status(501).json({ error: 'agent graphs are disabled' })
    const { supervisorDeliveryBlocked } = await import('./agent-graph/supervision/capabilities')
    if (supervisorDeliveryBlocked(req.body?.action)) return void res.status(501).json({ error: 'Supervisor delivery is disabled pending provider human-priority/resume support and independent acceptance. Events remain recorded; status/evidence are available.' })
    const { supervisorStore, supervisorOwner, validateSupervisorOwner, supervisorEvidence } = await import('./agent-graph/supervision/runtime')
    const caller = callerSession(req)
    const owner = supervisorOwner(caller ?? undefined)
    if (!owner) return void res.status(409).json({ error: 'Recorded live pane, PTY and provider conversation required; no ownership guessing' })
    const controller = new AbortController()
    res.on('close', () => { if (!res.writableEnded) controller.abort() })
    try {
      await restoreRunHistory()
      const store = supervisorStore(), body = req.body ?? {}
      let result: unknown
      switch (body.action) {
        case 'wait': result = store.response(owner, await store.wait(owner, controller.signal, () => validateSupervisorOwner(owner))); break
        case 'resume': store.register(owner, true); result = store.status(owner); break
        case 'pause': store.pause(owner); result = store.status(owner); break
        case 'acknowledgeAndWait':
        case 'acknowledge':
          if (typeof body.batchId !== 'string' || !Array.isArray(body.eventIds) || body.eventIds.length > 16 || !body.eventIds.every((id: unknown) => typeof id === 'string')) throw new Error('batchId and up to 16 eventIds required')
          store.acknowledge(owner, body.batchId, body.eventIds)
          result = body.action === 'acknowledgeAndWait' ? store.response(owner, await store.wait(owner, controller.signal, () => validateSupervisorOwner(owner))) : store.status(owner); break
        case 'evidence': result = supervisorEvidence(owner, String(body.eventId ?? '')); break
        case 'status': result = store.status(owner); break
        case 'question': {
          const { publishSupervisorQuestion } = await import('./agent-graph/runner')
          result = publishSupervisorQuestion(body, caller!); break
        }
        default: throw new Error('Unknown supervision action')
      }
      if (!res.destroyed) res.json(result)
    } catch (error) { if (!res.destroyed) res.status(409).json({ error: String(error) }) }
  })

  // F1 — what a run cost and whether it produced an approved result (agent-graph/run-ledger*.ts).
  app.get('/api/graph/runs/:id/ledger', requireAuth, async (req: Request, res: Response) => {
    if (!FEATURES.agentGraphs) return void res.status(501).json({ error: 'agent graphs are disabled' })
    const { computeLedgerForRun } = await import('./agent-graph/run-ledger-host')
    const { liveLedgerDeps } = await import('./agent-graph/run-ledger-live')
    const ledger = await computeLedgerForRun(String(req.params.id), liveLedgerDeps())
    if (!ledger) return void res.status(404).json({ error: 'no such run' })
    res.json(ledger)
  })

  // F1 — project measures: cost per approved result, time to approval, rework, needs-a-person trend.
  app.get('/api/measures', requireAuth, async (req: Request, res: Response) => {
    if (!FEATURES.agentGraphs) return void res.status(501).json({ error: 'agent graphs are disabled' })
    const root = typeof req.query.root === 'string' ? req.query.root : ''
    if (!root) return void res.status(400).json({ error: 'root (the project folder) is required' })
    const days = Math.min(Math.max(Number(req.query.days) || 28, 1), 366)
    const to = Date.now()
    const { measuresForProject } = await import('./agent-graph/run-ledger-host')
    const { liveLedgerDeps } = await import('./agent-graph/run-ledger-live')
    res.json(await measuresForProject(root, to - days * 86_400_000, to, liveLedgerDeps()))
  })

  // F1b — the org's measures: every active project's F1, summed from their run ledgers (P-V7).
  app.get('/api/measures/org', requireAuth, async (req: Request, res: Response) => {
    if (!FEATURES.agentGraphs) return void res.status(501).json({ error: 'agent graphs are disabled' })
    const days = Math.min(Math.max(Number(req.query.days) || 28, 1), 366)
    const to = Date.now()
    const projects = getDb().select().from(domains).where(eq(domains.isActive, true)).all()
      .flatMap((d) => (d.projectPath ? [{ domainId: d.id, name: d.name, root: d.projectPath }] : []))
    const { orgMeasures } = await import('./agent-graph/run-ledger-host')
    const { liveLedgerDeps } = await import('./agent-graph/run-ledger-live')
    res.json(await orgMeasures(projects, to - days * 86_400_000, to, liveLedgerDeps()))
  })

  app.get('/api/graph/status', requireAuth, async (req: Request, res: Response) => {
    if (!FEATURES.agentGraphs) return void res.status(501).json({ error: 'agent graphs are disabled' })
    const runId = typeof req.query.runId === 'string' ? req.query.runId : undefined
    await restoreRunHistory()
    const runs = graphStatus(runId)
    // "running" after a restart does not mean work is happening: say which nodes need resuming.
    if (runId && runs && typeof runs === 'object') {
      const { resumeNeeds } = await import('./agent-graph/runner')
      const { needs } = await resumeNeeds(runId)
      return res.json({ runs: { ...(runs as object), needsResume: needs } })
    }
    return res.json({ runs })
  })

  // Recover a run stopped after premature completions (WS-001). DRY RUN unless
  // `apply: true`: returns the plan and changes nothing. Never spawns, kills or
  // types into a pane, and never answers a permission prompt.
  app.post('/api/graph/recover', requireAuth, async (req: Request, res: Response) => {
    if (!FEATURES.agentGraphs) return void res.status(501).json({ error: 'agent graphs are disabled' })
    const body = (req.body ?? {}) as { runId?: string; apply?: boolean; resume?: boolean; verdicts?: unknown; rereview?: unknown }
    if (!body.runId) return void res.status(400).json({ error: 'runId required' })
    const verdicts: Record<string, string> = {}
    if (body.verdicts && typeof body.verdicts === 'object') {
      for (const [k, v] of Object.entries(body.verdicts as Record<string, unknown>)) if (typeof v === 'string') verdicts[k] = v
    }
    const { recoverRun } = await import('./agent-graph/runner')
    const rereview = Array.isArray(body.rereview) ? body.rereview.filter((n): n is string => typeof n === 'string') : undefined
    const result = await recoverRun(body.runId, { apply: body.apply === true, verdicts, rereview, resume: body.resume === false ? false : undefined })
    return void res.status(result.ok ? 200 : 409).json(result)
  })

  app.post('/api/graph/stop', requireAuth, async (req: Request, res: Response) => {
    if (!FEATURES.agentGraphs) return void res.status(501).json({ error: 'agent graphs are disabled' })
    const runId = (req.body as { runId?: string })?.runId
    if (!runId) return void res.status(400).json({ error: 'runId required' })
    const { stopRunResult } = await import('./agent-graph/runner')
    return void res.json(stopRunResult(runId))
  })

  app.post('/api/graph/associate', requireAuth, async (req: Request, res: Response) => {
    if (!FEATURES.agentGraphs) return res.status(501).json({ error: 'agent graphs are disabled' })
    const body = (req.body ?? {}) as { runId?: string; paneId?: string; apply?: boolean }
    if (!body.runId) return res.status(400).json({ error: 'runId required' })
    const { associateCoordinator } = await import('./agent-graph/runner')
    const result = await associateCoordinator(body.runId, { paneId: typeof body.paneId === 'string' ? body.paneId : undefined, apply: body.apply === true })
    return res.status(result.ok ? 200 : 409).json(result)
  })

  app.post('/api/graph/resume', requireAuth, async (req: Request, res: Response) => {
    if (!FEATURES.agentGraphs) return res.status(501).json({ error: 'agent graphs are disabled' })
    const body = (req.body ?? {}) as { runId?: string; apply?: boolean; nodes?: unknown }
    if (!body.runId) return res.status(400).json({ error: 'runId required' })
    const nodes = Array.isArray(body.nodes) && body.nodes.every(n => typeof n === 'string') ? body.nodes as string[] : undefined
    const { resumeRun } = await import('./agent-graph/runner')
    const result = await resumeRun(body.runId, { apply: body.apply === true, nodes })
    return res.status(result.ok ? 200 : 409).json(result)
  })

  app.post('/api/graph/decision', requireAuth, async (req: Request, res: Response) => {
    if (!FEATURES.agentGraphs) return void res.status(501).json({ error: 'agent graphs are disabled' })
    const body = (req.body ?? {}) as { runId?: string; decisionId?: string; summary?: string; source?: string; nodes?: unknown }
    if (!body.runId) return void res.status(400).json({ error: 'runId required' })
    const nodes = body.nodes === undefined || body.nodes === 'all' ? 'all' : Array.isArray(body.nodes) && body.nodes.every(n => typeof n === 'string') ? body.nodes as string[] : null
    if (!nodes) return void res.status(400).json({ error: 'nodes must be "all" or an array of node ids' })
    const { applyDecision } = await import('./agent-graph/runner')
    const result = await applyDecision(body.runId, { decisionId: String(body.decisionId ?? ''), summary: String(body.summary ?? ''), source: String(body.source ?? ''), nodes })
    return void res.status(result.ok ? 200 : 409).json(result)
  })

  // 310: one-shot cleanup of runs that are over but still hold live panes. Dry run unless dryRun === false.
  app.post('/api/graph/cleanup-stale', requireAuth, async (req: Request, res: Response) => {
    if (!FEATURES.agentGraphs) return void res.status(501).json({ error: 'agent graphs are disabled' })
    const { runStaleRunCleanup } = await import('./agent-graph/stale-run-cleanup')
    try {
      const body = (req.body ?? {}) as { dryRun?: unknown; force?: unknown }
      return void res.json(await runStaleRunCleanup({ dryRun: body.dryRun !== false, force: body.force === true, callerSessionId: callerSession(req) }))
    } catch (err) {
      return void res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  app.post('/api/graph/archive', requireAuth, async (req: Request, res: Response) => {
    if (!FEATURES.agentGraphs) return void res.status(501).json({ error: 'agent graphs are disabled' })
    const body = (req.body ?? {}) as { runId?: string; reason?: string }
    if (!body.runId) return void res.status(400).json({ error: 'runId required' })
    const { archiveRun } = await import('./agent-graph/runner')
    const result = archiveRun(body.runId, { reason: typeof body.reason === 'string' ? body.reason : undefined })
    return void res.status(result.ok ? 200 : 409).json(result)
  })

  // Take the user to one exact run (or graph) in the project's graph viewer.
  // Reuses the project's agent-graph pane when there is one — pointing it at
  // the run, not merely activating whatever it last showed — and creates one
  // otherwise. `navigationAt` makes a repeat request for the same run re-select
  // it even if the user navigated away inside the viewer.
  app.post('/api/graph/open', requireAuth, async (req: Request, res: Response) => {
    if (!FEATURES.agentGraphs) return void res.status(501).json({ error: 'agent graphs are disabled' })
    const body = (req.body ?? {}) as { runId?: string; graphId?: string; projectId?: string | null; focus?: boolean }
    if (!body.runId && !body.graphId) return void res.status(400).json({ error: 'runId or graphId required' })
    let domainId: string | null | undefined = body.projectId
    let root: string | undefined
    let graphId = body.graphId
    if (body.runId) {
      const { getRunStatus, listArchivedRuns } = await import('./agent-graph/runner')
      const run = getRunStatus(body.runId) as { runId: string; root: string; domainId?: string | null; graphId?: string } | null
      if (!run) {
        const archived = (await listArchivedRuns()).some((a) => a.runId === body.runId)
        return void res.status(404).json({ error: archived ? 'run is archived; its record is listed by workspace.graph.archived and is not shown in the viewer' : 'run not found' })
      }
      root = run.root
      graphId = run.graphId ?? `legacy:${run.runId}`
      if (domainId === undefined) domainId = run.domainId ?? undefined
    }
    if (domainId === undefined && root) {
      const row = getDb().select().from(domains).all().find((d) => d.projectPath === root)
      domainId = row?.id
    }
    if (domainId === undefined) domainId = resolveCallerContext(req).projectId
    if (!domainId) return void res.status(400).json({ error: 'could not resolve the project for this run; pass projectId' })
    const project = getDb().select().from(domains).where(eq(domains.id, domainId)).get()
    if (!project) return void res.status(404).json({ error: `project ${domainId} not found` })
    const viewState = { runId: body.runId ?? null, graphId: graphId ?? null, navigationAt: Date.now() }
    const worker = graphWorkerRequest(req)
    const existing = tabStore.findFirstViewPane(domainId, 'agent-graph')
    let tabId: string
    let paneId: string
    if (existing) {
      tabStore.updateViewState(existing.tabId, existing.paneId, viewState)
      if (!worker) tabStore.setActivePane(existing.tabId, existing.paneId)
      ;({ tabId, paneId } = existing)
    } else {
      const tab = tabStore.createViewPane({ activate: !worker, viewKind: 'agent-graph', domainId, title: 'Graphs', cwd: project.projectPath ?? undefined, initialState: viewState })
      tabId = tab.id
      paneId = tab.activePaneId
    }
    const focus = !worker && body.focus !== false
    if (focus) for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.WINDOW_REQUEST_NAVIGATE, { domainId, tabId })
    return void res.json({ ok: true, tabId, paneId, projectId: domainId, runId: body.runId ?? null, graphId: graphId ?? null, created: !existing, focusChanged: focus })
  })

  app.post('/api/graph/unarchive', requireAuth, async (req: Request, res: Response) => {
    if (!FEATURES.agentGraphs) return res.status(501).json({ error: 'agent graphs are disabled' })
    const runId = (req.body as { runId?: string })?.runId
    if (!runId) return res.status(400).json({ error: 'runId required' })
    const { unarchiveRun } = await import('./agent-graph/runner')
    const result = await unarchiveRun(runId)
    return res.status(result.ok ? 200 : 409).json(result)
  })

  app.get('/api/graph/archived', requireAuth, async (req: Request, res: Response) => {
    if (!FEATURES.agentGraphs) return void res.status(501).json({ error: 'agent graphs are disabled' })
    const { listArchivedRuns } = await import('./agent-graph/runner')
    const root = typeof req.query.root === 'string' ? req.query.root : undefined
    return void res.json({ runs: await listArchivedRuns(root) })
  })

  // ── Open a workspace overlay (agent-facing) ────────────────────────
  // The workspace is meant to be agent-operable, but until this existed an
  // agent could split panes, route previews and author UI — yet could not open
  // the one surface that lists its own siblings. Keyboard-only meant the human
  // was the only thing that could reach it.
  // 'close' dismisses whatever is open. Shipping open-without-close made this
  // a one-way door: an agent could raise the radar over the human's work and
  // nothing but a keystroke could take it back down.
  const OVERLAYS = ['agents', 'sessions', 'stats', 'settings', 'shortcuts', 'close'] as const
  app.post('/api/overlay', requireAuth, (req: Request, res: Response) => {
    const overlay = String((req.body as { overlay?: string })?.overlay ?? '')
    if (!(OVERLAYS as readonly string[]).includes(overlay)) {
      return void res.status(400).json({ error: `overlay must be one of: ${OVERLAYS.join(', ')}` })
    }
    const wins = BrowserWindow.getAllWindows()
    if (wins.length === 0) return void res.status(503).json({ error: 'no window open' })
    for (const win of wins) win.webContents.send(IPC.WINDOW_OPEN_OVERLAY, { overlay })
    res.json({ ok: true, overlay })
  })

  // ── Map camera (P-V1 / P-V2) ────────────────────────────────────────
  // `workspace.layout.frame`: an eased move of the Home map camera onto a project, group, agent or Needs-you card,
  // with an optional focus spotlight. Answered by the map itself (map-frame-broker.ts): 404 when the subject is not
  // on the map, 409 when the map is not showing or a group name needs its projectId.
  app.post('/api/layout/frame', requireAuth, async (req: Request, res: Response) => {
    const parsed = parseFrameRequest(req.body)
    if (!parsed.ok) return void res.status(400).json({ error: parsed.error })
    const result = await mapFrameBroker().request(parsed.request)
    if (!result.ok) return void res.status(result.status).json({ error: result.error, ...(result.candidates ? { candidates: result.candidates } : {}) })
    res.json(result)
  })

  // ── Interrupted by a restart (D38) ─────────────────────────────────
  // What the restart cut off and what Continue did. Continue is draft-safe:
  // it types only into an untouched composer; the rest are parked for the
  // human (the card shows them). Graph nodes go through graph.resume.
  app.get('/api/agents/interrupted', requireAuth, (_req: Request, res: Response) => {
    res.json(restartResume().report())
  })
  app.post('/api/agents/interrupted/continue', requireAuth, async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { paneIds?: unknown }
    const ids = body.paneIds === 'all' || body.paneIds === undefined ? undefined
      : Array.isArray(body.paneIds) && body.paneIds.every((p) => typeof p === 'string') ? (body.paneIds as string[]) : null
    if (ids === null) return void res.status(400).json({ error: "paneIds must be an array of pane ids or 'all'" })
    const results = await restartResume().continueAll('mcp', ids)
    res.json({ ok: results.every((r) => r.status !== 'refused'), results, remaining: restartResume().list().length })
  })

  // 222: one agent, found by title, name or any id — compact rows, never the fleet-sized roster.
  app.get('/api/agents/find', requireAuth, (req: Request, res: Response) => {
    const q = req.query as Record<string, unknown>
    const str = (v: unknown) => typeof v === 'string' && v.trim() ? v.trim() : undefined
    const query = { title: str(q.title), name: str(q.name), paneId: str(q.paneId), id: str(q.id), project: str(q.project) }
    if (!query.title && !query.name && !query.paneId && !query.id && !query.project) return void res.status(400).json({ error: 'pass title, name, paneId or id' })
    res.json(findAgents(targetPanes(), query, 10, typeof setupNeedFor === 'function' ? (p) => setupNeedFor(p.sessionId, p) : undefined))
  })

  // ── List open workspace agents (discovery for queue-input) ─────────
  // Returns every live Claude/Codex pane in the workspace with the PTY sessionId
  // that /api/agents/queue-input targets, plus project/cwd/title and last
  // activity — so one agent can find another already-open agent and write a
  // prompt to it. `isSelf` flags the calling pane (resolved from the
  // x-hormesis-source-pane header) so an agent doesn't prompt itself.
  // Each row also carries the status bar's `state`, the human/agent activity
  // stamps and a stable `role` (D3). Query filters `project`, `group`,
  // `state` (comma-separated), `query` and `compact=true` keep a fleet-sized
  // listing inside a tool result (D4) — see agent-list.ts.
  app.get('/api/agents/active', requireAuth, (req: Request, res: Response) => {
    const filters = parseAgentListQuery(req.query as Record<string, unknown>)
    if ('error' in filters) return void res.status(400).json({ error: filters.error })
    const db = getDb()
    const nameByDomain = new Map<string, string>()
    const resolveName = (domainId: string | null): string | null => {
      if (!domainId) return null
      if (nameByDomain.has(domainId)) return nameByDomain.get(domainId) ?? null
      const row = db
        .select({ name: domains.name })
        .from(domains)
        .where(eq(domains.id, domainId))
        .get()
      const name = row?.name ?? null
      if (name) nameByDomain.set(domainId, name)
      return name
    }
    try {
      res.json(buildAgentList({
        panes: tabStore.listActiveAgentPanes(),
        archived: tabStore.listArchivedAgentPanes?.() ?? [],
        activity: ptyManager.getAgentActivity(),
        sessionFacts: id => ptyManager.getSession(id),
        selfSession: callerSession(req),
        resolveProjectName: resolveName,
        // account-truth: the observed account when a reconcile has seen the pane, else its pin.
        accountFacts: (paneId, pinned) => accountFactsOf(paneId, pinned),
        accountLabel: (id) => { try { return accountStore().get(id)?.label ?? null } catch { return null } },
        // Whether each pane is a real target at all, not just what it is doing.
        liveness: (sessionId) => agentLivenessHost().livenessOf(sessionId),
        // 415: "blocked" on a trust or sign-in screen says so, with the folder.
        setupNeed: typeof setupNeedFor === 'function' ? (sessionId, p) => setupNeedFor(sessionId, p) : undefined,
        filters,
      }))
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  // Which providers can actually take work, and where a review should go.
  //
  // The founder's ask: reviews queued on Claude while 29 Codex panes sat idle,
  // and nothing re-enabled a provider once its quota window passed. Both
  // answers come from `provider-availability.ts`; the quota window expires by
  // the clock, so a provider comes back on its own with nobody saying so.
  // `?prefer=codex` asks for a provider and is told which one it actually got.
  app.get('/api/providers', requireAuth, async (req: Request, res: Response) => {
    try {
      const host = agentLivenessHost()
      const prefer = typeof req.query.prefer === 'string' ? req.query.prefer : undefined
      const providers = host.providerStatuses()
      const route = prefer === 'claude' || prefer === 'codex' ? host.route(prefer) : host.route()
      const antigravity = typeof FEATURES !== 'undefined' && FEATURES.antigravity ? await (await import('./antigravity-provider-status')).antigravityProviderStatus() : null
      res.json({ providers: antigravity ? [...providers, antigravity] : providers, route })
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  // ── Per-project resource ledger (R1a) ──────────────────────────────
  // Project → group → agent over a window: tokens per provider (fresh in,
  // cache read, out; Claude deduped by message.id, Codex from rollout totals),
  // agent working time, panes by state and terminals. Read from the providers'
  // transcripts on disk plus the live fleet; see resources/ledger.ts.
  app.get('/api/usage/report', requireAuth, async (req: Request, res: Response) => {
    try {
      const report = await usageReport(req.query as Record<string, unknown>)
      res.status('error' in report ? 400 : 200).json(report)
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  app.get('/api/resources/by-project', requireAuth, async (req: Request, res: Response) => {
    const kind = typeof req.query.window === 'string' && req.query.window.trim() ? req.query.window.trim() : 'today'
    if (kind !== 'today' && kind !== '7d' && kind !== 'since') return void res.status(400).json({ error: `unknown window '${kind}'; expected today, 7d or since` })
    const sinceAt = parseSinceParam(req.query.since)
    if (kind === 'since' && sinceAt === null) return void res.status(400).json({ error: "window 'since' needs since=<ISO timestamp or epoch ms>" })
    try {
      const ledger = await resourceLedger().byProject({ kind, sinceAt })
      if ('error' in ledger) return void res.status(400).json(ledger)
      res.json(ledger)
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  // ── What an agent pane said last (D5) ──────────────────────────────
  // The last assistant message of the pane's Claude/Codex transcript, its
  // timestamp and whether the turn ended — read from the transcript on disk
  // (bounded tail), so it works for suspended panes too. Keyed by the PTY
  // sessionId from /api/agents/active. See agent-last-message.ts.
  app.get('/api/agents/last-message', requireAuth, async (req: Request, res: Response) => {
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId.trim() : typeof req.query.paneId === 'string' ? req.query.paneId.trim() : ''
    if (!sessionId) return void res.status(400).json({ error: 'paneId or sessionId (from agents.list) required' })
    const found = tabStore.findPaneByAnyId(sessionId) // 318: any id the pane ever had
    if (!found) return void res.status(404).json({ error: `no workspace pane with id ${sessionId}` })
    const { leaf } = found
    if (leaf.paneKind !== 'claude' && leaf.paneKind !== 'codex' && leaf.paneKind !== 'antigravity') {
      return void res.status(400).json({ error: `pane ${sessionId} is a ${leaf.paneKind ?? 'shell'} pane, not a Claude/Codex agent` })
    }
    try {
      const result = await readAgentLastMessage(leaf, clampMaxChars(req.query.maxChars), { codexRuntime: () => ptyManager.codexRuntimeFacts?.(leaf.sessionId) })
      // 415: a pane that has said nothing because it sits on a setup screen says that here too.
      const live = tabStore.listActiveAgentPanes().find(p => p.paneId === leaf.id)
      const need = live && typeof setupNeedFor === 'function' ? setupNeedFor(live.sessionId, live) : null
      res.json({ sessionId, paneId: leaf.id, kind: leaf.paneKind, ...result, ...(need ?? {}) })
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  // ── Agent resumed: a tool ran in this pane (#100) ──────────────────
  // Claude's PostToolUse hook. Deliberately NOT part of /api/toast: it fires
  // on every tool call and must never surface anything to the human — its only
  // job is retiring a blocked latch that answering a prompt leaves behind
  // (Claude Code emits no hook when a permission prompt is answered; only
  // ending the turn does, which is why the latch used to hold for the whole
  // rest of the turn while the pane visibly streamed).
  app.post('/api/agent-tool-done', requireAuth, async (req: Request, res: Response) => {
    const { paneId, subagent, sessionId, claudePid, transcriptPath, toolKey } = (req.body ?? {}) as { paneId?: string; subagent?: boolean; sessionId?: unknown; claudePid?: unknown; transcriptPath?: unknown; toolKey?: unknown }
    if (typeof paneId !== 'string' || !paneId) {
      return void res.status(400).json({ error: 'paneId (string) required' })
    }
    // 277 r3 G2: a tool of ANOTHER Claude session in this pane (a nested `claude -p` inherits the pane id) answers no
    // permission or question of this pane's and takes none of its messages.
    // 437 r8: ONE caller object per arriving hook: its single decision travels with it (hookIsForeign, takeInboxForHook).
    const caller = hookCaller(sessionId, claudePid)
    // 437 r9: awaited: with messages waiting, the owner's tool hook is answered after its identity read.
    if (typeof ptyManager.hookIsForeign === 'function' && await ptyManager.hookIsForeign(paneId, 'PostToolUse', caller)) {
      return void res.json({ ok: true, suppressed: 'foreign-session' })
    }
    clearNativePermissionSlot(paneId)
    settleCoordinatorPermission(paneId)
    // A tool ran in this pane, so the question it was stopped on has been
    // answered — an AskUserQuestion blocks the turn, nothing else could have
    // run. Clearing the dedup slot only lets the NEXT prompt through; the
    // recorded card needs retiring too, or an answered question keeps asking.
    // A SUBAGENT's tool boundary says nothing about the main pane, and an open
    // PERMISSION is untouched either way (R2-C: a sibling tool finishing does
    // not answer it).
    if (subagent !== true) resolvePaneQuestion(paneId)
    // 421: the call that ran is one the permission check had refused: that refusal is over (its item closes).
    if (subagent !== true && typeof refusalToolRan === 'function') refusalToolRan(paneId, toolKey)
    ptyManager.clearAgentBlockedOnToolUse(paneId)
    // WS-027 r7: a working agent's tool boundary. Messages waiting for this
    // pane go to the agent as hook context — the hook script prints it as
    // PostToolUse additionalContext (277: with a systemMessage line for the human). Never typed.
    // 277 r2 F1: only for the pane's own Claude session (a nested `claude -p` inherits the pane id).
    // 327: the handover is delivered only on its receipt; the reply's fate is reported (reportHookReply).
    const { handoverId, ...handover } = ptyManager.takeInboxForHook(paneId, 'PostToolUse', { subagent: subagent === true, caller, transcriptPath }) ?? {}
    if (handoverId && typeof ptyManager.watchHookReply === 'function') ptyManager.watchHookReply(res, handoverId)
    res.json({ ok: true, ...handover })
  })

  // ── Toast (notifications from any source) ──────────────────────────
  app.post('/api/agent-state', requireAuth, handleAgentState)
  app.post('/api/agent-compaction', requireAuth, handleAgentCompaction)
  // 421: Claude Code's PermissionDenied hook: the permission check refused a tool call and drew no prompt.
  app.post('/api/agent-permission-denied', requireAuth, handlePermissionDenied)

  // Any local process — a Claude Code Notification/Stop hook, a CI
  // script, a Railway webhook — can POST here to surface a toast in
  // the workspace's bottom-right stack. Bound to 127.0.0.1 only.
  app.post('/api/toast', requireAuth, async (req: Request, res: Response) => {
    try {
      const body = req.body as {
        title?: string
        detail?: string
        severity?: 'info' | 'warn' | 'error'
        ttlMs?: number
        /** Optional context the hook can pass so the toast click navigates
         *  the user to the originating project/pane. cwd is the cheapest
         *  signal a shell hook can provide ($PWD); we resolve it server-side
         *  to domain + tab. */
        cwd?: string
        /** Claude hook transition — 'notification' (agent blocked/needs input)
         *  or 'stop' (turn finished). Drives authoritative agent-busy state. */
        kind?: string
        /** PTY session id of the originating pane (HORMESIS_PANE_ID in the hook).
         *  Keys the agent-busy state so the quit/close guard is correct even when
         *  a paused agent has gone silent. */
        paneId?: string
        /** Claude's conversation id (session_id from the hook payload). The
         *  reliable per-agent key for attributing the toast to the exact tab when
         *  several agents share one project cwd. */
        claudeSessionId?: string
        /** 277, Stop only: the payload's `stop_hook_active` — this Stop ends a turn a Stop hook (or a wake) continued. */
        stopHookActive?: boolean
        /** 277 r2: CLAUDE_PID of the Claude that ran the hook (whose session this is, see HookWake.own). */
        claudePid?: unknown
        /** 327, Stop only: the payload's `transcript_path`, where a handover's receipt is read. */
        transcriptPath?: unknown
        /** Stop hooks only: the TAIL of the turn's final assistant message
         *  (`last_assistant_message`, or the transcript's last assistant entry).
         *  Classified below to tell "finished" from "asked you something" — the
         *  #93 gap, where a parked question read as plain idle. */
        lastMessage?: string
        /** Stop hooks only: the newest permission refusal (auto-mode classifier
         *  or a deny rule) in this turn's transcript, if any — 192. */
        turnDenial?: string
        /** 421 r2, Stop hooks only: the calls of this turn the permission check refused and that did not run later
         *  in it, as ids (tool name, call hash, action class, rule label, refusal ids). Validated by `stopRefusal`. */
        turnRefusals?: unknown
        incidentId?: string
        notificationKind?: 'routine' | 'question' | 'permission' | 'failure'
        notificationType?: string
        agent?: 'claude' | 'codex'
      }
      if (!body.title || typeof body.title !== 'string') {
        return void res.status(400).json({ error: 'title (string) required' })
      }
      // 277 r3 G2: a Claude Stop or Notification from ANOTHER Claude session in this pane (a nested `claude -p` the agent
      // runs inherits the pane id and runs every hook) is not this pane's: it closes no delegation, moves no busy/idle
      // state or graph node, clears no slot and raises no toast.
      // 437 r8: ONE caller object per arriving Stop/Notification: its single decision (the owner's identity read, or
      // the process check) travels with it to takeInboxForHook below; nothing downstream decides again.
      let hookArrivalCaller: ReturnType<typeof hookCaller> | undefined
      if ((body.kind === 'stop' || body.kind === 'notification') && body.agent !== 'codex' && typeof body.paneId === 'string'
        && typeof ptyManager.hookIsForeign === 'function'
        && await ptyManager.hookIsForeign(body.paneId, body.kind === 'stop' ? 'Stop' : 'Notification', hookArrivalCaller = hookCaller(body.claudeSessionId, body.claudePid))) {
        // 446 (1b): a Stop this pane's graph node never sees is recorded on its run, not only in the app log.
        if (body.kind === 'stop') graphStopSuppressed(body.paneId, `it came from Claude session ${typeof body.claudeSessionId === 'string' ? body.claudeSessionId : 'unknown'}, which Workspace judged not this pane's own`)
        return void res.json({ ok: true, suppressed: 'foreign-session' })
      }
      // 213 B: the hand-offs an assignee received close on its turn's final message when that carries an explicit
      // DELIVERED / DONE line (Stop hook), and — r2, PM ruling (a) — on ANY toast the agent sends itself at `info`.
      // A hook post always names itself (`kind`, Codex's `agent`, the hook's `paneId`); the agent's own
      // workspace_toast carries none of them and is identified by its pane header. A Notification hook is Claude's
      // own words, never the agent's answer, and closes nothing. r3: both pass the caller's CURRENT session only; the
      // host resolves it to the pane (`paneOf` → tabStore.findLeafBySession), which is what survives a restart.
      if (typeof delegationCloses === 'function') {
        const ownToast = body.kind === undefined && body.agent === undefined && body.paneId === undefined
        const toastPane = typeof body.paneId === 'string' ? body.paneId : typeof callerSession === 'function' ? callerSession(req) : null
        if (toastPane && body.kind === 'stop') void delegationCloses()?.assigneeSaid({ from: { sessionId: toastPane }, text: body.lastMessage, via: 'turn' })
        else if (toastPane && ownToast) void delegationCloses()?.assigneeToasted({ from: { sessionId: toastPane }, severity: body.severity ?? 'info', title: body.title })
      }

      // Did this turn END ON A QUESTION? Computed here, outside the paneId guard,
      // because an attached/external claude has no HORMESIS_PANE_ID at all and
      // still deserves the sticky toast even when we can't flip a pane's state.
      // 421: the turn ended with a tool call still refused by the permission check (the PermissionDenied hook said so
      // and the call has not run since). That is an ask whatever the closing prose says: on 12 Oct an agent's turn
      // only STATED its wait and nobody was told for hours.
      const refusal = body.kind === 'stop' && body.agent !== 'codex' && typeof body.paneId === 'string' && body.paneId && typeof stopRefusal === 'function'
        ? stopRefusal(body.paneId, body.turnRefusals, body.lastMessage) : undefined
      // 434 D1': a "NOT DELIVERED" turn is an ask of its lead only when its wait names that lead, so the detector gets
      // the names this pane's lead goes by (none for a pane with no lead, or a process without the pane list).
      const ownerNames = body.kind === 'stop' && typeof leadNamesOfSession === 'function'
        ? (() => { try { return leadNamesOfSession(typeof body.paneId === 'string' && body.paneId ? body.paneId : callerSession(req)) } catch { return [] } })() : []
      // 434 D2: "you" in a closing line means that lead only when the lead spoke to this pane after the human last typed
      // in it (the founder talking to a worker directly is not its lead). Read only for a pane that has a lead.
      const youMeansOwner = ownerNames.length > 0 && typeof ownerSpokeLast === 'function' && typeof interactions === 'function'
        ? await (async () => {
          try {
            // r2 (the agent): human input is kept per PTY SESSION, so the session is resolved first: the caller's own identity,
            // else the hook's id. Both reads use it.
            const session = callerSession(req) || (typeof body.paneId === 'string' && body.paneId ? body.paneId : null)
            return ownerSpokeLast(session, { humanKeyAt: session ? ptyManager.humanKeyAt?.(session) : undefined, messages: await interactions().list() })
          } catch { return false }
        })() : false
      const askedQuestion = body.kind === 'stop' && (!!refusal || finalMessageAsksQuestion(body.lastMessage, body.turnDenial, { ownerNames, youMeansOwner }))
      // An AskUserQuestion arrives on the Notification hook wearing a
      // permission prompt's wording. It IS blocking (so the pane's busy state
      // below is right to treat it as such) but it is a QUESTION, and the whole
      // approval vocabulary — "Only you can approve this request", "The request
      // did not include the command" — is wrong for one.
      const questionNotification = body.kind === 'notification' && isQuestionNotification(body.detail)

      // Capture membership before Stop advances/finishes the graph. This event
      // belongs to the recorded active run even if completion retires it below.
      const noticeRunId = typeof body.paneId === 'string' && (body.kind === 'stop' || body.kind === 'notification')
        ? notificationContext({ sessionId: body.paneId, kind: 'routine' }, graphStatus() as NotificationRun[]).runId
        : undefined

      // Authoritative agent-busy state from the hook — a Notification means the
      // agent is working-but-blocked (silent), which output-recency misreads as
      // idle; Stop means the turn finished. Keyed by pane id.
      if (typeof body.paneId === 'string' && (body.kind === 'notification' || body.kind === 'stop')) {
        // `detail` carries Claude's own Notification message; it decides whether
        // this is "needs a human" or just an idle nudge.
        if (body.kind === 'stop') {
          clearNativePermissionSlot(body.paneId)
          settleCoordinatorPermission(body.paneId)
          // The turn ended, so any question it was stopped on is behind it.
          // A turn that ENDS on a question is the exception — that request is
          // being recorded a few lines below, and must survive.
          if (!askedQuestion) resolvePaneQuestion(body.paneId, 'turn-end')
        }
        // 701b: a refusal (the permission check's, or one named in this turn's transcript) keeps the pane waiting past a `done` report.
        ptyManager.setAgentHookState(body.paneId, body.kind, body.detail, askedQuestion, askedQuestion && !!(refusal || body.turnDenial))
        if (body.kind === 'stop' && body.agent !== 'codex') ptyManager.logAcceptedStop?.(body.paneId, body.claudeSessionId, body.claudePid) // 701
        // T-FSEMWE: an approvals helper that completed a turn has proven its model runs; a later failure never swaps it.
        if (body.kind === 'stop' && body.agent !== 'codex') void import('./approval-helper-host').then(m => m.helperTurnCompleted(body.paneId as string)).catch((err) => { if (typeof logger !== 'undefined') logger.warn(`helper turn completed: ${err}`) })
        // WS-027 r7: Claude's turn boundary. Messages waiting for this pane go
        // to the agent as Stop hook context (the conversation continues so it
        // can act on them). Every reply below carries them to the hook script.
        if (body.kind === 'stop' && body.agent !== 'codex') {
          // Reserve capture BEFORE new onHandover events, even within the same millisecond. The synchronous
          // result cancels it only for a reminder-only continuation, not a new-message handover.
          let captureReply = false
          if (typeof autoReplyStop === 'function') autoReplyStop(body.paneId, body.lastMessage, () => captureReply)
          const { handoverId, ...handover } = ptyManager.takeInboxForHook(body.paneId, 'Stop', { stopHookActive: body.stopHookActive === true, caller: hookArrivalCaller ?? hookCaller(body.claudeSessionId, body.claudePid), transcriptPath: body.transcriptPath }) ?? {}
          captureReply = !!handoverId || (!handover.additionalContext && handover.decision !== 'block')
          if (handoverId && typeof ptyManager.watchHookReply === 'function') ptyManager.watchHookReply(res, handoverId)
          if (Object.keys(handover).length) {
            const json = res.json.bind(res)
            res.json = ((payload: Record<string, unknown>) => json({ ...payload, ...handover })) as typeof res.json
          }
        }
        if (body.kind === 'stop' && body.agent === 'codex') {
          applyCodexLifecycle(body.paneId, 'idle')
          if (askedQuestion) ptyManager.setCodexLifecycle(body.paneId, 'awaiting')
        }

        // Agent graphs advance ONLY from here: a node's pane finishing a turn is
        // the completion signal, since nodes are CLI sessions with no response to
        // await. No-ops when the feature is off or the pane belongs to no run.
        if (body.kind === 'stop') graphAgentStopped(body.paneId, body.lastMessage)

        // RESUME ECHO: a revived `claude --resume` fires the same idle nudge
        // (~60s after boot) as a genuinely waiting agent, so every relaunch
        // rained one "waiting for your input" notification per revived pane —
        // none of which the human had asked anything. Idle nudges from a pane
        // whose PTY spawned moments ago are dropped entirely (no toast, no
        // native banner); permission prompts always surface, whatever the
        // timing, and the busy-state above was already nudge-immune (83ee4a2).
        if (
          body.kind === 'notification' &&
          isResumeIdleNudge(body.detail, ptyManager.getSpawnedAt(body.paneId), Date.now())
        ) {
          return void res.json({ ok: true, suppressed: 'resume-idle-nudge' })
        }
      }

      // 282: a hook whose HORMESIS_PANE_ID this instance never spawned belongs to someone else's PTY: a test
      // harness's PtyManager running a real claude (the global hook falls back to this app's baked port), or
      // another instance. Nobody here can open or answer it. It used to fall through to the cwd best-guess
      // below, named whichever agent last worked in that folder, and arrived once per harness case under a
      // fresh key: 33 "approvals" on 1 Oct, ten for one prompt. It is not the founder's, so it stops here.
      if ((body.kind === 'notification' || body.kind === 'stop') && typeof body.paneId === 'string' && body.paneId
        && typeof tabStore.findLeafBySession === 'function' && typeof ptyManager.getSession === 'function'
        && !tabStore.findLeafBySession(body.paneId) && !ptyManager.getSession(body.paneId)) {
        if (typeof logger !== 'undefined') logger.info(`[toast] hook from unknown pane ${body.paneId.slice(0, 8)} (${body.kind}) dropped: not a pane of this workspace`)
        return void res.json({ ok: true, suppressed: 'unknown-pane' })
      }

      // Resolve source domain/tab so the click-through lands on the
      // ORIGINATING pane, not just the project.
      //
      // Priority 1: the calling agent's exact pane via x-hormesis-source-pane
      //   — set by the MCP server to the spawning PTY's session id. This is
      //   authoritative whenever the caller is a workspace pane and removes
      //   the cwd-match heuristic's failure modes (subdirs, parallel panes,
      //   case differences).
      // Priority 2: body `cwd` from a non-pane caller (shell hook, CI script)
      //   matched against project paths and claude leaves.
      let source: { domainId?: string; tabId?: string; domainName?: string } | undefined
      const ap = resolveAgentPane(req)
      if (ap) {
        const td = tabStore.getTabDomainId(ap.tabId)
        source = { tabId: ap.tabId, ...(td ? { domainId: td } : {}) }
      }
      // The Notification/Stop hook sends its OWN pane id in the body
      // (HORMESIS_PANE_ID), not the header — resolve it to the exact tab so the
      // click lands on the agent that fired, not a cwd best-guess (which picks
      // the wrong pane when several agents share one project folder).
      if (!source && typeof body.paneId === 'string' && body.paneId) {
        const leaf = tabStore.findLeafBySession?.(body.paneId)
        if (leaf) {
          const td = tabStore.getTabDomainId(leaf.tabId)
          source = { tabId: leaf.tabId, ...(td ? { domainId: td } : {}) }
        }
      }
      // Claude's conversation id — disambiguates multiple agents sharing one
      // project folder, where the cwd fallback below would pick the wrong pane
      // (defeating the "suppress toasts for the tab I'm looking at" behaviour).
      if (!source && typeof body.claudeSessionId === 'string' && body.claudeSessionId) {
        const leaf = tabStore.findLeafByClaudeSession?.(body.claudeSessionId)
        if (leaf) {
          const td = tabStore.getTabDomainId(leaf.tabId)
          source = { tabId: leaf.tabId, ...(td ? { domainId: td } : {}) }
        }
      }
      // Priority 4: the caller's cwd. `body.cwd` comes from shell hooks; the MCP
      // server doesn't put a cwd in the body but stamps `x-hormesis-source-cwd`
      // on EVERY request, so honouring the header keeps an agent toast labelled
      // even when its pane id can't be resolved (an attached/external claude has
      // no HORMESIS_PANE_ID at all).
      const cwdHint =
        typeof body.cwd === 'string' && body.cwd.length > 0
          ? body.cwd
          : (req.header('x-hormesis-source-cwd') ?? '')
      if (!source && cwdHint.length > 0) {
        const db = getDb()
        // Scan ALL projects, not just active ones: an agent running in an
        // archived/trashed project would otherwise resolve to nothing and the
        // toast fires bare ("Claude done" with no project). Click-through
        // un-archives on navigate (App.tsx), so labeling an archived project
        // is safe and strictly better than a nameless notification.
        const projects = db.select().from(domains).all()
        // Normalize to forward slashes so Windows cwds (backslashes from
        // process.cwd()) match stored project paths consistently.
        const normCwd = cwdHint.replace(/\\/g, '/')
        // Longest projectPath match wins so nested layouts (workspace + sub-
        // workspaces) resolve to the most specific project.
        let bestDomain: { id: string; path: string; name: string } | null = null
        for (const d of projects) {
          if (!d.projectPath) continue
          const normPath = d.projectPath.replace(/\\/g, '/')
          const matches = normCwd === normPath || normCwd.startsWith(normPath + '/')
          if (matches && (!bestDomain || d.projectPath.length > bestDomain.path.length)) {
            bestDomain = { id: d.id, path: d.projectPath, name: d.name }
          }
        }
        if (bestDomain) {
          source = { domainId: bestDomain.id, domainName: bestDomain.name }
          // Best-guess tab: the cwd-matching claude leaf with the most-recent
          // activity. With multiple panes per project this isn't perfect but
          // is the right pane >90% of the time when the hook fires.
          // 282: never for a hook. A hook without a pane id is an agent Workspace did not start; guessing a tab
          // named a different agent (whichever last worked in the folder) as the one asking.
          const hookEvent = body.kind === 'notification' || body.kind === 'stop'
          const candidate = hookEvent ? undefined : tabStore.findClaudeTabByCwd?.(bestDomain.id, cwdHint)
          if (candidate) source.tabId = candidate
        } else {
          // Last resort — the cwd is under NO registered project (a repo you
          // never added, /tmp, etc.). Don't fire a nameless toast: label it
          // with the cwd's folder name so "Claude done" still says WHERE.
          // domainName-only (no domainId) means the card shows the label but
          // has no project to navigate to — correct, there's no project.
          // basename(), not split('/'): on Windows `C:\dev\thing` has no `/`,
          // so the split returned the whole path and the toast read
          // "Claude done · C:\dev\thing" instead of "thing".
          const base = basename(normCwd.replace(/[/\\]+$/, ''))
          if (base) source = { domainName: base }
        }
      }

      // A turn that ended on a question is NOT "Claude done". The 5s info toast
      // the hook proposed is exactly what let a parked question scroll past
      // unnoticed, so this one is STICKY (ttlMs 0, like a permission prompt),
      // amber, and carries the question itself — click-through routing to the
      // pane is already handled by `source` above.
      const toast = refusal
        ? refusalToast(refusal)
        : askedQuestion
        ? awaitingToast(body.lastMessage, body.agent === 'codex' ? 'Codex' : 'Claude', body.turnDenial, { ownerNames, youMeansOwner })
        : questionNotification
        ? {
            // Claude's Notification message names the TOOL, never the question
            // itself, so there is NOTHING to quote — and the card says so by
            // saying nothing, rather than inventing a "command" that never
            // existed. The "Show agent" action is how you go and read it.
            severity: 'warn' as const,
            title: body.title.slice(0, 200),
            detail: undefined,
            ttlMs: 0,
          }
        : {
            severity: body.severity ?? 'info',
            title: body.title.slice(0, 200),
            detail: typeof body.detail === 'string' ? body.detail.slice(0, 500) : undefined,
            ttlMs: typeof body.ttlMs === 'number' ? body.ttlMs : undefined,
          }
      // 421 r3: the refusal's item is already up and nothing about it changed: the turn stays parked on it (the pane
      // reads as waiting, above) and its closing words raise no second, ordinary question beside it.
      if (refusal?.standing) return void res.json({ ok: true, awaiting: true })
      await pushAttributedAgentToast({
        agentNotice: body.kind === 'stop' || body.kind === 'notification' ? {
          sourceEvent: refusal ? PERMISSION_DENIED_EVENT : `${body.agent === 'codex' ? 'codex' : 'claude'}-hook:${body.kind}`,
          runId: noticeRunId,
          // The basis is how it ARRIVED (a native prompt) and stays, so
          // routing and the one-prompt-per-pane hold are unchanged; only the
          // human-facing reason follows what it actually is.
          humanRequest: body.kind === 'notification' && body.notificationType === 'permission_prompt'
            ? { basis: 'native-permission', reason: questionNotification ? 'The agent asked you a question' : 'Native Claude permission prompt' } : undefined,
          sessionId: typeof body.paneId === 'string' ? body.paneId : undefined,
          // 282: names the agent when no pane resolves (an agent started outside Workspace has no HORMESIS_PANE_ID).
          conversationId: typeof body.claudeSessionId === 'string' && body.claudeSessionId ? body.claudeSessionId.slice(0, 200) : undefined,
          kind: askedQuestion || questionNotification ? 'question' : body.kind === 'notification' && isBlockingNotification(body.detail) ? 'permission' : toast.severity === 'error' ? 'failure' : 'routine',
          // What the turn is waiting for (a question, a go-ahead, or a refusal), for routing and the pane's badge.
          turnWait: 'wait' in toast ? toast.wait : undefined,
        } : undefined,
        severity: toast.severity,
        title: toast.title.slice(0, 200),
        detail: toast.detail?.slice(0, 500),
        ttlMs: toast.ttlMs,
        source,
      }, typeof body.paneId === 'string' ? body.paneId : callerSession(req) ?? undefined,
      ['routine', 'question', 'permission', 'failure'].includes(body.notificationKind ?? '') ? body.notificationKind : undefined,
      refusal ? refusalIncident(refusal.key) : body.incidentId)
      res.json({ ok: true, ...(askedQuestion ? { awaiting: true } : {}) })
    } catch {
      res.status(500).json({ error: 'Unable to deliver notification' })
    }
  })

  // ── Projects ───────────────────────────────────────────────────────
  app.get('/api/projects', (_req: Request, res: Response) => {
    const db = getDb()
    const rows = db.select().from(domains).where(eq(domains.isActive, true)).all()
    res.json(
      rows.map((d) => ({
        id: d.id,
        name: d.name,
        projectPath: d.projectPath,
        parentId: d.parentId,
      })),
    )
  })

  app.get('/api/projects/current', (req: Request, res: Response) => {
    const cwd = String(req.query.cwd ?? '')
    if (!cwd) return void res.status(400).json({ error: 'cwd query param required' })
    const owned = ownerForCwd(cwd)
    const project = owned?.project
    if (!project) return void res.json({ project: null, message: `No project matches cwd ${cwd}` })
    res.json({
      project: {
        id: project.id,
        name: project.name,
        projectPath: project.projectPath,
        taskCounts: taskCountsFor(project.id),
        // 383: the caller sits in a linked worktree of this project's repository, not in its folder.
        ...(owned.via === 'worktree' && owned.worktree ? { worktree: { name: owned.worktree.name, root: owned.worktree.root } } : {}),
      },
    })
  })

  // ── Tasks ──────────────────────────────────────────────────────────
  app.get('/api/projects/:projectId/tasks', (req: Request, res: Response) => {
    const db = getDb()
    const rows = db.select().from(tasks).where(eq(tasks.domainId, req.params.projectId)).all()
    res.json(rows)
  })

  app.post('/api/tasks', requireAuth, (req: Request, res: Response) => {
    if (!FEATURES.tasks) return void res.status(404).json({ error: 'tasks feature disabled' })
    const db = getDb()
    const { projectId, title, column, priority, description, executor } = req.body as {
      projectId?: string
      title?: string
      column?: string
      priority?: number
      description?: string
      executor?: 'human' | 'agent' | 'either'
    }
    if (!title) return void res.status(400).json({ error: 'title required' })
    // projectId is now OPTIONAL: an agent cannot know its own project id, so
    // the calling pane's project is the default. An explicit id still wins.
    const resolved = resolveProjectForRequest(req, projectId)
    if (!resolved.ok) return void res.status(400).json({ error: resolved.error })
    const caller = resolveCallerContext(req)
    const id = uuid()
    const now = new Date().toISOString()
    db.insert(tasks).values({
      id,
      domainId: resolved.projectId,
      title,
      description: description ?? null,
      status: column ?? 'todo',
      column: column ?? 'todo',
      columnPosition: 0,
      priority: priority ?? 0,
      source: 'agent',
      // WHICH agent filed this. Null until now, which is part of why the human
      // couldn't tell who did what.
      sourceAgentId: caller.tabId,
      executor: executor === 'human' || executor === 'agent' ? executor : 'either',
      completedAt: null,
      createdAt: now,
    }).run()
    broadcastTasksUpdated()
    res.json({ id, ok: true })
  })

  // Agent → human escalation: an agent blocked on something only a person can
  // do (a decision, a secret, a demo recording, a customer call) raises a
  // sticky Needs-you item for the founder — the Home Needs-you row and a
  // notification that stays in the bell until he acts on it (222). With
  // FEATURES.tasks on it also files a task in the human lane. Resolves the
  // project from explicit id, the calling pane, or the caller cwd.
  /**
   * ESCALATE SURVIVES THE TASKS FLAG, deliberately.
   *
   * It is the only way an agent can say "I am blocked on something only you can
   * do". The agent system prompt tells every pane to call it instead of
   * stopping or guessing, so removing it would convert those moments into
   * agents that silently stall — the failure this endpoint exists to prevent.
   *
   * With FEATURES.tasks off it skips the row and pushes only the toast. That
   * loses nothing the human ever saw: no surface renders the task lane, so the
   * toast was already the entire user-visible effect — which is exactly how 34
   * escalations came to be sitting unread in `todo`. The row was a write-only
   * side effect pretending to be a queue.
   */
  app.post('/api/tasks/escalate', requireAuth, async (req: Request, res: Response) => {
    const db = getDb()
    const body = req.body as { projectId?: string | null; title?: string; description?: string; incidentId?: string; need?: unknown; supersedes?: unknown }
    if (!body.title) return void res.status(400).json({ error: 'title required' })
    // Same resolution as every other project-scoped call: explicit id, else the
    // calling pane's project, else the caller's cwd. This used to try cwd only,
    // so an agent whose cwd sat outside a project root couldn't escalate at all.
    const resolved = resolveProjectForRequest(req, body.projectId)
    if (!resolved.ok) return void res.status(400).json({ error: resolved.error })
    const domainId = resolved.projectId
    const caller = resolveCallerContext(req)
    const id = uuid()
    const now = new Date().toISOString()
    // 222: the item's identity. A caller's own incidentId (kept on retries)
    // collapses repeats into one item; otherwise every escalation is its own.
    const incidentId = typeof body.incidentId === 'string' && body.incidentId.length > 0 ? body.incidentId.slice(0, 200) : `escalation:${id}`
    logger.info(`[escalate] ${incidentId} received from pane=${caller.paneId ?? '-'} project=${domainId}: ${body.title.slice(0, 120)}`)
    if (typeof linkPulseThread === 'function') linkPulseThread(req, domainId, (body as { thread?: unknown }).thread, { ask: { kind: 'incident', id: incidentId } })
    // The row is the optional half. With tasks off we skip straight to the
    // toast, which is the only part the human was ever shown.
    if (FEATURES.tasks) {
      db.insert(tasks).values({
      id,
      domainId,
      title: body.title,
      description: body.description ?? null,
      status: 'todo',
      column: 'todo',
      columnPosition: 0,
      priority: 0,
      source: 'agent',
      sourceAgentId: caller.tabId,
      executor: 'human',
      completedAt: null,
      createdAt: now,
      }).run()
      broadcastTasksUpdated()
    }
    const project = db.select().from(domains).where(eq(domains.id, domainId)).get()
    // Resolve the agent's own tab (via x-hormesis-source-pane) so the toast
    // click-through lands on the originating pane, not just the project —
    // otherwise the user has to hunt through the sidebar for the right tab.
    // Pair the tab with ITS OWN domain, not the escalate domain: the
    // renderer keys activeTabByDomain[source.domainId] = source.tabId, so
    // they must agree or the tab silently fails to activate.
    const ap = resolveAgentPane(req)
    const apDomainId = ap ? tabStore.getTabDomainId(ap.tabId) : undefined
    const source =
      ap && apDomainId
        ? { domainId: apDomainId, tabId: ap.tabId }
        : { domainId }
    // Attention routing sends an explicit escalation to the founder from ANY pane, a lead's included (attention-routing.ts).
    const escalatePayload = {
      severity: 'warn' as const,
      agentNotice: { kind: 'question' as const, incidentId, paneId: caller.paneId ?? undefined, sessionId: caller.paneId ? tabStore.findPaneById(caller.paneId)?.leaf.sessionId : undefined, humanRequest: { basis: 'explicit-escalation' as const, reason: body.title, ...(typeof body.description === 'string' && body.description ? { context: body.description.slice(0, 2000), ...(body.description.length > 2000 ? { contextTruncated: true as const } : {}) } : {}) },
        // 341: the agent's declared need (needs-you-class ESCALATION_NEEDS) makes it an ask; undeclared, it is one only when it asks something.
        sourceEvent: 'tasks-escalate', ...(typeof body.need === 'string' && ['decision', 'secret', 'payment', 'legal', 'real-world', 'publish', 'review'].includes(body.need) ? { needsYou: { ask: 'escalation' as const, need: body.need as import('../../shared/needs-you-class').EscalationNeed } } : {}) },
      title: `Needs you${project?.name ? ` · ${project.name}` : ''}`,
      detail: body.title,
      ttlMs: 0, // sticky — it's a human action item, don't let it auto-dismiss
      source,
    }
    const escalateSession = caller.paneId ? tabStore.findPaneById(caller.paneId)?.leaf.sessionId : undefined
    // 279: a worker's escalation may be held by its owner (lead) first; the caller is told who has it.
    // 489 (b): or it was kept off Needs you, and the caller hears that instead of "surfaced: needs-you".
    // 489 s2: `suppressed.surfaced` names the attention policy's channel (board, digest, muted) when it held the item.
    const route: { held?: { heldBy: string; note: string }; suppressed?: { rule: string; cls: string; note: string; learnedAt?: number; surfaced?: string } } = {}
    const onRoute = (h: { heldBy: string; note: string } | { suppressed: NonNullable<typeof route.suppressed> }) => { if ('suppressed' in h) route.suppressed = h.suppressed; else route.held = h }
    if (escalateSession) await pushAttributedAgentToast(escalatePayload, escalateSession, undefined, undefined, undefined, onRoute)
    else {
      logger.info(`[escalate] ${incidentId} route → founder [no agent pane: emitted directly]`)
      // 489 review r1: its no-pane branch is pushToast, and it reports a suppression.
      await pushAttributedAgentToast(escalatePayload, undefined, undefined, undefined, undefined, onRoute)
    }
    const held = route.held
    if (held) logger.info(`[escalate] ${incidentId} route → owner ${held.heldBy} [worker escalation, owner first]`)
    // 375 r2: explicit supersession. This ask names the earlier open ask(s) it replaces; each closes only when this one
    // reached Needs you and comes from that ask's own asker or the same graph node (toast.ts supersedeEscalation). A
    // later ask that names nothing closes nothing.
    const named = (typeof body.supersedes === 'string' ? [body.supersedes] : Array.isArray(body.supersedes) ? body.supersedes : [])
      .filter((s): s is string => typeof s === 'string' && s.length > 0 && s.length <= 200).slice(0, 5)
    const superseded = named.map((older) => !held && escalationOpen(incidentId)
      ? { id: older, ...supersedeEscalation(older, { ref: incidentId, sessionId: escalateSession }) }
      : { id: older, ok: false, reason: 'this escalation did not reach Needs you, so it supersedes nothing' })
    // `id` names the item the founder sees (its card and Needs-you row are keyed by it).
    res.json(held
      ? { id: incidentId, ok: true, surfaced: 'owner', heldBy: held.heldBy, note: held.note, task: FEATURES.tasks ? id : null, ...(named.length ? { superseded } : {}) }
      : route.suppressed
        ? { id: incidentId, ok: true, surfaced: 'suppressed', ...route.suppressed, task: FEATURES.tasks ? id : null, ...(named.length ? { superseded } : {}) }
        : { id: incidentId, ok: true, surfaced: 'needs-you', task: FEATURES.tasks ? id : null, ...(named.length ? { superseded } : {}) })
  })

  app.patch('/api/tasks/:id', requireAuth, (req: Request, res: Response) => {
    if (!FEATURES.tasks) return void res.status(404).json({ error: 'tasks feature disabled' })
    const db = getDb()
    const updates: Record<string, unknown> = {}
    const { title, column, priority, description, status } = req.body as Record<string, unknown>
    if (typeof title === 'string') updates.title = title
    if (typeof description === 'string') updates.description = description
    if (typeof priority === 'number') updates.priority = priority
    if (typeof column === 'string') {
      updates.column = column
      updates.status = column
      if (column === 'done') updates.completedAt = new Date().toISOString()
    }
    if (typeof status === 'string' && !updates.status) updates.status = status

    if (Object.keys(updates).length === 0) return void res.status(400).json({ error: 'no updatable fields' })
    db.update(tasks).set(updates).where(eq(tasks.id, req.params.id)).run()
    broadcastTasksUpdated()
    res.json({ ok: true })
  })

  app.delete('/api/tasks/:id', requireAuth, (req: Request, res: Response) => {
    if (!FEATURES.tasks) return void res.status(404).json({ error: 'tasks feature disabled' })
    const db = getDb()
    db.delete(tasks).where(eq(tasks.id, req.params.id)).run()
    broadcastTasksUpdated()
    res.json({ ok: true })
  })

  // ── Judge cards (J1): taste decisions brought to the founder ─────────
  // Agents post; the founder decides in the workspace; the decision comes
  // back as a `[judge]` line through the pane's draft-safe inbox (WS-027).
  // Artifacts are snapshotted into userData and never leave the machine.
  // GET /api/judge/:id is the deploy gate. 520 r2: the userData read grants (own tree, judge-assets) follow the pane
  // TOKEN via secretsCaller, never the attribution headers.
  app.post('/api/judge/request', requireAuth, async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { projectId?: string | null }
    const resolved = resolveProjectForRequest(req, body.projectId)
    const caller = resolveCallerContext(req)
    const cwd = req.header('x-hormesis-source-cwd') ?? null
    try {
      const r = await postJudgeCard(req.body, { paneId: caller.paneId, tabId: caller.tabId, projectId: resolved.ok ? resolved.projectId : null, cwd, principal: secretsCaller(req) })
      if (!r.ok) return void res.status(r.status).json({ error: r.error })
      if (typeof linkPulseThread === 'function') linkPulseThread(req, resolved.ok ? resolved.projectId : null, (req.body as { thread?: unknown } | undefined)?.thread, { ask: { kind: 'judge', id: r.card.id } })
      res.json({ ok: true, cardId: r.card.id, version: r.card.version, key: r.card.key, supersedes: r.card.supersedes, superseded: r.superseded, state: r.card.state, expiresAt: r.card.expiresAt })
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  // §14: put the pending decisions in front of the human (one card, or the deck). A lead calls this when
  // the founder should decide now; `cardId` is where the deck starts, `projectId` narrows it.
  app.post('/api/judge/open', requireAuth, (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { cardId?: unknown; projectId?: unknown; size?: unknown }
    const size = parseOpenSize(body.size)
    if (!size) return void res.status(400).json({ error: "size must be 'default' or 'large'" })
    const cardId = typeof body.cardId === 'string' && body.cardId.trim() ? body.cardId.trim() : null
    const projectId = typeof body.projectId === 'string' && body.projectId.trim() ? (body.projectId === 'current' ? resolveCallerContext(req).projectId ?? null : body.projectId.trim()) : null
    const r = openJudgeDeck({ cardId, projectId, size })
    if (!r.ok) return void res.status(r.status).json({ error: r.error })
    res.json(r)
  })

  app.get('/api/judge', requireAuth, (req: Request, res: Response) => {
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined
    const stateRaw = typeof req.query.state === 'string' ? req.query.state.split(',').map(s => s.trim()).filter(Boolean) : undefined
    const key = typeof req.query.key === 'string' ? req.query.key : undefined
    const caller = resolveCallerContext(req)
    const scope = projectId === 'current' ? caller.projectId : projectId
    const cards = listJudge({ projectId: scope, state: stateRaw as JudgeState[] | undefined, key })
    // `latest`: the newest version of each key (or the card itself when unkeyed)
    // — the only one whose gate status a deploy should read.
    res.json({ cards: cards.map(c => ({ ...judgeGate(c), latest: !c.supersededBy, title: c.title, question: c.question, createdAt: c.createdAt, agent: c.provenance.agentName, projectId: c.provenance.projectId })) })
  })

  app.get('/api/judge/:id', requireAuth, (req: Request, res: Response) => {
    const card = getJudge(req.params.id)
    if (!card) return void res.status(404).json({ error: `no judge card ${req.params.id}` })
    res.json({ ...judgeGate(card), title: card.title, question: card.question, createdAt: card.createdAt, provenance: card.provenance, artifacts: card.artifacts.map(a => a.kind === 'url' || a.kind === 'accounts' || a.kind === 'command' ? a : a.kind === 'pair' ? { kind: a.kind, label: a.label, before: a.before.source, after: a.after.source } : { kind: a.kind, label: a.label, path: a.source }) })
  })

  // Long-poll for the decision. Capped under undici's 300 s header timeout so
  // the MCP server's fetch never dies first; a `pending` answer means "call
  // again".
  app.post('/api/judge/:id/await', requireAuth, async (req: Request, res: Response) => {
    const timeoutSec = Math.max(0, Math.min(240, Number((req.body as { timeoutSec?: unknown })?.timeoutSec ?? 120) || 0))
    const card = await awaitJudge(req.params.id, timeoutSec * 1000)
    if (!card) return void res.status(404).json({ error: `no judge card ${req.params.id}` })
    res.json(judgeGate(card))
  })

  /** Withdraw (retract) an open card (170): it expires now with the reason in its audit; an agent awaiting it is released. */
  app.post('/api/judge/:id/withdraw', requireAuth, async (req: Request, res: Response) => {
    const { getJudge, mayWithdrawJudge, withdrawJudge } = await import('./judge-service')
    const { leadOfPane } = await import('./lead-ownership')
    const body = req.body as { reason?: string }
    const card = getJudge(req.params.id)
    if (!card) return void res.status(404).json({ ok: false, error: `no judge card ${req.params.id}` })
    if (card.state !== 'pending') return void res.status(409).json({ ok: false, error: `card is ${card.state}, not pending`, state: card.state })
    // Ownership (review r2): the poster's pane or its lead; a human call (no pane) is unrestricted.
    const who = callerSession(req)
    const callerPaneId = who ? tabStore.findPaneBySessionId(who)?.leaf.id ?? null : null
    const allowed = mayWithdrawJudge(card, { paneId: callerPaneId, leadOf: (paneId) => leadOfPane(paneId)?.paneId ?? null })
    if (!allowed.ok) return void res.status(403).json({ ok: false, error: allowed.error, state: card.state })
    const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 200) : 'withdrawn by its poster'
    const [done] = withdrawJudge([card.id], `${reason}${callerPaneId ? ` (by pane ${callerPaneId})` : ' (by the human)'}`)
    res.json({ ok: true, cardId: card.id, state: done?.state ?? 'expired', reason })
  })
  app.post('/api/judge/:id/ack', requireAuth, (req: Request, res: Response) => {
    const r = ackJudge(req.params.id)
    if (!r.ok) return void res.status(409).json({ error: r.error })
    res.json({ ok: true, ...judgeGate(r.card) })
  })


  // ── Agent surfaces: view cards on agents ──────────────────────────────
  // Viewers are reusable renderers (built-in or per-project templates);
  // surfaces are instances attached to the publishing agent. Files go
  // through the judge artifact fence; nothing leaves the machine.
  app.get('/api/viewers', requireAuth, (req: Request, res: Response) => {
    const resolved = resolveProjectForRequest(req, typeof req.query.projectId === 'string' ? req.query.projectId : undefined)
    res.json({ viewers: surfaces.viewersFor(resolved.ok ? resolved.projectId : null) })
  })
  app.post('/api/viewers', requireAuth, (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { projectId?: string | null }
    const resolved = resolveProjectForRequest(req, body.projectId)
    const r = surfaces.registerViewerFor(resolved.ok ? resolved.projectId : null, req.body)
    if (!r.ok) return void res.status(r.status).json({ error: r.error })
    res.json({ ok: true, created: r.created, viewer: r.viewer })
  })
  app.post('/api/surfaces', requireAuth, async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { projectId?: string | null }
    const resolved = resolveProjectForRequest(req, body.projectId)
    const caller = resolveCallerContext(req)
    try {
      const r = await surfaces.publish(req.body, { paneId: caller.paneId, tabId: caller.tabId, projectId: resolved.ok ? resolved.projectId : null, cwd: req.header('x-hormesis-source-cwd') ?? null, principal: secretsCaller(req) })
      if (!r.ok) return void res.status(r.status).json({ error: r.error })
      res.json({ ok: true, surface: surfaces.summarize(r.surface), superseded: r.superseded })
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })
  app.post('/api/surfaces/:id/update', requireAuth, async (req: Request, res: Response) => {
    const caller = resolveCallerContext(req)
    const resolved = resolveProjectForRequest(req, (req.body as { projectId?: string | null } | undefined)?.projectId)
    try {
      // `_key` in place of an id: the caller's own surface by key (a lead's `status` board note).
      const r = await surfaces.update({ ...(req.body ?? {}), ...(req.params.id === '_key' ? {} : { surfaceId: req.params.id }) }, { paneId: caller.paneId, tabId: caller.tabId, projectId: resolved.ok ? resolved.projectId : null, cwd: req.header('x-hormesis-source-cwd') ?? null, principal: secretsCaller(req) })
      if (!r.ok) return void res.status(r.status).json({ error: r.error })
      res.json({ ok: true, surface: surfaces.summarize(r.surface) })
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })
  app.get('/api/surfaces', requireAuth, (req: Request, res: Response) => {
    const q = req.query as Record<string, string | undefined>
    const caller = resolveCallerContext(req)
    const projectId = q.projectId === 'current' ? caller.projectId : q.projectId
    const paneId = q.paneId === 'self' ? caller.paneId ?? undefined : q.paneId
    res.json({ surfaces: surfaces.list({ projectId, paneId, runId: q.runId, viewer: q.viewer, key: q.key, all: q.all === 'true' }).map(surfaces.summarize) })
  })
  app.get('/api/surfaces/:id', requireAuth, (req: Request, res: Response) => {
    const s = surfaces.get(req.params.id)
    if (!s) return void res.status(404).json({ error: `no surface ${req.params.id}` })
    res.json({ ...surfaces.summarize(s), data: s.content.data, history: s.history.map(h => ({ version: h.version, at: h.at })) })
  })
  app.post('/api/surfaces/:id/open', requireAuth, (req: Request, res: Response) => {
    const s = surfaces.get(req.params.id)
    if (!s) return void res.status(404).json({ error: `no surface ${req.params.id}` })
    const size = parseOpenSize((req.body ?? {}).size)
    if (!size) return void res.status(400).json({ error: "size must be 'default' or 'large'" })
    surfaces.openInRenderer(s, size)
    res.json({ ok: true })
  })

  // ── Agent handbook (track 9): workspace.guide ──
  // The role guides shipped with this app, read from app.asar. No arguments:
  // the index; `role`: one role; `role` + `section`: one `##` section of it.
  app.get('/api/guide', requireAuth, (req: Request, res: Response) => {
    let result: ReturnType<typeof selectGuide>
    try {
      result = selectGuide(appHandbook(), { role: req.query.role, section: req.query.section })
    } catch (err) {
      return void res.status(500).json({ error: `agent handbook unreadable: ${err instanceof Error ? err.message : String(err)}` })
    }
    res.status(result.ok ? 200 : 404).json(result)
  })

  // ── Accounts (S4) ──
  // Read-only for agents: labels and ids to pass as `account`. Creating an
  // account or signing in is a human action in Settings — an agent must not
  // be able to add a subscription or open a login on the human's behalf.
  app.get('/api/accounts', requireAuth, (_req: Request, res: Response) => {
    const snap = accountStore().snapshot()
    const defaultId = effectiveDefaultId()
    res.json({
      defaultId,
      accounts: snap.profiles.map((p) => ({ id: p.id, label: p.label, provider: p.provider, isDefault: p.id === defaultId, isProviderDefaultDir: p.configDir === null, ...accountSignInView(p, !signInProblem(p)) })),
    })
  })

  // Automatic moves (accounts-auto slice B). A turn failed with an API error:
  // only the error CLASS arrives (hook-toast-script 'stopfailure').
  app.post('/api/accounts/stop-failure', requireAuth, async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { paneId?: unknown; sessionId?: unknown; error?: unknown }
    if (typeof body.paneId !== 'string' || typeof body.sessionId !== 'string' || typeof body.error !== 'string' || body.error.length > 64) return void res.status(400).json({ error: 'paneId, sessionId and error required' })
    const { acceptStopFailure } = await import('./accounts/autoswitch')
    const { autoSwitch, scheduleAutoSwitchEvaluation } = await import('./accounts/autoswitch-host')
    const accepted = acceptStopFailure(body, {
      paneClaudeSessionId: (paneId) => tabStore.findPaneBySessionId(paneId)?.leaf.claudeSessionId ?? null,
      // StopFailure fires INSTEAD of Stop: the turn is over, so settle the pane
      // like a Stop would, or it reads as working and is never moved.
      settle: (paneId) => ptyManager.setAgentHookState(paneId, 'stop'),
      trigger: (paneId, error) => {
        void autoSwitch().onStopFailure(paneId, error).catch((err) => logger.warn(`auto-switch stop-failure: ${err}`))
        // The output-quiet window may not have passed yet; look again shortly.
        scheduleAutoSwitchEvaluation(5000)
      },
    })
    // 446 (3a): a graph node's turn that ended on an API error is not left running until the reaper (own session only).
    const graphNode = accepted ? await graphAgentFailed(body.paneId, body.error).catch((err) => { logger.warn(`graph stop-failure: ${err}`); return false }) : false
    // T-65DHC7: a Sonnet approvals helper whose FIRST turn fails (it cannot run here) is replaced on Opus, once (T-FSEMWE).
    if (accepted) await import('./approval-helper-host').then(m => m.helperTurnFailed(body.paneId as string, body.error as string)).catch((err) => logger.warn(`helper stop-failure: ${err}`))
    res.json({ ok: true, accepted, ...(graphNode ? { graphNode } : {}) })
  })

  // Agents may READ the automatic-move setting; only the founder can turn it
  // on (Settings, after the usage-terms notice). An agent may turn it OFF.
  /** Context caps (165): live context per agent, caps per role, rotation proposals. `?dryRun=1` lists who would rotate now and why. */
  app.get('/api/context', requireAuth, async (req: Request, res: Response) => {
    const { contextCaps } = await import('./context-caps/live')
    if (req.query.dryRun) return void res.json({ rows: await contextCaps().dryRun(), rotations: contextCaps().rotations() })
    const snap = await contextCaps().snapshot()
    const mine = callerSession(req)
    const me = mine ? tabStore.findPaneBySessionId(mine)?.leaf.id ?? null : null
    res.json({ ...snap, me: me ? snap.agents.find((a) => a.paneId === me) ?? null : null, myProposal: me ? snap.proposals.find((p) => p.paneId === me) ?? null : null })
  })
  /** The agent defers its proposed rotation once ("I need this context for the fix round"). */
  app.post('/api/context/defer', requireAuth, async (req: Request, res: Response) => {
    const { contextCaps } = await import('./context-caps/live')
    const body = req.body as { reason?: string; paneId?: string }
    const mine = callerSession(req)
    const paneId = body.paneId ?? (mine ? tabStore.findPaneBySessionId(mine)?.leaf.id ?? null : null)
    if (!paneId) return void res.status(400).json({ ok: false, error: 'no pane: call from an agent pane or pass paneId' })
    if (typeof body.reason !== 'string' || !body.reason.trim()) return void res.status(400).json({ ok: false, error: 'reason: required (one line, why this context is still needed)' })
    const r = contextCaps().defer(paneId, body.reason.trim())
    res.status(r.ok ? 200 : 409).json(r)
  })
  /** Capacity per account (R5a): budget estimate with its band, burn rate, time-to-wall, and the brief line. */
  app.get('/api/accounts/capacity', requireAuth, async (_req: Request, res: Response) => {
    const { capacitySnapshot } = await import('./accounts/capacity-host')
    res.json(await capacitySnapshot())
  })
  app.get('/api/accounts/auto-switch', requireAuth, (_req: Request, res: Response) => {
    res.json(accountStore().autoSwitch())
  })
  app.post('/api/accounts/auto-switch', requireAuth, async (req: Request, res: Response) => {
    const { agentAutoSwitchPatchAllowed } = await import('./accounts/autoswitch')
    if (!agentAutoSwitchPatchAllowed(req.body)) {
      return void res.status(403).json({ error: 'automatic moves are a founder-only setting: turn them on in Settings → Accounts. Agents can only turn them off ({enabled:false}).' })
    }
    res.json({ ok: true, settings: accountStore().setAutoSwitch({ enabled: false }) })
  })

  // Move an agent to another account with its conversation intact (slice 2).
  // Refused mid-turn, with a draft, or while a subagent runs — see accounts/switch.ts.
  app.post('/api/agents/switch-account', requireAuth, async (req: Request, res: Response) => {
    if (req.body?.filter !== undefined || req.body?.batchId !== undefined) {
      const { requestFilteredMove } = await import('./accounts/filtered-move-host')
      return void res.json(await requestFilteredMove(req.body, { paneId: resolveAgentPane(req)?.paneId ?? null }))
    }
    const body = (req.body ?? {}) as { paneId?: unknown; sessionId?: unknown; account?: unknown; model?: unknown; when?: unknown; timeoutHours?: unknown }
    const ref = { paneId: typeof body.paneId === 'string' ? body.paneId : undefined, sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined }
    // `when: 'idle'` (move-when-idle): queued for the agent's next idle
    // boundary instead of refused while it works. Never discards a draft.
    // Nothing human comes through this route (the human's surfaces are IPC):
    // every caller is an agent — its pane when the header resolves, unknown
    // otherwise (curl with the API key, a Codex MCP whose env lost the pane
    // id). 652 (card 47ecd39f, PM ruling): `now` and `idle` follow one rule
    // (move-when-idle-host requestAgentMove): a caller whose pane token proves
    // its header, moving its OWN agent to an account with > 10 % of its week
    // left, moves with no card; everything else waits for the founder's card.
    if (body.when === 'idle' && body.model !== undefined) return void res.status(400).json({ ok: false, error: 'Model changes require an idle pane and when: now; queued model changes are not supported' })
    const { requestAgentMove } = await import('./accounts/move-when-idle-host')
    const { sessionForPaneToken } = await import('./pane-token')
    const caller = resolveAgentPane(req)
    const tokenSession = sessionForPaneToken(req.header('x-hormesis-pane-token'))
    const proven = !!caller && !!tokenSession && tabStore.findLeafBySession?.(tokenSession)?.paneId === caller.paneId
    res.json(await requestAgentMove({ ...ref, account: body.account, model: body.model, when: body.when, timeoutHours: typeof body.timeoutHours === 'number' ? body.timeoutHours : undefined, caller: { paneId: caller?.paneId ?? null, proven } }))
  })
  /** Cancel a queued move-when-idle, or list them. */
  app.post('/api/agents/switch-account/cancel', requireAuth, async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { paneId?: unknown; sessionId?: unknown }
    const { cancelPendingMove, moveWhenIdle } = await import('./accounts/move-when-idle-host')
    const paneId = typeof body.paneId === 'string' ? body.paneId : typeof body.sessionId === 'string' ? tabStore.findPaneByAnyId(body.sessionId)?.leaf.id : undefined
    if (!paneId) return void res.status(400).json({ ok: false, error: 'paneId or sessionId required' })
    // Every caller here is an agent (or unknown): it may withdraw only what an
    // agent asked for; a human's queued move is the human's (the card chip).
    const pending = moveWhenIdle().get(paneId)
    if (pending && pending.requestedBy === 'human') return void res.status(403).json({ ok: false, state: 'none', error: 'this move was queued by the human; only they can cancel it (the card chip)' })
    res.json(cancelPendingMove(paneId))
  })
  app.get('/api/agents/switch-account/pending', requireAuth, async (_req: Request, res: Response) => {
    const { moveWhenIdle } = await import('./accounts/move-when-idle-host')
    res.json({ pending: moveWhenIdle().list() })
  })

  /** The account a claude pane spawned by this request runs on. */
  function spawnAccountFor(req: Request, account: unknown, autoCommand: string | undefined) {
    const caller = callerSession(req)
    const callerLeaf = caller ? tabStore.findPaneBySessionId(caller)?.leaf : undefined
    const store = accountStore()
    // 511: who is spawning decides whether the worker may be spread across accounts (accounts/placement-host).
    return resolveSpawnAccount(
      { account, autoCommand, callerAccountId: callerLeaf?.accountProfileId ?? null,
        spawn: { byAgent: !!callerLeaf, lead: req.body?.lead === true || (typeof req.body?.lead === 'string' && req.body.lead.trim() !== ''), projectId: typeof req.body?.projectId === 'string' ? req.body.projectId : null, callerSessionId: caller ?? null } },
      { resolve: (r) => store.resolve(r), profileForClaudeSession: (id) => store.profileForClaudeSession(id), defaultId: () => effectiveDefaultId(), unusable: (p) => signInProblem(p) },
    )
  }

  // ── Panes (open a new terminal/Claude pane from outside the renderer) ──
  // Used by the workspace MCP server so an agent can spawn new Claude or
  // shell panes in a chosen project. We spawn the PTY here in main, then
  // register the tab via tabStore.addTab — which writes the DB and broadcasts
  // tab:changed to every window. Renderers reconcile from that broadcast.
  // No fire-and-forget IPC anymore.
  app.post('/api/panes', requireAuth, async (req: Request, res: Response) => {
    const body = req.body as {
      resumeSessionId?: string
      requireExistingResume?: boolean
      projectId?: string
      cwd?: string
      kind?: PaneKind
      autoCommand?: string
      model?: string
      title?: string
      /** For kind='ssh': passed as argv to /usr/bin/ssh. Typical:
       *  ['-t', 'user@host'] or ['-t', 'user@host', 'remote command']. */
      ssh?: string[]
      /** Sidebar group to file the new tab under, set at creation so the
       *  spawning agent's role assignment can't be forgotten. Canonicalized
       *  against the preset names ('frontend' → 'Frontend', which wears the
       *  themed glyph); custom names pass through. */
      group?: string
      /** Fleet linkage: mint a new fleet with this pane as the chief. */
      asChief?: boolean
      /** Fleet linkage: join the fleet of this chief pane as a worker (lazily
       *  creating the fleet and stamping the chief if it has none yet). */
      chiefPaneId?: string
      /** Claude account profile (id or label, S4). See resolveSpawnAccount. */
      account?: string
      /** #107: `true` spawns a lead (group 'Lead' + user-sourced 'Lead' role);
       *  a string is the lead's role label ('PROD Lead'). Wins over `group`. */
      lead?: boolean | string
      /** #107: identity role for a non-lead spawn ('Reviewer'). */
      role?: string
      /** 435: true = the pane gets its own git worktree and branch; false = the shared checkout (recorded); unset = the
       *  default rule (worker-trees/plan.ts `isolationWanted`). */
      isolate?: boolean
      /** 482: the lead's task brief (a file path) for the worker's automatic lane; typed when a queued pane starts. */
      brief?: string
      /** Antigravity only: first prompt delivered through the guarded input queue. */
      initialPrompt?: string
      /** 571: the branch an isolated worker starts from (its lane's gate and target follow it). */
      base?: string
    }
    const kind: PaneKind = body.kind ?? 'shell'
    if (kind === 'antigravity' && !FEATURES.antigravity) return void res.status(400).json({ error: 'Antigravity is disabled in this build' })
    // Older route-slice harnesses omit this binding; live main always supplies it.
    const modelChoice = typeof paneModelFor === 'function' ? paneModelFor({ ...body, kind }) : { model: undefined }
    if ('error' in modelChoice) return void res.status(400).json({ error: modelChoice.error })
    const model = modelChoice.model

    // #107 gap 1: with the fleet flag off, asChief/chiefPaneId used to be
    // ignored and the reply still said ok:true — callers believed a fleet
    // existed. Refuse up front, before a PTY is spawned.
    const fleetError = fleetRequestError(body, FEATURES.fleet)
    if (fleetError) return void res.status(400).json({ error: fleetError, code: 'fleet-disabled' })
    const leadSpawn = resolveSpawnLead(body)
    if ('error' in leadSpawn) return void res.status(400).json({ error: leadSpawn.error })
    // Q2 (358): the level this spawn waits at for a live slot (urgent needs priorityReason); refused before anything spawns.
    const slotAsk = typeof slotPriorityRequest === 'function' ? slotPriorityRequest(body as { priority?: unknown; priorityReason?: unknown }, (name: string) => req.header(name)) : { ok: true as const, priority: null }
    if (!slotAsk.ok) return void res.status(slotAsk.status).json({ error: slotAsk.error, code: slotAsk.code })
    // 435 r2 (Quill Z., F3): an explicit isolate:true the pane could never be TOLD about is refused before anything
    // spawns, never answered with a silent shared pane: a non-agent pane has no brief, a resumed conversation keeps its
    // folder, and a custom command carries its own prompt (no first brief carries the line).
    if (body.isolate !== undefined && typeof body.isolate !== 'boolean') return void res.status(400).json({ error: 'isolate must be true or false' })
    if (body.isolate === true) {
      const refuse = kind !== 'claude' && kind !== 'codex' ? 'isolate is for agent panes (claude or codex)'
        : body.resumeSessionId ? 'isolate cannot be used with resumeSessionId: a resumed conversation keeps its own folder'
        : body.autoCommand ? 'isolate cannot be used with a custom autoCommand: no first brief could tell the agent it works in its own tree. Spawn without autoCommand and brief it with queueInput'
        : null
      if (refuse) return void res.status(400).json({ error: refuse, code: 'isolate-unsupported' })
    }

    // Explicit provider identity is resolved BEFORE account inheritance,
    // new PTY creation, automatic naming, or fleet/tab mutation.
    let resume: ReturnType<typeof canonicalResumeRequest>
    let resumeAccount: { note?: unknown } | undefined
    try {
      const intent = requestedResume(kind, body.resumeSessionId, body.autoCommand)
      if (intent) {
        const { listActiveAgentProcesses } = await import('./agent-adapters')
        const outside = (await listActiveAgentProcesses()).filter(p => p.agent === intent.provider && p.sessionId?.toLowerCase() === intent.root && p.workspaceOwned !== true)
        if (outside.length) throw new ResumeConflict(`Provider root has an external or unattributed live writer (${outside.map(p => p.pid).join(', ')}); no process was killed`)
        // 652 item 1: the conversation goes to the account it should resume on BEFORE the selection below (a named
        // account, or one with room when its own is at its limit), by the account move's own rule (card 47ecd39f).
        // Route probes that transpile this route alone skip it through the `typeof` guard (as workerTreeFor).
        if (intent.provider === 'claude' && typeof prepareResumeAccount === 'function') {
          const prepared = await prepareResumeAccount({ intent, account: body.account, callerPaneId: resolveAgentPane(req)?.paneId ?? null, token: req.header('x-hormesis-pane-token') })
          if (prepared.stop) return void res.status(prepared.stop.status).json(prepared.stop.body)
          if (prepared.account) body.account = prepared.account
          resumeAccount = prepared
        }
      }
      // No await after this selection through the new-tab creation below.
      resume = canonicalResumeRequest({ ...body, kind }, tabStore)
      if (resume.response) return void res.json(resumeAccount?.note ? { ...resume.response, account: resumeAccount.note } : resume.response)
      // 435 r2 (F3): however the resume was found, a resumed conversation keeps its folder (sync: no await here).
      if (body.isolate === true && resume.intent) return void res.status(400).json({ error: 'isolate cannot be used to resume a conversation: a resumed conversation keeps its own folder', code: 'isolate-unsupported' })
    } catch (err) {
      return void res.status(err instanceof ResumeConflict ? 409 : 500).json({ error: String(err instanceof Error ? err.message : err), ...(err instanceof ResumeConflict ? { code: err.code, candidates: err.candidates } : {}) })
    }

    // Resolve project + cwd
    const db = getDb()
    let project: { id: string; name: string; projectPath: string | null } | null = null
    if (body.projectId) {
      const row = db
        .select({ id: domains.id, name: domains.name, projectPath: domains.projectPath })
        .from(domains)
        .where(eq(domains.id, body.projectId))
        .get()
      if (!row) return void res.status(404).json({ error: `project ${body.projectId} not found` })
      project = row
    }
    // 383: a caller in a linked worktree of the project keeps working there: the pane it opens with no cwd starts in
    // the worktree (as it did while the worktree was a project of its own), and a cwd in a worktree with no project
    // named lands in the project that owns the repository.
    const target = spawnTargetFor({ cwd: body.cwd, callerDir: req.header('x-hormesis-source-cwd'), project }, ownerForCwd)
    project = target.project
    let cwd = target.cwd
    if (!cwd) {
      return void res.status(400).json({ error: 'cwd or projectId with a projectPath is required' })
    }
    // 435 S3 r2: never a pane in a worker tree the sweep is removing (tabStore.addTab refuses it too; this says it before
    // a PTY is made).
    const removing = typeof treeUnderRemoval === 'function' ? treeUnderRemoval(cwd) : null
    if (removing) return void res.status(409).json({ error: `the worker tree ${removing} is being removed: open the pane elsewhere`, code: 'tree-being-removed' })

    // 435 S1: a worker's own worktree, made before its PTY starts so the agent's first cwd is the tree. A resumed
    // conversation keeps its folder (and the resume selection above must not be separated from the tab's creation by
    // an await), so only a fresh agent pane reaches this.
    let treeOutcome: WorkerTreeOutcome | null = null
    if ((kind === 'claude' || kind === 'codex' || kind === 'antigravity') && !resume.intent && !body.resumeSessionId && typeof workerTreeFor === 'function') {
      const caller = callerSession(req)
      const callerLeaf = caller ? tabStore.findPaneBySessionId(caller)?.leaf : undefined
      treeOutcome = await workerTreeFor({
        cwd, projectId: project?.id ?? null, kind, isolate: body.isolate, lead: !!leadSpawn.lead, role: body.role, group: body.group,
        spawnedByAgent: callerLeaf?.paneKind === 'claude' || callerLeaf?.paneKind === 'codex' || callerLeaf?.paneKind === 'antigravity',
        label: body.title ?? body.role ?? project?.name ?? 'worker',
        customCommand: !!body.autoCommand,
        ...(typeof body.base === 'string' && body.base.trim() ? { baseBranch: body.base.trim() } : {}),
      })
      cwd = treeOutcome.cwd
    }

    // For Claude: type `claude` on spawn unless caller specified another command.
    if (body.initialPrompt !== undefined && (kind !== 'antigravity' || typeof body.initialPrompt !== 'string' || !!body.autoCommand || !!resume.intent)) return void res.status(400).json({ error: 'initialPrompt is for a fresh Antigravity pane without autoCommand' })
    const baseCommand = resume.command ?? body.autoCommand ?? (kind === 'claude' ? 'claude' : kind === 'codex' ? 'codex' : kind === 'antigravity' ? 'agy' : undefined)
    const autoCommand = kind === 'claude' && baseCommand && model ? `${baseCommand} --model ${model}` : baseCommand

    const account = kind === 'claude' ? spawnAccountFor(req, body.account, autoCommand) : null
    if (account && !account.ok) return void res.status(400).json({ error: account.error })
    // 451 (PM ruling A): a harness, test or build command is never refused (it was a 503 from amber up). It takes a
    // heavy-slot ticket; queued, the pane is made at once with its command held, the answer is 202 + the ticket, and
    // the broker types the command when its turn comes. A release-candidate tree is a release (never queued).
    const admit = hostGovernor().admit(autoCommand, { cwd })
    const heavy = admit.kind && typeof heavySpawn !== 'undefined' ? heavySpawn.take(admit.kind, autoCommand, callerSession(req), cwd) : null

    let ptySessionId: string
    try {
      ptySessionId = ptyManager.create({
        cwd,
        domainId: project?.id,
        kind,
        autoCommand,
        ssh: kind === 'ssh' ? body.ssh : undefined,
        accountProfileId: account?.ok ? account.id : undefined,
        accountPlacement: account?.ok ? account.placement : undefined,
        // 308: an explicit spawn is foreground demand on the live-agent budget (it reclaims like a human waiter).
        demand: kind === 'claude' || kind === 'codex' || kind === 'antigravity' ? 'spawn' : undefined,
        ...(slotAsk.priority && (kind === 'claude' || kind === 'codex' || kind === 'antigravity') ? { priority: slotAsk.priority } : {}),
        ...(heavy?.held ? { heavyHold: heavy.ticketId } : {}),
      })
    } catch (err) {
      if (heavy) heavySpawn.cancel(heavy)
      logger.error('pane spawn failed', err)
      return void res.status(err instanceof ResumeConflict ? 409 : 500).json({ error: err instanceof Error ? err.message : String(err), ...(err instanceof ResumeConflict ? { code: err.code, candidates: err.candidates } : {}) })
    }

    const title =
      body.title ??
      (kind === 'antigravity' ? 'Antigravity' : kind === 'claude' ? `${project?.name ?? 'session'} • claude` : project?.name ?? 'shell')

    // If the caller supplied `claude --resume <id>` as the autocommand, we
    // already know which conversation this pane is bound to — persist it on
    // the leaf so the lsof+mtime detection sweep doesn't race and alias
    // multiple panes onto whichever session was written-to last.
    const claudeSessionId = resume.intent?.provider === 'claude' ? resume.intent.root : undefined
    // Same for `codex resume <id>` — stamping at creation skips the
    // rollout-file detection, which could otherwise mis-pair same-cwd panes.
    const codexSessionId =
      resume.intent?.provider === 'codex' ? resume.intent.root : undefined

    // Resolve fleet linkage before we register the tab so the membership is
    // stamped on the leaf at creation (no follow-up write / broadcast).
    //
    // Automatic chief detection: when one Claude agent opens a new Claude pane
    // through the workspace, the new pane joins the SPAWNING agent's fleet as a
    // worker (that agent becomes the chief). The caller is identified by the
    // x-hormesis-source-pane header (its PTY session id, set as HORMESIS_PANE_ID
    // in every agent's env). Explicit asChief/chiefPaneId args still win.
    // Entirely gated behind the fleet feature flag.
    // GAPS 10: who created this pane is a structural fact recorded regardless of fleets — an agent (claude/codex
    // pane) calling through the workspace; Home draws the creator → created trace from it.
    const sourcePane = callerSession(req)
    const creator = sourcePane ? tabStore.findPaneBySessionId(sourcePane) : undefined
    const spawnedByPaneId = creator && (creator.leaf.paneKind === 'claude' || creator.leaf.paneKind === 'codex' || creator.leaf.paneKind === 'antigravity') ? creator.leaf.id : undefined
    let fleet: { fleetId?: string; fleetRole?: 'chief' | 'worker' } = {}
    if (FEATURES.fleet) {
      let chiefPaneId = body.chiefPaneId
      // Only agents (claude panes) become chiefs — never a plain shell.
      if (!chiefPaneId && !body.asChief && kind === 'claude' && creator?.leaf.paneKind === 'claude') chiefPaneId = creator.leaf.id
      fleet = tabStore.resolveFleetForNewPane({ asChief: body.asChief, chiefPaneId })
    }

    let tabRow
    try {
      tabRow = tabStore.addTab({
        sessionId: ptySessionId,
        domainId: project?.id ?? null,
        cwd,
        title,
        paneKind: kind,
        claudeSessionId,
        codexSessionId,
        antigravitySessionId: resume.intent?.provider === 'antigravity' ? resume.intent.root : undefined,
        fleetId: fleet.fleetId,
        fleetRole: fleet.fleetRole,
        spawnedByPaneId,
        agentRole: leadSpawn.agentRole,
        model,
        agentSource: leadSpawn.source,
        ...(treeOutcome?.isolation ? { isolation: treeOutcome.isolation } : {}),
        // 727: a fresh Codex in a linked worktree: the branch it may commit to, read before its agent ever runs.
        ...(kind === 'codex' && !resume.intent && typeof codexSpawnBranch === 'function' ? (() => { const b = codexSpawnBranch(cwd); return b ? { codexTrustedBranch: b } : {} })() : {}),
      })
      // File the tab under its role's group AT CREATION — the spawner knows
      // what it spawned, and a separate follow-up call is the kind agents
      // forget. Canonicalized so 'frontend' lands in 'Frontend' (the preset
      // with the glyph) instead of minting a lowercase twin. A lead spawn is
      // always filed under 'Lead' (what Leadership on Home keys on).
      if (leadSpawn.group) {
        tabStore.setTabGroup(tabRow.id, leadSpawn.group)
      }
    } catch (err) {
      logger.error('tabStore.addTab failed', err)
      // PTY was created but we couldn't register it. Kill the orphan.
      ptyManager.kill(ptySessionId)
      // 451 r2: and give back its heavy ticket (a release one would otherwise hold the queue until it aged out).
      if (heavy) heavySpawn.cancel(heavy)
      return void res.status(err instanceof ResumeConflict ? 409 : 500).json({ error: err instanceof Error ? err.message : String(err), ...(err instanceof ResumeConflict ? { code: err.code, candidates: err.candidates } : {}) })
    }
    // 451: the ticket's run happens in this pane (adoption looks there; a held command is typed into it).
    if (heavy) heavySpawn.attach(heavy, { paneId: tabRow.activePaneId, sessionId: ptySessionId, title })

    // Track 9: a fresh agent pane briefed through queueInput gets its role guide with that first brief.
    // Not for a resumed conversation (it has one) or a custom command (its brief is typed inline).
    // 435 S5b: an isolated worker a lead spawned gets its automatic lane now (silent; its id rides on the first brief).
    const treeIso = treeOutcome?.isolation?.mode === 'tree' ? treeOutcome.isolation : null
    const autoLane = treeIso && spawnedByPaneId && !leadSpawn.lead && typeof autoLaneFor === 'function'
      ? await autoLaneFor({ role: body.role, ownerPaneId: tabRow.activePaneId, leadPaneId: spawnedByPaneId, isolation: treeIso, title: body.title ?? body.role ?? 'Isolated work', projectId: project?.id ?? null, brief: typeof body.brief === 'string' ? body.brief : null })
      : null
    let roleGuide: ReturnType<typeof roleForSpawn> | null = null
    if ((kind === 'claude' || kind === 'codex' || kind === 'antigravity') && !resume.intent && !body.autoCommand && typeof firstBriefs !== 'undefined') {
      roleGuide = roleForSpawn({ lead: leadSpawn.lead, group: leadSpawn.group, role: body.role })
      const treeLine = treeOutcome?.isolation && typeof isolationBriefLine === 'function' ? isolationBriefLine(treeOutcome.isolation, treeOutcome.asked) : null
      // 727: a Codex in a linked worktree hears where its scratch goes and that its commits need no click.
      const scratchLine = kind === 'codex' && typeof codexScratchBriefLine === 'function' ? codexScratchBriefLine(cwd) : null
      firstBriefs.arm(ptySessionId, roleGuide, [treeLine, scratchLine, autoLane?.line].filter(Boolean).join(' ') || null)
    }

    // 544 r2: launch text is shell keystrokes, so a brief never belongs there.
    // Queue only after registration and handbook arming; normal draft/foreground/paste guards apply.
    let initialPrompt: { queued: true; itemId: string } | undefined
    if (kind === 'antigravity' && body.initialPrompt) {
      try {
        const prompt = typeof firstBriefs !== 'undefined'
          ? firstBriefs.take(ptySessionId, body.initialPrompt)?.prompt ?? body.initialPrompt : body.initialPrompt
        const handle = ptyManager.queueInput(ptySessionId, prompt, { from: { sessionId: callerSession(req) } })
        initialPrompt = { queued: true, itemId: handle.itemId }
        // The spawn response promises queueing, not delivery. The inbox retains parked input.
        void handle.delivery.catch(err => logger.error('Antigravity first brief delivery failed', err))
      } catch (err) {
        return void res.status(500).json({ error: 'Pane opened, but its first brief could not be queued', tabId: tabRow.id, paneId: tabRow.activePaneId, sessionId: ptySessionId })
      }
    }

    // 308: openClaudePane's answer about the budget: queued:true with the reason while it waits for a slot.
    const hold = (kind === 'claude' || kind === 'codex' || kind === 'antigravity') && typeof ptyManager.budgetHold === 'function' ? ptyManager.budgetHold(ptySessionId) : null
    const queued = kind !== 'claude' && kind !== 'codex' && kind !== 'antigravity' ? {} : !hold ? { queued: false }
      : { queued: true, state: 'queued', queuedReason: `${budgetQueuedText(hold)}: it starts by itself when a slot frees`, budget: { live: hold.live, budget: hold.budget } }
    // 360: openClaudePane({ thread }) makes the new pane a helper on the spawner's thread (its output counts as alive).
    if ((kind === 'claude' || kind === 'codex' || kind === 'antigravity') && typeof linkPulseThread === 'function') linkPulseThread(req, project?.id ?? null, (req.body as { thread?: unknown } | undefined)?.thread, { helperPaneId: tabRow.activePaneId })
    // 571: a held pane's brief waits in its inbox and is typed at start; its spawner hears how the start went.
    const queuedSpawn = hold && typeof afterQueuedSpawn === 'function' ? await afterQueuedSpawn({ sessionId: ptySessionId, title, spawnerSessionId: spawnedByPaneId ? sourcePane : null, brief: typeof body.brief === 'string' ? body.brief : null, laneId: autoLane?.id ?? null }) : null
    const startupScreen = kind === 'codex' && !hold && !heavy?.held
      ? await ptyManager.waitForCodexStartupScreen?.(ptySessionId) : undefined
    res.status(heavy?.held ? 202 : 200).json({
      ok: true,
      tabId: tabRow.id,
      paneId: tabRow.activePaneId,
      roleGuide,
      ...(initialPrompt ? { initialPrompt } : {}),
      group: leadSpawn.group ?? null,
      lead: leadSpawn.lead,
      agentIdentity: tabStore.findPaneById(tabRow.activePaneId)?.leaf.agentIdentity ?? null,
      sessionId: ptySessionId,
      projectId: project?.id ?? null,
      cwd,
      kind,
      fleetId: fleet.fleetId ?? null,
      fleetRole: fleet.fleetRole ?? null,
      // 308: at a full live-agent budget the pane is queued, and says so (never a silent "starting").
      ...queued,
      ...(queuedSpawn?.briefParked ? { briefParked: true } : {}),
      // 451: its command's heavy-slot ticket; queued: held until the ticket starts (202), never refused.
      ...(heavy ? heavy.fields : {}),
      // 435: the pane's own worktree and branch, or why it shares the checkout (absent: isolation was not asked for).
      ...(treeOutcome?.isolation ? { isolation: treeOutcome.isolation } : {}),
      // 435 S5b: its automatic lane (the reviewer is assigned at the first delivery).
      ...(autoLane ? { lane: { id: autoLane.id, reviewer: 'assigned at the first delivery' } } : {}),
      // 652 item 4: an asleep or idle builder of this project already worked on this lane family: suggested, never reused.
      ...((kind === 'claude' || kind === 'codex') && spawnedByPaneId && !resume.intent && typeof reuseSuggestionFor === 'function'
        ? reuseSuggestionFor({ projectId: project?.id ?? null, title: body.title ?? null, role: body.role ?? null, brief: typeof body.brief === 'string' ? body.brief : null, newPaneId: tabRow.activePaneId, spawnerPaneId: spawnedByPaneId }) ?? {} : {}),
      // A slow Codex can still draw after the bounded wait. Its spawner receives the later screen transition.
      ...(startupScreen === 'pending' ? { setupPending: true } : {}),
      ...((kind === 'claude' || kind === 'codex' || kind === 'antigravity') && typeof setupNeedFor === 'function' ? setupNeedFor(ptySessionId, { cwd, kind }) ?? {} : {}),
    })
  })

  // Tile a fleet — the chief pane + its workers — into one tab as a grid, so
  // the user can watch them side by side. Read of membership + move of live
  // panes happens in the store; PTYs are preserved.
  app.post('/api/fleet/:fleetId/tile', requireAuth, (req: Request, res: Response) => {
    if (!FEATURES.fleet) return void res.status(404).json({ error: 'fleet feature disabled' })
    const fleetId = req.params.fleetId
    const tab = tabStore.tileFleet(fleetId)
    if (!tab) {
      return void res
        .status(404)
        .json({ error: `fleet ${fleetId} not found or has fewer than two members` })
    }
    // Focus the tiled tab in its domain (same navigate path the toast/eject
    // flows use).
    for (const win of BrowserWindow.getAllWindows()) {
      if (!graphWorkerRequest(req)) win.webContents.send(IPC.WINDOW_REQUEST_NAVIGATE, {
        domainId: tab.domainId,
        tabId: tab.id,
      })
    }
    // A3 (358): a fleet too big for one readable tab goes on in sibling tabs; tabIds lists every tab it now fills.
    res.json({ ok: true, tabId: tab.id, paneId: tab.activePaneId, tabIds: [...new Set(tabStore.findFleetMembers(fleetId).map((m) => m.tabId))] })
  })

  // Available view kinds — static for now (the actual React component
  // registry lives renderer-side; main keeps this metadata list in sync).
  // Used by agents via workspace.layout.listViewKinds to discover what
  // they can spawn.
  /** The view kinds this build actually advertises — flag-filtered, so a
   *  disabled feature's kind is absent. Single source of truth for BOTH
   *  /api/views/kinds and the POST /api/views allowlist: without the allowlist,
   *  an agent could post `viewKind:"subagents"` and get a live, polling pane
   *  for a feature that's supposedly off (or persist an unrenderable pane by
   *  typo'ing a kind that no registry entry matches). */
  function advertisedViewKinds(): Array<{
    kind: string
    displayName: string
    stateSchema: string
    description: string
  }> {
    return [
      { kind: 'agent-interactions', displayName: 'Hormesis Home', stateSchema: '{}', description: 'Workspace-wide activity: runs, agents, needs-you and recorded cross-project handoffs.' },
      ...(FEATURES.reports ? [{ kind: 'reports', displayName: 'Reports', stateSchema: '{ projectId?: string | null }', description: 'Agent reports: today\'s digest per project, the feed (today as cards, earlier days as rows) and a report\'s history. Agents publish with workspace.reports.publish.' }] : []),
      { kind: 'surface', displayName: 'Surface', stateSchema: '{ surfaceId: string }', description: 'One agent surface (document, media, table, live view) in its own pane — "Open in pane" from a card. Prefer workspace.surfaces.open.' },
      {
        kind: 'preview',
        displayName: 'Preview',
        stateSchema: '{ path?: string }',
        description:
          'Inline viewer for local files — images, PDFs, video, audio, text. Streams via the hw-file:// protocol with realpath + executable-bit + extension allowlist guards.',
      },
      {
        kind: 'pulse',
        displayName: 'Pulse',
        stateSchema: '{ sections: { agents: { open: boolean }, week: { open: boolean }, trajectory: { open: boolean } } }',
        description:
          "Workspace heads-up: active agents, this week's plate, trajectory. Anti-saturation by design (collapsed by default, expand inline). Placeholder content as of 2026-05-29 — substrate works.",
      },
      ...(FEATURES.projectPulse
        ? [{
            kind: 'project-pulse',
            displayName: 'Project Pulse',
            stateSchema: '{ projectId: string }',
            description: "One project's threads of work at a glance (lane 360): owner, state, next step, ETA, said / seen-alive clocks, Workspace-detected stalls, and the project's Waiting-on-you list with one-click answers. Fed by workspace.threads.update.",
          }]
        : []),
      {
        kind: 'issues',
        displayName: 'Issues',
        stateSchema: "{ projectId?: string, state?: 'open'|'closed'|'all', labelFilter?: string }",
        description:
          'Issue tracker for a project — provider-generic, GitHub via `gh` today. Lists open/closed issues with labels (filter by label to see features vs bugs), assignees, updated time; click opens in browser. Prefer openIssues to spawn/refresh it.',
      },
      {
        kind: 'daily',
        displayName: 'Daily',
        stateSchema: '{ selectedDate?: string }',
        description:
          "The founder's personal daily log (cross-project, day-anchored): today's list + a month calendar of past days. Agents append accomplishments via workspace.daily.add — don't spawn this pane for the user unasked; they open it themselves.",
      },
      {
        kind: 'gallery',
        displayName: 'Gallery',
        stateSchema: '{ dir?: string, index?: number }',
        description:
          'Image browser over a directory. Non-recursive listing, sorted by filename with natural numeric ordering. Prev/next via ←/→ (Home/End for first/last); auto-refreshes every 2s while visible so newly-generated screenshots appear without a manual reload. Drop a folder to load; drop a file to load its parent.',
      },
      ...(FEATURES.agentGraphs
        ? [
            {
              kind: 'agent-graph',
              displayName: 'Graphs',
              stateSchema: '{ graphId?: string, runId?: string, navigationAt?: number }',
              description:
                "A project's graph viewer: workflows, runs and the live canvas. `graphId` is the graph file path (or `legacy:<runId>`), `runId` selects one execution; bump `navigationAt` to re-select after the user has navigated away. To take the user to a run, prefer workspace.graph.open — it reuses the project's viewer instead of adding a tab.",
            },
            {
              kind: 'measures',
              displayName: 'Measures',
              stateSchema: '{ days?: number, focusRoot?: string }',
              description:
                "The org's F1 measures (cost per approved result, time to approval, rework, needs a person), summed over every active project's graph runs, then each project's; numbers count into place on first show. `focusRoot` (a project folder) marks that project. Same numbers as GET /api/measures/org.",
            },
          ]
        : []),
      ...(FEATURES.fleet
        ? [
            {
              kind: 'subagents',
              displayName: 'Subagents',
              stateSchema: '{ sessionId?: string, cwd?: string }',
              description:
                "Read-only tree of the in-process Agent/Task-tool subagents a Claude session spawned (label, task, running/done, progress). `sessionId` is the target pane's claudeSessionId. Inspect-only — subagents run inside one process and have no terminal. Auto-refreshes every 2s while visible.",
            },
          ]
        : []),
    ]
  }

  /**
   * Which optional features this build has switched on.
   *
   * The MCP server cannot import shared/feature-flags — it compiles with its
   * own rootDir — so it asks. Without this it would keep advertising tools
   * whose endpoints now 404, and an agent would burn a call discovering that.
   * Unauthenticated like the other read endpoints: it exposes nothing but
   * which surfaces exist.
   */
  app.get('/api/features', (_req: Request, res: Response) => {
    res.json({ features: FEATURES })
  })

  app.get('/api/views/kinds', (_req: Request, res: Response) => {
    res.json(advertisedViewKinds())
  })

  // Read-only in-process subagent tree for a Claude conversation. Agents /
  // tools can poll this to see what a given session delegated.
  app.get('/api/claude/:sessionId/subagents', requireAuth, async (req: Request, res: Response) => {
    if (!FEATURES.fleet) return void res.status(404).json({ error: 'fleet feature disabled' })
    const sessionId = req.params.sessionId
    const cwd = typeof req.query.cwd === 'string' ? req.query.cwd : undefined
    try {
      const { readSubagentTree } = await import('./subagent-tree')
      res.json(await readSubagentTree({ sessionId, cwd }))
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  // ── View panes (LiveSpace v0.2) ────────────────────────────────────
  // Non-terminal panes that render a registered React component. Same
  // pane chrome as terminals; agents create + mutate them via these
  // endpoints (and the mirrored MCP tools).

  app.post('/api/views', requireAuth, (req: Request, res: Response) => {
    const body = req.body as {
      viewKind?: string
      projectId?: string | null
      title?: string
      cwd?: string
      initialState?: Record<string, unknown>
    }
    if (!body.viewKind || typeof body.viewKind !== 'string') {
      return void res.status(400).json({ error: 'viewKind (string) required' })
    }
    // Allowlist against the kinds this build advertises. A `typeof === string`
    // check alone let a caller spawn a pane for a flag-disabled feature, or
    // persist a leaf whose kind no registry entry renders.
    const allowed = advertisedViewKinds().map((k) => k.kind)
    if (!allowed.includes(body.viewKind)) {
      return void res
        .status(400)
        .json({ error: `unknown viewKind '${body.viewKind}'. Known: ${allowed.join(', ')}` })
    }
    // A view pane opened by an agent belongs in that agent's project unless it
    // said otherwise. Explicit null still means "global", so only `undefined`
    // inherits.
    let domainId: string | null = body.projectId ?? null
    if (body.projectId === undefined) {
      domainId = resolveCallerContext(req).projectId
    } else if (domainId) {
      const row = getDb().select().from(domains).where(eq(domains.id, domainId)).get()
      if (!row) return void res.status(404).json({ error: `project ${domainId} not found` })
    }
    const tab = tabStore.createViewPane({
      activate: !graphWorkerRequest(req),
      viewKind: body.viewKind,
      domainId,
      title: body.title,
      cwd: body.cwd,
      initialState: body.initialState,
    })
    res.json({
      ok: true,
      tabId: tab.id,
      paneId: tab.activePaneId,
      projectId: domainId,
      viewKind: body.viewKind,
    })
  })

  app.post(
    '/api/views/:tabId/:paneId/state',
    requireAuth,
    (req: Request, res: Response) => {
      const body = req.body as { patch?: Record<string, unknown> }
      if (!body.patch || typeof body.patch !== 'object') {
        return void res.status(400).json({ error: 'patch (object) required' })
      }
      tabStore.updateViewState(req.params.tabId, req.params.paneId, body.patch)
      res.json({ ok: true })
    },
  )

  // ── Layout: tab activation + listing ──────────────────────────────
  // Agents call these to navigate the user's view ("switch to my Telegram
  // tab", "show me what's running"). listTabsForActivation is read-only
  // (keyed, like every read: SEC-3); activate changes UI state.

  app.get('/api/tabs/list', (req: Request, res: Response) => {
    const projectIdRaw = req.query.projectId
    const queryRaw = req.query.query
    const projectId =
      projectIdRaw === undefined
        ? undefined
        : projectIdRaw === '' || projectIdRaw === 'null'
          ? null
          : String(projectIdRaw)
    const query = typeof queryRaw === 'string' ? queryRaw : undefined
    const all = tabStore.listTabsForActivation({ projectId, query })
    // Filter out tabs owned by archived projects — the renderer's sidebar
    // hides those so `activateTab` would silently no-op (selectDomain
    // can't find the domain in the filtered list).
    const db = getDb()
    const activeIds = new Set(
      db
        .select({ id: domains.id })
        .from(domains)
        .where(eq(domains.isActive, true))
        .all()
        .map((r) => r.id),
    )
    res.json(all.filter((row) => row.projectId === null || activeIds.has(row.projectId)))
  })

  // Rename a tab. tabId optional — defaults to the CALLING agent's own tab
  // (resolved from x-hormesis-source-pane), since "name my tab after what
  // I'm working on" is the main agent use.
  //
  // AGENT-level rename (renameTabByAgent), not the human's. It is still
  // sticky enough for the reason this endpoint has always needed stickiness —
  // a plain OSC-level rename is clobbered by claude's own title update on the
  // very next turn — but it EXPIRES once that title says the work has moved
  // on, instead of discarding every OSC title forever after the first
  // self-rename. See renameTabByAgent for the expiry rule and why it is that
  // one. An empty title releases the claim immediately.
  app.post('/api/tabs/rename', requireAuth, (req: Request, res: Response) => {
    const body = req.body as { tabId?: string; title?: string }
    if (typeof body.title !== 'string') {
      return void res.status(400).json({ error: 'title (string) required — empty string releases the name back to automatic titles' })
    }
    let tabId = body.tabId
    if (!tabId) {
      const ap = resolveAgentPane(req)
      if (!ap) {
        return void res.status(400).json({ error: 'tabId required (caller is not a workspace pane, so it cannot be inferred)' })
      }
      tabId = ap.tabId
    }
    if (tabStore.getTabDomainId(tabId) === undefined) {
      return void res.status(404).json({ error: `tab ${tabId} not found` })
    }
    tabStore.renameTabByAgent(tabId, body.title.slice(0, 60))
    res.json({ ok: true, tabId })
  })

  // Rename a single PANE. Tab rename only names the container: in a split,
  // every agent inherits the tab's title, so a three-agent tab reads as three
  // identical rows in the agents radar and the sidebar — the exact place you
  // go to tell agents apart. An agent can already rename its tab; this lets it
  // name ITSELF. Caller's own pane is inferred when tabId/paneId are omitted,
  // so an agent can label itself with one argument.
  // #107 gap 2: make an existing agent pane a lead — group 'Lead' + a
  // user-sourced 'Lead' identity — without restarting it. The pane is
  // resolved by paneId or sessionId; with neither, the caller promotes
  // itself (same inference as /api/panes/rename).
  app.post('/api/agents/promote-lead', requireAuth, (req: Request, res: Response) => {
    const body = req.body as { paneId?: string; sessionId?: string; name?: string; role?: string }
    if (body.name !== undefined && typeof body.name !== 'string') return void res.status(400).json({ error: 'name must be a string' })
    if (body.role !== undefined && typeof body.role !== 'string') return void res.status(400).json({ error: 'role must be a string' })
    let paneId = typeof body.paneId === 'string' && body.paneId.trim() ? body.paneId.trim() : undefined
    if (!paneId && typeof body.sessionId === 'string' && body.sessionId.trim()) {
      const bySession = tabStore.findPaneByAnyId(body.sessionId.trim()) // 318: any id the pane ever had
      if (!bySession) return void res.status(404).json({ error: `no pane for session ${body.sessionId}` })
      paneId = bySession.leaf.id
    }
    if (!paneId) {
      const ap = resolveAgentPane(req)
      if (!ap) return void res.status(400).json({ error: 'paneId or sessionId required (caller is not a workspace pane, so it cannot be inferred)' })
      paneId = ap.paneId
    }
    const found = tabStore.findPaneById(paneId)
    if (!found) return void res.status(404).json({ error: `pane ${paneId} not found` })
    const result = tabStore.promoteLead(paneId, { name: body.name?.slice(0, 60), role: body.role?.slice(0, 40) })
    if (!result) {
      return void res.status(409).json({ error: `pane ${paneId} is a ${found.leaf.paneKind ?? 'shell'} pane, not an agent — only claude/codex panes can be leads` })
    }
    res.json({ ok: true, ...result, restarted: false })
  })

  app.post('/api/panes/rename', requireAuth, (req: Request, res: Response) => {
    const body = req.body as { tabId?: string; paneId?: string; title?: string }
    if (typeof body.title !== 'string') {
      return void res
        .status(400)
        .json({ error: 'title (string) required — empty string clears the pane name' })
    }
    let { tabId, paneId } = body
    if (!tabId || !paneId) {
      const ap = resolveAgentPane(req)
      if (!ap) {
        return void res
          .status(400)
          .json({ error: 'tabId + paneId required (caller is not a workspace pane, so they cannot be inferred)' })
      }
      tabId = tabId ?? ap.tabId
      paneId = paneId ?? ap.paneId
    }
    if (tabStore.getTabDomainId(tabId) === undefined) {
      return void res.status(404).json({ error: `tab ${tabId} not found` })
    }
    // Empty string clears, matching the tab-rename contract.
    tabStore.setLeafUserTitle(tabId, paneId, body.title ? body.title.slice(0, 60) : null)
    res.json({ ok: true, tabId, paneId })
  })

  // Assign (or clear) a tab's group — drives the sidebar tab-tree sections.
  // Lets an agent organize its own panes ("Investigations", "Market research").
  app.post('/api/tabs/:tabId/group', requireAuth, (req: Request, res: Response) => {
    const tabId = req.params.tabId
    if (tabStore.getTabDomainId(tabId) === undefined) {
      return void res.status(404).json({ error: `tab ${tabId} not found` })
    }
    const group = (req.body as { group?: string | null }).group ?? null
    tabStore.setTabGroup(tabId, group)
    res.json({ ok: true })
  })

  app.post('/api/tabs/:tabId/activate', requireAuth, async (req: Request, res: Response) => {
    if (graphWorkerRequest(req)) return void res.json({ ok: false, focusChanged: false, reason: 'Graph workers preserve the user’s selected view. Surface progress in Hormesis Home.' })
    const tabId = req.params.tabId
    const domainId = tabStore.getTabDomainId(tabId)
    if (domainId === undefined) {
      return void res.status(404).json({ error: `tab ${tabId} not found` })
    }
    const { activateAndRevealTab } = await import('./tab-navigation')
    const navigation = await activateAndRevealTab(domainId, tabId)
    if (!navigation.ok) return void res.json({ ...navigation, tabId, projectId: domainId })
    // Surface a 2.5s toast so the user knows WHY their view just changed
    // — agent-driven nav otherwise feels like the app jumped on its own.
    // Find the activated tab's display title for the toast body.
    const meta = tabStore.listTabsForActivation({ projectId: domainId }).find((r) => r.tabId === tabId)
    if (meta) {
      pushToast({
        severity: 'info',
        title: `Switched to "${meta.userTitle ?? meta.title}"`,
        detail: 'Activated by an agent.',
        ttlMs: 2500,
        // Name the tab this nav landed on (pushToast resolves tabName) so the
        // card reads "Project · Tab" like agent notifications do.
        source: { domainId: domainId ?? undefined, tabId },
      })
    }
    res.json({ ok: true, tabId, projectId: domainId })
  })

  // ── Layout: arrangement control (close / split / resize) ───────────
  // Lets agents fully arrange the workspace, not just create panes. The
  // tab-store split-tree ops already exist; these expose them + the new
  // setPaneSize (splitRatio).

  app.delete('/api/tabs/:tabId', requireAuth, (req: Request, res: Response) => {
    if (tabStore.getTabDomainId(req.params.tabId) === undefined) {
      return void res.status(404).json({ error: `tab ${req.params.tabId} not found` })
    }
    tabStore.removeTab(req.params.tabId)
    res.json({ ok: true })
  })

  app.delete('/api/panes/:tabId/:paneId', requireAuth, (req: Request, res: Response) => {
    // 357: a full id or a unique prefix; an unknown or ambiguous one is refused, never answered ok (pane-ref.ts).
    const target = resolveTabPane(req.params.tabId, req.params.paneId, tabStore.list())
    if (!target.ok) return void res.status(target.status).json({ error: target.error, code: target.code })
    const result = tabStore.closePane(target.tabId, target.paneId)
    res.json({ ok: true, tabId: target.tabId, paneId: target.paneId, tabRemoved: result === null })
  })

  app.post('/api/panes/:tabId/:paneId/size', requireAuth, (req: Request, res: Response) => {
    const body = req.body as { ratio?: number }
    if (typeof body.ratio !== 'number') {
      return void res.status(400).json({ error: 'ratio (number 0..1) required' })
    }
    const result = tabStore.setPaneSize(req.params.tabId, req.params.paneId, body.ratio)
    if (!result) return void res.status(404).json({ error: 'tab/pane not found' })
    res.json({ ok: true })
  })

  app.post('/api/panes/:tabId/:paneId/split', requireAuth, async (req: Request, res: Response) => {
    const body = req.body as {
      resumeSessionId?: string
      direction?: 'right' | 'down'
      kind?: PaneKind
      cwd?: string
      autoCommand?: string
      ssh?: string[]
      account?: string
    }
    const direction = body.direction === 'down' ? 'down' : 'right'
    const kind: PaneKind = body.kind ?? 'shell'
    if (kind === 'antigravity' && !FEATURES.antigravity) return void res.status(400).json({ error: 'Antigravity is disabled in this build' })
    // Resolve cwd from the tab if not given.
    const domainId = tabStore.getTabDomainId(req.params.tabId)
    if (domainId === undefined) return void res.status(404).json({ error: 'tab not found' })
    const cwd = body.cwd ?? homedir()
    let intent: ReturnType<typeof requestedResume>
    try {
      intent = requestedResume(kind, body.resumeSessionId, body.autoCommand)
      if (intent) {
        const { listActiveAgentProcesses } = await import('./agent-adapters')
        const outside = (await listActiveAgentProcesses()).filter(p => p.agent === intent!.provider && p.sessionId?.toLowerCase() === intent!.root && p.workspaceOwned !== true)
        if (outside.length) throw new ResumeConflict('Provider root has an external or unattributed live writer; split refused')
        tabStore.assertProviderRootSpawn(intent)
        tabStore.assertResumeIdentity?.(intent)
      }
    } catch (err) {
      return void res.status(err instanceof ResumeConflict ? 409 : 500).json({ error: err instanceof Error ? err.message : String(err), ...(err instanceof ResumeConflict ? { code: err.code, candidates: err.candidates } : {}) })
    }
    const autoCommand = (intent ? resumeCommand(intent) : undefined) ??
      body.autoCommand ?? (kind === 'claude' ? 'claude' : kind === 'codex' ? 'codex' : kind === 'antigravity' ? 'agy' : undefined)
    const account = kind === 'claude' ? spawnAccountFor(req, body.account, autoCommand) : null
    if (account && !account.ok) return void res.status(400).json({ error: account.error })
    // 451 (PM ruling A): a heavy command takes a ticket and is held (202) while it queues; never a 503.
    const admit = hostGovernor().admit(autoCommand, { cwd })
    const heavy = admit.kind && typeof heavySpawn !== 'undefined' ? heavySpawn.take(admit.kind, autoCommand, callerSession(req), cwd) : null
    let ptySessionId: string
    try {
      ptySessionId = ptyManager.create({
        cwd,
        domainId: domainId ?? undefined,
        kind,
        autoCommand,
        ssh: kind === 'ssh' ? body.ssh : undefined,
        accountProfileId: account?.ok ? account.id : undefined,
        accountPlacement: account?.ok ? account.placement : undefined,
        ...(heavy?.held ? { heavyHold: heavy.ticketId } : {}),
      })
    } catch (err) {
      if (heavy) heavySpawn.cancel(heavy)
      return void res.status(err instanceof ResumeConflict ? 409 : 500).json({ error: err instanceof Error ? err.message : String(err), ...(err instanceof ResumeConflict ? { code: err.code, candidates: err.candidates } : {}) })
    }
    const result = tabStore.splitPane({
      tabId: req.params.tabId,
      paneId: req.params.paneId,
      direction,
      newSessionId: ptySessionId,
      newPaneKind: kind,
      newCwd: cwd,
      // Persist exact provider roots before post-spawn discovery.
      claudeSessionId: intent?.provider === 'claude' ? intent.root : undefined,
      codexSessionId:
        intent?.provider === 'codex' ? intent.root : undefined,
    })
    if (!result) {
      ptyManager.kill(ptySessionId)
      if (heavy) heavySpawn.cancel(heavy)
      return void res.status(404).json({ error: 'pane not found' })
    }
    if (heavy) heavySpawn.attach(heavy, { paneId: result.activePaneId, sessionId: ptySessionId })
    res.status(heavy?.held ? 202 : 200).json({ ok: true, tabId: result.id, newPaneId: result.activePaneId, sessionId: ptySessionId, ...(heavy ? heavy.fields : {}) })
  })

  /**
   * 222 item 5: a component opened for the founder raises a sticky Needs-you
   * item linking to its pane, one per component. It never navigates (222 r2 F3):
   * a navigate hides the Home the app starts on (bootDefault follows agent
   * navigation), and he wants to stay on the map. The item is the route; its
   * click opens the pane (222b: on the map).
   */
  function showComponentToHuman(req: Request, found: { name: string; domainId: string | null; tabId: string; paneId: string; rerender?: boolean }): void {
    // The pane's own tab decides the project (a by-name reopen may not know it).
    const c = { ...found, domainId: found.domainId ?? tabStore.getTabDomainId(found.tabId) ?? null }
    const ap = resolveAgentPane(req)
    const leaf = ap ? tabStore.findPaneById(ap.paneId)?.leaf : undefined
    const agent = ap ? { paneId: ap.paneId, sessionId: leaf?.sessionId, name: leaf?.userTitle ?? leaf?.agentIdentity?.name ?? tabStore.getTabDisplayName(ap.tabId) ?? undefined } : undefined
    const notice = componentForHumanNotice({ ...c, agent })
    logger.info(`[escalate] ${notice.agentNotice.incidentId} received: ${notice.detail} (tab=${c.tabId} pane=${c.paneId})`)
    pushToast(notice)
  }

  // Render an agent-authored UI component (JSON spec) as a workspace pane.
  // Named + persisted + reopenable: if `name` matches an existing dynamic
  // pane in the project, update it in place; else spawn a new one. This is
  // the "AI writes a component on the fly" surface — and naming/persisting
  // it is what turns transient generation into an accumulating Tools shelf.
  app.post('/api/component', requireAuth, async (req: Request, res: Response) => {
    const body = req.body as {
      spec?: unknown
      name?: string
      projectId?: string | null
      tabId?: string
      paneId?: string
      /** 222: for the human to look at — raise a Needs-you "Look at" item; never navigate. Opt-in here. */
      forHuman?: boolean
    }
    if (!body.spec || typeof body.spec !== 'object') {
      return void res.status(400).json({ error: 'spec (object) required' })
    }
    // Name can arrive as the top-level `name` OR inside `spec.name` (the
    // SKILL documents both shapes; agents use either). Prefer top-level,
    // fall back to spec.name — so the Tools-shelf save + reuse-by-name
    // work regardless of how the agent passed it.
    const specName = (body.spec as { name?: unknown }).name
    const effectiveName =
      body.name ?? (typeof specName === 'string' && specName.trim() ? specName : undefined)
    // Resolve the destination project from explicit id OR the caller cwd
    // header (MCP stamps it). NB: the MCP server sends projectId:null when
    // the agent didn't specify one, so we must treat null AND undefined as
    // "infer from cwd" — otherwise every agent-rendered component lands in
    // global tabs instead of the agent's project.
    let domainId: string | null = body.projectId ?? null
    const callerCwd = req.header('x-hormesis-source-cwd')
    if ((body.projectId === undefined || body.projectId === null) && callerCwd) {
      domainId = openProjectIdForCwd(callerCwd) ?? domainId
    }
    // If the calling agent's pane lives in a specific tab, THAT tab's domain is
    // authoritative for where this component lands — keep save / named-reuse /
    // navigate all consistent with it. Without this, a named component rendered
    // by an agent whose tab is in a different domain than its cwd would be saved
    // + searched under the cwd domain but placed in the tab's domain → a
    // duplicate "singleton" on every re-render, plus active-tab corruption.
    {
      const ap = resolveAgentPane(req)
      if (ap) {
        const td = tabStore.getTabDomainId(ap.tabId)
        if (td !== undefined) domainId = td
      }
    }
    // Bind the authoring agent so component buttons can route back to it:
    // find the live claude pane whose cwd matches the caller, store its
    // PTY sessionId on the component. Closes the bidirectional loop.
    let agentSession: string | undefined
    if (callerCwd) {
      const pane = tabStore
        .listActiveClaudePanes()
        .find((p) => !!p.cwd && pathInside(callerCwd, p.cwd))
      agentSession = pane?.sessionId
    }
    const viewState = { spec: body.spec, name: effectiveName, agentSession }
    const forHuman = body.forHuman === true
    const componentName = effectiveName ?? 'Component'
    // Persist named components to the Tools shelf (survives close + restart).
    if (effectiveName) {
      try {
        saveComponent(() => electronApp.getPath('userData'), {
          domainId,
          name: effectiveName,
          spec: body.spec,
          now: new Date().toISOString(),
        })
      } catch (err) {
        logger.warn(`component-store save failed: ${err}`)
      }
    }
    // Explicit target → update that pane.
    if (body.tabId && body.paneId) {
      tabStore.updateViewState(body.tabId, body.paneId, viewState)
      if (forHuman) showComponentToHuman(req, { name: componentName, domainId, tabId: body.tabId, paneId: body.paneId, rerender: true })
      return void res.json({ ok: true, tabId: body.tabId, paneId: body.paneId, reused: true, ...(forHuman ? { forHuman: true } : {}) })
    }
    // Reuse a same-named dynamic pane if one exists (so re-rendering "my SEO
    // tracker" updates the existing tool instead of spawning duplicates).
    if (effectiveName) {
      const existing = tabStore.findNamedDynamicPane?.(domainId, effectiveName)
      if (existing) {
        tabStore.updateViewState(existing.tabId, existing.paneId, viewState)
        if (forHuman) {
          showComponentToHuman(req, { name: componentName, domainId, tabId: existing.tabId, paneId: existing.paneId, rerender: true })
          return void res.json({ ok: true, tabId: existing.tabId, paneId: existing.paneId, reused: true, forHuman: true })
        }
        for (const win of BrowserWindow.getAllWindows()) {
          if (!graphWorkerRequest(req)) win.webContents.send(IPC.WINDOW_REQUEST_NAVIGATE, { domainId, tabId: existing.tabId })
        }
        return void res.json({ ok: true, tabId: existing.tabId, paneId: existing.paneId, reused: true })
      }
    }
    // Prefer the calling agent's OWN tab — split beside its pane so the
    // component appears next to the agent that rendered it, not in the user's
    // active tab (see /api/preview).
    const agentPane = resolveAgentPane(req)
    const beside = agentPane && !graphWorkerRequest(req)
      ? tabStore.splitViewBesidePane?.(agentPane.tabId, agentPane.paneId, 'dynamic', viewState) ?? null
      : null
    if (beside) {
      if (forHuman) {
        showComponentToHuman(req, { name: componentName, domainId, tabId: beside.tabId, paneId: beside.paneId })
        return void res.json({ ok: true, tabId: beside.tabId, paneId: beside.paneId, reused: false, forHuman: true })
      }
      for (const win of BrowserWindow.getAllWindows()) {
        if (!graphWorkerRequest(req)) win.webContents.send(IPC.WINDOW_REQUEST_NAVIGATE, { domainId, tabId: beside.tabId })
      }
      return void res.json({ ok: true, tabId: beside.tabId, paneId: beside.paneId, reused: false })
    }
    // Open "here on top": split the active pane in the project's active tab
    // so the component appears beside the user's current work, closeable.
    // Falls back to a new tab if there's no active tab in the project.
    const split = graphWorkerRequest(req) ? null : tabStore.splitViewIntoActiveTab(domainId, 'dynamic', viewState)
    if (split) {
      if (forHuman) {
        showComponentToHuman(req, { name: componentName, domainId, tabId: split.tabId, paneId: split.paneId })
        return void res.json({ ok: true, tabId: split.tabId, paneId: split.paneId, reused: false, forHuman: true })
      }
      for (const win of BrowserWindow.getAllWindows()) {
        if (!graphWorkerRequest(req)) win.webContents.send(IPC.WINDOW_REQUEST_NAVIGATE, { domainId, tabId: split.tabId })
      }
      return void res.json({ ok: true, tabId: split.tabId, paneId: split.paneId, reused: false })
    }
    const tab = tabStore.createViewPane({
      // A for-human component is reached through its item, never by switching his tab (222 r2 F3).
      activate: !graphWorkerRequest(req) && !forHuman,
      viewKind: 'dynamic',
      domainId,
      title: effectiveName || 'Component',
      initialState: viewState,
    })
    if (forHuman) {
      showComponentToHuman(req, { name: componentName, domainId, tabId: tab.id, paneId: tab.activePaneId })
      return void res.json({ ok: true, tabId: tab.id, paneId: tab.activePaneId, reused: false, forHuman: true })
    }
    for (const win of BrowserWindow.getAllWindows()) {
      if (!graphWorkerRequest(req)) win.webContents.send(IPC.WINDOW_REQUEST_NAVIGATE, { domainId, tabId: tab.id })
    }
    res.json({ ok: true, tabId: tab.id, paneId: tab.activePaneId, reused: false })
  })

  // The Tools shelf: list saved named components (the accumulating library).
  // Auth-gated (unlike /api/projects) because component names can carry
  // business intent ("Q4 burn rate", "competitor matrix") worth more than
  // project metadata — a local process shouldn't be able to enumerate the
  // user's tools without the bearer token.
  app.get('/api/components', requireAuth, (req: Request, res: Response) => {
    const projectIdRaw = req.query.projectId
    const domainId =
      projectIdRaw === undefined
        ? undefined
        : projectIdRaw === '' || projectIdRaw === 'null'
          ? null
          : String(projectIdRaw)
    const recs = listComponents(() => electronApp.getPath('userData'), domainId)
    res.json(recs.map((r) => ({ name: r.name, projectId: r.domainId, updatedAt: r.updatedAt })))
  })

  // Reopen a saved component by name — re-renders it as a pane from the
  // stored spec (or updates the existing same-named pane in place).
  app.post('/api/components/open', requireAuth, (req: Request, res: Response) => {
    const body = req.body as { name?: string; projectId?: string | null; forHuman?: boolean }
    if (!body.name) return void res.status(400).json({ error: 'name required' })
    // 222: reopening a component is for the human unless the caller says otherwise.
    const forHuman = body.forHuman !== false
    // Resolve the project: explicit id, else the caller cwd, else search
    // every project by name (so "open my X" works no matter where it was
    // saved). The component was saved under the project it was created in;
    // without this an agent in a different cwd 404s a tool that exists.
    const getUD = () => electronApp.getPath('userData')
    let domainId: string | null = body.projectId ?? null
    if (body.projectId === undefined || body.projectId === null) {
      const callerCwd = req.header('x-hormesis-source-cwd')
      if (callerCwd) {
        domainId = openProjectIdForCwd(callerCwd) ?? domainId
      }
    }
    let rec = getComponent(getUD, domainId, body.name)
    // Cross-project fallback: a saved tool with this name in any project.
    if (!rec) {
      const match = listComponents(getUD).find(
        (c) => c.name.trim().toLowerCase() === body.name!.trim().toLowerCase(),
      )
      if (match) {
        rec = match
        domainId = match.domainId
      }
    }
    if (!rec) return void res.status(404).json({ error: `no saved component "${body.name}"` })
    const viewState = { spec: rec.spec, name: rec.name }
    const componentName = rec.name
    const existing = tabStore.findNamedDynamicPane?.(domainId, rec.name)
    if (existing) {
      tabStore.updateViewState(existing.tabId, existing.paneId, viewState)
      if (forHuman) {
        showComponentToHuman(req, { name: componentName, domainId, tabId: existing.tabId, paneId: existing.paneId })
        return void res.json({ ok: true, tabId: existing.tabId, paneId: existing.paneId, reused: true, forHuman: true })
      }
      for (const win of BrowserWindow.getAllWindows()) {
        if (!graphWorkerRequest(req)) win.webContents.send(IPC.WINDOW_REQUEST_NAVIGATE, { domainId, tabId: existing.tabId })
      }
      return void res.json({ ok: true, tabId: existing.tabId, paneId: existing.paneId, reused: true })
    }
    const split = graphWorkerRequest(req) ? null : tabStore.splitViewIntoActiveTab(domainId, 'dynamic', viewState)
    if (split) {
      if (forHuman) {
        showComponentToHuman(req, { name: componentName, domainId, tabId: split.tabId, paneId: split.paneId })
        return void res.json({ ok: true, tabId: split.tabId, paneId: split.paneId, reused: false, forHuman: true })
      }
      for (const win of BrowserWindow.getAllWindows()) {
        if (!graphWorkerRequest(req)) win.webContents.send(IPC.WINDOW_REQUEST_NAVIGATE, { domainId, tabId: split.tabId })
      }
      return void res.json({ ok: true, tabId: split.tabId, paneId: split.paneId, reused: false })
    }
    const tab = tabStore.createViewPane({
      // A for-human component is reached through its item, never by switching his tab (222 r2 F3).
      activate: !graphWorkerRequest(req) && !forHuman,
      viewKind: 'dynamic',
      domainId,
      title: rec.name,
      initialState: viewState,
    })
    if (forHuman) {
      showComponentToHuman(req, { name: componentName, domainId, tabId: tab.id, paneId: tab.activePaneId })
      return void res.json({ ok: true, tabId: tab.id, paneId: tab.activePaneId, reused: false, forHuman: true })
    }
    for (const win of BrowserWindow.getAllWindows()) {
      if (!graphWorkerRequest(req)) win.webContents.send(IPC.WINDOW_REQUEST_NAVIGATE, { domainId, tabId: tab.id })
    }
    res.json({ ok: true, tabId: tab.id, paneId: tab.activePaneId, reused: false })
  })

  // Move a whole tab INTO another tab as a pane (split). Dissolves the
  // source tab and grafts its tree into the target at targetPaneId's edge.
  // PTYs are preserved (the conversations keep running). This is the
  // programmatic form of dragging a tab chip onto a pane. "Underpane" =
  // direction 'down', placement 'after' (below).
  app.post('/api/tabs/:sourceTabId/move-into', requireAuth, (req: Request, res: Response) => {
    const body = req.body as {
      targetTabId?: string
      targetPaneId?: string
      direction?: 'right' | 'down'
      placement?: 'before' | 'after'
    }
    if (!body.targetTabId) return void res.status(400).json({ error: 'targetTabId required' })
    if (tabStore.getTabDomainId(req.params.sourceTabId) === undefined) {
      return void res.status(404).json({ error: 'source tab not found' })
    }
    // Default to the target's active pane when no specific pane is given.
    let targetPaneId = body.targetPaneId
    if (!targetPaneId) {
      const meta = tabStore
        .listTabsForActivation()
        .find((r) => r.tabId === body.targetTabId)
      if (!meta) return void res.status(404).json({ error: 'target tab not found' })
      // listTabsForActivation doesn't expose activePaneId; fetch via the
      // tab-store helper.
      targetPaneId = tabStore.getActivePaneId?.(body.targetTabId) ?? undefined
    }
    if (!targetPaneId) return void res.status(400).json({ error: 'could not resolve targetPaneId' })
    const result = tabStore.mergeTabIntoPane({
      sourceTabId: req.params.sourceTabId,
      targetTabId: body.targetTabId,
      targetPaneId,
      direction: body.direction === 'right' ? 'right' : 'down',
      placement: body.placement === 'before' ? 'before' : 'after',
    })
    if (!result) return void res.status(400).json({ error: 'merge failed (same tab? missing tab?)' })
    res.json({ ok: true, targetTabId: result.id })
  })

  // Convenience: open a file in a Preview pane. Reuses an existing Preview
  // pane in the chosen project if one exists (path updates in place);
  // otherwise spawns a fresh Preview tab. Mirrors the renderer's bare-path-
  // click behavior so agent calls converge on the same Preview pane the
  // user does.
  app.post('/api/preview', requireAuth, (req: Request, res: Response) => {
    const body = req.body as { path?: string; projectId?: string | null; line?: number }
    if (!body.path || typeof body.path !== 'string') {
      return void res.status(400).json({ error: 'path (string) required' })
    }
    // Previews open in the right-side preview panel, each as its own tab.
    // Opening a path already shown there jumps to it (no duplicates). The panel
    // appears when it has tabs and disappears when the last one is closed. An
    // optional `line` scrolls/highlights that line in the text view.
    const line = typeof body.line === 'number' ? body.line : undefined
    // The artefact belongs to the CALLING AGENT'S tab, not to whatever the
    // human happens to be looking at. Same header-derived identity the project
    // scoping already used (bd9cda9) — one resolve, both answers. If the human
    // is elsewhere the preview waits in the agent's own dock rather than
    // appearing over an unrelated project as if that agent had produced it.
    const pane = resolveAgentPane(req)
    const ownerTabId = pane?.tabId
    let projectId = body.projectId ?? null
    if (projectId == null && pane) projectId = tabStore.getTabDomainId(pane.tabId) ?? null
    // Agents mis-root paths across sibling projects; if the requested path is
    // missing, re-root its tail across known project roots and open the file
    // that actually exists instead of a dead "File not found" preview.
    // `~/…` from an agent never survives existsSync — expand it first.
    let previewPath = body.path.replace(/^~(?=\/|$)/, homedir())
    if (!existsSync(previewPath)) {
      const rows = getDb()
        .select()
        .from(domains)
        .where(sql`${domains.projectPath} IS NOT NULL`)
        .all()
      const roots = rows.map((d) => d.projectPath).filter((p): p is string => !!p)
      // The caller's own project goes first: when the same tail exists in two
      // projects, the agent almost certainly means its own. Longest-tail
      // still dominates (salvage iterates tails outer, roots inner) — this
      // only breaks ties at equal specificity.
      const own = projectId != null ? rows.find((d) => d.id === projectId)?.projectPath : null
      const ordered = own ? [own, ...roots.filter((r) => r !== own)] : roots
      previewPath = salvageMissingPath(previewPath, ordered, existsSync, externalPathIssue)
      if (previewPath !== body.path) {
        logger.info(`[preview] salvaged missing path ${body.path} -> ${previewPath}`)
      }
    }
    const r = tabStore.openPreviewInRegion(previewPath, 'right', line, projectId, ownerTabId)
    // Focus the (new or existing) preview tab in the right panel. The owner
    // rides along so a renderer showing a DIFFERENT tab's dock ignores it
    // instead of yanking its own preview selection to a foreign tab.
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(IPC.PREVIEW_ACTIVATE, { tabId: r.tabId, ownerTabId })
    }
    // 528: a path on an unplugged drive is opened as itself; the reply says why it is not there.
    const unavailable = existsSync(previewPath) ? null : externalPathIssue(previewPath)
    res.json({ ok: true, tabId: r.tabId, paneId: r.paneId, reused: r.reused, ...(unavailable ? { unavailable } : {}) })
  })

  // Open an Issues view pane for a project. Same project-resolution + open-
  // beside-the-terminal behaviour as /api/preview: explicit projectId, else
  // infer from the caller cwd (MCP stamps it), else global. The view's
  // viewState carries `projectId` so it knows whose issues to fetch.
  app.post('/api/issues/open', requireAuth, (req: Request, res: Response) => {
    const body = req.body as { projectId?: string | null }
    let domainId: string | null = body.projectId ?? null
    if (body.projectId === undefined || body.projectId === null) {
      const callerCwd = req.header('x-hormesis-source-cwd')
      if (callerCwd) {
        domainId = openProjectIdForCwd(callerCwd) ?? domainId
      }
    }
    const viewState = { projectId: domainId }
    const navigate = (tabId: string, paneId?: string, dom: string | null = domainId) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!graphWorkerRequest(req)) win.webContents.send(IPC.WINDOW_REQUEST_NAVIGATE, { domainId: dom, tabId, paneId })
      }
    }
    // Prefer the calling agent's OWN tab (see /api/preview for the rationale).
    const agentPane = resolveAgentPane(req)
    if (agentPane) {
      const td = tabStore.getTabDomainId(agentPane.tabId)
      const agentDom = td === undefined ? domainId : td
      const inOwnTab = tabStore.findViewPaneInTab?.(agentPane.tabId, 'issues') ?? null
      if (inOwnTab) {
        tabStore.updateViewState(inOwnTab.tabId, inOwnTab.paneId, viewState)
        if (!graphWorkerRequest(req)) tabStore.setActivePane?.(inOwnTab.tabId, inOwnTab.paneId)
        navigate(inOwnTab.tabId, inOwnTab.paneId, agentDom)
        return void res.json({ ok: true, tabId: inOwnTab.tabId, paneId: inOwnTab.paneId, reused: true })
      }
      const beside = graphWorkerRequest(req) ? null : tabStore.splitViewBesidePane?.(agentPane.tabId, agentPane.paneId, 'issues', viewState) ?? null
      if (beside) {
        navigate(beside.tabId, beside.paneId, agentDom)
        return void res.json({ ok: true, tabId: beside.tabId, paneId: beside.paneId, reused: false, split: true })
      }
    }
    // Refresh an issues pane already in the active tab; else split beside the
    // terminal; else (no active tab) a standalone tab.
    const inActive = tabStore.findViewPaneInActiveTab?.(domainId, 'issues') ?? null
    if (inActive) {
      tabStore.updateViewState(inActive.tabId, inActive.paneId, viewState)
      if (!graphWorkerRequest(req)) tabStore.setActivePane?.(inActive.tabId, inActive.paneId)
      navigate(inActive.tabId, inActive.paneId)
      return void res.json({ ok: true, tabId: inActive.tabId, paneId: inActive.paneId, reused: true })
    }
    const split = graphWorkerRequest(req) ? null : tabStore.splitViewIntoActiveTab?.(domainId, 'issues', viewState) ?? null
    if (split) {
      navigate(split.tabId, split.paneId)
      return void res.json({ ok: true, tabId: split.tabId, paneId: split.paneId, reused: false, split: true })
    }
    const tab = tabStore.createViewPane({ activate: !graphWorkerRequest(req), viewKind: 'issues', domainId, title: 'Issues', initialState: viewState })
    navigate(tab.id, tab.activePaneId)
    res.json({ ok: true, tabId: tab.id, paneId: tab.activePaneId, reused: false })
  })

  // Read a project's issues as JSON (no pane). Resolves project by explicit id
  // or caller cwd (like /api/issues/open) so the workspace.issues.list MCP tool
  // can be called with no projectId from inside a project's agent.
  app.post('/api/issues/list', requireAuth, async (req: Request, res: Response) => {
    const db = getDb()
    const body = req.body as { projectId?: string | null; state?: string; force?: boolean }
    let domainId: string | null = body.projectId ?? null
    if (body.projectId === undefined || body.projectId === null) {
      const callerCwd = req.header('x-hormesis-source-cwd')
      if (callerCwd) {
        domainId = openProjectIdForCwd(callerCwd) ?? domainId
      }
    }
    const project = domainId ? db.select().from(domains).where(eq(domains.id, domainId)).get() : null
    const stateRaw = String(body.state ?? 'open')
    const state = stateRaw === 'closed' || stateRaw === 'all' ? stateRaw : 'open'
    const { listIssuesForProject } = await import('./issues')
    const result = await listIssuesForProject({
      projectPath: project?.projectPath ?? null,
      state,
      force: !!body.force,
    })
    res.json(result)
  })

  // ── Plan files ─────────────────────────────────────────────────────
  // Agents can read and write per-project PLAN.md without going through
  // the renderer. Mirrors the renderer's plan.* surface.

  app.get('/api/projects/:projectId/plan', async (req: Request, res: Response) => {
    const db = getDb()
    const project = db.select().from(domains).where(eq(domains.id, req.params.projectId)).get()
    if (!project?.projectPath) return void res.status(404).json({ error: 'project not found or has no projectPath' })
    const { loadPlanFile, planExists } = await import('./plan-files')
    const path = `${project.projectPath}/PLAN.md`
    const exists = await planExists(path)
    if (!exists) return void res.json({ path, exists: false, content: null })
    const content = await loadPlanFile(path)
    res.json({ path, exists: true, content })
  })

  app.put('/api/projects/:projectId/plan', requireAuth, async (req: Request, res: Response) => {
    const db = getDb()
    const project = db.select().from(domains).where(eq(domains.id, req.params.projectId)).get()
    if (!project?.projectPath) return void res.status(404).json({ error: 'project not found or has no projectPath' })
    const content = (req.body as { content?: string } | undefined)?.content
    if (typeof content !== 'string') return void res.status(400).json({ error: 'content (string) required' })
    const { savePlanFile } = await import('./plan-files')
    const ok = await savePlanFile(`${project.projectPath}/PLAN.md`, content)
    if (!ok) return void res.status(500).json({ error: 'savePlanFile rejected the write' })
    res.json({ ok: true })
  })

  // ── Domains (project) creation + edits ─────────────────────────────

  app.post('/api/projects', requireAuth, (req: Request, res: Response) => {
    const db = getDb()
    const body = req.body as { name?: string; projectPath?: string; parentId?: string; icon?: string; separate?: boolean }
    if (!body.name) return void res.status(400).json({ error: 'name required' })
    // 383: a git worktree of an open project's repository belongs to that project. An agent in one used to be told
    // "no project matches" and made a project for it, so its agents drew in a box of their own. The owner is returned
    // instead; `separate: true` (the human asked for a project of its own) still creates one.
    if (body.separate !== true && body.projectPath && linkedWorktreeOf(body.projectPath)) {
      const open = db.select().from(domains).where(eq(domains.isActive, true)).all() as DomainRow[]
      const owner = ownerProjectForPath(body.projectPath, open)?.project
      if (owner) {
        return void res.json({
          id: owner.id,
          ok: true,
          existing: true,
          worktreeOf: owner.name,
          note: `${body.projectPath} is a git worktree of ${owner.name}: its agents belong to that project (id ${owner.id}); no project was created. Open panes with this projectId and cwd set to the worktree. Pass separate: true only when the human asked for a separate project.`,
        })
      }
    }
    const id = uuid()
    const now = new Date().toISOString()
    // r2: `separate: true` is a promise that this project is never offered a move, so it is on disk BEFORE the project
    // exists, whatever git says about the folder right now; when it cannot be written, nothing is created.
    if (body.separate === true && !keepWorktreeProjectSeparate(id)) {
      return void res.status(500).json({ error: 'could not record the project as separate (worktree-merges.json is not writable); nothing was created' })
    }
    db.insert(domains).values({
      id,
      name: body.name,
      projectPath: body.projectPath ?? null,
      parentId: body.parentId ?? null,
      icon: body.icon ?? null,
      isActive: true,
      createdAt: now,
    }).run()
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(IPC.DOMAINS_UPDATED)
    }
    // Detect the project's icon, exactly as the "+ Add project" UI does.
    // Without this an AGENT-created project was second-class: it sat in the
    // sidebar with a bare initial while a hand-added one right beside it
    // showed its repo's mark. Fire-and-forget — the DOMAINS_UPDATED broadcast
    // it emits re-renders the sidebar once the icon lands, so the response
    // doesn't wait on disk I/O.
    if (body.projectPath && !body.icon) {
      void (async () => {
        try {
          const { detectProjectIcon } = await import('./project-icon')
          const dataUrl = await detectProjectIcon(body.projectPath!)
          if (!dataUrl) return
          getDb().update(domains).set({ iconDataUrl: dataUrl }).where(eq(domains.id, id)).run()
          for (const win of BrowserWindow.getAllWindows()) {
            win.webContents.send(IPC.DOMAINS_UPDATED)
          }
        } catch (err) {
          logger.warn(`icon detection failed for ${body.projectPath}: ${err}`)
        }
      })()
    }
    res.json({ id, ok: true })
  })

  // 383: move a project that is a worktree of another project's repository into that project, or put it back
  // (`undo: true` reopens it with its tabs and keeps it separate from then on). Nothing does this automatically: it is
  // for the human's click, or an agent the human told to.
  app.post('/api/projects/:projectId/merge-worktree', requireAuth, (req: Request, res: Response) => {
    const undo = (req.body as { undo?: boolean } | undefined)?.undo === true
    const r = undo ? undoProjectMerge(req.params.projectId) : mergeProjectIntoOwner(req.params.projectId)
    res.status(r.ok ? 200 : 409).json(r)
  })

  // ── Cross-machine notify (ntfy) ────────────────────────────────────
  // Thin send: POST a message to an ntfy topic so an agent/human on another
  // machine (subscribed to that topic) gets it. Topic resolves from explicit
  // arg → the project's ntfyTopic (by id or caller cwd). Default server
  // ntfy.sh; self-hosted works via `server`.
  app.post('/api/notify', requireAuth, async (req: Request, res: Response) => {
    const db = getDb()
    const body = req.body as {
      projectId?: string | null
      topic?: string
      message?: string
      title?: string
      server?: string
      priority?: number
    }
    if (!body.message) return void res.status(400).json({ error: 'message required' })
    let topic = body.topic?.trim()
    if (!topic) {
      let domainId: string | null = body.projectId ?? null
      if (domainId == null) {
        const callerCwd = req.header('x-hormesis-source-cwd')
        if (callerCwd) {
          domainId = openProjectIdForCwd(callerCwd) ?? domainId
        }
      }
      const project = domainId ? db.select().from(domains).where(eq(domains.id, domainId)).get() : null
      topic = project?.ntfyTopic?.trim() || undefined
    }
    if (!topic) {
      return void res.status(400).json({ error: 'no topic — set the project ntfy topic or pass `topic`' })
    }
    const server = (body.server?.trim() || 'https://ntfy.sh').replace(/\/+$/, '')
    // SSRF guard: `server` is agent-controlled. Validate scheme + resolve the
    // host and reject loopback/link-local/private targets so a poisoned agent
    // can't turn notify into an outbound POST primitive against cloud metadata
    // (169.254.169.254) or internal services. redirect:'manual' below stops a
    // 3xx→metadata bypass.
    const guard = await assertSafeNotifyServer(server)
    if (!guard.ok) return void res.status(400).json({ ok: false, error: guard.error })
    try {
      const headers: Record<string, string> = {}
      // Strip CR/LF so a title can't inject extra headers.
      if (body.title) headers.Title = String(body.title).replace(/[\r\n]+/g, ' ')
      if (body.priority) headers.Priority = String(body.priority).replace(/[^0-9]/g, '')
      const r = await fetch(`${server}/${encodeURIComponent(topic)}`, {
        method: 'POST',
        body: body.message,
        headers,
        redirect: 'manual',
      })
      if (!r.ok) return void res.status(502).json({ ok: false, error: `ntfy responded ${r.status}` })
      res.json({ ok: true, topic, server })
    } catch (err) {
      res.status(502).json({ ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  })

  // ── Founder daily log: agent auto-capture ──────────────────────────
  // An agent appends a line to the founder's daily log (defaults to today,
  // pre-ticked done — "I shipped X"). Mirrors the renderer DAILY_ADD path.
  app.post('/api/daily/add', requireAuth, (req: Request, res: Response) => {
    if (!FEATURES.daily) return void res.status(404).json({ error: 'daily feature disabled' })
    const db = getDb()
    const body = req.body as { text?: string; date?: string; done?: boolean }
    if (!body.text) return void res.status(400).json({ error: 'text required' })
    // Validate the date round-trips to a REAL calendar day (the regex alone
    // admits 2026-13-45, which would silently never surface in the UI). Checked
    // in LOCAL time — toISOString() would shift the day for non-UTC zones.
    let date = todayLocal()
    if (/^\d{4}-\d{2}-\d{2}$/.test(body.date ?? '')) {
      const [y, m, d] = (body.date as string).split('-').map(Number)
      const dt = new Date(y, m - 1, d)
      if (dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d) date = body.date as string
    }
    const now = new Date().toISOString()
    // The day log has no project column, so identity here means ATTRIBUTION:
    // which agent logged this. Null until now, which is why the human couldn't
    // tell who did what.
    const caller = resolveCallerContext(req)
    const done = body.done !== false // agents log accomplishments; default done
    const existing = db
      .select()
      .from(dailyTodos)
      .where(eq(dailyTodos.date, date))
      .all()
    const id = uuid()
    db.insert(dailyTodos).values({
      id,
      date,
      text: body.text,
      done,
      position: existing.reduce((m, r) => Math.max(m, r.position), -1) + 1,
      source: 'agent',
      sourceAgentId: caller.tabId,
      completedAt: done ? now : null,
      createdAt: now,
    }).run()
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.DAILY_CHANGED)
    res.json({ ok: true, id, date })
  })

  // ── Workspace timeline aggregator ──────────────────────────────────

  app.get('/api/timeline', async (req: Request, res: Response) => {
    const pastDays = req.query.pastDays ? Number(req.query.pastDays) : undefined
    const futureDays = req.query.futureDays ? Number(req.query.futureDays) : undefined
    const { aggregateWorkspaceTimeline } = await import('./workspace-timeline')
    const events = await aggregateWorkspaceTimeline({ pastDays, futureDays })
    res.json(events)
  })

  // ── Git status ─────────────────────────────────────────────────────

  app.get('/api/projects/:projectId/git', async (req: Request, res: Response) => {
    const db = getDb()
    const project = db.select().from(domains).where(eq(domains.id, req.params.projectId)).get()
    if (!project?.projectPath) return void res.status(404).json({ error: 'project not found or has no projectPath' })
    const { getGitStatus } = await import('./git-status')
    const status = await getGitStatus(project.projectPath, { force: req.query.force === 'true' })
    res.json({ status })
  })

  // Issues for a project — provider-generic (GitHub via gh today). Returns
  // an IssueListResult that carries its own ok/reason so the renderer can show
  // a friendly empty-state (not-a-repo / gh-missing / not-authed) instead of a
  // hard error. Read by the `issues` view pane + the workspace.issues.list MCP
  // tool. Auth-gated like the rest of the project endpoints.
  app.get('/api/projects/:projectId/issues', requireAuth, async (req: Request, res: Response) => {
    const db = getDb()
    const project = db.select().from(domains).where(eq(domains.id, req.params.projectId)).get()
    if (!project) return void res.status(404).json({ ok: false, reason: 'no-provider', issues: [] })
    const stateRaw = String(req.query.state ?? 'open')
    const state = stateRaw === 'closed' || stateRaw === 'all' ? stateRaw : 'open'
    const limit = Math.min(Math.max(Number(req.query.limit ?? 100) || 100, 1), 300)
    const { listIssuesForProject } = await import('./issues')
    const result = await listIssuesForProject({
      projectPath: project.projectPath ?? null,
      state,
      limit,
      force: req.query.force === 'true',
    })
    res.json(result)
  })

  // ── Railway ────────────────────────────────────────────────────────

  app.get('/api/projects/:projectId/railway/status', async (req: Request, res: Response) => {
    const { getStatus } = await import('./railway')
    const project = getDb().select().from(domains).where(eq(domains.id, req.params.projectId)).get()
    if (!project?.railwayProjectId || !project.railwayServiceId) {
      return void res.json({ status: null })
    }
    try {
      const status = await getStatus({
        projectId: project.railwayProjectId,
        serviceId: project.railwayServiceId,
        environmentId: project.railwayEnvironmentId,
      })
      res.json({ status })
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  app.get('/api/projects/:projectId/railway/deployments', async (req: Request, res: Response) => {
    const { listDeployments } = await import('./railway')
    const project = getDb().select().from(domains).where(eq(domains.id, req.params.projectId)).get()
    if (!project?.railwayProjectId || !project.railwayServiceId) return void res.json([])
    try {
      const deployments = await listDeployments({
        projectId: project.railwayProjectId,
        serviceId: project.railwayServiceId,
        environmentId: project.railwayEnvironmentId,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
      })
      res.json(deployments)
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  app.post('/api/projects/:projectId/railway/link', requireAuth, async (req: Request, res: Response) => {
    const body = req.body as {
      railwayProjectId?: string | null
      railwayServiceId?: string | null
      railwayEnvironmentId?: string | null
    }
    // RC F3: the write is railway-link.ts's, which a public build refuses (no stored Railway id changes there).
    const linked = (await import('./railway-link')).linkRailwayProject(req.params.projectId, {
      railwayProjectId: body.railwayProjectId ?? null,
      railwayServiceId: body.railwayServiceId ?? null,
      railwayEnvironmentId: body.railwayEnvironmentId ?? null,
    })
    if (!linked.ok) return void res.status(403).json({ error: linked.error })
    res.json({ ok: true })
  })

  app.get('/api/railway/projects', async (_req: Request, res: Response) => {
    const { listProjects } = await import('./railway')
    try {
      const projects = await listProjects()
      res.json(projects)
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  // ── Claude process control ─────────────────────────────────────────
  // Used by the workspace MCP server so an agent can enumerate every
  // `claude` CLI running on the host (typically in iTerm tabs outside
  // the workspace) and kill them after migrating their conversations
  // into in-app panes.

  app.get('/api/claude/processes', async (_req: Request, res: Response) => {
    // Routed through the adapter registry so we return tagged processes
    // for every known agent (claude + codex + future), not just claude.
    const { listActiveAgentProcesses } = await import('./agent-adapters')
    // SEC-3: who each process is, never its command line.
    res.json((await listActiveAgentProcesses()).map(processIdentity))
  })

  // Generic agent processes endpoint — same data, named more honestly
  // for callers that aren't claude-flavored (e.g. the MCP server's
  // workspace.claude.list tool that handles all agent kinds).
  app.get('/api/agents/processes', async (_req: Request, res: Response) => {
    const { listActiveAgentProcesses } = await import('./agent-adapters')
    res.json((await listActiveAgentProcesses()).map(processIdentity))
  })

  // ── Project mutations (used by MCP tools that mirror the right-click menu) ──

  app.patch('/api/projects/:projectId', requireAuth, async (req: Request, res: Response) => {
    const db = getDb()
    const body = req.body as Record<string, unknown>
    const updates: Record<string, unknown> = { updatedAt: new Date().toISOString() }
    const allowed: Array<keyof typeof body> = [
      'name', 'description', 'projectPath', 'defaultPaneKind', 'defaultSshHost',
      'defaultTmuxSession', 'muteToasts', 'pinOrder', 'isActive', 'ntfyTopic',
    ]
    for (const k of allowed) {
      if (k in body) updates[String(k)] = body[k]
    }
    if (Object.keys(updates).length === 1) {
      return void res.status(400).json({ error: 'no recognised fields to update' })
    }
    db.update(domains).set(updates).where(eq(domains.id, req.params.projectId)).run()
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(IPC.DOMAINS_UPDATED)
    }
    res.json({ ok: true })
  })

  app.patch('/api/projects/:projectId/color', requireAuth, async (req: Request, res: Response) => {
    const db = getDb()
    const colorId = (req.body as { colorId?: string | null }).colorId ?? null
    db.update(domains)
      .set({ colorId, updatedAt: new Date().toISOString() })
      .where(eq(domains.id, req.params.projectId))
      .run()
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(IPC.DOMAINS_UPDATED)
    }
    res.json({ ok: true, colorId })
  })

  app.post('/api/projects/:projectId/icon/detect', requireAuth, async (req: Request, res: Response) => {
    const db = getDb()
    const project = db.select().from(domains).where(eq(domains.id, req.params.projectId)).get()
    if (!project?.projectPath) {
      return void res.status(400).json({ ok: false, error: 'project has no projectPath' })
    }
    const { detectProjectIcon } = await import('./project-icon')
    const dataUrl = await detectProjectIcon(project.projectPath)
    if (dataUrl) {
      db.update(domains)
        .set({ iconDataUrl: dataUrl, updatedAt: new Date().toISOString() })
        .where(eq(domains.id, project.id))
        .run()
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send(IPC.DOMAINS_UPDATED)
      }
    }
    res.json({ ok: !!dataUrl, dataUrl })
  })

  // Manually set a project's icon from an arbitrary image file path. The
  // escape hatch for repos whose logo isn't at a conventional scan path.
  app.post('/api/projects/:projectId/icon', requireAuth, async (req: Request, res: Response) => {
    const db = getDb()
    const body = req.body as { path?: string }
    if (!body.path || typeof body.path !== 'string') {
      return void res.status(400).json({ ok: false, error: 'path (string) required' })
    }
    const project = db.select().from(domains).where(eq(domains.id, req.params.projectId)).get()
    if (!project) return void res.status(404).json({ ok: false, error: 'project not found' })
    const { iconDataUrlFromFile } = await import('./project-icon')
    const dataUrl = await iconDataUrlFromFile(body.path)
    if (!dataUrl) {
      return void res.status(400).json({ ok: false, error: 'unreadable / unsupported / too large (>256KB)' })
    }
    db.update(domains)
      .set({ iconDataUrl: dataUrl, updatedAt: new Date().toISOString() })
      .where(eq(domains.id, project.id))
      .run()
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(IPC.DOMAINS_UPDATED)
    }
    res.json({ ok: true })
  })

  app.post('/api/claude/kill', requireAuth, async (req: Request, res: Response) => {
    const pid = Number((req.body as { pid?: number })?.pid)
    if (!Number.isFinite(pid) || pid <= 0) {
      res.status(400).json({ error: 'pid required' })
      return
    }
    const { killClaudeProcess } = await import('./claude-discovery')
    const ok = killClaudeProcess(pid)
    res.json({ ok })
  })

  // ── Project scanner ────────────────────────────────────────────────

  app.get('/api/scan', async (req: Request, res: Response) => {
    const root = req.query.root ? String(req.query.root) : undefined
    const maxDepth = req.query.maxDepth ? Number(req.query.maxDepth) : undefined
    const { scanForProjects } = await import('./project-scanner')
    const found = await scanForProjects({ root, maxDepth })
    res.json(found)
  })

  app.get('/api/tasks/search', (req: Request, res: Response) => {
    if (!FEATURES.tasks) return void res.status(404).json({ error: 'tasks feature disabled' })
    const db = getDb()
    const q = String(req.query.q ?? '').toLowerCase()
    if (!q) return void res.json([])
    const projectId = req.query.projectId as string | undefined
    let queryBuilder = db.select().from(tasks).where(like(sql`LOWER(${tasks.title})`, `%${q}%`))
    if (projectId) {
      queryBuilder = db
        .select()
        .from(tasks)
        .where(sql`LOWER(${tasks.title}) LIKE ${`%${q}%`} AND ${tasks.domainId} = ${projectId}`)
    }
    res.json(queryBuilder.limit(50).all())
  })

  // ── Workspace Health (founder.140) ───────────────────────────────────
  // What is broken in the harness right now, with evidence and actions, so a
  // coordinator can self-heal instead of polling five tools. Mutating actions
  // dry-run unless apply:true; human-only actions (restart) are refused here.
  // Host governor: the latest sample, sticky level and refusals (read-only).
  app.get('/api/host', requireAuth, async (req: Request, res: Response) => {
    const q = req.query as Record<string, string | undefined>
    if (q.refresh === 'true') await hostGovernor().sample().catch(() => undefined)
    res.json(hostGovernor().current())
  })

  app.get('/api/health/findings', requireAuth, async (req: Request, res: Response) => {
    try {
      const q = req.query as Record<string, string | undefined>
      const report = q.refresh === 'true' || workspaceHealth().report().evaluatedAt === 0
        ? await workspaceHealth().evaluate()
        : workspaceHealth().report()
      res.json(filterHealthReport(report, { severity: q.severity, invariant: q.invariant, compact: q.compact === 'true' }))
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  app.post('/api/health/clear-stale-limit', requireAuth, async (req: Request, res: Response) => {
    try {
      const { clearStaleLimitNoticeLive } = await import('./limit-stop-host')
      const result = await clearStaleLimitNoticeLive(req.body?.paneId, callerSession(req))
      res.status(result.status).json(result)
    } catch (err) { res.status(500).json({ ok: false, error: String(err) }) }
  })

  app.post('/api/health/act', requireAuth, async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { findingId?: unknown; action?: unknown; apply?: unknown; planId?: unknown; paneIds?: unknown }
    if (typeof body.findingId !== 'string' || typeof body.action !== 'string') {
      return void res.status(400).json({ error: 'findingId and action (an action id or kind from workspace.health.list) are required' })
    }
    try {
      const result = await workspaceHealth().act(body.findingId, body.action, {
        apply: body.apply === true, via: 'mcp', callerSessionId: callerSession(req),
        planId: typeof body.planId === 'string' ? body.planId : undefined,
        paneIds: Array.isArray(body.paneIds) ? body.paneIds.filter((x): x is string => typeof x === 'string') : undefined,
      })
      res.status(result.ok ? 200 : 409).json(result)
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  // ── Agent GC + "Waiting on others" (D15) ─────────────────────────────
  // Dry run by default. A real prune needs the planId and an explicit subset of
  // the paneIds that dry run proposed; agent-gc re-checks every exclusion
  // against a fresh snapshot immediately before each suspend/close.
  setGcSnapshotSource(liveGcSnapshot)
  app.post('/api/agents/prune', requireAuth, async (req: Request, res: Response) => {
    try {
      const { status, body } = await handlePruneRequest(req.body, callerSession(req))
      res.status(status).json(body)
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  app.get('/api/agents/waiting-on', requireAuth, async (req: Request, res: Response) => {
    try {
      res.json(await handleWaitingOnRequest(typeof req.query.paneId === 'string' ? req.query.paneId : undefined))
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  // ── Pane archive (founder.139) ────────────────────────────────────────
  // Archived panes hold no PTY. `archive` is a dry run unless dryRun:false:
  // without paneIds it previews the policy (Will archive / Keeping / Archived
  // recently, with a planId); with paneIds it reports what would happen to
  // those panes. A real run takes a planId + paneIds from a preview, or
  // paneIds alone (every hard keep still holds, re-checked before each act).
  app.post('/api/agents/archive', requireAuth, async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { paneIds?: unknown; dryRun?: unknown; planId?: unknown; projectId?: unknown; overrideKeep?: unknown; reason?: unknown; keepUndelivered?: unknown }
    const override = typeof archiveOverride === 'function' ? archiveOverride(body, callerSession(req)) : { ok: true as const, waive: undefined }
    if (!override.ok) return void res.status(override.status).json({ error: override.error, code: 'bad-override' })
    const given = Array.isArray(body.paneIds) && body.paneIds.every((id) => typeof id === 'string') ? (body.paneIds as string[]) : undefined
    if (body.paneIds !== undefined && !given) return void res.status(400).json({ error: 'paneIds must be string[]' })
    if (given && given.length > 64) return void res.status(400).json({ error: 'at most 64 panes per call' })
    // 357: each a full pane id or a unique prefix; any unknown or ambiguous one refuses the call (pane-ref.ts).
    const refs = given?.length ? resolvePaneIds(given, tabStore.list()) : undefined
    if (refs && !refs.ok) return void res.status(refs.status).json({ error: refs.error, code: refs.code })
    const paneIds = refs?.ok ? refs.paneIds : given
    try {
      if (body.dryRun !== false) {
        if (paneIds?.length) return void res.json({ dryRun: true, panes: await evaluateArchivePanes(paneIds, 'agent', callerSession(req), undefined, override.waive) })
        return void res.json({ dryRun: true, ...(await previewArchive({ projectId: typeof body.projectId === 'string' ? body.projectId : undefined, callerSessionId: callerSession(req) })) })
      }
      if (!paneIds?.length) return void res.status(400).json({ error: 'dryRun:false requires paneIds (and optionally the planId of a preview)' })
      if (typeof body.planId === 'string') {
        const result = await runArchivePlan({ planId: body.planId, paneIds })
        return void res.status(result.ok ? 200 : 409).json({ dryRun: false, ...result })
      }
      res.json({ dryRun: false, ok: true, results: await archivePanesNow(paneIds, 'agent', callerSession(req), undefined, override.waive, override.keepUndelivered) })
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  app.post('/api/agents/unarchive', requireAuth, (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { paneIds?: unknown }
    if (!Array.isArray(body.paneIds) || !body.paneIds.length || !body.paneIds.every((id) => typeof id === 'string')) {
      return void res.status(400).json({ error: 'paneIds (string[]) required' })
    }
    // Fired from main: over the API nobody may be looking at the pane, so its
    // resume must not wait for a renderer mount.
    res.json({ results: unarchivePanes(body.paneIds as string[], { fire: true }) })
  })

  app.post('/api/agents/keep-alive', requireAuth, (req: Request, res: Response) => {
    const { status, body } = handleKeepAliveRequest(req.body, callerSession(req))
    res.status(status).json(body)
  })

  app.get('/api/agents/archived-counts', requireAuth, (_req: Request, res: Response) => {
    res.json(archivedCounts())
  })

  app.get('/api/agents/prune/closed', requireAuth, async (_req: Request, res: Response) => {
    try {
      res.json({ closed: await listClosedAgents() })
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  // ── Claude plan usage (opt-in statusLine transport) ──────────────────
  // Readings from <userData>/claude-statusline.js: numeric rate_limits windows,
  // session id and timestamp only. Rejected (409) unless the human enabled
  // "Show Claude plan usage"; enabling itself is renderer IPC, never HTTP.
  app.post('/api/claude-plan-usage', requireAuth, createClaudePlanUsageHandler(claudePlanUsage, getClaudePlanUsageSync, () => {
    // A new plan reading may put an account over the automatic-move threshold.
    void import('./accounts/autoswitch-host').then((m) => m.scheduleAutoSwitchEvaluation()).catch(() => undefined)
  }))

  // ── Claude context window (191) ──────────────────────────────────────
  // The statusLine script forwards the window Claude Code reports for the
  // session (numbers only). Context caps set a threshold only for sessions
  // with a reported window; nothing here is estimated.
  app.post('/api/claude-context-window', requireAuth, createContextWindowHandler())

  // Bind to loopback only — never expose to LAN.
  server = app.listen(PORT, '127.0.0.1', () => {
    logger.info(`HTTP API listening at http://127.0.0.1:${PORT}`)
  })
}

export function stopApiServer(): void {
  stopAutoReplies()
  stopObligationRuntime()
  if (server) {
    server.close()
    server = null
  }
}
