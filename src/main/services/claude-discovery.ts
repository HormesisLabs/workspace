import { restoreSessionInRootSync } from './transcript-archive/core'
import { cloneFileSync } from './clone-file'
import { readSharedProcessSnapshot, type SnapshotRow } from './process-snapshot'
import { programOf } from './process-program'
import { readWin32Processes, win32AgentComm } from './win-process-table'
import { readdir, stat, lstat, open } from 'fs/promises'
import { claudeFolderMayBeInScope, historyIsScoped, inHistoryScope } from './history-scope'
import {
  createReadStream,
  existsSync,
  readdirSync,
  mkdirSync,
  readFileSync,
  statSync,
  openSync,
  readSync,
  closeSync,
} from 'fs'
import { createGunzip } from 'zlib'
import { StringDecoder } from 'string_decoder'
import { dirname, join } from 'path'
import { homedir } from 'os'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { accountStore } from './accounts/profiles'
import { stableTitleKey } from '../../shared/title-key'
import { mapBounded } from '../../shared/map-bounded'

// execFile (not exec) — no shell, no injection surface. Inputs to our calls
// are constants and a numeric PID, but using execFile keeps that guarantee
// explicit and matches the codebase's security guidance.
const run = promisify(execFile)

/** Ceiling on any lsof probe. The 15s sweep fires one per pane, so a probe that
 *  outlives its own interval doesn't just run late — it accumulates, and the
 *  next sweep starts a fresh set on top of it. Killing a slow probe costs one
 *  detection attempt (the sweep retries in 15s); letting it run cost 526
 *  concurrent lsof processes. A healthy probe is 30ms. */
const LSOF_LIMITS = { timeout: 5_000 }
/** 508: lsof probes in flight at once when listing every claude process. */
const LSOF_FANOUT = 4

export interface ClaudeSession {
  sessionId: string
  cwd: string
  createdAt: string          // ISO timestamp from file birthtime (creation), mtime fallback
  lastActiveAt: string       // ISO timestamp from file mtime
  preview: string            // first user message or summary, truncated
  messageCount: number       // approximate; based on jsonl line count
  filePath: string
  archived?: boolean
  size?: number // logical transcript bytes
}

export interface ActiveClaudeProcess {
  pid: number
  cwd: string | null         // best-effort; null if we can't resolve it
  ppid: number | null
  command: string            // command line as reported by ps
  sessionId?: string | null  // the .jsonl currently held open by this process
}

const PROJECTS_DIR = join(homedir(), '.claude', 'projects')

/** Every account profile's transcript root, default first (S4). */
function projectsRoots(): string[] {
  try {
    const roots = accountStore().claudeProjectsRoots()
    return roots.length ? roots : [PROJECTS_DIR]
  } catch {
    return [PROJECTS_DIR]
  }
}

// ── Session discovery ────────────────────────────────────────────────────

export async function listClaudeSessions(opts?: { limit?: number }): Promise<ClaudeSession[]> {
  const limit = opts?.limit ?? 200
  const t0 = Date.now()
  // One entry per project folder across every account profile's root (S4).
  const projectDirs: Array<{ root: string; dir: string }> = []
  for (const root of projectsRoots()) {
    try {
      // F4c: a secondary instance only looks in folders that can hold its own projects' conversations.
      for (const dir of await readdir(root)) if (claudeFolderMayBeInScope(dir)) projectDirs.push({ root, dir })
    } catch (err) {
      if (root === PROJECTS_DIR) console.error('[claude-discovery] readdir(PROJECTS_DIR) failed:', err)
    }
  }
  if (projectDirs.length === 0) return []
  console.log(`[claude-discovery] scanning ${projectDirs.length} project dirs`)

  // ── Pass 1: cheap discovery — readdir every project dir, then stat
  // every .jsonl file with bounded concurrency. Doing 2,000+ stats in a
  // single Promise.all overruns macOS's per-process fd limit and most
  // calls return EMFILE — that was why we previously found only 19 of
  // 2,278 files.
  type DiscoveryEntry = { sessionId: string; filePath: string; dir: string; mtime: Date; birthtime: Date; size: number }
  const all: DiscoveryEntry[] = []
  const pendingStats: Array<{ filePath: string; dir: string; file: string }> = []

  let totalJsonl = 0
  let totalEmpty = 0
  let totalStatErr = 0
  let totalReaddirErr = 0

  // First, just enumerate filenames (cheap, only 22 dirs).
  await Promise.all(
    projectDirs.map(async ({ root, dir }) => {
      const dirPath = join(root, dir)
      let files: string[]
      try {
        files = await readdir(dirPath)
      } catch (err) {
        totalReaddirErr++
        console.warn(`[claude-discovery] readdir failed for ${dirPath}:`, err)
        return
      }
      for (const file of files) {
        if (!/\.jsonl(?:\.gz)?$/.test(file)) continue
        totalJsonl++
        pendingStats.push({ filePath: join(dirPath, file), dir, file })
      }
    }),
  )

  // Now stat with bounded concurrency. 32 parallel fd is safe everywhere.
  const STAT_CONCURRENCY = 32
  let cursor = 0
  await Promise.all(
    Array.from({ length: STAT_CONCURRENCY }, async () => {
      while (true) {
        const i = cursor++
        if (i >= pendingStats.length) return
        const { filePath, dir, file } = pendingStats[i]
        try {
          const st = await stat(filePath)
          if (st.size === 0) {
            totalEmpty++
            continue
          }
          // birthtime is unreliable on some filesystems (reported as epoch 0 or
          // after mtime). Fall back to mtime when it looks bogus so the
          // "created" grouping never lands a session in 1970 or in the future.
          const birthMs = st.birthtime.getTime()
          const birthtime =
            birthMs > 0 && birthMs <= st.mtime.getTime() ? st.birthtime : st.mtime
          all.push({
            sessionId: file.replace(/\.jsonl(?:\.gz)?$/, ''),
            filePath,
            dir,
            mtime: st.mtime,
            birthtime,
            size: await logicalTranscriptSize(filePath, st.size),
          })
        } catch (err) {
          totalStatErr++
          if (totalStatErr < 3) console.warn(`[claude-discovery] stat failed for ${filePath}:`, err)
        }
      }
    }),
  )
  console.log(
    `[claude-discovery] pass1: ${totalJsonl} jsonl files, ${all.length} non-empty, ${totalEmpty} empty, ${totalStatErr} stat err, ${totalReaddirErr} readdir err`,
  )

  const tDiscovered = Date.now()
  console.log(`[claude-discovery] discovered ${all.length} sessions in ${tDiscovered - t0}ms`)

  // ── Pass 2: take top N by mtime, then summarize only those. A conversation
  // copied to another account (a move) is listed once: its newest copy.
  all.sort((a, b) => b.mtime.getTime() - a.mtime.getTime())
  const seen = new Set<string>()
  const top = all.filter((e) => !seen.has(e.sessionId) && !!seen.add(e.sessionId)).slice(0, limit)

  // Summarize with bounded concurrency to avoid overwhelming the fs.
  const sessions: ClaudeSession[] = []
  // The cwd each transcript records itself: the folder name decodes lossily, so it never proves scope (F4c).
  const fileCwd = new Map<string, string>()
  const CONCURRENCY = 16
  let summarizeCursor = 0
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (true) {
        const i = summarizeCursor++
        if (i >= top.length) return
        const entry = top[i]
        try {
          const { cwd, preview, messageCount } = await summarizeJsonl(entry.filePath)
          if (cwd) fileCwd.set(entry.sessionId, cwd)
          sessions[i] = {
            sessionId: entry.sessionId,
            cwd: cwd ?? decodeFolderToCwd(entry.dir),
            createdAt: entry.birthtime.toISOString(),
            lastActiveAt: entry.mtime.toISOString(),
            preview,
            messageCount,
            filePath: entry.filePath,
            archived: entry.filePath.endsWith('.gz'),
            size: entry.size,
          }
        } catch (err) {
          console.warn(`[claude-discovery] summarizeJsonl failed for ${entry.filePath}:`, err)
          // Still include the session with a stub preview so the user can resume it
          sessions[i] = {
            sessionId: entry.sessionId,
            cwd: decodeFolderToCwd(entry.dir),
            createdAt: entry.birthtime.toISOString(),
            lastActiveAt: entry.mtime.toISOString(),
            preview: '(scan failed)',
            messageCount: 0,
            filePath: entry.filePath,
            archived: entry.filePath.endsWith('.gz'),
            size: entry.size,
          }
        }
      }
    }),
  )

  console.log(
    `[claude-discovery] summarized ${sessions.length} sessions in ${Date.now() - tDiscovered}ms (total ${Date.now() - t0}ms)`,
  )
  return sessions.filter(Boolean).filter((s) => !historyIsScoped() || inHistoryScope(fileCwd.get(s.sessionId)))
}

