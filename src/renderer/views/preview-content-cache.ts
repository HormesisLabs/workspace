import { useEffect, useRef, useState } from 'react'

/**
 * Text cache for preview panes, keyed by absolute path.
 *
 * The right dock is scoped to one workspace tab (TASK AN): the previews of the
 * tab you are not looking at are UNMOUNTED, not hidden, so another agent's
 * documents cannot sit in your panel waiting to be clicked. Unmounting means
 * coming back re-mounts the pane — and re-mounting must not cost a disk read
 * for a file that has not changed.
 *
 * So a load remembers the bytes alongside the stat they came from. A re-mount
 * paints the remembered text on the FIRST frame (no "Loading…" flash) and then
 * revalidates: one stat, and a read only if mtime or size actually moved. Media
 * kinds need none of this — they are `hw-file://` URLs the browser has already
 * cached.
 *
 * The cache is module-level and unbounded by design: an entry is one previewed
 * file's text, the panes that create entries are already capped by the 4 MB
 * read limit, and the set is bounded by how many files a human opens in a
 * session. It is cleared only by reload.
 */

export interface CachedFile {
  text: string
  mtimeMs: number
  size: number
}

const cache = new Map<string, CachedFile>()

export function getCachedFile(path: string): CachedFile | null {
  return cache.get(path) ?? null
}

export function putCachedFile(path: string, entry: CachedFile): void {
  cache.set(path, entry)
}

/** Test seam — the cache outlives any single pane, so tests must reset it. */
export function clearPreviewCache(): void {
  cache.clear()
}

/**
 * Does this pane have to hit the disk?
 *
 * Pure so the decision is testable without a filesystem: the whole point of the
 * cache is the "no" case, and a rule that quietly always said "yes" would look
 * identical on screen while paying the read every switch.
 */
export function needsRead(
  cached: CachedFile | null,
  stat: { mtimeMs: number; size: number } | null,
  forced: boolean,
): boolean {
  // A live-refresh bump means the poller SAW the file change — read it.
  if (forced) return true
  // Nothing remembered, or we could not stat (deleted, permissions, a path the
  // stat handler refuses): fall through to the read and let it report properly.
  if (!cached || !stat) return true
  return cached.mtimeMs !== stat.mtimeMs || cached.size !== stat.size
}

export interface LoadedText {
  text: string | null
  error: string | null
}

/**
 * Load a file's text for a preview pane, serving an unchanged file from cache.
 *
 * `version` is the live-refresh counter: every bump is proof the file changed
 * on disk, so it forces a read. Everything else — mount, re-mount after a tab
 * switch — revalidates and usually reads nothing.
 */
export function useCachedFileText(path: string, version: number): LoadedText {
  const cached = getCachedFile(path)
  // Seed from cache so a re-mount paints immediately instead of flashing
  // "Loading…" at a file we already have.
  const [state, setState] = useState<LoadedText>({ text: cached?.text ?? null, error: null })
  // Only a PATH change should blank the pane. A version bump is a live refresh:
  // overwrite in place when the new text lands so an updating file doesn't
  // flicker empty.
  const shownPath = useRef(path)
  if (shownPath.current !== path) {
    shownPath.current = path
    const next = getCachedFile(path)
    if ((state.text ?? null) !== (next?.text ?? null) || state.error !== null) {
      setState({ text: next?.text ?? null, error: null })
    }
  }

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const entry = getCachedFile(path)
      const stat = await window.workspace.previewStat(path).catch(() => null)
      if (cancelled) return
      if (!needsRead(entry, stat, version > 0)) {
        setState({ text: entry!.text, error: null })
        return
      }
      const r = await window.workspace
        .readTextFile(path)
        .catch((err: unknown) => ({
          ok: false as const,
          error: err instanceof Error ? err.message : String(err),
        }))
      if (cancelled) return
      if (r.ok) {
        if (stat) putCachedFile(path, { text: r.text, mtimeMs: stat.mtimeMs, size: stat.size })
        setState({ text: r.text, error: null })
      } else {
        setState({ text: null, error: r.error })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [path, version])

  return state
}
