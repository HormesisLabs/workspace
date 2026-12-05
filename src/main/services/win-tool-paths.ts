import { execFile } from 'child_process'
import { existsSync } from 'fs'
import { win32 } from 'path'

/**
 * Absolute paths for the tools main spawns on a timer (perf plan A15). Given a bare name, libuv searches PATH for it
 * synchronously on the main thread before `spawn()` returns. Measured 11 Oct on Windows 11: 7–10 ms p50 and 50–55 ms
 * max per spawn for `git` / `powershell.exe`, against 1–2 ms with an absolute path, and worse under disk load.
 *
 * Resolved once: PowerShell from %SystemRoot% (one stat, on first ask), git from the first `.exe` hit of
 * `where.exe git` (started on first ask, so that ask and any made before it lands still use the bare name). A failure
 * leaves the bare name, which is today's behaviour, and is logged once. macOS/Linux always get the bare name.
 */

/** Pure: `where.exe` output → the first absolute `.exe`/`.com` hit, or null. Only those: `execFile` without a shell
 *  cannot run a `.cmd`/`.bat` shim, and libuv's own PATH search would not pick one either. */
export function pickWhereHit(stdout: string): string | null {
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim()
    if (line && win32.isAbsolute(line) && /\.(exe|com)$/i.test(line)) return line
  }
  return null
}

export interface ToolPathDeps {
  platform?: NodeJS.Platform
  /** %SystemRoot% (or %windir%); defaults to C:\Windows. */
  systemRoot?: string
  exists?: (path: string) => boolean
  /** Runs `where.exe <name>` and resolves its stdout; rejects when it finds nothing (exit 1) or cannot run. */
  where?: (name: string) => Promise<string>
  log?: (line: string) => void
}

export interface ToolPaths {
  /** Windows PowerShell 5.1. */
  powershell(): string
  git(): string
  /** Settles once git's lookup has (tests). Starts it if nothing asked yet. */
  ready(): Promise<void>
}

export function createToolPaths(deps: ToolPathDeps = {}): ToolPaths {
  const platform = deps.platform ?? process.platform
  const systemRoot = deps.systemRoot || process.env.SystemRoot || process.env.windir || 'C:\\Windows'
  const exists = deps.exists ?? existsSync
  const log = deps.log ?? ((line: string) => void import('./logger').then(({ getLogger }) => getLogger('tool-paths').warn(line)).catch(() => {}))
  const where = deps.where ?? ((name: string) => new Promise<string>((resolve, reject) => {
    execFile(win32.join(systemRoot, 'System32', 'where.exe'), [name], { timeout: 5_000, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))))
  }))
  let powershell: string | null = null
  let git = 'git'
  let gitLookup: Promise<void> | null = null
  const lookUpGit = (): Promise<void> => {
    gitLookup ??= where('git').then(
      (stdout) => {
        const hit = pickWhereHit(stdout)
        if (hit) git = hit
        else log(`git: where.exe found no .exe (${stdout.trim().split(/\r?\n/)[0] ?? ''}); spawning bare "git"`)
      },
      (err: unknown) => log(`git: where.exe failed (${(err instanceof Error ? err.message : String(err)).split('\n')[0].slice(0, 200)}); spawning bare "git"`),
    )
    return gitLookup
  }
  return {
    powershell() {
      if (platform !== 'win32') return 'powershell.exe'
      if (powershell === null) {
        const full = win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
        powershell = exists(full) ? full : 'powershell.exe'
        if (powershell !== full) log(`powershell: ${full} not found; spawning bare "powershell.exe"`)
      }
      return powershell
    },
    git() {
      if (platform === 'win32') void lookUpGit()
      return git
    },
    ready() {
      return platform === 'win32' ? lookUpGit() : Promise.resolve()
    },
  }
}

const shared = createToolPaths()

/** What to spawn for Windows PowerShell: its absolute path on win32. */
export function powershellExe(): string {
  return shared.powershell()
}

/** What to spawn for git: its absolute path on win32 once `where.exe` has answered, else `git`. */
export function gitExe(): string {
  return shared.git()
}
