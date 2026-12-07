import { handToProjectSecretary, hasSecretaryFor } from '../perma-agents/secretary-host'
import { buildCommit } from '../build-commit'
import { routineNoticeTo } from './routine-notice'
import { routineOwner, helperBrief } from '../approval-helper-host'
import { laneNoticeAudience } from '../../../shared/lanes'
import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { readFile, rm } from 'fs/promises'
import { homedir } from 'os'
import { basename, join, resolve } from 'path'
import { app, BrowserWindow, ipcMain } from 'electron'
import { eq } from 'drizzle-orm'
import { domains, getDb } from '../database'
import { getLogger } from '../logger'
import { ptyManager } from '../pty-manager'
import { tabStore } from '../tab-store'
import { isLeadPane } from '../lead-ownership'
import { pushToast, resolveIncidentNotice } from '../toast'
import { leaves } from '../../../shared/splitTree'
import { IPC } from '../../../shared/ipc-channels'
import { FEATURES } from '../../../shared/feature-flags'
import * as surfaces from '../surface-service'
import type { StatusBoardData } from './board'
import { briefOutcome } from './events'
import { cloneArgs } from '../work-volume/copy'
import { laneFileStem, type LaneRecord } from './schema'
import { LaneService, type LaneGateRun, type LanePaneInfo, type LaneServicePorts } from './service'
import { FileLaneStore, fileLeadDigest } from './store'
import { runGroup } from './gate-group'
import { LEAD_SOURCE, LeadBus } from './lead-events'
import { isOpenLane } from './machine'
import { diskPressure, setLaneDeliveryResolver, setLaneOpenResolver } from '../scratch-gc/host'
import { asleepMs } from '../awake-clock'
import { statSync } from 'fs'
import { laneBaseRef, type LaneShippedIn } from '../../../shared/lanes'
import type { MergedProof } from './ship-proof'
import type { BranchFact, QueuedPaneFact } from './open-work'

/**
 * The live side of lanes (docs/PLAN-LANES.md §3): panes by id, briefs through
 * the draft-safe inbox, the gate on a `cp -c` clone, SHA-256 of the patch, the
 * escalation toast, the Orchestrator inbox line, and the 30 s stall ticker.
 */

const logger = getLogger('lanes')
export const LANE_STALL_TICK_MS = 30_000
/** PLAN-CAPACITY-ALERTS `tight`: the context-caps host registers why an owner may not open a lane (its account's WIP hold). */
let capacityHoldResolver: ((ownerPaneId: string) => string | null) | null = null
export function setCapacityHoldResolver(r: typeof capacityHoldResolver): void { capacityHoldResolver = r }
/** 525: gives back the share of another account's room the resolver reserved, when the lane could not be stored. */
let capacityReleaser: ((ownerPaneId: string) => void) | null = null
export function setCapacityReleaser(r: typeof capacityReleaser): void { capacityReleaser = r }
const GATE_TIMEOUT_MS = 10 * 60_000
const TMP = '/private/tmp'

export const LANE_BRIEF_SOURCE = 'Workspace lane bus (harness)'

function paneInfo(paneId: string): LanePaneInfo | null {
  const found = tabStore.findPaneById(paneId)
  if (!found) return null
  const { leaf, tabId } = found
  const tab = tabStore.get(tabId)
  const sessionId = leaf.sessionId ?? null
  const rt = sessionId ? ptyManager.getSessionRuntime(sessionId) : null
  // Project only this leaf, using the same naming precedence as the active/archived pane lists.
  // A dead, unarchived or non-agent leaf was absent from both lists and keeps the old fallback.
  const projected = (leaf.paneKind === 'claude' || leaf.paneKind === 'codex') && (rt || leaf.restoring || leaf.archived)
  const name = projected && tab
    ? leaf.userTitle ?? (tab.userRenamed && leaves(tab.tree).length === 1 ? tab.title : undefined)
      ?? leaf.agentIdentity?.name ?? leaf.title ?? tab.title
    : leaf.userTitle ?? leaf.agentIdentity?.name ?? paneId
  return {
    paneId,
    sessionId,
    name,
    projectId: tab?.domainId ?? tabStore.getTabDomainId(tabId) ?? null,
    lastOutputAt: rt?.lastAgentOutputAt ?? null,
  }
}

/** 452: the inbox key of a lane brief: one waiting brief per (lane, recipient, kind); the recipient is the queue itself. */
export function laneBriefKey(laneId: string, kind: string): string {
  return `lane:${laneId}:${kind}`
}

/** Draft-safe, readiness-gated delivery; an archived pane wakes first (pty-manager's archivedWaker). */
async function briefPane(target: LanePaneInfo, text: string, stillWanted?: () => boolean, replaceKey?: string, waitForDelivery = false): Promise<{ status: 'delivered' | 'parked' | 'failed'; detail: string }> {
  if (!target.sessionId) return { status: 'failed', detail: 'pane has no session' }
  try {
    // 435 S4 r2: a parked brief is withdrawn if its lane is delivered again before it lands. 452: and one still waiting
    // for the same (lane, kind) in this pane is REPLACED by this one, never appended to (the idle pull's copies).
    const handle = ptyManager.queueInput(target.sessionId, text, { source: LANE_BRIEF_SOURCE, ...(stillWanted ? { stillWanted } : {}), ...(replaceKey ? { replaceKey } : {}) })
    const decision = await handle.decided
    if (decision.parked && !waitForDelivery) {
      // Parked behind the human's draft or a hook boundary: it will still land; the lane records it.
      void handle.delivery.catch(() => {})
      return { status: 'parked', detail: decision.reason ?? 'parked' }
    }
    return briefOutcome(await handle.delivery)
  } catch (err) {
    return { status: 'failed', detail: err instanceof Error ? err.message : String(err) }
  }
}

function run(cmd: string, args: string[], cwd: string | undefined, timeout: number): Promise<{ ok: boolean; output: string }> {
  return new Promise((res) => {
    execFile(cmd, args, { cwd, timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      res({ ok: !err, output: `${stdout ?? ''}${stderr ?? ''}` })
    })
  })
}

const keptClones = new Map<string, string>()

