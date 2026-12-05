import { trackTempDir } from '../test-support/temp-dirs'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawn } from 'node:child_process'
import type { Server } from 'node:http'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import express from 'express'

const warn = vi.hoisted(() => vi.fn())
vi.mock('./logger', () => ({ getLogger: () => ({ warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() }) }))
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))

import { hookToastScript, SUBAGENT_HOOK_TIMEOUT_SEC } from './hook-toast-script'
import { applyWorkspaceHooks, subagentGuardCurrent } from './claude-config'
import {
  SUBAGENT_DENY_REASON, SUBAGENT_HOOK_MATCHER, __resetSubagentDenials, decideSubagent, installSubagentGuardApi, subagentDenials,
  type SubagentGuardDeps,
} from './subagent-guard'
import { INVARIANTS, type HealthSnapshot } from './workspace-health/invariants'

/**
 * 366: no hidden subagents inside Workspace. A lead ran 12+ delegated jobs through Claude Code's built-in Agent tool,
 * invisible on the map, although the instructions said not to. The base installed no PreToolUse hook, so nothing
 * enforced it. These tests drive the installed hook set, the REAL generated hook script (a node child) against the REAL
 * route, the decision, the once-per-pane journal line and the Health finding.
 */

const PANES: Record<string, { paneId: string; sessionId: string; projectId: string | null; title: string }> = {
  'pty-lead': { paneId: 'leaf-lead', sessionId: 'pty-lead', projectId: 'billy', title: 'Big Lead' },
  'pty-free': { paneId: 'leaf-free', sessionId: 'pty-free', projectId: 'lab', title: 'Lab agent' },
}
let allowedProjects = new Set<string>()
const deps: SubagentGuardDeps = {
  pane: (id) => PANES[id] ?? Object.values(PANES).find((p) => p.paneId === id) ?? null,
  allowed: (projectId) => allowedProjects.has(projectId),
}

let server: Server
let port = 0
let dir = ''
const hits: string[] = []

beforeAll(async () => {
  dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw366-hook-')))
  writeFileSync(join(dir, 'key'), 'k-366')
  const app = express()
  app.use(express.json())
  app.use((req, _res, next) => { hits.push(req.url); next() })
  installSubagentGuardApi(app, (req, res, next) => (req.headers.authorization === 'Bearer k-366' ? next() : void res.status(401).json({})), deps)
  await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', () => r()) })
  port = (server.address() as AddressInfo).port
})
afterAll(() => { server.close() })
beforeEach(() => { __resetSubagentDenials(); warn.mockClear(); hits.length = 0; allowedProjects = new Set() })

const AGENT_CALL = { session_id: 's-1', transcript_path: '/t/s-1.jsonl', cwd: '/w', hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { description: 'Score reel 14', prompt: 'do it', subagent_type: 'general-purpose' } }

function runHook(opts: { env?: Record<string, string>; stdin?: unknown; port?: number; keyPath?: string; kind?: string } = {}): Promise<{ stdout: string; code: number | null }> {
  const script = join(dir, `hook-${Math.random().toString(36).slice(2)}.cjs`)
  writeFileSync(script, hookToastScript(opts.keyPath ?? join(dir, 'key'), opts.port ?? port))
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, opts.kind ?? 'subagent'], { env: { PATH: process.env.PATH ?? '', ...opts.env } })
    let stdout = ''
    child.stdout.on('data', (c) => { stdout += c })
    child.on('close', (code) => resolve({ stdout, code }))
    child.stdin.end(JSON.stringify(opts.stdin ?? AGENT_CALL))
  })
}

const DENY = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: SUBAGENT_DENY_REASON } }

