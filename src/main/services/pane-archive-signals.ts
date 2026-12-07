import { open, stat as fsStat } from 'fs/promises'

/**
 * Evidence signals for the pane archive GC.
 *
 * Archiving an agent pane kills its CLI and releases the PTY. That is only
 * safe for an agent that is genuinely parked: nothing running under it, and
 * nothing scheduled to wake it. Monitoring and loop agents look idle between
 * firings, so idleness alone must never be enough. This module answers three
 * narrow questions from the machine's own records:
 *
 *   1. Is anything live under the pane (ps)?
 *   2. Has the agent scheduled itself to wake up (Claude transcript)?
 *   3. Did its last message close out with a DELIVERED / NOT DELIVERED report?
 *
 * Every reader FAILS CLOSED: evidence we cannot read is reported as a reason to
 * keep, never as "no evidence". A wrongly kept pane costs one PTY; a wrongly
 * archived monitor silently stops watching.
 */

// ── 1. Process tree ──────────────────────────────────────────────────────────

export { parsePsRows } from './process-table'
export type { ProcessRow } from './process-table'
import type { MonitoringWait } from '../../shared/agent-busy'
import type { ProcessRow } from './process-table'
import { readSharedProcessSnapshot } from './process-snapshot'
import { programOf } from './process-program'

/** All ordinary readers share one snapshot; only a human Sleep may request fallback. */
export async function readProcessRows(opts: { fresh?: boolean; humanSleep?: boolean } = {}): Promise<ProcessRow[]> {
  return (await readSharedProcessSnapshot(opts)).rows
}

export interface ChildTask { pid: number; command: string }

/** Same word-boundary match as claude-discovery's AGENT_COMM: `comm` is argv[0]'s
 *  last component (or a truncated path), and a parent named claude-host must
 *  never be mistaken for the agent. */
const AGENT_COMM: Record<'claude' | 'codex', RegExp> = {
  claude: /(^|\/)claude(\s|$)/,
  codex: /(^|\/)codex(\s|$)/,
}

/** Claude's Bash tool runs every command as
 *  `/bin/zsh -c source ~/.claude/shell-snapshots/snapshot-zsh-….sh … && eval '<cmd>' < /dev/null && pwd -P >| …`. */
const SHELL_SNAPSHOT = /\/shell-snapshots\/snapshot-/
/**
 * KNOWN MCP server launches, matched on the command HEAD only — the executable
 * and its first non-flag argument (the script or package) — never on arbitrary
 * arguments: `vitest --watch mcp-server` or `rg mcp src` is work, not an MCP
 * server. Calibrated on every MCP process live on the fleet (Hormesis
 * `…/dist/mcp-server/server.js` from the repo and the app bundle) and every
 * configured server (`…/DomOrbit/mcp-server/.venv/bin/python3 server.py`,
 * `…/lograven-mcp`, `…/packages/mcp-code-scanner/dist/index.js`), plus the
 * common package shapes (`@modelcontextprotocol/server-*`, `@scope/mcp`,
 * `*-mcp`, `mcp-server-*`).
 */
const MCP_HEAD_PATTERNS: RegExp[] = [
  /\/mcp-server\//, // a path through an mcp-server directory
  /\/mcp-[\w.-]+\/(dist|build|lib|src|bin)\//, // a package dir like packages/mcp-code-scanner/dist/
  /(^|\/|\s)[\w.-]+-mcp(@[\w.^~-]+)?(\s|$)/, // lograven-mcp, chrome-devtools-mcp@latest
  /(^|\/|\s)mcp-server-[\w.-]+(@[\w.^~-]+)?(\s|$)/, // mcp-server-fetch
  /@modelcontextprotocol\/server-[\w.-]+/,
  /(^|\s)@[\w.-]+\/mcp(@[\w.^~-]+)?(\s|$)/, // @playwright/mcp
]

/** Package runners whose first non-flag argument is the thing launched. */
const LAUNCHERS = new Set(['npx', 'uvx', 'bunx', 'pipx', 'pnpx', 'dlx'])

/**
 * The part of a command line that names WHAT runs: the text before the first
 * flag (paths may contain spaces — `/Applications/Hormesis Workspace.app/…`),
 * or, for a package runner (`npx -y pkg`), the runner plus its first
 * non-flag argument. Arguments after that are never inspected.
 */
export function commandHead(command: string): string {
  const words = command.trim().split(/\s+/)
  const exe = words[0] ?? ''
  if (LAUNCHERS.has(exe.slice(exe.lastIndexOf('/') + 1))) {
    const pkg = words.slice(1).find((w) => !w.startsWith('-'))
    return pkg ? `${exe} ${pkg}` : exe
  }
  const flag = words.findIndex((w, i) => i > 0 && w.startsWith('-'))
  return (flag < 0 ? words : words.slice(0, flag)).join(' ')
}

/** Is this command a known MCP server launch? */
export function isKnownMcpServer(command: string): boolean {
  const head = commandHead(command)
  return MCP_HEAD_PATTERNS.some((re) => re.test(head))
}
/** Codex's own sandboxed code-mode helper: one per codex process, observed as a
 *  direct child with no descendants (`…/codex/<ver>/bin/codex-code-mode-host`). */
const CODEX_HELPER = /(^|\/)codex-[\w-]*host(\s|$)/
const TASK_COMMAND_MAX = 160
/** Workspace's wake poll as Claude runs it: `<node> "<userData>/hook-toast.js" poll`, directly or under `sh -c`
 *  (claude-config buildHookCommand). Our script name AND the `poll` kind: every other hook-toast kind stays work. */
