import { accessSync, constants as fsConstants, statSync } from 'fs'
import { homedir } from 'os'
import { dirname, join } from 'path'

/**
 * Where the official installers put a binary that the login PATH may not (yet) show. `~/.local/bin` is the native
 * Claude installer's default.
 *
 * 413: ONE list, read by both sides. The availability resolver (index.ts) answers "Found" from it when the PATH lookup
 * misses, and a pane's shell gets the same directory at the END of its PATH (pty-manager, `cleanChildEnv`), so a CLI the
 * wizard calls "Found" is one the pane's bare `claude` resolves. Nothing here writes a shell profile.
 */
const INSTALL_LOCATIONS: Record<string, string[]> = {
  antigravity: [join('.local', 'bin', 'agy')],
  claude: [join('.local', 'bin', 'claude')],
}

function runnable(path: string): boolean {
  try {
    accessSync(path, fsConstants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** The first known install location of `adapter` that holds an executable file, or null. */
export function installedAt(adapter: string): string | null {
  if (process.platform === 'win32') return null
  for (const rel of INSTALL_LOCATIONS[adapter] ?? []) {
    const p = join(homedir(), rel)
    if (runnable(p)) return p
  }
  return null
}

/**
 * The directories a pane's PATH needs so that its shell finds every CLI `installedAt` reports: for each CLI that sits at
 * a known install location and is NOT runnable from any directory of `PATH`, that location's directory. Empty when
 * every such CLI is already on `PATH` (the usual case: nothing is added and nothing changes), and on Windows.
 */
export function installDirsOffPath(PATH: string | undefined): string[] {
  if (process.platform === 'win32') return []
  const dirs = (PATH ?? '').split(':').filter(Boolean)
  const out: string[] = []
  for (const [adapter, locations] of Object.entries(INSTALL_LOCATIONS)) {
    const at = installedAt(adapter)
    if (!at) continue
    const binary = locations[0].split(/[\\/]/).pop()!
    if (dirs.some((d) => runnable(join(d, binary)))) continue
    const dir = dirname(at)
    if (!dirs.includes(dir) && !out.includes(dir)) out.push(dir)
  }
  return out
}
