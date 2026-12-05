import { tickPollingWarnings } from './polling-warning-live'
import { liveResponder } from './responder-live'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import { app } from 'electron'
import { isNotNull } from 'drizzle-orm'
import { domains, getDb } from '../database'
import { getLogger } from '../logger'
import { getLaunchEnv } from '../login-env'
import { parseCron } from '../agent-graph/cron'
import { reportsService } from '../reports/host'
import { MONITORS_DIR, readBundle, snapshotBundle, verifySnapshot } from './bundle'
import { runMonitor } from './process'
import { monitorSecretsFrom } from './vault-secrets'
import { secretsStore } from '../secrets/host'
import { MonitorsService, type MonitorsPorts, type MonitorsState } from './service'
import { approvalFromCard, postMonitorApproval, type ApprovalJudge } from './approval'
import { clockIn, periodOfIn } from './tz'
import { createMonitorDelivery } from './delivery'
import { registerToastActionPrefix } from '../toast-actions'
import { MONITOR_INCIDENT_ACTION } from '../../../shared/monitor-incident'
import { execFile } from 'child_process'
import { createMonitorScheduler, dueOccurrence, occurrencesBetween, reapOrphans, type OrphanProcess, type OrphanStore } from './scheduler'

/**
 * Monitors — live ports (lane 338 v2). Manifests: `<project>/.hormesis/monitors/`.
 * State: `userData/monitors/state.json` (atomic). Snapshots of approved bundles:
 * `userData/monitors/snapshots/<hash>/`. One tick every 15 s offers due runs to
 * the scheduler queue (2 at a time) and runs delivery timers. Runs happen in
 * main, off any render path; the renderer only hears the reports push.
 */

const logger = getLogger('monitors')
export const MONITORS_TICK_MS = 15_000
const APPROVAL_TTL_MS = 7 * 24 * 3_600_000

const dir = () => { const d = join(app.getPath('userData'), 'monitors'); if (!existsSync(d)) mkdirSync(d, { recursive: true }); return d }

function roots(): Array<{ projectId: string; projectName: string; root: string }> {
  try {
    return getDb().select({ id: domains.id, name: domains.name, p: domains.projectPath }).from(domains).where(isNotNull(domains.projectPath)).all()
      .filter((d) => d.p).map((d) => ({ projectId: d.id, projectName: d.name ?? 'Project', root: d.p as string }))
  } catch { return [] }
}

function loadState(): MonitorsState {
  try {
    const raw = JSON.parse(readFileSync(join(dir(), 'state.json'), 'utf8')) as Partial<MonitorsState>
    return { records: raw.records && typeof raw.records === 'object' ? raw.records : {}, previews: raw.previews && typeof raw.previews === 'object' ? raw.previews : {},
      // 438 r4: pending row actions survive a restart (the service retries them once at start).
      rowIntents: raw.rowIntents && typeof raw.rowIntents === 'object' ? raw.rowIntents : {} }
  } catch { return { records: {}, previews: {} } }
}

/** Process groups of runs in flight, persisted so a crash's orphans are reaped at the next boot (never a PID guessed). */
type OrphanRow = OrphanProcess & { cmd: string; lstart?: string }
/** The process's start time as ps reports it: with the pgid it identifies THIS process, not a reused PID. */
const startOf = (pid: number) => new Promise<string | null>((resolve) => execFile('ps', ['-o', 'lstart=', '-p', String(pid)], (err, out) => resolve(err ? null : out.trim() || null)))
const orphansPath = () => join(dir(), 'inflight.json')
const readOrphans = (): OrphanRow[] => { try { const v = JSON.parse(readFileSync(orphansPath(), 'utf8')); return Array.isArray(v) ? v : [] } catch { return [] } }
const writeOrphans = (rows: OrphanRow[]) => { const p = orphansPath(); writeFileSync(`${p}.tmp`, JSON.stringify(rows), 'utf8'); renameSync(`${p}.tmp`, p) }
const orphanStore: OrphanStore = {
  list: () => readOrphans(),
  // Alive AND the same process: identical start time and still this monitor's snapshot script (a reused PID is neither).
  isOwnedAlive: async (run) => {
    const row = readOrphans().find((r) => r.runId === run.runId)
    if (!row?.lstart) return false // never signal a group whose identity was not recorded
    try { process.kill(run.pgid, 0) } catch { return false }
    if ((await startOf(run.pgid)) !== row.lstart) return false
    return new Promise<boolean>((resolve) => execFile('ps', ['-o', 'command=', '-p', String(run.pgid)], (err, out) => resolve(!err && out.includes(row.cmd))))
  },
  killGroup: async (pgid) => {
    try { process.kill(-pgid, 'SIGKILL') } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err }
  },
  forget: async (runId) => { writeOrphans(readOrphans().filter((r) => r.runId !== runId)) },
}

async function judgeFor(projectId: string | null): Promise<ApprovalJudge> {
  const { postJudgeCard, awaitJudge } = await import('../judge-service')
  return {
    post: async (raw) => {
      const posted = await postJudgeCard(raw, { paneId: null, tabId: null, projectId, cwd: null, agentName: 'Workspace · monitors' })
      return posted.ok ? { ok: true, cardId: posted.card.id } : { ok: false, error: posted.error }
    },
    wait: async (cardId, timeoutMs) => approvalFromCard(await awaitJudge(cardId, timeoutMs)),
  }
}