const WAKE_POLL = /(^|[\s/"'])hook-toast\.js["']?\s+poll(["'\s]|$)/

/**
 * Is this direct child of the agent the CLI's own plumbing rather than work?
 * Plumbing: Claude's sleep inhibitor (`caffeinate -i -t 300`), MCP servers
 * (incl. the Hormesis `mcp-server/server.js`), codex's code-mode host. A Bash
 * tool wrapper is ALWAYS work, even when the command mentions "mcp" — matching
 * the MCP pattern against an arbitrary shell command would wave through
 * exactly the background task this signal exists to catch.
 *
 * Deliberately NOT plumbing: hook and statusline commands (e.g. a plugin's
 * `python3 …/hooks/*.py`). They are short-lived and indistinguishable from real
 * work by argv, so they count as a task for the sweep they overlap — a keep,
 * the safe direction.
 */
/** 315: Workspace's own hook script (hook-toast.js, installed by applyWorkspaceHooks): its `poll` child waits for agent
 *  messages for as long as the agent is idle (277). It is Workspace's plumbing, never the agent's monitor or loop. */
export const WORKSPACE_HOOK_SCRIPT = /(?:^|\s)\S*[\\/]hook-toast\.js(?:\s|$)/
export function isWorkspaceHook(command: string): boolean { return WORKSPACE_HOOK_SCRIPT.test(command) }

function isAgentPlumbing(row: ProcessRow, agent: 'claude' | 'codex', platform: NodeJS.Platform): boolean {
  if (SHELL_SNAPSHOT.test(row.command)) return false
  // 267 merge (315 × 324): only the wake POLL is plumbing (324's WAKE_POLL also matches the quoted `sh -c` form Claude
  // really runs); every other hook-toast kind stays work, a keep, the safe direction.
  if (agent === 'claude' && WAKE_POLL.test(row.command)) return true
  if (basename(programOf(row, platform)) === 'caffeinate') return true
  if (isKnownMcpServer(row.command)) return true
  if (agent === 'codex' && (CODEX_HELPER.test(row.comm) || CODEX_HELPER.test(programOf(row, platform)) || CODEX_HELPER.test(firstWord(row.command)))) return true
  return false
}

/**
 * The agent CLI's live background work: descendants of the agent process that
 * are NOT the CLI's own plumbing. Only the top-most process of each subtree is
 * reported (a Bash wrapper and the `sleep 90` inside it are one task).
 *
 * No agent under the shell → `{ agentPid: null, tasks: [] }`. That is NOT proof
 * of idleness: the caller may treat it as "no child evidence" only for a pane
 * that is not supposed to have a live agent (already exited / never started);
 * for a pane that should be running one, a missing agent is its own anomaly.
 * Note a foreground Bash tool call is indistinguishable from a background one;
 * a working agent is excluded elsewhere by its live state.
 */
export function agentChildTasks(rows: ProcessRow[], shellPid: number, agent: 'claude' | 'codex', platform: NodeJS.Platform = process.platform): { agentPid: number | null; tasks: ChildTask[] } {
  const children = childrenOf(rows)
  const isAgent = (r: ProcessRow): boolean => AGENT_COMM[agent].test(programOf(r, platform))
  // A pane whose shell exec'd the agent has the agent AS its root process.
  const root = processIndex(rows).byPid.get(shellPid)
  const agentRow = root && isAgent(root) ? root : findDescendant(children, shellPid, isAgent)
  if (!agentRow) return { agentPid: null, tasks: [] }
  const tasks: ChildTask[] = []
  // Plumbing subtrees (an MCP server's own children, e.g. a browser it drives)
  // are skipped whole; the first non-plumbing process of a branch is the task.
  for (const child of children.get(agentRow.pid) ?? []) {
    if (isAgentPlumbing(child, agent, platform)) continue
    tasks.push({ pid: child.pid, command: taskCommand(child) })
  }
  return { agentPid: agentRow.pid, tasks }
}

/**
 * EVERYTHING live under an agent pane's shell, split in two:
 *  - `agentTasks`: the agent's own background work (agentChildTasks);
 *  - `shellTasks`: anything else in the shell's subtree — a `vite` or `tail -f`
 *    the human runs beside the agent, or left running after the agent exited.
 * With no agent process, every live descendant of the shell is a shell task.
 * The agent itself and its plumbing are never tasks.
 */
export function paneProcessTasks(rows: ProcessRow[], shellPid: number, agent: 'claude' | 'codex', platform: NodeJS.Platform = process.platform): { agentPid: number | null; agentTasks: ChildTask[]; shellTasks: ChildTask[] } {
  const { agentPid, tasks: agentTasks } = agentChildTasks(rows, shellPid, agent, platform)
  if (agentPid === shellPid) return { agentPid, agentTasks, shellTasks: [] }
  const children = childrenOf(rows)
  const shellTasks: ChildTask[] = []
  // Walk down from the shell; the agent's own subtree is accounted above. A
  // process that is merely an ancestor of the agent (e.g. `exec`-less wrapper
  // shells) is not a task itself — descend through it.
  const walk = (pid: number) => {
    for (const child of children.get(pid) ?? []) {
      if (child.pid === agentPid) continue
      if (agentPid !== null && isAncestorOf(children, child.pid, agentPid)) { walk(child.pid); continue }
      shellTasks.push({ pid: child.pid, command: taskCommand(child) })
    }
  }
  walk(shellPid)
  return { agentPid, agentTasks, shellTasks }
}

