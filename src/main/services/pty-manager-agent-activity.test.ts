import { describe, it, expect, vi, afterEach } from 'vitest'

// Same stubs as pty-manager-shell.test.ts: enough for create() under Node.
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => ({
  spawn: () => ({ pid: 4242, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }),
}))
vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({
  appendScrollback: () => {},
  readScrollback: () => Promise.resolve({ data: '' }),
}))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => {
  const agentOwnsForeground = vi.fn(async (_pid: number, _agent: 'claude' | 'codex') => false)
  return {
    findClaudeDescendantPid: vi.fn(async () => null),
    findAgentDescendantPid: vi.fn(async () => null),
    agentOwnsForeground,
    // The gate reads ownership WITH its observation time; tests drive the
    // ownership answer through agentOwnsForeground and observe it "now".
    agentForegroundObservation: vi.fn(async (pid: number, agent: 'claude' | 'codex') => ({
      owned: await agentOwnsForeground(pid, agent),
      takenAt: Date.now(),
    })),
  }
})
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '',
  claudeThemeFlag: () => '',
  claudeSpawnPromptFlag: () => '',
}))

import { FEATURES } from '../../shared/feature-flags'
import { ptyManager } from './pty-manager'

describe('getAgentActivity (coordinator read-only snapshot, D3)', () => {
  const ids: string[] = []
  const flag = FEATURES.programStatus
  afterEach(() => {
    for (const id of ids.splice(0)) ptyManager.kill(id)
    vi.useRealTimers()
    ;(FEATURES as { programStatus: boolean }).programStatus = flag
  })

  // release343 gate (21 Nov): a founder build turns `programStatus` on, and since 671 (D3) every agent row then says who
  // decided its state (`statusSource`). This test compared the whole row and passed only with the flag off, so it runs
  // in both states now: off = not even a key (public builds are as before 579), on = `inferred` for a pane that never reported.
  it.each([[false, {}], [true, { statusSource: 'inferred' }]] as const)('agent panes only, with the same state getAgentStates reports and the human/agent stamps (programStatus %s)', (on, extra) => {
    ;(FEATURES as { programStatus: boolean }).programStatus = on
    vi.useFakeTimers()
    vi.setSystemTime(1_789_400_000_000)
    const claude = ptyManager.create({ cwd: process.cwd(), kind: 'claude' })
    const codex = ptyManager.create({ cwd: process.cwd(), kind: 'codex' })
    const shell = ptyManager.create({ cwd: process.cwd(), kind: 'shell' })
    ids.push(claude, codex, shell)

    let snap = ptyManager.getAgentActivity()
    expect([...snap.keys()].sort()).toEqual([claude, codex].sort())
    expect(snap.get(claude)).toEqual({ state: ptyManager.getAgentStates()[claude], lastHumanInputAt: null, lastAgentOutputAt: null, ...extra })
    expect('statusSource' in snap.get(claude)!).toBe(on)

    vi.setSystemTime(1_789_400_005_000)
    ptyManager.write(claude, 'h')
    ptyManager.setAgentHookState(claude, 'notification', 'Claude needs your permission to use Bash')
    snap = ptyManager.getAgentActivity()
    expect(snap.get(claude)?.lastHumanInputAt).toBe(1_789_400_005_000)
    expect(snap.get(claude)?.state).toBe('blocked')
    expect(snap.get(claude)?.state).toBe(ptyManager.getAgentStates()[claude])
  })
})
