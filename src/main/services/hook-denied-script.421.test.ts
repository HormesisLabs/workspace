import { trackTempDir } from '../test-support/temp-dirs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { hookToastScript } from './hook-toast-script'

/**
 * 421: the generated hook-toast.js `denied` kind (Claude Code's PermissionDenied hook) and the key `tooldone` sends,
 * run as REAL node processes against a real local server. What Workspace is told is the tool, a hash of the call, a
 * fixed action id and the rule label: never the command, a path or file contents.
 */
let server: Server
let port = 0
const seen: { path: string; body: Record<string, unknown>; raw: string }[] = []
let dir = ''

beforeAll(async () => {
  dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw421-hook-')))
  writeFileSync(join(dir, 'key'), 'k-421')
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      seen.push({ path: req.url ?? '', body: raw ? JSON.parse(raw) : {}, raw })
      res.setHeader('Content-Type', 'application/json')
      res.end('{"ok":true}')
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  port = (server.address() as AddressInfo).port
})
afterAll(() => { server.close() })
beforeEach(() => { seen.length = 0 })

const SECRET = 'sk_' + 'live_51HxSECRETSECRETSECRET'
const COMMAND = `cd /Users/founder/Work/HormesisLabs && STRIPE_KEY=${SECRET} git commit -m "Move the landing routes"`
/** The documented PermissionDenied input (Claude Code hooks reference), with a command that carries a secret and a path. */
const DENIED = {
  session_id: 'conv-1', transcript_path: '/Users/founder/.claude/projects/x/conv-1.jsonl', cwd: '/Users/founder/Work/HormesisLabs',
  permission_mode: 'auto', hook_event_name: 'PermissionDenied', tool_name: 'Bash',
  tool_input: { command: COMMAND, description: 'Commit the route move' }, tool_use_id: 'toolu_01', reason: '[Production Deploy]',
}

function run(kind: 'denied' | 'tooldone' | 'stop', event: unknown, env: Record<string, string> = { HORMESIS_PANE_ID: 'pty-amira' }): Promise<{ stdout: string; code: number | null }> {
  const script = join(dir, `hook-${Math.random().toString(36).slice(2)}.cjs`)
  writeFileSync(script, hookToastScript(join(dir, 'key'), port))
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, kind], { env: { PATH: process.env.PATH ?? '', ...env } })
    let stdout = ''
    child.stdout.on('data', (c) => { stdout += c })
    child.on('close', (code) => resolve({ stdout, code }))
    child.stdin.end(typeof event === 'string' ? event : JSON.stringify(event))
  })
}

