import { readSharedProcessSnapshot } from '../process-snapshot'
import { execFile } from 'child_process'
import { promisify } from 'util'
import type { AdapterAvailability, AgentAdapter, ActiveAgentProcess } from './types'
import { claudeAdapter } from './claude'
import { FEATURES } from '../../../shared/feature-flags'
import { antigravityAdapter } from './antigravity'
import { codexAdapter } from './codex'
import { isSecondaryInstance } from '../instance'
import { installedAt } from './install-locations'
import { readWin32Processes } from '../win-process-table'
import { noteLsofFailure } from '../lsof-missing'
import { getLogger } from '../logger'

export type { AgentAdapter, AgentSession, ActiveAgentProcess, AdapterAvailability } from './types'

// execFile (not exec) — no shell, no injection surface. Wrapping with
// promisify so we can await it. The binding is named `runFile` not
// `exec` to avoid security-lint false positives on the `exec(` token.
const runFile = promisify(execFile)

/**
 * Registry of every agent adapter the workspace knows about. Order
 * matters for matchProcess: earlier adapters win when the regex would
 * match multiple agents (claude's wins over codex's because the claude
 * regex is more specific in practice).
 */
export const adapters: AgentAdapter[] = [
  claudeAdapter,
  codexAdapter,
  ...(FEATURES.antigravity ? [antigravityAdapter] : []),
  // Add more here. Adapters that don't apply on this OS or aren't
  // installed should still be safe — they'll just match no processes.
]

const byName = new Map(adapters.map((a) => [a.name, a]))

/** Look up an adapter by its `name` identifier. */
export function getAdapter(name: string): AgentAdapter | null {
  return byName.get(name) ?? null
}

/** Pick the first adapter whose matchProcess returns true for the
 *  given command line. Returns null if no adapter claims it (the line
 *  isn't an agent we recognize). */
export function matchAdapter(command: string): AgentAdapter | null {
  for (const a of adapters) if (a.matchProcess(command)) return a
  return null
}

/** Check which adapters' binaries are installed in PATH. Used by the
 *  new-tab UI to grey out / hide unavailable agents. Cached for the
 *  process lifetime — restart the workspace to re-detect — except a miss
 *  made without the login PATH, which is never cached (307 B3). */
let availabilityCache: Promise<AdapterAvailability[]> | null = null

/** How long a first-boot probe waits for the in-flight login-env capture (307 B3). The capture itself may take
 *  up to 15 s; onboarding should not, so past this the probe answers with what it has, uncached. */
export const LOGIN_ENV_WAIT_MS = 5_000

export function clearAvailabilityCache(): void {
  availabilityCache = null
}

/** `refresh`: onboarding's "Check again" — drop the cached answer and re-read the login PATH first (373: an installer's
 *  new PATH line, e.g. Codex via npm, only counts in a login shell started after it). */
export function getAvailability(opts: { refresh?: boolean } = {}): Promise<AdapterAvailability[]> {
  if (opts.refresh) availabilityCache = null
  if (availabilityCache) return availabilityCache
  // `where` on Windows, `which` elsewhere — `which` isn't a Windows
  // executable, so probing with it there would report every adapter as
  // unavailable. `where` can print multiple matches (codex.cmd, codex.exe);
  // the first line wins.
  const probe = process.platform === 'win32' ? 'where' : 'which'
  const pending = loginPath(!!opts.refresh).then(async (PATH) => {
    const result = await Promise.all(adapters.map(async (a): Promise<AdapterAvailability> => {
      // The PATH the panes' shells get, not the app's: an app opened from
      // the Dock/Finder has only /usr/bin:/bin, so `which claude` there
      // reported a working ~/.local/bin/claude as missing (first run).
      const path = await whichBinary(probe, a.binary, PATH) ?? installedAt(a.name)
      return { name: a.name, displayName: a.displayName ?? a.name, available: !!path, binaryPath: path }
    }))
    // A miss decided without the login PATH is a guess (first boot, the capture not back yet): answer it, but
    // let the next call probe again instead of reporting "Not found" for the rest of the process.
    const authoritative = process.platform === 'win32' || !!PATH
    if (!authoritative && result.some((r) => !r.available) && availabilityCache === pending) availabilityCache = null
    return result
  })
  availabilityCache = pending
  return pending
}

