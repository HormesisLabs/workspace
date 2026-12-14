import { workVolumeHealth } from '../work-volume/health'
import { withParkedInteractionState } from '../interaction-parked-reader'
import { secretExecHealthSnapshot } from '../secrets/exec-host'
import { agentLivenessHost } from '../agent-liveness-wiring'
/**
 * Workspace Health's live source: builds a HealthSnapshot from the real stores.
 * READ-ONLY — nothing here types, spawns, suspends or writes.
 *
 * `base()` is one in-memory pass (pty-manager, tab-store, the graph runner,
 * the interaction ledger, the toast counter) plus the terminal measurement,
 * which is two async subprocesses (`lsof -p`, `sysctl`, cached) and a readdir.
 * `enrich()` does only what the invariants' plan asks for: the shared ps
 * snapshot for foreground owners, a capped number of bounded transcript tails,
 * and graph.resume's own resume-needs for runs a restart may have cut off.
 */
import { execFile } from 'child_process'
import { readdir, readlink, readFile, stat } from 'fs/promises'
import { promisify } from 'util'
import { ptyManager } from '../pty-manager'
import { freedBytesOf } from '../scratch-gc/freed'
import { diskKeeperSnapshot } from '../disk-keeper-host'
import { scratchGc, dailyDiskUsage } from '../scratch-gc/host'
import { widgetsService } from '../widgets/host'
import { hostGovernor } from '../host-governor'
import { heavySlots } from '../heavy-slots'
import type { IdleShadow } from '../idle-clock-shadow'
import { reclaimedStillAsleep } from '../stalled-reclaim'
import { retireReport } from '../retire-host'
import { codeSigningState } from '../code-signing'
import { docsFactsOf, lanes, projectRootOf as projectRootForDocs } from '../lanes/host'
import { allAccountFacts } from '../accounts/account-facts'
import { liveAccountGroups } from '../accounts/account-groups-host'
import { oneProfilePerAccount } from '../accounts/account-groups'
import { accountStore } from '../accounts/profiles'
import { effectiveDefaultId } from '../accounts/identity-host'
import { capacityForProfile, lastCapacitySnapshot } from '../accounts/capacity-host'
import { contextCaps } from '../context-caps/live'
import { getContextCapsPrefsSync } from '../settings'
import type { HealthAccount } from './invariants'
import * as surfaces from '../surface-service'
import { tabStore } from '../tab-store'
import { interactions } from '../agent-interactions'
import { homeLayoutSaveState } from '../home-layout-health'
import { nodeMissingSince } from '../node-runtime'
import { notificationStats } from '../toast'
import { reroutedNotices } from '../needs-you-reroute'
import { subagentDenials } from '../subagent-guard'
import { getProcessStartedAt, restoreRunHistory, resumeNeeds, runHealthSnapshot } from '../agent-graph/runner'
import { agentOwnsForeground } from '../claude-discovery'
import { readAgentLastMessage } from '../agent-last-message'
import { resolveConversationPath } from '../conversation-tail'
import { resolveCodexRolloutPath } from '../codex-discovery'
import { restartResume } from '../restart-resume'
import type { AgentInteraction } from '../../../shared/agent-interactions'
import { HEALTH_THRESHOLDS, type HealthInteraction, type HealthPane, type HealthScratch, type HealthSnapshot, type HealthTerminals } from './invariants'
import type { HealthSource } from './service'
import { linkTaint as linkTaintStore } from '../link/provenance'
import { lsofHealthErrors } from '../lsof-missing'

const execFileP = promisify(execFile)

// ── Terminals ──────────────────────────────────────────────────────────────

/** `/dev/ptmx` descriptors in `lsof -Fn` output (one `n<name>` line per fd). */
export function countPtmxInLsof(stdout: string): number {
  let n = 0
  for (const line of stdout.split('\n')) if (line === 'n/dev/ptmx') n++
  return n
}

export function countTtyEntries(names: string[], platform: NodeJS.Platform = process.platform): number {
  const re = platform === 'linux' ? /^\d+$/ : /^ttys\d+$/
  return names.filter((n) => re.test(n)).length
}

let ptmxMaxCache: number | null | undefined