/** Best-effort decoder: `-Users-me-Work-X` → `/Users/me/Work/X`. */
function decodeFolderToCwd(folder: string): string {
  return folder.replace(/^-/, '/').replace(/-/g, '/')
}

/**
 * Stream the first ~20 lines of a session jsonl to extract:
 *   - cwd (always present on every entry)
 *   - the first user-authored message text, for a preview
 *   - an approximate message count (line count is the cheap proxy)
 */
// Read the head of a session jsonl as a single bounded chunk. Streams can
// hang on unusual files (locked, networked, or stalled by another writer);
// a direct read of N bytes returns or errors deterministically.
const HEAD_BYTES = 64 * 1024
const MAX_SCAN_LINES = 50

/** Stop inflation at the output budget, including when a tiny gzip expands enormously. */
async function readTranscriptHead(path: string, limit: number): Promise<Buffer> {
  if (!path.endsWith('.gz')) {
    const handle = await open(path, 'r')
    try {
      const buf = Buffer.alloc(limit)
      const { bytesRead } = await handle.read(buf, 0, limit, 0)
      return buf.subarray(0, bytesRead)
    } finally { await handle.close() }
  }
  const source = createReadStream(path, { highWaterMark: 16 * 1024 })
  const unzip = createGunzip({ chunkSize: 16 * 1024 })
  source.on('error', err => unzip.destroy(err))
  source.pipe(unzip)
  const chunks: Buffer[] = []
  let bytes = 0
  try {
    for await (const chunk of unzip) {
      const part = (chunk as Buffer).subarray(0, limit - bytes)
      chunks.push(part); bytes += part.length
      if (bytes >= limit) break
    }
    return Buffer.concat(chunks, bytes)
  } finally { source.destroy(); unzip.destroy() }
}

async function logicalTranscriptSize(path: string, fallback: number): Promise<number> {
  if (!path.endsWith('.gz')) return fallback
  try {
    const meta = JSON.parse((await readTranscriptHead(`${path}.hw.json`, HEAD_BYTES)).toString('utf8'))
    if (Number.isSafeInteger(meta.bytes) && meta.bytes >= 0) return meta.bytes
  } catch { /* missing or invalid metadata must not hide the conversation */ }
  return fallback
}

async function summarizeJsonl(filePath: string): Promise<{
  cwd: string | null
  preview: string
  messageCount: number
}> {
  let cwd: string | null = null
  let preview = ''
  let linesSeen = 0

  try {
    const text = (await readTranscriptHead(filePath, HEAD_BYTES)).toString('utf8')
    if (!text) return { cwd: null, preview: '(empty)', messageCount: 0 }
    for (const line of text.split('\n')) {
      if (linesSeen >= MAX_SCAN_LINES) break
      linesSeen++
      if (!line) continue
      try {
        const obj = JSON.parse(line) as Record<string, unknown>
        if (!cwd && typeof obj.cwd === 'string') cwd = obj.cwd
        if (!preview) {
          const candidate = extractUserPreview(obj)
          if (candidate) preview = candidate
        }
      } catch {
        // The last line in our slice may be truncated — ignore parse errors.
      }
    }
  } catch {
    // ignore — return whatever we got
  }

  return {
    cwd,
    preview: preview || '(no preview)',
    messageCount: linesSeen,
  }
}

/**
 * Pull a user-readable first message out of a Claude Code session jsonl entry.
 * The schema has shifted across CLI versions, so try a few shapes.
 */
function extractUserPreview(obj: Record<string, unknown>): string | null {
  const type = obj.type as string | undefined
  if (type !== 'user' && type !== 'human' && type !== 'message') return null

  const msg = (obj.message ?? obj) as Record<string, unknown>
  const content = msg.content as unknown

  if (typeof content === 'string') return clean(content)

  if (Array.isArray(content)) {
    for (const part of content) {
      if (typeof part === 'string') return clean(part)
      if (part && typeof part === 'object') {
        const text = (part as Record<string, unknown>).text
        if (typeof text === 'string') return clean(text)
      }
    }
  }

  const text = obj.text
  if (typeof text === 'string') return clean(text)

  return null
}

function clean(s: string): string {
  const trimmed = s.trim().replace(/\s+/g, ' ')
  return trimmed.length > 140 ? trimmed.slice(0, 137) + '…' : trimmed
}

// ── Active process detection ─────────────────────────────────────────────

/**
 * Find currently-running `claude` processes via `ps`, then `lsof` each one
 * to resolve its working directory. macOS doesn't expose cwd via ps, hence
 * the second call. Best-effort — failures degrade to a process entry with
 * cwd=null rather than an error.
 */
export async function listActiveClaudeProcesses(): Promise<ActiveClaudeProcess[]> {
  let psOut: string
  try {
    const { rows } = await readSharedProcessSnapshot()
    psOut = rows.map(p => `${p.pid} ${p.ppid} ${p.command}`).join('\n')
  } catch {
    return []
  }

  const matches: Array<{ pid: number; ppid: number; command: string }> = []
  for (const raw of psOut.split('\n')) {
    const line = raw.trimStart()
    if (!line) continue
    const m = line.match(/^(\d+)\s+(\d+)\s+(.+)$/)
    if (!m) continue
    const [, pidStr, ppidStr, cmd] = m
    // Match the claude binary or "node ... claude-code", and exclude noise
    if (!/(^|\/)claude(?:\s|$)/.test(cmd) && !/claude-code(?:\/|\s)/.test(cmd)) continue
    if (/\bgrep\b/.test(cmd)) continue
    if (/electron/i.test(cmd)) continue
    matches.push({ pid: Number(pidStr), ppid: Number(ppidStr), command: cmd })
  }

  // Fan out lsof per process in parallel — serial spawn was the cause
  // of the agents-pill freeze when many claude processes were running
  // (each lsof costs ~100-500ms on Sequoia; 14 processes × 2 lsofs sync
  // = ~10-14s before any data came back). 508: but not all at once — each
  // spawn is synchronous work on main (~3.7 ms at this size), so 29 claudes
  // fired together held main 214 ms. Four in flight, as agent-adapters does.
  const results = await mapBounded(
    matches, LSOF_FANOUT,
    async (m): Promise<ActiveClaudeProcess> => {
      let cwd: string | null = null
      try {
        // -n -P for the same reason as resolveSessionIdForPid: never let lsof
        // touch the network. This call is already fd-filtered to cwd so it was
        // fast, but the flags cost nothing and remove the failure mode.
        const args = ['-n', '-P', '-a', '-p', String(m.pid), '-d', 'cwd', '-F', 'n']
        const { stdout } = await run('lsof', args, LSOF_LIMITS)
        const nLine = stdout.split('\n').find((l) => l.startsWith('n'))
        if (nLine) cwd = nLine.slice(1).trim() || null
      } catch {
        // lsof can fail for processes owned by other users or with restricted perms
      }
      // Allow the mtime fallback here — listActiveProcesses is meant to
      // surface any reasonable guess for the UI, and the per-PID tab-store
      // detection (which uses the no-fallback default) is what protects the
      // persisted leaf state.
      const sessionId = await resolveSessionIdForPid(m.pid, cwd, { allowMtimeFallback: true })
      return { pid: m.pid, ppid: m.ppid, cwd, command: m.command, sessionId }
    },
  )
  return results
}

/**
 * Identify which Claude Code conversation a running process is currently in.
 *
 * Primary strategy: `lsof -p PID` and look for an open file under
 * `~/.claude/projects/.../<uuid>.jsonl`. Claude keeps the active session
 * file open while running, so it appears in the process's fd table.
 *
 * Optional fallback: pick the most-recently-modified .jsonl in the cwd's
 * project folder. Useful for cross-user / sandbox cases where lsof can't
 * see the open file. DANGEROUS when multiple Claudes are racing in the
 * same cwd — the "most recent" branch will alias every concurrent pane
 * to whichever .jsonl was written-to last. Off by default for per-PID
 * lookups; the listActiveProcesses sweep opts in because that context
 * already trusts the cwd→single-claude assumption.
 */
