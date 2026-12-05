import type { StaleRunView } from './runner'
import { OWNERSHIP_UNKNOWN_NO_TRANSCRIPT } from '../pane-own-edits'
import { SCHEDULE_NO_CONVERSATION, SCHEDULE_NO_TRANSCRIPT } from '../pane-archive-signals'

/**
 * 310: one-shot cleanup of graph runs that are over but still hold live agent panes (workspace.graph.cleanupStale).
 *
 * STALE = finished other than completed (abandoned, failed, stopped), interrupted with nothing left to drive it
 * (orphaned), or unfinished past its time limit. A completed run is not stale (the completed-run cleanup and obsolete
 * archiving own it); a live run, or an interrupted run recovery can still resume within its limit, is never touched.
 *
 * DRY RUN by default: lists each stale run, why, and its node panes with what applying would do. Applying, per run:
 *   1. stop it when it is still scheduling (graph.stop's verb; an interrupted run has nothing to stop),
 *   2. archive the run — its snapshot moves intact to graph-runs/archive (graph.archive's verb),
 *   3. archive its idle node panes through the normal archive path (agent rules, every hard keep honoured;
 *      conversation kept, resumable).
 * Nothing is deleted: snapshots, reports and transcripts stay where they are.
 */
export interface StaleCleanupDeps {
  now(): number
  runs(): StaleRunView[]
  stop(runId: string): { ok: boolean; error?: string }
  archiveRun(runId: string, reason: string): { ok: boolean; error?: string; archivedTo?: string }
  /** Present and not archived; `tabId` names its tab so anyone can close it. */
  paneLive(paneId: string): { live: boolean; title?: string; tabId?: string }
  evaluate(paneIds: string[]): Promise<Array<{ paneId: string; wouldArchive: boolean; keeps: Array<{ code: string; detail: string }> }>>
  archivePanes(paneIds: string[], waive?: (k: { code: string; detail: string }) => boolean): Promise<Array<{ paneId: string; outcome: string; detail?: string; keeps?: Array<{ code: string; detail: string }> }>>
  /** 315 (5): runs already in graph-runs/archive, with their node panes. */
  archivedRuns?(): ArchivedRunNodes[]
  /** 315 (4): a node's PTY is alive but no tab holds a pane for it (nothing in the UI can close it). */
  tablessSession?(node: { paneId?: string; sessionId?: string }): string | null
  closeSession?(sessionId: string): void
}

export interface ArchivedRunNodes { runId: string; graph: string; nodes: Array<{ nodeId: string; paneId?: string; sessionId?: string }> }

/**
 * 315 (5): the keeps `force` may set aside — EXACTLY the two a missing transcript creates, matched on their whole detail
 * text (r2 F4): ownership unknown because nothing could be read (`OWNERSHIP_UNKNOWN_NO_TRANSCRIPT`), and a schedule that
 * cannot be ruled out because there is no transcript (`SCHEDULE_NO_TRANSCRIPT` / `SCHEDULE_NO_CONVERSATION`, alone — a
 * live child or an unreadable process tree joins its own text in). Never: a transcript that exists but cannot be read,
 * a git failure, writes into too many repositories, the pane's own edits, a human's input or any other keep.
 */
const FORCE_WAIVABLE = new Map<string, readonly string[]>([
  ['unstaged-work', [OWNERSHIP_UNKNOWN_NO_TRANSCRIPT]],
  ['monitor-or-loop', [SCHEDULE_NO_TRANSCRIPT, SCHEDULE_NO_CONVERSATION]],
])

export function forceWaivable(k: { code: string; detail: string }): boolean {
  return FORCE_WAIVABLE.get(k.code)?.includes(k.detail) ?? false
}

/** 516 C: a run that finished other than completed releases its node panes by itself, whoever started it (446 did so
 *  for scheduled runs only; the rest waited for a hand-run graph.cleanupStale). No reason recorded = an action threw. */
export const RELEASE_OUTCOMES: ReadonlySet<string> = new Set(['abandoned', 'failed', 'stopped'])
export function releasedRun(run: Pick<StaleRunView, 'finished'>): boolean {
  return !!run.finished && !run.finished.ok && RELEASE_OUTCOMES.has(run.finished.reason ?? 'failed')
}

