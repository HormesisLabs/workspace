/**
 * 409 (alpha audit, the agent, RC1 with public flags, 2 of 3 runs, nobody typing): a lead ended its turn on a real
 * question and it was routed quiet ("→ board [lead-in-conversation]"): Needs you empty, no notification.
 *
 * Cause: `pty-manager.write` (the renderer's TERMINAL_WRITE funnel) stamped `lastHumanInputAt` for EVERY write, and
 * xterm writes its own reports through that funnel with nobody at the keyboard: focus in/out, the cursor position, device
 * attributes, mode reports, the colour replies. `attention-host` read that stamp as "the founder was just typing in that
 * pane" for ten minutes.
 *
 * The real PTY manager and the real attention host; mocked: node-pty, electron, the pane list, settings.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({ panes: [] as any[] }))
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => ({
  spawn: () => ({ pid: 4242, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }),
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve({ data: '' }) }))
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
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))
vi.mock('./tab-store', () => ({ tabStore: {
  listActiveAgentPanes: () => f.panes,
  findPaneBySessionId: (id: string) => { const p = f.panes.find((x) => x.sessionId === id); return p ? { tabId: p.tabId, leaf: { id: p.paneId, paneKind: 'claude', sessionId: p.sessionId } } : undefined },
  findPaneById: (id: string) => { const p = f.panes.find((x) => x.paneId === id); return p ? { tabId: p.tabId, leaf: { id: p.paneId, sessionId: p.sessionId } } : undefined },
} }))
vi.mock('./settings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./settings')>()),
  getAttentionMutesSync: () => [], setAttentionMutes: async () => {}, getNotificationPrefsSync: () => ({ agentRelationships: {} }),
}))
vi.mock('./toast-actions', () => ({ registerToastActionPrefix: () => () => {} }))

import { isTerminalReport, ptyManager } from './pty-manager'
import { applyAttention, decideAttention } from './attention-host'
import { genuineWorkAt } from '../../shared/work-activity'

const START = 1_800_000_000_000
const SEC = 1000
const MIN = 60 * SEC
const ids: string[] = []

/** A lead's pane with a live PTY; returns how its next question is routed. */
const lead = () => {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude' })
  ids.push(id)
  f.panes = [{ tabId: 't-lead', paneId: 'p-lead', sessionId: id, kind: 'claude', displayName: 'Lead', title: 'Lead', tabTitle: 'Lead', group: 'Lead', domainId: 'bakery', lastActivityMs: 1, cwd: '/x' }]
  const asks = () => decideAttention({ kind: 'question', paneId: 'p-lead', sessionId: id }, 'p-lead', { detail: 'Which colour should the bakery logo be, red or blue?' }, Date.now())!
  return { id, asks }
}

/** What xterm writes back through the keystroke funnel with nobody typing (measure/xterm-replies.txt: the real xterm
 *  core's reply to each query; focus in/out are the browser part's fixed bytes; the colour replies are the app's own). */
