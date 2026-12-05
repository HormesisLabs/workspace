import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { app } from 'electron'
import type { AgentNotice } from '../../shared/agent-notification-policy'
import type { ToastSource, ToastSeverity } from './toast'

/**
 * Durable journal of coordinator permission episodes (notification-owned).
 *
 * One record per episode, updated in place. It exists so a restart neither
 * restarts the 30 s grace nor leaves a coordinator inbox entry waiting forever.
 *
 * Retention and capacity:
 * - waiting / escalated episodes are unresolved obligations and are never
 *   pruned by age. An escalated episode whose origin pane/PTY no longer exists
 *   becomes `unverified` (no emission).
 * - resolved / unverified episodes are terminal. They are kept for the
 *   declared dedupe window (EPISODE_TERMINAL_RETENTION_MS) and pruned after it.
 * - At EPISODE_CAPACITY, terminal episodes whose origin PTY is gone are evicted
 *   first (their keys include the dead PTY, so they cannot match a later event).
 *   If capacity is still exhausted, admission fails and the caller keeps the
 *   visible human fallback. Nothing outside this file is touched.
 */
export const EPISODE_TERMINAL_RETENTION_MS = 24 * 60 * 60 * 1000
export const EPISODE_CAPACITY = 500
export const COORDINATOR_UPDATE_AUTHOR = 'Workspace notification router'

export type EpisodeState = 'waiting' | 'escalated' | 'resolved' | 'unverified'
export interface PermissionEpisode {
  /** Also the inbox publication key: `${key}:${uuid}`. */
  id: string
  /** Coalescing key: origin pane + PTY + call identity or prompt text. */
  key: string
  provider?: string
  origin: { paneId: string; sessionId: string; spawnedAt?: number; incidentId?: string }
  lead: { paneId: string; sessionId: string; name: string }
  provenance?: { kind: 'graph' | 'interaction'; id: string }
  payload: {
    title: string
    detail?: string
    severity: ToastSeverity
    ttlMs?: number
    source?: Pick<ToastSource, 'domainId' | 'tabId' | 'domainName'>
    agentNotice: Pick<AgentNotice, 'kind' | 'sessionId' | 'paneId' | 'incidentId' | 'sourceEvent' | 'legacyCodexPermission' | 'runId' | 'recordedDelegation'>
  }
  createdAt: number
  /** Original deadline. Recovery never recomputes it. */
  deadlineAt: number
  state: EpisodeState
  updatedAt: number
  escalatedAt?: number
  terminalAt?: number
}
interface Data { schema: 1; episodes: PermissionEpisode[] }

export const isTerminalEpisode = (e: Pick<PermissionEpisode, 'state'>): boolean => e.state === 'resolved' || e.state === 'unverified'

function valid(e: PermissionEpisode): boolean {
  const text = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 1000
  const time = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
  return !!e && text(e.id) && text(e.key) && !!e.origin && text(e.origin.paneId) && text(e.origin.sessionId) &&
    !!e.lead && text(e.lead.paneId) && text(e.lead.sessionId) && !!e.payload && typeof e.payload.title === 'string' &&
    time(e.createdAt) && time(e.deadlineAt) && time(e.updatedAt) && ['waiting', 'escalated', 'resolved', 'unverified'].includes(e.state)
}

/** Serialized, atomic, single-owner journal. A corrupt file is never overwritten. */
export class PermissionEpisodeJournal {
  private tail: Promise<unknown> = Promise.resolve()
  private cached?: Data
  constructor(private file: () => string) {}

  private async read(): Promise<Data> {
    if (this.cached) return this.cached
    try {
      const data = JSON.parse(await readFile(this.file(), 'utf8')) as Data
      if (!data || data.schema !== 1 || !Array.isArray(data.episodes) || !data.episodes.every(valid)) throw new Error('Invalid permission episode journal')
      return this.cached = data
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return this.cached = { schema: 1, episodes: [] }
      throw error
    }
  }

  private transaction<T>(fn: (episodes: PermissionEpisode[]) => { result: T; changed: boolean }): Promise<T> {
    const work = this.tail.then(async () => {
      const current = await this.read()
      const episodes = structuredClone(current.episodes)
      const { result, changed } = fn(episodes)
      if (changed) {
        const file = this.file()
        await mkdir(dirname(file), { recursive: true })
        const temporary = `${file}.${randomUUID()}.tmp`
        await writeFile(temporary, JSON.stringify({ schema: 1, episodes }), { mode: 0o600 })
        await rename(temporary, file)
        this.cached = { schema: 1, episodes } // Only a committed write changes what later reads see.
      }
      return structuredClone(result)
    })
    this.tail = work.catch(() => {})
    return work
  }

