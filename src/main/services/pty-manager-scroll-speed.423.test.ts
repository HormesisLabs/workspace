/**
 * 423: every pane used to start with CLAUDE_CODE_SCROLL_SPEED=5, five lines per wheel report, on top of a terminal
 * that sent Claude a report for nearly every trackpad event. The pane now sends reports at the rate other terminals
 * do, and Claude's own default step and acceleration are tuned for that, so the pane's environment no longer sets it.
 * A value the user exported before launching Workspace still reaches the pane.
 *
 * The real pane spawn (`ptyManager.create`), node-pty replaced by a recorder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({ spawns: [] as Array<{ env: Record<string, string> }> }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => ({
  spawn: (_cmd: string, _args: string[], opts: { env: Record<string, string> }) => {
    f.spawns.push({ env: { ...opts.env } })
    return { pid: 4242, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }
  },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null), findAgentDescendantPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => false), agentForegroundObservation: vi.fn(async () => ({ owned: false, takenAt: Date.now() })),
}))
vi.mock('./login-env', () => ({
  getCachedLoginEnv: () => null, whenLoginEnvReady: async () => null, recaptureLoginEnv: async () => null, refreshLoginEnvCache: () => {},
}))

const saved = process.env.CLAUDE_CODE_SCROLL_SPEED
const ids: string[] = []
const paneEnv = async () => {
  const { ptyManager } = await import('./pty-manager')
  f.spawns.length = 0
  ids.push(ptyManager.create({ cwd: process.cwd(), kind: 'shell' } as Parameters<typeof ptyManager.create>[0]))
  return f.spawns[0].env
}

beforeEach(() => { vi.resetModules(); delete process.env.CLAUDE_CODE_SCROLL_SPEED })
afterEach(async () => {
  const { ptyManager } = await import('./pty-manager')
  for (const id of ids.splice(0)) ptyManager.kill(id)
  if (saved === undefined) delete process.env.CLAUDE_CODE_SCROLL_SPEED; else process.env.CLAUDE_CODE_SCROLL_SPEED = saved
})

describe('423: the pane does not choose Claude Code\'s scroll speed', () => {
  it('nothing exported: the variable is absent, so Claude uses its own default', async () => {
    expect('CLAUDE_CODE_SCROLL_SPEED' in (await paneEnv())).toBe(false)
  })

  it('the user exported one before launching: the pane gets exactly that', async () => {
    process.env.CLAUDE_CODE_SCROLL_SPEED = '3'
    expect((await paneEnv()).CLAUDE_CODE_SCROLL_SPEED).toBe('3')
  })
})