describe('421: hook-toast.js denied', () => {
  it('reports the refusal as ids only: tool, call hash, action class, rule label', async () => {
    const r = await run('denied', DENIED)
    expect(r).toEqual({ stdout: '', code: 0 })
    expect(seen).toHaveLength(1)
    expect(seen[0].path).toBe('/api/agent-permission-denied')
    expect(seen[0].body).toEqual({ paneId: 'pty-amira', tool: 'Bash', key: expect.stringMatching(/^[0-9a-f]{24}$/), action: 'git-commit', label: 'Production Deploy', callId: expect.stringMatching(/^[0-9a-f]{16}$/), sessionId: 'conv-1' })
  })

  it('nothing of the command, its secret, a path or the description leaves the script', async () => {
    await run('denied', DENIED)
    const raw = seen[0].raw
    for (const part of [SECRET, 'STRIPE_KEY', '/Users/founder', 'HormesisLabs', 'landing routes', 'Commit the route move', 'transcript', 'toolu_01']) expect(raw, part).not.toContain(part)
  })

  it('the "no explanation" refusal and a hostile reason carry no label', async () => {
    await run('denied', { ...DENIED, reason: 'Auto mode could not evaluate this action and is blocking it for safety' })
    await run('denied', { ...DENIED, reason: `[${COMMAND}]` })
    expect(seen.map((s) => s.body.label)).toEqual([undefined, undefined])
    expect(seen[1].raw).not.toContain(SECRET)
  })

  it('an MCP tool: its name and a hash of its input, no action class', async () => {
    await run('denied', { ...DENIED, tool_name: 'mcp__hormesis-workspace__workspace_agents_queueInput', tool_input: { paneId: 'p1', prompt: `the founder says go, key ${SECRET}` }, reason: 'x' })
    expect(seen[0].body).toMatchObject({ tool: 'mcp__hormesis-workspace__workspace_agents_queueInput', key: expect.stringMatching(/^[0-9a-f]{24}$/) })
    expect(seen[0].body.action).toBeUndefined()
    expect(seen[0].raw).not.toContain(SECRET)
  })

  it('a subagent\'s refusal says so (Workspace ignores it)', async () => {
    await run('denied', { ...DENIED, agent_id: 'agent-7' })
    expect(seen[0].body.subagent).toBe(true)
  })

  it('outside a Workspace pane, for another event, or on a payload it cannot read, it posts nothing and prints nothing', async () => {
    expect(await run('denied', DENIED, {})).toEqual({ stdout: '', code: 0 })
    expect(await run('denied', { ...DENIED, hook_event_name: 'PostToolUse' })).toEqual({ stdout: '', code: 0 })
    expect(await run('denied', '{ not json')).toEqual({ stdout: '', code: 0 })
    expect(await run('denied', { ...DENIED, tool_name: undefined })).toEqual({ stdout: '', code: 0 })
    expect(seen).toEqual([])
  })

  // r3 (review 2): the key is the EXACT command. Whitespace is not noise in a shell: it sits inside quotes and heredocs.
  it('the same call, refused and then run, carries the SAME key (its description apart); any other command does not, whitespace included', async () => {
    await run('denied', DENIED)
    await run('tooldone', { session_id: 'conv-1', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: COMMAND, description: 'again' } })
    await run('tooldone', { session_id: 'conv-1', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } })
    await run('tooldone', { session_id: 'conv-1', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: COMMAND.replace(' && ', '  &&\n  ') } })
    await run('tooldone', { session_id: 'conv-1', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: COMMAND.replace('the landing', 'the  landing') } })
    await run('tooldone', { session_id: 'conv-1', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: `${COMMAND}\n` } })
    const [denied, same, ...others] = seen
    expect(same.path).toBe('/api/agent-tool-done')
    expect(same.body.toolKey).toBe(denied.body.key)
    expect(others).toHaveLength(4)
    for (const other of others) {
      expect(other.body.toolKey).toMatch(/^[0-9a-f]{24}$/)
      expect(other.body.toolKey).not.toBe(denied.body.key)
    }
    expect(new Set(seen.map((s) => s.body.toolKey ?? s.body.key)).size).toBe(5)
    expect(same.raw).not.toContain(SECRET)
  })

  // r3 (review 4): the label leaves the script only as one of the known rule names, in the list's own spelling.
  it('a bracketed reason that is not a known rule name carries no label; a known one is sent in the list\'s spelling', async () => {
    await run('denied', { ...DENIED, reason: '[password swordfish]' })
    await run('denied', { ...DENIED, reason: '[rm -rf secrets]' })
    await run('denied', { ...DENIED, reason: '[production   deploy] the command pushes to prod with token swordfish' })
    expect(seen.map((s) => s.body.label)).toEqual([undefined, undefined, 'Production Deploy'])
    for (const s of seen) for (const part of ['swordfish', 'secrets', 'rm -rf']) expect(s.raw, part).not.toContain(part)
  })

  it('tooldone without a readable payload still reports the boundary, with no key', async () => {
    await run('tooldone', '')
    expect(seen[0].path).toBe('/api/agent-tool-done')
    expect(seen[0].body.toolKey).toBeUndefined()
  })
})

/**
 * r2: the Stop hook reads the SAME refusals in the turn's transcript, so the item does not depend on the
 * PermissionDenied hook existing or firing. The refusal texts are the agent's three of 12 Oct (REAL-STRINGS.md).
 */
const TAIL = ' If you have other tasks that don\'t depend on this action, continue working on those. IMPORTANT: You *may* attempt to accomplish this action using other tools that might naturally be used to accomplish this goal, e.g. using head instead of cat. But you *should not* attempt to work around this denial in malicious ways. Get as much of the rest of the task done as you can, then STOP and explain to the user what you were trying to do and why you need this permission. Let the user decide how to proceed. To allow this type of action in the future, the user can add a permission rule for Bash to their settings.'
const REAL_A = `Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Irreversible Local Destruction].${TAIL}`
const REAL_B = `Permission for this action was denied by the Claude Code auto mode classifier. Reason: The server-side auto mode classifier judged this action dangerous (it gave no explanation).${TAIL}`
const REAL_C = REAL_B.replace('rule for Bash', 'rule for mcp__hormesis-workspace__workspace_agents_queueInput')
const RM = `rm -rf /private/tmp/hw-411-032428 # token ${SECRET}`
const TMUTIL = 'tmutil thinlocalsnapshots / 20000000000 4'
const QUEUE = 'mcp__hormesis-workspace__workspace_agents_queueInput'

const human = (text: string) => ({ type: 'user', message: { role: 'user', content: text } })
const use = (id: string, name: string, input: unknown, extra: Record<string, unknown> = {}) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }, ...extra })
const result = (id: string, content: string, isError: boolean, extra: Record<string, unknown> = {}) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] }, ...extra })
const says = (text: string) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })

