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

import { ptyManager } from './pty-manager'
import { evaluatePane, type GcPane, type GcSnapshot } from './agent-gc'

/**
 * 480 case 2: the GC's "may be an unsent draft" keep read `lastHumanInputAt > lastAgentOutputAt`, and every write to
 * the terminal stamps `lastHumanInputAt`, xterm's own focus and query replies included. `composerDraft` is the latch the
 * delivery gate holds messages on: the human's TEXT since their last send or clear. (Stubs copied from
 * pty-manager-agent-activity.test.ts.)
 */
describe('480: composerDraft', () => {
  const ids: string[] = []
  afterEach(() => { for (const id of ids.splice(0)) ptyManager.kill(id) })

  it("xterm's focus and cursor replies stamp the input clock but are no draft; typed text is; a clear empties it", () => {
    const codex = ptyManager.create({ cwd: process.cwd(), kind: 'codex' })
    ids.push(codex)
    expect(ptyManager.composerDraft(codex)).toBe(false)
    for (const report of ['\x1b[I', '\x1b[O', '\x1b[12;1R', '\x1b]11;rgb:0000/0000/0000\x07']) ptyManager.write(codex, report)
    expect(ptyManager.getSessionRuntime(codex)!.lastHumanInputAt).toBeGreaterThan(0)
    expect(ptyManager.composerDraft(codex), 'terminal replies are not a draft').toBe(false)
    ptyManager.write(codex, 'please also')
    expect(ptyManager.composerDraft(codex)).toBe(true)
    ptyManager.write(codex, '\x15')
    expect(ptyManager.composerDraft(codex), 'r2: Ctrl-U clears one line; the composer is not known empty').toBeUndefined()
  })

  it('no such PTY: undefined (the GC then keeps its old rule)', () => {
    expect(ptyManager.composerDraft('no-such-pty')).toBeUndefined()
  })
})

/**
 * r2 (the agent (2)'s review of fa16e307, P1): only an UNTOUCHED composer is known empty. An Up-arrow can recall history into
 * it, and Ctrl-U clears one line of a multiline draft: neither proves the draft gone, so the GC keeps the pane on the old
 * clock rule (her probe, review-history.480.test.ts, adopted here: real `write`, real `evaluatePane`).
 */
describe('480 r2: an uncertain composer keeps its unsent-draft protection', () => {
  const H = 3_600_000
  const keeps = (id: string): string[] => {
    const lastHumanInputAt = ptyManager.getSessionRuntime(id)!.lastHumanInputAt
    const draft = ptyManager.composerDraft(id)
    const pane: GcPane = { paneId: 'p', sessionId: id, tabId: 't', kind: 'codex', title: 'p', projectId: 'hw', group: 'Backend', state: 'idle', suspended: false, visible: false, pinned: false, conversationId: 'c', lastAgentOutputAt: 0, lastHumanInputAt, lastOutputAt: 0, ...(draft === undefined ? {} : { draft }) }
    const snap: GcSnapshot = { now: lastHumanInputAt + 48 * H, panes: [pane], runs: [], interactions: [], assignments: [], isResumable: () => true }
    return evaluatePane(snap, pane, { action: 'suspend', olderThanMs: H }).exclusions.map((e) => e.code)
  }
  it.each([
    ['history recall (Up-arrow)', ['\x1b[A']],
    ['a multiline draft after Ctrl-U cleared its last line', ['first line\nsecond line', '\x15']],
    ['navigation inside a draft', ['abc', '\x1b[D']],
  ])('%s: still kept as a possible draft', (_name, keyPresses) => {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex' })
    try {
      for (const k of keyPresses) ptyManager.write(id, k)
      expect(keeps(id)).toContain('human-input')
    } finally { ptyManager.kill(id) }
  })
  it("the terminal's own replies alone still are no draft (the 480 noise fix stays)", () => {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex' })
    try {
      for (const r of ['\x1b[I', '\x1b[O', '\x1b[12;1R']) ptyManager.write(id, r)
      expect(ptyManager.composerDraft(id)).toBe(false)
      expect(keeps(id)).not.toContain('human-input')
    } finally { ptyManager.kill(id) }
  })
})