export async function measureTerminals(livePtys: number, pid = process.pid, platform: NodeJS.Platform = process.platform): Promise<HealthTerminals | null> {
  if (platform === 'darwin') {
    if (ptmxMaxCache === undefined) {
      ptmxMaxCache = await execFileP('sysctl', ['-n', 'kern.tty.ptmx_max'], { timeout: 5000 })
        .then(({ stdout }) => Number(stdout.trim()) || null).catch(() => null)
    }
    const [fds, ttys] = await Promise.all([
      execFileP('lsof', ['-p', String(pid), '-Fn'], { timeout: 10_000, maxBuffer: 32 * 1024 * 1024 })
        .then(({ stdout }) => countPtmxInLsof(stdout))
        // lsof exits 1 when some fds are unreadable but still prints the rest.
        .catch((err: { stdout?: string }) => (typeof err?.stdout === 'string' && err.stdout ? countPtmxInLsof(err.stdout) : null)),
      readdir('/dev').then((names) => countTtyEntries(names, platform)).catch(() => null),
    ])
    return { ptmxFds: fds, ptmxMax: ptmxMaxCache, systemTtys: ttys, livePtys }
  }
  if (platform === 'linux') {
    if (ptmxMaxCache === undefined) {
      ptmxMaxCache = await readFile('/proc/sys/kernel/pty/max', 'utf8').then((s) => Number(s.trim()) || null).catch(() => null)
    }
    const fds = await readdir(`/proc/${pid}/fd`)
      .then(async (names) => (await Promise.all(names.map((n) => readlink(`/proc/${pid}/fd/${n}`).catch(() => '')))).filter((t) => t === '/dev/ptmx' || t === '/dev/pts/ptmx').length)
      .catch(() => null)
    const ttys = await readdir('/dev/pts').then((names) => countTtyEntries(names, platform)).catch(() => null)
    return { ptmxFds: fds, ptmxMax: ptmxMaxCache, systemTtys: ttys, livePtys }
  }
  return null
}

// ── Source ─────────────────────────────────────────────────────────────────

export function toHealthInteractions(items: AgentInteraction[]): HealthInteraction[] {
  const answered = new Set(items.filter((i) => i.replyTo).map((i) => i.replyTo!))
  return withParkedInteractionState(items).map((i) => ({
    id: i.id, at: i.at, updatedAt: i.updatedAt, kind: i.kind, status: i.status, confirmation: i.confirmation,
    sourceTitle: i.source.title, sourceKey: i.source.paneId ?? i.source.sessionId,
    target: { paneId: i.target.paneId, sessionId: i.target.sessionId, title: i.target.title },
    // 213 B: a closed hand-off (pane closed, DELIVERED/DONE, marked done) is answered as surely as a reply.
    parked: i.parked, error: i.error, answered: answered.has(i.id) || !!i.closed,
  }))
}

/** Fresh transcript reads per evaluation; older answers are reused for a while. */
export const TRANSCRIPT_READS_PER_TICK = 12
export const TRANSCRIPT_CACHE_MS = 5 * 60_000

export class LiveHealthSource implements HealthSource {
  private pids = new Map<string, { pid: number; kind: 'claude' | 'codex' | 'antigravity' }>()
  private transcripts = new Map<string, { at: number; identity: string; path: string | null; value: HealthPane['transcript'] }>()