const REPORTS: Array<[string, string]> = [
  ['focus in (mode 1004)', '\x1b[I'],
  ['focus out (mode 1004)', '\x1b[O'],
  ['cursor position', '\x1b[2;1R'],
  ['DEC cursor position', '\x1b[?2;1R'],
  ['device attributes', '\x1b[?1;2c'],
  ['secondary device attributes', '\x1b[>0;276;0c'],
  ['device status "OK"', '\x1b[0n'],
  ['DEC mode report', '\x1b[?2026;0$y'],
  ['ANSI mode report', '\x1b[4;2$y'],
  ['background colour reply', '\x1b]11;rgb:1e1e/1e1e/2e2e\x1b\\'],
  ['foreground colour reply (BEL)', '\x1b]10;rgb:d4d4/d4d4/d4d4\x07'],
  ['setting report (DECRQSS, SGR)', '\x1bP1$r0m\x1b\\'],
  ['setting report (DECRQSS, cursor style)', '\x1bP1$r2 q\x1b\\'],
  ['two reports in one write', '\x1b[I\x1b[12;40R'],
]
/** What a human sends. */
const KEYS: Array<[string, string]> = [
  ['a letter', 'y'], ['Enter', '\r'], ['Escape', '\x1b'], ['arrow up', '\x1b[A'], ['Shift+Tab', '\x1b[Z'], ['a paste', '\x1b[200~blue\x1b[201~'],
  ['a mouse click', '\x1b[<0;10;5M'], ['F5', '\x1b[15~'], ['a digit', '1'], ['Ctrl+C', '\x03'], ['a report followed by a key', '\x1b[Iy'],
  // r2, the reviewer's browser measurements (reviewer-evidence/xterm-browser.json)
  ['plain F3', '\x1bOR'], ['Alt+x', '\x1bx'], ['a mouse release (SGR)', '\x1b[<0;2;2m'], ['text committed from an IME', '日本語'],
  ['a bracketed paste of report-shaped text', '\x1b[200~\x1b[1;5R\x1b[0n\x1b[201~'], ['a pasted reply inside other text', 'see \x1b[0n'],
]
/** r2: real input whose bytes are IDENTICAL to a terminal reply. Bytes cannot say who sent them. */
const LOOKALIKES: Array<[string, string]> = [
  ['Shift+F3', '\x1b[1;2R'], ['Alt+F3', '\x1b[1;3R'], ['Ctrl+F3', '\x1b[1;5R'], ['Ctrl+Shift+F3', '\x1b[1;6R'],
  ['ESC[0n pasted with bracketed paste off', '\x1b[0n'],
]

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(START); f.panes = [] })
afterEach(() => { for (const id of ids.splice(0)) ptyManager.kill(id); vi.useRealTimers() })

