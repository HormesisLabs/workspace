import { availableExternalScratchRoots } from '../work-volume/host'
import { SSD_ROOT } from '../work-volume/core'
import { safeWorkPath } from '../work-volume/disk'
import { transcriptRoots } from '../transcript-archive/roots'
import type { DiskUsageInput } from '../disk-usage/measure'
import { budgetWarningTarget, type DiskUsageReport } from '../disk-usage/model'
import { appendFile, mkdir } from 'fs/promises'
import { homedir, userInfo } from 'os'
import { join } from 'path'
import { app, utilityProcess } from 'electron'
import { isNotNull } from 'drizzle-orm'
import { listActiveClaudeProcesses } from '../claude-discovery'
import { domains, getDb } from '../database'
import { getLogger } from '../logger'
import { readProcessRows } from '../pane-archive-signals'
import { ptyManager } from '../pty-manager'
import { getScratchGcPrefsSync } from '../settings'
import { tabStore } from '../tab-store'
import { janitorRootsFor } from './roots'
import { ScratchRegistry, type ScratchRegistration } from './registry'
import { describeFreed, freedBytesOf, type FreedBytes } from './freed'
export { describeFreed, freedBytesOf, type FreedBytes } from './freed'
import { formatBytes } from './selector'
import type { OpenFilesProbe } from './open-files'
import type { OpsContext } from './ops'
import type { LaneDelivery, WorkProof } from './unique-work'
import type { OwnerStatus, PressureLevel } from './policy'
import { ScratchGcService, type ArchiveResult, type ScratchEntry, type ScratchGcHost } from './service'
import { SessionLedger } from './sessions'
import { WorkerClient, type Endpoint } from './worker-protocol'
import { forgetWorkspaceFolder } from '../accounts/folder-trust'
import { holdTreeRemoval } from '../worker-trees/lock'
import { leaves } from '../../../shared/splitTree'

/**
 * The live side of scratch GC: where scratch lives on this machine, who is alive, and — through the WORKER — what is on
 * disk, what is open, and the deletion itself.
 *
 * QA-19: this file runs on the MAIN thread, so it does no disk or process work of its own. Every listing, du, lsof,
 * proof, gate and rm is a request to the scratch-gc worker (scan-worker.ts → ops.ts, an Electron utilityProcess with
 * its own event loop). On the founder's Mac 52–59 of ~90 main-loop stalls ≥ 1 s a day ended within ~2 ms of a
 * scratch-gc log line: the lsof parse (368 ms measured) and the ledger's per-pane sync rewrite (~1 ms per pane, 607 ms
 * for 600 panes) ran here. What stays here is state only main has — panes, PTYs, the project table, lanes, settings —
 * read once per scan, and the ledger, written once per scan, asynchronously. If the worker cannot start or times out,
 * the step fails and the scan is incomplete (nothing deletable): the work never falls back onto this thread.
 *
 *  - Session scratchpads: `<tmp>/claude-<uid>/<project>/<sessionId>/` (`<tmp>` is `/private/tmp` on macOS, `/tmp` on Linux).
 *  - Lane dirs: `<tmp>/hw-*` — owner known only through `workspace.resources.registerScratch`.
 *  - Never: a candidate tree, a repo, the user's home, a transcript.
 */

const logger = getLogger('scratch-gc')
/** The scan root, from the same platform-aware helper as lane copies (roots.ts): `/private/tmp` on macOS, `/tmp` on Linux. */
const liveRoots = (external: readonly string[] = []) => janitorRootsFor(process.platform, uid(), external)
const TMP = liveRoots().tmp
function uid(): number {
  try { return userInfo().uid } catch { return 501 }
}
/** Scheduled pass cadence and the boot delay (after restore + archive GC). */
export const SCRATCH_GC_TICK_MS = 60 * 60_000
export const SCRATCH_GC_STARTUP_DELAY_MS = 90_000
/** A pane close/archive triggers a pass at most this often. */
const TRIGGER_DEBOUNCE_MS = 5 * 60_000
/** Disk-pressure check: one statfs (in the worker). */
export const SCRATCH_GC_PRESSURE_TICK_MS = 5 * 60_000
/** A worker request that takes longer fails (the listing du's hundreds of copies: minutes under load). */
const WORKER_TIMEOUT_MS = 10 * 60_000
/** The worker exits after this long idle; the next request starts it again. */
const WORKER_IDLE_MS = 2 * 60_000

