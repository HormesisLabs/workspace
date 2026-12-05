import { describe, it, expect, vi, afterEach, beforeEach, afterAll } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

// First run r5 (VERDICT-224-launchline F2): the launch line was typed ~250 ms after spawn, before the shell had
// read its rc, so a slow rc (nvm/conda/oh-my-zsh) showed the raw line until it finished. Now an agent pane's shell
// runs the Workspace shim, and the line is typed when the shim's prompt mark (OSC 133;A) arrives.

const io = vi.hoisted(() => ({
  writes: [] as string[],
  data: [] as Array<(d: string) => void>,
  spawns: [] as Array<{ cmd: string; args: string[]; env: Record<string, string> }>,
  userData: '',
}))

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) }, app: { getPath: () => io.userData } }))
vi.mock('node-pty', () => {
  let pid = 9700
  return {
    spawn: (cmd: string, args: string[], o: { env: Record<string, string> }) => {
      io.spawns.push({ cmd, args, env: o.env })
      let exited: ((event: { exitCode: number }) => void) | undefined
      return {
        pid: ++pid, resize: vi.fn(),
        onData: vi.fn((fn: (d: string) => void) => { io.data.push(fn) }),
        write: vi.fn((d: string) => { io.writes.push(d) }),
        onExit: vi.fn(fn => { exited = fn }),
        kill: vi.fn(() => exited?.({ exitCode: 0 })),
      }
    },
  }
})
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./api-auth', () => ({ getApiKey: () => 'k', getApiKeyPath: () => '/nonexistent/api-key' }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => false),
  agentForegroundObservation: vi.fn(async () => ({ owned: false, takenAt: Date.now() })),
}))

import { ptyManager } from './pty-manager'
import { PROMPT_MARK, PROMPT_WAIT_MAX_MS } from './shell-integration'
import { buildClaudeCommand, CLEAN_START_PREFIX } from '../../shared/claude'
import { LAUNCH_SENTINEL } from '../../shared/launch-sentinel'

const ids: string[] = []
const savedShell = process.env.SHELL

function agentPane(shell: string, kind: 'claude' | 'shell' = 'claude') {
  process.env.SHELL = shell
  io.writes.length = 0
  const id = ptyManager.create({ cwd: process.cwd(), kind, autoCommand: kind === 'claude' ? buildClaudeCommand('dark', 'posix') : undefined, deferAutoCommand: true })
  ids.push(id)
  return { id, spawn: io.spawns[io.spawns.length - 1], out: io.data[io.data.length - 1] }
}

beforeEach(() => { vi.useFakeTimers(); io.userData = mkdtempSync(join(tmpdir(), 'hw-gate-')) })
afterEach(() => {
  for (const id of ids.splice(0)) ptyManager.kill(id)
  vi.useRealTimers()
  rmSync(io.userData, { recursive: true, force: true })
})
afterAll(() => { process.env.SHELL = savedShell })

describe('the launch waits for the shell prompt (F2)', () => {
  it('zsh agent pane: spawned with the shim; nothing is typed until the prompt mark, then the line (leading space)', () => {
    const { id, spawn, out } = agentPane('/bin/zsh')
    expect(spawn.env.ZDOTDIR).toBe(join(io.userData, 'shell-integration', 'zsh'))
    expect(spawn.args).toEqual(['-l'])
    ptyManager.triggerDeferredAutoCommand(id)
    vi.advanceTimersByTime(30_000) // a 30 s rc
    out('RC-LOADED\r\n')
    expect(io.writes).toEqual([])
    out(`${PROMPT_MARK}% `)
    expect(io.writes).toHaveLength(1)
    // 439: the pane-token file prefix sits between the clean-start prefix and the rest.
    expect(io.writes[0].replace(/HORMESIS_PANE_TOKEN_FILE=[A-Za-z0-9_./-]+ /, '').startsWith(`\x15 ${LAUNCH_SENTINEL}${CLEAN_START_PREFIX} COLORFGBG="15;0" claude `)).toBe(true)
  })

  it('a prompt mark split across two chunks still counts', () => {
    const { id, out } = agentPane('/bin/zsh')
    ptyManager.triggerDeferredAutoCommand(id)
    out(PROMPT_MARK.slice(0, 3))
    out(`${PROMPT_MARK.slice(3)}% `)
    expect(io.writes).toHaveLength(1)
  })

  it('no mark (an rc that replaced precmd): typed anyway after the fallback', () => {
    const { id } = agentPane('/bin/zsh')
    ptyManager.triggerDeferredAutoCommand(id)
    vi.advanceTimersByTime(PROMPT_WAIT_MAX_MS - 1)
    expect(io.writes).toEqual([])
    vi.advanceTimersByTime(2)
    expect(io.writes).toHaveLength(1)
  })

  it('a shell already at its prompt: typed after the usual beat', () => {
    const { id, out } = agentPane('/bin/zsh')
    out(`${PROMPT_MARK}% `)
    ptyManager.triggerDeferredAutoCommand(id)
    vi.advanceTimersByTime(300)
    expect(io.writes).toHaveLength(1)
  })

  it('bash agent pane: --rcfile shim, same gating', () => {
    const { id, spawn, out } = agentPane('/bin/bash')
    expect(spawn.args).toEqual(['--rcfile', join(io.userData, 'shell-integration', 'bash', 'hormesis-bashrc'), '-i'])
    ptyManager.triggerDeferredAutoCommand(id)
    vi.advanceTimersByTime(5_000)
    expect(io.writes).toEqual([])
    out(PROMPT_MARK)
    expect(io.writes[0].startsWith('\x15 ')).toBe(true)
  })

  it('a plain shell pane is untouched: no shim, no ZDOTDIR', () => {
    const { spawn } = agentPane('/bin/zsh', 'shell')
    expect(spawn.env.ZDOTDIR).toBeUndefined()
    expect(spawn.args).toEqual(['-l'])
  })
})
