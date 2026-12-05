import { attentionMetrics } from '../attention-metrics'
import { setLimitNoticeListener } from '../limit-notice-events'
import { dismissLimitNotice, reconcileLimitNotices, setLimitHealthClearer, observeLimitStops } from '../limit-stop-host'
import { observeLoginStops } from '../login-stop-host'
/**
 * Workspace Health wiring: the live source, the live actions and the publisher
 * (renderer push, red toasts, `[health]` log line) around the one service.
 */
import { FEATURES } from '../../../shared/feature-flags'
import { app, BrowserWindow } from 'electron'
import { join } from 'path'
import { fileClearStore } from './clear-store'
import { IPC } from '../../../shared/ipc-channels'
import { publicHealthReport, type HealthReport } from '../../../shared/workspace-health'
import { getLogger } from '../logger'
import { ptyManager } from '../pty-manager'
import { tabStore } from '../tab-store'
import { pushToast } from '../toast'
import { interactions } from '../agent-interactions'
import { recoverRun, resumeRun } from '../agent-graph/runner'
import { handlePruneRequest } from '../agent-gc-host'
import { deliverQueueInput } from '../queue-input-deliver'
import { requestRelaunch } from '../restart-resume/teardown-intent'
import { restartResume } from '../restart-resume'
import { createHealthActions, undeliveredBriefFor, UNDELIVERED_BRIEF_MS } from './actions'
import { LiveHealthSource } from './live-source'
import { WorkspaceHealthService } from './service'
import { archiveRootLive, scratchGc } from '../scratch-gc/host'
import { refreshRetireReport, retireReport, runRetirePass } from '../retire-host'
import { getScratchGcPrefsSync, setRetirePrefs, setScratchGcPrefs } from '../settings'

const logger = getLogger('health')

let service: WorkspaceHealthService | null = null

/** 651: Clear all's rows survive a restart (`clear-store.ts`). */
const clearStore = fileClearStore(() => join(app.getPath('userData'), 'health', 'cleared.json'))

/**
 * 381: the report as THIS build's renderer may read it. A founder build gets it whole; a public build gets
 * `publicHealthReport` (plain wording, no path, no cleanup action). Every way the report reaches a window goes
 * through here: the push below and the two IPC reads in ipc/handlers.ts. Tools (/api/health) read the service.
 */
export const rendererHealthReport = (report: HealthReport): HealthReport => (FEATURES.founderTools ? report : publicHealthReport(report))

/** 579: the pane, only while it still reads hung. */
function hungPane(paneId: string): { tabId: string; title: string } | null {
  const found = tabStore.findPaneById(paneId)
  if (!found || ptyManager.getAgentStates()[found.leaf.sessionId] !== 'hung') return null
  return { tabId: found.tabId, title: found.leaf.userTitle ?? found.leaf.agentIdentity?.name ?? found.leaf.title ?? 'Agent' }
}

