import { win32 } from 'path'

/** One program to start: `cwd` is passed to the OS, never spelled into a command line. */
export interface TerminalLaunch {
  file: string
  args: string[]
  cwd: string
  /** The arguments are already quoted for cmd.exe. */
  verbatim?: boolean
}

/**
 * "Open in Terminal" on Windows: Windows Terminal, else a console window of its own.
 *
 * - `wt` reads `;` as "next command", so a folder named `a;b` opened a tab in `a` and ran `b`. It must be escaped.
 * - The fallback was `cmd /K cd /d "<cwd>"` from a GUI process: no console window is made for it, and the quotes reached
 *   cmd backslash-escaped. `start` makes the window; the folder is its working directory.
 */
export function windowsTerminalLaunches(cwd: string, comspec = 'cmd.exe'): { primary: TerminalLaunch; fallback: TerminalLaunch } {
  return {
    primary: { file: 'wt.exe', args: ['-d', win32.normalize(cwd).replace(/;/g, '\\;')], cwd },
    fallback: { file: comspec, args: ['/d', '/c', 'start', '""', `"${comspec}"`, '/K'], cwd, verbatim: true },
  }
}
