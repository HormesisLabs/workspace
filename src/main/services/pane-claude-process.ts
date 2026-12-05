/**
 * 277 r2 F1: is the Claude that ran a hook this pane's own top-level Claude, or one running under it?
 *
 * Every hook Claude runs carries CLAUDE_PID, the Claude process that ran it (measured on 2.1.287,
 * tmp/next191/277-hook-messaging/r2/probe/RESULT.txt). A `claude -p` that an agent starts with its Bash tool runs all of
 * Workspace's hooks too, with the pane's HORMESIS_PANE_ID inherited — its process sits UNDER the pane's Claude
 * (pane terminal → … → claude → zsh -c → claude). The pane's own Claude is the terminal's process itself or sits below
 * the terminal's shell with no other Claude in between; /clear and /resume keep that process.
 */
import { execFile } from 'child_process'
import { LSTART, lstartMs, readSharedProcessSnapshot } from './process-snapshot'
import { posix } from 'path'

/** `startedAt` (437 r7; 578 r2): the process's start time in ms, from `ps -o lstart`, on the census and on a pid-specific
 *  read alike. It is absolute (whole seconds), so one process reads the same on every read, however late `ps` ran.
 *  Absent when `ps` printed none. */
export interface ProcRow { pid: number; ppid: number; args: string; startedAt?: number }

/** `ps -A -o pid=,ppid=,args=` output → pid → row. */
export function parseProcessTable(out: string): Map<number, ProcRow> {
  const table = new Map<number, ProcRow>()
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (m) table.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), args: m[3] })
  }
  return table
}

/** `ps` prints POSIX paths. (No `ps`: readProcessTable rejects and the caller keeps the pid-only rules.) */
const base = (p: string) => posix.basename(p)

/** 437 r15: interpreters (and package runners) whose argv, not their executable, says what runs. */
const INTERPRETERS = new Set(['node', 'nodejs', 'bun', 'bunx', 'deno', 'npx', 'pnpx'])
/** The agent bin names, as a token's basename. */
const AGENT_BINS = new Map<string, 'claude' | 'codex'>([['claude', 'claude'], ['claude.js', 'claude'], ['codex', 'codex'], ['codex.js', 'codex']])
const AGENT_PACKAGES: ReadonlyArray<['claude' | 'codex', string]> = [['claude', '@anthropic-ai/claude-code'], ['codex', '@openai/codex']]

/** 437 r15: which agent CLI this command line runs, if any. By the executable: `claude` or a versioned native build
 *  (…/versions/2.1.287), `codex`, or a file inside the Claude or Codex package. A shell is judged by its executable only
 *  (a shell whose `-c` script mentions claude is not one). An interpreter (node/bun/deno/npx/bunx) is an agent when ANY
 *  token after it is a marker: a bin name (`claude`, `claude.js`, `codex`, `codex.js`) as its basename, or a Claude or
 *  Codex package path. No option parsing: this fails closed (an extra refusal for an odd non-agent node process in the
 *  pane's chain is acceptable; a misdelivery is not). */
export function agentKind(args: string): 'claude' | 'codex' | undefined {
  const argv = args.trim().split(/\s+/)
  const exe = argv[0] ?? ''
  const name = base(exe)
  if (name === 'claude' || /^\d+\.\d+\.\d+$/.test(name)) return 'claude'
  if (name === 'codex') return 'codex'
  for (const [kind, pkg] of AGENT_PACKAGES) if (exe.includes(pkg)) return kind
  if (!INTERPRETERS.has(name)) return undefined
  for (const token of argv.slice(1)) {
    for (const [kind, pkg] of AGENT_PACKAGES) if (token.includes(pkg)) return kind
    const bin = AGENT_BINS.get(base(token))
    if (bin) return bin
  }
  return undefined
}

/** Is this command line a Claude Code process? (`agentKind`) */
export function isClaudeCommand(args: string): boolean { return agentKind(args) === 'claude' }

/** 437 r13: a Codex CLI process? (`agentKind`) */
export function isCodexCommand(args: string): boolean { return agentKind(args) === 'codex' }

/** 'own': `claudePid` is the pane's top-level Claude (the terminal's process, or under it with no other Claude in
 *  between). 'nested': another Claude (r13: or Codex) runs above it, a link is missing, or it is not in this pane at all.
 *  437 r13: it judges whatever table it is given; ownership is granted only on a LIVE pid-specific read of the chain. */
export function paneClaudeVerdict(table: Map<number, ProcRow>, ptyPid: number, claudePid: number): 'own' | 'nested' {
  if (claudePid === ptyPid) return 'own'
  let pid = table.get(claudePid)?.ppid
  for (let steps = 0; pid !== undefined && pid > 1 && steps < 64; steps++) {
    const row = table.get(pid)
    if (!row) break
    if (agentKind(row.args)) return 'nested'
    if (pid === ptyPid) return 'own'
    pid = row.ppid
  }
  return 'nested'
}

/** One snapshot of the process table (~20 ms). Rejects if ps fails. By default the shared snapshot (a read in flight,
 *  or one under 1 s old); `fresh` = a read started after this call. 437 r8: `pids` = ONLY these processes, read for
 *  this call by small `ps -o pid=,ppid=,lstart=,command= -p <pid>` reads, one per pid in parallel (the identity check of a
 *  proven owner): never the
 *  shared snapshot, never the whole table. r14: it REJECTS on any nonzero `ps` exit or stderr, a pid that is gone
 *  included (no evidence is not evidence of absence to grant on). */
