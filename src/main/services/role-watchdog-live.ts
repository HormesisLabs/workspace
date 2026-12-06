/**
 * The live ports for the role watchdog (`role-watchdog-host.ts`), and the
 * sweep that drives it.
 *
 * Every step here already existed somewhere and was reachable from exactly one
 * place. The succession sequence is `context-caps/live.ts`'s rotation minus
 * step 2 — there is no pane left to archive, which is the whole problem.
 */

import { appendFileSync, existsSync } from 'fs'
import { isAbsolute, join } from 'path'
import { app } from 'electron'
import { eq } from 'drizzle-orm'
import { domains, getDb } from './database'
import { getLogger } from './logger'
import { ptyManager } from './pty-manager'
import { tabStore } from './tab-store'
import { pushToast } from './toast'
import { roles } from './agent-roles'
import { lanes } from './lanes/host'
import { personOf } from './context-caps/host'
import { conversationRoster, RoleWatchdog, ROLE_WATCHDOG_TICK_MS, type SpawnedSuccessor, type WatchdogPorts } from './role-watchdog-host'
import type { RoleConversation } from '../../shared/agent-roles'
import type { Vacancy, WatchedRole } from './role-watchdog'

const logger = getLogger('role-watchdog')

export const ROLE_WATCHDOG_BRIEF_SOURCE = 'Workspace role watchdog (harness)'

function projectPathOf(projectId: string | null): string | null {
  if (!projectId) return null
  try {
    return getDb().select({ p: domains.projectPath }).from(domains).where(eq(domains.id, projectId)).get()?.p ?? null
  } catch {
    return null
  }
}

/** A lane's `project` is a project NAME in the lane record; resolve it to a row. */
function projectByName(name: string | null): { id: string; path: string | null } | null {
  if (!name) return null
  try {
    const row = getDb().select({ id: domains.id, p: domains.projectPath, n: domains.name }).from(domains).all().find((r) => r.n === name)
    return row ? { id: row.id, path: row.p } : null
  } catch {
    return null
  }
}

/** The exact provider conversation a pane runs, when it has one. */
const conversationOf = (p: { kind: 'claude' | 'codex'; claudeSessionId: string | null; codexSessionId: string | null }): RoleConversation | null => {
  const root = p.kind === 'codex' ? p.codexSessionId : p.claudeSessionId
  return root ? { provider: p.kind, root } : null
}

function liveRoster(): WatchedRole[] {
  const panes = [
    ...tabStore.listActiveAgentPanes().filter((p): p is typeof p & { kind: 'claude' | 'codex' } => p.kind !== 'antigravity').map((p) => ({ paneId: p.paneId, sessionId: p.sessionId, name: p.displayName, conversation: conversationOf(p) })),
    // Archived panes hold their roles: no PTY, but delivery wakes them.
    ...(tabStore.listArchivedAgentPanes?.() ?? []).filter((p): p is typeof p & { kind: 'claude' | 'codex' } => p.kind !== 'antigravity').map((p) => ({ paneId: p.paneId, sessionId: p.sessionId, name: p.displayName, dormant: true, conversation: conversationOf(p) })),
  ]
  // A claim follows its conversation when its pane is gone — see conversationRoster.
  return conversationRoster(roles(), lanes().list(), panes, logger, (paneId) => tabStore.lastConversationOfPane(paneId))
}

/**
 * Where to put the successor, and under whose name.
 *
 * The predecessor's pane is GONE, so none of this can come from the pane —
 * that is exactly why the role was addressed by pane and lost. It comes from
 * the records that outlived it: the lane (its project and its party's name) or
 * the registry claim (its project and holder).
 */
function predecessorFacts(paneId: string | null, laneId: string | undefined): ReturnType<WatchdogPorts['predecessor']> {
  // A pane that still exists (archived, or alive without a session) is the
  // best source when there is one.
  const found = paneId ? tabStore.findPaneById(paneId) : null
  if (laneId) {
    const lane = lanes().get(laneId)
    if (!lane) return null
    const party = [lane.owner, lane.reviewer, lane.integrator].find((x) => x?.paneId === paneId)
    const project = projectByName(lane.project)
    const cwd = found?.leaf.cwd ?? project?.path ?? null
    if (!cwd) return null
    return {
      cwd,
      projectId: project?.id ?? null,
      group: found ? tabStore.get(found.tabId)?.group ?? null : null,
      name: party?.name ?? found?.leaf.agentIdentity?.name ?? 'Agent',
      roleLabel: found?.leaf.agentIdentity?.role ?? 'Agent',
    }
  }
  const claim = roles().list().find((c) => c.paneId === paneId) ?? undefined
  const projectId = claim?.projectId ?? (found ? tabStore.get(found.tabId)?.domainId ?? null : null)
  const cwd = found?.leaf.cwd ?? projectPathOf(projectId)
  if (!cwd) return null
  return {
    cwd,
    projectId,
    group: found ? tabStore.get(found.tabId)?.group ?? null : null,
    name: claim?.holder ?? found?.leaf.agentIdentity?.name ?? 'Agent',
    roleLabel: found?.leaf.agentIdentity?.role ?? claim?.label ?? 'Agent',
  }
}