/** The monitor keep of a pane with no terminal whose evidence is only that missing runtime (and at most a transcript that
 *  is not there): `pane-archive-host.monitorSignal`'s exact words. */
const NO_TERMINAL_MONITOR: readonly string[] = ['', `; ${SCHEDULE_NO_TRANSCRIPT}`, `; ${SCHEDULE_NO_CONVERSATION}`]
  .map((tail) => `process tree unreadable: PTY runtime missing${tail}`)

/**
 * 516 C: the keeps a released node pane sets aside. Those a missing transcript creates (`forceWaivable`), and, for a pane
 * with NO terminal (its PTY runtime is missing, so no process runs and nothing can fire): "not resumable" (archiving
 * loses nothing: the tab and its record stay) and a monitor keep resting only on that missing runtime. A live terminal
 * keeps "not resumable" (its agent holds the context); a live child, a failed ps, a schedule the transcript shows, own
 * edits, human input, the screen and every other keep still hold.
 */
export function releaseWaivable(noTerminal: boolean): (k: { code: string; detail: string }) => boolean {
  return (k) => forceWaivable(k)
    || (noTerminal && (k.code === 'not-resumable' || (k.code === 'monitor-or-loop' && NO_TERMINAL_MONITOR.includes(k.detail))))
}

export interface ReleaseDeps {
  now(): number
  /** Every run in memory (`runner.staleRunViews`). */
  runs(): StaleRunView[]
  /** Runs in graph-runs/archive with their node panes (`runner.archivedRunNodes`: a synchronous read of every snapshot). */
  archivedRuns(): ArchivedRunNodes[]
  paneLive(paneId: string): { live: boolean }
  /** Its PTY is running (an asleep or restored pane has none). */
  hasTerminal(paneId: string): boolean
  archivePanes(paneIds: string[], waive: (k: { code: string; detail: string }) => boolean): Promise<Array<{ paneId: string; outcome: string; detail?: string }>>
}
/** A kept pane is tried again no sooner than this. */
export const RELEASE_RETRY_MS = 10 * 60_000
/** Panes tried per pass: each try gathers that pane's evidence afresh. */
export const RELEASE_LIMIT = 8

/** 516 C: one pass. Archives (agent rules: every hard keep holds; the conversation is kept and resumes on reveal or input)
 *  the live node panes of runs released by their outcome and, when `archivedScan`, of runs already archived. */
export async function releaseOverRunPanes(d: ReleaseDeps, tried: Map<string, number>, opts: { archivedScan: boolean }): Promise<Array<{ runId: string; paneId: string; outcome: string; detail?: string }>> {
  const now = d.now()
  const claims = new Map<string, string>()
  const claim = (runId: string, nodes: Array<{ paneId?: string }>) => { for (const n of nodes) if (n.paneId && !claims.has(n.paneId)) claims.set(n.paneId, runId) }
  for (const run of d.runs()) if (releasedRun(run)) claim(run.runId, run.nodes)
  if (opts.archivedScan) for (const run of d.archivedRuns()) claim(run.runId, run.nodes)
  for (const id of tried.keys()) if (!claims.has(id)) tried.delete(id)
  const due = [...claims.keys()].filter((paneId) => now - (tried.get(paneId) ?? -Infinity) >= RELEASE_RETRY_MS && d.paneLive(paneId).live).slice(0, RELEASE_LIMIT)
  for (const paneId of due) tried.set(paneId, now)
  const out: Array<{ runId: string; paneId: string; outcome: string; detail?: string }> = []
  for (const noTerminal of [false, true]) {
    const ids = due.filter((paneId) => !d.hasTerminal(paneId) === noTerminal)
    if (!ids.length) continue
    for (const r of await d.archivePanes(ids, releaseWaivable(noTerminal))) out.push({ runId: claims.get(r.paneId)!, ...r })
  }
  return out
}