/** The lane's gate command in `cwd`, after the host governor's wait (shared by the patch gate and 435's branch gate).
 *  435 S4 r6: `group` runs it as its own process group, ended and waited for before it returns (`runGroup`). */
async function gateCommand(r: LaneRecord, cwd: string, group = false): Promise<{ ok: boolean; output: string; notRun?: boolean; settled?: boolean }> {
  // G1 A3 r2: a public build never runs a lane's gate line (an agent's shell text in the project). Routes drop it at
  // create; a lane saved with one before is refused here, never run.
  if (!FEATURES.founderTools) return { ok: false, notRun: true, output: 'gate not run: lane gate commands are not run in this build' }
  // Host governor (step 0): a gate is a test run; while the host is red it
  // waits (up to the gate timeout) instead of adding to the load.
  const { hostGovernor } = await import('../host-governor')
  const waitStart = Date.now()
  while (hostGovernor().level() === 'red' && Date.now() - waitStart < GATE_TIMEOUT_MS) await new Promise((res) => setTimeout(res, 15_000))
  if (hostGovernor().level() === 'red') return { ok: false, notRun: true, output: `gate not run: host red for ${Math.round((Date.now() - waitStart) / 1000)}s (${hostGovernor().current().sample?.reasons.join('; ')}); re-deliver when the host is amber` }
  // The gate command is the lane creator's (a compound shell line); same runner as the graph gate.
  const shell = process.platform === 'win32' ? process.env.COMSPEC || 'cmd.exe' : '/bin/sh'
  const args = process.platform === 'win32' ? ['/c', r.gate] : ['-c', r.gate]
  return group ? runGroup(shell, args, cwd, GATE_TIMEOUT_MS) : run(shell, args, cwd, GATE_TIMEOUT_MS)
}

/** 435 S4: a branch lane's gate: the merge check on the base branch's current tip, then the gate on the merged tree. */
async function runBranchGateLive(r: LaneRecord): Promise<LaneGateRun> {
  const { runBranchGate } = await import('./branch')
  const { gitRun } = await import('../worker-trees/host')
  const { prepareTree } = await import('../worker-trees/deps')
  const { diskPressureAt } = await import('../worker-trees/disk')
  const { gateLog, ...run } = await runBranchGate({
    // G1 A3 r2: in a public build a branch lane's gate is its merge check only, whatever gate an older record holds.
    r: FEATURES.founderTools ? r : { ...r, gate: '' }, base: app.getPath('userData'), git: gitRun,
    prepare: (main, tree) => prepareTree({ main, tree, git: gitRun, pressure: () => diskPressureAt(tree) }),
    runGate: async (cwd) => { const g = await gateCommand(r, cwd, true); return { ok: g.ok, output: g.output, ...(g.settled === false ? { settled: false } : {}) } },
    // S4 r3 (ruling E): raw detail (paths, git's own words) goes to the main log only.
    log: (line) => logger.info(line),
    // S4 r7: a proven integration tree goes to the human's Trash, as a worker tree does (none, or another volume: kept).
    trash: join(homedir(), '.Trash'),
  })
  // S4 r4 (ruling 2): the gate's output is this delivery's gate log, never part of the result.
  const log = gateLog === undefined ? null : saveGateLog(r, gateLog)
  return { ...run, ...(log ? { log } : {}) }
}

/** 435 S4 r4: gate logs live in `<userData>/lane-gate-logs/<id>.log`; an id is a safe file stem, never a path. */
const GATE_LOG_ID = /^[A-Za-z0-9._-]{1,160}$/
const GATE_LOG_CAP = 1024 * 1024
const gateLogDir = () => join(app.getPath('userData'), 'lane-gate-logs')

/** Test seam (G1 A3 r2): the two places a lane's gate line could run. */
export const __laneGateForTest = { gateCommand, runBranchGateLive }

