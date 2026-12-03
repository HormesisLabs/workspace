import { existsSync } from 'fs'
import { win32 } from 'path'
import { pickGitBashPath } from '../git-bash-path'

/** The program and leading arguments a manifest's interpreter means on this machine. */
export interface InterpreterCommand {
  file: string
  args: string[]
}

let gitBashCache: string | null | undefined
/** Git for Windows' bash.exe, the same pick the panes hand Claude Code (git-bash-path.ts). Memoized. */
export function windowsGitBash(): string | null {
  if (gitBashCache === undefined) {
    gitBashCache = pickGitBashPath({
      pathVar: process.env.PATH ?? process.env.Path ?? '',
      override: process.env.CLAUDE_CODE_GIT_BASH_PATH,
      systemRoot: process.env.SystemRoot ?? process.env.windir,
      localAppData: process.env.LOCALAPPDATA,
      exists: existsSync,
    }).path
  }
  return gitBashCache
}

export interface InterpreterProbe {
  platform: NodeJS.Platform
  /** The PATH the script will run with. */
  pathVar: string
  exists: (path: string) => boolean
  gitBash: () => string | null
}

const here = (pathVar: string): InterpreterProbe => ({ platform: process.platform, pathVar, exists: existsSync, gitBash: windowsGitBash })

/**
 * How `sh` and `python3` (what a manifest's extension names, and what the approval card shows) are started.
 *
 * POSIX: by that name. Windows has neither name as a rule, so every `.sh` source failed with `spawn sh ENOENT`:
 *  - `sh` is Git Bash, the same one Claude's own shell uses. Never a bare `bash` off PATH: that is WSL's
 *    launcher there (git-bash-path.ts).
 *  - `python3` is a `python3.exe` on PATH, else the `py` launcher (`py -3`: a bare `python.exe` can be Python 2), else
 *    `python.exe`. The Microsoft Store alias in WindowsApps comes last: without the Store's Python it only opens the Store.
 * Null: nothing on this machine runs it.
 */
export function interpreterCommand(interpreter: string, pathVar: string, probe: InterpreterProbe = here(pathVar)): InterpreterCommand | null {
  if (probe.platform !== 'win32') return { file: interpreter, args: [] }
  if (interpreter === 'sh') {
    const bash = probe.gitBash()
    return bash ? { file: bash, args: [] } : null
  }
  if (interpreter === 'python3') {
    const dirs = probe.pathVar.split(';').filter((d) => win32.isAbsolute(d))
    const isAlias = (dir: string) => /\\microsoft\\windowsapps$/i.test(win32.normalize(dir).replace(/\\+$/, ''))
    const find = (name: string, from: string[]) => from.map((d) => win32.join(d, name)).find((p) => probe.exists(p))
    const real = dirs.filter((d) => !isAlias(d))
    const named = find('python3.exe', real)
    if (named) return { file: named, args: [] }
    const launcher = find('py.exe', real)
    if (launcher) return { file: launcher, args: ['-3'] }
    const python = find('python.exe', real) ?? find('python3.exe', dirs)
    return python ? { file: python, args: [] } : null
  }
  return { file: interpreter, args: [] }
}

/** Why `interpreterCommand` found nothing, for the run's error line. */
export const MISSING_INTERPRETER: Record<string, string> = {
  sh: 'Git for Windows (Git Bash) was not found',
  python3: 'Python 3 was not found (no py launcher and no python on PATH)',
}
