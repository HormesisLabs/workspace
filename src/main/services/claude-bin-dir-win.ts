import { existsSync, readdirSync } from 'fs'
import { win32 as pathWin32 } from 'path'

/**
 * Where Claude Code's `claude.exe` lives on Windows, so pty-manager can put its directory on a spawned shell's PATH
 * (`claudeCodeBinDir`). Pure apart from the injected file checks, and joined with `path.win32` explicitly, so the
 * Windows layouts are testable from any host (mcp-server-entry `nodeCandidatePaths` does the same).
 *
 * Install shapes, in the order they win:
 *  - Anthropic's native installer (549, #130): %USERPROFILE%\.local\bin\claude.exe, no <version> folder. It is the
 *    user's own signed-in CLI, so it wins over the desktop app's bundled copy below, which, run outside its package
 *    sandbox, cannot see its own login (pty-manager's "FALLBACK ONLY" note).
 *  - Plain CLI install:  %APPDATA%\Claude\claude-code\<version>\claude.exe
 *  - MSIX / Microsoft Store desktop app: it virtualizes its Roaming data, so a normal Win32 process (this app) only
 *    sees claude.exe at the de-virtualized %LOCALAPPDATA%\Packages\<Claude PFN>\LocalCache\Roaming\Claude\claude-code\
 *    <version>\claude.exe, NOT at %APPDATA%\Claude (which exists only inside the package sandbox).
 *  - Newer MSIX desktop app: its data sits outside the package, with one more folder under the version:
 *    %LOCALAPPDATA%\Claude-Data\<Claude PFN>\claude-code\<version>\<build>\claude.exe.
 *  - Any directory of PATH holding claude.exe (a `where claude` lookup), before giving up.
 */

export interface ClaudeBinDirDeps {
  env: Record<string, string | undefined>
  /** Electron's `app.getPath('appData')`, when the app is ready. */
  appData?: string | null
  exists?: (path: string) => boolean
  readdir?: (path: string) => Array<{ name: string; isDirectory(): boolean }>
}

export interface ClaudeBinDirResult {
  dir: string | null
  /** How many places were looked at: what the "not found" log line reports. */
  scanned: number
}

/** Compare dotted numeric versions ("2.1.181" vs "2.1.99"): positive when a > b. */
function compareVersionDesc(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0)
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pb[i] ?? 0) - (pa[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

const NOT_CLAUDE_CODE_DIR = /[/\\](?:WindowsApps|AnthropicClaude)(?:[/\\]|$)/i

export function findClaudeCodeBinDirWin(deps: ClaudeBinDirDeps): ClaudeBinDirResult {
  const { env } = deps
  const exists = deps.exists ?? existsSync
  const readdir = deps.readdir ?? ((p: string) => readdirSync(p, { withFileTypes: true }))
  const join = pathWin32.join

  // The native installer's fixed location: no version folder to pick from.
  const native = env.USERPROFILE ? join(env.USERPROFILE, '.local', 'bin') : null
  if (native && exists(join(native, 'claude.exe'))) return { dir: native, scanned: 1 }

  // Collect every "...\Claude\claude-code" root worth scanning, de-duped.
  const roots: string[] = []
  const seen = new Set<string>()
  const addRoot = (r: string) => {
    const k = r.toLowerCase()
    if (!seen.has(k)) {
      seen.add(k)
      roots.push(r)
    }
  }

  // Plain install under Roaming AppData.
  const roaming: string[] = []
  if (deps.appData) roaming.push(deps.appData)
  if (env.APPDATA) roaming.push(env.APPDATA)
  for (const base of roaming) addRoot(join(base, 'Claude', 'claude-code'))

  // Local AppData + MSIX package stores.
  const local: string[] = []
  if (env.LOCALAPPDATA) local.push(env.LOCALAPPDATA)
  if (env.USERPROFILE) local.push(join(env.USERPROFILE, 'AppData', 'Local'))
  for (const base of local) {
    addRoot(join(base, 'Claude', 'claude-code'))
    for (const [store, ...tail] of [
      ['Packages', 'LocalCache', 'Roaming', 'Claude', 'claude-code'],
      ['Claude-Data', 'claude-code'],
    ]) {
      try {
        for (const pkg of readdir(join(base, store))) {
          if (pkg.isDirectory() && /^claude/i.test(pkg.name)) addRoot(join(base, store, pkg.name, ...tail))
        }
      } catch {
        /* no such folder on this base */
      }
    }
  }

  /** The folders inside a version folder: the newer desktop app puts claude.exe one level further down. */
  const builds = (version: string): string[] => {
    try {
      return readdir(version).filter((b) => b.isDirectory()).map((b) => join(version, b.name))
    } catch {
      return []
    }
  }

  // Pick the newest <version>\claude.exe across all roots.
  let best: { dir: string; ver: string } | null = null
  for (const root of roots) {
    if (!exists(root)) continue
    let entries: Array<{ name: string; isDirectory(): boolean }>
    try {
      entries = readdir(root)
    } catch {
      continue
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue
      if (best && compareVersionDesc(e.name, best.ver) >= 0) continue
      const version = join(root, e.name)
      const dir = [version, ...builds(version)].find((d) => exists(join(d, 'claude.exe')))
      if (dir) best = { dir, ver: e.name }
    }
  }
  if (best) return { dir: best.dir, scanned: roots.length + 1 }

  // Last: claude.exe in a directory of PATH (Windows names the variable `Path`; any case is the same variable).
  // 549 r2: never a Store alias folder (WindowsApps: its claude.exe is an App Execution Alias, and the folder also
  // holds the python.exe/python3.exe stubs, which a prepend would put ahead of the user's real tools) nor the desktop
  // app's own folder (AnthropicClaude: that claude.exe is the desktop app).
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path')
  const pathDirs = (pathKey ? env[pathKey] ?? '' : '').split(';').filter(Boolean)
  const onPath = pathDirs.find((dir) => !NOT_CLAUDE_CODE_DIR.test(dir) && exists(join(dir, 'claude.exe')))
  return { dir: onPath ?? null, scanned: roots.length + 1 + pathDirs.length }
}