function saveGateLog(r: LaneRecord, text: string): string | null {
  const id = `${laneFileStem(r.id)}-r${r.round}-d${r.deliveries ?? 0}-${Date.now()}`.replace(/[^A-Za-z0-9._-]/g, '_')
  try {
    mkdirSync(gateLogDir(), { recursive: true })
    writeFileSync(join(gateLogDir(), `${id}.log`), text.length > GATE_LOG_CAP ? text.slice(-GATE_LOG_CAP) : text)
    return id
  } catch (err) {
    logger.warn(`[lanes] ${r.id}: gate log not saved: ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}

function readGateLog(id: string): string | null {
  if (!GATE_LOG_ID.test(id)) return null
  try { return readFileSync(join(gateLogDir(), `${id}.log`), 'utf8') } catch { return null }
}

/** 435 S4: the branch an owner delivers, resolved through the owner's tree (when it is the tree's branch) or the base. */
async function resolveBranchLive(lane: LaneRecord, ownerPaneId: string, branch: string) {
  const { resolveLaneBranch } = await import('./branch')
  const { gitRun, repoFacts } = await import('../worker-trees/host')
  return resolveLaneBranch({ laneBase: lane.base, branch, ownerIsolation: tabStore.findPaneById(ownerPaneId)?.leaf.isolation, git: gitRun, facts: (d) => repoFacts(d, gitRun), target: lane.target })
}

/** Clone the base (APFS clone, node_modules included), apply the patch, run the gate. */
async function runGateOnClone(r: LaneRecord): Promise<LaneGateRun> {
  const started = Date.now()
  const clone = join(TMP, `hw-lane-gate-${laneFileStem(r.id)}-${new Date(started).toISOString().slice(11, 19).replace(/:/g, '')}`)
  const prev = keptClones.get(r.id)
  if (prev) { keptClones.delete(r.id); await rm(prev, { recursive: true, force: true }).catch(() => {}) }
  const cp = await run('cp', cloneArgs(r.base, clone), undefined, 5 * 60_000)
  if (!cp.ok) throw new Error(`clone failed: ${cp.output.trim().split('\n')[0]}`)
  try {
    for (const junk of ['dist-pack', 'smoke-evidence', '.candidate-checks']) await rm(join(clone, junk), { recursive: true, force: true }).catch(() => {})
    const patch = resolve(r.artifacts.patch!)
    const check = await run('git', ['apply', '--check', '--whitespace=error-all', patch], clone, 60_000)
    if (!check.ok) return { ok: false, summary: `patch does not apply on ${basename(r.base)}: ${check.output.trim().split('\n')[0]}`, durationMs: Date.now() - started }
    const apply = await run('git', ['apply', '--whitespace=error-all', patch], clone, 60_000)
    if (!apply.ok) return { ok: false, summary: `git apply failed: ${apply.output.trim().split('\n')[0]}`, durationMs: Date.now() - started }
    const gate = await gateCommand(r, clone)
    if (gate.notRun) return { ok: false, summary: gate.output, durationMs: Date.now() - started }
    const tail = gate.output.trim().split('\n').filter((l) => l.trim()).slice(-40).join('\n')
    if (gate.ok) return { ok: true, summary: tail.slice(-2_000), durationMs: Date.now() - started }
    keptClones.set(r.id, clone)
    return { ok: false, summary: tail.slice(-2_000) || 'gate exited non-zero with no output', durationMs: Date.now() - started, clone }
  } finally {
    if (!keptClones.has(r.id) || keptClones.get(r.id) !== clone) await rm(clone, { recursive: true, force: true }).catch(() => {})
  }
}

export async function sha256File(path: string): Promise<string | null> {
  try { return createHash('sha256').update(await readFile(path)).digest('hex') } catch { return null }
}

function projectPathOf(projectId: string | null): string | null {
  if (!projectId) return null
  try { return getDb().select({ p: domains.projectPath }).from(domains).where(eq(domains.id, projectId)).get()?.p ?? null } catch { return null }
}

/** One line to the Orchestrator: the lane project's tmp/orchestrator-inbox/INBOX.md when it exists, always the log and an info toast. */
function inboxLine(r: LaneRecord | null, line: string): void {
  if (r && laneNoticeAudience(r) !== 'human') return
  logger.info(`[lanes] → Orchestrator: ${line}`)
  const root = projectPathOf(r?.project ?? null)
  const file = root ? join(root, 'tmp', 'orchestrator-inbox', 'INBOX.md') : null
  if (file && existsSync(file)) {
    const hhmm = new Date().toTimeString().slice(0, 5)
    try { appendFileSync(file, `\n## ${hhmm} lanes → Orchestrator: ${line}\n`) } catch (err) { logger.warn(`inbox write failed: ${err}`) }
  }
  pushToast({ severity: 'info', title: 'Lane', detail: line, ttlMs: 8_000, attentionClass: 'lane' })
}

/** Publish the lead's `status` surface once (key `status`, live, primary), then update it in place. */
async function publishBoard(lead: LanePaneInfo, data: StatusBoardData): Promise<void> {
  const caller = { paneId: lead.paneId, tabId: null, projectId: lead.projectId, cwd: null }
  const existing = surfaces.list({ paneId: lead.paneId, viewer: 'status', key: 'status' })[0]
  if (existing) {
    const r = await surfaces.update({ surfaceId: existing.id, data }, caller)
    if (!r.ok) throw new Error(r.error)
    return
  }
  const r = await surfaces.publish({ viewer: 'status', title: `Status board · ${lead.name}`, key: 'status', live: true, primary: true, data }, caller)
  if (!r.ok) throw new Error(r.error)
}

/** s3: agent panes idle now — `idle` / `awaiting` per pty-manager, with time since their last agent output. */
function idlePanesLive(): Array<{ paneId: string; name: string; projectId: string | null; idleForMs: number }> {
  const states = ptyManager.getAgentStates()
  const now = Date.now()
  const out: Array<{ paneId: string; name: string; projectId: string | null; idleForMs: number }> = []
  for (const p of tabStore.listActiveAgentPanes()) {
    if (p.kind !== 'claude' && p.kind !== 'codex') continue
    const st = states[p.sessionId]
    if (st !== 'idle') continue
    const rt = ptyManager.getSessionRuntime(p.sessionId)
    const last = Math.max(rt?.lastAgentOutputAt ?? 0, rt?.lastHumanInputAt ?? 0)
    out.push({ paneId: p.paneId, name: p.title || p.displayName || p.tabTitle, projectId: p.domainId, idleForMs: last ? now - last : 0 })
  }
  return out
}

/** s3: the hourly founder brief — a document surface on the lead's card (key `founder-brief`), the file `tmp/train/FOUNDER-BRIEF.md`
 *  in the project, and one routed notice (class `release`: digest by default; the founder can rule it to `now`). */
async function publishFounderBrief(lead: LanePaneInfo, brief: { title: string; markdown: string; needYou: number }): Promise<void> {
  const caller = { paneId: lead.paneId, tabId: null, projectId: lead.projectId, cwd: null }
  const data = { markdown: brief.markdown }
  const existing = surfaces.list({ paneId: lead.paneId, viewer: 'document', key: 'founder-brief' })[0]
  const r = existing ? await surfaces.update({ surfaceId: existing.id, data, title: brief.title }, caller) : await surfaces.publish({ viewer: 'document', title: brief.title, key: 'founder-brief', data }, caller)
  if (!r.ok) throw new Error(r.error)
  const root = lead.projectId ? projectRootOf(lead.projectId) : null
  if (root) {
    try { const dir = join(root, 'tmp', 'train'); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'FOUNDER-BRIEF.md'), brief.markdown, 'utf8') } catch (err) { logger.warn(`founder brief file not written: ${err}`) }
  }
  pushToast({ severity: brief.needYou ? 'warn' : 'info', title: brief.title, detail: brief.markdown.split('\n').filter((l) => /^\d\. /.test(l)).join(' '), ttlMs: 0, attentionClass: 'release', source: { domainId: lead.projectId ?? undefined } })
}

export function projectRootOf(domainId: string): string | null {
  try { return getDb().select({ p: domains.projectPath }).from(domains).where(eq(domains.id, domainId)).get()?.p ?? null } catch { return null }
}

function broadcastLane(record: LaneRecord): void {
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(IPC.LANES_UPDATED, { lane: record })
}

const reviewerArchives = new Set<string>()
let archivingReviewers = false

