import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { permaNeedsYou } from '../../../shared/needs-you-class'
import { join } from 'path'
import { app } from 'electron'
import { isNotNull } from 'drizzle-orm'
import { canonicalGroupName } from '../../../shared/group-presets'
import { SECRETARY_ROLE } from '../../../shared/lead-membership'
import { accountStore } from '../accounts/profiles'
import { effectiveDefaultId, signInProblem } from '../accounts/identity-host'
import { deliverBrief } from '../agent-graph/brief-delivery'
import { domains, getDb } from '../database'
import { getLogger } from '../logger'
import { ptyManager } from '../pty-manager'
import { transcriptTargetForPane, watchAgentTranscript } from '../agent-receipt'
import { tabStore } from '../tab-store'
import { pushToast } from '../toast'
import { artifactMtime, findPermaAgent, loadPermaAgents, readPermaText } from './loader'
import type { PermaAgent, PermaLifecycle } from './schema'
import { permaStartCommand } from './templates'
import { FEATURES } from '../../../shared/feature-flags'
import { PermaSupervisor, type PermaHost, type PermaPaneView, type PermaState } from './supervisor'

/**
 * The live side of the perma-agent supervisor: the ports the pure supervisor
 * needs, wired to tab-store, pty-manager, the archive and the toast bus.
 * Started once from main after the tab restore; ticks once a minute, first
 * pass 25 s after boot — after the archive GC's restore reconcile, so a pane
 * that was archived at restore has been evaluated (and, being perma, kept).
 */

const logger = getLogger('perma-agents')
const TICK_MS = 60_000
/** After the archive GC's startup reconcile (20 s), before the human wonders. */
export const PERMA_STARTUP_DELAY_MS = 25_000

function statePath(): string {
  const dir = join(app.getPath('userData'), 'perma-agents')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return join(dir, 'state.json')
}

function loadState(): PermaState {
  try {
    const p = statePath()
    if (!existsSync(p)) return { lastFired: {}, escalated: {} }
    const raw = JSON.parse(readFileSync(p, 'utf8')) as Partial<PermaState>
    return { lastFired: raw.lastFired ?? {}, escalated: raw.escalated ?? {} }
  } catch {
    return { lastFired: {}, escalated: {} }
  }
}

