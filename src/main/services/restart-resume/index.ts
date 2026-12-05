/**
 * Restart-resume wiring: the live stores around the one service. Started
 * from main once tabs and PTYs exist; the boot scan waits its own delay.
 */
import { app, BrowserWindow } from 'electron'
import { join } from 'path'
import { beginLaunchGeneration, readLaunchGeneration, stampLaunchGeneration, invalidateLaunchGeneration, HEARTBEAT_MS, type ActiveTurn, type LaunchBoundary } from './launch-generation'
import { classifyClaudeTail, classifyCodexTail } from './transcript-tail'
import { stat } from 'fs/promises'
import { IPC } from '../../../shared/ipc-channels'
import type { InterruptedReport } from '../../../shared/restart-resume'
import { getLogger } from '../logger'
import { deliverBrief } from '../agent-graph/brief-delivery'
import { transcriptTargetForPane, watchAgentTranscript } from '../agent-receipt'
import type { SubmitOutcome } from './service'
import { pushToast } from '../toast'
import { ptyManager } from '../pty-manager'
import { tabStore } from '../tab-store'
import { getRestorePrefsSync } from '../settings'
import { readConversationTail, resolveConversationPath } from '../conversation-tail'
import { resolveCodexRolloutPath } from '../codex-discovery'
import { getProcessStartedAt, runHealthSnapshot, listRunsForRestore, markOrphanedRun, recoverRun, restoreRunHistory, resumeNeeds, resumeRun } from '../agent-graph/runner'
import { permaBindingOf } from '../perma-agents/host'
import { FEATURES } from '../../../shared/feature-flags'
import { RestartResumeService, TAIL_WINDOWS, type RestartResumeDeps, type RestorePane } from './service'

const logger = getLogger('restart-resume')
const MIN = 60_000
/** Inbox source tag for a Continue, so a waiting one is never queued twice. */
export const CONTINUE_SOURCE = 'restart-resume'

let service: RestartResumeService | null = null
let launchRecorded = false
let previousBoundary: LaunchBoundary | null = null
let launchPath: string | null = null
let heartbeatTimer: ReturnType<typeof setInterval> | null = null
let heartbeatBusy = false
let launchStopped = false
let heartbeatFailed = false
let heartbeatNow = () => Date.now()
let activeTools: ActiveTurn[] = []
/** Main calls this after DB init, BEFORE restore. A missed scan still consumes
 * every older turn. The heartbeat never imports restored history as new work. */
export function initializeRestartResumeLaunch(opts: { now?: () => number } = {}): void {
  if (launchRecorded) return
  launchRecorded = true
  heartbeatNow = opts.now ?? (() => Date.now())
  launchPath = join(app.getPath('userData'), 'restart-resume-launch.json')
  const previous = readLaunchGeneration(launchPath)
  const boot = beginLaunchGeneration(launchPath, getProcessStartedAt(), line => logger.info(line))
  previousBoundary = boot === previous?.bootAt ? previous : null
  // 538 S1: 327's v2 stamps predate livePanes. Both older fields prove prior liveness;
  // an explicit empty livePanes in a newer stamp must still restore nobody.
  if (previousBoundary && previousBoundary.livePanes === undefined) {
    previousBoundary = { ...previousBoundary, livePanes: [...new Set([
      ...(previousBoundary.workingPanes ?? []), ...previousBoundary.activeTurns.map(turn => turn.paneId),
    ])] }
  }
  heartbeatTimer = setInterval(() => { void heartbeat() }, HEARTBEAT_MS)
  heartbeatTimer.unref?.()
}

/** 265: what the previous launch recorded at its last stamp, for restore to bring mid-work agents back live.
 *  Null when that launch left no valid boundary (first launch after an upgrade from a pre-v2 build, a crash
 *  that failed its stamp): panes stay asleep until explicitly requested. */