let service: MonitorsService | null = null
let scheduler: ReturnType<typeof createMonitorScheduler> | null = null
let timer: ReturnType<typeof setInterval> | null = null

function ports(): MonitorsPorts {
  const loginEnv = () => getLaunchEnv() // G1b A11: with the saved login PATH before this run's capture
  scheduler ??= createMonitorScheduler({ execute: (job) => monitorsService().execute(job), log: { warn: (m) => logger.warn(m) } })
  const sched = scheduler
  return {
    roots,
    listManifests: (root) => {
      const d = join(root, MONITORS_DIR)
      if (!existsSync(d)) return []
      return readdirSync(d).filter((n) => n.endsWith('.json')).sort().map((n) => {
        try { return { stem: n.slice(0, -5), raw: JSON.parse(readFileSync(join(d, n), 'utf8')) as unknown } } catch (err) { return { stem: n.slice(0, -5), raw: null, readError: `unreadable: ${err instanceof Error ? err.message : String(err)}` } }
      })
    },
    readBundle,
    snapshot: (hash, files) => snapshotBundle(join(dir(), 'snapshots'), hash, files),
    verifySnapshot,
    cronValid: (expr) => { try { parseCron(expr); return null } catch (err) { return err instanceof Error ? err.message : String(err) } },
    run: async (i) => {
      const runId = randomBytes(6).toString('hex')
      const cmd = join(i.snapshotRoot, MONITORS_DIR, i.manifest.script)
      try {
        return await runMonitor({ ...i, loginEnv: loginEnv(), takeSecrets: monitorSecretsFrom(secretsStore(), i.projectId, i.manifest.name), onSpawn: (pgid) => {
          writeOrphans([...readOrphans(), { runId, pgid, cmd }])
          void startOf(pgid).then((lstart) => { if (lstart) writeOrphans(readOrphans().map((r) => (r.runId === runId ? { ...r, lstart } : r))) })
        } })
      } finally { void orphanStore.forget(runId) }
    },
    // Every byte of the bundle on the card, or refused before posting (approval.ts); decisions read back by card id.
    requestApproval: async (r) => postMonitorApproval(r, await judgeFor(r.projectId), APPROVAL_TTL_MS, Date.now()),
    approvalOf: async (cardId) => { const { getJudge } = await import('../judge-service'); return approvalFromCard(getJudge(cardId)) },
    awaitApproval: async (cardId) => {
      const { getJudge } = await import('../judge-service')
      const expires = Date.parse(getJudge(cardId)?.expiresAt ?? '')
      return (await judgeFor(null)).wait(cardId, Number.isFinite(expires) ? Math.max(1_000, expires - Date.now() + 60_000) : APPROVAL_TTL_MS + 60_000)
    },
    publish: (input) => { const r = reportsService().publishFromMonitor(input); if (!r.ok) logger.warn(`monitor ${input.projectId}/${input.name}: ${r.error}`) },
    arrive: (e) => reportsService().arriveFromMonitor(e),
    health: (key, code, detail) => logger.warn(`[health] monitor ${key} ${code}: ${detail}`),
    shadowLog: (e) => { try { appendFileSync(join(dir(), 'shadow.jsonl'), `${JSON.stringify(e)}\n`) } catch (err) { logger.warn(`shadow log not written: ${err}`) } },
    scheduler: { occurrencesBetween, dueOccurrence, offer: (job) => sched.offer(job) },
    responder: liveResponder,
    delivery: createMonitorDelivery(),
    load: loadState,
    save: (s) => { const p = join(dir(), 'state.json'); writeFileSync(`${p}.tmp`, JSON.stringify(s), 'utf8'); renameSync(`${p}.tmp`, p) },
    now: () => Date.now(),
    newId: () => randomBytes(6).toString('hex'),
    clock: clockIn,
    periodOf: periodOfIn,
    log: { info: (m) => logger.info(m), warn: (m) => logger.warn(m) },
  }
}

export function monitorsService(): MonitorsService { return (service ??= new MonitorsService(ports())) }

export function startMonitors(): void {
  if (timer) return
  const svc = monitorsService()
  void reapOrphans(orphanStore).catch((err) => logger.warn(`monitor orphan cleanup: ${err}`))
  // Approval cards posted before this launch: read their decisions (or wait on them) now, not only from a later tick.
  void svc.reconcileApprovals().catch((err) => logger.warn(`monitor approvals: ${err}`))
  timer = setInterval(() => { try { svc.tick(); void tickPollingWarnings().catch((err) => logger.warn(`polling warning: ${String(err)}`)) } catch (err) { logger.warn(`monitors tick failed: ${err}`) } }, MONITORS_TICK_MS)
  timer.unref?.()
  // 438: the founder's Pause monitor / Snooze 2 h / Dismiss, from the incident's toast card or its Needs-you row.
  // r2: its answer is what really happened; the row shows a refusal or a throw (a failed save) and stays usable.
  registerToastActionPrefix(MONITOR_INCIDENT_ACTION, svc.founderActionHandler((line) => logger.warn(line)))
  logger.info(`monitors started (${svc.list().length} manifest(s))`)
}

export function stopMonitors(): void { if (timer) clearInterval(timer); timer = null }