export interface StalePaneReport { paneId: string; nodeId: string; title?: string; tabId?: string; action: string }
export interface StaleRunReport { runId: string; graph: string; why: string; actions: string[]; panes: StalePaneReport[] }
export interface StaleCleanupResult { dryRun: boolean; runs: StaleRunReport[]; summary: string }

export const STALE_ARCHIVE_REASON = 'stale run cleanup (310): over, but still holding agent panes'

/** Why this run is stale, or null when it is not. */
export function staleReason(run: StaleRunView, now: number): string | null {
  const f = run.finished
  if (f) return f.ok && f.reason === 'completed' ? null : `finished: ${f.reason ?? (f.ok ? 'ok' : 'failed')}`
  if (run.orphanedAt) return 'interrupted, with nothing left to drive it (orphaned)'
  if (run.deadlineAt !== undefined && now >= run.deadlineAt) return `unfinished past its ${run.limitMinutes}-minute limit`
  return null
}

/** A keep that applying releases: this run's own hold on the pane (the run is stopped and archived first). */
const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const ownRunKeep = (runId: string) => (k: { code: string; detail: string }): boolean =>
  (k.code === 'graph-node-open' || k.code === 'coordinator') && new RegExp(`(^|[^A-Za-z0-9_])${escapeRegExp(runId)}([^A-Za-z0-9_]|$)`).test(k.detail)