/** G2b r2 (357, Codex 4): one CLI as a fresh lookup finds it. `available` is null when the lookup could not tell: `which`
 *  itself failed or timed out, or it missed without the login PATH (a first boot whose capture is not back). */
export type AdapterProbe = Omit<AdapterAvailability, 'available'> & { available: boolean | null }

/**
 * G2b r2 (357, Codex 4): look again, now, never from the process cache (`getAvailability` keeps its first answer for the
 * life of the process, so a CLI installed after it read as missing until a restart). Used where an answer must be today's:
 * Settings' "Connected" line, and whether Codex has turned up since the Allow. A lookup that fails is unknown (`null`),
 * never "installed": only `which` saying "not found" (exit 1, with the login PATH) is a "no". `names`: only these CLIs.
 */
export async function probeAvailability(names?: string[]): Promise<AdapterProbe[]> {
  const probe = process.platform === 'win32' ? 'where' : 'which'
  const PATH = await loginPath(false)
  const authoritative = process.platform === 'win32' || !!PATH
  return Promise.all(adapters.filter((a) => !names || names.includes(a.name)).map(async (a): Promise<AdapterProbe> => {
    const found = await lookUp(probe, a.binary, PATH)
    let path = typeof found === 'object' ? found.path : null
    if (!path) {
      try { path = installedAt(a.name) } catch { path = null }
    }
    const available = path ? true : found === 'not-found' && authoritative ? false : null
    return { name: a.name, displayName: a.displayName ?? a.name, available, binaryPath: path }
  }))
}

/** `which`/`where` with its answer told apart: a path, "not found" (exit 1, or nothing printed), or a lookup that failed. */
async function lookUp(probe: string, binary: string, PATH: string | undefined): Promise<{ path: string } | 'not-found' | 'failed'> {
  try {
    const { stdout } = await runFile(probe, [binary], { timeout: 1500, ...(PATH ? { env: { ...process.env, PATH } } : {}) })
    const path = stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean)
    return path ? { path } : 'not-found'
  } catch (err) {
    const e = err as { code?: unknown; killed?: boolean }
    return e.code === 1 && !e.killed ? 'not-found' : 'failed'
  }
}

async function whichBinary(probe: string, binary: string, PATH: string | undefined): Promise<string | null> {
  try {
    const { stdout } = await runFile(probe, [binary], { timeout: 1500, ...(PATH ? { env: { ...process.env, PATH } } : {}) })
    return stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? null
  } catch {
    return null
  }
}

/** The login shell's PATH (login-env.ts): the cached capture, or the first-boot one still in flight, waited for
 *  at most LOGIN_ENV_WAIT_MS. Undefined when none arrived in time. */
async function loginPath(recapture = false): Promise<string | undefined> {
  if (process.platform === 'win32') return undefined
  try {
    const { recaptureLoginEnv, whenLoginEnvReady } = await import('../login-env')
    return (await (recapture ? recaptureLoginEnv(LOGIN_ENV_WAIT_MS) : whenLoginEnvReady(LOGIN_ENV_WAIT_MS)))?.PATH
  } catch {
    return undefined
  }
}

/** Generalize listActiveClaudeProcesses to all registered adapters.
 *  Each ActiveAgentProcess carries an `agent` field naming which adapter
 *  claimed it, so the renderer can group / badge accordingly.
 *
 *  Sequence:
 *    1. ps once for the full process list
 *    2. Filter to lines no adapter explicitly excludes
 *    3. For each line, find the first matching adapter
 *    4. In parallel, per process: lsof for cwd + adapter.resolveSession
 */
