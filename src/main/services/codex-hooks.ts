import { readFile } from 'fs/promises'
import { backupConfigFile } from './config-backup'
import { existsSync, mkdirSync } from 'fs'
import { join } from 'path'
import { codexActionIdentity } from './codex-approval-evidence'
import { paneRouteJs } from './pane-route'
import { assertPrimaryForGlobalWrite } from './instance'
import { rewriteSettingsAtomic } from './settings-atomic-write'

export const CODEX_HOOK_SCRIPT = 'hormesis-codex-state.cjs'

/** Add only our handlers; preserve other hook definitions and metadata. */
export function mergeCodexHooks(raw: string, command: string): string {
  const config = JSON.parse(raw || '{}')
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('hooks config must be an object')
  config.hooks ??= {}
  if (!config.hooks || typeof config.hooks !== 'object' || Array.isArray(config.hooks)) throw new Error('hooks must be an object')
  for (const event of ['UserPromptSubmit', 'PermissionRequest', 'PreToolUse', 'PostToolUse', 'Interrupt']) {
    const groups = config.hooks[event] ?? []
    if (!Array.isArray(groups)) throw new Error(`${event} hooks must be an array`)
    const kept = groups.flatMap((group: { hooks?: Array<{ command?: string }> }) => {
      if (!Array.isArray(group.hooks)) throw new Error(`${event} handler list must be an array`)
      const hooks = group.hooks.filter(h => !h.command?.includes(CODEX_HOOK_SCRIPT))
      return hooks.length ? [{ ...group, hooks }] : []
    })
    config.hooks[event] = [...kept, {
      ...(event === 'PreToolUse' ? { matcher: '^((functions[.])?(request_user_input|exec_command)|Bash|shell|shell_command|mcp__[a-zA-Z0-9_]+__[a-zA-Z0-9_]+)$' } : {}),
      hooks: [{ type: 'command', command, timeout: 2 }],
    }]
  }
  return JSON.stringify(config, null, 2) + '\n'
}

/** Pure undo of mergeCodexHooks: only handlers running our script go. Null = none of ours. */
export function unmergeCodexHooks(raw: string): string | null {
  const config = JSON.parse(raw || '{}')
  const hooks = config?.hooks
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return null
  let removed = false
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue
    const kept = groups.flatMap((group: { hooks?: Array<{ command?: string }> }) => {
      if (!Array.isArray(group?.hooks)) return [group]
      const rest = group.hooks.filter(h => !h.command?.includes(CODEX_HOOK_SCRIPT))
      if (rest.length !== group.hooks.length) removed = true
      return rest.length ? [{ ...group, hooks: rest }] : []
    })
    if (kept.length) hooks[event] = kept
    else delete hooks[event]
  }
  return removed ? JSON.stringify(config, null, 2) + '\n' : null
}

/**
 * W1 #2 (REVIEW-RC357-INTERACTION-CODEX 2): install and Remove publish through the compare-and-retry writer
 * (`rewriteSettingsAtomic`). The first read only decides whether there is anything to do (and so whether a backup is
 * needed); the edit is computed again on the file as it is after the backup, the replacement goes to an exclusive temp
 * and is renamed in only if nobody wrote the file meanwhile (else it starts over on what they saved). Before W1 both
 * paths wrote the result of the read made before the awaited backup, in place, so a handler or a field Codex or the
 * user saved during the backup was erased. Mode: an existing hooks.json keeps its own; a new one is 0600.
 */
const HOOKS_BUSY = 'hooks.json changed at every try while Workspace wrote it; nothing was written. Check again in a moment.'

export async function removeCodexHooks(configDir: string, backup: (path: string) => Promise<void> = backupConfigFile): Promise<void> {
  assertPrimaryForGlobalWrite('Remove Codex hooks (hooks.json)')
  const path = join(configDir, 'hooks.json')
  if (!existsSync(path)) return
  if (unmergeCodexHooks(await readFile(path, 'utf8')) === null) return
  await backup(path)
  // Built on the file as it is now: what was saved during the backup stays, and only handlers running our script go.
  const outcome = rewriteSettingsAtomic(path, (fresh) => ({ out: fresh === null ? null : unmergeCodexHooks(fresh), outcome: 'done' as const }))
  if (outcome === 'busy') throw new Error(HOOKS_BUSY)
}