function isAncestorOf(children: Map<number, ProcessRow[]>, pid: number, target: number): boolean {
  return findDescendant(children, pid, (r) => r.pid === target) !== null
}

/** A plain shell pane running something (dev server, tail, watcher): any live
 *  descendant of the shell, reported at the top of each subtree. */
export function shellChildTasks(rows: ProcessRow[], shellPid: number): ChildTask[] {
  return (childrenOf(rows).get(shellPid) ?? []).map((r) => ({ pid: r.pid, command: taskCommand(r) }))
}

// A ps result is an immutable snapshot. Index it once for the entire fleet;
// a WeakMap releases indexes as soon as the snapshot's readers release it.
const processIndexes = new WeakMap<ProcessRow[], { children: Map<number, ProcessRow[]>; byPid: Map<number, ProcessRow> }>()
function processIndex(rows: ProcessRow[]) {
  const hit = processIndexes.get(rows)
  if (hit) return hit
  const m = new Map<number, ProcessRow[]>()
  const byPid = new Map<number, ProcessRow>()
  for (const r of rows) {
    byPid.set(r.pid, r)
    if (r.pid === r.ppid) continue // pid 0 / launchd self-parenting
    const arr = m.get(r.ppid)
    if (arr) arr.push(r)
    else m.set(r.ppid, [r])
  }
  const index = { children: m, byPid }
  processIndexes.set(rows, index)
  return index
}

function childrenOf(rows: ProcessRow[]): Map<number, ProcessRow[]> {
  return processIndex(rows).children
}

/** Breadth-first so the shallowest match wins: a `claude -p` a tool spawned
 *  deeper in the tree is never picked over the pane's own agent. */
function findDescendant(children: Map<number, ProcessRow[]>, root: number, match: (r: ProcessRow) => boolean): ProcessRow | null {
  const queue: number[] = [root]
  const seen = new Set<number>([root])
  for (let i = 0; i < queue.length; i++) {
    for (const k of children.get(queue[i]) ?? []) {
      if (seen.has(k.pid)) continue
      seen.add(k.pid)
      if (match(k)) return k
      queue.push(k.pid)
    }
  }
  return null
}

/** Human evidence for a task: the eval'd command for a Bash tool wrapper (the
 *  snapshot/setopt boilerplate says nothing), the full command otherwise. */
function taskCommand(row: ProcessRow): string {
  const cmd = SHELL_SNAPSHOT.test(row.command) ? extractEvalCommand(row.command) ?? row.command : row.command || row.comm
  return truncate(cmd.replace(/\\0?1[12]/g, ' ').replace(/\s+/g, ' ').trim(), TASK_COMMAND_MAX)
}

/** The body of `eval '…'`, undoing the `'"'"'` / `'\''` quote splicing. ps
 *  renders newlines as `\012`; the caller flattens those. */
export function extractEvalCommand(command: string): string | null {
  const start = command.indexOf("eval '")
  if (start < 0) return null
  let out = ''
  for (let i = start + 6; i < command.length; i++) {
    const ch = command[i]
    if (ch !== "'") { out += ch; continue }
    if (command.startsWith(`'"'"'`, i)) { out += "'"; i += 4; continue }
    if (command.startsWith(`'\\''`, i)) { out += "'"; i += 3; continue }
    return out
  }
  return out // unterminated (truncated argv): best effort
}

function basename(p: string): string {
  const i = p.lastIndexOf('/')
  return i < 0 ? p : p.slice(i + 1)
}