describe('366 · the hook is installed on the built-in subagent tools', () => {
  it('applyWorkspaceHooks puts a PreToolUse `subagent` hook under the Agent|Task matcher, beside the user\'s own', () => {
    const user = { matcher: 'Bash', hooks: [{ type: 'command', command: 'my-lint' }] }
    const hooks = applyWorkspaceHooks({ PreToolUse: [user] }, '/usr/local/bin/node', '/app/hook-toast.js')
    const blocks = hooks.PreToolUse as Array<{ matcher: string; hooks: Array<{ command: string; timeout?: number }> }>
    expect(blocks[0]).toEqual(user)
    const ours = blocks.find((b) => b.matcher === SUBAGENT_HOOK_MATCHER)
    expect(SUBAGENT_HOOK_MATCHER).toBe('Agent|Task')
    expect(ours?.hooks).toEqual([{ type: 'command', command: '"/usr/local/bin/node" "/app/hook-toast.js" subagent # hormesis-workspace-toast', timeout: SUBAGENT_HOOK_TIMEOUT_SEC }])
    // Idempotent: a second pass replaces ours in place.
    expect(applyWorkspaceHooks(JSON.parse(JSON.stringify(hooks)), '/usr/local/bin/node', '/app/hook-toast.js')).toEqual(hooks)
  })

  it('an install from before the guard is not "current", so the boot-time install upgrades it', () => {
    const before = applyWorkspaceHooks({}, process.execPath, __filename)
    delete before.PreToolUse
    expect(subagentGuardCurrent(before)).toBe(false)
    expect(subagentGuardCurrent(applyWorkspaceHooks({}, process.execPath, __filename))).toBe(true)
  })
})

describe('366 · the real hook script against the real route', () => {
  it('inside a Workspace pane, an Agent call is denied with the reason the model reads', async () => {
    const r = await runHook({ env: { HORMESIS_PANE_ID: 'pty-lead' } })
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual(DENY)
    expect(hits).toEqual(['/api/agent-subagent'])
  })

  it('the legacy Task name is denied too', async () => {
    const r = await runHook({ env: { HORMESIS_PANE_ID: 'pty-lead' }, stdin: { ...AGENT_CALL, tool_name: 'Task' } })
    expect(JSON.parse(r.stdout)).toEqual(DENY)
  })

  it('a project the human allowed keeps its subagents: nothing printed, Claude runs the tool', async () => {
    allowedProjects.add('lab')
    const r = await runHook({ env: { HORMESIS_PANE_ID: 'pty-free' } })
    expect(r).toEqual({ stdout: '', code: 0 })
    expect(subagentDenials()).toEqual([])
  })

  it('outside Workspace (no pane id) nothing changes: no request, nothing printed', async () => {
    const r = await runHook({ env: {} })
    expect(r).toEqual({ stdout: '', code: 0 })
    expect(hits).toEqual([])
  })

  it('Workspace unreachable: still denied (a restart never leaves a pane unguarded)', async () => {
    const r = await runHook({ env: { HORMESIS_PANE_ID: 'pty-lead' }, port: 1 })
    expect(JSON.parse(r.stdout)).toEqual(DENY)
  })
})

// r2 (Codex review): the shared startup exited 0 with no output when the key could not be read, BEFORE the subagent
// branch — the same output that allows the tool. Inside a pane the guard must deny then too; outside, stay silent.
describe('366 r2 · no readable API key: the guard still fails closed inside a pane', () => {
  const keyCase = (name: string): string => {
    const p = join(dir, `key-${name}`)
    if (name === 'empty') writeFileSync(p, '')
    if (name === 'blank') writeFileSync(p, '  \n')
    if (name === 'unreadable') { writeFileSync(p, 'k-366'); chmodSync(p, 0o000) }
    return p // 'missing': never written
  }
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0).each(['missing', 'unreadable', 'empty', 'blank'])('%s key, inside a pane: denied with the model-facing reason, no request', async (name) => {
    const r = await runHook({ env: { HORMESIS_PANE_ID: 'pty-lead' }, keyPath: keyCase(name) })
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual(DENY)
    expect(hits).toEqual([])
  })
  it('missing key, outside Workspace: silent, no request', async () => {
    const r = await runHook({ env: {}, keyPath: join(dir, 'key-never') })
    expect(r).toEqual({ stdout: '', code: 0 })
    expect(hits).toEqual([])
  })
  it('the env key path (HORMESIS_API_KEY_PATH) is honoured: missing there → denied, even when the baked path is valid', async () => {
    const r = await runHook({ env: { HORMESIS_PANE_ID: 'pty-lead', HORMESIS_API_KEY_PATH: join(dir, 'key-gone') } })
    expect(JSON.parse(r.stdout)).toEqual(DENY)
    expect(hits).toEqual([])
  })
  it('other hook kinds keep their behaviour with no key: tooldone and prompt exit 0 silently, no request', async () => {
    for (const kind of ['tooldone', 'prompt']) {
      const r = await runHook({ env: { HORMESIS_PANE_ID: 'pty-lead' }, keyPath: join(dir, 'key-never'), kind, stdin: { session_id: 's-1', hook_event_name: 'PostToolUse', tool_name: 'Bash' } })
      expect(r, kind).toEqual({ stdout: '', code: 0 })
    }
    expect(hits).toEqual([])
  })
})

