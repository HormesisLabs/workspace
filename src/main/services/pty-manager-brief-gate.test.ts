import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
// 278 r3: this file's fake Claude draws no screen. The Enter's composer evidence (claude-screen.ts) has its own tests
// (claude-screen.278, pty-manager-reassert.278); here it reads as present, so these tests keep testing their own gate.
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))

// founder.139: a graph node's brief was typed after zsh exec'd `claude` but
// before claude's input layer was live. The scrollback showed the bracketed
// paste echoed by the cooked tty between zsh's `?2004l` (command accepted) and
// claude's own `?2004h`. These tests drive the REAL create() → onData → gate
// path against a fake node-pty, with the foreground answer mocked.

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

import { ptyManager, AgentNotReadyError } from './pty-manager'

const ZSH_PROMPT = '\x1b[?1h\x1b=\x1b[?2004h~/Work ❯ '
const ZSH_EXEC = 'claude --session-id x\x1b[?1l\x1b>\x1b[?2004l\r\r\n\x1b]2;claude --session-id x\x07'
const CLAUDE_INIT = '\x1b[?2004h\x1b[?2031h\x1b[?1004h\x1b[c\x1b[?2004l\x1b[?2004h\x1b[?1049h\x1b[2J\x1b[H'

type Session = {
  inputReady?: boolean
  agentFgOwned?: boolean
  agentFgCheckedAt?: number
  agentFgObservedAt?: number
  agentPasteModeOn?: boolean
  lastHumanInputAt?: number
  lastBriefTypedAt?: number
}
const sessionOf = (id: string): Session =>
  (ptyManager as unknown as { sessions: Map<string, Session> }).sessions.get(id)!

function spawnClaude(): { id: string; pty: FakePty; out: (d: string) => void; typed: () => string[] } {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude' })
  const pty = ptyInstances[ptyInstances.length - 1]
  const out = pty.onData.mock.calls[0][0] as (d: string) => void
  return { id, pty, out, typed: () => pty.write.mock.calls.map((c) => String(c[0])) }
}
const owns = (owned: boolean) => observe.mockImplementation(async () => ({ owned, takenAt: Date.now() }))
const briefWasTyped = (typed: string[]) => typed.some((t) => t.includes('the brief'))