function firstWord(s: string): string {
  const m = /^\S+/.exec(s)
  return m ? m[0] : ''
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`
}

// ── 2. Scheduled self-wakeups (Claude transcript) ────────────────────────────

/** A ScheduleWakeup fired a moment late is still the same wakeup. */
const WAKEUP_GRACE_MS = 2 * 60_000
/** Claude's session crons: "Session-only … Auto-expires after 7 days" (CronCreate result text). */
const CRON_MAX_AGE_MS = 7 * 24 * 60 * 60_000
/** Periodic rule: spacing within ±50% of the scheduled delay. */
const PERIODIC_TOLERANCE = 0.5
const WAKEUP_HISTORY = 16
/** Calls awaiting their tool_result. Effects are applied at tool_use time, so
 *  evicting one only loses a refinement (real job id, exact due time). */
const PENDING_CALLS_MAX = 64
const NOTIFICATION_END = new Set(['completed', 'failed', 'killed', 'stopped'])

interface Wakeup { at: number | null; delaySeconds: number; dueAt: number | null; toolUseId: string }
interface CronJob { key: string; cron: string; recurring: boolean; createdAt: number | null }
interface MonitorTask { key: string; startedAt: number | null; timeoutMs: number | null; description: string }
type ScheduleTool = 'ScheduleWakeup' | 'CronCreate' | 'Monitor'

export interface ScheduleState {
  /** tool_use id → schedule call whose tool_result hasn't been seen yet. */
  pendingCalls: Map<string, { name: ScheduleTool; key: string }>
  /** Successful wakeups since the last `stop:true`, oldest first (bounded). */
  wakeups: Wakeup[]
  /** Cron jobs by id (provisionally `call:<toolUseId>` until the result names it). */
  crons: Map<string, CronJob>
  /** Monitors by task id (provisionally `call:<toolUseId>`). */
  monitors: Map<string, MonitorTask>
  /** /loop mode start, null when off. */
  loopSince: number | null
  /** A Monitor or /loop used in the latest turn, even if it has since expired. */
  lastTurnMonitor?: boolean
  /** Last timestamp seen — stands in for a record that lacks one. */
  lastTs: number | null
  lines: number
  unparseable: number
}

export function emptyScheduleState(): ScheduleState {
  return { pendingCalls: new Map(), wakeups: [], crons: new Map(), monitors: new Map(), loopSince: null, lastTs: null, lines: 0, unparseable: 0 }
}

/** Cheap substring gate: a line with none of these can't change the state
 *  (tool_result lines are matched separately by their pending tool_use id). */
const PREFILTER = ['"ScheduleWakeup"', '"CronCreate"', '"CronDelete"', '"Monitor"', '"TaskStop"', 'task-notification', '/loop', 'autonomous-loop']

/**
 * Feed complete transcript lines. Incremental: call again with the next lines.
 *
 * Only real records count — a `tool_use` item in an assistant message, a
 * `tool_result` for a call we saw, a human/queued prompt. Tool names also
 * appear inside prompt snapshots, skill listings and tool results that quote
 * a transcript; those are other record types or other content-item types and
 * are ignored structurally, not by substring.
 */
export function scanScheduleLines(state: ScheduleState, lines: string[]): ScheduleState {
  for (const line of lines) {
    if (line.trim() === '') continue
    state.lines++
    const userPrompt = /"type"\s*:\s*"user"/.test(line) && !/"type"\s*:\s*"tool_result"/.test(line)
    if (!PREFILTER.some((k) => line.includes(k)) && !mentionsPendingCall(state, line) && !userPrompt) continue
    let rec: any
    try {
      rec = JSON.parse(line)
    } catch {
      state.unparseable++ // a torn last line is normal
      continue
    }
    if (!rec || typeof rec !== 'object') continue
    const ts = parseTs(rec.timestamp)
    if (ts !== null) state.lastTs = ts
    const at = ts ?? state.lastTs
    if (rec.type === 'assistant') scanAssistant(state, rec, at)
    else if (rec.type === 'user') scanUser(state, rec, at)
    else if (rec.type === 'queue-operation' && typeof rec.content === 'string') scanPromptText(state, rec.content, at, false)
  }
  return state
}

function mentionsPendingCall(state: ScheduleState, line: string): boolean {
  if (state.pendingCalls.size === 0 || !line.includes('"tool_use_id"')) return false
  for (const id of state.pendingCalls.keys()) if (line.includes(id)) return true
  return false
}

function scanAssistant(state: ScheduleState, rec: any, at: number | null): void {
  const content = rec.message?.content
  if (!Array.isArray(content)) return
  for (const item of content) {
    if (item?.type !== 'tool_use' || typeof item.id !== 'string') continue
    const input = item.input && typeof item.input === 'object' ? item.input : {}
    switch (item.name) {
      case 'ScheduleWakeup': {
        if (input.stop === true) {
          // "Loop stopped — cancelled N pending wakeup(s)": ends loop mode and
          // every pending wakeup, and resets the periodic history.
          state.wakeups = []
          state.loopSince = null
          break
        }
        const delaySeconds = Number(input.delaySeconds)
        if (!Number.isFinite(delaySeconds) || delaySeconds < 0) break
        // An autonomous /loop re-arms itself with the sentinel as its prompt.
        if (typeof input.prompt === 'string' && input.prompt.includes('<<autonomous-loop')) {
          state.lastTurnMonitor = true
          if (state.loopSince === null) state.loopSince = at
        }
        state.wakeups.push({ at, delaySeconds, dueAt: at === null ? null : at + delaySeconds * 1000, toolUseId: item.id })
        if (state.wakeups.length > WAKEUP_HISTORY) state.wakeups.shift()
        trackCall(state, item.id, 'ScheduleWakeup', item.id)
        break
      }
      case 'CronCreate': {
        const key = `call:${item.id}`
        state.crons.set(key, { key, cron: String(input.cron ?? '?'), recurring: input.recurring !== false, createdAt: at })
        trackCall(state, item.id, 'CronCreate', key)
        break
      }
      case 'CronDelete':
        if (typeof input.id === 'string') state.crons.delete(input.id)
        break
      case 'Monitor': {
        state.lastTurnMonitor = true
        const key = `call:${item.id}`
        const t = Number(input.timeout_ms ?? input.timeout)
        const timeoutMs = input.persistent === true || !Number.isFinite(t) || t <= 0 ? null : t
        state.monitors.set(key, { key, startedAt: at, timeoutMs, description: String(input.description ?? input.command ?? '') })
        trackCall(state, item.id, 'Monitor', key)
        break
      }
      case 'TaskStop': {
        const id = input.task_id ?? input.shell_id
        if (typeof id === 'string') state.monitors.delete(id)
        break
      }
    }
  }
}

function trackCall(state: ScheduleState, toolUseId: string, name: ScheduleTool, key: string): void {
  state.pendingCalls.set(toolUseId, { name, key })
  if (state.pendingCalls.size > PENDING_CALLS_MAX) state.pendingCalls.delete(state.pendingCalls.keys().next().value as string)
}

function scanUser(state: ScheduleState, rec: any, at: number | null): void {
  const content = rec.message?.content
  const prompt = typeof content === 'string' ? content : Array.isArray(content) && !content.some((i: any) => i?.type === 'tool_result')
    ? content.filter((i: any) => i?.type === 'text').map((i: any) => i.text).join('\n') : ''
  if (prompt && rec.isMeta !== true && !prompt.includes('<task-notification>')) state.lastTurnMonitor = false
  if (typeof content === 'string') {
    scanPromptText(state, content, at, rec.isMeta === true)
    return
  }
  if (!Array.isArray(content)) return
  for (const item of content) {
    if (item?.type === 'text' && typeof item.text === 'string') scanPromptText(state, item.text, at, rec.isMeta === true)
    else if (item?.type === 'tool_result' && typeof item.tool_use_id === 'string') applyResult(state, item, rec.toolUseResult)
  }
}

/** A human/queued prompt: /loop entry, or a task-notification ending a monitor. */
function scanPromptText(state: ScheduleState, text: string, at: number | null, isMeta: boolean): void {
  if (!isMeta && text.includes('<command-name>/loop</command-name>')) {
    state.lastTurnMonitor = true
    if (state.loopSince === null) state.loopSince = at
  }
  if (!text.includes('<task-notification>')) return
  const blocks = text.match(/<task-notification>[\s\S]*?(<\/task-notification>|$)/g) ?? []
  for (const b of blocks) {
    const id = /<task-id>([^<]+)<\/task-id>/.exec(b)?.[1]
    if (!id) continue
    const status = /<status>([^<]+)<\/status>/.exec(b)?.[1]
    if ((status && NOTIFICATION_END.has(status)) || /<event>\[Monitor timed out/.test(b)) state.monitors.delete(id)
  }
}

function applyResult(state: ScheduleState, item: any, structured: any): void {
  const call = state.pendingCalls.get(item.tool_use_id)
  if (!call) return
  state.pendingCalls.delete(item.tool_use_id)
  const text = resultText(item.content)
  const failed = item.is_error === true || text.trimStart().startsWith('<tool_use_error>')
  const s = structured && typeof structured === 'object' ? structured : {}
  if (call.name === 'ScheduleWakeup') {
    const idx = state.wakeups.findIndex((w) => w.toolUseId === item.tool_use_id)
    if (idx < 0) return
    if (failed) { state.wakeups.splice(idx, 1); return }
    // The harness reports the exact (clamped) fire time; prefer it.
    if (typeof s.scheduledFor === 'number' && s.scheduledFor > 0) state.wakeups[idx].dueAt = s.scheduledFor
    if (typeof s.clampedDelaySeconds === 'number' && s.clampedDelaySeconds > 0) state.wakeups[idx].delaySeconds = s.clampedDelaySeconds
    return
  }
  if (call.name === 'CronCreate') {
    const job = state.crons.get(call.key)
    if (!job) return
    state.crons.delete(call.key)
    if (failed) return
    // "Scheduled recurring job b69b5fbb (…)" / "Scheduled one-shot task c5f36212 (…)"
    const id = typeof s.id === 'string' ? s.id : /\b(?:job|task) ([0-9a-f]{6,})\b/.exec(text)?.[1]
    const key = id ?? call.key
    const recurring = typeof s.recurring === 'boolean' ? s.recurring : /one-shot/.test(text) ? false : job.recurring
    state.crons.set(key, { ...job, key, recurring })
    return
  }
  const mon = state.monitors.get(call.key)
  if (!mon) return
  state.monitors.delete(call.key)
  if (failed) return
  // "Monitor started (task b5nk0v8ra, timeout 1800000ms)" / "(task X, persistent — runs until TaskStop or session end)"
  const id = typeof s.taskId === 'string' ? s.taskId : /\(task ([\w-]+)/.exec(text)?.[1]
  const key = id ?? call.key
  let timeoutMs = mon.timeoutMs
  if (s.persistent === true || /persistent/.test(text)) timeoutMs = null
  else if (typeof s.timeoutMs === 'number' && s.timeoutMs > 0) timeoutMs = s.timeoutMs
  else {
    const m = /timeout (\d+)ms/.exec(text)
    if (m) timeoutMs = Number(m[1])
  }
  state.monitors.set(key, { ...mon, key, timeoutMs })
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((c: any) => (c?.type === 'text' && typeof c.text === 'string' ? c.text : '')).join('\n')
}

function parseTs(v: unknown): number | null {
  if (typeof v !== 'string') return null
  const t = Date.parse(v)
  return Number.isFinite(t) ? t : null
}

/** 315: the schedule evidence of a pane with NO transcript (none at its path / no conversation id). These two texts,
 *  alone, are what `force` (315 (5)) may waive; an existing transcript that cannot be read never is. */
export const SCHEDULE_NO_TRANSCRIPT = 'transcript not found; cannot prove no schedule'
export const SCHEDULE_NO_CONVERSATION = 'no conversation id; cannot prove no schedule'

export interface ScheduleEvidence {
  /** 599: structured observation for cost warnings, never inferred from display copy. */
  polling?: { intervalSeconds: number | null; observedAt: number; loop: boolean }
  /** Safe fallback after process reads fail: no registered cron or last-turn Monitor/loop. */
  processFallbackSafe?: boolean
  active: boolean
  evidence: string[]
  /** The transcript was missing or unreadable: `active` is the fail-closed
   *  answer, not evidence. Display (D30 "Monitoring") must not claim it. */
  unreadable?: true
  /** 422, display only (`opts.display`): what the active schedule is, in the card's fixed vocabulary. */
  waits?: MonitoringWait[]
  /** 315: there is no transcript at all (no conversation id, or no file at its path) — as opposed to one that could
   *  not be read. Claude writes it at its first turn, so a missing one means no turn has run (or it is elsewhere). */
  missing?: true
}

/**
 * 315: a graph node pane whose run is OVER, whose brief never reached it (the run never recorded `briefedAt`) and whose
 * transcript does not exist ran no turn under the graph: no tool call, so no ScheduleWakeup, CronCreate, Monitor or
 * /loop. The fail-closed "cannot prove no schedule" does not hold it. A briefed node, a live run, or a transcript that
 * exists but cannot be read keeps the old fail-closed answer.
 */
export function neverStartedNodeSchedule(ev: ScheduleEvidence, node: { over: boolean; briefed: boolean } | null): ScheduleEvidence {
  if (!ev.missing || !node?.over || node.briefed) return ev
  return { active: false, evidence: [] }
}

export interface ScheduleEvidenceOptions {
  /** Include structured observations for the expensive-polling warning. */
  polling?: true
  /** Count only schedules created at or after this time (ms). Claude's
   *  wakeups, session crons and Monitors die with its process, so for "is it
   *  monitoring NOW" only those made since the current process started are
   *  real; items with no timestamp are dropped. Archive keeps omit this and
   *  stay fail-closed. */
  sinceMs?: number
  /** 422: judge for DISPLAY ("is it monitoring NOW"), not for the archive keep. A wakeup is over the moment it is due
   *  (when it fires the agent is working, and when its turn ends with nothing re-armed nothing will wake it), so no
   *  grace, no "woken periodically" guess and no /loop guess. Crons and Monitors count as in the keep. The answer
   *  also names what is armed (`waits`). */
  display?: true
}

/** A copy of `state` holding only schedules created at or after `sinceMs`. */
function scheduleStateSince(state: ScheduleState, sinceMs: number): ScheduleState {
  const after = (t: number | null) => t !== null && t >= sinceMs
  return {
    ...state,
    wakeups: state.wakeups.filter((w) => after(w.at)),
    crons: new Map([...state.crons].filter(([, j]) => after(j.createdAt))),
    monitors: new Map([...state.monitors].filter(([, m]) => after(m.startedAt))),
    loopSince: after(state.loopSince) ? state.loopSince : null,
  }
}

/**
 * Judge the parsed schedule at `now`. Active when any of:
 * - an unexpired ScheduleWakeup (due + 2 min grace > now);
 * - a CronCreate job not deleted (recurring: until the harness's 7-day expiry;
 *   one-shot: until its fire time when the cron pins one, else same expiry);
 * - a Monitor not stopped / completed / timed out;
 * - /loop mode, until `stop:true` or no loop wakeup for 2× its last delay;
 * - periodic wakeups: ≥2 calls spaced roughly their delay, and the last due
 *   time + one interval hasn't passed.
 * An unknown time (record without a timestamp) is never treated as expired.
 */
export function scheduleEvidence(state: ScheduleState, now: number, opts: ScheduleEvidenceOptions = {}): ScheduleEvidence {
  if (opts.sinceMs !== undefined) state = scheduleStateSince(state, opts.sinceMs)
  const evidence: string[] = []
  const display = opts.display === true, waits = new Set<MonitoringWait>()
  const grace = display ? 0 : WAKEUP_GRACE_MS

  const last = state.wakeups[state.wakeups.length - 1]
  for (const w of state.wakeups) {
    if (w.dueAt === null) { if (!display) evidence.push('ScheduleWakeup at unknown time; cannot prove it fired') }
    else if (w.dueAt + grace > now) { evidence.push(`ScheduleWakeup due ${clock(w.dueAt)} (${relative(w.dueAt, now)})`); waits.add('scheduled-check') }
  }

  for (const job of state.crons.values()) {
    const label = job.key.startsWith('call:') ? `CronCreate (${job.cron}) awaiting its job id` : `CronCreate job ${job.key} (${job.cron}) not deleted`
    if (job.createdAt === null) { evidence.push(label); waits.add('scheduled-check'); continue }
    if (now - job.createdAt > CRON_MAX_AGE_MS) continue
    if (!job.recurring) {
      const fireAt = oneShotFireTime(job.cron, job.createdAt)
      if (fireAt !== null && fireAt + grace <= now) continue
      evidence.push(fireAt !== null ? `${label}; one-shot fires ${clock(fireAt)} (${relative(fireAt, now)})` : label)
      waits.add('scheduled-check')
      continue
    }
    evidence.push(label)
    waits.add('scheduled-check')
  }

  for (const mon of state.monitors.values()) {
    if (mon.startedAt !== null && mon.timeoutMs !== null && mon.startedAt + mon.timeoutMs <= now) continue
    const id = mon.key.startsWith('call:') ? '(awaiting task id)' : mon.key
    const started = mon.startedAt === null ? 'at unknown time' : `started ${clock(mon.startedAt)}`
    evidence.push(`Monitor ${id} ${started} not stopped${mon.description ? `: ${truncate(mon.description, 80)}` : ''}`)
    waits.add('background-task')
  }
  // 422: for display the rest is guesswork about a wakeup that has already passed.
  if (display) return { active: evidence.length > 0, evidence, waits: [...waits].sort() }

  let loop = false
  if (state.loopSince !== null) {
    const loopWakeups = state.wakeups.filter((w) => w.at !== null && w.at >= state.loopSince!)
    const lastLoop = loopWakeups[loopWakeups.length - 1]
    // No wakeup yet: the first iteration may still be running (or the loop is
    // cron-paced, which the cron rule covers) — keep.
    const expired = lastLoop !== undefined && lastLoop.at! + 2 * lastLoop.delaySeconds * 1000 + WAKEUP_GRACE_MS <= now
    if (!expired) { loop = true; evidence.push(`/loop mode since ${clock(state.loopSince)}`) }
  }

  const run = periodicRun(state.wakeups)
  if (run >= 2 && last.dueAt !== null && last.dueAt + last.delaySeconds * 1000 > now) {
    evidence.push(`woken periodically: ${run} wakeups ~${duration(last.delaySeconds * 1000)} apart`)
  }

  const recent = last?.at != null && last.at <= now && now - last.at < 3_600_000
  const polling = recent ? { intervalSeconds: last.delaySeconds, observedAt: last.at!, loop }
    : loop && state.loopSince! <= now ? { intervalSeconds: null, observedAt: state.loopSince!, loop: true } : undefined
  return { active: evidence.length > 0, evidence, ...(opts.polling && polling ? { polling } : {}), ...(state.unparseable === 0 && state.crons.size === 0 && !state.lastTurnMonitor && evidence.length === 0 ? { processFallbackSafe: true } : {}) }
}

/** Length of the trailing run of wakeups each spaced ≈ the previous one's delay. */
function periodicRun(wakeups: Wakeup[]): number {
  let run = 1
  for (let i = wakeups.length - 1; i > 0; i--) {
    const prev = wakeups[i - 1]
    const cur = wakeups[i]
    if (prev.at === null || cur.at === null || prev.delaySeconds <= 0) break
    const expected = prev.delaySeconds * 1000
    if (Math.abs(cur.at - prev.at - expected) > expected * PERIODIC_TOLERANCE) break
    run++
  }
  return wakeups.length === 0 ? 0 : run
}

/** A one-shot cron pins a single minute: `M H DoM Mon *` with plain numbers
 *  (the harness schedules in local time). The first such time at or after
 *  creation, or null when the expression has wildcards/lists. */
function oneShotFireTime(cron: string, createdAt: number): number | null {
  const f = cron.trim().split(/\s+/)
  if (f.length !== 5 || !f.slice(0, 4).every((x) => /^\d+$/.test(x))) return null
  const [min, hour, dom, mon] = f.slice(0, 4).map(Number)
  const year = new Date(createdAt).getFullYear()
  for (const y of [year, year + 1]) {
    const t = new Date(y, mon - 1, dom, hour, min).getTime()
    if (t >= createdAt - 60_000) return t
  }
  return null
}

function clock(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function duration(ms: number): string {
  const m = Math.round(Math.abs(ms) / 60_000)
  if (m < 1) return `${Math.round(Math.abs(ms) / 1000)}s`
  if (m < 120) return `${m}m`
  const h = Math.round(m / 60)
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`
}

