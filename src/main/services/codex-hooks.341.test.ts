import { describe, expect, it } from 'vitest'
import { runInNewContext } from 'node:vm'
import * as crypto from 'node:crypto'
import { codexAutoAllow, codexStateScript } from './codex-hooks'

/**
 * 341 scope addition (the agent, 5 Oct 13:45): of the 27 Codex founder cards between 11:35 and 13:36, 8 were Workspace's
 * own MCP tools (workspace_memory, queueInput, lanes_status) and 7 were `pgrep -fl founder-build` / `ps -p … -o …`
 * (replay/codex-commands.py). The Codex PermissionRequest hook allows exactly those, at once; nothing else.
 */
describe('codexAutoAllow: the only requests the hook allows by itself', () => {
  it.each([
    ['mcp__hormesis_workspace__workspace_memory', {}],
    ['mcp__hormesis_workspace__workspace_agents_queueInput', { sessionId: 'x', prompt: 'y' }],
    ['mcp_tool_call', { server: 'hormesis-workspace', tool_name: 'workspace_lanes_status', arguments: {} }],
  ])('Workspace\'s own MCP tool: %s', (tool, input) => {
    expect(codexAutoAllow(tool, input)).toBe('workspace-mcp')
  })
  it.each([
    ['exec_command', { cmd: 'pgrep -fl founder-build' }],
    ['exec_command', { cmd: 'ps -p 36298,39209 -o pid,etime,args' }],
    ['functions.exec_command', { cmd: '  ps  ' }],
    ['Bash', { command: 'pgrep -x node' }],
    ['shell', { command: ['bash', '-lc', 'pgrep -fl founder-build'] }],
    ['shell', { command: ['ps', '-axo', 'pid,comm'] }],
  ])('one plain read-only process inspection: %s %j', (tool, input) => {
    expect(codexAutoAllow(tool, input)).toBe('process-inspection')
  })
  it.each([
    ['mcp__other_server__delete_everything', {}],
    ['mcp_tool_call', { server: 'hormesis-workspace-evil', tool_name: 'x' }],
    ['mcp_tool_call', { server: 'github', tool_name: 'create_issue' }],
    ['exec_command', { cmd: 'pkill -f founder-build' }],
    ['exec_command', { cmd: 'pgrep -f x | xargs kill' }],
    ['exec_command', { cmd: 'pgrep x; rm -rf /tmp/y' }],
    ['exec_command', { cmd: 'pgrep x && curl https://example.com' }],
    ['exec_command', { cmd: 'ps aux > /tmp/out' }],
    ['exec_command', { cmd: 'ps -p $(cat pid)' }],
    ['exec_command', { cmd: 'pgrep -f `id`' }],
    ['exec_command', { cmd: "pgrep -f '[f]ounder-build'" }],
    ['exec_command', { cmd: 'pgrep\nrm -rf x' }],
    ['exec_command', { cmd: 'psql -c "drop table x"' }],
    ['exec_command', { cmd: 'ps' + ' -o pid'.repeat(60) }],
    ['shell', { command: ['bash', '-c', 'pgrep x', 'extra'] }],
    ['apply_patch', { input: '*** Begin Patch' }],
    ['exec_command', { cmd: 'cat lane/review-probes.log' }],
    [undefined, { cmd: 'pgrep x' }],
  ])('anything else keeps today\'s path: %s %j', (tool, input) => {
    expect(codexAutoAllow(tool, input)).toBeUndefined()
  })
})

/** Run the real hook script in a VM with its I/O captured. */
function hook(event: Record<string, unknown>, env: Record<string, string> = { HORMESIS_PANE_ID: 'pty' }) {
  const callbacks: Record<string, (data?: string) => void> = {}
  const out: string[] = []
  let sent: Record<string, unknown> | undefined
  // A real exit stops the script; here it throws so nothing after it runs.
  const exit = () => { throw new Error('exit') }
  const quietly = (f: () => void) => { try { f() } catch (e) { if ((e as Error).message !== 'exit') throw e } }
  quietly(() => runInNewContext(codexStateScript('/key', 7020), {
    setTimeout: () => 1,
    process: { env, exit, stdin: { setEncoding: () => {}, on: (name: string, cb: (data?: string) => void) => { callbacks[name] = cb } } },
    require: (name: string) => name === 'node:crypto' ? crypto
      : name === 'node:fs' ? { readFileSync: () => 'key', writeSync: (fd: number, s: string) => { if (fd === 1) out.push(s) } }
      : { request: () => ({ on: () => {}, end: (raw: string) => { sent = JSON.parse(raw) } }) },
  }))
  quietly(() => callbacks.data?.(JSON.stringify(event)))
  quietly(() => callbacks.end?.())
  return { out, sent }
}

describe('the hook answers Codex for those, and only those', () => {
  it('pgrep: prints the allow decision Codex reads, and Workspace gets a log record, not a blocked pane', () => {
    const { out, sent } = hook({ hook_event_name: 'PermissionRequest', tool_name: 'exec_command', session_id: 's', turn_id: 't', cwd: '/w', tool_input: { cmd: 'pgrep -fl founder-build' } })
    expect(out.map(s => JSON.parse(s))).toEqual([{ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } }])
    expect(sent).toMatchObject({ paneId: 'pty', state: 'working', event: 'PermissionAutoAllowed', autoAllowed: 'process-inspection', detail: 'pgrep -fl founder-build' })
  })
  it('Workspace MCP: allowed the same way', () => {
    const { out, sent } = hook({ hook_event_name: 'PermissionRequest', tool_name: 'mcp__hormesis_workspace__workspace_memory', session_id: 's', turn_id: 't', tool_input: { action: 'publishUpdate' } })
    expect(out).toHaveLength(1)
    expect(sent).toMatchObject({ event: 'PermissionAutoAllowed', autoAllowed: 'workspace-mcp' })
  })
  it('any other request: nothing printed (Codex prompts as today), Workspace sees it blocked', () => {
    const { out, sent } = hook({ hook_event_name: 'PermissionRequest', tool_name: 'exec_command', session_id: 's', turn_id: 't', cwd: '/w', tool_input: { cmd: 'mkdir tmp/next191/verify/HEAVY2.lock' } })
    expect(out).toEqual([])
    expect(sent).toMatchObject({ state: 'blocked', event: 'PermissionRequest', detail: 'mkdir tmp/next191/verify/HEAVY2.lock' })
  })
  it('never a decision outside a PermissionRequest, and never outside a Workspace pane', () => {
    expect(hook({ hook_event_name: 'PreToolUse', tool_name: 'exec_command', tool_use_id: 'c1', session_id: 's', turn_id: 't', cwd: '/w', tool_input: { cmd: 'pgrep x' } }).out).toEqual([])
    expect(hook({ hook_event_name: 'PermissionRequest', tool_name: 'exec_command', tool_input: { cmd: 'pgrep x' } }, {}).out).toEqual([])
  })
})