describe('409: the terminal\'s own reports are not the founder typing', () => {
  it('control: a lead nobody typed to asks → the founder, not quiet', async () => {
    const { asks } = lead()
    vi.setSystemTime(START + 5 * MIN)
    const d = asks()
    expect(d.route).toMatchObject({ to: 'founder', rule: 'lead-question' })
    expect((await applyAttention(d, { severity: 'warn', title: 'x', ttlMs: 0 })).quiet).toBeUndefined()
  })

  it('the audit\'s case: only focus and cursor reports were written, 13 s before the question → the founder, not quiet', async () => {
    const { id, asks } = lead()
    vi.setSystemTime(START + 5 * MIN)
    ptyManager.write(id, '\x1b[I')
    ptyManager.write(id, '\x1b[12;40R')
    vi.setSystemTime(START + 5 * MIN + 13 * SEC)
    const d = asks()
    expect(d.ask.humanInConversation).toBe(false)
    expect(d.route).toMatchObject({ to: 'founder', rule: 'lead-question' })
    const out = await applyAttention(d, { severity: 'warn', title: 'x', ttlMs: 0 })
    expect(out.quiet).toBeUndefined()
    expect(out.ttlMs).toBe(0)
  })

  it.each(REPORTS)('a %s alone never makes the next question quiet', (_name, bytes) => {
    const { id, asks } = lead()
    vi.setSystemTime(START + 5 * MIN)
    ptyManager.write(id, bytes)
    vi.setSystemTime(START + 5 * MIN + SEC)
    expect(asks().route).toMatchObject({ to: 'founder', rule: 'lead-question' })
  })

  it.each(KEYS)('kept: the human really typing (%s) makes the pane\'s next question quiet, for ten minutes', async (_name, bytes) => {
    const { id, asks } = lead()
    vi.setSystemTime(START + 5 * MIN)
    ptyManager.write(id, bytes)
    vi.setSystemTime(START + 5 * MIN + 13 * SEC)
    const d = asks()
    expect(d.route).toMatchObject({ to: 'board', rule: 'lead-in-conversation' })
    expect((await applyAttention(d, { severity: 'warn', title: 'x', ttlMs: 0 })).quiet).toBe(true)
    vi.setSystemTime(START + 15 * MIN + SEC)
    expect(asks().route).toMatchObject({ to: 'founder', rule: 'lead-question' })
  })

  it('reports AFTER he typed neither extend the ten minutes nor cut them short', () => {
    const { id, asks } = lead()
    ptyManager.write(id, 'y')
    vi.setSystemTime(START + 9 * MIN)
    ptyManager.write(id, '\x1b[O'); ptyManager.write(id, '\x1b[I'); ptyManager.write(id, '\x1b[3;7R')
    expect(asks().route).toMatchObject({ to: 'board', rule: 'lead-in-conversation' })
    vi.setSystemTime(START + 10 * MIN + SEC)
    ptyManager.write(id, '\x1b[I')
    expect(asks().route).toMatchObject({ to: 'founder', rule: 'lead-question' })
  })

  // PM ruling, 11 Oct 02:02: the quiet rule may err only toward LOUD. Accepted for the alpha; the cure is input that
  // carries its origin (a key or paste event against a terminal reply), which is not in this patch.
  it.each(LOOKALIKES)('accepted limit: %s is byte-identical to a terminal reply, so it does not count as typing and the next question is LOUD', async (_name, bytes) => {
    const { id, asks } = lead()
    vi.setSystemTime(START + 5 * MIN)
    ptyManager.write(id, bytes)
    vi.setSystemTime(START + 5 * MIN + 13 * SEC)
    const d = asks()
    expect(d.route).toMatchObject({ to: 'founder', rule: 'lead-question' })
    expect((await applyAttention(d, { severity: 'warn', title: 'x', ttlMs: 0 })).quiet).toBeUndefined()
  })

  it('control, as on the base: the shared report filter and the 335/338 clocks are untouched for both look-alikes', () => {
    const { id } = lead()
    const work = () => genuineWorkAt(ptyManager.getSessionRuntime(id))
    const any0 = ptyManager.lastHumanInputAnyAt(), work0 = work()
    // modified F3: the shared filter always read it as a report (335): no work, no "the founder is typing" (338)
    vi.setSystemTime(START + 5 * MIN)
    for (const bytes of ['\x1b[1;2R', '\x1b[1;3R', '\x1b[1;5R', '\x1b[1;6R']) {
      expect(isTerminalReport(bytes)).toBe(true)
      ptyManager.write(id, bytes)
    }
    expect(ptyManager.lastHumanInputAnyAt()).toBe(any0)
    expect(work()).toBe(work0)
    // a pasted ESC[0n: the shared filter never knew it, so it is work and the founder typing, as before
    vi.setSystemTime(START + 6 * MIN)
    expect(isTerminalReport('\x1b[0n')).toBe(false)
    ptyManager.write(id, '\x1b[0n')
    expect(ptyManager.lastHumanInputAnyAt()).toBe(START + 6 * MIN)
    expect(work()).toBe(START + 6 * MIN)
    // nor the three other forms only the new stamp's matcher knows
    for (const bytes of ['\x1b[?2;1R', '\x1b[4;2$y', '\x1bP1$r0m\x1b\\']) expect(isTerminalReport(bytes)).toBe(false)
    expect(ptyManager.getSessionRuntime(id)!.lastHumanInputAt).toBe(START + 6 * MIN)
  })

  it('unchanged for its other readers: a report still stamps lastHumanInputAt (the echo and repaint guard), as before', () => {
    const { id } = lead()
    vi.setSystemTime(START + 5 * MIN)
    ptyManager.write(id, '\x1b[I')
    expect(ptyManager.getSessionRuntime(id)!.lastHumanInputAt).toBe(START + 5 * MIN)
    expect(ptyManager.listSessions().find((s) => s.id === id)!.lastHumanInputAt).toBe(START + 5 * MIN)
  })
})