async function archiveFinishedReviewers(): Promise<void> {
  if (archivingReviewers || !reviewerArchives.size) return
  archivingReviewers = true
  try {
    const { archivePanes } = await import('../pane-archive-host')
    const { WAKE_GRACE_MS } = await import('../pane-archive')
    for (const paneId of reviewerArchives) {
      const busy = service?.list().some(l => ['delivered', 'reviewing'].includes(l.state) && [l.reviewer, l.additionalReviewer].some(p => p?.paneId === paneId) && !l.reviews?.some(v => v.paneId === paneId))
      if (busy) continue
      // 645: a reviewer a delivery just woke stays up for the wake grace (BirdBite's standing Codex reviewer was archived
      // 10-30 s after each verdict and woken again by the next delivery, 7 times in 13 h). Checked here first so the
      // 30 s ticker does not gather for a pane the archive would keep anyway; the archive's own keep is the guard.
      const wokeAt = tabStore.wokeAt?.(paneId)
      if (wokeAt !== undefined && Date.now() - wokeAt < WAKE_GRACE_MS) continue
      const [result] = await archivePanes([paneId], 'agent', undefined, undefined, keep => keep.code === 'open-lane' && keep.detail.includes('as reviewer') && !!service?.list().some(l => keep.detail.includes(`lane ${l.id} as reviewer`) && l.reviews?.some(v => v.paneId === paneId)), false, { source: 'lane-reviewer' })
      if (result?.outcome === 'archived' || tabStore.findPaneById(paneId)?.leaf.archived) reviewerArchives.delete(paneId)
    }
  } finally { archivingReviewers = false }
}

let service: LaneService | null = null
/** 482: the lanes' lead bus, for the SessionStart digest. */
let leadBusRef: LeadBus | null = null
let ticker: ReturnType<typeof setInterval> | null = null
let idlePull: ReturnType<typeof setInterval> | null = null
let briefTimer: ReturnType<typeof setInterval> | null = null
let shipTimer: ReturnType<typeof setInterval> | null = null
/** 482: how often passed lanes are checked against shipped releases (and branch facts refreshed). 694 5a r4: only the
 *  branch facts now; nothing closes a lane on its own. */
export const LANE_SHIP_TICK_MS = 10 * 60_000
export const LANE_IDLE_PULL_MS = 2 * 60_000
export const LANE_FOUNDER_BRIEF_MS = 60 * 60_000

/** 648: `reviewer-capacity-host.ts` `reviewerWaitOf`, once loaded. */
let reviewerWaitOf: ((paneId: string) => string | null) | null = null