export async function installCodexHooks(configDir: string, scriptPath: string, node: string): Promise<void> {
  assertPrimaryForGlobalWrite('Codex hooks (hooks.json)', process.env, 'codex')
  // Paths are shell arguments in hook commands, unlike notify's argv array.
  const quote = (v: string) => process.platform === 'win32'
    ? `"${v.replace(/"/g, '""')}"`
    : `'${v.replace(/'/g, "'\\''")}'`
  const command = `${quote(node)} ${quote(scriptPath)}`
  const path = join(configDir, 'hooks.json')
  const raw = existsSync(path) ? await readFile(path, 'utf8') : '{}'
  if (mergeCodexHooks(raw, command) === raw) return
  if (existsSync(path)) await backupConfigFile(path) // G2a A7: Workspace's copy goes to userData, never a .bak in HOME
  // RC F2 (Kip RC r2 3): a Remove that ran while this waited (its read, the backup, a boot refresh's lookups before it)
  // has taken the answer back. Asked again here, and the folder and the file are written in this same synchronous step.
  assertPrimaryForGlobalWrite('Codex hooks (hooks.json)', process.env, 'codex')
  mkdirSync(configDir, { recursive: true })
  const outcome = rewriteSettingsAtomic(path, (fresh) => {
    const current = fresh ?? '{}'
    const next = mergeCodexHooks(current, command)
    return { out: next === current ? null : next, outcome: 'done' as const }
  })
  if (outcome === 'busy') throw new Error(HOOKS_BUSY)
}

/** The CLI session is shared by built-in children; guardian parent IDs are
 * thread IDs, and guardian turns inherit the root turn. Read only bounded native
 * transcript metadata and the exact active turn, never conversation text or a
 * nearby action. Missing/contradictory evidence leaves the permission visible. */
export function codexChildApprovalContext(event: Record<string, any>, fs: Pick<typeof import('node:fs'), 'openSync' | 'fstatSync' | 'readSync' | 'closeSync'>): { approvalThreadId: string; rootTurnId: string } | undefined {
  if (typeof event.agent_id !== 'string' || typeof event.session_id !== 'string' ||
    typeof event.turn_id !== 'string' || typeof event.transcript_path !== 'string') return
  let fd: number | undefined
  try {
    fd = fs.openSync(event.transcript_path, 'r')
    const size = fs.fstatSync(fd).size
    const head = Buffer.alloc(Math.min(size, 64 * 1024))
    const headBytes = fs.readSync(fd, head, 0, head.length, 0)
    const first = head.subarray(0, headBytes).toString('utf8').split('\n')[0]
    const record = JSON.parse(first)
    const meta = record.payload
    if (record.type !== 'session_meta' || meta?.id !== event.agent_id || meta?.session_id !== event.session_id ||
      meta?.thread_source !== 'subagent' || !meta?.source?.subagent?.thread_spawn) return
    const start = Math.max(0, size - 8 * 1024 * 1024)
    const tail = Buffer.alloc(size - start)
    const bytes = fs.readSync(fd, tail, 0, tail.length, start)
    const lines = tail.subarray(0, bytes).toString('utf8').split('\n')
    if (start) lines.shift() // Never parse the leading partial record.
    const roots = new Set<string>()
    for (const line of lines) {
      if (!line.includes('"turn_context"')) continue
      try {
        const r = JSON.parse(line)
        if (r.type === 'turn_context' && r.payload?.turn_id === event.turn_id && typeof r.payload?.root_turn_id === 'string') roots.add(r.payload.root_turn_id)
      } catch { /* Partial writes provide no identity evidence. */ }
    }
    if (roots.size !== 1) return
    const rootTurnId = [...roots][0]
    if (!rootTurnId) return
    return { approvalThreadId: event.agent_id, rootTurnId }
  } catch { return }
  finally { if (fd !== undefined) fs.closeSync(fd) }
}

/**
 * 341 (the agent, 5 Oct 13:45: the founder's Needs you full of "Requested: mcp hormesis-workspace …", "pgrep -fl
 * founder-build", "ps -p …"; 15 of the 27 Codex cards between 11:35 and 13:36): the only requests the hook ALLOWS by
 * itself, decided locally (no Workspace round trip, no hold):
 *   - a call to Workspace's OWN MCP server (its tool layer enforces its own permissions, as for Claude);
 *   - read-only process inspection: ONE `pgrep` or `ps` with plain arguments (no quotes, globs, pipes, redirects,
 *     substitution or chaining). Anything else returns undefined and keeps today's path.
 * Codex 0.159.2 reads `{hookSpecificOutput: {hookEventName: 'PermissionRequest', decision: {behavior: 'allow'}}}`.
 * Pure and self-contained: it is stringified into the hook script.
 */