export async function resolveSessionIdForPid(
  pid: number,
  cwd: string | null,
  opts: { allowMtimeFallback?: boolean } = {},
): Promise<string | null> {
  // 201: claude records its own conversation in `<config>/sessions/<pid>.json`. It does NOT keep the .jsonl open
  // (measured 25 Sep: 0 open .jsonl fds on both live HormesisLabs claudes), so the lsof read below finds nothing
  // for a claude someone started by hand, and a shell pane running one was never promoted.
  const own = readClaudePidSession(pid)
  if (own) return own
  // 549: Windows has no lsof; there the pid file above (or the mtime fallback below) is the answer.
  if (process.platform !== 'win32') {
    try {
      // -n -P are not cosmetic. Without them lsof reverse-DNSes every socket peer
      // and looks up every port name; a claude process holds ~100 open
      // connections, so an unfiltered probe MEASURED 30.06s against 0.03s with
      // the flags — 1000x. The 15s sweep fires one per pane, so those 30s probes
      // outlived their own interval and stacked: 526 concurrent lsof processes
      // were running when this was found. We only parse REG file paths, which
      // these flags don't affect.
      const { stdout } = await run('lsof', ['-n', '-P', '-p', String(pid)], LSOF_LIMITS)
      const own = pickOwnSessionFromLsof(stdout, cwd)
      if (own) return own
    } catch {
      // fall through
    }
  }

  if (!opts.allowMtimeFallback) return null

  // Fallback — most recent .jsonl in the project folder for this cwd.
  if (cwd) {
    let best: { id: string; mtime: number } | null = null
    for (const root of projectsRoots()) {
      try {
        const folder = join(root, encodeCwdToFolder(cwd))
        const files = await readdir(folder)
        for (const f of files) {
          if (!f.endsWith('.jsonl')) continue
          const st = await stat(join(folder, f))
          if (!best || st.mtimeMs > best.mtime) {
            best = { id: f.slice(0, -'.jsonl'.length), mtime: st.mtimeMs }
          }
        }
      } catch {
        // ignore
      }
    }
    if (best) return best.id
  }
  return null
}

/** The conversation a live claude process names in its own pid file (`<config>/sessions/<pid>.json`, one per
 *  account profile's config dir — the parent of its `projects` root). Null when no profile has a file for this pid,
 *  or the file names another pid. Exported for tests. */
export function readClaudePidSession(pid: number, roots: string[] = projectsRoots()): string | null {
  for (const root of roots) {
    try {
      const record = JSON.parse(readFileSync(join(dirname(root), 'sessions', `${pid}.json`), 'utf8')) as { pid?: unknown; sessionId?: unknown }
      if (record.pid === pid && typeof record.sessionId === 'string' && /^[0-9a-f-]{36}$/i.test(record.sessionId)) return record.sessionId
    } catch {
      // not under this profile
    }
  }
  return null
}

/**
 * Wall-clock mtime (ms) of a session's `.jsonl`, i.e. when its conversation
 * was last written to — the best "last activity" signal for a Claude process
 * HW doesn't own the PTY of. Returns null if the file can't be found/stat'd.
 */
export async function sessionFileMtimeMs(
  sessionId: string | null | undefined,
  cwd: string | null | undefined,
): Promise<number | null> {
  if (!sessionId || !cwd) return null
  let newest: number | null = null
  for (const root of projectsRoots()) {
    for (const suffix of ['.jsonl', '.jsonl.gz']) {
      try {
        const st = await stat(join(root, encodeCwdToFolder(cwd), `${sessionId}${suffix}`))
        if (newest === null || st.mtimeMs > newest) newest = st.mtimeMs
      } catch {
        // not under this account
      }
    }
  }
  return newest
}

/**
 * Find a descendant `claude` process whose ancestor chain includes the given
 * shell PID. We scan `ps -axo pid,ppid,comm` once, build a parent→children
 * map, then walk down from the shell looking for any descendant whose comm
 * contains "claude". Returns null if no such descendant exists (yet — the
 * caller is expected to retry after a delay if the claude is still booting).
 *
 * Used by the post-spawn Claude session detector: a Claude pane is a shell
 * PTY with `claude` typed into it, so the claude process is a child (or
 * occasionally grandchild) of the shell. We need its PID to resolve which
 * conversation .jsonl it's writing to.
 */
export async function findClaudeDescendantPid(shellPid: number): Promise<number | null> {
  return findAgentDescendantPid(shellPid, 'claude')
}

/**
 * Same descendant walk, parameterized by agent binary name — the queue-input
 * readiness gate needs "is a codex alive under this PTY" answered the same way
 * as claude (a codex pane is a shell with `codex` typed into it).
 */
export async function findAgentDescendantPid(
  shellPid: number,
  agent: 'claude' | 'codex' | 'antigravity',
): Promise<number | null> {
  try {
    const { childrenMap, commMap } = process.platform === 'win32' ? await win32DescendantTree() : await processTreeSnapshot()
    const stack: number[] = [shellPid]
    const seen = new Set<number>()
    while (stack.length) {
      const p = stack.pop()!
      if (seen.has(p)) continue
      seen.add(p)
      for (const k of childrenMap.get(p) ?? []) {
        if (AGENT_COMM[agent].test(commMap.get(k) ?? '')) return k
        stack.push(k)
      }
    }
    return null
  } catch {
    return null
  }
}

export interface ProcessTreeSnapshot {
  childrenMap: Map<number, number[]>
  commMap: Map<number, string>
  /** pid → its process group id. */
  pgidMap: Map<number, number>
  /** pid → the FOREGROUND process-group id of its controlling tty (ps tpgid;
   *  0 / -1 when the process has no tty). Every process on the same tty
   *  reports the same value, so the pane's shell pid is enough to read it. */
  tpgidMap: Map<number, number>
  /** Wall-clock ms the `ps` behind this snapshot was launched: the table is at
   *  least this new. Callers comparing against a later event need it, because
   *  the snapshot is shared and may predate their own call. */
  takenAt?: number
}

/**
 * 549 (#99): the descendant walk's tree on Windows, where `ps` does not exist and processTreeSnapshot always throws,
 * so no pane ever learned (or refreshed) its conversation and restore had nothing to resume. Built from the CIM table
 * (win-process-table.ts), with each process named as the ps walk names it (`claude`, `codex`, else the image name).
 * The walk only: Windows has no process groups or controlling tty, so the foreground, residency and shell-agent
 * checks keep reading processTreeSnapshot and keep failing closed there (no answer, never "no agent").
 * Memoized for the same beat as the ps snapshot: a fleet's detection probes share one PowerShell query.
 */
let winTreeAt = 0
let winTreePromise: Promise<Pick<ProcessTreeSnapshot, 'childrenMap' | 'commMap'>> | null = null
function win32DescendantTree(): Promise<Pick<ProcessTreeSnapshot, 'childrenMap' | 'commMap'>> {
  if (winTreePromise && Date.now() - winTreeAt < PS_SNAPSHOT_TTL_MS) return winTreePromise
  winTreeAt = Date.now()
  const pending = readWin32Processes({ startedAfter: Date.now() }).then((rows) => {
    const childrenMap = new Map<number, number[]>()
    const commMap = new Map<number, string>()
    for (const row of rows) {
      commMap.set(row.pid, win32AgentComm(row))
      const kids = childrenMap.get(row.ppid) ?? []
      kids.push(row.pid)
      childrenMap.set(row.ppid, kids)
    }
    return { childrenMap, commMap }
  })
  winTreePromise = pending
  pending.catch(() => { if (winTreePromise === pending) winTreePromise = null })
  return pending
}

/** `comm` from ps is the last path component of argv[0]; match on a word
 *  boundary so a parent named e.g. claude-host is never mistaken for the
 *  agent. One table, shared by the descendant walk and the foreground check. */
const AGENT_COMM: Record<'claude' | 'codex' | 'antigravity', RegExp> = {
  claude: /(^|\/)claude(\s|$)/,
  antigravity: /(^|\/)agy(\s|$)/,
  codex: /(^|\/)codex(\s|$)/,
}

