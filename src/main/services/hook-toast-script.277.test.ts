import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { spawn } from 'child_process'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hookToastScript, type PollTiming } from './hook-toast-script'
import { FEATURES } from '../../shared/feature-flags'

// 277: the hook script's new kinds, run for real (node, a local HTTP server, real exit codes and streams).
//  - `poll`: Claude runs it async with asyncRewake; exit 2 + stderr wakes the agent. Anything else exits 0 quietly.
//  - `prompt`: UserPromptSubmit; must print NOTHING (plain stdout there becomes Claude's context).
//  - `stop`/`tooldone`: print the server's systemMessage, and at Stop its reminder (decision: block + reason).

let dir: string
let server: Server
let port: number
let handler: (req: IncomingMessage, body: Record<string, unknown>, res: ServerResponse) => void = (_q, _b, res) => res.end('{}')
const seen: Array<{ path: string; body: Record<string, unknown> }> = []

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'hw-277-hook-'))
  writeFileSync(join(dir, 'key'), 'k')
  server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      let body: Record<string, unknown> = {}
      try { body = JSON.parse(raw) } catch { /* empty */ }
      seen.push({ path: req.url ?? '', body })
      handler(req, body, res)
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  port = (server.address() as { port: number }).port
  writeFileSync(join(dir, 'hook.js'), hookToastScript(join(dir, 'key'), port))
  // ALIGN r2/r3: the founder build's hook (FEATURES.founderTools on) carries the verified relay's prompt; the public one is
  // generated explicitly (never from the live flag, which founder-build.mjs flips before the founder gate).
  writeFileSync(join(dir, 'hook-public.js'), hookToastScript(join(dir, 'key'), port, { sendPrompt: false }))
  writeFileSync(join(dir, 'hook-founder.js'), hookToastScript(join(dir, 'key'), port, { sendPrompt: true }))
  writeFileSync(join(dir, 'hook-fast.js'), hookToastScript(join(dir, 'key'), port, { pollTiming: FAST }))
  // A held request outlasts the test: only the owner watch can notice its Claude is gone.
  writeFileSync(join(dir, 'hook-held.js'), hookToastScript(join(dir, 'key'), port, { pollTiming: { ...FAST, requestTimeoutMs: 60_000 } }))
})
/** 320: the same script with its poll timing scaled down (a late reply = no answer within 400 ms). */
const FAST: PollTiming = { requestTimeoutMs: 400, retryMs: 50, retryMaxMs: 200, giveUpMs: 1_000, ownerCheckMs: 100 }
afterAll(() => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }) })
afterEach(() => { seen.length = 0; handler = (_q, _b, res) => res.end('{}') })

function run(kind: string, stdin: unknown, env: Record<string, string> = { HORMESIS_PANE_ID: 'pty-9', CLAUDE_PID: '4242' }, timeoutMs = 10_000, script = 'hook.js') {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, [join(dir, script), kind], { env: { PATH: process.env.PATH ?? '', HORMESIS_API_PORT: String(port), HORMESIS_API_KEY_PATH: join(dir, 'key'), ...env } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c) => { stdout += c })
    child.stderr.on('data', (c) => { stderr += c })
    const t = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.on('close', (code) => { clearTimeout(t); resolve({ code, stdout, stderr }) })
    child.stdin.end(typeof stdin === 'string' ? stdin : JSON.stringify(stdin))
  })
}
const json = (res: ServerResponse, body: unknown) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)) }