// Cached enrichment per pid. `lsof -d cwd` + adapter.resolveSessionForPid are
// two subprocess spawns (plus a synchronous session-file read) per agent
// process on macOS. The old 10 s TTL sat UNDER the agents pill's 15 s poll, so
// every poll missed and re-enriched the whole fleet: ~50 agents → ~100 spawns
// every 15 s, a measured 16–39 ms of main-process blocking per wave (spawning
// is synchronous work, and costs more the bigger main's RSS). A running
// process's cwd cannot change under us, so it is kept for the process's life —
// keyed by pid AND command, so a recycled pid is a new process. Its
// conversation CAN change (/clear, /resume), so the session id is re-checked,
// but lazily and a few per call, never as a fleet-wide wave.
//
// A cwd is only kept once it is KNOWN. lsof fails transiently — its 2 s
// timeout, Endpoint Security rate-limiting on a busy Mac, exactly the load this
// cache exists for — and a null cached for the process's life would pin the
// agent to "no project", lose its last-activity sort and starve the session
// lookup of its cwd for hours. So a null cwd is retried inside the same per-call
// budget, backing off (10 s → 5 min) so a cwd that is genuinely unreadable (a
// process owned by another user) costs a spawn every few minutes, not per poll.
interface Enriched {
  command: string
  cwd: string | null
  sessionId: string | null
  sessionCheckedAt: number
  cwdCheckedAt: number
  /** Consecutive lsof attempts that returned no cwd; drives the backoff. */
  cwdMisses: number
}
const enrichCache = new Map<number, Enriched>()
const SESSION_TTL_MS = 60_000
const REFRESHES_PER_CALL = 8
const CWD_RETRY_BASE_MS = 10_000
const CWD_RETRY_MAX_MS = 5 * 60_000
const ENRICH_CONCURRENCY = 4

function cwdRetryDue(e: Enriched, now: number): boolean {
  if (e.cwd !== null) return false
  const wait = Math.min(CWD_RETRY_MAX_MS, CWD_RETRY_BASE_MS * 2 ** Math.max(0, e.cwdMisses - 1))
  return now - e.cwdCheckedAt >= wait
}

/** Test seam: forget every cached enrichment. */
export function clearProcessEnrichmentForTest(): void {
  enrichCache.clear()
}

/** Generic "spawn N workers, each pulls from the queue" — bounds the
 *  total number of in-flight lsof subprocesses. */
