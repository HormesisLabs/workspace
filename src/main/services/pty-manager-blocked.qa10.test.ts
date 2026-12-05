import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// QA-10: a permission prompt answered IN THE TERMINAL — Esc → "Interrupted" — left the pane `blocked` (✋1, the tab's "!")
// for 90 s+: the Notification hook set the latch, and nothing clears it without a hook (Esc fires none) or a burst of
// output (an interrupted agent sits quietly at its prompt). The REAL create() → onData / write() path (founder.139 harness).

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => {
  const instances: Array<Record<string, unknown>> = []
  return {
    spawn: () => {
      const inst = { pid: 4242, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }
      instances.push(inst)
      return inst
    },
    __ptyInstances: instances,
  }
})
import * as nodePty from 'node-pty'
type FakePty = { write: ReturnType<typeof vi.fn>; onData: ReturnType<typeof vi.fn> }
const ptyInstances = (nodePty as unknown as { __ptyInstances: FakePty[] }).__ptyInstances
vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({
  appendScrollback: () => {},
  readScrollback: () => Promise.resolve({ data: '' }),
}))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => false),
  agentForegroundObservation: vi.fn(async () => ({ owned: false, takenAt: Date.now() })),
}))
import { agentForegroundObservation } from './claude-discovery'
const observe = vi.mocked(agentForegroundObservation)
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '',
  claudeThemeFlag: () => '',
  claudeSpawnPromptFlag: () => '',
}))

import { ptyManager } from './pty-manager'

const ZSH_PROMPT = '\x1b[?1h\x1b=\x1b[?2004h~/Work ❯ '
const ZSH_EXEC = 'claude --session-id x\x1b[?1l\x1b>\x1b[?2004l\r\r\n\x1b]2;claude --session-id x\x07'
const CLAUDE_INIT = '\x1b[?2004h\x1b[?2031h\x1b[?1004h\x1b[c\x1b[?2004l\x1b[?2004h\x1b[?1049h\x1b[2J\x1b[H'

function spawnClaude(deferAutoCommand = false): { id: string; pty: FakePty; out: (d: string) => void; typed: () => string[] } {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude', deferAutoCommand })
  const pty = ptyInstances[ptyInstances.length - 1]
  const out = pty.onData.mock.calls[0][0] as (d: string) => void
  return { id, pty, out, typed: () => pty.write.mock.calls.map((c) => String(c[0])) }
}
const owns = (owned: boolean) => observe.mockImplementation(async () => ({ owned, takenAt: Date.now() }))

// The prompt as Verifier G's rig drew it (Claude 2.1.283, `git add README.md`; verify/g225qa10/realapp/p3).
const PERMISSION = ' Bash command\r\n\r\n   git add README.md\r\n   Stage README.md in the project repository\r\n\r\n This command requires approval\r\n\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. Yes, and don\u2019t ask again for: git add *\r\n   3. Yes, and switch to auto mode\r\n   4. No\r\n\r\n Esc to cancel · Tab to amend\r\n'
const INTERRUPTED = '\x1b[2J\x1b[H  ⎿  Interrupted · What should Claude do instead?\r\n\r\n❯ \x1b[K'

describe('QA-10 · a prompt answered in the terminal no longer leaves the pane blocked', () => {
  const ids: string[] = []
  beforeEach(() => { vi.useFakeTimers(); observe.mockReset(); owns(false) })
  afterEach(async () => {
    ids.splice(0).forEach((id) => ptyManager.kill(id))
    await (ptyManager as unknown as { draftInbox: { failAll(r: string, g: number): Promise<void> } }).draftInbox.failAll('test over', 0)
    vi.useRealTimers()
  })
  async function blockedPane() {
    const pane = spawnClaude(); ids.push(pane.id)
    pane.out(ZSH_PROMPT); await vi.advanceTimersByTimeAsync(300); pane.out(ZSH_EXEC); owns(true)
    pane.out(CLAUDE_INIT); await vi.advanceTimersByTimeAsync(3_000)
    ptyManager.setAgentHookState(pane.id, 'notification', 'Claude needs your permission to use Bash')
    pane.out(PERMISSION)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(ptyManager.getAgentStates()[pane.id]).toBe('blocked')
    return pane
  }
  const state = (id: string) => ptyManager.getAgentStates()[id]

  it('Esc → "Interrupted": the pane is not blocked any more (no hook fires for it)', async () => {
    const pane = await blockedPane()
    ptyManager.write(pane.id, '\x1b')
    pane.out(INTERRUPTED)
    await vi.advanceTimersByTimeAsync(90_000) // the sentinel watched it stay blocked 90 s+
    expect(state(pane.id)).not.toBe('blocked')
  })
  it('the same for "No" (4), for Enter on "No", and for Ctrl-C — each ends in Claude\'s "Interrupted" line', async () => {
    for (const key of ['4', '\r', '\x03']) {
      const pane = await blockedPane()
      ptyManager.write(pane.id, key)
      pane.out(INTERRUPTED)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(state(pane.id)).not.toBe('blocked')
    }
  })
  it('r2 F1 (Verifier G): a digit the prompt does not offer (7 on a 4-option prompt) only redraws it — still blocked', async () => {
    const pane = await blockedPane()
    ptyManager.write(pane.id, '7')
    pane.out('\x1b[12;1H' + PERMISSION) // Claude repaints the same prompt
    await vi.advanceTimersByTimeAsync(10_000)
    expect(state(pane.id)).toBe('blocked')
    ptyManager.write(pane.id, '9')
    pane.out('\x1b[14;2H\x1b[K ❯ 1. Yes') // a partial repaint without the question: still no proof
    await vi.advanceTimersByTimeAsync(10_000)
    expect(state(pane.id)).toBe('blocked')
  })
  it('r2: a "Yes" (Enter / 1) is not cleared by the key or the tool\'s output, but by its PostToolUse hook, as before', async () => {
    const pane = await blockedPane()
    ptyManager.write(pane.id, '\r')
    pane.out('\x1b[2J\x1b[H⏺ Bash(git add README.md)\r\n  ⎿  (No content)\r\n')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(state(pane.id)).toBe('blocked')
    ptyManager.clearAgentBlockedOnToolUse(pane.id)
    expect(state(pane.id)).not.toBe('blocked')
  })
  it('r2: "Interrupted" followed at once by a NEW prompt drawn is still blocked', async () => {
    const pane = await blockedPane()
    ptyManager.write(pane.id, '\x1b')
    pane.out(INTERRUPTED + PERMISSION)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(state(pane.id)).toBe('blocked')
  })

  it('an arrow key (moving the selection) and the prompt\'s own blinking keep it blocked', async () => {
    const pane = await blockedPane()
    ptyManager.write(pane.id, '\x1b[B')
    pane.out('\x1b[4;2H   1. Yes\x1b[5;2H ❯ 2. No')
    for (let i = 0; i < 10; i++) { pane.out('\x1b[?25l\x1b[?25h'); await vi.advanceTimersByTimeAsync(600) }
    expect(state(pane.id)).toBe('blocked')
  })
  it('an answer to one prompt never clears the NEXT prompt\'s block', async () => {
    const pane = await blockedPane()
    ptyManager.write(pane.id, '1') // "Yes": the tool runs…
    ptyManager.setAgentHookState(pane.id, 'notification', 'Claude needs your permission to use Edit') // …and asks again at once
    pane.out(PERMISSION)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(state(pane.id)).toBe('blocked')
  })
})