// One `ps -axo` walk feeds every caller for a beat. The queue-input readiness
// gate polls liveness per parked pane, so a large fleet (dozens of agent
// panes) multiplied this cheap check into a constant ps storm — dozens of
// full process-table scans per second. The table changes on process
// birth/death, not per query; a sub-second-old snapshot answers "is claude
// alive under this shell" as truthfully as a fresh one. The PROMISE is memoed
// (not the result) so concurrent callers inside the window share one in-flight
// ps instead of each launching their own.
const PS_SNAPSHOT_TTL_MS = 750
let psSnapshotAt = 0
let psSnapshotPending = false
let psSnapshotPromise: Promise<ProcessTreeSnapshot> | null = null

/** The process tree the foreground, residency and descendant checks read, from snapshot rows. `commMap` names each
 *  process by what it is (processProgram), which on Linux is not `comm` itself: see process-program.ts. */
export function processTreeFromRows(rows: SnapshotRow[], takenAt: number, platform: NodeJS.Platform = process.platform): ProcessTreeSnapshot {
  const stdout = 'PID PPID PGID TPGID COMM\n' + rows.map(p => `${p.pid} ${p.ppid} ${p.pgid} ${p.tpgid} ${programOf(p, platform)}`).join('\n')
  const childrenMap = new Map<number, number[]>()
  const commMap = new Map<number, string>()
  const pgidMap = new Map<number, number>()
  const tpgidMap = new Map<number, number>()
  for (const raw of stdout.split('\n').slice(1)) {
    const m = raw.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(.+)$/)
    if (!m) {
      if (raw.trim()) throw new Error('Incomplete process table: malformed row')
      continue
    }
    const pid = Number(m[1])
    const ppid = Number(m[2])
    pgidMap.set(pid, Number(m[3]))
    tpgidMap.set(pid, Number(m[4]))
    commMap.set(pid, m[5])
    const arr = childrenMap.get(ppid) ?? []
    arr.push(pid)
    childrenMap.set(ppid, arr)
  }
  return { childrenMap, commMap, pgidMap, tpgidMap, takenAt }
}

function processTreeSnapshot(): Promise<ProcessTreeSnapshot> {
  const now = Date.now()
  if (psSnapshotPromise && (psSnapshotPending || now - psSnapshotAt < PS_SNAPSHOT_TTL_MS)) return psSnapshotPromise
  psSnapshotPending = true
  psSnapshotAt = now
  psSnapshotPromise = (async () => {
    // pgid + tpgid ride along on the same scan the descendant walk already
    // pays for — the foreground-ownership check costs no extra process work.
    const snapshot = await readSharedProcessSnapshot()
    return processTreeFromRows(snapshot.rows, snapshot.startedAt)
  })().finally(() => { psSnapshotPending = false; psSnapshotAt = Date.now() })
  // A failed ps must not poison the window — drop the memo so the next caller
  // retries immediately (they handle the rejection themselves).
  psSnapshotPromise.catch(() => {
    psSnapshotPromise = null
  })
  return psSnapshotPromise
}

/**
 * Does an agent process own the FOREGROUND process group of the pane's tty?
 *
 * THE authoritative "where do typed bytes go" answer: the kernel routes tty
 * input to the foreground process group and nowhere else, so this cannot be
 * fooled by output timing, paint heuristics, or a claude that exists but is
 * backgrounded/suspended (ctrl-Z drops it out of the foreground and this goes
 * false with it). The pane's shell pid is enough — every process on a tty
 * reports the same tpgid.
 *
 * Pure core, exported for tests; the async wrapper below feeds it the shared
 * snapshot.
 */
export function resolveAgentOwnsForeground(
  snap: ProcessTreeSnapshot,
  shellPid: number,
  agent: 'claude' | 'codex' | 'antigravity',
): boolean {
  const fg = snap.tpgidMap.get(shellPid)
  if (fg == null || fg <= 0) return false // shell gone, or no controlling tty
  // The agent owns the foreground iff some member of the foreground group IS
  // the agent binary. Members, not just the leader: tools the agent spawns
  // share its group, and the agent itself always appears among them.
  for (const [pid, pgid] of snap.pgidMap) {
    if (pgid !== fg) continue
    if (AGENT_COMM[agent].test(snap.commMap.get(pid) ?? '')) return true
  }
  return false
}

/** Before the TUI is ready, an agent waiting for its package updater is not
 * the input owner. Background MCP servers may legitimately share the group. In particular brew/ruby can share Codex's process group.
 * Apply only at launch: working agents legitimately run tool subprocesses. */
export function resolveAgentInputForeground(snap: ProcessTreeSnapshot, shellPid: number, agent: 'claude' | 'codex' | 'antigravity'): boolean {
  if (!resolveAgentOwnsForeground(snap, shellPid, agent)) return false
  const fg = snap.tpgidMap.get(shellPid)
  for (const [pid, pgid] of snap.pgidMap) {
    if (pgid !== fg || !AGENT_COMM[agent].test(snap.commMap.get(pid) ?? '')) continue
    const pending = [...(snap.childrenMap.get(pid) ?? [])]
    const visited = new Set<number>()
    while (pending.length) {
      const child = pending.pop()!
      if (visited.has(child)) continue
      visited.add(child)
      if (snap.pgidMap.get(child) === fg && /(^|[\\/])(brew|ruby|npm|pnpm|yarn)(?:\.exe)?(?:\s|$)/i.test(snap.commMap.get(child) ?? '')) return false
      pending.push(...(snap.childrenMap.get(child) ?? []))
    }
  }
  return true
}

/** Admission needs absence proof, not the input gate's fail-closed boolean. */
export interface AgentResidencyObservation {
  state: 'present' | 'absent' | 'unknown'
  takenAt: number
  shellForeground: boolean
}

export function resolveAgentResidency(snap: ProcessTreeSnapshot, shellPid: number, _agent: 'claude' | 'codex' | 'antigravity'): AgentResidencyObservation {
  // The shared budget counts either provider even after a manual provider
  // switch inside a retained pane. Kind-specific checks belong to input routing.
  const isProvider = (comm: string) => AGENT_COMM.claude.test(comm) || AGENT_COMM.codex.test(comm) || AGENT_COMM.antigravity.test(comm)
  const takenAt = snap.takenAt ?? 0
  const shellComm = snap.commMap.get(shellPid) ?? ''
  const isShell = /(^|[\\/])-?(bash|zsh|sh|fish|cmd(?:\.exe)?|powershell(?:\.exe)?|pwsh(?:\.exe)?)(\s|$)/i.test(shellComm)
  const shellForeground = isShell && (snap.pgidMap.get(shellPid) ?? 0) > 0 && snap.pgidMap.get(shellPid) === snap.tpgidMap.get(shellPid)
  if (!takenAt || !snap.commMap.has(shellPid)) return { state: 'unknown', takenAt, shellForeground: false }
  if (isProvider(shellComm)) return { state: 'present', takenAt, shellForeground: false }
  const stack = [...(snap.childrenMap.get(shellPid) ?? [])]
  const seen = new Set<number>()
  while (stack.length) {
    const pid = stack.pop()!
    if (seen.has(pid)) continue
    seen.add(pid)
    if (isProvider(snap.commMap.get(pid) ?? '')) return { state: 'present', takenAt, shellForeground }
    stack.push(...(snap.childrenMap.get(pid) ?? []))
  }
  return { state: 'absent', takenAt, shellForeground }
}

/** 201: what runs in a pane's tty — the agent kind holding its FOREGROUND group (the same kernel answer the input gate
 *  uses), plus residency for an exit decision. One snapshot answers every shell. */
export interface ShellAgentObservation extends AgentResidencyObservation {
  foreground: 'claude' | 'codex' | null
}

export function resolveShellAgent(snap: ProcessTreeSnapshot, shellPid: number): ShellAgentObservation {
  const foreground = resolveAgentOwnsForeground(snap, shellPid, 'claude') ? 'claude' : resolveAgentOwnsForeground(snap, shellPid, 'codex') ? 'codex' : null
  return { ...resolveAgentResidency(snap, shellPid, 'claude'), foreground }
}

/** Null when the process table could not be read: no decision is made on a guess. */
export async function shellAgentObservations(shellPids: number[]): Promise<Map<number, ShellAgentObservation> | null> {
  try {
    const snap = await processTreeSnapshot()
    return new Map(shellPids.map(pid => [pid, resolveShellAgent(snap, pid)]))
  } catch {
    return null
  }
}