function relative(at: number, now: number): string {
  return at >= now ? `in ${duration(at - now)}` : `${duration(now - at)} ago`
}

interface StatResult { size: number; mtimeMs: number; ino?: number }
interface ReaderDeps {
  stat?: (p: string) => Promise<StatResult>
  readRange?: (p: string, start: number, end: number) => Promise<string>
  maxEntries?: number
  /** Bytes per read (default 4 MB); exposed so tests can exercise chunk boundaries. */
  chunkBytes?: number
}
interface ReaderEntry { size: number; mtimeMs: number; ino?: number; offset: number; state: ScheduleState }

const READ_CHUNK_BYTES = 4 * 1024 * 1024

/**
 * Incremental, cached reader. Keyed by path; remembers byte offset + size +
 * mtime and parse state, rescans only appended bytes; restarts from 0 if the
 * file shrank or was replaced.
 *
 * The offset only ever advances past a newline: the unterminated tail (a
 * record Claude is still writing) is re-read next time rather than parsed torn.
 * A read chunk that ends mid-codepoint only garbles bytes after its last
 * newline, which are exactly the bytes not consumed.
 */
export class TranscriptScheduleReader {
  private readonly stat: (p: string) => Promise<StatResult>
  private readonly readRange: (p: string, start: number, end: number) => Promise<string>
  private readonly maxEntries: number
  private readonly chunkBytes: number
  private readonly entries = new Map<string, ReaderEntry>()
  /** Per-path serialization: two sweeps reading one transcript must not both
   *  apply the same appended lines to the shared state. */
  private readonly inflight = new Map<string, Promise<unknown>>()

