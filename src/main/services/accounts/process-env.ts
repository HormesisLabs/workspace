import { readWinProcessTable, type WinProcess } from '../win-process-table'
import { readSharedProcessSnapshot } from '../process-snapshot'
import { programOf, type ProgramRow } from '../process-program'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { parseProcessEnv } from './discover'

const run = promisify(execFile)

export interface ClaudeProcessEnv {
  pid: number
  configDir: string | null
  paneId: string | null
}

function byPid(stdout: string): Map<number, string> {
  const out = new Map<number, string>()
  for (const raw of stdout.split('\n')) {
    const m = /^\s*(\d+) (.*)$/.exec(raw)
    if (m) out.set(Number(m[1]), m[2])
  }
  return out
}

/**
 * The ENVIRONMENT part of each process, and only `CLAUDE_CONFIG_DIR` and
 * `HORMESIS_PANE_ID` from it. `ps -E` prints argv first and the environment
 * after it, and argv can contain anything (an agent's brief may say
 * `CLAUDE_CONFIG_DIR=…`). So the plain command line (`ps` without `-E`) is
 * stripped from the front; a line where that prefix doesn't match exactly
 * yields nothing rather than a guess (accounts-discover R1).
 */
export function parseProcessEnvLines(envStdout: string, plainStdout: string): ClaudeProcessEnv[] {
  const plain = byPid(plainStdout)
  const out: ClaudeProcessEnv[] = []
  for (const [pid, withEnv] of byPid(envStdout)) {
    const argv = plain.get(pid)
    const env = argv !== undefined && withEnv.startsWith(argv) ? withEnv.slice(argv.length) : ''
    out.push({ pid, ...parseProcessEnv(env) })
  }
  return out
}

const PANE_ID_RE = /^[0-9a-f-]{36}$/i

/**
 * Linux: the two variables from the text of `/proc/<pid>/environ` (`NAME=value` entries separated by NUL). Unlike the
 * `ps -E` line this is exact: entries are delimited by NUL, so a value may hold spaces or `=`, and argv is not in it.
 * The first entry for a name wins, as getenv's does. The same checks as parseProcessEnv: a config dir must be absolute,
 * a pane id must be a UUID. Nothing else is retained.
 */
export function parseEnvironBlock(block: string): { configDir: string | null; paneId: string | null } {
  let dir: string | null = null
  let pane: string | null = null
  for (const entry of block.split('\0')) {
    if (dir === null && entry.startsWith('CLAUDE_CONFIG_DIR=')) dir = entry.slice('CLAUDE_CONFIG_DIR='.length)
    else if (pane === null && entry.startsWith('HORMESIS_PANE_ID=')) pane = entry.slice('HORMESIS_PANE_ID='.length)
  }
  return { configDir: dir && dir.startsWith('/') ? dir : null, paneId: pane && PANE_ID_RE.test(pane) ? pane : null }
}

/** The raw `/proc/<pid>/environ`. Rejects for another user's process (EACCES) or one that has exited (ENOENT). The
 *  caller supplies it (proc-environ.ts): this module opens no file (no-credential-access guard). */
export type EnvironReader = (pid: number) => Promise<Buffer | string>

/** A config dir a claude may run on, and the `CLAUDE_CONFIG_DIR` that selects it (null: the default, `~/.claude`). */
export interface ClaudeConfigDir {
  dir: string
  configDir: string | null
}

export interface WinClaudeEnvOptions {
  /** The account profiles' config dirs; a claude on any other dir is absent. */
  dirs: ClaudeConfigDir[]
  /** PTY (shell) pid → pane id, for the panes whose claude is wanted. */
  panePids: ReadonlyMap<number, string>
  /** The text of `<dir>/sessions/<pid>.json`, or null. The caller reads it: this module opens no file (no-credential-access guard). */
  readPidFile: (dir: string, pid: number) => string | null
}

/** FILETIME (100 ns since 1601-01-01) → epoch ms. */
const FILETIME_EPOCH_MS = 11644473600000n
/** Ancestors walked from a claude to its pane's shell (shell → claude, or shell → cmd → claude, plus nested runs). */
const MAX_PANE_DEPTH = 16

/**
 * Windows (perf plan C15): the same answer from the shared process table, because Windows has no `ps` (Git's MSYS one
 * rejects `-axo`, so the Unix path always came back empty) and another process's environment cannot be read without
 * its PEB. Instead:
 *   - the config dir is the one holding the claude's own pid file, `<dir>/sessions/<pid>.json`, believed only when its
 *     `procStart` (a FILETIME) is the table's creation time for that pid, as claude-discovery's readWindowsPidRecord
 *     does: Windows reuses pids quickly;
 *   - the pane is the one whose PTY shell is an ancestor. That is what `HORMESIS_PANE_ID` says too: a claude the
 *     pane's Bash tool started inherits it, and so it sits under the shell (account-truth's R2 handles that case).
 * A matching process outside the known panes has a null paneId. Unproven processes are omitted.
 */