export function scratchpadRoot(): string { return liveRoots().scratchpadRoot }

export function scratchCopyRootsLive(): string[] { return liveRoots(availableExternalScratchRoots()).copyRoots }

export function scratchRootsLive(): string[] {
  return liveRoots(availableExternalScratchRoots()).scratchRoots
}

export function trashRoot(): string { return join(app.getPath('userData'), 'trash') }

function projectRoots(): string[] {
  try {
    return getDb().select({ p: domains.projectPath }).from(domains).where(isNotNull(domains.projectPath)).all().map((d) => d.p).filter((p): p is string => !!p)
  } catch { return [] }
}

/**
 * The build the founder is actually running — `1.0.0-founder.172` in a packaged founder build, null in dev. The newest
 * DMGs are not the installed one (the agent, INBOX 10:58: "keep the last two DMGs *and* the installed one").
 */
export function installedBuildVersion(): string | null {
  try { const v = app.getVersion(); return /-founder\.\d+$/.test(v) ? v : null } catch { return null }
}

/** Candidate trees seen by the last listing (the worker reads the tmp root; main never does). */
let founderTreesSeen: string[] = []

export function protectedRootsLive(): string[] {
  const roots = new Set<string>([homedir()])
  for (const p of projectRoots()) roots.add(p)
  for (const t of founderTreesSeen) roots.add(t)
  return [...roots]
}

export function referencedStoreShas(): Set<string> {
  const out = new Set<string>()
  for (const r of scratchRegistry().list()) if (r.storeSha) out.add(r.storeSha)
  return out
}

function opsContext(): OpsContext {
  return {
    tmp: TMP, copyRoots: availableExternalScratchRoots(), scratchpadRoot: scratchpadRoot(), trashRoot: trashRoot(), toolchainStoreRoot: liveRoots().toolchainStoreRoot,
    projectRoots: projectRoots(), referencedStoreShas: [...referencedStoreShas()], installedVersion: installedBuildVersion(),
    protectedRoots: protectedRootsLive(),
    archiveRoot: archiveRootLive(),
  }
}

/** 311: the pane (and agent name) a PTY session belongs to, from the tab store; null when no pane holds it. */
function paneOfSession(sessionId: string): { paneId: string; name: string | null } | null {
  const at = tabStore.findLeafBySession?.(sessionId)
  if (!at) return null
  const leaf = tabStore.findPaneById(at.paneId)?.leaf
  return { paneId: at.paneId, name: leaf?.agentIdentity?.name ?? leaf?.userTitle ?? leaf?.title ?? null }
}

/** 311: one copy's archive (find + git hash-object + cat-file + tar over a whole tree) gets this long in the worker. */
const ARCHIVE_TIMEOUT_MS = 10 * 60_000

/** 311: retained tarballs of what removed hw copies held that git did not (nothing deletes them). */
export function archiveRootLive(): string { return join(app.getPath('userData'), 'scratch-gc', 'archive') }

// ── the worker ────────────────────────────────────────────────────────────

/** `dist/main/scratch-gc-worker.js` next to the main bundle (a second electron-vite main entry). */
function spawnWorker(): Endpoint {
  const child = utilityProcess.fork(join(__dirname, 'scratch-gc-worker.js'), [], { serviceName: 'Hormesis scratch-gc', stdio: 'ignore' })
  return {
    post: (m) => child.postMessage(m),
    onMessage: (cb) => { child.on('message', cb) },
    onExit: (cb) => { child.on('exit', (code) => cb(code)) },
    kill: () => { child.kill() },
  }
}

let client: WorkerClient | null = null
function worker(): WorkerClient {
  return (client ??= new WorkerClient(spawnWorker, { timeoutMs: WORKER_TIMEOUT_MS, idleMs: WORKER_IDLE_MS }))
}