export function previousLaunchRestoreEvidence(): { quitAt: number; working: Set<string>; turnCut: Set<string>; live?: Set<string>; queued: Set<string> } | null {
  if (!previousBoundary) return null
  return {
    quitAt: previousBoundary.lastAliveAt,
    live: previousBoundary.livePanes === undefined ? undefined : new Set(previousBoundary.livePanes),
    working: new Set(previousBoundary.workingPanes ?? []),
    turnCut: new Set(previousBoundary.activeTurns.map(t => t.paneId)),
    // 669 (rule 7): panes waiting for a live slot at the stamp.
    queued: new Set(previousBoundary.queuedPanes ?? []),
  }
}

/**
 * 669 (rule 7) r2: every slot request still outstanding at the stamp, until it is admitted or the pane closes:
 *  - a pane of ANY agent kind the live-agent budget holds now (Antigravity included: the restore list leaves it out);
 *  - a pane this boot restored as queued at the last quit whose startup turn has not opened its PTY yet (no snapshot):
 *    its request carries over to the next stamp, or a second quit while it waited lost it.
 * A pane that started (a snapshot not `queued`), went to sleep (archived) or closed drops out.
 */
function queuedCensus(): string[] {
  const out = new Set<string>()
  const agents = tabStore.listActiveAgentPanes()
  for (const p of agents) if (ptyManager.getMoveSnapshot(p.sessionId)?.state === 'queued') out.add(p.paneId)
  const carried = new Set(previousBoundary?.queuedPanes ?? [])
  if (carried.size) {
    for (const p of agents) {
      if (!carried.has(p.paneId) || out.has(p.paneId)) continue
      const archived = tabStore.findPaneById(p.paneId)?.leaf.archived
      if (!archived && !ptyManager.getMoveSnapshot(p.sessionId)) out.add(p.paneId)
    }
  }
  return [...out]
}

function runningTurns(): ActiveTurn[] {
  const boot = getProcessStartedAt()
  const panes = new Map(listRestorePanes().filter(p => !p.archived && ptyManager.getMoveSnapshot(p.sessionId)).map(p => [p.paneId, p]))
  const out: ActiveTurn[] = []
  for (const run of runHealthSnapshot()) {
    if (run.finished || run.interrupted) continue
    for (const node of run.nodes) {
      const cutAt = Math.max(node.briefedAt ?? 0, node.resumedAt ?? 0)
      const pane = node.paneId ? panes.get(node.paneId) : undefined
      // An unrestarted node restored by recover() is still structurally
      // running, but its old brief must NEVER re-arm an earlier interruption.
      if (!pane || node.state !== 'running' || node.undelivered || cutAt < boot) continue
      out.push({ kind: 'graph', paneId: pane.paneId, conversationId: pane.conversationId, cutAt, runId: run.runId, nodeId: node.nodeId })
    }
  }
  return out
}

function stamp(): void {
  if (!launchPath || heartbeatFailed) return
  try {
    const panes = new Map(listRestorePanes().filter(p => !p.archived && ptyManager.getMoveSnapshot(p.sessionId)).map(p => [p.paneId, p]))
    const tools = activeTools.filter(t => panes.get(t.paneId)?.conversationId === t.conversationId)
    // 265: who was mid-turn — the one live fact a restart otherwise loses (journals are all flushed at quit).
    // Advisory for restore only: an unreadable state map records nobody working, never disables auto-continue.
    let states: Record<string, string> = {}
    try { states = ptyManager.getAgentStates?.(heartbeatNow()) ?? {} } catch { /* nobody recorded working */ }
    const live = [...panes.values()].filter(p => {
      const snap = ptyManager.getMoveSnapshot(p.sessionId)
      return snap && !snap.suspended && snap.state !== 'gone'
    }).map(p => p.paneId)
    const working = [...panes.values()].filter(p => live.includes(p.paneId) && states[p.sessionId] === 'working').map(p => p.paneId)
    // 669 (rule 7): a pane the live-agent budget holds reads suspended (its launch is deferred), so it is neither live
    // nor working; without its own list the restart left it asleep for good.
    const queued = queuedCensus()
    if (stampLaunchGeneration(launchPath, getProcessStartedAt(), heartbeatNow(), [...runningTurns(), ...tools], line => logger.info(line), working, live, queued)) return
  } catch {
    logger.info('heartbeat evidence unavailable; automatic continue disabled')
    invalidateLaunchGeneration(launchPath, getProcessStartedAt())
  }
  heartbeatFailed = true
  previousBoundary = null
  if (heartbeatTimer) clearInterval(heartbeatTimer)
  heartbeatTimer = null
}