export async function readProcessTable(opts: { fresh?: boolean; pids?: readonly number[] } = {}): Promise<Map<number, ProcRow>> {
  if (opts.pids) return readPids(opts.pids)
  const { rows } = await readSharedProcessSnapshot(opts.fresh ? { fresh: true } : {})
  return new Map(rows.map(p => [p.pid, { pid: p.pid, ppid: p.ppid, args: p.command, ...(p.startedAt !== undefined ? { startedAt: p.startedAt } : {}) }]))
}

const PID_ROW = new RegExp(String.raw`^\s*(\d+)\s+(\d+)\s+(${LSTART})\s+(.*)$`)

/** Parse `ps -o pid=,ppid=,lstart=,command=` output, read with TZ=UTC (readPid). */
export function parsePidRows(out: string): Map<number, ProcRow> {
  const table = new Map<number, ProcRow>()
  for (const line of out.split('\n')) {
    const m = PID_ROW.exec(line)
    if (!m) continue
    const startedAt = lstartMs(m[3])
    table.set(+m[1], { pid: +m[1], ppid: +m[2], args: m[4].trim(), ...(startedAt !== undefined ? { startedAt } : {}) })
  }
  return table
}

function readPids(pids: readonly number[]): Promise<Map<number, ProcRow>> {
  const list = [...new Set(pids.filter(p => Number.isInteger(p) && p > 0))]
  // One `ps -p <pid>` per pid, in parallel: on macOS a single pid is ~3 ms, while a LIST of pids (`-p a,b` or `-p a -p b`)
  // makes ps walk every process (~120 ms at load 8; r8 bench-verdict.json).
  return Promise.all(list.map(readPid)).then(parts => new Map(parts.flatMap(t => [...t])))
}

function readPid(pid: number): Promise<Map<number, ProcRow>> {
  return new Promise((resolve, reject) => {
    // 452: TZ=UTC, so lstart never depends on the system's zone (parsePidRows reads it as UTC).
    execFile('ps', ['-o', 'pid=,ppid=,lstart=,command=', '-ww', '-p', String(pid)], { timeout: 5_000, maxBuffer: 1024 * 1024, env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }, (err, stdout, stderr) => {
      // r14: ANY nonzero exit or stderr rejects, whatever stdout holds (a pid that is gone exits 1: no evidence either).
      if (err || String(stderr ?? '').trim()) { reject(err ?? new Error(`ps -p ${pid}: ${String(stderr).trim()}`)); return }
      resolve(parsePidRows(String(stdout ?? '')))
    })
  })
}

/** 437 r8: a process as Workspace proved it: its pid, its parent and its start time (one link of a parent chain). */
export interface ProcIdentity { pid: number; ppid: number; startedAt?: number }

/** The chain from the hook's Claude up to the pane's terminal process, as this table shows it (claude first). */
export function ownerChain(table: Map<number, ProcRow>, ptyPid: number, claudePid: number): ProcIdentity[] {
  const chain: ProcIdentity[] = []
  let pid: number | undefined = claudePid
  for (let steps = 0; pid !== undefined && steps < 64; steps++) {
    const row = table.get(pid)
    if (!row) break
    chain.push({ pid: row.pid, ppid: row.ppid, ...(row.startedAt !== undefined ? { startedAt: row.startedAt } : {}) })
    if (pid === ptyPid) break
    pid = row.ppid
  }
  return chain
}

/** 437 r8: does this read show the same processes: every link present, with the same parent and start time?
 *  r15: EVERY link, the terminal included, needs a FINITE start time on both sides.
 *  578 r2: EQUAL start times, on the census compare too. The census used to estimate a start as its read time minus `etime`,
 *  which a late `ps` throws off, so it needed a tolerance; a tolerance is a window a reused pid can start inside. Both sides
 *  are absolute `lstart` reads now, so nothing is tolerated and a slow `ps` changes nothing. What is left is a pid reused
 *  under the same parent within one whole second. */
export function sameIdentity(chain: readonly ProcIdentity[], table: Map<number, ProcRow>): boolean {
  return identityMismatch(chain, table) === null
}

/** 578: which link of this read is not the chain's, in words for the log; null when every link is. */
export function identityMismatch(chain: readonly ProcIdentity[], table: Map<number, ProcRow>): string | null {
  if (!chain.length) return 'no chain to compare'
  for (const c of chain) {
    const row = table.get(c.pid)
    if (!row) return `pid ${c.pid} is gone`
    if (row.ppid !== c.ppid) return `pid ${c.pid} has parent ${row.ppid}, expected ${c.ppid}`
    const was = c.startedAt, now = row.startedAt
    if (was === undefined || now === undefined || !Number.isFinite(was) || !Number.isFinite(now)) return `pid ${c.pid} has no start time`
    if (now !== was) return `pid ${c.pid} started ${now - was} ms from the earlier read`
  }
  return null
}

/** 578: why a live read does not confirm the census's nominee, in words for the log; null when it does. */
export function censusMismatch(nominated: readonly ProcIdentity[], live: Map<number, ProcRow>, ptyPid: number, claudePid: number): string | null {
  const links = ownerChain(live, ptyPid, claudePid).length
  if (links !== nominated.length) return `${links} links, the census showed ${nominated.length}`
  return identityMismatch(nominated, live) ?? (paneClaudeVerdict(live, ptyPid, claudePid) === 'own' ? null : 'an agent runs above it')
}
