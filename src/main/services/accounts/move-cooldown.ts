/** 686b r2 (the agent's review of 686b): ONE cooldown per pane after a move that failed AFTER the agent was released, so it was
 *  restarted for nothing. Every scheduled mover asks it before it releases that pane again: a queued move (`when-idle`),
 *  automatic moves (`auto-limit`, `auto-threshold`) and the spread rebalance (`rebalance`). `switchAccount` both asks
 *  and records it, inside its in-flight guard, so two schedulers cannot both release the pane in the gap. An explicit
 *  move a person or agent asks for now is not held (they see the failure), but its failure still starts the wait.
 *  r3 (the agent's review of r2): the wait outlives a Workspace restart. It is saved at the failure (`installMoveCooldownStore`,
 *  `<userData>/move-cooldowns.json`) and loaded before the first scheduled move; a queued move restored from disk also
 *  brings its own `retryAfter` back here (`noteMoveCooldown`), so a fresh 688 stop cannot release the pane early. */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { randomUUID } from 'crypto'

/** How long a pane rests after a failed release before a scheduled move may try it again (686: as automatic moves). */
export const MOVE_FAILED_RETRY_MS = 30 * 60_000

/** Reasons a scheduler (not a person asking now) moves a pane. */
export const SCHEDULED_MOVE_REASONS: ReadonlySet<string> = new Set(['when-idle', 'auto-limit', 'auto-threshold', 'rebalance'])

/** Where the waits are kept between runs. */
export interface MoveCooldownStore {
  load(): Record<string, number>
  save(all: Record<string, number>): void
}

const until = new Map<string, number>()
let store: MoveCooldownStore | null = null
/** 686b r4 (the agent's r3 #1): whether the store's saved waits are known. A read that failed is NOT an empty file. */
let loaded = false

/** How long a scheduled move waits while the saved waits cannot be read (then it asks again). */
export const MOVE_COOLDOWN_UNREADABLE_RETRY_MS = 60_000

const persist = (): void => {
  // Never written before the saved waits were read: a failed read must not be replaced by what this run knows.
  if (!store || !loaded) return
  try { store.save(Object.fromEntries(until)) } catch { /* the wait still holds in memory; the next failure saves again */ }
}

/** Read the saved waits into memory, keeping any already noted this run. False when the file is there but unreadable. */
const load = (now: number): boolean => {
  if (!store) return true
  if (loaded) return true
  let saved: Record<string, number>
  try { saved = store.load() } catch { return false }
  for (const [paneId, at] of Object.entries(saved ?? {})) {
    if (typeof at === 'number' && Number.isFinite(at) && at > now) until.set(paneId, Math.max(until.get(paneId) ?? 0, at))
  }
  for (const [paneId, at] of until) if (at <= now) until.delete(paneId)
  loaded = true
  persist()
  return true
}

/** Load the saved waits (keeping any already noted this run) and save every later change there. A file that is there
 *  but cannot be read is left as it is, and scheduled moves wait until it can be (`moveCooldownUntil`). */
export function installMoveCooldownStore(next: MoveCooldownStore, now: number = Date.now()): void {
  store = next
  loaded = false
  load(now)
}

/** The saved waits could not be read yet: scheduled moves are held (686b r4). */
export function moveCooldownUnreadable(now: number = Date.now()): boolean {
  return !load(now)
}

/** Whether a store is installed (the app installs one on the first move). */
export function moveCooldownStoreInstalled(): boolean {
  return store !== null
}

/** A JSON file, written whole to a private name and renamed into place. */
export function fileMoveCooldownStore(path: string): MoveCooldownStore {
  return {
    // A missing file is "no waits"; a file that is there but cannot be read or parsed throws (686b r4).
    load: () => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Record<string, number> : {}),
    save: (all) => {
      const tmp = `${path}.${randomUUID()}.tmp`
      writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 })
      renameSync(tmp, path)
    },
  }
}

/** A move of `paneId` failed after its release at `at`: scheduled moves wait until the returned time. */
export function noteFailedRelease(paneId: string, at: number): number {
  return noteMoveCooldown(paneId, at + MOVE_FAILED_RETRY_MS)
}

/** Scheduled moves of `paneId` wait until at least `deadline` (a restored queued move brings its own back). */
export function noteMoveCooldown(paneId: string, deadline: number): number {
  const next = Math.max(until.get(paneId) ?? 0, deadline)
  until.set(paneId, next)
  persist()
  return next
}

/** When a scheduled move of `paneId` may run again, or null when it may run now. */
export function moveCooldownUntil(paneId: string, now: number): number | null {
  // 686b r4 (the agent's r3 #1): until the saved waits are read, no scheduled move may run (the file may hold this pane's).
  if (!load(now)) return now + MOVE_COOLDOWN_UNREADABLE_RETRY_MS
  const at = until.get(paneId)
  if (at === undefined) return null
  if (now >= at) { until.delete(paneId); persist(); return null }
  return at
}

/** A move of `paneId` succeeded: nothing to wait for. */
export function clearMoveCooldown(paneId: string): void {
  if (until.delete(paneId)) persist()
}

/** Tests only: forget every wait and the store (as a new process starts). */
export function resetMoveCooldowns(): void {
  until.clear()
  store = null
  loaded = false
}