async function heartbeat(): Promise<void> {
  if (heartbeatBusy || launchStopped || heartbeatFailed) return
  heartbeatBusy = true
  try {
    const tools: ActiveTurn[] = []
    for (const pane of listRestorePanes()) {
      if (pane.archived || !pane.conversationId || !ptyManager.getMoveSnapshot(pane.sessionId)) continue
      try {
        const path = await transcriptPath(pane)
        if (!path) continue
        for (const bytes of TAIL_WINDOWS) {
          const tail = await readConversationTail(path, bytes)
          const v = (pane.kind === 'codex' ? classifyCodexTail : classifyClaudeTail)(tail.lines)
          if (v.cut && v.toolInFlight && v.lastAt != null && v.lastAt >= getProcessStartedAt()) {
            tools.push({ kind: 'tool', paneId: pane.paneId, conversationId: pane.conversationId, cutAt: v.lastAt })
          }
          if (v.lastAt != null || !tail.omitted) break
        }
      } catch { /* no exception grant for unreadable tool evidence */ }
    }
    // A slow disk read completing after quit must never overwrite its stamp.
    if (launchStopped || heartbeatFailed) return
    activeTools = tools
    stamp()
  } catch { activeTools = []; stamp() }
  finally { heartbeatBusy = false }
}

/** Synchronous for Windows session-end too. Long tools are in the cached
 * heartbeat; new work in its 30-second gap qualifies by recent event time.
 * Graph running state is read fresh. No OS event waits on transcript I/O. */
export function stampRestartResumeQuit(): void {
  if (launchStopped) return
  launchStopped = true
  if (heartbeatTimer) clearInterval(heartbeatTimer)
  heartbeatTimer = null
  service?.stop()
  stamp()
}
// The inbox can be empty while a transcript receipt is still outstanding.
const confirming = new Set<string>()
const resumedSessions = new Map<string, string>()

function submitContinue(sessionId: string, text: string, meta?: { stillWanted?: () => boolean }): SubmitOutcome {
  const pane = listRestorePanes().find(p => p.sessionId === sessionId)
  const paneId = pane?.paneId ?? sessionId
  const leaf = pane && tabStore.findPaneById(pane.paneId)?.leaf
  const liveId = () => (pane && tabStore.findPaneById(pane.paneId)?.leaf.sessionId) || sessionId
  const transcript = transcriptTargetForPane(leaf && { ...leaf, kind: pane!.kind }, undefined,
    id => tabStore.listActiveAgentPanes().filter((p): p is typeof p & { kind: 'claude' | 'codex' } => p.kind !== 'antigravity').some(p => p.paneId !== paneId && p.claudeSessionId === id))
  let decide!: (r: Awaited<SubmitOutcome['decided']>) => void
  let reject!: (err: unknown) => void
  const decided = new Promise<Awaited<SubmitOutcome['decided']>>((yes, no) => { decide = yes; reject = no })
  let last: Awaited<SubmitOutcome['delivery']> = { typed: false, submitted: false }
  let output: ((data: string) => void) | undefined
  let untap = () => {}
  confirming.add(paneId)
  const brief = deliverBrief({
    tapAgentOutput: (_id, cb) => { output = cb; return () => untap() },
    clearUnsubmittedPaste: (_id, at) => ptyManager.clearUnsubmittedPaste(liveId(), at),
    typeSubmitWithResult: async (_id, body) => {
      try {
        const handle = ptyManager.queueInput(liveId(), body, { source: CONTINUE_SOURCE, stillWanted: meta?.stillWanted })
        // queueInput wakes archived panes synchronously and remaps their PTY.
        resumedSessions.set(sessionId, liveId())
        untap(); untap = output ? ptyManager.tapAgentOutput(liveId(), output) : () => {}
        void handle.decided.then(d => {
          logger.info(`continue ${paneId}: inbox ${d.parked ? 'parked' : 'admitted to readiness gate'}${d.reason ? ': ' + d.reason : ''}`)
          decide(d)
        }, reject)
        const result = await handle.delivery
        last = result
        logger.info(`continue ${paneId}: PTY typed=${result.typed} submitted=${result.submitted} method=${result.method}; awaiting transcript receipt`)
        if (result.withdrawn || result.leftInComposer || result.interruptedByHuman || result.heldForHuman) {
          const err = new Error('continue waits for the human or was withdrawn')
          err.name = 'AgentNotReadyError'
          throw err
        }
        return result
      } catch (err) { reject(err); throw err }
    },
  }, { sessionId, text, transcript, watch: watchAgentTranscript })
  const delivery = brief.outcome.then(outcome => {
    logger.info(`continue ${paneId}: ${outcome.status}, attempts=${outcome.attempts}: ${outcome.detail}`)
    return { ...last,
    confirmation: outcome.status === 'confirmed' ? 'confirmed' as const : 'unconfirmed' as const,
    detail: outcome.status === 'confirmed' ? 'continue confirmed in the agent transcript'
      : outcome.status === 'unconfirmed' || outcome.status === 'unverifiable' ? `continue not confirmed: ${outcome.detail}`
      : outcome.detail,
    }
  }).finally(() => confirming.delete(paneId))
  // decided may return before delivery; its observer is installed by the service.
  void delivery.catch(() => {})
  return { decided, delivery }
}