  async base(): Promise<{ snapshot: HealthSnapshot; errors: string[] }> {
    const errors: string[] = []
    const now = Date.now()
    // 571: the census behind `liveAgentsShown`; it otherwise runs only while something waits for a slot.
    void ptyManager.refreshAgentResidents().catch(() => {})
    const rows = new Map(ptyManager.getHealthRows(now).map((r) => [r.sessionId, r]))
    this.pids = new Map([...rows.values()].map((r) => [r.sessionId, { pid: r.pid, kind: r.kind }]))
    const panes: HealthPane[] = []
    const inbox = ptyManager.getInboxSnapshot()
    const interrupted = new Map(restartResume().list().map((a) => [a.paneId, a]))
    for (const p of tabStore.listActiveAgentPanes()) {
      const r = rows.get(p.sessionId)
      if (!r && !p.restoringAsleep) continue
      const mark = interrupted.get(p.paneId)
      const trust = ptyManager.trustPrompt(p.sessionId)
      panes.push({
        capability: agentLivenessHost().livenessOf(p.sessionId)?.capability,
        liveness: agentLivenessHost().livenessOf(p.sessionId) ?? null,
        paneId: p.paneId, sessionId: p.sessionId, tabId: p.tabId, projectId: p.domainId, group: p.group,
        title: p.displayName, kind: p.kind, state: r?.state ?? 'idle', suspended: r?.suspended ?? true,
        conversationId: (p.kind === 'claude' ? p.claudeSessionId : p.codexSessionId) ?? null,
        spawnedAt: r?.spawnedAt ?? now, agentStartedAt: r?.agentStartedAt ?? null, lastAgentOutputAt: r?.lastAgentOutputAt ?? 0,
        lastHumanInputAt: r?.lastHumanInputAt ?? 0, blockedSince: r?.blockedSince ?? null, stateSince: null,
        wakeHookMissing: p.kind === 'claude' ? wakeHookMissing(p.sessionId, inbox) : undefined,
        trustPrompt: trust ? { ...trust, folder: p.cwd ?? null } : undefined,
        interrupted: mark ? { at: mark.cutAt, reason: mark.reason, source: mark.source, parked: mark.continue?.status === 'parked' ? mark.continue.detail : undefined, refused: mark.continue?.status === 'refused' ? mark.continue.detail : undefined, auto: mark.continue?.via === 'auto' || undefined } : null,
      })
    }
    let runs: HealthSnapshot['runs'] = []
    try {
      await restoreRunHistory()
      runs = runHealthSnapshot()
    } catch (err) { errors.push(`graph runs: ${err instanceof Error ? err.message : String(err)}`) }
    let items: HealthInteraction[] = []
    try { items = toHealthInteractions(await interactions().list()) } catch (err) { errors.push(`interactions: ${err instanceof Error ? err.message : String(err)}`) }
    const interactionStore = await interactions().stats().catch(err => { errors.push(`interaction stats: ${err}`); return undefined })
    errors.push(...lsofHealthErrors()) // a missing lsof, once seen this run, stays on the health report
    const ptys = ptyManager.getPtyCounts()
    const terminals = await measureTerminals(ptys.live).then((t) => (t ? { ...t, spawnedPtys: ptys.spawned } : t)).catch((err) => { errors.push(`terminals: ${err}`); return null })
    return {
      snapshot: {
        now, bootAt: getProcessStartedAt(), panes, runs, interactions: items, interactionStore, terminals,
        slots: { queued: ptyManager.budgetQueueLength(), ...tabStore.getSlotBlockers() },
        idleNotSleeping: await idleNotSleepingSnapshot(tabStore.getIdleShadow(), now),
        slotsFreed: reclaimedStillAsleep((paneId) => tabStore.findPaneById(paneId)?.leaf.archived?.at),
        secretExecRuns: secretExecHealthSnapshot(),
        linkTaintFull: linkTaintStore()?.fullSince() ?? null,
        notifications: notificationStats(HEALTH_THRESHOLDS.notificationWindowMs, now),
        reroutedNotices: reroutedNotices(now),
        subagentDenials: subagentDenials(now),
        scratch: scratchSnapshot(),
        diskKeeper: diskKeeperSnapshot(),
        workVolumes: await workVolumeHealth(),
        widgets: widgetsHealth(),
        mapLayout: homeLayoutSaveState(),
        nodeMissingSince: nodeMissingSince(),
        scheduleHolds: await scheduleHoldsHealth(),
        host: hostGovernor().current(),
        untracked: heavySlots().untracked(),
        heavyHeld: heavySlots().heldQueue(),
        accounts: accountsSnapshot(),
        capacityPressure: capacityPressureSnapshot(),
        context: contextSnapshot(),
        // Auto-retire's last tick (null until the first dry run, a minute after boot).
        retire: retireReport(now),
        // Read once per process; null in dev and off macOS.
        signing: await codeSigningState().catch((err) => { errors.push(`code signing: ${err instanceof Error ? err.message : String(err)}`); return null }),
        ...laneSnapshot(),
      },
      errors,
    }
  }