describe('366 · decision, journal and Health', () => {
  it('denies by default, allows only an allowed project or a tool that is not a subagent', () => {
    expect(decideSubagent({ paneId: 'pty-lead', tool: 'Agent' }, deps)).toEqual({ decision: 'deny', reason: SUBAGENT_DENY_REASON })
    expect(decideSubagent({ paneId: 'pty-lead', tool: 'Bash' }, deps)).toEqual({ decision: 'allow', reason: 'not-a-subagent' })
    allowedProjects.add('billy')
    expect(decideSubagent({ paneId: 'pty-lead', tool: 'Agent' }, deps)).toEqual({ decision: 'allow', reason: 'project-allowed' })
    // A pane Workspace does not know (or with no project) is still inside Workspace: denied.
    expect(decideSubagent({ paneId: 'pty-unknown', tool: 'Agent' }, deps).decision).toBe('deny')
    // Settings unreadable: the default.
    expect(decideSubagent({ paneId: 'pty-free', tool: 'Agent' }, { ...deps, allowed: () => { throw new Error('cold') } }).decision).toBe('deny')
  })

  it('journals once per pane; later denials only count, and Health shows one amber finding per pane with the count', () => {
    for (let i = 0; i < 12; i++) decideSubagent({ paneId: 'pty-lead', tool: 'Agent', description: `job ${i}` }, deps, 1_000 + i)
    decideSubagent({ paneId: 'pty-free', tool: 'Task' }, deps, 5_000)
    expect(warn).toHaveBeenCalledTimes(2)
    expect(String(warn.mock.calls[0][0])).toMatch(/denied built-in Agent in Big Lead \(pane leaf-lead, project billy\): job 0/)
    const snap = { now: 10_000, bootAt: 0, panes: [], runs: [], interactions: [], terminals: null, notifications: null, subagentDenials: subagentDenials(10_000) } as HealthSnapshot
    const found = INVARIANTS.handoff(snap).filter((d) => d.code === 'hidden-subagent')
    expect(found).toHaveLength(2)
    expect(found[0]).toMatchObject({ invariant: 'handoff', severity: 'amber', title: 'Big Lead tried to use hidden subagents (12 calls refused)', since: 1_000 })
    expect(found[0].subject).toMatchObject({ paneId: 'leaf-lead', projectId: 'billy', label: 'Big Lead' })
    expect(found[0].evidence[0]).toBe('Agent: job 0')
    expect(found[0].actions.map((a) => a.kind)).toEqual(['open-pane'])
    expect(found[1].title).toBe('Lab agent tried to use hidden subagents (1 call refused)')
  })

  it('a denial leaves Health after six quiet hours', () => {
    decideSubagent({ paneId: 'pty-lead', tool: 'Agent' }, deps, 0)
    expect(subagentDenials(6 * 60 * 60_000)).toHaveLength(1)
    expect(subagentDenials(6 * 60 * 60_000 + 1)).toHaveLength(0)
  })
})