/** Steps 3–5 of `context-caps` rotation: spawn, name, file. There is no step 2
 *  (archive the predecessor) — its pane is already gone. */
async function spawnSuccessor(facts: { cwd: string; projectId: string | null; group: string | null; name: string; roleLabel: string }): Promise<SpawnedSuccessor | null> {
  const sessionId = ptyManager.create({ cwd: facts.cwd, domainId: facts.projectId ?? undefined, kind: 'claude', autoCommand: 'claude' })
  let tabRow
  try {
    tabRow = tabStore.addTab({
      sessionId, domainId: facts.projectId, cwd: facts.cwd, title: facts.name, paneKind: 'claude',
      agentRole: facts.roleLabel, agentName: personOf(facts.name), agentSource: 'automatic', openedBy: 'agent',
    })
  } catch (err) {
    ptyManager.kill(sessionId)
    throw err
  }
  const paneId = tabRow.activePaneId
  // addTab would allocate "Name (2)"; restore the exact identity, as the
  // context rotation does — the role survives, and so does the name on it.
  tabStore.setAgentIdentity(paneId, { name: facts.name, role: facts.roleLabel, source: 'automatic' })
  if (facts.group) tabStore.setTabGroup(tabRow.id, facts.group)
  return { paneId, sessionId, name: facts.name }
}

/** Draft-safe, readiness-gated — the same delivery the lane briefs use. */
async function briefSuccessor(next: SpawnedSuccessor, text: string): Promise<void> {
  const handle = ptyManager.queueInput(next.sessionId, text, { source: ROLE_WATCHDOG_BRIEF_SOURCE })
  const decision = await handle.decided
  if (decision.parked) {
    void handle.delivery.catch(() => {})
    return
  }
  await handle.delivery
}

/** One line to the Orchestrator inbox of the role's own project, plus the log
 *  and a toast. Announcing is half the fix: the integrator vanished overnight
 *  and the inbox said nothing. */
function announce(v: Vacancy, line: string): void {
  logger.info(line)
  const lane = v.laneId ? lanes().get(v.laneId) : undefined
  const claim = v.scope === 'workspace' ? roles().get(v.role) : undefined
  const root = lane ? projectByName(lane.project)?.path ?? null : projectPathOf(claim?.projectId ?? null)
  const explicit = claim?.announce && !isAbsolute(claim.announce) && root ? join(root, claim.announce) : claim?.announce ?? null
  const file = explicit ?? (root ? join(root, 'tmp', 'orchestrator-inbox', 'INBOX.md') : null)
  if (file && existsSync(file)) {
    try { appendFileSync(file, `\n${line}\n`) } catch (err) { logger.warn(`inbox write failed: ${err}`) }
  } else if (file) {
    logger.warn(`[roles] announce target ${file} does not exist; the succession is in the log only`)
  }
  pushToast({ severity: 'warn', title: 'Role filled', detail: line.replace(/^## \d\d:\d\d [^:]+: /, ''), ttlMs: 10_000 })
}

let watchdog: RoleWatchdog | undefined
let timer: ReturnType<typeof setTimeout> | null = null

export function roleWatchdog(): RoleWatchdog {
  return watchdog ??= new RoleWatchdog({
    roster: liveRoster,
    predecessor: predecessorFacts,
    spawn: spawnSuccessor,
    rebindLanes: (deadPaneId, next) => lanes().rebindParty(deadPaneId, { paneId: next.paneId, sessionId: next.sessionId, name: next.name }),
    claimRole: (role, next) => roles().claim(
      { role, paneId: next.paneId, sessionId: next.sessionId, holder: next.name },
      // The predecessor is gone by definition, so this only ever guards against
      // racing a claim someone else made in the meantime.
      (paneId) => tabStore.listActiveAgentPanes().filter((p): p is typeof p & { kind: 'claude' | 'codex' } => p.kind !== 'antigravity').some((p) => p.paneId === paneId),
    ).ok,
    brief: briefSuccessor,
    announce,
    now: Date.now,
    log: logger,
  })
}

export function startRoleWatchdog(): void {
  if (timer) return
  const tick = async (): Promise<void> => {
    try {
      await roleWatchdog().tick()
    } catch (err) {
      logger.warn(`role watchdog sweep failed: ${err}`)
    }
    timer = setTimeout(() => void tick(), ROLE_WATCHDOG_TICK_MS)
    timer.unref?.()
  }
  timer = setTimeout(() => void tick(), ROLE_WATCHDOG_TICK_MS)
  timer.unref?.()
  logger.info(`role watchdog started (${ROLE_WATCHDOG_TICK_MS / 1000} s tick)`)
}

export function stopRoleWatchdog(): void {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
}

/** userData path kept for parity with the other hosts' state files; the
 *  watchdog's state is intentionally in memory only — a vacancy observed
 *  before a restart should be re-observed after it, not acted on from a
 *  stale note. */
export const roleWatchdogStateDir = (): string => join(app.getPath('userData'), 'roles')
