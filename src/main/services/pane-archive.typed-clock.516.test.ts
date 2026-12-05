// 516 A (27 Oct, founder via BirdBite's lead): four finished workers (the agent, the agent, the agent, the agent) were refused
// "you typed here 11–21 h ago" while agents.list showed their human input as "-": nobody ever typed in them. Their only
// input was the lead's queueInput brief, which never touches the human clock (typeSubmit bypasses the keystroke funnel).
// What stamped them: the tab marked as opened by the human at spawn (release322 predates 480), and, for any pane, xterm's
// own focus and cursor replies, which `lastHumanInputAt` also counts. "You typed here" is now keystrokes only.
import { describe, expect, it, vi, afterEach } from 'vitest'

// Same stubs as pty-manager-draft.480.test.ts: enough for create() under Node.
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => ({
  spawn: () => ({ pid: 4242, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }),
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => false),
  agentForegroundObservation: vi.fn(async () => ({ owned: false, takenAt: Date.now() })),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '',
  claudeThemeFlag: () => '',
  claudeSpawnPromptFlag: () => '',
}))

import { ptyManager } from './pty-manager'
import type { GcPane } from './agent-gc'
import { evaluateAgentForArchive, type ArchiveSignals, type ArchiveSnapshot } from './pane-archive'

const NOW = 1_800_000_000_000
const H = 3_600_000

function worker(o: Partial<GcPane> = {}): GcPane {
  return {
    paneId: 'w', sessionId: 's-w', tabId: 't-w', kind: 'claude', title: 'Maya Z. (2)', projectId: 'birdbite', group: 'Ops',
    state: 'idle', suspended: false, visible: false, pinned: false, conversationId: 'conv-w',
    lastAgentOutputAt: NOW - 50 * 60_000, lastHumanInputAt: 0, lastOutputAt: NOW - 50 * 60_000, ...o,
  }
}

function evalOf(p: GcPane, sig: ArchiveSignals) {
  const snap: ArchiveSnapshot = {
    // Its lead's brief went in by queueInput (typeSubmit), which leaves the PTY's human clocks at 0: `lastHumanInputAt` 0.
    gc: { now: NOW, panes: [p], runs: [], interactions: [], assignments: [], isResumable: () => true },
    signals: new Map([['w', { monitor: { active: false, evidence: [] }, spawnedByPaneId: 'lead', ...sig }]]),
    shells: [], archived: [],
  }
  return evaluateAgentForArchive(snap, p, { olderThanMs: 45 * 60_000 })
}

describe('516 A: a worker its lead briefed, that the human only looked at, was not typed in', () => {
  it('its tab opened (at spawn) or activated 1 h ago: no "you typed here", neither keep nor score', () => {
    const r = evalOf(worker(), { lastInteractionAt: NOW - H })
    expect(r.keeps.map((k) => k.code)).not.toContain('recent-human-input')
    expect(r.reasons.join(' ')).not.toContain('you typed here')
  })

  it('a keystroke in it 1 h ago (the tab\'s typed clock): kept', () => {
    expect(evalOf(worker(), { lastTypedAt: NOW - H }).keeps.map((k) => k.code)).toContain('recent-human-input')
  })

  it('a keystroke 3 h ago: past the hard window, a fading score weight', () => {
    const r = evalOf(worker(), { lastTypedAt: NOW - 3 * H })
    expect(r.keeps).toEqual([])
    expect(r.reasons.join(' ')).toContain('you typed here 3h ago')
  })
})

describe('516 A: the PTY\'s human clock is the human\'s keys, not xterm\'s replies', () => {
  const ids: string[] = []
  afterEach(() => { for (const id of ids.splice(0)) ptyManager.kill(id) })

  it('focus, cursor and colour replies stamp the input clock only; a keystroke stamps the acted clock', () => {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude' })
    ids.push(id)
    for (const reply of ['\x1b[I', '\x1b[12;1R', '\x1b]11;rgb:0000/0000/0000\x07', '\x1b[O']) ptyManager.write(id, reply)
    const row = () => ptyManager.listSessions().find((s) => s.id === id)!
    expect(row().lastHumanInputAt).toBeGreaterThan(0)
    expect(row().lastHumanActedAt, 'the GC reads this one (agent-gc-host)').toBeUndefined()
    ptyManager.write(id, 'y')
    expect(row().lastHumanActedAt).toBeGreaterThan(0)
  })
})