describe('hook-toast.js poll (277)', () => {
  it('a release prints the context to STDERR only and exits 2 (Claude wakes the agent with it)', async () => {
    handler = (_q, _b, res) => setTimeout(() => json(res, { release: true, context: 'BEGIN HW-MESSAGES-x\n{"from":"lead","body":"hi"}\nEND HW-MESSAGES-x' }), 200)
    const r = await run('poll', { hook_event_name: 'Stop', transcript_path: '/t/a.jsonl', session_id: 's' })
    expect(r).toEqual({ code: 2, stdout: '', stderr: 'BEGIN HW-MESSAGES-x\n{"from":"lead","body":"hi"}\nEND HW-MESSAGES-x' })
    // r2 F1: who ran it — the payload's session_id and the hook's CLAUDE_PID.
    expect(seen).toEqual([{ path: '/api/agent-inbox/poll', body: { paneId: 'pty-9', sessionId: 's', claudePid: 4242, event: 'Stop', transcriptPath: '/t/a.jsonl' } }])
  })

  it('"again" polls again; "no" ends it quietly (exit 0, nothing printed)', async () => {
    let n = 0
    handler = (_q, _b, res) => json(res, ++n < 3 ? { release: false, again: true } : { release: false })
    const r = await run('poll', { hook_event_name: 'SessionStart', source: 'resume' })
    expect(r).toEqual({ code: 0, stdout: '', stderr: '' })
    expect(seen.map((s) => s.body.source)).toEqual(['resume', 'resume', 'resume'])
  })

  it('only the idle_prompt Notification polls; a subagent never does; no pane id never does', async () => {
    expect(await run('poll', { hook_event_name: 'Notification', notification_type: 'permission_prompt' })).toEqual({ code: 0, stdout: '', stderr: '' })
    expect(await run('poll', { hook_event_name: 'Stop', agent_id: 'sub-1' })).toEqual({ code: 0, stdout: '', stderr: '' })
    expect(await run('poll', { hook_event_name: 'Stop' }, {})).toEqual({ code: 0, stdout: '', stderr: '' })
    expect(seen).toEqual([])
    handler = (_q, _b, res) => json(res, { release: false })
    await run('poll', { hook_event_name: 'Notification', notification_type: 'idle_prompt' })
    expect(seen.map((s) => s.body)).toEqual([{ paneId: 'pty-9', claudePid: 4242, event: 'Notification', notificationType: 'idle_prompt' }])
  })

  it('a release without context, a non-200 or a bad body never exits 2', async () => {
    handler = (_q, _b, res) => json(res, { release: true })
    expect((await run('poll', { hook_event_name: 'Stop' })).code).toBe(0)
    // 320: a non-200 is retried (Workspace starting, a key being rewritten); its body is never a release.
    let n = 0
    handler = (_q, _b, res) => { if (++n === 1) { res.statusCode = 500; res.end('{"release":true,"context":"x"}') } else json(res, { release: false }) }
    expect(await run('poll', { hook_event_name: 'Stop' }, undefined, 10_000, 'hook-fast.js')).toEqual({ code: 0, stdout: '', stderr: '' })
    expect(n).toBe(2)
    seen.length = 0
    handler = (_q, _b, res) => res.end('not json')
    expect((await run('poll', { hook_event_name: 'Stop' })).code).toBe(0)
  })

  it('Workspace unreachable (restarting): it retries, and is released once Workspace answers again', async () => {
    const later = createServer()
    await new Promise<void>((r) => later.listen(0, '127.0.0.1', r))
    const latePort = (later.address() as { port: number }).port
    await new Promise<void>((r) => later.close(() => r())) // nothing listens there now
    const child = run('poll', { hook_event_name: 'Stop' }, { HORMESIS_PANE_ID: 'pty-9', HORMESIS_API_PORT: String(latePort) }, 20_000)
    await new Promise((r) => setTimeout(r, 4_000)) // at least one refused attempt
    const back = createServer((_req, res) => json(res, { release: true, context: 'after restart' }))
    await new Promise<void>((r) => back.listen(latePort, '127.0.0.1', r))
    try {
      expect(await child).toEqual({ code: 2, stdout: '', stderr: 'after restart' })
    } finally { back.close() }
  }, 30_000)
})

