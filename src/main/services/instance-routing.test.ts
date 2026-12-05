import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createServer, type Server } from 'http'
import { spawn } from 'child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { AddressInfo } from 'net'
import { hookToastScript } from './hook-toast-script'
import { codexNotifyScript } from './codex-notify-script'
import { codexStateScript } from './codex-hooks'
import { claudeStatusLineScript } from './claude-statusline-script'

/**
 * F4: a hook fired in a pane reports to the Workspace instance that OWNS the
 * pane, not to whichever instance installed the global hook.
 *
 * The global hook scripts are installed once, with one port and key path
 * baked in. A second instance (the demo profile) cannot rewrite them without
 * breaking the first, so each pane carries its owner's route in its env
 * (HORMESIS_API_PORT, HORMESIS_API_KEY_PATH) and the script prefers it.
 *
 * Each generated script runs as a REAL node process. The baked port is a port
 * that was just closed (nothing listens), so a script that ignores the pane
 * env reaches nobody — never the live app on 7020.
 */

interface Hit { path: string; auth: string }
let server: Server
let serverPort = 0
let deadPort = 0
let dir = ''
let paneKeyPath = ''
let bakedKeyPath = ''
const hits: Hit[] = []

function listen(s: Server): Promise<number> {
  return new Promise((resolve) => s.listen(0, '127.0.0.1', () => resolve((s.address() as AddressInfo).port)))
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'hw-f4-'))
  paneKeyPath = join(dir, 'pane-api-key')
  bakedKeyPath = join(dir, 'baked-api-key')
  writeFileSync(paneKeyPath, 'pane-owner-key\n')
  writeFileSync(bakedKeyPath, 'installer-key\n')
  server = createServer((req, res) => {
    hits.push({ path: req.url ?? '', auth: String(req.headers.authorization ?? '') })
    req.resume()
    req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}') })
  })
  serverPort = await listen(server)
  const probe = createServer()
  deadPort = await listen(probe)
  await new Promise<void>((r) => probe.close(() => r()))
})

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()))
  rmSync(dir, { recursive: true, force: true })
})

function run(src: string, opts: { args?: string[]; stdin?: string; env: Record<string, string> }): Promise<void> {
  const file = join(dir, `s-${Math.random().toString(36).slice(2)}.cjs`)
  writeFileSync(file, src)
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file, ...(opts.args ?? [])], {
      env: { PATH: process.env.PATH ?? '', ...opts.env },
      stdio: ['pipe', 'ignore', 'ignore'],
    })
    const kill = setTimeout(() => child.kill('SIGKILL'), 5000)
    child.on('exit', () => { clearTimeout(kill); resolve() })
    child.stdin.end(opts.stdin ?? '')
  })
}

const PANE_ROUTE = () => ({ HORMESIS_API_PORT: String(serverPort), HORMESIS_API_KEY_PATH: paneKeyPath, HORMESIS_PANE_ID: 'pane-1' })

async function hitsFrom(fn: () => Promise<void>): Promise<Hit[]> {
  hits.length = 0
  await fn()
  await new Promise((r) => setTimeout(r, 50))
  return [...hits]
}

describe('hook scripts report to the pane owner (F4)', () => {
  it('Claude hook-toast posts to the pane env port with the pane env key', async () => {
    const got = await hitsFrom(() => run(hookToastScript(bakedKeyPath, deadPort), {
      args: ['stop'], stdin: JSON.stringify({ hook_event_name: 'Stop', session_id: 's1' }), env: PANE_ROUTE(),
    }))
    expect(got.map((h) => h.path)).toContain('/api/toast')
    expect(got.every((h) => h.auth === 'Bearer pane-owner-key')).toBe(true)
  })

  it('Codex notify posts to the pane env port with the pane env key', async () => {
    const got = await hitsFrom(() => run(codexNotifyScript(bakedKeyPath, deadPort), {
      args: [JSON.stringify({ type: 'agent-turn-complete', 'last-assistant-message': 'done' })], env: PANE_ROUTE(),
    }))
    expect(got).toEqual([{ path: '/api/toast', auth: 'Bearer pane-owner-key' }])
  })

  it('Codex state hook posts to the pane env port with the pane env key', async () => {
    const got = await hitsFrom(() => run(codexStateScript(bakedKeyPath, deadPort), {
      stdin: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', turn_id: 't1', cwd: dir }), env: PANE_ROUTE(),
    }))
    expect(got).toEqual([{ path: '/api/agent-state', auth: 'Bearer pane-owner-key' }])
  })

  it('Claude statusline reports plan usage to the pane env port with the pane env key', async () => {
    const got = await hitsFrom(() => run(claudeStatusLineScript(bakedKeyPath, deadPort, join(dir, 'no-state.json')), {
      stdin: JSON.stringify({ session_id: 's1', rate_limits: { five_hour: { used_percentage: 12 } } }), env: PANE_ROUTE(),
    }))
    expect(got.map((h) => h.path)).toContain('/api/claude-plan-usage')
    expect(got.every((h) => h.auth === 'Bearer pane-owner-key')).toBe(true)
  })

  it('without a pane route, keeps the baked port and key (existing installs unchanged)', async () => {
    const got = await hitsFrom(() => run(codexNotifyScript(bakedKeyPath, serverPort), {
      args: [JSON.stringify({ type: 'agent-turn-complete' })], env: { HORMESIS_PANE_ID: 'pane-1' },
    }))
    expect(got).toEqual([{ path: '/api/toast', auth: 'Bearer installer-key' }])
  })

  it('ignores a malformed pane port instead of posting nowhere', async () => {
    const got = await hitsFrom(() => run(codexNotifyScript(bakedKeyPath, serverPort), {
      args: [JSON.stringify({ type: 'agent-turn-complete' })], env: { HORMESIS_PANE_ID: 'pane-1', HORMESIS_API_PORT: 'abc' },
    }))
    expect(got).toEqual([{ path: '/api/toast', auth: 'Bearer installer-key' }])
  })
})