export function claudeProcessEnvsFromTable(rows: WinProcess[], opts: WinClaudeEnvOptions): ClaudeProcessEnv[] {
  const byPid = new Map(rows.map((r) => [r.pid, r]))
  const paneOf = (row: WinProcess): string | null => {
    let cur: WinProcess | undefined = row
    for (let i = 0; cur && i < MAX_PANE_DEPTH; i++) {
      const pane = opts.panePids.get(cur.ppid)
      if (pane) return pane
      cur = cur.ppid ? byPid.get(cur.ppid) : undefined
    }
    return null
  }
  const out: ClaudeProcessEnv[] = []
  for (const row of rows) {
    // The Claude-in-Chrome native host is a claude.exe too, and holds no conversation.
    if (!/^claude(\.exe)?$/i.test(row.name) || /--chrome-native-host\b/.test(row.commandLine ?? '') || row.createdAt === null) continue
    const own = opts.dirs.find(({ dir }) => {
      const text = opts.readPidFile(dir, row.pid)
      if (!text) return false
      try {
        const rec = JSON.parse(text) as { pid?: unknown; procStart?: unknown }
        if (rec.pid !== row.pid || typeof rec.procStart !== 'string' || !/^\d{1,20}$/.test(rec.procStart)) return false
        return Math.abs(Number(BigInt(rec.procStart) / 10000n - FILETIME_EPOCH_MS) - row.createdAt!) <= 1
      } catch { return false }
    })
    if (own) out.push({ pid: row.pid, configDir: own.configDir, paneId: paneOf(row) })
  }
  return out
}

/** Running `claude` processes owned by this user, with the config dir each
 *  runs on. macOS shows another process's environment only to its owner; a
 *  process whose environment can't be read is simply absent. Two `ps` calls,
 *  no per-process spawning; nothing but the two variables is retained.
 *  Windows: `win` is required and the shared process table answers (no spawn; see claudeProcessEnvsFromTable); without
 *  it the answer is empty, never a `ps` that cannot run there.
 *  Linux: procps `ps` has no `-E`, so each claude's `/proc/<pid>/environ` is read through `readEnviron` (the caller's; without one the answer is empty); a
 *  pid that cannot be read (EACCES, or gone since the listing: ENOENT) is absent, as on macOS. */
export async function readClaudeProcessEnvs(exec: typeof run = run, win?: WinClaudeEnvOptions | null, platform: NodeJS.Platform = process.platform, readEnviron?: EnvironReader | null, readRows?: () => Promise<Array<ProgramRow & { pid: number }>>): Promise<ClaudeProcessEnv[]> {
  if (platform === 'win32') {
    if (!win) return []
    const table = await readWinProcessTable({ startedAfter: Date.now() }).catch(() => null)
    return table ? claudeProcessEnvsFromTable(table.rows, win) : []
  }
  let named: Array<{ pid: string; name: string }>
  try {
    if (readRows || exec === run) {
      const rows = await (readRows ?? (async () => (await readSharedProcessSnapshot()).rows))()
      named = rows.map((p) => ({ pid: String(p.pid), name: programOf(p, platform) }))
    } else {
      const text = (await exec('ps', ['-axo', 'pid=,comm='], { timeout: 5000, maxBuffer: 8 * 1024 * 1024 })).stdout
      named = text.split('\n').flatMap((l) => { const m = /^\s*(\d+)\s+(.*)$/.exec(l); return m ? [{ pid: m[1], name: m[2].trim() }] : [] })
    }
  } catch {
    return []
  }
  const pids = named.filter((p) => /(^|\/)claude$/.test(p.name)).map((p) => p.pid)
  if (!pids.length) return []
  if (platform === 'linux') {
    if (!readEnviron) return []
    const read = await Promise.all(pids.map(async (pid): Promise<ClaudeProcessEnv | null> => {
      try { return { pid: Number(pid), ...parseEnvironBlock((await readEnviron(Number(pid))).toString()) } } catch { return null }
    }))
    return read.filter((p): p is ClaudeProcessEnv => p !== null)
  }
  try {
    const list = pids.join(',')
    const [withEnv, plain] = await Promise.all([
      exec('ps', ['-wwE', '-o', 'pid=,command=', '-p', list], { timeout: 5000, maxBuffer: 32 * 1024 * 1024 }),
      exec('ps', ['-ww', '-o', 'pid=,command=', '-p', list], { timeout: 5000, maxBuffer: 8 * 1024 * 1024 }),
    ])
    return parseProcessEnvLines(withEnv.stdout, plain.stdout)
  } catch {
    return []
  }
}