async function listDirsLive(): Promise<ScratchEntry[]> {
  const w = worker()
  founderTreesSeen = await w.request<string[]>('founderTrees', [TMP]).catch(() => founderTreesSeen)
  return w.request<ScratchEntry[]>('listDirs', [opsContext()])
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

/** PTY ids and the panes' Claude session ids, as they are now (534 r3: read again right before a removal). */
function liveSessionIdsNow(): Set<string> {
  const live = new Set<string>()
  for (const s of ptyManager.listSessions()) live.add(s.id)
  // Claude session ids: the pane's assigned/resumed id, the id in a claude command line, the transcript a process holds open.
  for (const p of tabStore.listActiveAgentPanes()) {
    if (p.claudeSessionId) live.add(p.claudeSessionId)
    const assigned = ptyManager.getAssignedClaudeSessionId(p.sessionId)
    if (assigned) live.add(assigned)
  }
  for (const id of [...live]) live.add(id.toLowerCase())
  return live
}

/** 534 r3: the folder of every pane in a tab that is not archived (an archived one starts only through the guarded paths). */
function paneCwdsNow(): string[] | null {
  try {
    const out: string[] = []
    for (const tab of Object.values(tabStore.snapshot().tabs ?? {})) {
      for (const leaf of tab?.tree ? leaves(tab.tree) : []) if (!leaf.archived) out.push(leaf.cwd ?? tab.cwd)
    }
    return out.filter(Boolean)
  } catch { return null }
}

/** 534 r3: a timed-out rm may still be running in the worker; stopping it ends the rm before the reservation is let go. */
async function removeLive(path: string): Promise<void> {
  try { await worker().request<void>('remove', [path, opsContext()]) } catch (err) {
    if (/timed out/.test(String(err))) client?.stop()
    throw err
  }
}

async function liveSessionIdsLive(): Promise<Set<string>> {
  const live = liveSessionIdsNow()
  const rows = await readProcessRows() // throws → the service treats every owner as live
  for (const r of rows) {
    if (!/claude/.test(r.command)) continue
    for (const m of r.command.match(UUID) ?? []) live.add(m.toLowerCase())
  }
  try {
    for (const p of await listActiveClaudeProcesses()) if (p.sessionId) live.add(p.sessionId.toLowerCase())
  } catch { /* best effort on top of ps */ }
  for (const id of [...live]) live.add(id.toLowerCase())
  return live
}

/** Installed by lanes/host at start (avoids a static import cycle): is this lane still open? */
let laneOpenResolver: ((laneId: string) => boolean | null) | null = null
export function setLaneOpenResolver(fn: ((laneId: string) => boolean | null) | null): void { laneOpenResolver = fn }
/** 231-r2, installed by lanes/host: the patch a lane delivered (what its copy may differ from its base by). */
let laneDeliveryResolver: ((laneId: string) => LaneDelivery | null) | null = null
export function setLaneDeliveryResolver(fn: ((laneId: string) => LaneDelivery | null) | null): void { laneDeliveryResolver = fn }

let ledger: SessionLedger | null = null
export function sessionLedger(): SessionLedger {
  return (ledger ??= new SessionLedger(join(app.getPath('userData'), 'scratch-gc', 'sessions.json')))
}

/** Claude session ids on live (non-archived) panes: this app's own sessions, never touched even when a scan is incomplete. */
function currentSessionIds(): Set<string> {
  const out = new Set<string>()
  for (const p of tabStore.listActiveAgentPanes()) {
    if (p.claudeSessionId) out.add(p.claudeSessionId.toLowerCase())
    const assigned = ptyManager.getAssignedClaudeSessionId(p.sessionId)
    if (assigned) out.add(assigned.toLowerCase())
  }
  return out
}

/**
 * QA-19: `ownerStatus` is asked once per scratchpad entry (2,000+ a scan); it used to rebuild the lower-cased live set
 * and walk every agent pane each time. Both are computed once per scan's live set.
 */
const perScan = new WeakMap<ReadonlySet<string>, { live: Set<string>; current: Set<string> }>()
function scanSets(live: ReadonlySet<string>): { live: Set<string>; current: Set<string> } {
  let s = perScan.get(live)
  if (!s) { s = { live: new Set([...live].map((x) => x.toLowerCase())), current: currentSessionIds() }; perScan.set(live, s) }
  return s
}

/** The ledger learns from the panes: live panes' sessions are started, archived panes' ended at the archive time — one async write. */
async function reconcileSessionsLive(live: ReadonlySet<string>): Promise<void> {
  const panes: Array<{ sessionId: string; paneId: string | null; endedAt?: number | null; endReason?: string | null }> = []
  for (const p of tabStore.listActiveAgentPanes()) {
    const id = p.claudeSessionId ?? ptyManager.getAssignedClaudeSessionId(p.sessionId)
    if (id) panes.push({ sessionId: id, paneId: p.paneId })
  }
  for (const p of tabStore.listArchivedAgentPanes()) {
    if (p.claudeSessionId) panes.push({ sessionId: p.claudeSessionId, paneId: p.paneId, endedAt: p.archivedAt, endReason: `pane-archived:${p.archiveReason}` })
  }
  await sessionLedger().observeAllAndReconcile(panes, scanSets(live).live)
}

let registry: ScratchRegistry | null = null
export function scratchRegistry(): ScratchRegistry {
  return (registry ??= new ScratchRegistry(join(app.getPath('userData'), 'scratch-gc', 'registry.json'), scratchRootsLive))
}

/** One line per deletion in userData/scratch-gc/scratch-gc.log — appended asynchronously, in order. */
let logChain: Promise<void> = Promise.resolve()
function appendLogLive(line: string): void {
  const dir = join(app.getPath('userData'), 'scratch-gc')
  logChain = logChain.then(async () => {
    try { await mkdir(dir, { recursive: true }); await appendFile(join(dir, 'scratch-gc.log'), `${line}\n`) } catch (err) { logger.warn(`could not write scratch-gc.log: ${err}`) }
  })
}

export const scratchGcLiveHost: ScratchGcHost = {
  listDirs: listDirsLive,
  liveSessionIds: liveSessionIdsLive,
  liveSessionIdsNow,
  openPaths: (paths) => worker().request<OpenFilesProbe>('openPaths', [paths]),
  disk: () => worker().request<{ freeBytes: number; totalBytes: number } | null>('disk', [TMP]).catch(() => null),
  remove: removeLive,
  // 534 r3: the mark every pane and PTY start honours (reopen, restore, wake, a new pane), held until the rm answers.
  reserveRemoval: (path) => holdTreeRemoval(path, 'working copy'),
  paneCwdsNow,
  trash: (path) => worker().request<boolean>('trash', [path, opsContext()]),
  appendLog: appendLogLive,
  // 311: before each scan, pre-311 registrations learn their pane from their (still live) PTY session.
  registrations: (): ScratchRegistration[] => { scratchRegistry().adoptOwnerPanes(paneOfSession); return scratchRegistry().list() },
  forgetRegistration: (path) => { scratchRegistry().remove(path); forgetWorkspaceFolder(path) },
  autoEnabled: () => getScratchGcPrefsSync().auto,
  policy: () => getScratchGcPrefsSync().policy,
  ownerStatus: (sessionId, live): OwnerStatus => {
    const s = scanSets(live), ledger = sessionLedger(), owner = ledger.status(sessionId, s.live, s.current)
    if (owner.kind !== 'ended') return owner
    const paneId = ledger.paneId(sessionId)
    if (!paneId) return owner
    // Archived is not closed: the pane resumes its session on a click and finds its scratch where it left it.
    try { const pane = tabStore.findPaneById(paneId); return { ...owner, paneClosed: !pane, paneArchived: !!pane?.leaf.archived } } catch { return { ...owner, paneArchived: true } }
  },
  reconcileSessions: reconcileSessionsLive,
  laneOpen: (laneId) => laneOpenResolver?.(laneId) ?? null,
  // "Gone" means CLOSED, not archived: an archived pane is still in the tab tree and still owns its
  // work — it resumes on a click. Only a pane that no longer exists frees its lane copy this way.
  paneGone: (paneId) => { try { return tabStore.findPaneById(paneId) === null } catch { return null } },
  // 311: closed (in no tab any more) / archived (no terminal; resumes on a click) / open.
  paneState: (paneId) => { try { const f = tabStore.findPaneById(paneId); return !f ? 'closed' : f.leaf.archived ? 'archived' : 'open' } catch { return null } },
  archiveCopy: (path, opts) => worker().request<ArchiveResult>('archiveCopy', [path, opts, opsContext()], ARCHIVE_TIMEOUT_MS),
  beginArchive: (path) => worker().request<string>('beginArchive', [path, opsContext()]),
  changedSince: (path, marker) => worker().request<boolean>('changedSince', [path, marker], ARCHIVE_TIMEOUT_MS),
  endArchive: (marker) => worker().request<void>('endArchive', [marker, opsContext()]),
  containsGit: (path) => worker().request<'yes' | 'no' | 'unknown'>('containsGit', [path]),
  inspectTestOutput: (path) => worker().request('inspectTestOutput', [path, Date.now(), 48 * 3_600_000]),
  inspectToolchainStore: (path) => worker().request('inspectToolchainStore', [path]),
  proveNoUniqueWork: (path, reg) => worker().request<WorkProof>('proveNoUniqueWork', [{ copy: path, base: reg?.base ?? null, delivery: reg?.laneId ? laneDeliveryResolver?.(reg.laneId) ?? null : null }]),
  protectedRoots: protectedRootsLive,
  scratchRoots: scratchRootsLive,
  now: () => Date.now(),
  log: { info: (m) => logger.info(m), warn: (m) => logger.warn(m) },
}

let service: ScratchGcService | null = null
let timer: ReturnType<typeof setInterval> | null = null
let startupTimer: ReturnType<typeof setTimeout> | null = null
let pressureTimer: ReturnType<typeof setInterval> | null = null
let lastTriggerAt = 0
let usageReport: DiskUsageReport | null = null
let usagePending = false
export const dailyDiskUsage = (): DiskUsageReport | null => usageReport
async function refreshDiskUsage(): Promise<void> {
  if (usagePending || usageReport?.day === new Date().toISOString().slice(0, 10)) return
  usagePending = true
  try {
    const projects = getDb().select({ id: domains.id, name: domains.name, path: domains.projectPath }).from(domains).where(isNotNull(domains.projectPath)).all()
      .filter((p): p is { id: string; name: string; path: string } => !!p.path)
    const panes = [...tabStore.listActiveAgentPanes(), ...tabStore.listArchivedAgentPanes()]
    const input: DiskUsageInput = {
      stateFile: join(app.getPath('userData'), 'scratch-gc', 'disk-usage.json'), volume: TMP,
      workerRoots: [join(app.getPath('userData'), 'worker-trees'), ...(safeWorkPath(SSD_ROOT) ? [SSD_ROOT] : [])],
      sessionRoot: scratchpadRoot(), archiveRoot: archiveRootLive(), transcriptRoots: transcriptRoots(), projects,
      aliases: panes.flatMap(p => p.domainId ? [{ projectId: p.domainId, path: p.cwd }] : []),
      scratch: scratchRegistry().list().map(r => ({ path: r.path, projectId: panes.find(p => p.paneId === r.ownerPaneId)?.domainId ?? projects.find(p => p.path === r.base)?.id ?? null })),
      reportOnlyRoots: process.platform === 'darwin' ? [
        { name: 'Docker', path: join(homedir(), 'Library', 'Containers', 'com.docker.docker', 'Data') },
        { name: 'Simulators', path: join(homedir(), 'Library', 'Developer', 'CoreSimulator') },
      ] : [],
    }
    usageReport = await worker().request<DiskUsageReport>('measureDiskUsage', [input], WORKER_TIMEOUT_MS)
    const { lanes, routineNotice } = await import('../lanes/host')
    for (const p of usageReport.projects.filter(p => p.exceeded && p.bytes !== null)) {
      const lead = lanes().list({ project: p.id }).filter(l => l.lead).sort((a, b) => b.createdAt - a.createdAt)[0]?.lead
      const leaf = lead && tabStore.findPaneById(lead.paneId)?.leaf
      const target = budgetWarningTarget(leaf, leaf?.sessionId ? ptyManager.getSession(leaf.sessionId) : null)
      if (!target) continue // Health retains the project warning when there is no lead awake to message.
      try {
        const text = `[Project disk budget] ${p.name}: ${(p.bytes! / 1e9).toFixed(1)} GB of ${(p.budgetBytes / 1e9).toFixed(1)} GB budget on ${usageReport.day}. Worker trees + registered scratch + session temp, estimated (APFS shares blocks). Close finished lanes and review rescued cleanup; do not remove unrescued work. Budget: .hormesis/disk-budget.json.`
        // 667c: with a Secretary in the project the daily note goes to it (the lead hears of it with its next message; a
        // Secretary that cannot take it leaves it to the lead). Health keeps the warning either way.
        if (routineNotice(lead!.paneId, text)) continue
        void ptyManager.queueInput(target, text, { source: 'disk-budget', replaceKey: `disk-budget:${p.id}` }).delivery.catch(err => logger.warn(`disk budget warning not delivered: ${err}`))
      } catch (err) { logger.warn(`disk budget warning not queued: ${err}`) }
    }
  } catch (err) { logger.warn(`daily disk census failed: ${err}`) }
  finally { usagePending = false }
}

/** Lanes and harness hosts ask before spawning: `pause` below 10 GB free. */
export function diskPressure(): PressureLevel { return service ? service.pressure() : 'ok' }

/**
 * The host governor's way in (BRIEF-janitor.md item 3: "governor acts").
 *
 * The governor PUSHES — it calls this on an amber and on a red transition, and
 * nothing in the janitor imports the governor. That direction is the lesson
 * from agent-sleep-memory: a policy module that imports the governor drags
 * Electron and the database into every test that evaluates one entry.
 *
 * Amber is where the founder's 97 % afternoon should have ended: reap now,
 * rather than print a warning for four hours. A pass never deletes a candidate
 * tree (the policy only ever REPORTS one) and never touches a process, so
 * nothing here can interrupt a release build — the agent, INBOX 10:58.
 */
export async function runJanitorPass(trigger: string): Promise<{ freed: FreedBytes; deleted: number; summary: string; paths: string[] }> {
  const svc = scratchGc()
  const before = svc.report()?.lastRun ?? null
  const report = await svc.pass(trigger)
  const run = report.lastRun
  const acted = run && run !== before ? run : null
  const paths = acted ? svc.lastDeletedPaths() : []
  const freed = freedBytesOf(acted)
  const summary = acted
    ? `${trigger}: freed ${describeFreed(freed)} from ${acted.deleted} entr${acted.deleted === 1 ? 'y' : 'ies'}`
    : `${trigger}: nothing to reap (${formatBytes(report.deletableBytes)} deletable${report.errors.length ? ', scan incomplete' : ''})`
  logger.info(`[janitor] ${summary}`)
  return { freed, deleted: acted?.deleted ?? 0, summary, paths }
}


export function scratchGc(): ScratchGcService {
  return (service ??= new ScratchGcService(scratchGcLiveHost))
}

export function startScratchGc(): void {
  if (timer) return
  const svc = scratchGc()
  startupTimer = setTimeout(() => { void svc.pass('startup').catch((err) => logger.warn(`startup pass failed: ${err}`)).finally(() => void refreshDiskUsage()) }, SCRATCH_GC_STARTUP_DELAY_MS)
  startupTimer.unref?.()
  timer = setInterval(() => { void svc.pass('timer').catch((err) => logger.warn(`pass failed: ${err}`)).finally(() => void refreshDiskUsage()) }, SCRATCH_GC_TICK_MS)
  timer.unref?.()
  pressureTimer = setInterval(() => { void svc.pressureTick().catch((err) => logger.warn(`pressure tick failed: ${err}`)) }, SCRATCH_GC_PRESSURE_TICK_MS)
  pressureTimer.unref?.()
  // A pane archive or close is when a session's scratch usually becomes dead.
  tabStore.setScratchGcTrigger?.((why) => {
    const now = Date.now()
    if (now - lastTriggerAt < TRIGGER_DEBOUNCE_MS) return
    lastTriggerAt = now
    setTimeout(() => { void svc.pass(why).catch((err) => logger.warn(`${why} pass failed: ${err}`)) }, 15_000).unref?.()
  })
  logger.info(`scratch GC started (hourly + on pane archive/close + disk pressure every 5 min; automatic: ${getScratchGcPrefsSync().auto ? 'on' : 'off until the first run is confirmed'})`)
}

export function stopScratchGc(): void {
  client?.stop()
  if (timer) clearInterval(timer)
  if (pressureTimer) clearInterval(pressureTimer)
  if (startupTimer) clearTimeout(startupTimer)
  timer = pressureTimer = startupTimer = null
  tabStore.setScratchGcTrigger?.(null)
}