export async function agentResidencyObservation(shellPid: number, agent: 'claude' | 'codex' | 'antigravity'): Promise<AgentResidencyObservation> {
  try { return resolveAgentResidency(await processTreeSnapshot(), shellPid, agent) }
  catch { return { state: 'unknown', takenAt: Date.now(), shellForeground: false } }
}

/**
 * agentOwnsForeground plus WHEN the answer was observed (the snapshot's
 * `takenAt`). The input gate needs the time: an answer taken before the
 * agent's terminal changed mode says nothing about the terminal after it.
 * Any failure is `owned: false` — never type on a guess.
 */
export async function agentForegroundObservation(
  shellPid: number,
  agent: 'claude' | 'codex' | 'antigravity',
  beforeReady = false,
): Promise<{ owned: boolean; takenAt: number }> {
  const calledAt = Date.now()
  try {
    const snap = await processTreeSnapshot()
    return { owned: (beforeReady ? resolveAgentInputForeground : resolveAgentOwnsForeground)(snap, shellPid, agent), takenAt: snap.takenAt ?? 0 }
  } catch {
    return { owned: false, takenAt: calledAt }
  }
}

export async function agentOwnsForeground(
  shellPid: number,
  agent: 'claude' | 'codex' | 'antigravity',
): Promise<boolean> {
  try {
    return resolveAgentOwnsForeground(await processTreeSnapshot(), shellPid, agent)
  } catch {
    // No answer (ps unavailable) → say "no" rather than type on a guess.
    return false
  }
}

function encodeCwdToFolder(cwd: string): string {
  // Claude Code names a project folder by replacing every non-alphanumeric
  // char with `-` (e.g. `D:\a\.claude` → `D--a--claude`). The old `/`-only
  // version never matched on Windows (paths use `\` and `:`), so the
  // fast-path existence check always missed and fell to the bounded scan.
  return cwd.replace(/[^a-zA-Z0-9]/g, '-')
}

/**
 * Synchronously check whether a Claude conversation file still exists on disk,
 * so restore can decide between `claude --resume <id>` (file present) and a
 * safe `--continue` fallback (file gone — resume would error out).
 *
 * Primary lookup is the exact encoded folder. If that misses we do a bounded
 * scan of the project folders, because Claude's real folder encoding mangles
 * characters beyond `/` (dots, etc.) that our simple encoder doesn't capture —
 * a miss there should degrade to `--continue`, not a false "deleted". Sync on
 * purpose: this runs inside the synchronous boot-time restore path.
 */
export function claudeSessionFileExists(
  cwd: string,
  sessionId: string,
  baseDir?: string,
): boolean {
  if (!sessionId) return false
  if (baseDir === undefined) return projectsRoots().some((root) => claudeSessionFileExists(cwd, sessionId, root))
  try {
    if (existsSync(join(baseDir, encodeCwdToFolder(cwd), `${sessionId}.jsonl`)) || existsSync(join(baseDir, encodeCwdToFolder(cwd), `${sessionId}.jsonl.gz`))) {
      return true
    }
    if (!existsSync(baseDir)) return false
    const file = `${sessionId}.jsonl`
    for (const folder of readdirSync(baseDir)) {
      if (existsSync(join(baseDir, folder, file)) || existsSync(join(baseDir, folder, file + '.gz'))) return true
    }
    return false
  } catch {
    return false
  }
}

/**
 * Could a transcript folder plausibly belong to `cwd`'s project?
 *
 * Claude names a project folder by replacing every non-alphanumeric character
 * in the cwd with `-`, so a project and ALL of its worktrees share the encoded
 * project root as a prefix:
 *
 *   /Work/Proj                          -> -Work-Proj
 *   /Work/Proj/.claude/worktrees/agent  -> -Work-Proj--claude-worktrees-agent
 *   /Work/Proj-landing-wt   (sibling)   -> -Work-Proj-landing-wt
 *
 * while another project shares no such prefix. This is a NAME test on purpose:
 * it still recognises a worktree whose directory has since been deleted, which
 * is the case adoption exists for and which `git worktree list` would no longer
 * report.
 *
 * It is deliberately loose in one direction — `-Work-ProjectX` also carries the
 * `-Work-Proj` prefix — because it is not the decision, it is the SEARCH SPACE.
 * The recorded-cwd check inside the loop is the decision, and it rejects that.
 *
 * `prefix` is `projectFolderPrefix(cwd)`, read ONCE per search: every caller tests many folders against one cwd, and
 * the git root read is synchronous file I/O. P2 (358): re-reading it per folder (up to 531 folders, for every active
 * and archived pane of a GC gather) was 2.1 s of every 30 s on the founder's main thread.
 */
function couldBelongToProject(folder: string, prefix: string): boolean {
  return folder === prefix || folder.startsWith(prefix)
}

/** The encoded folder name every transcript folder of `cwd`'s project starts with (its git root's, else its own). */
function projectFolderPrefix(cwd: string): string {
  return encodeCwdToFolder(trimTrailingSeparators(gitRootFor(cwd) ?? cwd))
}

/** 488: inventory evidence, never a resume. Preserve both adoption barriers,
 * but do not acquire restore locks, inflate in place, copy or reserve a session.
 * Actual launches still call ensureSessionResumableFromCwd. */
export async function findResumableSessionFromCwd(cwd: string, sessionId: string, baseDir: string): Promise<string | null> {
  if (!/^[a-zA-Z0-9_-]+$/.test(sessionId)) return null
  const present = async (folder: string): Promise<string | null> => {
    const path = join(baseDir, folder, `${sessionId}.jsonl`)
    for (const candidate of [path, path + '.gz']) {
      try { const st = await lstat(candidate); if (st.isFile() && !st.isSymbolicLink() && st.nlink === 1) return candidate } catch { /* missing */ }
    }
    return null
  }
  const target = encodeCwdToFolder(cwd)
  const direct = await present(target)
  if (direct) return direct
  let folders: string[]
  try { folders = await readdir(baseDir) } catch { return null }
  const prefix = projectFolderPrefix(cwd)
  for (const folder of folders) {
    if (folder === target || !couldBelongToProject(folder, prefix)) continue
    const path = await present(folder)
    if (!path) continue
    try {
      const head = (await readTranscriptHead(path, CWD_SCAN_CAP_BYTES)).toString('utf8')
      for (const line of head.split('\n')) {
        const recorded = cwdOfLine(line)
        if (recorded) return isSameProjectTree(recorded, cwd) ? path : null
      }
      return null
    } catch { return null }
  }
  return null
}

/**
 * Make a session RESUMABLE from `cwd`. `claude --resume <id>` is cwd-scoped:
 * it only finds the conversation under `~/.claude/projects/<encoded(cwd)>/`.
 * A session started in a git worktree (e.g. an isolated agent) lives under
 * the WORKTREE's encoded folder, so resuming the pane in the main project
 * folder fails with "No conversation found" — and if the worktree was
 * auto-removed, its cwd is gone entirely.
 *
 * If the `.jsonl` is missing from `cwd`'s folder but present in a folder
 * belonging to THIS project, COPY it into `cwd`'s folder so `claude --resume`
 * finds it. Never overwrites an existing target. Returns true when the session
 * is resolvable from `cwd` afterwards (already there, or adopted).
 *
 * The resolver returns that eligible source; ensureSessionResumableFromCwd
 * below performs the same-account copy. Account recovery copies directly to its target.
 *
 * TWO INDEPENDENT BARRIERS, because one was not enough.
 *
 * This function used to scan EVERY project folder on disk and rely solely on a
 * provenance check to reject foreign hits. That gives a mechanism whose only
 * legitimate job is "adopt a worktree of THIS project" the reach to write any
 * project's transcript into any other project's folder — so a single bug in the
 * verdict (and there was one: see readSessionCwd) contaminated an unrelated
 * project. A worktree of one project must not be able to pollute another.
 *
 *   1. SEARCH SPACE — only folders that could belong to this project are even
 *      looked at. A different project's folder is never a candidate, whatever
 *      the provenance check would have said about it.
 *   2. VERDICT — the transcript's own recorded cwd must sit in this project's
 *      tree, and an unreadable cwd refuses rather than allows.
 *
 * Barrier 1 bounds the blast radius; barrier 2 catches the near-misses barrier
 * 1 lets through (a sibling directory whose name shares the prefix).
 */