export function lanes(): LaneService {
  if (service) return service
  void import('./reviewer-capacity-host').then(m => { reviewerWaitOf = m.reviewerWaitOf }).catch((err) => logger.warn(`[lanes] reviewer capacity host did not load: ${err}`))
  const ports: LaneServicePorts = {
    store: new FileLaneStore(join(app.getPath('userData'), 'lanes')),
    pane: paneInfo,
    // 652 item 3: a lead of the project may take over a lane whose lead pane is gone.
    isProjectLead: (paneId: string) => isLeadPane(paneId),
    brief: async (target, text, kind, lane, stillWanted) => {
      const result = await briefPane(target, text, stillWanted, laneBriefKey(lane, kind), kind === 'delivered')
      if (kind === 'delivered') (await import('./reviewer-capacity-host')).reviewerStarted(target.paneId)
      return result
    },
    runGate: (r) => (r.artifacts.branch ? runBranchGateLive(r) : runGateOnClone(r)),
    readGateLog,
    sha256: sha256File,
    fileExists: (p) => existsSync(p),
    resolveBranch: (lane, ownerPaneId, branch) => resolveBranchLive(lane, ownerPaneId, branch),
    // 527: a repoint's target must exist in the lane's repository (local or remote-tracking).
    branchExists: async (lane, name) => {
      const { laneTargetExists } = await import('./branch')
      const { gitRun, repoFacts } = await import('../worker-trees/host')
      return laneTargetExists(lane.base, name, gitRun, (d) => repoFacts(d, gitRun))
    },
    mergeBranch: async (lane) => {
      const { mergeLaneBranch } = await import('./branch')
      const { gitRun } = await import('../worker-trees/host')
      return mergeLaneBranch({ r: lane, base: app.getPath('userData'), git: gitRun, log: (line) => logger.info(line) })
    },
    mergeInCheckout: async (lane) => {
      const { mergeInCheckout } = await import('./branch')
      const { gitRun } = await import('../worker-trees/host')
      return mergeInCheckout({ r: lane, git: gitRun, base: app.getPath('userData'), log: (line) => logger.info(line) })
    },
    // 435 S5b: an automatic lane's reviewer, at its first delivery (lazy): the project's standing reviewer.
    reviewerKind: (id) => { const kind = tabStore.findPaneById(id)?.leaf.paneKind; return kind === 'codex' || kind === 'claude' ? kind : null },
    selectReviewerAtDelivery: true,
    // 648: sync (the stall tick asks it); the capacity host loads lazily, like every reviewer port here. Until it has
    // loaded (the first moments after start) nobody is "on the way", which is the 562/626 behaviour.
    reviewerWaiting: (paneId) => reviewerWaitOf?.(paneId) ?? null,
    reviewerReady: async (lane, paneId) => {
      const { reviewerCapacity } = await import('./reviewer-capacity-host')
      const capacity = await reviewerCapacity(lane, () => lanes().list({ open: true }))
      return capacity.candidates().some(c => c.paneId === paneId && !c.blocked) && capacity.reserve(paneId)
    },
    standingReviewer: (lane, selection) => resolveStandingReviewer(lane, false, selection),
    crossModelReviewer: (lane, selection) => resolveStandingReviewer(lane, true, selection),
    archiveReviewer: async (paneId) => { reviewerArchives.add(paneId) },
    diffPaths: async (_lane, artifact) => {
      if (artifact.branch) {
        const { gitRun } = await import('../worker-trees/host')
        const b = artifact.branch
        const result = await gitRun(b.main, ['diff', '--name-only', '-z', `${b.baseRef ?? `refs/heads/${b.baseBranch}`}...${b.head}`])
        return result.ok ? result.out.split('\0').filter(Boolean) : []
      }
      const patch = artifact.patch ? await readFile(artifact.patch, 'utf8') : ''
      return [...patch.matchAll(/^diff --git a\/(.*?) b\/(.*?)$/gm)].flatMap(m => [m[1], m[2]])
    },
    // 482: nothing lost, nothing forgotten (694 5a r4: and no close on ship).
    laneWork: (r, opts) => laneWorkLive(r, opts),
    keepWork: async (r, facts) => {
      const { keepLaneWork } = await import('./ship-proof')
      const { gitRun } = await import('../worker-trees/host')
      return keepLaneWork(r, facts, { git: gitRun, bundleDir: join(app.getPath('userData'), 'lanes', 'kept'), now: Date.now(), scratch: join(app.getPath('temp'), 'hw-ship-proof') })
    },
    mergedCheck: (r) => mergedCheckLive(r),
    ...installedPort(),
    requireDocs: true,
    openWorkFacts: (project) => ({ queuedPanes: queuedPanesLive(project), branches: branchFactsLive(project) }),
    docsFacts: (project) => docsFactsOf(project ? projectRootOf(project) : null),
    paneQueued: (paneId) => { const sid = tabStore.findPaneById(paneId)?.leaf.sessionId; return !!sid && !!ptyManager.budgetHold(sid) },
    escalate: (r, title, detail) => {
      if (laneNoticeAudience(r) !== 'human') return
      const owner = paneInfo(r.owner.paneId)
      pushToast({
        severity: 'warn',
        agentNotice: { kind: 'question', incidentId: `lane:${r.id}:escalated`, paneId: r.owner.paneId, sessionId: owner?.sessionId ?? undefined, humanRequest: { basis: 'explicit-escalation', reason: title },
          // 341: three failed rounds need a ruling: a declared decision.
          sourceEvent: 'lane-escalated', needsYou: { ask: 'escalation', need: 'decision' } },
        title: `Needs you · ${title}`, detail, ttlMs: 0,
        source: { domainId: r.project ?? undefined },
      })
    },
    // 480: the card `escalate` pushed is keyed [pane:<owner>, lane:<id>:escalated]; the lane moving on answers it.
    escalationSettled: (r) => resolveIncidentNotice(r.owner.paneId, `lane:${r.id}:escalated`),
    // 656 item 3: a passed lane only the human can merge or stage: one Needs-you item, never a nudge to its lead.
    humanNudge: (r, line) => {
      if (laneNoticeAudience(r) !== 'human') return
      const at = r.lead?.paneId ?? r.owner.paneId
      pushToast({
        severity: 'warn',
        agentNotice: { kind: 'question', incidentId: `lane:${r.id}:human-owed`, paneId: at, sessionId: paneInfo(at)?.sessionId ?? undefined, humanRequest: { basis: 'explicit-escalation', reason: `Lane ${r.id} waits on you` },
          sourceEvent: 'lane-human-owed', needsYou: { ask: 'escalation', need: 'decision' } },
        title: `Needs you · Lane ${r.id} passed: merge, stage or drop it`, detail: `${line}. Or hold it until a date: workspace.lanes.hold.`, ttlMs: 0,
        source: { domainId: r.project ?? undefined },
      })
    },
    humanNudgeSettled: (r) => resolveIncidentNotice(r.lead?.paneId ?? r.owner.paneId, `lane:${r.id}:human-owed`),
    // Disk pressure (scratch-gc s2, brief item 5): below 10 GB free no new lane opens.
    pressure: () => diskPressure(),
    capacityHold: (ownerPaneId) => { try { return capacityHoldResolver?.(ownerPaneId) ?? null } catch { return null } },
    capacityRelease: (ownerPaneId) => { try { capacityReleaser?.(ownerPaneId) } catch { /* nothing reserved */ } },
    inbox: (line) => inboxLine(service?.list().find((x) => line.startsWith(`lane ${x.id}:`) || line.startsWith(`lane ${x.id} `)) ?? null, line),
    board: publishBoard,
    leadBus: leadBusRef = new LeadBus({
      // 505: a Fable/Codex lane lead's stall lines go to its Opus approvals helper; decisions and outcomes stay the lead's.
      routineCoordinator: paneId => {
        const p = paneInfo(paneId)
        return p?.sessionId ? routineOwner({ paneId, sessionId: p.sessionId, name: p.name }).paneId : paneId
      },
      leadPane: (paneId) => {
        const found = tabStore.findPaneById(paneId)
        if (!found) return null
        // An asleep approvals helper is woken by its lines (queueInput wakes it): routine stalls are what it is for.
        return { sessionId: found.leaf.sessionId, archived: !!found.leaf.archived && !found.leaf.approvalHelperFor, name: paneInfo(paneId)?.name ?? paneId }
      },
      // Draft-safe (WS-027 r8–r11): hook boundary when working, untouched composer when idle, parks otherwise.
      send: async (sessionId, text) => {
        try {
          const handle = ptyManager.queueInput(sessionId, helperBrief(sessionId, text), { source: LEAD_SOURCE })
          const decision = await handle.decided
          if (decision.parked) { void handle.delivery.catch(() => {}); return { status: 'parked', detail: decision.reason ?? 'parked' } }
          const result = await handle.delivery
          return result.typed || result.method === 'hook' ? { status: 'delivered', detail: result.method } : { status: 'failed', detail: 'not typed' }
        } catch (err) { return { status: 'failed', detail: err instanceof Error ? err.message : String(err) } }
      },
      now: () => Date.now(),
      setTimer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t },
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      log: { info: (m) => logger.info(m), warn: (m) => logger.warn(m) },
      // A perma train lead that is archived is woken with its lines (PLAN-TRAIN-LEAD s1); lazy import keeps
      // the perma supervisor out of the lanes module graph.
      wakeLead: async (leadPaneId, text) => {
        const perma = await import('../perma-agents/host')
        const target = perma.permaTargetOf(leadPaneId)
        if (!target) return null
        const res = await perma.permaSupervisor().deliverTo(target.root, target.domainId, target.id, text)
        return { status: res.ok ? 'delivered' : 'failed', detail: res.detail }
      },
      // 667: a project's Secretary takes its lead's routine lines (the bus decides which; a failed hand-over sends them
      // to the lead). Plain text to it: `helperBrief` is the approvals helper's wrapper.
      hasSecretary: (leadPaneId) => hasSecretaryFor(leadPaneId),
      secretary: (leadPaneId, text) => handToProjectSecretary(leadPaneId, text, async (sessionId, t) => {
        try {
          const handle = ptyManager.queueInput(sessionId, t, { source: LEAD_SOURCE })
          const decision = await handle.decided
          if (decision.parked) { void handle.delivery.catch(() => {}); return { status: 'parked', detail: decision.reason ?? 'parked' } }
          const result = await handle.delivery
          return result.typed || result.method === 'hook' ? { status: 'delivered', detail: result.method } : { status: 'failed', detail: 'not typed' }
        } catch (err) { return { status: 'failed', detail: err instanceof Error ? err.message : String(err) } }
      }),
      // Survives a restart: a lead that was away (or the app restarted) still pulls every line with lanes.watch.
      digest: fileLeadDigest(join(app.getPath('userData'), 'lanes')),
      // 482: "My lanes" rides the message that wakes a lead (at most every 30 min).
      wakeDigest: (leadPaneId) => service?.wakeDigestFor(leadPaneId) ?? null,
      // 656: an inbox line about a lane that closed meanwhile is not sent.
      laneOpen: (laneId) => { const r = service?.get(laneId); return !!r && isOpenLane(r) },
    }),
    // 429: `finishedTurns` reads receipts from the ledger itself (lazy: the ledger does not belong to the lanes graph).
    receipts: async () => (await import('../agent-interactions')).interactions().list(),
    // 360: every lane transition also feeds the Project Pulse threads that link it (lazy: pulse/host imports this file).
    changed: (r) => { broadcastLane(r); if (FEATURES.projectPulse) void import('../pulse/host').then((m) => m.pulse().laneChanged({ id: r.id, project: r.project, state: r.state })).catch(() => {}) },
    idlePanes: idlePanesLive,
    founderBrief: publishFounderBrief,
    now: () => Date.now(),
    asleep: asleepMs,
    log: { info: (m) => logger.info(m), warn: (m) => logger.warn(m) },
  }
  service = new LaneService(ports)
  return service
}