  constructor(deps: ReaderDeps = {}) {
    this.stat = deps.stat ?? defaultStat
    this.readRange = deps.readRange ?? defaultReadRange
    this.maxEntries = Math.max(1, deps.maxEntries ?? 512)
    this.chunkBytes = Math.max(1, deps.chunkBytes ?? READ_CHUNK_BYTES)
  }

  /** path null/unresolvable → active (fail closed). Read error → active with the error. */
  evidenceFor(path: string | null, now: number, opts: ScheduleEvidenceOptions = {}): Promise<ScheduleEvidence> {
    if (!path) return Promise.resolve({ active: true, unreadable: true, missing: true, evidence: [SCHEDULE_NO_TRANSCRIPT] })
    const prev = this.inflight.get(path) ?? Promise.resolve()
    const next = prev.catch(() => undefined).then(() => this.refresh(path, now, opts))
    this.inflight.set(path, next)
    const clear = (): void => { if (this.inflight.get(path) === next) this.inflight.delete(path) }
    next.then(clear, clear)
    return next
  }

  /** 422: the answer at `now` from what was last read, with no file access; null when this path was never read (or its
   *  entry was dropped). Time alone ends a wakeup, so the display re-judges every refresh, not only when it re-reads. */
  cachedEvidence(path: string, now: number, opts: ScheduleEvidenceOptions = {}): ScheduleEvidence | null {
    const entry = this.entries.get(path)
    return entry ? scheduleEvidence(entry.state, now, opts) : null
  }

