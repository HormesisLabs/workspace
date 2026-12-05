import { trackTempDir } from '../test-support/temp-dirs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { hookToastScript } from './hook-toast-script'

/**
 * 193: the generated hook-toast.js `permission` kind, run as a REAL node
 * process against a real local server. What Claude Code sees is stdout: a
 * PermissionRequest decision, or nothing (= today's in-pane prompt).
 */

type Handler = (path: string, body: Record<string, unknown>, res: ServerResponse) => void
let server: Server
let port = 0
let handler: Handler = (_p, _b, res) => res.end('{}')
const seen: { path: string; body: Record<string, unknown> }[] = []
let dir = ''

beforeAll(async () => {
  dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw193-hook-')))
  writeFileSync(join(dir, 'key'), 'k-123')
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {}
      seen.push({ path: req.url ?? '', body })
      res.setHeader('Content-Type', 'application/json')
      if (req.headers.authorization !== 'Bearer k-123') { res.statusCode = 401; return void res.end('{}') }
      handler(req.url ?? '', body, res)
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  port = (server.address() as AddressInfo).port
})
afterAll(() => { server.close() })

const EVENT = { session_id: 's', transcript_path: '/t/s.jsonl', cwd: '/w', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'git push origin main', description: 'push' }, permission_suggestions: [] }

function run(opts: { env?: Record<string, string>; stdin?: string; portOverride?: number } = {}): Promise<{ stdout: string; code: number | null; ms: number }> {
  const script = join(dir, `hook-${Math.random().toString(36).slice(2)}.cjs`)
  writeFileSync(script, hookToastScript(join(dir, 'key'), opts.portOverride ?? port))
  const t0 = Date.now()
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, 'permission'], { env: { PATH: process.env.PATH ?? '', ...opts.env } })
    let stdout = ''
    child.stdout.on('data', (c) => { stdout += c })
    child.on('close', (code) => resolve({ stdout, code, ms: Date.now() - t0 }))
    child.stdin.end(opts.stdin ?? JSON.stringify(EVENT))
  })
}

const json = (res: ServerResponse, v: unknown) => res.end(JSON.stringify(v))

describe('hook-toast.js permission', () => {
  it('allow from Workspace → the exact PermissionRequest decision on stdout', async () => {
    seen.length = 0
    handler = (path, _b, res) => path === '/api/permission-requests' ? json(res, { id: 'ap-1' }) : json(res, { status: 'decided', behavior: 'allow' })
    const r = await run({ env: { HORMESIS_PANE_ID: 'pty-maya' } })
    expect(JSON.parse(r.stdout)).toEqual({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } })
    expect(r.code).toBe(0)
    // 441 r2: also who ran the hook (session; CLAUDE_PID when Claude sets it) and Claude's own suggestions.
    expect(seen[0]).toEqual({ path: '/api/permission-requests', body: { paneId: 'pty-maya', tool: 'Bash', input: EVENT.tool_input, cwd: '/w', transcriptPath: '/t/s.jsonl', sessionId: 's', suggestions: [] } })
    expect(seen[1].path).toBe('/api/permission-requests/ap-1/await')
  })

  it('deny carries the message the agent reads', async () => {
    handler = (path, _b, res) => path === '/api/permission-requests' ? json(res, { id: 'ap-2' }) : json(res, { status: 'decided', behavior: 'deny', message: 'Denied by Lena T.: tests only' })
    const r = await run({ env: { HORMESIS_PANE_ID: 'pty-maya' } })
    expect(JSON.parse(r.stdout).hookSpecificOutput.decision).toEqual({ behavior: 'deny', message: 'Denied by Lena T.: tests only' })
  })

  it('pending re-polls until a decision', async () => {
    let polls = 0
    handler = (path, _b, res) => path === '/api/permission-requests' ? json(res, { id: 'ap-3' }) : json(res, ++polls < 3 ? { status: 'pending' } : { status: 'decided', behavior: 'allow' })
    const r = await run({ env: { HORMESIS_PANE_ID: 'pty-maya' } })
    expect(polls).toBe(3)
    expect(JSON.parse(r.stdout).hookSpecificOutput.decision.behavior).toBe('allow')
  })

  describe('FAIL OPEN: every other outcome prints NOTHING (the in-pane prompt stays, as today)', () => {
    it('closed by Workspace (deadline, answered in the pane)', async () => {
      handler = (path, _b, res) => path === '/api/permission-requests' ? json(res, { id: 'ap-4' }) : json(res, { status: 'closed', reason: 'not answered in 10 min' })
      expect((await run({ env: { HORMESIS_PANE_ID: 'pty-maya' } })).stdout).toBe('')
    })
    it('Workspace skips it (Codex, disabled, human pane)', async () => {
      handler = (_p, _b, res) => json(res, { skip: 'not-claude' })
      expect((await run({ env: { HORMESIS_PANE_ID: 'pty-maya' } })).stdout).toBe('')
    })
    it('Workspace is down (nothing listening)', async () => {
      const probe = createServer(); await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r))
      const dead = (probe.address() as AddressInfo).port; probe.close()
      const r = await run({ env: { HORMESIS_PANE_ID: 'pty-maya' }, portOverride: dead })
      expect(r).toMatchObject({ stdout: '', code: 0 })
    })
    it('a server error', async () => {
      handler = (_p, _b, res) => { res.statusCode = 500; res.end('{}') }
      expect((await run({ env: { HORMESIS_PANE_ID: 'pty-maya' } })).stdout).toBe('')
    })
    it('a garbage reply', async () => {
      handler = (_p, _b, res) => res.end('<html>')
      expect((await run({ env: { HORMESIS_PANE_ID: 'pty-maya' } })).stdout).toBe('')
    })
    it('a decision that is neither allow nor deny', async () => {
      handler = (path, _b, res) => path === '/api/permission-requests' ? json(res, { id: 'ap-5' }) : json(res, { status: 'decided', behavior: 'ask' })
      expect((await run({ env: { HORMESIS_PANE_ID: 'pty-maya' } })).stdout).toBe('')
    })
    it('not a Workspace pane (no HORMESIS_PANE_ID): no request at all, exits at once', async () => {
      seen.length = 0
      const r = await run()
      expect(r).toMatchObject({ stdout: '', code: 0 })
      expect(seen).toHaveLength(0)
    })
    it('a non-PermissionRequest payload', async () => {
      seen.length = 0
      const r = await run({ env: { HORMESIS_PANE_ID: 'pty-maya' }, stdin: JSON.stringify({ ...EVENT, hook_event_name: 'PreToolUse' }) })
      expect(r.stdout).toBe('')
      expect(seen).toHaveLength(0)
    })
  })
})