/** Locate the eligible resume source without copying it into another project folder. Archived files may be restored. */
export function resolveSessionResumableFromCwd(
  cwd: string,
  sessionId: string,
  baseDir: string = PROJECTS_DIR,
): string | null {
  if (!sessionId) return null
  // Restore errors must escape: a damaged archive is not a missing conversation.
  const targetFolder = encodeCwdToFolder(cwd)
  restoreSessionInRootSync(baseDir, sessionId, [targetFolder])
  const targetPath = join(baseDir, targetFolder, `${sessionId}.jsonl`)
  if (existsSync(targetPath)) return targetPath
  let folders: string[]
  try { const prefix = projectFolderPrefix(cwd); folders = readdirSync(baseDir).filter(folder => folder !== targetFolder && couldBelongToProject(folder, prefix)) }
  catch { return null }
  restoreSessionInRootSync(baseDir, sessionId, folders)
  try {
    const file = `${sessionId}.jsonl`
    const targetDir = join(baseDir, encodeCwdToFolder(cwd))
    const target = join(targetDir, file)
    if (existsSync(target)) return target
    if (!existsSync(baseDir)) return null
    // BARRIER 1: this project's own folders, never the whole disk.
    for (const folder of folders) {
      const src = join(baseDir, folder, file)
      if (src === target) continue
      if (existsSync(src)) {
        // BARRIER 2. Read the transcript's own recorded cwd and require it to
        // sit in this project's tree. FAILS CLOSED: `null` means "we could not
        // establish which project this belongs to" — not "it's fine". Adopting
        // on unknown provenance is exactly how a LogRaven transcript reached
        // Roboshop's folder. Refusing costs a `--continue` fallback; proceeding
        // costs another project its conversation.
        const sessCwd = readSessionCwd(src)
        if (!sessCwd || !isSameProjectTree(sessCwd, cwd)) {
          console.warn(
            `[claude-discovery] refusing to adopt session ${sessionId}: ${
              sessCwd ? `its cwd ${sessCwd} is not in ${cwd}'s tree` : 'its own cwd is unreadable'
            }`,
          )
          return null
        }
        return src
      }
    }
    return null
  } catch (err) {
    console.warn(`[claude-discovery] adopt session ${sessionId} into ${cwd} failed:`, err)
    return null
  }
}

/** Resolve with the same provenance barriers, then adopt within this account if needed. */
export function ensureSessionResumableFromCwd(cwd: string, sessionId: string, baseDir: string = PROJECTS_DIR): boolean {
  const source = resolveSessionResumableFromCwd(cwd, sessionId, baseDir)
  if (!source) return false
  const target = join(baseDir, encodeCwdToFolder(cwd), `${sessionId}.jsonl`)
  if (source === target) return true
  try {
    mkdirSync(dirname(target), { recursive: true })
    cloneFileSync(source, target)
    return true
  } catch (err) {
    console.warn(`[claude-discovery] adopt session ${sessionId} into ${cwd} failed:`, err)
    return false
  }
}

/**
 * Pick the session id from `lsof -p <claude-pid>` output that BELONGS to this
 * pane's project. Exported for tests; pure so it needs no process mocking.
 *
 * A claude process can hold OTHER projects' transcripts open — an agent that
 * read another repo's history, an inherited fd, a stale handle. Returning
 * lsof's first hit blindly is what surfaced a LogRaven conversation in a
 * BirdBite tab, and a BirdBite agent in a MathProof tab: the pane adopts the
 * foreign session id, then resumes the wrong project's chat and the rightful
 * owner loses it. So every candidate is checked against its own recorded cwd
 * and skipped unless it sits in `cwd`'s tree (the project itself or a worktree
 * under it). We keep scanning after a rejection — a later line is often the
 * pane's real session.
 *
 * With no `cwd` to check against there's nothing to validate, so the first
 * candidate is returned as before.
 */
export function pickOwnSessionFromLsof(stdout: string, cwd: string | null): string | null {
  for (const raw of stdout.split('\n')) {
    // Capture the ABSOLUTE path — the leading \S* grabs the `/Users/<you>`
    // prefix. Anchoring at `/.claude/` yields a root-relative path that
    // readSessionCwd can't open; the guard would then see a null cwd and wave
    // every candidate through, silently disabling itself.
    // `.claude/projects` is the default account; `.claude-accounts/<id>/projects`
    // a profile's own config dir (S4).
    const m = raw.match(/(\S*\/(?:\.claude|\.claude-accounts\/acct_[a-z0-9_]+)\/projects\/[^/]+\/([0-9a-f-]{36})\.jsonl)/)
    if (!m) continue
    const [, path, sessionId] = m
    if (cwd) {
      // FAILS CLOSED, same reasoning as ensureSessionResumableFromCwd: a
      // candidate whose own cwd we cannot read is not a candidate. Skipping it
      // may leave the pane with no session id (it resumes with --continue);
      // taking it may hand this pane another project's conversation.
      const sessCwd = readSessionCwd(path)
      if (!sessCwd || !isSameProjectTree(sessCwd, cwd)) {
        console.warn(
          `[claude-discovery] ignoring session ${sessionId}: ${
            sessCwd ? `its cwd ${sessCwd} is not in ${cwd}'s tree` : 'its own cwd is unreadable'
          }`,
        )
        continue
      }
    }
    return sessionId
  }
  return null
}

/**
 * Resolve a directory to its main git repository root, following a worktree
 * back to its parent. A linked worktree has a `.git` FILE reading
 * `gitdir: /path/to/main/.git/worktrees/<name>`, so the main root is that
 * path with `/.git/worktrees/...` stripped. Returns null when there's no git
 * marker to read. Sync + read-only: this runs on the restore path.
 */
function gitRootFor(dir: string): string | null {
  try {
    const marker = join(dir, '.git')
    if (!existsSync(marker)) return null
    if (statSync(marker).isDirectory()) return trimTrailingSeparators(dir)
    const txt = readFileSync(marker, 'utf8')
    const m = txt.match(/gitdir:\s*(.+)/)
    if (!m) return null
    // Git on Windows writes `gitdir: C:/Work/repo/.git/worktrees/x`; read either separator there.
    const gitdir = process.platform === 'win32' ? m[1].trim().replace(/\\/g, '/') : m[1].trim()
    const wt = gitdir.indexOf('/.git/worktrees/')
    if (wt !== -1) return gitdir.slice(0, wt)
    return gitdir.replace(/\/\.git\/?$/, '') || null
  } catch {
    return null
  }
}

/** 549 (#99): a path as project comparisons read it. On Windows: `/` separators, no trailing one, one case (a pane's
 *  cwd is `C:\Work\proj`, a transcript may record `c:\work\proj`, git writes `C:/Work/proj`). Elsewhere only a
 *  trailing `/` goes: a backslash is a filename character on POSIX (549 r2), so `/a\b` and `/a/b` stay two projects. */
function projectPathKey(p: string): string {
  if (process.platform !== 'win32') return p.replace(/\/+$/, '')
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

/** Trailing path separators: either kind on Windows, only `/` elsewhere (549 r2). */
function trimTrailingSeparators(p: string): string {
  return process.platform === 'win32' ? p.replace(/[\\/]+$/, '') : p.replace(/\/+$/, '')
}

/**
 * Do two cwds belong to the same project?
 *
 * Path containment covers the common cases: the same dir, or a worktree nested
 * under the project (`<proj>/.claude/worktrees/x`).
 *
 * But `git worktree add ../BirdBite-dunning-wt` puts the worktree BESIDE the
 * project, where containment says "different project" and would refuse a
 * perfectly legitimate session — which is exactly how two recovered BirdBite
 * conversations looked (cwd `/Work/BirdBite-dunning-wt` vs pane `/Work/BirdBite`).
 * So fall back to comparing git roots: worktrees of one repo resolve to the
 * same main root, while genuinely different projects never do.
 */
export function isSameProjectTree(a: string, b: string): boolean {
  const na = projectPathKey(a)
  const nb = projectPathKey(b)
  if (na === nb || na.startsWith(nb + '/') || nb.startsWith(na + '/')) return true
  const ra = gitRootFor(trimTrailingSeparators(a))
  const rb = gitRootFor(trimTrailingSeparators(b))
  return !!ra && !!rb && projectPathKey(ra) === projectPathKey(rb)

  // NOTE ON MOVED/RENAMED PROJECTS. Move `/Work/Old` to `/Work/New` and its
  // transcripts still record `/Work/Old`, so they read as foreign here and
  // stop auto-resuming (the pane falls back to `--continue`).
  //
  // Treating "recorded path no longer exists" as proof of a move was tried
  // and rejected: absence doesn't distinguish a moved project from a DELETED
  // one, so any pane could adopt a dead project's conversation — the exact
  // symptom this guard exists to prevent. Given the choice, we take the safe
  // failure (a moved project doesn't auto-resume; its transcripts are intact
  // and reachable via `claude --resume` by hand) over the unsafe one (a
  // conversation surfacing in the wrong project).
  //
  // A real fix needs positive evidence of the move — e.g. recording the
  // project's identity on the leaf at spawn, rather than inferring it from
  // paths after the fact.
}

/**
 * How far into a transcript we'll look for a `cwd`. Generous because the cost
 * is one bounded read on a path that already touches disk, and the cost of
 * NOT finding it is a session whose project we cannot verify.
 */
const CWD_SCAN_CAP_BYTES = 4 * 1024 * 1024

/** The cwd recorded on a single transcript line, or null. */
function cwdOfLine(line: string): string | null {
  const t = line.trim()
  if (!t) return null
  try {
    const o = JSON.parse(t) as { cwd?: unknown }
    return typeof o.cwd === 'string' && o.cwd ? o.cwd : null
  } catch {
    return null // partial or non-JSON line
  }
}

/**
 * The cwd a Claude session was recorded in — the first `.jsonl` line carrying a
 * `cwd` field. This is the ONLY evidence of which project a conversation
 * belongs to, so its failure mode is a security property, not a detail.
 *
 * It used to read a fixed 16KB head and split it on newlines. A transcript
 * whose FIRST line is longer than the window yields exactly one truncated line,
 * which fails to parse, so the function returned null — "provenance unknown" —
 * and both callers took that as permission to proceed. That is how a LogRaven
 * conversation was copied into Roboshop's folder and resumed there: its first
 * line is 17,946 bytes and its first `cwd` sits at byte 36,200, so the guard
 * examined nothing and waved it through. (Same shape as the earlier bug where a
 * regex dropped the path prefix: whenever this returns null for a mechanical
 * reason, the guard above it silently stops guarding.)
 *
 * So: read in chunks, parse only COMPLETE lines, and keep going to a bounded
 * cap instead of trusting one arbitrary window to contain a whole line.
 * Streaming the decode (rather than slicing bytes to strings per chunk) keeps a
 * multi-byte character split across a chunk boundary from corrupting the line
 * it lands in.
 *
 * Exported for tests: the long-first-line case is the regression that matters
 * and it needs a real file to be meaningful.
 */
export function readSessionCwd(file: string): string | null {
  let fd: number | undefined
  try {
    fd = openSync(file, 'r')
    const CHUNK = 64 * 1024
    const buf = Buffer.alloc(CHUNK)
    const decoder = new StringDecoder('utf8')
    let carry = ''
    let offset = 0
    while (offset < CWD_SCAN_CAP_BYTES) {
      const n = readSync(fd, buf, 0, CHUNK, offset)
      if (n <= 0) break
      offset += n
      carry += decoder.write(buf.subarray(0, n))
      const lines = carry.split('\n')
      // The last element is whatever follows the final newline — possibly an
      // incomplete line. Hold it back rather than parsing a fragment.
      carry = lines.pop() ?? ''
      for (const line of lines) {
        const cwd = cwdOfLine(line)
        if (cwd) return cwd
      }
    }
    // At EOF the held-back tail is a complete line (no trailing newline).
    return cwdOfLine(carry + decoder.end())
  } catch {
    return null // genuinely unreadable — callers must treat this as unknown
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        /* already gone */
      }
    }
  }
}

/**
 * Send SIGTERM to a Claude Code process so we can take over its conversation
 * in the workspace. Returns true if the signal was delivered; false if the
 * pid was invalid or we lack permission.
 */
export function killClaudeProcess(pid: number): boolean {
  try {
    process.kill(pid, 'SIGTERM')
    return true
  } catch {
    return false
  }
}

/**
 * The cwd a session recorded in its own transcript, found wherever that
 * transcript lives. Null when the file is gone or carries no cwd — callers
 * must treat that as "provenance unknown", never as "wrong project".
 */
export function readSessionCwdForId(
  sessionId: string,
  baseDir?: string,
): string | null {
  if (!sessionId) return null
  if (baseDir === undefined) {
    for (const root of projectsRoots()) {
      const found = readSessionCwdForId(sessionId, root)
      if (found) return found
    }
    return null
  }
  try {
    for (const folder of readdirSync(baseDir)) {
      const p = join(baseDir, folder, `${sessionId}.jsonl`)
      if (existsSync(p)) return readSessionCwd(p)
    }
  } catch {
    /* base dir unreadable */
  }
  return null
}

/** 211: how much of a transcript's END is read for its title. Claude appends an ai-title record on every turn, so the
 *  latest one sits near the tail of even a very long conversation. */
const TITLE_TAIL_BYTES = 256 * 1024

/** The newest title in a slice of transcript lines: a human's `/rename` (custom-title) wins over Claude's own
 *  ai-title, and within each kind the last one written wins. */
export function conversationTitleOf(text: string): string | null {
  let custom: string | null = null
  let ai: string | null = null
  for (const line of text.split('\n')) {
    if (!line.includes('-title"')) continue
    try {
      const obj = JSON.parse(line) as { type?: unknown; customTitle?: unknown; aiTitle?: unknown }
      if (obj.type === 'custom-title' && typeof obj.customTitle === 'string' && obj.customTitle.trim()) custom = obj.customTitle.trim()
      else if (obj.type === 'ai-title' && typeof obj.aiTitle === 'string' && obj.aiTitle.trim()) ai = obj.aiTitle.trim()
    } catch {
      /* the slice's first line may be cut mid-record */
    }
  }
  return custom ?? ai
}

/** 211: the conversation's own title, from its transcript's tail. Null while Claude has not titled it yet (a fresh
 *  conversation before its first turn) or when the file is unreadable — callers retry on the next sweep. */
export async function readClaudeConversationTitle(file: string): Promise<string | null> {
  try {
    const handle = await open(file, 'r')
    try {
      const { size } = await handle.stat()
      const length = Math.min(size, TITLE_TAIL_BYTES)
      if (length <= 0) return null
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buffer, 0, length, size - length)
      return conversationTitleOf(buffer.subarray(0, bytesRead).toString('utf8'))
    } finally {
      await handle.close().catch(() => undefined)
    }
  } catch {
    return null
  }
}

/** The title of THIS instance's own pane's conversation, found by its session id under any account profile's root. */
export async function readClaudeConversationTitleForId(sessionId: string, roots: string[] = projectsRoots()): Promise<string | null> {
  if (!sessionId) return null
  for (const root of roots) {
    let folders: string[]
    try {
      folders = await readdir(root)
    } catch {
      continue
    }
    for (const folder of folders) {
      const file = join(root, folder, `${sessionId}.jsonl`)
      if (existsSync(file)) return readClaudeConversationTitle(file)
    }
  }
  return null
}

// ── 211c: find THIS project's conversation by the title a Lead tab last showed ──

/** One conversation a human may resume in a Lead shell pane. `titles` is every title the conversation has had. */
export interface TitledConversation {
  sessionId: string
  /** Its newest title (a /rename wins over Claude's own). */
  title: string
  /** Every distinct title it has had, oldest first. */
  titles: string[]
  /** The transcript's last write (epoch ms). */
  lastActivityAt: number
  /** The first thing the human typed, cleaned and cut to 140 chars. */
  firstLine: string | null
  /** The account root holding it. */
  root: string
  archived?: boolean
  size?: number
}

/** A transcript bigger than this is searched in its head and tail only. */
const TITLE_SEARCH_FULL_BYTES = 64 * 1024 * 1024
const TITLE_SEARCH_EDGE_BYTES = 4 * 1024 * 1024
/** Newest transcripts first; a project with more is searched in its newest this many. */
const TITLE_SEARCH_MAX_FILES = 400

/** Does a conversation title name the same work as the title a tab showed? Compared by stable key (the spinner glyph
 *  and case never matter). A tab or pane title is CUT (40 / 60 chars), so a title of 20+ characters also matches a
 *  conversation title it is the start of. Shorter titles must match whole: "Claude Code" matches nothing by prefix. */
export function conversationTitleMatches(conversationTitle: string, shownTitle: string): boolean {
  const want = stableTitleKey(shownTitle).trim()
  const have = stableTitleKey(conversationTitle).trim()
  if (!want || !have) return false
  return have === want || (want.length >= 20 && have.startsWith(want))
}

/** Every distinct ai-title / custom-title in a transcript slice, in order, plus the newest (custom wins). */
function titlesIn(text: string): { titles: string[]; newest: string | null } {
  const titles: string[] = []
  for (const line of text.split('\n')) {
    if (!line.includes('-title"')) continue
    try {
      const obj = JSON.parse(line) as { type?: unknown; customTitle?: unknown; aiTitle?: unknown }
      const t = obj.type === 'custom-title' ? obj.customTitle : obj.type === 'ai-title' ? obj.aiTitle : null
      if (typeof t === 'string' && t.trim() && titles.at(-1) !== t.trim()) titles.push(t.trim())
    } catch {
      /* a cut line at a slice boundary */
    }
  }
  return { titles: [...new Set(titles)], newest: conversationTitleOf(text) }
}

/** Gzip cannot seek: stream to EOF, retaining the same full/head+tail windows as plaintext. */
async function readGzipTitleText(file: string): Promise<string> {
  const source = createReadStream(file, { highWaterMark: 64 * 1024 })
  const unzip = createGunzip({ chunkSize: 64 * 1024 })
  source.on('error', err => unzip.destroy(err))
  source.pipe(unzip)
  let full: Buffer[] = []
  const head: Buffer[] = [], tail: Buffer[] = []
  let bytes = 0, headBytes = 0, tailBytes = 0
  try {
    for await (const value of unzip) {
      const chunk = value as Buffer
      bytes += chunk.length
      if (bytes <= TITLE_SEARCH_FULL_BYTES) full.push(chunk)
      else full = []
      if (headBytes < TITLE_SEARCH_EDGE_BYTES) {
        const part = chunk.subarray(0, TITLE_SEARCH_EDGE_BYTES - headBytes)
        head.push(part); headBytes += part.length
      }
      tail.push(chunk); tailBytes += chunk.length
      while (tail.length > 1 && tailBytes - tail[0].length >= TITLE_SEARCH_EDGE_BYTES) {
        tailBytes -= tail.shift()!.length
      }
    }
    if (bytes <= TITLE_SEARCH_FULL_BYTES) return Buffer.concat(full, bytes).toString('utf8')
    const end = Buffer.concat(tail, tailBytes).subarray(Math.max(0, tailBytes - TITLE_SEARCH_EDGE_BYTES))
    return `${Buffer.concat(head, headBytes).toString('utf8')}\n${end.toString('utf8')}`
  } finally { source.destroy(); unzip.destroy() }
}

async function readTitleText(file: string, size: number): Promise<string> {
  if (file.endsWith('.gz')) return readGzipTitleText(file)
  const handle = await open(file, 'r')
  try {
    if (size <= TITLE_SEARCH_FULL_BYTES) {
      const buf = Buffer.alloc(size)
      const { bytesRead } = await handle.read(buf, 0, size, 0)
      return buf.subarray(0, bytesRead).toString('utf8')
    }
    const head = Buffer.alloc(TITLE_SEARCH_EDGE_BYTES), tail = Buffer.alloc(TITLE_SEARCH_EDGE_BYTES)
    const h = await handle.read(head, 0, head.length, 0)
    const t = await handle.read(tail, 0, tail.length, size - tail.length)
    return `${head.subarray(0, h.bytesRead).toString('utf8')}\n${tail.subarray(0, t.bytesRead).toString('utf8')}`
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/**
 * 211c: the conversations of THIS project (`cwd`'s tree) that have ever carried `shownTitle`, newest first. The same
 * two barriers as ensureSessionResumableFromCwd, plus history scope:
 *   1. only folders that could belong to this project (and, in a secondary instance, to a registered folder);
 *   2. each transcript's own recorded cwd must sit in this project's tree AND be in history scope; unreadable → out.
 * Read only when the human asks (a click), never polled. Returns every match: the caller shows them all and never
 * picks one itself.
 */
export async function findClaudeConversationsByTitle(opts: { cwd: string; shownTitle: string; roots?: string[]; exclude?: ReadonlySet<string> }): Promise<TitledConversation[]> {
  const { cwd, shownTitle } = opts
  if (!cwd || !stableTitleKey(shownTitle).trim() || !inHistoryScope(cwd)) return []
  const files: Array<{ file: string; root: string; sessionId: string; mtime: number; size: number }> = []
  const prefix = projectFolderPrefix(cwd)
  for (const root of opts.roots ?? projectsRoots()) {
    let folders: string[]
    try {
      folders = await readdir(root)
    } catch {
      continue
    }
    for (const folder of folders) {
      if (!couldBelongToProject(folder, prefix) || !claudeFolderMayBeInScope(folder)) continue
      let names: string[]
      try {
        names = await readdir(join(root, folder))
      } catch {
        continue
      }
      for (const name of names) {
        const m = /^([0-9a-f-]{36})\.jsonl(?:\.gz)?$/i.exec(name)
        if (!m || opts.exclude?.has(m[1])) continue
        try {
          const st = await stat(join(root, folder, name))
          files.push({ file: join(root, folder, name), root, sessionId: m[1], mtime: st.mtimeMs, size: st.size })
        } catch {
          /* vanished */
        }
      }
    }
  }
  files.sort((a, b) => b.mtime - a.mtime)
  const byId = new Map<string, TitledConversation>()
  for (const f of files.slice(0, TITLE_SEARCH_MAX_FILES)) {
    if (byId.has(f.sessionId)) continue // an account move leaves an older copy: the newest write is the live one
    let text: string
    try {
      text = await readTitleText(f.file, f.size)
    } catch {
      continue
    }
    const { titles, newest } = titlesIn(text)
    if (!newest || !titles.some((t) => conversationTitleMatches(t, shownTitle))) continue
    // BARRIER 2: the transcript's own cwd, fail closed.
    const recorded = f.file.endsWith('.gz')
      ? text.slice(0, CWD_SCAN_CAP_BYTES).split('\n').map(cwdOfLine).find(Boolean)
      : readSessionCwd(f.file)
    if (!recorded || !isSameProjectTree(recorded, cwd) || !inHistoryScope(recorded)) continue
    let firstLine: string | null = null
    for (const line of text.split('\n', MAX_SCAN_LINES * 4)) {
      try {
        firstLine = extractUserPreview(JSON.parse(line) as Record<string, unknown>)
      } catch {
        /* not a record */
      }
      if (firstLine) break
    }
    byId.set(f.sessionId, { sessionId: f.sessionId, title: newest, titles, lastActivityAt: f.mtime, firstLine, root: f.root, archived: f.file.endsWith('.gz'), size: await logicalTranscriptSize(f.file, f.size) })
  }
  return [...byId.values()]
}

/**
 * 519 (Kip G.'s review): THE claude process a key typed in the pane reaches now: a descendant of the pane's shell in its
 * tty's foreground process group. null when there is none, or more than one (ambiguous: nothing is answered on a
 * guess). Pure core, exported for tests; `foregroundClaudePid` feeds it the shared snapshot.
 */
export function resolveForegroundClaudePid(snap: ProcessTreeSnapshot, shellPid: number): number | null {
  const fg = snap.tpgidMap.get(shellPid)
  if (fg == null || fg <= 0) return null
  const found: number[] = []
  const stack = [...(snap.childrenMap.get(shellPid) ?? [])]
  const seen = new Set<number>()
  while (stack.length) {
    const pid = stack.pop()!
    if (seen.has(pid)) continue
    seen.add(pid)
    if (snap.pgidMap.get(pid) === fg && AGENT_COMM.claude.test(snap.commMap.get(pid) ?? '')) found.push(pid)
    stack.push(...(snap.childrenMap.get(pid) ?? []))
  }
  return found.length === 1 ? found[0] : null
}

export async function foregroundClaudePid(shellPid: number): Promise<number | null> {
  try { return resolveForegroundClaudePid(await processTreeSnapshot(), shellPid) } catch { return null }
}