export function workspaceHealth(): WorkspaceHealthService {
  return (service ??= new WorkspaceHealthService(
    new LiveHealthSource(),
    createHealthActions({
      noticeReviewBatch: uncertain => interactions().noticeReviewBatch(uncertain),
      acknowledgeNotices: refs => interactions().acknowledgeNotices(refs),
      navigate: (target) => { for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.WINDOW_REQUEST_NAVIGATE, target) },
      openOverlay: (overlay) => { for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.WINDOW_OPEN_OVERLAY, { overlay }) },
      findPane: (ref) => {
        const found = (ref.paneId && tabStore.findPaneById(ref.paneId)) || (ref.sessionId && tabStore.findPaneBySessionId(ref.sessionId)) || null
        if (!found) return null
        return { tabId: found.tabId, paneId: found.leaf.id, sessionId: found.leaf.sessionId, domainId: tabStore.getTabDomainId(found.tabId) ?? null }
      },
      resumeRun,
      recoverRun,
      prune: (body, caller) => handlePruneRequest(body, caller),
      findInteraction: async (id) => interactions().get(id),
      paneActivity: (sessionId) => {
        const row = ptyManager.getHealthRows().find((r) => r.sessionId === sessionId)
        return row ? { state: row.state, lastHumanInputAt: row.lastHumanInputAt } : null
      },
      deliver: (input) => deliverQueueInput(input),
      nudgeRepaint: (sessionId) => ptyManager.nudgeRepaint(sessionId),
      restartPane: (target) => {
        // 571 r2: only the session Health checked; checked and killed in one synchronous step.
        if (tabStore.findPaneById(target.paneId)?.leaf.sessionId !== target.sessionId) return null
        tabStore.restartLeaf(target.tabId, target.paneId, { freshIfNoConversation: true })
        const leaf = tabStore.findPaneById(target.paneId)?.leaf
        return leaf && !leaf.spawnFailed ? leaf.sessionId : null
      },
      undeliveredBrief: async (paneId) => undeliveredBriefFor(await interactions().historySince(Date.now() - UNDELIVERED_BRIEF_MS), paneId),
      recheckNode: async () => (await import('../global-config-consent')).recheckNodeRuntime(),
      // Through the guarded quit path: the guard may ask about busy agents
      // and graph runs, and a cancelled quit must not arm a surprise relaunch;
      // a deferred one ("wait for runs") still relaunches when it goes through.
      relaunch: () => requestRelaunch(),
      continueInterrupted: (paneId) => restartResume().continue(paneId, 'health'),
      // 579: both read the state afresh: Restart must never end a turn that has come back since the finding was drawn.
      hungTitle: (paneId) => hungPane(paneId)?.title ?? null,
      restartHung: (paneId) => {
        const pane = hungPane(paneId)
        if (!pane) return false
        tabStore.restartLeaf(pane.tabId, paneId)
        return true
      },
      // 452: "Deliver all waiting" is each pane's own Deliver now (the chip's click), one pane after another.
      waitingAt: (sessionId) => {
        const found = tabStore.findPaneBySessionId(sessionId)
        if (!found) return null
        const title = tabStore.listActiveAgentPanes().find((p) => p.paneId === found.leaf.id)?.displayName ?? found.leaf.userTitle ?? found.leaf.id
        return { title, waiting: ptyManager.getInboxSnapshot()[sessionId]?.count ?? 0 }
      },
      deliverNow: (sessionId) => ptyManager.deliverInboxChecked(sessionId),
      answerFolderTrust: (sessionId) => ptyManager.answerFolderTrust(sessionId),
      interruptedTitle: (paneId) => restartResume().list().find((a) => a.paneId === paneId)?.title ?? null,
      // Scratch GC: dry run lists the deletable set; apply is the human's confirm (logged, re-checked at rm time).
      scratchGc: async (apply) => {
        const report = scratchGc().report() ?? await scratchGc().scan()
        const deletable = report.candidates.filter((c) => c.decision === 'delete')
        if (!apply) return { ok: true, applied: false, summary: deletable.length ? `would delete ${deletable.length} entr${deletable.length === 1 ? 'y' : 'ies'} past retention (${deletable.map((c) => `${c.path} — ${c.reason}`).slice(0, 5).join('; ')}${deletable.length > 5 ? '; …' : ''}); every deletion is logged to userData/scratch-gc/scratch-gc.log` : 'nothing past its retention: foreign and unregistered dirs are only listed, live owners keep theirs', result: { paths: deletable.map((c) => c.path) } }
        const r = await scratchGc().apply({ confirm: true, reason: 'health-confirm', trigger: 'health' })
        // The human's confirm is the first-run confirm (scratch-gc s2): from now on the hourly pass deletes by policy on its own.
        if (r.ok && !getScratchGcPrefsSync().firstRunConfirmedAt) await setScratchGcPrefs({ firstRunConfirmedAt: Date.now() })
        return { ok: r.ok, applied: r.applied, summary: r.summary, error: r.error, result: r }
      },
      // 311: the low-disk line's one-click clean. Dry run: exactly which copies would go (from the current report); apply: the
      // human's confirm through scratchGc().apply — each copy archived (what git lacks, verified) before its rm.
      scratchCleanCopies: async (paths, apply) => {
        const report = scratchGc().report() ?? await scratchGc().scan()
        const byPath = new Map(scratchGc().copies(50).map((c) => [c.path, c]))
        const listed = paths.map((p) => byPath.get(p)).filter((c): c is NonNullable<typeof c> => !!c && c.cleanable)
        if (!apply) {
          const lines = listed.map((c) => `${c.path} (${(c.bytes / 1024 ** 3).toFixed(1)} GB, ${c.ownerName ?? 'owner unknown'})`)
          return {
            ok: true, applied: false, paths: listed.map((c) => c.path),
            summary: listed.length
              ? `would clean ${listed.length} lane cop${listed.length === 1 ? 'y' : 'ies'}: ${lines.join('; ')}. Each: every file git does not already hold is archived to ${archiveRootLive()} and the archive checked, then the copy is deleted; skipped if a file is open in it or its owner is running.`
              : `nothing to clean: none of these copies is in the current report any more (scanned ${new Date(report.scannedAt).toTimeString().slice(0, 5)})`,
          }
        }
        const r = await scratchGc().apply({ confirm: true, paths: listed.map((c) => c.path), reason: 'health-clean-copies', trigger: 'health' })
        return { ok: r.ok, applied: r.applied, summary: r.summary, error: r.error, result: r }
      },
      // Auto-retire: the table is a fresh dry run (read only); enable flips the setting; retire-now runs the live policy over today's candidates.
      retirePreview: async () => {
        const d = await refreshRetireReport()
        const would = d.candidates.filter((c) => c.decision.retire)
        const kept = d.candidates.filter((c) => !c.decision.retire)
        const line = (c: typeof d.candidates[number]) => `${c.title}${c.group ? ` (${c.group})` : ''}: ${c.decision.retire ? c.decision.reason ?? 'retire' : c.decision.keeps.map((k) => k.code).join(', ') || 'unknown'}`
        return { ok: true, summary: `${would.length} would retire, ${kept.length} kept — ${[...would, ...kept].slice(0, 40).map(line).join('; ')}${d.candidates.length > 40 ? '; …' : ''}`, result: d }
      },
      retireEnable: async (apply) => {
        if (!apply) return { ok: true, applied: false, summary: `would enable auto-retire: every 5 minutes, agents idle past the window with nothing open are recorded and archived into their group's Retired row (idle ${retireReport()?.idleMin ?? 45} min)` }
        const prefs = await setRetirePrefs({ enabled: true })
        return { ok: true, applied: prefs.enabled, summary: prefs.enabled ? `auto-retire on (idle ${prefs.idleMin} min); first pass within 5 minutes` : 'setting did not take' }
      },
      retireNow: async (apply) => {
        const d = await refreshRetireReport()
        const ids = d.candidates.filter((c) => c.decision.retire).map((c) => c.paneId)
        if (!ids.length) return { ok: true, applied: false, summary: 'nobody would retire right now' }
        if (!apply) return { ok: true, applied: false, summary: `would retire ${ids.length}: ${d.candidates.filter((c) => c.decision.retire).map((c) => c.title).join(', ')} — each gets a record first; Resume in the Retired row brings one back`, result: d }
        const r = await runRetirePass(undefined, { paneIds: ids })
        const retired = r.outcomes.filter((o) => o.outcome === 'retired'), kept = r.outcomes.filter((o) => o.outcome === 'kept'), failed = r.outcomes.filter((o) => o.outcome === 'failed')
        await refreshRetireReport()
        return { ok: r.ok && failed.length === 0, applied: retired.length > 0, result: r, summary: `retired ${retired.length}${kept.length ? `, kept ${kept.length} (changed since the preview)` : ''}${failed.length ? `, failed ${failed.length}: ${failed.map((o) => `${o.title}: ${o.detail}`).join('; ')}` : ''}`, error: failed.length ? 'some panes could not be retired' : undefined }
      },
    }),
    {
      attention: () => attentionMetrics().stats(),
      // 685: folder sign-ins (one per config folder) and the one notice per account whose agents stopped on one.
      observe: (snap) => { observeLimitStops(snap); try { observeLoginStops(snap) } catch (err) { logger.warn(`login stops: ${err instanceof Error ? err.message : String(err)}`) } },
      dismissLimit: f => { if (f.subject.paneId) dismissLimitNotice(JSON.stringify([`pane:${f.subject.paneId}`, `limit-stop:${f.subject.paneId}:${f.since}`])) },
      releaseHung: f => { if (f.subject.sessionId) ptyManager.releaseHung(f.subject.sessionId) },
      publish: (report) => { const view = rendererHealthReport(report); for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.HEALTH_UPDATED, view) },
      // The founder's harness alarms (FEATURES.founderTools); a public build keeps the checks, not the toasts.
      toast: (finding) => FEATURES.founderTools && pushToast({
        severity: 'error',
        attentionClass: 'health',
        title: `Workspace Health: ${finding.title}`,
        detail: finding.detail,
        ttlMs: 15_000,
        source: finding.subject.tabId ? { domainId: finding.subject.projectId ?? undefined, tabId: finding.subject.tabId } : undefined,
      }),
      log: (line) => logger.info(line),
    },
    Date.now,
    clearStore,
  ))
}

export function startWorkspaceHealth(): void {
  setLimitHealthClearer(paneId => workspaceHealth().clearLimitPane(paneId))
  setLimitNoticeListener(reconcileLimitNotices)
  workspaceHealth().start()
}

export function stopWorkspaceHealth(): void {
  setLimitNoticeListener(undefined)
  service?.stop()
}