describe('441 r2: "Allow for this agent"', () => {
  const RULE = [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test *' }], behavior: 'allow', destination: 'session' }]
  it('a standing rule answers at once: the decision (with the rule for the session) is printed, nothing is awaited', async () => {
    seen.length = 0
    handler = (path, _b, res) => path === '/api/permission-requests' ? json(res, { skip: 'allowed-for-agent', decision: { behavior: 'allow', updatedPermissions: RULE } }) : json(res, { status: 'closed' })
    const r = await run({ env: { HORMESIS_PANE_ID: 'pty-maya', CLAUDE_PID: '6000' }, stdin: JSON.stringify({ ...EVENT, permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test *' }], behavior: 'allow', destination: 'localSettings' }] }) })
    expect(JSON.parse(r.stdout)).toEqual({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow', updatedPermissions: RULE } } })
    expect(seen.map((x) => x.path)).toEqual(['/api/permission-requests'])
    expect(seen[0].body).toMatchObject({ sessionId: 's', claudePid: 6000, suggestions: [{ type: 'addRules', destination: 'localSettings' }] })
  })

  it('the founder\'s pick on the card: the allow carries the rule for the session', async () => {
    handler = (path, _b, res) => path === '/api/permission-requests' ? json(res, { id: 'ap-441' }) : json(res, { status: 'decided', behavior: 'allow', updatedPermissions: RULE })
    const r = await run({ env: { HORMESIS_PANE_ID: 'pty-maya' } })
    expect(JSON.parse(r.stdout).hookSpecificOutput.decision).toEqual({ behavior: 'allow', updatedPermissions: RULE })
  })

  it('a skip without a decision stays silent (today\'s prompt), and a deny never carries permission updates', async () => {
    handler = (path, _b, res) => path === '/api/permission-requests' ? json(res, { skip: 'human-pane' }) : json(res, {})
    expect((await run({ env: { HORMESIS_PANE_ID: 'pty-maya' } })).stdout).toBe('')
    handler = (path, _b, res) => path === '/api/permission-requests' ? json(res, { id: 'ap-442' }) : json(res, { status: 'decided', behavior: 'deny', message: 'no', updatedPermissions: RULE })
    expect(JSON.parse((await run({ env: { HORMESIS_PANE_ID: 'pty-maya' } })).stdout).hookSpecificOutput.decision).toEqual({ behavior: 'deny', message: 'no' })
  })
})
