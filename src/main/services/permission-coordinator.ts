import { routineOwner } from './approval-helper-host'
import { tabStore } from './tab-store'
import { createHash, randomUUID } from 'node:crypto'
import { memoryRequest, pruneContextUpdates } from './memory'
import { pushToast, type ToastPayload } from './toast'
import { ptyManager } from './pty-manager'
import { getNotificationPrefsSync } from './settings'
import { getLogger } from './logger'
import { COORDINATOR_UPDATE_AUTHOR, EPISODE_CAPACITY, permissionEpisodes, prunablePermissionUpdates, type PermissionEpisode } from './permission-episodes'
import type { AgentNotice } from '../../shared/agent-notification-policy'
import { LEAD_COULD_NOT_APPROVE } from '../../shared/agent-notice-presentation'

export const COORDINATOR_PERMISSION_GRACE_MS = 30000
type Payload = Omit<ToastPayload, 'id' | 'createdAt'>
type Lead = { paneId: string; sessionId: string; name: string }
type Status = 'waiting-for-coordinator' | 'resolved' | 'escalated-to-human' | 'unverified'
type Entry = { episode: PermissionEpisode; payload: Payload; current: () => boolean; published: boolean; timer?: ReturnType<typeof setTimeout> }
/** Unresolved episodes of this process (waiting or escalated), by coalescing key. */
const pending = new Map<string, Entry>()
const log = () => getLogger('permission-coordinator')

// Pull-only inbox availability for the coordinator; publication never wakes or types into its pane.
const update = (episode: PermissionEpisode, status: Status) => memoryRequest({ action: 'publishUpdate', params: {
  recipientId: `pane:${episode.lead.paneId}`, requestKey: `permission:${episode.id}${status === 'waiting-for-coordinator' ? '' : ':' + status}`, version: '1', author: COORDINATOR_UPDATE_AUTHOR,
  // Deterministic from the episode, so a retried publication is idempotent.
  content: JSON.stringify({ status, originPaneId: episode.origin.paneId,
    originSessionId: episode.origin.sessionId, incidentId: episode.origin.incidentId, title: episode.payload.title, action: episode.payload.detail,
    instruction: status === 'unverified'
      ? 'Workspace restarted or lost this pane; the permission could not be verified. It is not resolved and was not sent to the human. Check the agent directly.'
      : 'Triage this request; do not answer native permissions. Unresolved requests surface to the human after 30 seconds.' }),
} })
const persist = (episode: PermissionEpisode, patch: Parameters<ReturnType<typeof permissionEpisodes>['update']>[1]) => {
  Object.assign(episode, patch)
  void permissionEpisodes().update(episode.id, patch).catch(() => log().warn('Permission episode state was not persisted', { key: episode.key, state: patch.state }))
}
const originLive = (e: Pick<PermissionEpisode, 'origin'>) => tabStore.findPaneBySessionId(e.origin.sessionId)?.leaf.id === e.origin.paneId

/** Synchronous eligibility: decidable before any history or storage IO. A
 * confirmed native permission (Claude permission_prompt, Codex PermissionRequest
 * in any approval mode, at any delegation depth) is never eligible: leads cannot
 * answer it. Explicit escalation, direct user, Follow, a direct-user relationship
 * and Claude's no-ID prompt also take the existing human policy path. What
 * remains is an unconfirmed permission-kind request: agent-authored, or a Codex
 * blocked state reported without its PermissionRequest event.
 * SUPERSEDED for Claude prompts by 193 (permission-approvals.ts): a lead answers them through the PermissionRequest hook. Still true for Codex. */
export function coordinatorEligible(notice: AgentNotice): boolean {
  if (notice.kind !== 'permission' || !notice.sessionId || !notice.paneId || notice.humanRequest) return false
  const prefs = getNotificationPrefsSync()
  if (prefs.agentModes?.[`pane:${notice.paneId}`] === 'follow' || prefs.agentRelationships?.[`pane:${notice.paneId}`] === 'user') return false
  // Claude's no-ID Notification cannot be matched to a tool completion: a
  // sibling tool can clear the pane latch while this permission remains open.
  // Preserve the immediate human path until exact prompt resolution exists.
  return !(!notice.incidentId && tabStore.findPaneBySessionId(notice.sessionId)?.leaf.paneKind === 'claude')
}