export function codexAutoAllow(tool: unknown, input: unknown): 'workspace-mcp' | 'process-inspection' | undefined {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  if (tool === 'mcp_tool_call' && typeof i.server === 'string' && /^hormesis[-_]workspace$/.test(i.server)) return 'workspace-mcp'
  if (typeof tool === 'string' && /^mcp__hormesis_workspace__[A-Za-z0-9_]+$/.test(tool)) return 'workspace-mcp'
  if (typeof tool !== 'string' || !['Bash', 'exec_command', 'functions.exec_command', 'shell', 'shell_command'].includes(tool)) return undefined
  let command: unknown = i.command ?? i.cmd
  if (Array.isArray(command)) {
    if (command.length === 3 && typeof command[0] === 'string' && /(^|[/\\])(zsh|bash|sh)$/.test(command[0]) && ['-c', '-lc'].includes(String(command[1]))) command = command[2]
    else if (command.every(a => typeof a === 'string')) command = command.join(' ')
    else return undefined
  }
  if (typeof command !== 'string') return undefined
  const c = command.trim()
  // Spaces and tabs only between words: a newline is a second command to the shell.
  if (c.length > 300 || !/^(pgrep|ps)([ \t]+[A-Za-z0-9_.,=:@%+/-]+)*$/.test(c)) return undefined
  return 'process-inspection'
}

/** Observer, plus one decision: `codexAutoAllow` (341). It never denies, and never approves anything else. */
export function codexStateScript(apiKeyPath: string, port: number): string {
  return `
const fs = require('node:fs');
const http = require('node:http');
const { createHash, randomUUID } = require('node:crypto');
const actionIdentity = ${codexActionIdentity.toString()};
const childApprovalContext = ${codexChildApprovalContext.toString()};
const autoAllow = ${codexAutoAllow.toString()};
const paneId = process.env.HORMESIS_PANE_ID;
if (!paneId) process.exit(0);
${paneRouteJs(apiKeyPath, port, 'const')}
const timeout = setTimeout(() => process.exit(0), 1500);
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; if (input.length > 1048576) process.exit(0); });
process.stdin.on('end', () => {
  try {
    const e = JSON.parse(input);
    const name = e.hook_event_name;
    const observedAt = Date.now();
    // Optional asynchronous questions keep running; only the synchronous tool
    // is a lifecycle blocker. Guard here as well as in the installed matcher.
    const question = /^(functions[.])?request_user_input$/.test(e.tool_name || '');
    const action = actionIdentity(e.tool_name, e.tool_input || {}, e.cwd || '');
    if (name === 'PreToolUse' && !question && (!action || !e.tool_use_id)) return process.exit(0);
    // 341: Workspace's own MCP tools and one plain pgrep/ps are allowed here, at once; Workspace only logs it.
    const allowed = name === 'PermissionRequest' ? autoAllow(e.tool_name, e.tool_input || {}) : undefined;
    if (allowed) fs.writeSync(1, JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } }));
    const states = { UserPromptSubmit: 'working', PermissionRequest: allowed ? 'working' : 'blocked', PreToolUse: question ? 'awaiting' : 'working', PostToolUse: 'working', Interrupt: 'idle' };
    const state = states[name];
    if (!state) return process.exit(0);
    const key = fs.readFileSync(KEY_PATH, 'utf8').trim();
    const req = http.request({ hostname: '127.0.0.1', port: PORT, path: '/api/agent-state', method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key } }, () => process.exit(0));
    req.on('error', () => process.exit(0));
    // Approval payloads may add a description absent from PostToolUse.
    const identity = typeof e.tool_input?.command === 'string' ? { command: e.tool_input.command } : (e.tool_input ?? {});
    const toolKey = e.tool_name ? e.tool_name + ':' + createHash('sha256').update(JSON.stringify(identity)).digest('hex') : undefined;
    const parsedAction = action ? JSON.parse(action) : undefined;
    const requestedCommand = parsedAction?.command || parsedAction?.mcpTool;
    const observationId = name === 'PermissionRequest' && !e.tool_use_id && action && e.session_id && e.turn_id ? 'observation:' + randomUUID() : undefined;
    const childContext = e.agent_id && (name === 'PermissionRequest' || name === 'PreToolUse' || name === 'PostToolUse') ? childApprovalContext(e, fs) : undefined;
    if (allowed) return req.end(JSON.stringify({ paneId, state, event: 'PermissionAutoAllowed', autoAllowed: allowed, observedAt, providerSessionId: e.session_id,
      detail: String(requestedCommand || '').slice(0, 200) }));
    req.end(JSON.stringify({ paneId, state, event: name, toolKey, toolUseId: e.tool_use_id, observationId,
      providerSessionId: e.session_id, providerChild: !!e.agent_id, approvalThreadId: childContext?.approvalThreadId,
      rootTurnId: e.agent_id ? childContext?.rootTurnId : e.turn_id, observedAt,
      actionKey: action ? createHash('sha256').update(action).digest('hex') : undefined,
      detail: name === 'PermissionRequest' ? (requestedCommand || e.tool_input?.cmd || (typeof e.tool_input?.command === 'string' ? e.tool_input.command : undefined) || e.tool_input?.description || e.tool_input?.justification || 'Review the native permission prompt in this agent') : (e.tool_input?.questions?.map(q => q.question || q.title).filter(Boolean).join(' ').slice(0, 1000) || 'Codex is waiting for your answer') }));
  } catch { process.exit(0); }
});
`
}