/** 667c: a routine notice for a lead from outside the lanes (delivery-watch, the disk budget). True = the lead bus took
 *  it for the project's Secretary; false = the caller sends it as it always did (`routine-notice.ts`). */
export function routineNotice(leadPaneId: string | null | undefined, text: string): boolean {
  try { lanes() } catch { return false }
  return routineNoticeTo({ isLead: (id) => isLeadPane(id), hasSecretary: (id) => hasSecretaryFor(id), bus: () => leadBusRef, log: logger }, leadPaneId, text)
}

export function startLanes(): void {
  if (ticker) return
  const svc = lanes()
  // Scratch GC deletes a registered worker copy when its lane closes (scratch-gc s2).
  // `staged` counts as CLOSED (177 janitor): the lane copy existed to produce a patch, and the patch
  // is in. Waiting for `shipped` is what left six copies pinning three delivered candidates all of
  // 19–20 Sep (the agent, INBOX 16:15) — an open lane still keeps its copy, a staged one does not.
  setLaneOpenResolver((id) => { const r = svc.get(id); return r ? r.state !== 'shipped' && r.state !== 'dropped' : null })
  // 231-r2: what a closed lane's copy may differ from its base by — the patch it delivered (sha as recorded at delivery).
  setLaneDeliveryResolver((id) => { const p = svc.get(id)?.artifacts.patch; return p ? { patch: p, sha: svc.get(id)?.artifacts.sha ?? null } : null })
  // Q2 (358): an open lane's slot level reaches its owner's and reviewers' wakes and spawns (the live-slot queue).
  void import('../budget-priority-host').then(m => m.setLaneSlotLevels(() => svc.slotLevels())).catch((err) => logger.warn(`[lanes] slot levels not wired: ${err}`))
  ticker = setInterval(() => { try { svc.tick(); void archiveFinishedReviewers() } catch (err) { logger.warn(`stall tick failed: ${err}`) } }, LANE_STALL_TICK_MS)
  ticker.unref?.()
  // 482: a lead pane's SessionStart (startup, resume, clear, compact) gets "My lanes" as a message its poll hands over,
  // sharing the 30 min limit with the lane messages.
  ptyManager.setSessionStartObserver((sessionId) => {
    const paneId = tabStore.findPaneBySessionId(sessionId)?.leaf.id
    // 656: its inbox lines (quiet nudges) ride along: a SessionStart is a start for something else.
    const out = paneId ? leadBusRef?.sessionStartText(paneId) ?? null : null
    if (!out) return
    try {
      const handle = ptyManager.queueInput(sessionId, out.text, { source: LEAD_SOURCE })
      // Settled like the bus's own sends: parked as soon as it parks, else on the delivery.
      void (async () => {
        try {
          const d = await handle.decided
          if (d.parked) { out.settle('parked'); void handle.delivery.catch(() => {}); return }
          const r = await handle.delivery
          out.settle(r.typed || r.method === 'hook' ? 'delivered' : 'failed')
        } catch { out.settle('failed') }
      })()
    } catch (err) { out.settle('failed'); logger.warn(`[lanes] session-start digest not queued: ${err}`) }
  })
  // 435 S5a r2: the human's Merge in their checkout. App window top frame only; no HTTP or MCP route reaches it.
  ipcMain.handle(IPC.LANES_MERGE_IN_CHECKOUT, async (e, p: { id?: unknown }) => {
    const top = (() => { try { return !!e.senderFrame && e.senderFrame === e.sender.mainFrame && BrowserWindow.fromWebContents(e.sender) !== null } catch { return false } })()
    if (!top || typeof p?.id !== 'string') return { ok: false, error: 'Not allowed from this frame.' }
    return svc.mergeInCheckout(p.id)
  })
  // s3: the idle pull (every 2 min) and the hourly founder brief — neither waits on a chat session.
  // 482: a queued pane's brief at start rides the idle pull's 2 min tick; the ship proof runs every 10 min (and once now).
  // 694 5a r4: no ship tick (nothing closes a lane on its own; `lanes.status({ mergedReport: true })` lists merged lanes):
  // the round only refreshes Open work's branch facts.
  const shipRound = () => { void refreshBranchFacts() }
  shipTimer = setInterval(shipRound, LANE_SHIP_TICK_MS)
  shipTimer.unref?.()
  setTimeout(shipRound, 60_000).unref?.()
  idlePull = setInterval(() => { void svc.startTick().then((sent) => { for (const s of sent) logger.info(`brief at start: ${s.id} (${s.status})`) }).catch((err) => logger.warn(`start tick failed: ${err}`)); void svc.idleTick(idlePanesLive().map((p) => ({ paneId: p.paneId, idleForMs: p.idleForMs }))).then((sent) => { for (const s of sent) logger.info(`idle pull: ${s.laneId} → ${s.paneId} (${s.status})`) }).catch((err) => logger.warn(`idle pull failed: ${err}`)) }, LANE_IDLE_PULL_MS)
  idlePull.unref?.()
  briefTimer = setInterval(() => { void svc.founderBriefs().then((b) => { if (b.length) logger.info(`founder brief: ${b.map((x) => `${x.title} (needs you: ${x.needYou})`).join('; ')}`) }).catch((err) => logger.warn(`founder brief failed: ${err}`)) }, LANE_FOUNDER_BRIEF_MS)
  briefTimer.unref?.()
  logger.info(`lanes started (${svc.list({ open: true }).length} open; stall tick 30 s)`)
}