/** Live agent panes plus the ones this boot's restore archived: everything
 *  that was open before the restart. */
function listRestorePanes(): RestorePane[] {
  const bootAt = getProcessStartedAt()
  const out: RestorePane[] = []
  for (const p of tabStore.listActiveAgentPanes().filter((p): p is typeof p & { kind: 'claude' | 'codex' } => p.kind !== 'antigravity')) {
    out.push({ paneId: p.paneId, sessionId: p.sessionId, tabId: p.tabId, projectId: p.domainId, group: p.group, kind: p.kind, title: p.displayName, conversationId: (p.kind === 'claude' ? p.claudeSessionId : p.codexSessionId) ?? null, archived: false, ...permaOf(p.paneId) })
  }
  for (const p of tabStore.listArchivedAgentPanes().filter((p): p is typeof p & { kind: 'claude' | 'codex' } => p.kind !== 'antigravity')) {
    if (p.archivedAt < bootAt - MIN) continue
    out.push({ paneId: p.paneId, sessionId: p.sessionId, tabId: p.tabId, projectId: p.domainId, group: p.group, kind: p.kind, title: p.displayName, conversationId: (p.kind === 'claude' ? p.claudeSessionId : p.codexSessionId) ?? null, archived: true, ...permaOf(p.paneId) })
  }
  return out
}

/** The pane's perma binding (founder.144). A bound pane whose definition
 *  cannot be read right now is still the supervisor's (`unknown`), never ours. */
function permaOf(paneId: string): { perma?: RestorePane['perma'] } {
  // G1 A2 r3: a public build runs no perma agent and starts no supervisor (perma-agents/host.ts), so a pane an older
  // build bound is an ordinary pane here: scanned, marked and continued like any other.
  if (!FEATURES.founderTools) return {}
  const id = tabStore.findPaneById(paneId)?.leaf.permaAgentId
  if (!id) return {}
  try {
    const binding = permaBindingOf(paneId)
    return { perma: { id, lifecycle: binding?.lifecycle ?? 'unknown' } }
  } catch {
    return { perma: { id, lifecycle: 'unknown' } }
  }
}

async function transcriptPath(pane: RestorePane): Promise<string | null> {
  const leaf = tabStore.findPaneById(pane.paneId)?.leaf
  if (!leaf) return null
  if (pane.kind === 'codex') return leaf.codexSessionId ? resolveCodexRolloutPath(leaf.codexRolloutPath, leaf.codexSessionId) : null
  return leaf.claudeSessionId ? resolveConversationPath({ sessionId: leaf.claudeSessionId, cwd: leaf.cwd }) : null
}