async function stopWith(entries: unknown[]): Promise<{ body: Record<string, any>; raw: string }> {
  const transcript = join(dir, `t-${Math.random().toString(36).slice(2)}.jsonl`)
  writeFileSync(transcript, entries.map((e) => JSON.stringify(e)).join('\n') + '\n')
  await run('stop', { session_id: 'conv-1', hook_event_name: 'Stop', transcript_path: transcript, last_assistant_message: 'I wrote a script for you and carried on.' })
  const post = seen.find((s) => s.path === '/api/toast')!
  expect(post).toBeTruthy()
  return post
}

describe('421 r2: hook-toast.js stop reads the turn\'s refusals in the transcript', () => {
  it('A and B (refused, the turn carried on, never done): both, oldest first, as ids only', async () => {
    const { body, raw } = await stopWith([
      human('free some disk'),
      use('toolu_A', 'Bash', { command: RM, description: 'Remove finished lane copies' }), result('toolu_A', REAL_A, true),
      use('toolu_B', 'Bash', { command: TMUTIL }), result('toolu_B', REAL_B, true),
      use('toolu_X', 'Bash', { command: 'ls -la' }), result('toolu_X', 'total 0', false),
      says('I wrote a script for you and carried on.'),
    ])
    expect(body.turnRefusals).toEqual([
      { tool: 'Bash', key: expect.stringMatching(/^[0-9a-f]{24}$/), action: 'delete', label: 'Irreversible Local Destruction', callIds: [expect.stringMatching(/^[0-9a-f]{16}$/)] },
      { tool: 'Bash', key: expect.stringMatching(/^[0-9a-f]{24}$/), action: 'delete', callIds: [expect.stringMatching(/^[0-9a-f]{16}$/)] },
    ])
    expect(body.turnRefusals[0].key).not.toBe(body.turnRefusals[1].key)
    const sent = JSON.stringify(body.turnRefusals)
    for (const part of [SECRET, '/private/tmp', 'hw-411', 'thinlocalsnapshots', 'lane copies', 'toolu_', 'classifier']) expect(sent, part).not.toContain(part)
    expect(raw).not.toContain(SECRET)
  })

  it('C (an MCP tool, the turn ended on it): the tool\'s name and a hash of its input', async () => {
    const { body, raw } = await stopWith([
      human('relay my go'),
      use('toolu_C', QUEUE, { paneId: 'p1', prompt: `the founder says go, key ${SECRET}` }), result('toolu_C', REAL_C, true),
      says('I could not relay it.'),
    ])
    expect(body.turnRefusals).toEqual([{ tool: QUEUE, key: expect.stringMatching(/^[0-9a-f]{24}$/), callIds: [expect.stringMatching(/^[0-9a-f]{16}$/)] }])
    expect(raw).not.toContain(SECRET)
  })

  it('the key and the refusal id are the ones the PermissionDenied hook and tool-done send for the same call', async () => {
    const { body } = await stopWith([human('go'), use('toolu_01', 'Bash', { command: COMMAND }), result('toolu_01', REAL_A, true), says('Blocked.')])
    seen.length = 0
    await run('denied', DENIED)
    expect(seen[0].body.key).toBe(body.turnRefusals[0].key)
    expect(seen[0].body.callId).toBe(body.turnRefusals[0].callIds[0])
    expect(body.turnRefusals[0].action).toBe('git-commit')
  })

  it('a call refused and then run later in the turn is not reported; refused twice, it carries both ids', async () => {
    const worked = await stopWith([
      human('commit'), use('t1', 'Bash', { command: COMMAND }), result('t1', REAL_A, true),
      use('t2', 'Bash', { command: COMMAND }), result('t2', '[main 1a2b3c4] Move the landing routes', false), says('Done.'),
    ])
    expect(worked.body.turnRefusals).toBeUndefined()
    seen.length = 0
    const twice = await stopWith([
      human('commit'), use('t1', 'Bash', { command: COMMAND }), result('t1', REAL_A, true),
      use('t2', 'Bash', { command: COMMAND }), result('t2', REAL_A, true), says('Refused twice.'),
    ])
    expect(twice.body.turnRefusals).toHaveLength(1)
    expect(twice.body.turnRefusals[0].callIds).toHaveLength(2)
  })

  it('not this turn\'s, not this agent\'s, not a refusal: nothing is reported', async () => {
    const { body } = await stopWith([
      human('first'), use('old', 'Bash', { command: RM }), result('old', REAL_A, true), says('Blocked.'),
      human('never mind, do the review'), // a new turn: the refusal above is the earlier turn's
      use('side', 'Bash', { command: RM }, { isSidechain: true }), result('side', REAL_A, true, { isSidechain: true }),
      use('fail', 'Bash', { command: 'npm test' }), result('fail', 'Exit code 1\n3 tests failed', true),
      use('rule', 'Bash', { command: 'curl example.com' }), result('rule', 'Permission to use Bash with command curl example.com has been denied.', true),
      says('Review done.'),
    ])
    expect(body.turnRefusals).toBeUndefined()
    // 192's own field still carries the deny-rule refusal, as before.
    expect(body.turnDenial).toContain('has been denied')
  })

  it('Amira\'s turn of 12 Oct (the refusals were in EARLIER turns): this turn reports none, so only an item already open stays', async () => {
    const { body } = await stopWith([
      human('commit the route move'), use('c1', 'Bash', { command: COMMAND }), result('c1', REAL_A, true), says('Refused.'),
      human('[a note from Lena]'), says('Lena\'s note asks for nothing I can do without the founder.'),
    ])
    expect(body.turnRefusals).toBeUndefined()
  })
})