  list(): Promise<PermissionEpisode[]> {
    return this.transaction(episodes => ({ result: episodes, changed: false }))
  }

  /** Prune under the retention/capacity rules, then insert. Throws when no capacity remains. */
  admit(episode: PermissionEpisode, originLive: (e: PermissionEpisode) => boolean, now = Date.now()): Promise<void> {
    return this.transaction(episodes => {
      const kept = prune(episodes, originLive, now)
      if (kept.length >= EPISODE_CAPACITY) throw new Error('Permission episode capacity reached; unresolved episodes were kept')
      episodes.splice(0, episodes.length, ...kept, structuredClone(episode))
      return { result: undefined, changed: true }
    })
  }

  /** Coalesced in-place state transition. Missing episodes are not recreated. */
  update(id: string, patch: Partial<Pick<PermissionEpisode, 'state' | 'escalatedAt' | 'terminalAt'>>, now = Date.now()): Promise<PermissionEpisode | undefined> {
    return this.transaction(episodes => {
      const episode = episodes.find(e => e.id === id)
      if (!episode) return { result: undefined, changed: false }
      Object.assign(episode, patch, { updatedAt: now })
      if (isTerminalEpisode(episode)) episode.terminalAt ??= now
      return { result: episode, changed: true }
    })
  }

  remove(id: string): Promise<void> {
    return this.transaction(episodes => {
      const index = episodes.findIndex(e => e.id === id)
      if (index >= 0) episodes.splice(index, 1)
      return { result: undefined, changed: index >= 0 }
    })
  }
}

/** Pure retention/capacity rule shared by the journal and its tests. */
export function prune(episodes: PermissionEpisode[], originLive: (e: PermissionEpisode) => boolean, now: number): PermissionEpisode[] {
  const live = (e: PermissionEpisode) => { try { return originLive(e) } catch { return true } } // Unknown liveness keeps the record.
  const kept = episodes.map(e => e.state === 'escalated' && !live(e)
    ? { ...e, state: 'unverified' as const, updatedAt: now, terminalAt: now }
    : e,
  ).filter(e => !isTerminalEpisode(e) || (e.terminalAt ?? e.updatedAt) + EPISODE_TERMINAL_RETENTION_MS > now)
  if (kept.length < EPISODE_CAPACITY) return kept
  const evictable = kept.filter(e => isTerminalEpisode(e) && !live(e)).sort((a, b) => (a.terminalAt ?? a.updatedAt) - (b.terminalAt ?? b.updatedAt))
  const evict = new Set(evictable.slice(0, kept.length - EPISODE_CAPACITY + 1).map(e => e.id))
  return kept.filter(e => !evict.has(e.id))
}

/**
 * Which coordinator inbox records the notification router may prune. The
 * context inbox store has no deletion API; this is the exact selection a
 * store-owned `pruneUpdates` must apply (see REPORT). Only records authored by
 * this router with a permission episode key are candidates. Waiting records are
 * never selected unless terminal evidence for the same episode has expired.
 */
export function prunablePermissionUpdates(
  updates: { recipientId: string; requestKey: string; author: string; availableAt: number }[],
  episodes: Pick<PermissionEpisode, 'id' | 'state' | 'terminalAt' | 'updatedAt'>[],
  now: number,
): { recipientId: string; requestKey: string }[] {
  const pattern = /^permission:([0-9a-f]{64}:[0-9a-f-]{36})(?::(resolved|escalated-to-human|unverified))?$/
  const owned = updates.flatMap(u => {
    const match = u.author === COORDINATOR_UPDATE_AUTHOR ? pattern.exec(u.requestKey) : null
    return match ? [{ ...u, episodeId: match[1], status: match[2] }] : []
  })
  const expired = (at: number) => at + EPISODE_TERMINAL_RETENTION_MS <= now
  const prunableEpisode = (id: string) => {
    const episode = episodes.find(e => e.id === id)
    if (episode) return isTerminalEpisode(episode) && expired(episode.terminalAt ?? episode.updatedAt)
    // Journal no longer knows it: require the inbox's own expired terminal record.
    return owned.some(u => u.episodeId === id && (u.status === 'resolved' || u.status === 'unverified') && expired(u.availableAt))
  }
  return owned.filter(u => prunableEpisode(u.episodeId)).map(({ recipientId, requestKey }) => ({ recipientId, requestKey }))
}

let journal: PermissionEpisodeJournal | undefined
export function permissionEpisodes(): PermissionEpisodeJournal {
  return journal ??= new PermissionEpisodeJournal(() => join(app.getPath('userData'), 'notifications', 'permission-episodes.json'))
}
