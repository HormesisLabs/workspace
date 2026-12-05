import { readdir, stat, access } from 'fs/promises'
import { join } from 'path'
import { homedir } from 'os'
import { getLogger } from './logger'
import { basename } from '../../shared/paths'

/**
 * Best-effort scan of a root directory (default `~/Work`) for plausible
 * project folders. A "project" is heuristically any directory that has at
 * least one of: a `.git/`, a `CLAUDE.md`, a `package.json`, a `pyproject.toml`,
 * a `Cargo.toml`. Depth is capped at 3 to avoid wandering deep into
 * vendored trees. Common large directories (node_modules, dist, .venv,
 * .next, etc.) are skipped.
 *
 * Returns a flat array — caller decides which to import into the workspace.
 */

const logger = getLogger('project-scanner')

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.venv',
  'venv',
  '__pycache__',
  '.cache',
  'target',           // Rust build
  '.gradle',
  '.idea',
  '.vscode',
  '.DS_Store',
  'Pods',             // iOS
  '.terraform',
])

const MARKERS = ['.git', 'CLAUDE.md', 'package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod']

export interface ScannedProject {
  path: string
  name: string
  markers: string[]              // which marker files were present
  hasPlanFile: boolean           // PLAN.md present
  hasClaudeMd: boolean           // CLAUDE.md present
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await access(p)
    return true
  } catch {
    return false
  }
}

async function detectMarkers(dir: string): Promise<string[]> {
  const found: string[] = []
  for (const m of MARKERS) {
    if (await pathExists(join(dir, m))) found.push(m)
  }
  return found
}

async function scanRecursive(dir: string, depth: number, maxDepth: number, out: ScannedProject[]): Promise<void> {
  if (depth > maxDepth) return
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (err) {
    logger.debug(`readdir failed ${dir}: ${err}`)
    return
  }

  // Check whether THIS directory itself looks like a project. If it does,
  // record it and don't descend further — projects shouldn't nest.
  const markers = await detectMarkers(dir)
  if (markers.length > 0) {
    // basename() (shared/paths) handles both separators — `dir.split('/')` left
    // Windows backslash paths intact, so the "name" came out as the whole path.
    const name = basename(dir)
    out.push({
      path: dir,
      name,
      markers,
      hasPlanFile: await pathExists(join(dir, 'PLAN.md')),
      hasClaudeMd: markers.includes('CLAUDE.md'),
    })
    return
  }

  // Otherwise recurse into subdirectories.
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (SKIP_DIRS.has(entry.name)) continue
    if (entry.name.startsWith('.')) continue   // skip dotfiles like .cache, .config
    const child = join(dir, entry.name)
    try {
      const st = await stat(child)
      if (!st.isDirectory()) continue
    } catch {
      continue
    }
    await scanRecursive(child, depth + 1, maxDepth, out)
  }
}

function resolveTilde(p: string): string {
  if (p === '~' || p.startsWith('~/')) return p.replace(/^~/, homedir())
  return p
}

export interface ScanRootInfo {
  /** The resolved absolute path scanning uses (tilde + per-platform default applied). */
  root: string
  /** Whether that path exists on disk. Lets the UI tell "folder missing" apart
   *  from "folder exists but has no projects". */
  exists: boolean
}

/**
 * Resolve the effective scan root the same way `scanForProjects` does — explicit
 * opt → `settings.general.scanRoot` → platform default — and report whether it
 * exists. Exposed so the UI can show the real path it scanned and distinguish a
 * missing root from an empty one.
 */
export async function resolveScanRoot(opts: { root?: string } = {}): Promise<ScanRootInfo> {
  // Fall back through: explicit opt → user-set settings.general.scanRoot →
  // ~/Work. The settings lookup is best-effort; never block scan on it.
  let root = opts.root
  if (!root) {
    try {
      const { getSettings } = await import('./settings')
      const s = await getSettings()
      if (s.general.scanRoot) root = s.general.scanRoot
    } catch {
      // ignore — fall through to default
    }
  }
  // Platform-aware default. macOS / Linux devs typically use ~/Work or
  // ~/code; Windows devs typically use Documents\source or USERPROFILE\source.
  // Pick something sensible per-platform; the user can always override
  // in Settings.
  const defaultRoot = process.platform === 'win32'
    ? join(homedir(), 'source')
    : join(homedir(), 'Work')
  root = resolveTilde(root ?? defaultRoot)
  return { root, exists: await pathExists(root) }
}

/** SEC-3 (359, Astra row 2): how deep a scan may go, whoever asks and whatever key they hold. A missing, non-finite or
 *  negative depth is the default (NaN or Infinity used to mean no limit at all: `depth > NaN` is never true). */
export const SCAN_DEPTH = { default: 3, max: 6 } as const
export function scanDepth(asked: unknown): number {
  const n = typeof asked === 'number' && Number.isFinite(asked) && asked >= 0 ? Math.floor(asked) : SCAN_DEPTH.default
  return Math.min(n, SCAN_DEPTH.max)
}

export async function scanForProjects(
  opts: { root?: string; maxDepth?: number } = {},
): Promise<ScannedProject[]> {
  const { root, exists } = await resolveScanRoot(opts)
  const maxDepth = scanDepth(opts.maxDepth)
  if (!exists) {
    logger.info(`scan root ${root} doesn't exist; returning empty`)
    return []
  }
  const out: ScannedProject[] = []
  await scanRecursive(root, 0, maxDepth, out)
  // Sort by name for stable presentation.
  out.sort((a, b) => a.name.localeCompare(b.name))
  logger.info(`scanned ${root} → ${out.length} candidates`)
  return out
}