  private async refresh(path: string, now: number, opts: ScheduleEvidenceOptions): Promise<ScheduleEvidence> {
    try {
      const st = await this.stat(path)
      let entry = this.entries.get(path)
      const replaced = entry !== undefined && (
        (entry.ino !== undefined && st.ino !== undefined && entry.ino !== st.ino) ||
        st.size < entry.offset ||
        st.size < entry.size ||
        (st.size === entry.size && st.mtimeMs !== entry.mtimeMs)
      )
      if (!entry || replaced) entry = { size: 0, mtimeMs: 0, ino: st.ino, offset: 0, state: emptyScheduleState() }
      // LRU: re-insert on every touch, evict the least recently used.
      this.entries.delete(path)
      this.entries.set(path, entry)
      while (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value as string)

      let chunk = this.chunkBytes
      while (entry.offset < st.size) {
        const end = Math.min(st.size, entry.offset + chunk)
        const text = await this.readRange(path, entry.offset, end)
        const nl = text.lastIndexOf('\n')
        if (nl < 0) {
          if (end >= st.size) break // unterminated tail: wait for its newline
          chunk *= 2 // one record longer than the chunk (prompt snapshots can be)
          continue
        }
        const complete = text.slice(0, nl)
        scanScheduleLines(entry.state, complete.split('\n'))
        entry.offset += Buffer.byteLength(complete, 'utf8') + 1
        chunk = this.chunkBytes
      }
      entry.size = st.size
      entry.mtimeMs = st.mtimeMs
      entry.ino = st.ino
      const evidence = scheduleEvidence(entry.state, now, opts)
      // An incomplete final record may contain the latest monitor/cron call.
      if (entry.offset < st.size) delete evidence.processFallbackSafe
      return evidence
    } catch (err) {
      // Drop the entry: a half-applied read must not be resumed as if whole.
      this.entries.delete(path)
      const msg = err instanceof Error ? err.message : String(err)
      return { active: true, unreadable: true, evidence: [`transcript unreadable (${truncate(msg, 120)}); cannot prove no schedule`] }
    }
  }
}

