import { win32 } from 'path'

/** What `pickGitBashPath` reads from the machine; injected so tests can fake a Windows PATH anywhere. */
export interface GitBashProbe {
  /** The PATH value, `;`-separated. */
  pathVar: string
  /** An inherited CLAUDE_CODE_GIT_BASH_PATH, if any. */
  override?: string
  /** %SystemRoot% (or %windir%); defaults to C:\Windows. */
  systemRoot?: string
  /** %LOCALAPPDATA%. */
  localAppData?: string
  exists: (path: string) => boolean
}

export interface GitBashPick {
  path: string | null
  /** WSL launchers that were found and refused, for the log. */
  skipped: string[]
}

const key = (p: string) => win32.normalize(p).replace(/\\+$/, '').toLowerCase()

/**
 * True for a `bash.exe` that is WSL's launcher rather than a real bash:
 * `%SystemRoot%\System32` (and its 32-bit views Sysnative / SysWOW64) or the
 * `WindowsApps` execution alias. Handing one to Claude Code as its Git Bash
 * breaks its Bash tool and every hook (`execvpe(/bin/bash) failed`).
 */
export function isWslLauncher(bashPath: string, systemRoot = 'C:\\Windows'): boolean {
  const dir = key(win32.dirname(bashPath))
  const root = key(systemRoot)
  if (['system32', 'sysnative', 'syswow64'].some((sub) => dir === `${root}\\${sub}`)) return true
  return dir.endsWith('\\microsoft\\windowsapps')
}

/**
 * Choose Git for Windows' `bash.exe` for CLAUDE_CODE_GIT_BASH_PATH. Order:
 * a valid inherited override, `<GitRoot>\bin\bash.exe` derived from each
 * `git.exe` on PATH, the common install roots, and only then a bare
 * `bash.exe` on PATH. That last group is a fallback kept apart on purpose:
 * `C:\Windows\System32` comes before Git in the default PATH, and its
 * `bash.exe` is WSL's launcher. WSL launchers are refused at every step.
 */
export function pickGitBashPath(probe: GitBashProbe): GitBashPick {
  const systemRoot = probe.systemRoot || 'C:\\Windows'
  const skipped: string[] = []
  const usable = (p: string) => {
    if (!probe.exists(p)) return false
    if (isWslLauncher(p, systemRoot)) {
      if (!skipped.some((s) => key(s) === key(p))) skipped.push(p)
      return false
    }
    return true
  }

  if (probe.override && usable(probe.override)) return { path: probe.override, skipped }

  const gitDerived: string[] = []
  const pathBash: string[] = []
  for (const dir of probe.pathVar.split(';')) {
    if (!dir) continue
    // git.exe usually sits at <GitRoot>\cmd, <GitRoot>\bin, or
    // <GitRoot>\mingw64\bin — derive the root and prefer <root>\bin\bash.exe.
    if (probe.exists(win32.join(dir, 'git.exe'))) {
      gitDerived.push(win32.join(win32.dirname(dir), 'bin', 'bash.exe'))
      gitDerived.push(win32.join(win32.dirname(win32.dirname(dir)), 'bin', 'bash.exe'))
    }
    pathBash.push(win32.join(dir, 'bash.exe'))
  }
  const commonRoots = ['C:\\Program Files\\Git', 'C:\\Program Files (x86)\\Git']
  if (probe.localAppData) commonRoots.push(win32.join(probe.localAppData, 'Programs', 'Git'))
  const common = commonRoots.map((root) => win32.join(root, 'bin', 'bash.exe'))

  for (const c of [...gitDerived, ...common, ...pathBash]) {
    if (usable(c)) return { path: c, skipped }
  }
  return { path: null, skipped }
}