export function stopLanes(): void {
  if (ticker) clearInterval(ticker)
  if (idlePull) clearInterval(idlePull)
  if (briefTimer) clearInterval(briefTimer)
  if (shipTimer) clearInterval(shipTimer)
  ticker = idlePull = briefTimer = shipTimer = null
}

async function resolveStandingReviewer(lane: LaneRecord, crossModel = false, selection: import('./standing-reviewer').ReviewerSelection = {}) {
  const { reviewerCapacity } = await import('./reviewer-capacity-host')
  const capacity = await reviewerCapacity(lane, () => lanes().list({ open: true }))
  const { standingReviewerFor } = await import('./standing-reviewer')
  const { roles } = await import('../agent-roles')
  const { agentLivenessHost } = await import('../agent-liveness-wiring')
  return standingReviewerFor(lane, {
    ...capacity,
    holderOf: (role) => roles().get(role)?.paneId ?? null,
    live: (paneId) => {
      const p = tabStore.findPaneById(paneId)
      const info = p ? paneInfo(paneId) : null
      return info ? { paneId, sessionId: info.sessionId, name: info.name } : null
    },
    kindOf: (paneId) => { const kind = tabStore.findPaneById(paneId)?.leaf.paneKind; return kind === 'codex' || kind === 'claude' ? kind : null },
    codexAvailable: () => { try { const c = agentLivenessHost().providerStatuses().find((s) => s.provider === 'codex'); return !!c && c.available } catch { return false } },
    spawn: async ({ kind, cwd, projectId, title, role }) => {
      if (!capacity.canSpawn(kind) || selection.stillWanted?.() === false) return null
      const sessionId = ptyManager.create({ cwd, domainId: projectId ?? undefined, kind, autoCommand: kind, demand: 'spawn', ...(kind === 'claude' ? { accountProfileId: capacity.claudeProfile() } : {}) })
      try {
        const tab = tabStore.addTab({ sessionId, domainId: projectId, cwd, title, paneKind: kind, agentRole: role, agentSource: 'automatic', openedBy: 'agent' })
        tabStore.setTabGroup(tab.id, 'Testing')
        return { paneId: tab.activePaneId, sessionId, name: tabStore.findPaneById(tab.activePaneId)?.leaf.agentIdentity?.name ?? title }
      } catch (err) {
        ptyManager.kill(sessionId)
        logger.warn(`[lanes] standing reviewer could not be opened: ${err}`)
        return null
      }
    },
    claim: (role, party, projectId) => { roles().claim({ role, paneId: party.paneId, sessionId: party.sessionId, holder: party.name ?? null, projectId }, (id) => !!paneInfo(id)) },
    // Draft-safe and readiness-gated, as every lane brief (it waits for the new pane's agent to own its terminal).
    brief: async (sessionId, text) => {
      if (selection.stillWanted?.() === false) throw new Error('review assignment retired')
      const outcome = await ptyManager.queueInput(sessionId, text, { source: LANE_BRIEF_SOURCE, stillWanted: selection.stillWanted }).delivery
      if (briefOutcome(outcome).status !== 'delivered') throw new Error('reviewer role brief did not arrive')
    },
  }, crossModel, selection)
}

// ── 482: the live facts behind close-on-ship, the work checks and Open work ──

/** 694 5a r6: `readOnly` (the merged report) gets a throwaway proof cache: what it learns is never left in
 *  `proofCache`, where a later drop's work check would read it (round 5 review: a report, a ref move, then a drop
 *  that accepted two unreleased commits). */
export async function laneWorkLive(r: LaneRecord, opts?: { readOnly?: boolean }) {
  const proofs = opts?.readOnly ? new Map<string, LaneShippedIn | null>() : proofCache
  const { laneWorkFacts } = await import('./ship-proof')
  const { gitRun, repoFacts } = await import('../worker-trees/host')
  const iso = tabStore.findPaneById(r.owner.paneId)?.leaf.isolation
  return laneWorkFacts(r, {
    git: gitRun,
    isolation: iso?.mode === 'tree' ? { branch: iso.branch, main: iso.main, tree: iso.tree } : null,
    repoOf: async (dir) => (existsSync(dir) ? (await repoFacts(dir, gitRun)).main : null),
    shipped: () => shipProofLive(r, proofs),
  })
}

/** 717: only a build that recorded its source commit can say what is installed. */
function installedPort(): { installed?: { commit: string; check(r: LaneRecord): ReturnType<typeof import('./ship-proof').installedCheck> } } {
  const commit = buildCommit()
  if (!commit) return {}
  return { installed: { commit, check: async (r) => {
    const { installedCheck } = await import('./ship-proof')
    const { gitRun } = await import('../worker-trees/host')
    return installedCheck(r, gitRun, commit)
  } } }
}

/** 694 5a r4: the merged report's live check (`ship-proof.ts` `laneMergedCheck`): the lane's delivered commit in its
 *  base, read on the tips as they are. Read only. */