function saveState(s: PermaState): void {
  const target = statePath()
  const tmp = `${target}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(s, null, 2), 'utf8')
    renameSync(tmp, target)
  } catch (err) {
    try { unlinkSync(tmp) } catch { /* nothing to clean */ }
    logger.warn(`could not persist perma-agent state: ${err}`)
  }
}

export function permaRoots(): Array<{ root: string; domainId: string }> {
  return getDb()
    .select({ id: domains.id, projectPath: domains.projectPath })
    .from(domains)
    .where(isNotNull(domains.projectPath))
    .all()
    .map((d) => ({ root: d.projectPath as string, domainId: d.id }))
}

/** A bound pane as the supervisor sees it, from tab-store + pty-manager. */
function paneView(p: ReturnType<typeof tabStore.listPermaPanes>[number], states: Record<string, PermaPaneView['state']>): PermaPaneView {
  return {
    paneId: p.paneId, tabId: p.tabId, sessionId: p.sessionId, archived: p.archived,
    state: p.archived ? 'idle' : states[p.sessionId] ?? 'gone',
    spawnFailed: p.spawnFailed || undefined, spawnError: p.spawnError,
  }
}

export const permaLiveHost: PermaHost = {
  roots: permaRoots,
  load: (root) => loadPermaAgents(root),
  findPane: (domainId, agentId) => {
    const bound = tabStore.listPermaPanes().filter((p) => p.domainId === domainId && p.permaAgentId === agentId)
    if (!bound.length) return null
    // One live pane per definition: prefer a live one over an archived twin
    // (a promote that raced a spawn), never a failed one over a working one.
    const states = ptyManager.getAgentStates()
    const views = bound.map((p) => paneView(p, states))
    return views.find((v) => !v.archived && !v.spawnFailed && v.state !== 'gone') ?? views.find((v) => !v.archived) ?? views[0]
  },
  spawn: async (agent, root, domainId) => {
    let accountProfileId: string | undefined
    if (agent.provider === 'claude') {
      const profile = agent.account ? accountStore().resolve(agent.account) : accountStore().get(effectiveDefaultId())
      if (!profile) throw new Error(`unknown account "${agent.account}"`)
      const problem = signInProblem(profile)
      if (problem) throw new Error(problem)
      accountProfileId = profile.id
    }
    // Same sequence POST /api/panes and the graph runner use: pty first, then
    // the tab that owns it, then the group.
    // Q2 (358): a permanent agent waits at background for a live slot unless something asks for more.
    const sessionId = ptyManager.create({ cwd: root, domainId, kind: agent.provider, autoCommand: permaStartCommand(agent), accountProfileId, slotDefault: 'background' })
    let tab: ReturnType<typeof tabStore.addTab>
    try {
      tab = tabStore.addTab({
        sessionId, domainId, cwd: root, title: agent.displayName, paneKind: agent.provider,
        agentRole: roleLabel(agent), agentName: agent.displayName, activate: false, permaAgentId: agent.id, ...(agent.model ? { model: agent.model } : {}),
      })
    } catch (err) {
      ptyManager.kill(sessionId)
      throw err
    }
    tabStore.setTabGroup(tab.id, canonicalGroupName(agent.group))
    const paneId = tab.tree.kind === 'leaf' ? tab.tree.id : tab.activePaneId
    // The definition's name is the human's name for it: exact, not allocated.
    tabStore.setLeafUserTitle(tab.id, paneId, agent.displayName)
    return { paneId, sessionId }
  },
  wake: (pane) => tabStore.unarchiveLeaf(pane.tabId, pane.paneId, { fire: true }),
  restart: (pane) => tabStore.restartLeaf(pane.tabId, pane.paneId),
  deliver: async (sessionId, text, agent) => {
    const leaf = tabStore.findPaneBySessionId(sessionId)?.leaf
    // Codex panes have a receipt too (their rollout); resolving it per provider
    // at each call site is how they ended up without one.
    const delivery = deliverBrief(ptyManager, {
      sessionId, text,
      transcript: transcriptTargetForPane(
        leaf ? { kind: leaf.paneKind, claudeSessionId: leaf.claudeSessionId, codexSessionId: leaf.codexSessionId, codexRolloutPath: leaf.codexRolloutPath, cwd: leaf.cwd } : null,
        ptyManager.getAssignedClaudeSessionId(sessionId),
      ),
      watch: watchAgentTranscript,
    })
    const first = await delivery.typed
    // The receipt continues in the background; the log has the outcome.
    void delivery.outcome.then(
      (o) => logger.info(`perma ${agent.id}: delivery ${o.status} (${o.detail})`),
      (err) => logger.warn(`perma ${agent.id}: delivery receipt failed: ${err}`),
    )
    if (first.kind === 'error') return { typed: false, detail: first.error.message }
    if (first.kind === 'not-ready') return { typed: false, detail: first.detail }
    if (first.kind === 'not-read') return { typed: false, detail: 'typed, but the agent read none of it' }
    // 524: taken back before it was typed, or kept for the restart (Workspace quit with it parked).
    if (first.kind === 'withdrawn') return { typed: false, detail: `withdrawn by ${first.by} before it was typed` }
    if (first.kind === 'retained') return { typed: false, detail: 'kept for the restart: Workspace quit before it was typed' }
    return { typed: true, detail: first.submitted ? 'typed and submitted' : 'typed' }
  },
  escalate: (e) => {
    const pane = tabStore.listPermaPanes().find((p) => p.domainId === e.domainId && p.permaAgentId === e.agentId)
    pushToast({
      severity: 'warn',
      agentNotice: {
        kind: 'question', incidentId: e.incidentId, paneId: pane?.paneId, sessionId: pane?.sessionId,
        humanRequest: { basis: 'explicit-escalation', reason: e.title },
        // 341: never an ask (liveness → its owner lead; delivery, spawn, brief → Workspace Health).
        sourceEvent: 'perma-agent', needsYou: permaNeedsYou(e.incidentId),
      },
      title: `Needs you · ${e.displayName}`,
      detail: `${e.detail}${e.audience ? ` (for ${e.audience})` : ''}`,
      ttlMs: 0, // sticky — a late monitor or a lead that will not start is a human action item
      source: pane ? { domainId: e.domainId, tabId: pane.tabId } : { domainId: e.domainId },
    })
  },
  artifactMtime,
  readText: readPermaText,
  loadState,
  saveState,
  now: () => Date.now(),
  log: { info: (m) => logger.info(m), warn: (m) => logger.warn(m) },
}

function roleLabel(agent: PermaAgent): string {
  switch (agent.role) {
    case 'lead': return 'Lead'
    case 'monitor': return 'Monitor'
    case 'integrator': return 'Integrator'
    case 'owner': return 'Owner'
    // 667: `shared/lead-membership` SIDE_ROLE reads this word: filed under Lead, never a lead, drawn beside it.
    case 'secretary': return SECRETARY_ROLE
    default: return 'Agent'
  }
}

let supervisor: PermaSupervisor | null = null
let timer: ReturnType<typeof setInterval> | null = null
let startupTimer: ReturnType<typeof setTimeout> | null = null

/** The running supervisor (created lazily so API calls work before start). */
export function permaSupervisor(): PermaSupervisor {
  if (!supervisor) supervisor = new PermaSupervisor(permaLiveHost)
  return supervisor
}

export function startPermaSupervisor(): void {
  if (timer) return
  // G1 A2: a public build runs no agent from project files; the supervisor itself refuses too (supervisor.ts).
  if (!FEATURES.founderTools) { logger.info('supervisor not started: always-on agents from project files are not available in this build'); return }
  const sup = permaSupervisor()
  startupTimer = setTimeout(() => {
    void sup.tick().catch((err) => logger.warn(`startup tick failed: ${err}`))
  }, PERMA_STARTUP_DELAY_MS)
  startupTimer.unref?.()
  timer = setInterval(() => { void sup.tick().catch((err) => logger.warn(`tick failed: ${err}`)) }, TICK_MS)
  timer.unref?.()
  logger.info('supervisor started (1 min tick)')
}

export function stopPermaSupervisor(): void {
  if (timer) clearInterval(timer)
  if (startupTimer) clearTimeout(startupTimer)
  timer = startupTimer = null
}

/**
 * Is this pane a perma agent's, and with which lifecycle? The archive GC and
 * the prune ask in their synchronous re-check block: an `always-on` or
 * `scheduled` agent is a hard keep for the archive; every lifecycle is a hard
 * exclusion for a close. A binding whose definition is gone or disabled is
 * not a keep — deleting the file is how the human retires the agent.
 */
export function permaBindingOf(paneId: string): { id: string; lifecycle: PermaLifecycle; displayName: string } | null {
  const found = tabStore.findPaneById(paneId)
  const id = found?.leaf.permaAgentId
  if (!found || !id) return null
  const domainId = tabStore.getTabDomainId(found.tabId)
  if (!domainId) return null
  const root = permaRoots().find((r) => r.domainId === domainId)?.root
  if (!root) return null
  const agent = findPermaAgent(root, id)
  return agent ? { id, lifecycle: agent.lifecycle, displayName: agent.displayName } : null
}

/** Where a perma-bound pane's definition lives, for a caller outside the supervisor (the lanes' lead wake). */
export function permaTargetOf(paneId: string): { root: string; domainId: string; id: string } | null {
  const found = tabStore.findPaneById(paneId)
  const id = found?.leaf.permaAgentId
  if (!found || !id) return null
  const domainId = tabStore.getTabDomainId(found.tabId)
  const root = domainId ? permaRoots().find((r) => r.domainId === domainId)?.root : undefined
  if (!domainId || !root || !findPermaAgent(root, id)) return null
  return { root, domainId, id }
}