export async function cleanupStaleRuns(d: StaleCleanupDeps, opts: { dryRun?: boolean; force?: boolean } = {}): Promise<StaleCleanupResult> {
  const dryRun = opts.dryRun !== false
  const force = opts.force === true
  const now = d.now()
  const out: StaleRunReport[] = []

  /** The run's node panes: tabless PTYs (4), then the live ones through the archive policy, then (5) force. */
  const handlePanes = async (report: StaleRunReport, runId: string, nodesIn: Array<{ nodeId: string; paneId?: string; sessionId?: string }>, opts2: { forceAllowed: boolean; ownKeepReleased: boolean }) => {
    for (const n of nodesIn) {
      const sid = d.tablessSession?.(n)
      if (!sid) continue
      if (dryRun) report.panes.push({ paneId: n.paneId ?? sid, nodeId: n.nodeId, action: `tabless: its PTY (${sid}) is alive in no tab; would close it` })
      else { d.closeSession?.(sid); report.panes.push({ paneId: n.paneId ?? sid, nodeId: n.nodeId, action: `tabless: closed its PTY (${sid})` }) }
    }
    const nodes = nodesIn.filter(n => n.paneId).map(n => ({ nodeId: n.nodeId, paneId: n.paneId!, ...d.paneLive(n.paneId!) }))
    const live = nodes.filter(n => n.live)
    const gone = (n: typeof nodes[number]) => ({ paneId: n.paneId, nodeId: n.nodeId, title: n.title, action: 'not live (closed or archived already)' })
    const forceOk = force && opts2.forceAllowed
    if (dryRun) {
      const ev = live.length ? await d.evaluate(live.map(n => n.paneId)) : []
      for (const n of nodes) {
        if (!n.live) { report.panes.push(gone(n)); continue }
        const e = ev.find(x => x.paneId === n.paneId)
        const keeps = (e?.keeps ?? []).filter(k => !(opts2.ownKeepReleased && ownRunKeep(runId)(k)))
        const forceable = opts2.forceAllowed && keeps.length > 0 && keeps.every(forceWaivable)
        const action = !e ? 'kept: not evaluated'
          : !keeps.length ? 'would archive (resumable)'
          : forceable && forceOk ? `would archive with force (resumable; waives ${keeps.map(k => k.code).join(', ')})`
          : `kept: ${keeps.map(k => `${k.code}: ${k.detail}`).join('; ')}${forceable ? ' — force:true would archive it (only its missing transcript holds it)' : ''}`
        report.panes.push({ paneId: n.paneId, nodeId: n.nodeId, title: n.title, tabId: n.tabId, action })
      }
      return
    }
    const done = live.length ? await d.archivePanes(live.map(n => n.paneId)) : []
    // 315 (5): with force, a pane still kept ONLY by keeps that come from a missing transcript is archived anyway.
    const retry = forceOk ? done.filter(r => r.outcome !== 'archived' && r.keeps?.length && r.keeps.every(forceWaivable)).map(r => r.paneId) : []
    const forced = retry.length ? await d.archivePanes(retry, forceWaivable) : []
    for (const n of nodes) {
      if (!n.live) { report.panes.push(gone(n)); continue }
      const r = forced.find(x => x.paneId === n.paneId) ?? done.find(x => x.paneId === n.paneId)
      const keeps = r?.keeps?.length ? ` (${r.keeps.map(k => `${k.code}: ${k.detail}`).join('; ')})` : ''
      report.panes.push({ paneId: n.paneId, nodeId: n.nodeId, title: n.title, tabId: n.tabId, action: r ? `${r.outcome}${r.detail ? `: ${r.detail}` : ''}${r.outcome === 'archived' ? '' : keeps}` : 'failed: no result' })
    }
  }

  for (const run of d.runs()) {
    const why = staleReason(run, now)
    if (!why) continue
    const report: StaleRunReport = { runId: run.runId, graph: run.graph, why, actions: [], panes: [] }
    out.push(report)
    const scheduling = !run.finished && !run.interrupted
    if (dryRun) {
      report.actions.push(...(scheduling ? ['would stop'] : []), 'would archive the run (snapshot kept)')
      await handlePanes(report, run.runId, run.nodes, { forceAllowed: true, ownKeepReleased: true })
      continue
    }
    if (scheduling) {
      const r = d.stop(run.runId)
      report.actions.push(r.ok ? 'stopped' : `not stopped: ${r.error ?? 'refused'}`)
    }
    const a = d.archiveRun(run.runId, STALE_ARCHIVE_REASON)
    report.actions.push(a.ok ? `run archived${a.archivedTo ? ` to ${a.archivedTo}` : ''}` : `run not archived: ${a.error ?? 'refused'}`)
    await handlePanes(report, run.runId, run.nodes, { forceAllowed: a.ok, ownKeepReleased: true })
  }

  // 315 (5): runs ALREADY archived (the 310 apply on 3 Oct archived 44 BirdBite and Workspace runs) whose node panes are
  // still live. Their snapshot is already safe; only the panes are left.
  const before = out.length
  for (const run of d.archivedRuns?.() ?? []) {
    const report: StaleRunReport = { runId: run.runId, graph: run.graph, why: 'run already archived; its node panes are still live', actions: [], panes: [] }
    await handlePanes(report, run.runId, run.nodes, { forceAllowed: true, ownKeepReleased: false })
    if (report.panes.some(p => !p.action.startsWith('not live'))) out.push(report)
  }

  const panes = out.flatMap(r => r.panes)
  const n = (pred: (p: StalePaneReport) => boolean) => panes.filter(pred).length
  const stale = before
  const archivedPart = out.length > before ? ` and ${out.length - before} archived run(s) with live panes` : ''
  const summary = dryRun
    ? `${stale} stale run(s)${archivedPart}; ${n(p => p.action.startsWith('would archive'))} pane(s) would be archived, ${n(p => p.action.startsWith('kept'))} kept${n(p => p.action.startsWith('tabless')) ? `, ${n(p => p.action.startsWith('tabless'))} tabless PTY(s) would be closed` : ''}. Dry run: nothing changed. Pass dryRun:false to apply${force ? '' : ' (force:true also archives panes kept only because their transcript is missing)'}.`
    : `${stale} stale run(s)${archivedPart} handled; ${n(p => p.action.startsWith('archived'))} pane(s) archived, ${panes.length - n(p => p.action.startsWith('archived')) - n(p => p.action.startsWith('not live')) - n(p => p.action.startsWith('tabless'))} kept or failed${n(p => p.action.startsWith('tabless')) ? `, ${n(p => p.action.startsWith('tabless'))} tabless PTY(s) closed` : ''}.`
  return { dryRun, runs: out, summary }
}