async function defaultStat(p: string): Promise<StatResult> {
  const s = await fsStat(p)
  return { size: s.size, mtimeMs: s.mtimeMs, ino: s.ino }
}

async function defaultReadRange(p: string, start: number, end: number): Promise<string> {
  const fh = await open(p, 'r')
  try {
    const buf = Buffer.alloc(end - start)
    const { bytesRead } = await fh.read(buf, 0, buf.length, start)
    return buf.subarray(0, bytesRead).toString('utf8')
  } finally {
    await fh.close()
  }
}

/**
 * Codex rollouts carry no schedule evidence: codex has no ScheduleWakeup /
 * CronCreate / Monitor tools, so it cannot arrange to be woken. Its background
 * work, if any, is live processes — covered by agentChildTasks.
 */
export function codexScheduleEvidence(): ScheduleEvidence {
  return { active: false, evidence: [], processFallbackSafe: true }
}

// ── 3. Final report ──────────────────────────────────────────────────────────

// 516 B: also the fleet's task form, one line per task: `DELIVERED T-6XPR8E:` / `NOT DELIVERED T-S3MKE2:`.
const FINAL_REPORT_LINE = /^[\s*#>_`-]*(NOT\s+)?DELIVERED(?:\s+T-[0-9A-HJKMNP-TV-Z]{6})?(?:\*\*|__)?:/
const FINAL_REPORT_WINDOW = 3

export type FinalReportKind = 'delivered' | 'not-delivered'

/** 516 B: which final report the last message is. `not-delivered` when any report line in the window says NOT
 *  DELIVERED (a turn that delivered one task and not another still waits on something); null when there is none. */
export function finalReportKind(text: string | null | undefined): FinalReportKind | null {
  if (!text) return null
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '')
  const verdicts = lines.slice(-FINAL_REPORT_WINDOW).map((l) => FINAL_REPORT_LINE.exec(l)).filter((m) => m !== null)
  if (!verdicts.length) return null
  return verdicts.some((m) => m[1]) ? 'not-delivered' : 'delivered'
}

/** The agent's last message is a final DELIVERED:/NOT DELIVERED: report (the
 *  fleet's delivery protocol: the turn ends with a line starting `DELIVERED:`
 *  or `NOT DELIVERED:`, possibly markdown-bold). A line within the last three
 *  non-empty lines qualifies, so a trailing footer doesn't hide the verdict;
 *  the keyword mid-sentence never does. */
export function isFinalReport(text: string | null | undefined): boolean {
  return finalReportKind(text) !== null
}