function settleEntry(entry: Entry, state: 'resolved' | 'unverified'): void {
  clearTimeout(entry.timer)
  if (pending.get(entry.episode.key) === entry) pending.delete(entry.episode.key)
  // Never publish a terminal record ahead of (or instead of) its waiting record.
  const publish = entry.published && (state === 'resolved' || entry.episode.state === 'waiting')
  persist(entry.episode, { state, terminalAt: Date.now() })
  if (publish) void update(entry.episode, state).catch(() => log().warn('Permission inbox resolution failed', { key: entry.episode.key, state }))
}

/** Hourly bound on notification-owned inbox pruning; terminal records only
 * become prunable after the 24 h dedupe window, so more often buys nothing. */
export const INBOX_PRUNE_INTERVAL_MS = 60 * 60 * 1000
let pruning: Promise<number> | undefined
/**
 * Delete this router's expired permission records from the shared context inbox
 * through the store's serialized, author-scoped prune. Selection is
 * `prunablePermissionUpdates`: terminal evidence older than the dedupe window;
 * waiting-only or escalated-only records and other authors are never selected.
 * An unreadable journal selects with no episodes, which only narrows the rule.
 */
export function pruneCoordinatorInbox(): Promise<number> {
  return pruning ??= (async () => {
    const episodes = await permissionEpisodes().list().catch(() => [] as PermissionEpisode[])
    return pruneContextUpdates(COORDINATOR_UPDATE_AUTHOR, owned => prunablePermissionUpdates(owned, episodes, Date.now()))
  })().catch(() => { log().warn('Permission inbox prune failed; records kept'); return 0 }).finally(() => { pruning = undefined })
}

let maintenance: ReturnType<typeof setInterval> | undefined
/** Boot: restore persisted episodes with no routing event needed, prune once, then hourly. */
export async function startCoordinatorPermissionMaintenance(): Promise<void> {
  if (!maintenance) {
    maintenance = setInterval(() => void pruneCoordinatorInbox(), INBOX_PRUNE_INTERVAL_MS)
    maintenance.unref?.()
  }
  await recoverCoordinatorPermissions()
  await pruneCoordinatorInbox()
}

function settleLoaded(sessionId: string, toolUseId?: string): void {
  for (const entry of [...pending.values()]) if (entry.episode.origin.sessionId === sessionId &&
    (toolUseId ? entry.episode.origin.incidentId === `${sessionId}:${toolUseId}` : !entry.episode.origin.incidentId)) settleEntry(entry, 'resolved')
}

export function settleCoordinatorPermission(sessionId: string, toolUseId?: string): void {
  settleLoaded(sessionId, toolUseId)
  if (recovered) return
  // A completion observed before recovery applies to restored episodes first.
  earlySettlements.push([sessionId, toolUseId])
  void recoverCoordinatorPermissions()
}

function escalatedPayload(payload: Payload, episode: PermissionEpisode): Payload {
  const notice = payload.agentNotice!
  return { ...payload, agentNotice: { ...notice, permissionCoordinator: { ...episode.lead, stage: 'escalated' },
    humanRequest: { basis: 'explicit-escalation', reason: LEAD_COULD_NOT_APPROVE } } }
}

function arm(entry: Entry): void {
  entry.timer = setTimeout(() => {
    if (pending.get(entry.episode.key) !== entry) return
    let current = true // Unreadable evidence keeps the conservative human fallback.
    try { current = entry.current() } catch { /* escalate */ }
    if (!current) {
      let live = false
      try { live = originLive(entry.episode) } catch { /* unverified */ }
      settleEntry(entry, live ? 'resolved' : 'unverified')
      return
    }
    entry.payload = escalatedPayload(entry.payload, entry.episode)
    // Emission precedes the durable escalated mark. A crash between the two can
    // re-emit this episode once on restore if its obligation still validates:
    // at-least-once toward the OS, never claimed exactly-once.
    pushToast(entry.payload)
    persist(entry.episode, { state: 'escalated', escalatedAt: Date.now() })
    void update(entry.episode, 'escalated-to-human').catch(() => log().warn('Permission inbox escalation update failed', { key: entry.episode.key }))
  }, Math.max(0, entry.episode.deadlineAt - Date.now())) // Original deadline, never a restarted grace.
  entry.timer.unref?.()
}