export async function mergedCheckLive(r: LaneRecord): Promise<MergedProof> {
  const { laneMergedCheck } = await import('./ship-proof')
  const { gitRun } = await import('../worker-trees/host')
  return laneMergedCheck(r, gitRun)
}

/** Negative proofs are cached per (lane, passed commit, base tip): nothing to redo until the base moves. */
const proofCache = new Map<string, LaneShippedIn | null>()

async function shipProofLive(r: LaneRecord, cache: Map<string, LaneShippedIn | null> = proofCache): Promise<LaneShippedIn | null> {
  const { findShipped } = await import('./ship-proof')
  const { gitRun, repoFacts } = await import('../worker-trees/host')
  const b = r.artifacts.branch
  let repo: string | null = b?.main ?? null
  let baseRef = b ? laneBaseRef(b) : 'refs/heads/main'
  let patchText: string | null = null
  if (!b) {
    const root = r.project ? projectRootOf(r.project) : null
    repo = root && existsSync(root) ? (await repoFacts(root, gitRun)).main : null
    if (!repo || !r.artifacts.patch || !existsSync(r.artifacts.patch)) return null
    if (!(await gitRun(repo, ['rev-parse', '--verify', '--quiet', baseRef], 10_000)).ok) baseRef = 'refs/heads/master'
    try { patchText = await readFile(r.artifacts.patch, 'utf8') } catch { return null }
  }
  if (!repo || !existsSync(repo)) return null
  const tip = await gitRun(repo, ['rev-parse', '--verify', '--quiet', baseRef], 10_000)
  if (!tip.ok) return null
  const key = `${r.id}|${r.artifacts.sha ?? ''}|${tip.out.trim()}`
  if (cache.has(key)) return cache.get(key) ?? null
  const proof = await findShipped({ git: gitRun, repo, baseRef, head: b?.head ?? null, patchText, since: r.createdAt, scratch: join(app.getPath('temp'), 'hw-ship-proof') })
  if (cache.size > 500) cache.clear()
  cache.set(key, proof)
  return proof
}

/** Panes queued at the live-agent budget, with the first time this process saw each queued. */
const queuedSince = new Map<string, number>()
function queuedPanesLive(project: string | null): QueuedPaneFact[] {
  const out: QueuedPaneFact[] = []
  const seen = new Set<string>()
  const all = service?.list() ?? []
  for (const p of tabStore.listActiveAgentPanes()) {
    if (p.kind !== 'claude' && p.kind !== 'codex') continue
    if (!ptyManager.budgetHold(p.sessionId)) continue
    if (project && p.domainId !== project) continue
    seen.add(p.paneId)
    const since = queuedSince.get(p.paneId) ?? Date.now()
    queuedSince.set(p.paneId, since)
    const lane = all.find((l) => l.owner.paneId === p.paneId)
    out.push({ paneId: p.paneId, name: p.title || p.displayName || p.tabTitle, project: p.domainId, since, leadName: lane?.lead?.name ?? null })
  }
  if (!project) for (const id of [...queuedSince.keys()]) if (!seen.has(id)) queuedSince.delete(id)
  return out
}

/** Branches with unreleased commits per project (`hw/*`), refreshed with the ship tick; read from this cache. */
const branchFacts = new Map<string, BranchFact[]>()
let refreshingBranches = false
function branchFactsLive(project: string | null): BranchFact[] {
  if (project) return branchFacts.get(project) ?? []
  return [...branchFacts.values()].flat()
}

async function refreshBranchFacts(): Promise<void> {
  if (refreshingBranches || !service) return
  refreshingBranches = true
  try {
    const { gitRun, repoFacts } = await import('../worker-trees/host')
    const { findShipped } = await import('./ship-proof')
    const lanesAll = service.list()
    const projects = new Set(lanesAll.map((l) => l.project).filter((p): p is string => !!p))
    for (const project of projects) {
      const root = projectRootOf(project)
      if (!root || !existsSync(root)) continue
      const repo = (await repoFacts(root, gitRun)).main
      if (!repo) continue
      const base = (await gitRun(repo, ['rev-parse', '--verify', '--quiet', 'refs/heads/main'], 10_000)).ok ? 'refs/heads/main' : 'refs/heads/master'
      const refs = await gitRun(repo, ['for-each-ref', '--format=%(refname:short)%09%(objectname)%09%(committerdate:unix)', 'refs/heads/hw/'], 10_000)
      if (!refs.ok) continue
      const facts: BranchFact[] = []
      for (const row of refs.out.split('\n').filter(Boolean)) {
        const [branch, tip, at] = row.split('\t')
        const count = await gitRun(repo, ['rev-list', '--count', tip, '--not', base, '--tags'], 10_000)
        const unreleased = count.ok ? Number(count.out.trim()) || 0 : 0
        if (!unreleased) continue
        const lane = lanesAll.find((l) => l.artifacts.branch?.name === branch || (l.auto && `hw/${l.id.slice('auto/'.length)}` === branch))
        if (lane?.shippedIn) continue
        const key = `${branch}|${tip}`
        const shipped = proofCache.has(key) ? proofCache.get(key) : await findShipped({ git: gitRun, repo, baseRef: base, head: tip, since: Number(at) * 1000 - 3 * 86_400_000, scratch: join(app.getPath('temp'), 'hw-ship-proof') }).catch(() => null)
        proofCache.set(key, shipped ?? null)
        if (shipped) continue
        facts.push({ project, branch, unreleased, laneId: lane?.id ?? null, at: Number(at) * 1000, leadName: lane?.lead?.name ?? null })
      }
      branchFacts.set(project, facts)
    }
  } catch (err) { logger.warn(`[lanes] branch facts not refreshed: ${err instanceof Error ? err.message : String(err)}`) } finally { refreshingBranches = false }
}

/** STATUS.md's age and docs/INDEX.md, at the project root. */
export function docsFactsOf(root: string | null): { status: { path: string; ageMs: number | null } | null; index: string | null } {
  if (!root) return { status: null, index: null }
  const status = join(root, 'STATUS.md'), index = join(root, 'docs', 'INDEX.md')
  let ageMs: number | null = null
  try { ageMs = Math.max(0, Date.now() - statSync(status).mtimeMs) } catch { ageMs = null }
  return { status: { path: status, ageMs }, index: existsSync(index) ? index : null }
}
