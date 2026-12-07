/**
 * "What program is this process row": one place that knows what `comm` means on each platform.
 *
 * macOS `ps -o comm` is the executable's full path. Linux's is the kernel task name: no directory, cut to 15 characters
 * (TASK_COMM_LEN - 1), taken from the file name passed to exec (a symlink keeps its own name), and for a script with a
 * direct `#!` line the script's name, but for `#!/usr/bin/env node` the interpreter's (`node`). A process can also set it
 * (prctl), and a multi-call binary run under another argv[0] (Claude's bundled `ugrep`) keeps the binary's name.
 * Consumers that took `basename(comm)` or matched a path on `comm` read all of that wrongly.
 *
 * Only Linux has its own branch here. Any other platform gets `comm` back unchanged.
 */

import { posix } from 'path'

export interface ProgramRow { comm?: string | null; command?: string | null }

/** Linux's TASK_COMM_LEN is 16 including the NUL: a name of this many characters or more may have been cut. */
const COMM_MAX = 15
/** Runtimes whose scripts show as the runtime's own name (`env node x.js`). */
const RUNTIME = /^(?:node|nodejs|bun|deno|python[\d.]*|ruby|perl)$/
/** Shells run a script as `sh script`; the script's name is `comm` only for a direct `#!` line, never for `env`. */
const SHELL = /^(?:sh|bash|dash|zsh|fish)$/

/** Only the Linux branch reads a path, and a Linux path splits on `/` whatever host runs the code. */
const basename = (p: string): string => posix.basename(p)

/** `name` is what the kernel can have reported as `comm` for a file called `full`: the same, or its 15-character cut. */
function isCommOf(comm: string, full: string): boolean {
  return full === comm || (comm.length >= COMM_MAX && full.startsWith(comm))
}

/**
 * The executable's name, as far as `ps` can tell it: on Linux the 15-character cut is repaired from argv[0] when argv[0]
 * is the same file (and then carries its directory when it has one). Never a script, never an argument, and never an
 * argv[0] that disagrees with `comm`: this is what the Health and host panels may show.
 */
export function executableName(row: ProgramRow, platform: NodeJS.Platform = process.platform): string {
  const comm = (row.comm ?? '').trim()
  if (platform !== 'linux') return comm
  const first = firstWord(row)
  return first && isCommOf(comm, basename(first)) ? first : comm
}

/**
 * The program a row IS, for matching it against `claude`, `codex` and the like. On Linux:
 *  - a direct `#!` script (`python3 /usr/bin/foo`, `comm` foo) is the script;
 *  - a runtime script (`node /x/claude.js`, `comm` node) is the script, because `env` replaced the process;
 *  - a name cut to 15 characters is the argv[0] it was cut from;
 *  - argv[0] that disagrees with `comm` (a multi-call binary, a process title) is argv[0], the name the process answers to;
 *  - a kernel thread (`[kworker/0:1]`) or a zombie (`[claude] <defunct>`) has no argv, so `comm` stands.
 * The script is the first word after the runtime that is not a flag; a flag with its own value (`node -r x script.js`)
 * is read as that value, which only ever misses a match.
 */
export function programOf(row: ProgramRow, platform: NodeJS.Platform = process.platform): string {
  const comm = (row.comm ?? '').trim()
  if (platform !== 'linux') return comm
  const words = (row.command ?? '').trim().split(/\s+/)
  const first = words[0] ?? ''
  if (!first || first.startsWith('[')) return comm
  const base = basename(first)
  const isRuntime = RUNTIME.test(base)
  if (isRuntime || SHELL.test(base)) {
    const script = words.slice(1).find((w) => !w.startsWith('-'))
    if (script) {
      if (isCommOf(comm, basename(script))) return script
      if (isRuntime && isCommOf(comm, base)) return script
    }
  }
  return first
}

function firstWord(row: ProgramRow): string {
  const first = (row.command ?? '').trim().split(/\s+/)[0] ?? ''
  return first.startsWith('[') ? '' : first
}