// 320: the poll is the only way to wake an idle agent without typing, and only Claude can start one. On release265 21 of
// 26 live Claude panes had none after a night: a hold reply that came late (past the request timeout) ended the poll for
// good, as did any failure more than 60 s after its last answer. It now gives up only when its Claude is gone.
describe('hook-toast.js poll keeps listening while its Claude lives (320)', () => {
  const STOP = { hook_event_name: 'Stop', session_id: 's', transcript_path: '/t/a.jsonl' }
  const ME = { HORMESIS_PANE_ID: 'pty-9', CLAUDE_PID: '4242' }

  it('a late hold reply (a Mac sleep, a stalled main thread) never ends it: it polls again, and the next release wakes the agent', async () => {
    let n = 0
    handler = (_q, _b, res) => { if (++n <= 2) return /* never answered: the request times out */; json(res, { release: true, context: 'after the sleep' }) }
    const r = await run('poll', STOP, ME, 10_000, 'hook-fast.js')
    expect(r).toEqual({ code: 2, stdout: '', stderr: 'after the sleep' })
    expect(seen.map((s) => s.body.event)).toEqual(['Stop', 'Stop', 'Stop']) // the same poll, re-posted after each timeout
  })

  it('failures for longer than the old 60 s budget (here 1 s) never end it while its Claude lives', async () => {
    let n = 0
    const t0 = Date.now()
    handler = (_q, _b, res) => { n++; if (Date.now() - t0 < 2 * FAST.giveUpMs) { res.statusCode = 503; return void res.end('{}') } json(res, { release: true, context: 'still here' }) }
    expect(await run('poll', STOP, ME, 10_000, 'hook-fast.js')).toEqual({ code: 2, stdout: '', stderr: 'still here' })
    expect(n).toBeGreaterThan(3)
  })

  it('a bad request (400) ends it quietly: it can never get better', async () => {
    handler = (_q, _b, res) => { res.statusCode = 400; res.end('{}') }
    expect(await run('poll', STOP, ME, 10_000, 'hook-fast.js')).toEqual({ code: 0, stdout: '', stderr: '' })
    expect(seen).toHaveLength(1)
  })

  it('it ends itself once the Claude that started it is gone (its parent exits)', async () => {
    handler = () => { /* held: never answered */ }
    // A stand-in for Claude: starts the poll as its child, then exits.
    const claude = spawn(process.execPath, ['-e', `
      const { spawn } = require('child_process')
      const c = spawn(process.execPath, [${JSON.stringify(join(dir, 'hook-held.js'))}, 'poll'], { env: { PATH: process.env.PATH, HORMESIS_API_PORT: '${port}', HORMESIS_API_KEY_PATH: ${JSON.stringify(join(dir, 'key'))}, HORMESIS_PANE_ID: 'pty-9' }, stdio: ['pipe', 'ignore', 'ignore'], detached: true })
      c.stdin.end(${JSON.stringify(JSON.stringify(STOP))})
      console.log(c.pid)
      setTimeout(() => process.exit(0), 1500)
    `], { stdio: ['ignore', 'pipe', 'inherit'] })
    let out = ''
    claude.stdout.on('data', (c) => { out += c })
    await new Promise((r) => claude.on('close', r))
    const pid = Number(out.trim())
    expect(pid).toBeGreaterThan(1)
    expect(seen).toHaveLength(1) // it was polling (one held request) while its Claude lived
    const alive = () => { try { process.kill(pid, 0); return true } catch { return false } }
    const deadline = Date.now() + 5_000
    while (alive() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
    const stillAlive = alive()
    if (stillAlive) process.kill(pid, 'SIGKILL')
    expect(stillAlive).toBe(false)
  }, 15_000)
})

describe('hook-toast.js prompt (277)', () => {
  it('posts the turn start (who ran it, and the prompt for Workspace\'s record of what the human typed) and prints NOTHING when there is no notice — context never', async () => {
    handler = (_q, _b, res) => json(res, { ok: true, additionalContext: 'must not print' })
    const r = await run('prompt', { hook_event_name: 'UserPromptSubmit', prompt: 'record today', session_id: 's' }, undefined, undefined, 'hook-founder.js')
    expect(r).toEqual({ code: 0, stdout: '', stderr: '' })
    expect(seen).toEqual([{ path: '/api/agent-turn-start', body: { paneId: 'pty-9', sessionId: 's', claudePid: 4242, prompt: 'record today' } }])
  })

  it('verified founder relay: a prompt of up to 32,000 characters is forwarded whole; a longer one is never forwarded cut, and a payload without one forwards none', async () => {
    handler = (_q, _b, res) => json(res, { ok: true })
    await run('prompt', { hook_event_name: 'UserPromptSubmit', prompt: 'x'.repeat(32_000), session_id: 's' }, undefined, undefined, 'hook-founder.js')
    await run('prompt', { hook_event_name: 'UserPromptSubmit', prompt: 'x'.repeat(32_001), session_id: 's' }, undefined, undefined, 'hook-founder.js')
    await run('prompt', { hook_event_name: 'UserPromptSubmit', prompt: 42, session_id: 's' }, undefined, undefined, 'hook-founder.js')
    expect((seen[0].body as { prompt: string }).prompt).toHaveLength(32_000)
    expect(seen[1].body).toEqual({ paneId: 'pty-9', sessionId: 's', claudePid: 4242 })
    expect(seen[2].body).toEqual({ paneId: 'pty-9', sessionId: 's', claudePid: 4242 })
  })

  it('r2 F4: a woken turn\'s notice is printed as JSON {systemMessage} only (Claude parses JSON stdout; nothing becomes context)', async () => {
    handler = (_q, _b, res) => json(res, { ok: true, systemMessage: '✉ To this agent from Lead: hi', additionalContext: 'never', decision: 'block' })
    const r = await run('prompt', { hook_event_name: 'UserPromptSubmit', prompt: 'x', session_id: 's' })
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual({ systemMessage: '✉ To this agent from Lead: hi' })
    handler = (_q, _b, res) => { res.statusCode = 500; res.end('{"systemMessage":"no"}') }
    expect(await run('prompt', { hook_event_name: 'UserPromptSubmit', prompt: 'x' })).toEqual({ code: 0, stdout: '', stderr: '' })
  })
})

describe('ALIGN r2 (public build): the installed hook has no prompt capture', () => {
  it('the public script never reads or sends the prompt; the founder script does; the default follows founderTools in both modes', () => {
    const NO_CAPTURE = /\.prompt\b|promptText|prompt:/
    expect(hookToastScript('/k', 1, { sendPrompt: false })).not.toMatch(NO_CAPTURE)
    expect(hookToastScript('/k', 1, { sendPrompt: true })).toMatch(/promptText = promptEv\.prompt/)
    const flags = FEATURES as { founderTools: boolean }
    const shipped = flags.founderTools
    try {
      flags.founderTools = false
      expect(hookToastScript('/k', 1)).not.toMatch(NO_CAPTURE)
      flags.founderTools = true
      expect(hookToastScript('/k', 1)).toMatch(/promptText = promptEv\.prompt/)
    } finally { flags.founderTools = shipped }
  })

  it('a public turn start still signals the turn (session id, pid) and carries no prompt text', async () => {
    handler = (_q, _b, res) => json(res, { ok: true })
    const r = await run('prompt', { hook_event_name: 'UserPromptSubmit', prompt: 'record today', session_id: 's' }, undefined, undefined, 'hook-public.js')
    expect(r).toEqual({ code: 0, stdout: '', stderr: '' })
    expect(seen).toEqual([{ path: '/api/agent-turn-start', body: { paneId: 'pty-9', sessionId: 's', claudePid: 4242 } }])
  })
})

describe('hook-toast.js stop / tooldone print the 277 handover', () => {
  it('Stop: additionalContext + systemMessage, or the reminder (decision block + reason); stop_hook_active is forwarded', async () => {
    handler = (_q, _b, res) => json(res, { ok: true, systemMessage: '✉ To this agent from Lead: hi', decision: 'block', reason: 'reminder' })
    const r = await run('stop', { hook_event_name: 'Stop', session_id: 's', stop_hook_active: true, last_assistant_message: 'ok' })
    expect(JSON.parse(r.stdout)).toEqual({ systemMessage: '✉ To this agent from Lead: hi', decision: 'block', reason: 'reminder' })
    expect(seen[0].body).toMatchObject({ stopHookActive: true, claudeSessionId: 's', claudePid: 4242 })
  })

  // 370: what the server now sends for the end-of-turn reminder. Claude Code labels this "Stop hook feedback"; a
  // `decision: block` is labelled a hook error. The script still prints a block if an older server sends one.
  it('Stop: the reminder as additionalContext is printed as hook feedback, with no decision', async () => {
    handler = (_q, _b, res) => json(res, { ok: true, additionalContext: '[Hormesis Workspace] During this turn you were handed a message' })
    const r = await run('stop', { hook_event_name: 'Stop', session_id: 's', last_assistant_message: 'ok' })
    expect(r.code).toBe(0)
    expect(r.stderr).toBe('')
    expect(JSON.parse(r.stdout)).toEqual({ hookSpecificOutput: { hookEventName: 'Stop', additionalContext: '[Hormesis Workspace] During this turn you were handed a message' } })
  })

  it('PostToolUse: systemMessage beside the context; never a decision', async () => {
    handler = (_q, _b, res) => json(res, { ok: true, additionalContext: 'ctx', systemMessage: 'line', decision: 'block', reason: 'no' })
    const r = await run('tooldone', { hook_event_name: 'PostToolUse', tool_name: 'Bash', session_id: 's' })
    expect(JSON.parse(r.stdout)).toEqual({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'ctx' }, systemMessage: 'line' })
    // 421: and which call ran, as a hash (never its text).
    expect(seen[0].body).toEqual({ paneId: 'pty-9', sessionId: 's', claudePid: 4242, toolKey: expect.stringMatching(/^[0-9a-f]{24}$/) })
  })
})