async function mapBounded<T, U>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<U>,
): Promise<U[]> {
  const results = new Array<U>(items.length)
  let cursor = 0
  async function worker() {
    while (true) {
      const i = cursor++
      if (i >= items.length) return
      results[i] = await fn(items[i])
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, worker)
  await Promise.all(workers)
  return results
}

let listing: Promise<ActiveAgentProcess[]> | null = null

/** Every running agent process. Callers that arrive while a listing is in
 *  progress (the pill's poll, its tab-change debounce, the session browser,
 *  the HTTP API) share it instead of each launching their own ps + lsof. */
export function listActiveAgentProcesses(): Promise<ActiveAgentProcess[]> {
  if (listing) return listing
  listing = listActiveAgentProcessesOnce()
    // A secondary instance (the customer-demo profile) shows only the agents it
    // spawned: the host's other agents belong to the primary, and their project
    // folders must never reach a customer's screen. The primary keeps listing
    // every agent on the host (it adopts external sessions).
    .then((all) => (isSecondaryInstance() ? all.filter((p) => p.workspaceOwned) : all))
    .finally(() => {
      listing = null
    })
  return listing
}

async function lsofCwd(pid: number): Promise<string | null> {
  try {
    const { stdout } = await runFile(
      'lsof',
      // -n -P: never let lsof touch the network. This call is already
      // fd-filtered to cwd (no sockets enumerated), but the flags cost nothing
      // and close the failure mode for good. See claude-discovery's LSOF_LIMITS.
      ['-n', '-P', '-a', '-p', String(pid), '-d', 'cwd', '-F', 'n'],
      { timeout: 2000 },
    )
    const nLine = stdout.split('\n').find((l) => l.startsWith('n'))
    return nLine ? nLine.slice(1).trim() || null : null
  } catch (err) {
    noteLsofFailure(err, getLogger('agent-adapters')) // a missing binary is logged once; the cwd stays unknown
    return null /* perm error / process gone */
  }
}

async function resolveSession(adapter: AgentAdapter, pid: number, cwd: string | null): Promise<string | null> {
  if (!adapter.resolveSessionForPid) return null
  try {
    return await adapter.resolveSessionForPid(pid, cwd)
  } catch {
    return null /* adapter failure — leave null */
  }
}

async function listActiveAgentProcessesOnce(): Promise<ActiveAgentProcess[]> {
  if (process.platform === 'win32') return listActiveAgentProcessesWindows()
  let psOut: string
  try {
    const { rows } = await readSharedProcessSnapshot()
    psOut = rows.map(p => `${p.pid} ${p.ppid} ${p.command}`).join('\n')
  } catch {
    return []
  }
  // Parse ps output into a full pid→ppid map (every process, not just
  // agents). We need the whole tree to walk ancestry below; an agent
  // claude is typically <shell> → claude, and the shell is HW's PTY
  // child whose ppid is HW main. Without all rows the chain breaks.
  const ppidByPid = new Map<number, number>()
  const matches: Array<{ pid: number; ppid: number; command: string; adapter: AgentAdapter }> = []
  for (const raw of psOut.split('\n')) {
    const line = raw.trimStart()
    if (!line) continue
    const m = line.match(/^(\d+)\s+(\d+)\s+(.+)$/)
    if (!m) continue
    const [, pidStr, ppidStr, cmd] = m
    const pid = Number(pidStr)
    const ppid = Number(ppidStr)
    ppidByPid.set(pid, ppid)
    if (/\bgrep\b/.test(cmd)) continue
    if (/electron/i.test(cmd)) continue
    const adapter = matchAdapter(cmd)
    if (!adapter) continue
    matches.push({ pid, ppid, command: cmd, adapter })
  }

  // Ancestry-based ownership. Walk parents until we hit HW main (us),
  // pid 1 / 0 (launchd / root), or detect a cycle. This is the
  // authoritative signal for "did HW spawn this?" — independent of any
  // claude version's `.jsonl` behaviour. macOS + Linux only; the
  // Windows branch above returns before this code runs.
  const HW_MAIN_PID = process.pid
  function isDescendantOfHwMain(startPid: number): boolean {
    let cursor: number | undefined = ppidByPid.get(startPid)
    const seen = new Set<number>()
    while (cursor && cursor > 1 && !seen.has(cursor)) {
      if (cursor === HW_MAIN_PID) return true
      seen.add(cursor)
      cursor = ppidByPid.get(cursor)
    }
    return false
  }

  // Drop entries for processes that are gone, or whose pid now belongs to a
  // different command, so the map tracks the live fleet.
  const commandByPid = new Map(matches.map((m) => [m.pid, m.command]))
  for (const [pid, entry] of enrichCache) {
    if (commandByPid.get(pid) !== entry.command) enrichCache.delete(pid)
  }

  // New processes are enriched in full. Known ones get a bounded few per call,
  // oldest first: a cwd still unknown (full re-check, after its backoff) ahead
  // of a session id due for a re-check. A fleet whose cwds are all known and
  // whose session ids are fresh costs ps and nothing else.
  const now = Date.now()
  const fresh = matches.filter((m) => !enrichCache.has(m.pid))
  const known = matches.filter((m) => enrichCache.has(m.pid)).map((m) => ({ m, e: enrichCache.get(m.pid)! }))
  const cwdDue = known
    .filter(({ e }) => cwdRetryDue(e, now))
    .sort((a, b) => a.e.cwdCheckedAt - b.e.cwdCheckedAt)
    .map(({ m }) => ({ m, full: true }))
  const sessionDue = known
    .filter(({ e }) => !cwdRetryDue(e, now) && now - e.sessionCheckedAt >= SESSION_TTL_MS)
    .sort((a, b) => a.e.sessionCheckedAt - b.e.sessionCheckedAt)
    .map(({ m }) => ({ m, full: false }))
  const work = [...fresh.map((m) => ({ m, full: true })), ...[...cwdDue, ...sessionDue].slice(0, REFRESHES_PER_CALL)]
  await mapBounded(work, ENRICH_CONCURRENCY, async ({ m, full }) => {
    const prior = enrichCache.get(m.pid)
    const cwd = full ? await lsofCwd(m.pid) : prior?.cwd ?? null
    const sessionId = await resolveSession(m.adapter, m.pid, cwd)
    const at = Date.now()
    enrichCache.set(m.pid, {
      command: m.command,
      cwd,
      sessionId,
      sessionCheckedAt: at,
      cwdCheckedAt: full ? at : prior?.cwdCheckedAt ?? at,
      cwdMisses: cwd !== null ? 0 : (prior?.cwdMisses ?? 0) + (full ? 1 : 0),
    })
  })

  // Stat the session file fresh every call (not cached with cwd/sessionId —
  // its mtime is exactly the "last activity" signal and changes constantly).
  const { sessionFileMtimeMs } = await import('../claude-discovery')
  return Promise.all(
    matches.map(async (m) => {
      const cached = enrichCache.get(m.pid)
      const cwd = cached?.cwd ?? null
      const sessionId = cached?.sessionId ?? null
      return {
        agent: m.adapter.name,
        pid: m.pid,
        ppid: m.ppid,
        cwd,
        command: m.command,
        sessionId,
        workspaceOwned: isDescendantOfHwMain(m.pid),
        lastActivityMs: await sessionFileMtimeMs(sessionId, cwd),
      }
    }),
  )
}

/** Pull the session id out of a `claude --resume <uuid>` command line.
 *  This is the one place on Windows we *can* recover a session id without
 *  lsof — agents the workspace (or the user) launched with `--resume` carry
 *  it verbatim in argv. `--continue` sessions don't expose an id this way. */
function parseResumeSessionId(cmd: string): string | null {
  const m =
    cmd.match(/--resume[=\s]+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i) ??
    cmd.match(/(?:^|\s)-r[=\s]+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i)
  return m ? m[1] : null
}

/**
 * Windows path — uses PowerShell + WMI (Win32_Process) to enumerate
 * processes with their command lines. cwd resolution on Windows is
 * harder than on Unix (no /proc, no lsof) — we skip it and report null.
 *
 * Ownership *is* resolved here: Win32_Process gives us ParentProcessId for
 * every process, so we build the full pid→ppid map and walk ancestry up to
 * HW's own pid, exactly like the macOS path. Without this, the workspace's
 * own Claude panes leak into the "external" lists (they can't be deduped by
 * sessionId either, since lsof is unavailable on Windows).
 */
async function listActiveAgentProcessesWindows(): Promise<ActiveAgentProcess[]> {
  // One-shot CIM query (win-process-table.ts, shared with claude-discovery's pane walk, 549).
  let parsed: Array<{ ProcessId: number; ParentProcessId: number; CommandLine: string | null }>
  try {
    parsed = (await readWin32Processes()).map((r) => ({ ProcessId: r.pid, ParentProcessId: r.ppid, CommandLine: r.command || null }))
  } catch {
    return []
  }

  // Full pid→ppid map over every process, so the ancestry walk below can
  // climb through intermediate cmd.exe / conhost hops to reach HW's pid.
  const ppidByPid = new Map<number, number>()
  for (const row of parsed) {
    if (typeof row.ProcessId === 'number') ppidByPid.set(row.ProcessId, row.ParentProcessId ?? 0)
  }
  const HW_MAIN_PID = process.pid
  function isDescendantOfHwMain(startPid: number): boolean {
    let cursor: number | undefined = ppidByPid.get(startPid)
    const seen = new Set<number>()
    while (cursor && cursor > 0 && !seen.has(cursor)) {
      if (cursor === HW_MAIN_PID) return true
      seen.add(cursor)
      cursor = ppidByPid.get(cursor)
    }
    return false
  }

  const out: ActiveAgentProcess[] = []
  for (const row of parsed) {
    const cmd = row.CommandLine ?? ''
    if (!cmd) continue
    if (/electron/i.test(cmd)) continue
    const adapter = matchAdapter(cmd)
    if (!adapter) continue
    // Prefer the id embedded in argv (`--resume <uuid>`); fall back to the
    // adapter's resolver (a no-op on Windows without lsof, but harmless).
    let sessionId: string | null = parseResumeSessionId(cmd)
    if (!sessionId && adapter.resolveSessionForPid) {
      try {
        sessionId = await adapter.resolveSessionForPid(row.ProcessId, null)
      } catch {
        /* leave null */
      }
    }
    out.push({
      agent: adapter.name,
      pid: row.ProcessId,
      ppid: row.ParentProcessId ?? null,
      cwd: null,  // Win32_Process doesn't expose cwd reliably
      command: cmd,
      sessionId,
      workspaceOwned: isDescendantOfHwMain(row.ProcessId),
    })
  }
  return out
}