  async enrich(snap: HealthSnapshot, plan: { foreground: string[]; transcript: string[]; resumeRuns: string[] }): Promise<string[]> {
    const errors: string[] = []
    const bySession = new Map(snap.panes.map((p) => [p.sessionId, p]))
    await Promise.all(plan.foreground.map(async (sessionId) => {
      const target = this.pids.get(sessionId)
      const pane = bySession.get(sessionId)
      if (!target || !pane) return
      pane.ownsForeground = await agentOwnsForeground(target.pid, target.kind).catch(() => null)
    }))
    // Sequential bounded tail reads, at most TRANSCRIPT_READS_PER_TICK fresh
    // ones; recent answers are reused so a large plan is covered over a few
    // minutes instead of in one burst.
    let reads = 0
    for (const id of this.transcripts.keys()) if (!bySession.has(id)) this.transcripts.delete(id)
    // A bounded scan's unvisited panes are unknown, not recovered. Keep their
    // observed stops visible between scan turns; identity changes invalidate them.
    for (const [sessionId, cached] of this.transcripts) {
      // 726: an unanswered sign-in error (the pane where /login ran: a proof follows it, yet its task waits) stays too.
      if (!cached.value?.limitStop && !cached.value?.loginStop && !cached.value?.loginError) continue
      const pane = bySession.get(sessionId), leaf = tabStore.findPaneBySessionId(sessionId)?.leaf
      if (pane && leaf && cached.identity === `${leaf.claudeSessionId ?? leaf.codexSessionId}:${leaf.accountProfileId}:${leaf.accountMovedAt}`) pane.transcript = cached.value
    }
    for (const sessionId of plan.transcript) {
      const pane = bySession.get(sessionId)
      const leaf = tabStore.findPaneBySessionId(sessionId)?.leaf
      if (!pane || !leaf) continue
      const identity = `${leaf.claudeSessionId ?? leaf.codexSessionId}:${leaf.accountProfileId}:${leaf.accountMovedAt}`
      const prior = this.transcripts.get(sessionId)
      const cached = prior?.identity === identity ? prior : undefined
      try {
        // A cached answer is reused only while the transcript file is unchanged
        // (one stat): a prompt recorded since must never read as "not taken".
        if (cached?.path && snap.now - cached.at < TRANSCRIPT_CACHE_MS) {
          const mtime = await stat(cached.path).then((st) => st.mtimeMs, () => null)
          if (mtime != null && mtime === cached.value?.mtime) { pane.transcript = cached.value; continue }
        } else if (cached && !cached.path && snap.now - cached.at < TRANSCRIPT_CACHE_MS) {
          pane.transcript = cached.value
          continue
        }
        if (reads >= TRANSCRIPT_READS_PER_TICK) continue
        reads++
        // K1 r4 (Codex review r2 item 1): the conversation whose transcript this read is, taken with its path. The pane
        // was sampled earlier (`conversationId`), and a same-PTY switch since (/clear, /resume) reads another one: the
        // stop it shows is that one's, never the sample's (login-stop-host compares the two).
        const readConversation = (leaf.paneKind === 'codex' ? leaf.codexSessionId : leaf.claudeSessionId) ?? null
        const path = leaf.paneKind === 'codex'
          ? leaf.codexSessionId ? resolveCodexRolloutPath(leaf.codexRolloutPath, leaf.codexSessionId) : null
          : leaf.claudeSessionId ? await resolveConversationPath({ sessionId: leaf.claudeSessionId, cwd: leaf.cwd, ownPane: true }) : null
        if (!path) pane.transcript = null
        else {
          const [st, msg] = await Promise.all([stat(path), readAgentLastMessage(leaf, 200, { resolvePath: async () => path })])
          const stop = msg.found ? msg.limitStop : undefined
          // 685: login evidence counts for the folder the pane runs in now, so only what was written after its move here.
          const loginStop = msg.found ? msg.loginStop : undefined
          const loginOkAt = msg.found ? msg.loginOkAt : undefined
          // 726: the pane's own newest sign-in error and newest real reply, for the resume once its folder works again.
          const loginError = msg.found ? msg.loginError : undefined
          const replyAt = msg.found ? msg.replyAt : undefined
          const interruptAt = msg.found ? msg.interruptAt : undefined
          pane.transcript = { conversationId: readConversation, ...(msg.found && msg.observedModel ? { observedModel: msg.observedModel } : {}), turnEnded: msg.found ? msg.turnEnded : null, lastAt: msg.found ? msg.timestamp : null, mtime: st.mtimeMs, promptAt: msg.found ? msg.turnStartedAt : null, ...(stop && stop.at > (leaf.accountMovedAt ?? 0) ? { limitStop: stop } : {}),
            ...(loginStop && loginStop.at > (leaf.accountMovedAt ?? 0) ? { loginStop } : {}), ...(loginOkAt !== undefined && loginOkAt > (leaf.accountMovedAt ?? 0) ? { loginOkAt } : {}),
            ...(loginError && loginError.at > (leaf.accountMovedAt ?? 0) ? { loginError } : {}), ...(replyAt !== undefined ? { replyAt } : {}),
            ...(interruptAt !== undefined ? { interruptAt } : {}) }
        }
        this.transcripts.set(sessionId, { at: snap.now, identity, path, value: pane.transcript })
      } catch (err) {
        errors.push(`transcript ${sessionId}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    if (plan.resumeRuns.length) snap.resumeNeeds = {}
    for (const runId of plan.resumeRuns) {
      try {
        const r = await resumeNeeds(runId)
        if (r.ok) snap.resumeNeeds![runId] = r.needs
      } catch (err) {
        errors.push(`resume needs ${runId}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    return errors
  }
}

/** 320: a hooked Claude pane with messages waiting and no wake poll listening (HealthPane.wakeHookMissing). */
function wakeHookMissing(sessionId: string, inbox: Record<string, { count: number }>): HealthPane['wakeHookMissing'] {
  const waiting = inbox[sessionId]?.count ?? 0
  if (!waiting) return undefined
  const w = ptyManager.wakeHookStatus(sessionId)
  if (w?.resumeNoHookSince !== undefined) return { waiting, since: w.resumeNoHookSince, how: 'resume' } // 452 (the agent, the agent)
  if (!w || !w.hooked || w.listening || !w.idle) return undefined
  return { waiting, since: w.ended?.at ?? null, how: w.ended?.how ?? null }
}

/** Scratch GC's last scan as Health reads it; the scan itself runs on the GC's own schedule (hourly, on pane archive/close). */
/** 310 r2: imported lazily so Health does not pull the scheduler (and its timer state) into its own module graph. */
async function scheduleHoldsHealth(): Promise<HealthSnapshot['scheduleHolds']> {
  try { return (await import('../agent-graph/scheduler')).scheduleHolds() } catch { return null }
}

function widgetsHealth(): HealthSnapshot['widgets'] {
  try { return widgetsService().healthSnapshot() } catch { return null }
}

function scratchSnapshot(): HealthScratch | null {
  const r = scratchGc().report()
  if (!r) return null
  return {
    dailyDisk: typeof dailyDiskUsage === 'function' ? dailyDiskUsage() : null,
    scannedAt: r.scannedAt, freeBytes: r.disk?.freeBytes ?? null, totalBytes: r.disk?.totalBytes ?? null,
    reclaimableBytes: r.reclaimableBytes, deletableBytes: r.deletableBytes, sessions: r.sessions, unregistered: r.unregistered,
    incomplete: r.errors.length > 0, unchecked: r.unchecked,
    reportBytes: r.reportBytes, trashBytes: r.trashBytes, foreign: r.foreign, pressure: r.pressure, autoEnabled: r.autoEnabled,
    // The volume's real delta when we could read it, the `du` sum marked as an estimate when we could not (r3).
    lastRun: r.lastRun ? { at: r.lastRun.at, freedBytes: freedBytesOf(r.lastRun).bytes, measured: freedBytesOf(r.lastRun).measured, deleted: r.lastRun.deleted } : null,
    line: r.summary,
    // Newest last (BRIEF-janitor.md item 4), capped: this rides the Health push to the renderer.
    preview: scratchGc().preview(25).map((e) => ({ path: e.path, bytes: e.bytes, reason: e.reason, needsConfirm: e.needsConfirm })),
    // 311: the biggest registered lane copies (the low-disk line names them).
    copies: scratchGc().copies(10).map((c) => ({ path: c.path, bytes: c.bytes, ownerName: c.ownerName, reason: c.reason, cleanable: c.cleanable })),
  }
}

/** The last computed capacity snapshot's fleet pressure (never awaited here; capacity-host caches it). */
function capacityPressureSnapshot(): HealthSnapshot['capacityPressure'] {
  try { return lastCapacitySnapshot()?.pressure ?? null } catch { return null }
}

/** Context caps' last tick (never awaited; the host caches it). */
function contextSnapshot(): HealthSnapshot['context'] {
  try {
    const host = contextCaps(), last = host.last()
    if (!last) return null
    const deferred = new Map(host.deferrals().map((d) => [d.paneId, d.reason]))
    const accountOf = (paneId: string) => { const f = tabStore.findPaneById(paneId); return f ? host.accountIdOf((f.leaf as { accountProfileId?: string }).accountProfileId ?? null) : null }
    return {
      at: last.at, top: last.top, rotationsToday: last.rotationsToday, rotate: getContextCapsPrefsSync().rotate,
      proposals: last.proposals.map((p) => ({
        paneId: p.paneId, tabId: tabStore.findPaneById(p.paneId)?.tabId ?? null, name: p.name, role: p.role, level: p.level, action: p.action, when: p.when, why: p.why,
        deferred: p.deferred, deferReason: deferred.get(p.paneId) ?? null, emergency: p.emergency !== null, protectedPane: p.protectedPane, account: accountOf(p.paneId),
      })),
      accounts: host.accountLevels(),
    }
  } catch { return null }
}

/** One entry per ACCOUNT (two directories of one sign-in are one) with its weekly headroom, for the account-headroom invariant. */
function accountsSnapshot(): HealthAccount[] {
  try {
    const facts = allAccountFacts()
    const groups = liveAccountGroups()
    const store = accountStore()
    const routed = effectiveDefaultId()
    return oneProfilePerAccount(groups, store.snapshot().profiles).map((p) => {
      const members = groups.members.get(p.id) ?? [p.id]
      let left: number | null = null, at = -1, resetsAt: number | null = null, stale = false, agents = 0
      for (const m of members) {
        const f = facts.get(m); if (!f) continue
        agents += f.agents
        if (f.weekLeftPercent !== null && (f.observedAt ?? 0) > at) { left = f.weekLeftPercent; at = f.observedAt ?? 0; resetsAt = f.resetsAt; stale = f.stale }
      }
      return { id: p.id, label: p.label, weekLeftPercent: left, resetsAt, stale, agents, newAgentsHere: members.includes(routed), fable: capacityForProfile(p.id)?.fable ?? null }
    })
  } catch {
    return []
  }
}

/** Open lanes with their lead, and each lead's `status` surface update time (docs/PLAN-LANES.md addendum). */
function laneSnapshot(): Pick<HealthSnapshot, 'lanes' | 'leadBoards' | 'coordinationLanes' | 'projectDocs'> {
  try {
    const coordinationLanes = lanes().list({ open: true })
    const open = coordinationLanes.map((l) => ({ id: l.id, leadPaneId: l.lead?.paneId ?? null, leadName: l.lead?.name ?? null, projectId: l.project, createdAt: l.createdAt }))
    const leadBoards: Record<string, number> = {}
    for (const s of surfaces.list({ viewer: 'status', key: 'status' })) if (s.provenance.paneId) leadBoards[s.provenance.paneId] = Math.max(leadBoards[s.provenance.paneId] ?? 0, Date.parse(s.updatedAt) || 0)
    // 482: per project with open lanes, its newest lead and the project's STATUS.md / docs/INDEX.md.
    const projectDocs: NonNullable<HealthSnapshot['projectDocs']> = []
    const byProject = new Map<string, typeof coordinationLanes[number]>()
    for (const l of coordinationLanes) if (l.project && l.lead && (!byProject.has(l.project) || byProject.get(l.project)!.updatedAt < l.updatedAt)) byProject.set(l.project, l)
    for (const [projectId, l] of byProject) {
      const root = projectRootForDocs(projectId)
      if (!root) continue
      const d = docsFactsOf(root)
      if (d.status) projectDocs.push({ projectId, leadPaneId: l.lead?.paneId ?? null, leadName: l.lead?.name ?? null, statusPath: d.status.path, statusAgeMs: d.status.ageMs, index: d.index })
    }
    return { lanes: open, leadBoards, coordinationLanes, projectDocs }
  } catch {
    return { lanes: [], leadBoards: {} }
  }
}

/** L1 H: Health's view of the last sweep's shadow (`idle-not-sleeping`). */
async function idleNotSleepingSnapshot(s: IdleShadow | null, now: number): Promise<HealthSnapshot['idleNotSleeping']> {
  if (!s) return null
  // Review r1 item 2 / r2 item 2: re-established live before reporting (rows, then current obligations, read fresh); a
  // pane that slept, worked, closed or owes something since the sweep is not raised, and unknown eligibility raises nothing.
  const panes = await tabStore.idleNotSleepingNow(now).catch(() => [])
  return { timerMs: s.timerMs, v2: s.v2, at: s.at, panes: panes.map(({ sessionId, name, oldIdleMs, newIdleMs }) => ({ sessionId, name, oldIdleMs, newIdleMs })) }
}
