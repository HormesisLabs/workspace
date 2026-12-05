import { readdir } from 'fs/promises'
import { extname, join } from 'path'
import { VIEWER_OPEN_EXTS } from '../../shared/safe-paths'

/**
 * Non-recursive image listing for the Gallery view. Extracted from the IPC
 * handler so it's directly testable (real tmp dirs, no Electron dependency).
 *
 * Absolute-path only — matches the same contract as PREVIEW_STAT / the
 * hw-file:// protocol, so a caller can't ask for `../secrets` and get a
 * relative-resolve on main's cwd.
 *
 * The image-extension set is intersected with the shared VIEWER_OPEN_EXTS
 * allowlist so a future extension added to only one side can't drift.
 * Natural numeric collation (`{ numeric: true }`) so `img-2.png` sorts
 * before `img-10.png` — the default lexicographic sort here is a
 * well-known annoyance for anyone browsing screenshots.
 */

const IMAGE_EXTS: ReadonlySet<string> = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp',
  '.tiff', '.tif', '.heic', '.svg', '.ico',
])

export type GalleryListResult =
  | { ok: true; files: string[] }
  | { ok: false; error: string }

export async function listImagesInDir(dir: string): Promise<GalleryListResult> {
  // Absolute means POSIX `/…` OR a Windows drive `X:\…` / `X:/…` — anything
  // else is rejected (no cwd-based resolution of relatives). Mirrors the
  // guard in hw-file-protocol.ts so the two stay in lockstep across platforms.
  const isWindowsAbs = /^[A-Za-z]:[\\/]/.test(dir)
  if (!dir || (!dir.startsWith('/') && !isWindowsAbs)) {
    return { ok: false, error: 'absolute path required' }
  }
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    const files: string[] = []
    for (const e of entries) {
      if (!e.isFile()) continue
      const ext = extname(e.name).toLowerCase()
      if (!IMAGE_EXTS.has(ext) || !VIEWER_OPEN_EXTS.has(ext)) continue
      files.push(join(dir, e.name))
    }
    files.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
    return { ok: true, files }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}