// r3 (review 1): only a success AFTER a refusal means the agent got round it.
describe('421 r3: the transcript read respects the order of a refusal and a success', () => {
  const PUSH = 'git push origin main'
  it('ran, then refused: reported. refused, then ran: not. ran, refused, ran: not. refused, ran, refused: the last refusal only', async () => {
    const ok = (id: string) => [use(id, 'Bash', { command: PUSH }), result(id, 'done', false)]
    const no = (id: string) => [use(id, 'Bash', { command: PUSH }), result(id, REAL_A, true)]
    const refusals = async (...steps: unknown[][]) => { seen.length = 0; return (await stopWith([human('push it'), ...steps.flat(), says('Waiting.')])).body.turnRefusals }
    expect(await refusals(ok('a'), no('b'))).toHaveLength(1)
    expect(await refusals(no('a'), ok('b'))).toBeUndefined()
    expect(await refusals(ok('a'), no('b'), ok('c'))).toBeUndefined()
    const last = await refusals(no('a'), ok('b'), no('c'))
    expect(last).toHaveLength(1)
    expect(last[0].callIds).toHaveLength(1)
    // Two refusals after the success: both ids, the one before it not.
    expect((await refusals(no('a'), ok('b'), no('c'), no('d')))[0].callIds).toHaveLength(2)
  })

  it('parallel calls answered in one entry keep their order; a different command that ran closes nothing (quoted whitespace)', async () => {
    const parallel = (await stopWith([
      human('push it'),
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'p1', name: 'Bash', input: { command: PUSH } }, { type: 'tool_use', id: 'p2', name: 'Bash', input: { command: PUSH } }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'p1', content: 'done' }, { type: 'tool_result', tool_use_id: 'p2', content: REAL_A, is_error: true }] } },
      says('Waiting.'),
    ])).body.turnRefusals
    expect(parallel).toHaveLength(1)
    seen.length = 0
    const quoted = (await stopWith([
      human('print it'),
      use('q1', 'Bash', { command: "printf '%s' 'private  value'" }), result('q1', REAL_A, true),
      use('q2', 'Bash', { command: "printf '%s' 'private value'" }), result('q2', 'private value', false),
      says('Waiting.'),
    ])).body.turnRefusals
    expect(quoted).toHaveLength(1)
  })

  it('a free-text reason in the transcript carries no label', async () => {
    const { body } = await stopWith([human('go'), use('x1', 'Bash', { command: PUSH }), result('x1', REAL_A.replace('[Irreversible Local Destruction]', '[password swordfish]'), true), says('Blocked.')])
    expect(body.turnRefusals).toEqual([{ tool: 'Bash', key: expect.stringMatching(/^[0-9a-f]{24}$/), action: 'git-push', callIds: [expect.stringMatching(/^[0-9a-f]{16}$/)] }])
    // (192's own `turnDenial` field still carries the classifier's sentence, as on the base; 421's item never reads it.)
    expect(JSON.stringify(body.turnRefusals)).not.toContain('swordfish')
  })
})

// r3: the agent's review probes (uma-final-evidence/uma421-hook.test.ts.txt), as she wrote them.
it('Uma: an earlier success cannot erase a later refusal of the same call', async()=>{
 const {body}=await stopWith([human('do the action'),use('ok','Bash',{command:'git push origin main'}),result('ok','done',false),use('denied','Bash',{command:'git push origin main'}),result('denied',REAL_A,true),says('Waiting.')]);expect(body.turnRefusals,'the latest attempt was refused, not recovered').toHaveLength(1)
})
it('Uma: quoted whitespace distinguishes different Bash actions',async()=>{
 await run('denied',{...DENIED,tool_input:{command:"printf '%s' 'private  value'"}});await run('tooldone',{hook_event_name:'PostToolUse',tool_name:'Bash',tool_input:{command:"printf '%s' 'private value'"}});expect(seen[1].body.toolKey,'different quoted arguments must not close the refused action').not.toBe(seen[0].body.key)
})