// QA-32 uses live resumed output, not old scrollback or elapsed boot time.
it('a resumed Interrupted prompt is gone; boot silence and a new permission are not', async () => {
  vi.useFakeTimers(); owns(false)
  const pane = spawnClaude()
  try {
    expect(ptyManager.restoredApprovalPromptGone(pane.id)).toBe(false)
    pane.out(ZSH_PROMPT); await vi.advanceTimersByTimeAsync(300); pane.out(ZSH_EXEC); owns(true)
    pane.out(CLAUDE_INIT)
    pane.out('  ⎿  Interrup'); pane.out('ted · What should Claude do instead?\r\n❯ ')
    expect(ptyManager.restoredApprovalPromptGone(pane.id)).toBe(true)
    pane.out(PERMISSION)
    expect(ptyManager.restoredApprovalPromptGone(pane.id)).toBe(false)
    ptyManager.setAgentHookState(pane.id, 'notification', 'Claude needs your permission to use Bash')
    pane.out(INTERRUPTED)
    expect(ptyManager.restoredApprovalPromptGone(pane.id)).toBe(false) // newer hook remains authoritative
  } finally { ptyManager.kill(pane.id); vi.useRealTimers() }
})

describe('250b · approval restoration requires evidence from a started, ready run', () => {
  beforeEach(() => { vi.useFakeTimers(); owns(false) })
  afterEach(() => { vi.useRealTimers() })

  it('J5: a partial empty composer during slow boot is not proof the prompt is gone', async () => {
    const pane = spawnClaude()
    try {
      pane.out(ZSH_PROMPT); await vi.advanceTimersByTimeAsync(300); pane.out(ZSH_EXEC)
      pane.out(CLAUDE_INIT + '❯ ')
      expect(ptyManager.getAgentStates()[pane.id]).toBe('starting')
      expect(ptyManager.restoredApprovalPromptGone(pane.id)).toBe(false)
    } finally { ptyManager.kill(pane.id) }
  })

  it('J6: deferred output cannot retire an approval before the agent starts', async () => {
    const pane = spawnClaude(true)
    try {
      pane.out(INTERRUPTED)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(pane.typed()).toEqual([]) // no resume command has fired
      expect(ptyManager.restoredApprovalPromptGone(pane.id)).toBe(false)
    } finally { ptyManager.kill(pane.id) }
  })

  it('J6: suspension invalidates even a previously observed prompt ending', async () => {
    const pane = spawnClaude()
    try {
      pane.out(ZSH_PROMPT); await vi.advanceTimersByTimeAsync(300); pane.out(ZSH_EXEC)
      pane.out(CLAUDE_INIT + INTERRUPTED)
      expect(ptyManager.restoredApprovalPromptGone(pane.id)).toBe(true)
      ptyManager.markSuspended(pane.id)
      expect(ptyManager.restoredApprovalPromptGone(pane.id)).toBe(false)
    } finally { ptyManager.kill(pane.id) }
  })

  it('J7: starting the agent discards Interrupted output captured before the resume', () => {
    const pane = spawnClaude(true)
    try {
      pane.out(ZSH_PROMPT + INTERRUPTED)
      expect(ptyManager.triggerDeferredAutoCommand(pane.id)).toBe(true)
      expect(ptyManager.restoredApprovalPromptGone(pane.id)).toBe(false)
      pane.out(CLAUDE_INIT + INTERRUPTED) // the same evidence from THIS run counts
      expect(ptyManager.restoredApprovalPromptGone(pane.id)).toBe(true)
    } finally { ptyManager.kill(pane.id) }
  })
})
