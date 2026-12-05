import { readFile, stat } from 'fs/promises'
import { join, extname, posix } from 'path'
import { getLogger } from './logger'

/**
 * Detect a project's icon by scanning conventional locations. Returns
 * a data: URL the renderer can drop directly into <img src>. We cap
 * the file size at 256KB to keep DB rows reasonable; anything bigger
 * is silently skipped (user can manually pick later when we add that).
 *
 * Search order — first match wins:
 *   1. <project>/icon.png|jpg|svg|ico
 *   2. <project>/logo.png|jpg|svg
 *   3. <project>/public/favicon.ico|png|svg
 *   4. <project>/public/icon.png|svg
 *   5. <project>/static/favicon.ico|png|svg
 *   6. <project>/resources/icon.png|icns (Electron projects)
 *   7. <project>/assets/icon.png|svg
 *
 * `.icns` is skipped — browsers don't render it. `.svg` and rasters
 * become base64 data URLs with the right mime.
 */

const logger = getLogger('project-icon')
const MAX_BYTES = 256 * 1024

// Priority order matters — first match wins. Convention-driven:
//   Tier 1: explicit "icon" at well-known app-icon paths (assets/icon,
//           resources/icon — these are where you put the actual app
//           icon, not marketing material).
//   Tier 2: root-level icon.* / logo.* (small projects + web frontends).
//   Tier 3: explicit "logo" anywhere (often branding/marketing, not the
//           app icon, but better than nothing).
//   Tier 4: favicons (lowest fidelity — usually 32×32 or .ico).
const CANDIDATES: string[] = [
  // Tier 1 — canonical app-icon conventions
  'assets/icon.png', 'assets/icon.svg',
  'resources/icon.png', 'resources/icon.svg',
  'src/assets/icon.png', 'src/assets/icon.svg',

  // Tier 2 — root-level
  'icon.png', 'icon.svg', 'icon.jpg', 'icon.jpeg', 'icon.ico',
  'logo.png', 'logo.svg', 'logo.jpg', 'logo.jpeg',

  // Tier 3 — logo elsewhere
  'public/icon.png', 'public/icon.svg', 'public/logo.png', 'public/logo.svg',
  'static/icon.png', 'static/icon.svg',
  'assets/logo.png', 'assets/logo.svg',
  'resources/logo.png', 'resources/logo.svg',
  'src/assets/logo.png',

  // Tier 4 — favicons (last resort)
  'public/favicon.svg', 'public/favicon.png', 'public/favicon.ico',
  'static/favicon.svg', 'static/favicon.png', 'static/favicon.ico',
  'app/favicon.ico', 'app/favicon.png',
]

// Same priority order applied under common monorepo sub-roots. Without these,
// projects with a `frontend/` (or `web/`, `app/`, etc.) layout fall through
// to "no icon found" even when there's a perfectly good logo one level down.
// Generated rather than hand-listed so additions stay in sync with CANDIDATES.
const MONOREPO_SUBROOTS = ['frontend', 'web', 'app', 'client', 'ui', 'apps/web', 'packages/web', 'packages/frontend']
for (const sub of MONOREPO_SUBROOTS) {
  for (const path of [...CANDIDATES]) {
    CANDIDATES.push(`${sub}/${path}`)
  }
}

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
}

/**
 * Read a single image file and return it as a `data:` URL (or null if the
 * file is missing, too big, or not an allowed image type). Shared by the
 * conventional-path scanner AND the manual "Set icon…" picker, so both
 * encode identically and enforce the same size cap + extension allowlist.
 */
export async function iconDataUrlFromFile(absPath: string): Promise<string | null> {
  try {
    const st = await stat(absPath).catch(() => null)
    if (!st?.isFile()) return null
    if (st.size > MAX_BYTES) {
      logger.debug(`iconDataUrlFromFile: ${absPath} ${st.size} bytes exceeds cap`)
      return null
    }
    const mime = MIME[extname(absPath).toLowerCase()]
    if (!mime) return null
    const buf = await readFile(absPath)
    // SVG inlines as utf-8 (cleaner + smaller than base64); rasters base64.
    if (mime === 'image/svg+xml') {
      const encoded = encodeURIComponent(buf.toString('utf8'))
        .replace(/'/g, '%27')
        .replace(/"/g, '%22')
      return `data:${mime};utf8,${encoded}`
    }
    return `data:${mime};base64,${buf.toString('base64')}`
  } catch (err) {
    logger.debug(`iconDataUrlFromFile read failed for ${absPath}: ${err}`)
    return null
  }
}

/** The folder a candidate sits in (`apps/web/public/icon.png` → `apps/web/public`), '.' for the project root. */
const folderOf = (rel: string): string => posix.dirname(rel)

/**
 * Perf round 5: this used to be one `existsSync` on the main thread per candidate, 333 for a project with no icon
 * (8,704 calls in the first minute of a stage-4 run, ~155 ms). Now every probe is an async stat on libuv's pool, and
 * only for candidates whose folder exists (one stat per distinct folder first). The order, first match wins, is
 * unchanged.
 */
export async function detectProjectIcon(projectPath: string): Promise<string | null> {
  const folders = [...new Set(CANDIDATES.map(folderOf))]
  const present = new Set<string>()
  await Promise.all(folders.map(async (f) => {
    const st = await stat(join(projectPath, f)).catch(() => null)
    if (st?.isDirectory()) present.add(f)
  }))
  for (const rel of CANDIDATES) {
    if (!present.has(folderOf(rel))) continue
    const dataUrl = await iconDataUrlFromFile(join(projectPath, rel))
    if (dataUrl) return dataUrl
  }
  return null
}
