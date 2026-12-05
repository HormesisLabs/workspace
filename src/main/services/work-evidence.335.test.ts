/** 335 r3 (verifier R2-F1): the persisted work clock comes from work evidence only. The verifier's repaint probe
 *  (verify-r2-repaint.test.ts.txt), adopted as a regression, plus the evidence that does count. Same stubs as
 *  pty-manager-shell.test.ts: enough for create() under Node. */
import { afterEach, describe, expect, it, vi } from 'vitest'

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
    agentForegroundObservation: vi.fn(async (pid: number, agent: 'claude' | 'codex') => ({ owned: await agentOwnsForeground(pid, agent), takenAt: Date.now() })),
  }
})
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '',
  claudeThemeFlag: () => '',
  claudeSpawnPromptFlag: () => '',
}))

import { isTerminalReport, ptyManager } from './pty-manager'
import { genuineWorkAt } from '../../shared/work-activity'
import { mainLeads, type ArchiveSnapshot } from './pane-archive'

const START = 1_800_000_000_000
const ids: string[] = []
const open = () => {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude' })
  ids.push(id)
  const out = (ptyManager.getSession(id) as unknown as { pty: { onData: { mock: { calls: Array<[(s: string) => void]> } } } }).pty.onData.mock.calls[0][0]
  return { id, out, work: () => genuineWorkAt(ptyManager.getSessionRuntime(id)) }
}
afterEach(() => { for (const id of ids.splice(0)) ptyManager.kill(id); vi.useRealTimers() })

describe('335 r3 · work evidence, never terminal output', () => {
  it("verifier's probe: an idle redraw after the startup window does not outrank real work", () => {
    vi.useFakeTimers(); vi.setSystemTime(START)
    const { id, out, work } = open()
    out('\x1b[2J\x1b[HClaude Code\r\n> ')
    expect(work()).toBe(0)
    vi.setSystemTime(START + 120_000)
    ptyManager.resize(id, 100, 30)
    out('\x1b[2J\x1b[HClaude Code\r\n> ')
    const rt = ptyManager.getSessionRuntime(id)!
    expect(rt.lastHumanInputAt).toBe(0)
    expect(rt.lastAgentOutputAt).toBe(START + 120_000)
    expect(work()).toBe(0)
    const pane = (paneId: string) => ({ paneId, sessionId: paneId, tabId: paneId, kind: 'claude' as const, title: paneId, projectId: 'p', group: 'Lead', state: 'idle' as const, suspended: false, archived: false, visible: false, pinned: false, conversationId: paneId, lastAgentOutputAt: 0, lastHumanInputAt: 0, lastOutputAt: 0 })
    const snap = { gc: { now: START + 120_000, panes: [pane('worked'), pane('redrawn')], runs: [], interactions: [], assignments: [], isResumable: () => true },
      signals: new Map([['worked', { workedAt: START + 90_000 }], ['redrawn', { workedAt: work() }]]), shells: [], archived: [] } as unknown as ArchiveSnapshot
    expect(mainLeads(snap).get('p')).toBe('worked')
  })

  it('an hour of redraws and resizes, with no input, hook or turn, is still no work', () => {
    vi.useFakeTimers(); vi.setSystemTime(START)
    const { id, out, work } = open()
    for (let m = 1; m <= 60; m++) { vi.setSystemTime(START + m * 60_000); ptyManager.resize(id, 80 + (m % 2), 30); out('\x1b[H> ') }
    expect(work()).toBe(0)
  })

  it('a human keystroke is work; a write the terminal sends by itself (focus, a cursor or attributes report) is not', () => {
    vi.useFakeTimers(); vi.setSystemTime(START)
    const { id, work } = open()
    vi.setSystemTime(START + 10_000); ptyManager.write(id, '\x1b[I')
    vi.setSystemTime(START + 11_000); ptyManager.write(id, '\x1b[12;40R')
    vi.setSystemTime(START + 12_000); ptyManager.write(id, '\x1b[?62;c')
    expect(work()).toBe(0)
    vi.setSystemTime(START + 20_000); ptyManager.write(id, 'y')
    expect(work()).toBe(START + 20_000)
  })

  it('a Claude tool boundary is work, and the clock never moves back', () => {
    vi.useFakeTimers(); vi.setSystemTime(START + 30_000)
    const { id, work } = open()
    ptyManager.clearAgentBlockedOnToolUse(id)
    expect(work()).toBe(START + 30_000)
    vi.setSystemTime(START + 5_000)
    ptyManager.clearAgentBlockedOnToolUse(id)
    expect(work()).toBe(START + 30_000)
  })

  it("a Claude turn start (the pane's own UserPromptSubmit hook) is work", () => {
    vi.useFakeTimers(); vi.setSystemTime(START + 40_000)
    const { id, work } = open()
    ptyManager.noteTurnStart(id, { sessionId: 'conv-own' })
    expect(work()).toBe(START + 40_000)
  })

  it('terminal reports are recognised; anything a person types is not one', () => {
    for (const r of ['\x1b[I', '\x1b[O', '\x1b[5;12R', '\x1b[?1;2c', '\x1b[>0;95;0c', '\x1b[?2026;2$y', '\x1b]11;rgb:0000/0000/0000\x07', '\x1b[I\x1b[O'])
      expect(isTerminalReport(r)).toBe(true)
    for (const k of ['a', '\r', '\x1b', '\x03', '\x1b[A', 'hello\r', '\x1b[200~text\x1b[201~', ''])
      expect(isTerminalReport(k)).toBe(false)
  })
})