/** The app's service. `overrides` (tests only: an injected `now`) apply on first construction. */
export function restartResume(overrides: Partial<Pick<RestartResumeDeps, 'now'>> = {}): RestartResumeService {
  return (service ??= new RestartResumeService({
    ...overrides,
    bootAt: getProcessStartedAt,
    previousPaneWasLive: paneId => previousBoundary?.livePanes?.includes(paneId) === true,
    previousLaunchAt: () => previousBoundary?.bootAt ?? null,
    previousLastAliveAt: () => previousBoundary?.lastAliveAt ?? null,
    previousActiveTurns: () => previousBoundary?.activeTurns ?? [],
    prefs: getRestorePrefsSync,
    listPanes: listRestorePanes,
    paneFacts: (sessionId) => {
      const snap = ptyManager.getMoveSnapshot(sessionId)
      return snap ? { state: snap.state, draft: snap.draft } : null
    },
    readTail: async (pane, bytes) => {
      const path = await transcriptPath(pane)
      if (!path) return null
      const [st, tail] = await Promise.all([stat(path), readConversationTail(path, bytes)])
      return { ...tail, mtime: st.mtimeMs }
    },
    // The draft inbox (WS-027): typed only into an untouched composer, through
    // the readiness gate with the last-moment key guard; otherwise parked
    // behind the pane's chip. `source` lets the inbox items be recognised.
    submit: submitContinue,
    turnSeenAt: (sessionId) => ptyManager.agentTurnSeenAt(resumedSessions.get(sessionId) ?? sessionId),
    // 154: auto-continue is on by default, so it must not be silent when it fails — one toast per pass, only then.
    notifyRefused: (refused) => pushToast({
      severity: 'warn',
      title: refused.length === 1 ? `${refused[0].title} could not be continued after the restart` : `${refused.length} agents could not be continued after the restart`,
      detail: `${refused.slice(0, 3).map((r) => `${r.title}: ${r.detail}`).join(' · ')}${refused.length > 3 ? ' …' : ''} — Workspace Health lists them with Continue.${refused.some(r => r.detail.startsWith('continue not confirmed')) ? ' An unconfirmed continue may already have arrived; check the pane before sending another.' : ''}`,
      ttlMs: 12_000,
    }),
    // Every inbox item for the session, any source: the inbox keeps an item in
    // its queue while pty-manager holds it in the readiness gate, so in-flight
    // deliveries count too (founder.145 C1: a perma catch-up prompt waiting for
    // `claude --resume` to boot must never be followed by a "continue").
    pendingInput: (sessionId) => {
      try {
        const items = ptyManager.getInboxItems(sessionId)
        const paneId = listRestorePanes().find(p => p.sessionId === sessionId)?.paneId ?? sessionId
        const own = items.filter((i) => i.source === CONTINUE_SOURCE).length
        return { own: Math.max(own, confirming.has(paneId) ? 1 : 0), other: items.length - own }
      } catch { return { own: 0, other: 0 } }
    },
    graph: {
      listRuns: listRunsForRestore,
      // The scan decides who gets a turn; recovery here only remaps sessions.
      recover: (runId) => recoverRun(runId, { apply: true, resume: false }),
      resumeNeeds: (runId) => resumeNeeds(runId),
      resume: (runId, nodes, stillWanted) => resumeRun(runId, { apply: true, nodes, stillWanted }),
      orphan: markOrphanedRun,
    },
    publish: (report: InterruptedReport) => { for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.INTERRUPTED_UPDATED, report) },
    log: (line) => logger.info(line),
  }))
}

export function startRestartResume(opts: { bootDelayMs?: number } = {}): void {
  // Run history restores lazily elsewhere; the scan must see every run, so
  // the boot delay starts once it is in (or has failed — the scan then just
  // finds no runs). The startup scheduler starts this only after the working
  // agents are restored and painted, so it passes a short delay.
  void restoreRunHistory().catch(() => undefined).finally(() => { if (!launchStopped) restartResume().start(opts.bootDelayMs) })
}

export function stopRestartResume(): void {
  stampRestartResumeQuit()
  service?.stop()
}