describe('graph brief gate (founder.139)', () => {
  const ids: string[] = []
  beforeEach(() => {
    vi.useFakeTimers()
    observe.mockReset()
    owns(false)
  })
  afterEach(() => {
    ids.splice(0).forEach((id) => ptyManager.kill(id))
    vi.useRealTimers()
  })

  it('reproduces the incident window: claude owns the foreground, output is quiet, but its input layer is not up — nothing is typed', async () => {
    const pane = spawnClaude()
    ids.push(pane.id)
    pane.out(ZSH_PROMPT)
    await vi.advanceTimersByTimeAsync(300) // autoCommand typed
    pane.out(ZSH_EXEC) // zsh accepted it and exec'd claude: paste mode OFF
    owns(true) // claude is now the foreground process group
    void ptyManager.typeSubmit(pane.id, 'the brief').catch(() => {})
    // claude loads silently. The pre-fix gate admitted this: owned + 400ms
    // quiet + 600ms since spawn. The brief would have been echoed by the
    // cooked tty and garbled, exactly as the toolbar node's scrollback shows.
    await vi.advanceTimersByTimeAsync(5_000)
    expect(briefWasTyped(pane.typed())).toBe(false)

    pane.out(CLAUDE_INIT) // claude's TUI takes the terminal
    await vi.advanceTimersByTimeAsync(2_000)
    const typed = pane.typed()
    expect(typed).toContain('\x1b[200~the brief\x1b[201~')
    expect(typed.at(-1)).toBe('\r')
  })

  it('never types while the shell is foreground, even with the shell prompt in paste mode — and times out with nothing typed', async () => {
    const pane = spawnClaude()
    ids.push(pane.id)
    pane.out(ZSH_PROMPT) // zsh turned paste mode ON at its prompt
    let err: unknown
    ptyManager.typeSubmit(pane.id, 'the brief').catch((e) => { err = e })
    await vi.advanceTimersByTimeAsync(61_000)
    expect(err).toBeInstanceOf(AgentNotReadyError)
    expect(briefWasTyped(pane.typed())).toBe(false)
  })

  it('a foreground check that errors never types: the input stays parked and delivers once a check succeeds', async () => {
    const pane = spawnClaude()
    ids.push(pane.id)
    pane.out(ZSH_PROMPT + ZSH_EXEC + CLAUDE_INIT)
    observe.mockImplementation(async () => { throw new Error('ps: posix_spawnp failed') })
    void ptyManager.typeSubmit(pane.id, 'the brief').catch(() => {})
    await vi.advanceTimersByTimeAsync(10_000)
    expect(briefWasTyped(pane.typed())).toBe(false)
    owns(true)
    await vi.advanceTimersByTimeAsync(2_500)
    expect(briefWasTyped(pane.typed())).toBe(true)
  })

  it('a readiness check that THROWS inside the poll loop parks and retries rather than killing the waiter or typing', async () => {
    const pane = spawnClaude()
    ids.push(pane.id)
    pane.out(ZSH_PROMPT + ZSH_EXEC + CLAUDE_INIT)
    owns(true)
    const mgr = ptyManager as unknown as { agentOwnsPaneForeground: (s: unknown) => Promise<boolean> }
    const real = mgr.agentOwnsPaneForeground
    mgr.agentOwnsPaneForeground = () => { throw new Error('unexpected') }
    try {
      void ptyManager.typeSubmit(pane.id, 'the brief').catch(() => {})
      await vi.advanceTimersByTimeAsync(5_000)
      expect(briefWasTyped(pane.typed())).toBe(false)
    } finally {
      mgr.agentOwnsPaneForeground = real
    }
    await vi.advanceTimersByTimeAsync(2_500)
    expect(briefWasTyped(pane.typed())).toBe(true)
  })

  it('the ready fast path parks on a rejected check instead of rejecting or typing', async () => {
    const pane = spawnClaude()
    ids.push(pane.id)
    pane.out(ZSH_PROMPT + ZSH_EXEC + CLAUDE_INIT)
    owns(true)
    void ptyManager.typeSubmit(pane.id, 'first').catch(() => {})
    await vi.advanceTimersByTimeAsync(3_000)
    expect(sessionOf(pane.id).inputReady).toBe(true)
    const mgr = ptyManager as unknown as { agentOwnsPaneForeground: (s: unknown) => Promise<boolean> }
    const real = mgr.agentOwnsPaneForeground
    mgr.agentOwnsPaneForeground = () => Promise.reject(new Error('boom'))
    let settled = false
    void ptyManager.typeSubmit(pane.id, 'the brief').then(() => { settled = true }, () => { settled = true })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(briefWasTyped(pane.typed())).toBe(false)
    expect(sessionOf(pane.id).inputReady).toBeUndefined()
    mgr.agentOwnsPaneForeground = real
    await vi.advanceTimersByTimeAsync(2_500)
    expect(briefWasTyped(pane.typed())).toBe(true)
    expect(settled).toBe(true)
  })

  it('a cached "owned" answer from before the agent exited is not trusted: the shell prompt coming back re-gates input', async () => {
    const pane = spawnClaude()
    ids.push(pane.id)
    pane.out(ZSH_PROMPT + ZSH_EXEC + CLAUDE_INIT)
    owns(true)
    void ptyManager.typeSubmit(pane.id, 'first').catch(() => {})
    await vi.advanceTimersByTimeAsync(3_000)
    expect(sessionOf(pane.id).inputReady).toBe(true)
    // Fresh memo says owned...
    await vi.advanceTimersByTimeAsync(0)
    // ...then claude exits and zsh draws its prompt (paste mode off → on).
    pane.out('\x1b[?1049l\x1b[?2004l')
    pane.out(ZSH_PROMPT)
    owns(false)
    void ptyManager.typeSubmit(pane.id, 'the brief').catch(() => {})
    await vi.advanceTimersByTimeAsync(5_000)
    expect(briefWasTyped(pane.typed())).toBe(false)
  })

  it('a brief chained behind another is re-verified right before typing and not typed if the agent left meanwhile', async () => {
    const pane = spawnClaude()
    ids.push(pane.id)
    pane.out(ZSH_PROMPT + ZSH_EXEC + CLAUDE_INIT)
    owns(true)
    void ptyManager.typeSubmit(pane.id, 'first').catch(() => {})
    let secondErr: unknown
    void ptyManager.typeSubmit(pane.id, 'the brief').catch((e) => { secondErr = e })
    // Both are admitted together; the first body goes out at once.
    await vi.advanceTimersByTimeAsync(1_000)
    expect(pane.typed().some((t) => t.includes('first'))).toBe(true)
    pane.out('\x1b[?2004l') // agent exits before the second body's turn
    pane.out(ZSH_PROMPT)
    owns(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(briefWasTyped(pane.typed())).toBe(false)
    expect(secondErr).toBeUndefined() // still waiting for a verified answer
    await vi.advanceTimersByTimeAsync(60_000)
    expect(briefWasTyped(pane.typed())).toBe(false)
    expect(secondErr).toBeInstanceOf(AgentNotReadyError)
  })

  it('recognises a paste-mode sequence split across output chunks', async () => {
    const pane = spawnClaude()
    ids.push(pane.id)
    pane.out(ZSH_PROMPT + ZSH_EXEC)
    pane.out('\x1b[?20')
    pane.out('04h')
    expect(sessionOf(pane.id).agentPasteModeOn).toBe(true)
    pane.out('\x1b[?2004l\x1b')
    pane.out('[?2004h')
    expect(sessionOf(pane.id).agentPasteModeOn).toBe(true)
    pane.out('\x1b[?1049;2004l')
    expect(sessionOf(pane.id).agentPasteModeOn).toBe(false)
  })

  describe('clearUnsubmittedPaste', () => {
    async function readyPane(): Promise<ReturnType<typeof spawnClaude> & { typedAt: number }> {
      const pane = spawnClaude()
      ids.push(pane.id)
      pane.out(ZSH_PROMPT + ZSH_EXEC + CLAUDE_INIT)
      owns(true)
      const result = ptyManager.typeSubmitWithResult(pane.id, 'the brief')
      await vi.advanceTimersByTimeAsync(3_000)
      const { typedAt } = await result
      return { ...pane, typedAt: typedAt! }
    }

    it('writes a kill-line when the brief is the last thing typed and the agent owns its input', async () => {
      const pane = await readyPane()
      await vi.advanceTimersByTimeAsync(1_500)
      await expect(ptyManager.clearUnsubmittedPaste(pane.id, pane.typedAt)).resolves.toBe(true)
      expect(pane.typed().at(-1)).toBe('\x15')
    })

    it('refuses after a human keystroke', async () => {
      const pane = await readyPane()
      sessionOf(pane.id).lastHumanInputAt = Date.now()
      await expect(ptyManager.clearUnsubmittedPaste(pane.id, pane.typedAt)).resolves.toBe(false)
      expect(pane.typed()).not.toContain('\x15')
    })

    it('refuses after another brief was typed', async () => {
      const pane = await readyPane()
      sessionOf(pane.id).lastBriefTypedAt = pane.typedAt + 1
      await expect(ptyManager.clearUnsubmittedPaste(pane.id, pane.typedAt)).resolves.toBe(false)
    })

    it('refuses when the shell holds the terminal', async () => {
      const pane = await readyPane()
      pane.out('\x1b[?2004l')
      pane.out(ZSH_PROMPT)
      owns(false)
      await vi.advanceTimersByTimeAsync(1_500)
      await expect(ptyManager.clearUnsubmittedPaste(pane.id, pane.typedAt)).resolves.toBe(false)
      expect(pane.typed()).not.toContain('\x15')
    })
  })

  it('tapAgentOutput sees output until released', () => {
    const pane = spawnClaude()
    ids.push(pane.id)
    const seen: string[] = []
    const untap = ptyManager.tapAgentOutput(pane.id, (d) => seen.push(d))
    pane.out('a')
    untap()
    pane.out('b')
    expect(seen).toEqual(['a'])
  })
})