/** Exact current obligation after a restore: same pane, same PTY spawn, still
 * blocked and, for an identified Codex call, still pending. */
function restoredObligationCurrent(episode: PermissionEpisode): boolean {
  const { sessionId, paneId, spawnedAt, incidentId } = episode.origin
  if (spawnedAt === undefined || tabStore.findPaneBySessionId(sessionId)?.leaf.id !== paneId) return false
  if (ptyManager.getSpawnedAt?.(sessionId) !== spawnedAt || ptyManager.getAgentStates()[sessionId] !== 'blocked') return false
  // Only an exact Codex call identity has a pending-call record to check.
  return !incidentId?.startsWith(`${sessionId}:`) || ptyManager.getCodexPendingRequests?.(sessionId)?.includes(`call:${incidentId.slice(sessionId.length + 1)}`) === true
}

function restoredPayload(episode: PermissionEpisode): Payload {
  const { agentNotice, ...rest } = episode.payload
  return { ...rest, agentNotice: { ...agentNotice, permissionCoordinator: { ...episode.lead, stage: 'waiting' } } }
}

let recovered = false
let recovery: Promise<void> | undefined
const earlySettlements: [sessionId: string, toolUseId?: string][] = []
/**
 * Restore persisted episodes once per process. Callable from boot; otherwise it
 * runs lazily before the first coordinator routing or settlement.
 * - waiting + current obligation: resume at the ORIGINAL deadline, no new card
 *   or inbox record (escalates at once if the deadline already passed).
 * - escalated + current obligation: kept for coalescing, never re-emitted.
 * - anything whose evidence is missing or stale (pane gone, PTY respawned/reused,
 *   no longer blocked, call no longer pending): `unverified`, never resolved or
 *   handed to the human by invention. A waiting one publishes one `unverified`
 *   inbox record and one quiet history record.
 */
export function recoverCoordinatorPermissions(): Promise<void> {
  return recovery ??= (async () => {
    let episodes: PermissionEpisode[] = []
    try { episodes = await permissionEpisodes().list() } catch {
      log().warn('Permission episode journal unavailable; nothing restored')
    }
    recovered = true // Synchronous from here: later settlements reach `pending` directly.
    for (const episode of episodes) {
      if ((episode.state !== 'waiting' && episode.state !== 'escalated') || pending.has(episode.key)) continue
      // Admission precedes publication, so a restored waiting episode may lack its inbox record; terminal records are still published.
      const entry: Entry = { episode, payload: restoredPayload(episode), current: () => restoredObligationCurrent(episode), published: true }
      const { sessionId, spawnedAt, incidentId } = episode.origin
      let sameProcess = false
      try { sameProcess = spawnedAt !== undefined && originLive(episode) && ptyManager.getSpawnedAt?.(sessionId) === spawnedAt } catch { /* stale evidence */ }
      if (sameProcess && earlySettlements.some(([id, toolUseId]) => id === sessionId && (toolUseId ? incidentId === `${sessionId}:${toolUseId}` : !incidentId))) {
        settleEntry(entry, 'resolved') // Exact completion from the same PTY spawn, observed after restart.
        continue
      }
      let current = false
      try { current = restoredObligationCurrent(episode) } catch { /* stale evidence */ }
      if (!current) {
        if (episode.state === 'waiting') {
          const { agentNotice, ...rest } = episode.payload
          pushToast({ ...rest, detail: `Status unknown after restart. ${episode.payload.detail ?? ''}`.trim(), quiet: true,
            agentNotice: { ...agentNotice, delivery: 'snapshot', sourceEvent: 'permission-episode-restore' } })
        }
        settleEntry(entry, 'unverified')
        continue
      }
      pending.set(episode.key, entry)
      if (episode.state === 'escalated') entry.payload = escalatedPayload(entry.payload, episode)
      else arm(entry)
    }
    earlySettlements.length = 0
  })().catch(() => {
    recovered = true
    earlySettlements.length = 0
    log().warn('Permission episode recovery failed; unrestored episodes remain in the journal')
  })
}

