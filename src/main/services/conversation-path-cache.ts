import { stat } from 'fs/promises'
import { sep } from 'path'
import { invalidateTranscriptIndex } from './transcript-index'

// Paths, not transcript contents. Bound both memory and discovery staleness:
// explicit moves/restores invalidate immediately; external copies are rediscovered.
const entries = new Map<string, { sessionId: string; path: string | null; expires: number }>()
const pending = new Map<string, Promise<string | null>>()
let generation = 0
const MAX_ENTRIES = 4096
const POSITIVE_MS = 30_000
const NEGATIVE_MS = 1_000

/** The newest existing copy of `path`'s file at the same relative place under each root (first root wins a tie). */
async function newestAcrossRoots(path: string, roots: string[]): Promise<string | null> {
  const root = roots.find((r) => path.startsWith(r + sep))
  const candidates = root ? roots.map((r) => r + path.slice(root.length)) : [path]
  const mtimes = await Promise.all(candidates.map((c) => stat(c).then((st) => st.mtimeMs, () => null)))
  let best = -1
  for (let i = 0; i < candidates.length; i++) if (mtimes[i] !== null && (best < 0 || mtimes[i]! > mtimes[best]!)) best = i
  return best < 0 ? null : candidates[best]
}

export function invalidateConversationPathCache(sessionId?: string): void {
  generation++
  // 558: a move or restore changes where transcripts are; the shared listing must not answer the next cold lookup.
  invalidateTranscriptIndex()
  for (const [key, entry] of entries) if (!sessionId || entry.sessionId === sessionId) entries.delete(key)
  // A discovery started before a move must not repopulate or serve the next lookup.
  pending.clear()
}

export function cachedConversationPath(
  sessionId: string, cwd: string | undefined, roots: string[], discover: () => Promise<string | null>,
  /** 558 r2: lookups that discover differently (a pane's own transcript vs the background listing) never share an
   *  entry or a pending discovery. */
  mode = '',
): Promise<string | null> {
  const key = JSON.stringify([sessionId, cwd ?? '', roots, mode])
  const existing = pending.get(key)
  if (existing) return existing
  const epoch = generation
  const lookup = async (): Promise<string | null> => {
    const entry = entries.get(key)
    if (entry && entry.expires > Date.now()) {
      if (entry.path === null) return null
      // 508: the same file in every root, newest wins (discovery's policy), so a copy made outside move/restore is not
      // served stale for the TTL. One stat per root; a copy under another folder name still waits for the TTL.
      const newest = await newestAcrossRoots(entry.path, roots)
      if (newest) {
        if (newest !== entry.path && epoch === generation && entries.get(key) === entry) entry.path = newest
        return newest
      }
      entries.delete(key)
    }
    const path = await discover()
    if (epoch === generation) {
      entries.delete(key)
      entries.set(key, { sessionId, path, expires: Date.now() + (path ? POSITIVE_MS : NEGATIVE_MS) })
      while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!)
    }
    return path
  }
  const promise = lookup().finally(() => { if (pending.get(key) === promise) pending.delete(key) })
  pending.set(key, promise)
  return promise
}