const releaseTried = new Map<string, number>()
let archivedScanAt = 0
/** 516 C: the archived runs' snapshots (565, 15 MB on 27 Oct) are read at most this often, never at start-up. */
const ARCHIVED_SCAN_MS = 6 * 60 * 60_000

/** 516 C: the scheduler tick's release pass (runner.releaseOverRunPanes). Only while an automatic archive pass will run
 *  (`archivePassWillRun`: the founder's auto-archive switch, or pressure), like 446's holders. */
export async function runOverRunRelease(): Promise<unknown> {
  const runner = await import('./runner')
  const { tabStore } = await import('../tab-store')
  const archive = await import('../pane-archive-host')
  const { ptyManager } = await import('../pty-manager')
  if (!archive.archivePassWillRun()) return []
  const now = Date.now()
  if (!archivedScanAt) archivedScanAt = now
  const archivedScan = now - archivedScanAt >= ARCHIVED_SCAN_MS
  if (archivedScan) archivedScanAt = now
  const out = await releaseOverRunPanes({
    now: () => now,
    runs: () => runner.staleRunViews(),
    archivedRuns: () => runner.archivedRunNodes(),
    paneLive: (paneId) => {
      const leaf = tabStore.findPaneById(paneId)?.leaf as { archived?: unknown } | undefined
      return { live: !!leaf && !leaf.archived }
    },
    hasTerminal: (paneId) => {
      const sid = (tabStore.findPaneById(paneId)?.leaf as { sessionId?: string } | undefined)?.sessionId
      return !!sid && !!ptyManager.getSession?.(sid)
    },
    archivePanes: (paneIds, waive) => archive.archivePanes(paneIds, 'agent', null, undefined, waive, false, { source: 'graph-cleanup' }),
  }, releaseTried, { archivedScan })
  const archived = out.filter((r) => r.outcome === 'archived')
  if (archived.length) (await import('../logger')).getLogger('agent-graph').info(`516 C: released ${archived.length} node pane(s) of runs that are over: ${archived.map((r) => `${r.paneId} (${r.runId})`).join(', ')}`)
  return out
}

/** The live wiring (lazy imports: the runner/GC/archive modules sit on an import cycle). */
export async function runStaleRunCleanup(opts: { dryRun?: boolean; force?: boolean; callerSessionId?: string | null } = {}): Promise<StaleCleanupResult> {
  const runner = await import('./runner')
  const { scheduleIntervalMinutes } = await import('./scheduler')
  const { tabStore } = await import('../tab-store')
  const archive = await import('../pane-archive-host')
  const { ptyManager } = await import('../pty-manager')
  const liveSessions = new Set(ptyManager.listSessions().map(s => s.id))
  return cleanupStaleRuns({
    now: () => Date.now(),
    runs: () => runner.staleRunViews((g) => (g.schedule ? scheduleIntervalMinutes(g.schedule) : undefined)),
    stop: (runId) => runner.stopRunResult(runId),
    archiveRun: (runId, reason) => runner.archiveRun(runId, { reason }),
    paneLive: (paneId) => {
      const found = tabStore.findPaneById(paneId)
      const leaf = found?.leaf as { archived?: unknown; userTitle?: string; agentIdentity?: { name?: string } } | undefined
      return { live: !!leaf && !leaf.archived, title: leaf?.userTitle ?? leaf?.agentIdentity?.name, tabId: found?.tabId }
    },
    evaluate: (paneIds) => archive.evaluatePanes(paneIds, 'agent', opts.callerSessionId),
    archivePanes: (paneIds, waive) => archive.archivePanes(paneIds, 'agent', opts.callerSessionId, undefined, waive),
    archivedRuns: () => runner.archivedRunNodes(),
    // (4) A node PTY still alive that no tab holds: its pane id is in no tab and no pane holds its session.
    tablessSession: (n) => {
      if (!n.sessionId || !liveSessions.has(n.sessionId)) return null
      if (n.paneId && tabStore.findPaneById(n.paneId)) return null
      return tabStore.findPaneBySessionId(n.sessionId) ? null : n.sessionId
    },
    closeSession: (sid) => ptyManager.kill(sid),
  }, opts)
}