/** Current recorded delivery grants a bounded inbox-first opportunity, never indefinite suppression. */
export async function routePermissionToCoordinator(payload: Payload, lead: Lead, isCurrent?: () => boolean): Promise<boolean> {
  const notice = payload.agentNotice!
  if (!coordinatorEligible(notice)) return false
  lead = routineOwner(lead)
  const arrivedAt = Date.now() // The grace runs from arrival, not from storage IO completion.
  await recoverCoordinatorPermissions()
  const current = () => (!isCurrent || isCurrent()) && ptyManager.getAgentStates()[notice.sessionId!] === 'blocked'
  // Not a current blocked obligation: the caller's visible policy path decides, never a silent drop.
  if (!current()) return false
  const key = createHash('sha256').update(JSON.stringify([notice.paneId, notice.sessionId, notice.incidentId ?? payload.detail ?? payload.title])).digest('hex')
  const existing = pending.get(key)
  if (existing) {
    // Retain latest content under the same attention key; never restart a deadline.
    pushToast({ ...existing.payload, detail: payload.detail, quiet: true, updateOnly: true })
    return true
  }
  const fallback = (reason: string) => pushToast({ ...payload, agentNotice: { ...notice, humanRequest: { basis: 'explicit-escalation', reason } } })
  for (const entry of [...pending.values()]) {
    try { if (entry.episode.state === 'escalated' && !originLive(entry.episode)) settleEntry(entry, 'unverified') } catch { /* keep */ }
  }
  if (pending.size >= EPISODE_CAPACITY) { fallback("Couldn't reach your agent's lead"); return true }
  let spawnedAt: number | undefined
  try { spawnedAt = ptyManager.getSpawnedAt?.(notice.sessionId!) ?? undefined } catch { /* restore will treat identity as unverifiable */ }
  const episode: PermissionEpisode = {
    id: `${key}:${randomUUID()}`, key, provider: tabStore.findPaneBySessionId(notice.sessionId!)?.leaf.paneKind,
    origin: { paneId: notice.paneId!, sessionId: notice.sessionId!, spawnedAt, incidentId: notice.incidentId }, lead,
    provenance: notice.recordedDelegation ? { kind: notice.recordedDelegation.kind, id: notice.recordedDelegation.id } : notice.runId ? { kind: 'graph', id: notice.runId } : undefined,
    payload: { title: payload.title, detail: payload.detail, severity: payload.severity, ttlMs: payload.ttlMs,
      source: payload.source && { domainId: payload.source.domainId, tabId: payload.source.tabId, domainName: payload.source.domainName },
      agentNotice: { kind: notice.kind, sessionId: notice.sessionId, paneId: notice.paneId, incidentId: notice.incidentId, sourceEvent: notice.sourceEvent,
        legacyCodexPermission: notice.legacyCodexPermission, runId: notice.runId, recordedDelegation: notice.recordedDelegation } },
    createdAt: arrivedAt, deadlineAt: arrivedAt + COORDINATOR_PERMISSION_GRACE_MS, state: 'waiting', updatedAt: arrivedAt,
  }
  const entry: Entry = { episode, payload, current, published: false }
  pending.set(key, entry)
  try { await permissionEpisodes().admit(episode, e => { try { return originLive(e) } catch { return true } }) } catch {
    if (pending.get(key) === entry) pending.delete(key)
    log().warn('Permission episode journal unavailable or full', { key })
    fallback("Couldn't reach your agent's lead")
    return true
  }
  if (pending.get(key) !== entry) return true // Settled during admission; nothing was published.
  try { await update(episode, 'waiting-for-coordinator') } catch {
    if (pending.get(key) === entry) pending.delete(key)
    void permissionEpisodes().remove(episode.id).catch(() => {})
    log().warn('Permission inbox publication failed', { key })
    fallback("Couldn't reach your agent's lead")
    return true
  }
  entry.published = true
  if (pending.get(key) !== entry) { // Settled during publication: its terminal record follows the waiting one.
    void update(episode, 'resolved').catch(() => log().warn('Permission inbox resolution failed', { key, state: 'resolved' }))
    return true
  }
  if (!current()) { settleEntry(entry, 'resolved'); return true }
  const waiting = { ...notice, permissionCoordinator: { ...lead, stage: 'waiting' as const } }
  entry.payload = { ...payload, agentNotice: waiting }
  pushToast({ ...entry.payload, quiet: true })
  arm(entry)
  return true
}
