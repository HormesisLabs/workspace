import { randomUUID } from 'crypto'
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'

// First run D1: a new user with no `claude` on PATH clicked "Start an agent";
// zsh answered `command not found: claude` and the pane read "starting" for as
// long as they looked, with nothing saying why. Measured on a clean profile
// (tmp/launch/first-run/FINDINGS.md, shots/07-agent-nocli-later.png).

const io = vi.hoisted(() => ({ data: [] as Array<(d: string) => void>, toasts: [] as Array<{ title: string; actions?: Array<{ action: string }> }>, opened: [] as string[] }))

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) }, shell: { openExternal: vi.fn(async (u: string) => { io.opened.push(u) }) } }))
vi.mock('node-pty', () => {
  let pid = 9000
  return {
    spawn: () => {
      let exited: ((event: { exitCode: number }) => void) | undefined
      return {
        pid: ++pid, write: vi.fn(), resize: vi.fn(),
        onData: vi.fn((fn: (d: string) => void) => { io.data.push(fn) }),
        onExit: vi.fn(fn => { exited = fn }),
        kill: vi.fn(() => exited?.({ exitCode: 0 })),
      }
    },
  }
})
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: (t: { title: string }) => { io.toasts.push(t) } }))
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
import { dispatchToastAction } from './toast-actions'
import { AGENT_CLIS, CLI_MISSING_WINDOW_MS } from '../../shared/agent-cli'
import { AgentLivenessHost, type LivenessHostPorts } from './agent-liveness-host'
import { BOOT_GRACE_MS } from './agent-liveness'
import { visibleAgentStatus, AVAILABILITY_LABEL } from '../../shared/agent-visible-status'

const T0 = 1_789_600_000_000
const ids: string[] = []
const at = (ms: number) => vi.setSystemTime(T0 + ms)
const state = (id: string, ms: number) => ptyManager.getAgentStates(T0 + ms)[id]

/** A fresh agent pane whose command has been typed; returns its id and output feed. */
function startedAgent(kind: 'claude' | 'codex' = 'claude'): { id: string; out: (d: string) => void } {
  const id = ptyManager.create({ cwd: process.cwd(), kind, autoCommand: `${kind} --session-id ${randomUUID()}`, deferAutoCommand: true })
  ids.push(id)
  const out = io.data[io.data.length - 1]
  ptyManager.triggerDeferredAutoCommand(id)
  return { id, out }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  at(0)
  io.toasts.length = 0
})
afterEach(() => {
  for (const id of ids.splice(0)) ptyManager.kill(id)
  vi.useRealTimers()
})

describe('D1: an agent CLI that is not installed', () => {
  it('reads as no agent running (not "starting"), and says why once', async () => {
    const { id, out } = startedAgent()
    at(300)
    out("% claude --session-id x --settings '{}'\r\n")
    out('zsh: command not found: claude\r\n% ')
    expect(state(id, 400)).toBe('gone')
    expect(state(id, 60_000)).toBe('gone')
    expect(io.toasts).toHaveLength(1)
    expect(io.toasts[0].title).toBe("Couldn't start Claude Code. It isn't installed on this computer.")
    expect(io.toasts[0].actions?.[0].action).toBe('agent-cli:install:claude')
    expect(dispatchToastAction('agent-cli:install:claude', 't')).toBe(true)
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
    expect(io.opened).toEqual([AGENT_CLIS.claude.installUrl])
    // The shell repeating itself does not repeat the toast.
    out('zsh: command not found: claude\r\n% ')
    expect(io.toasts).toHaveLength(1)
  })

  it('sees the message split across two chunks', () => {
    const { id, out } = startedAgent('codex')
    at(300)
    out('zsh: command not fo')
    out('und: codex\r\n')
    expect(state(id, 400)).toBe('gone')
  })

  it('an installed agent printing the same words later is not mistaken for it', () => {
    const { id, out } = startedAgent()
    at(CLI_MISSING_WINDOW_MS + 1)
    out('zsh: command not found: claude\r\n')
    expect(state(id, CLI_MISSING_WINDOW_MS + 2)).not.toBe('gone')
    expect(io.toasts).toHaveLength(0)
  })

  it('starting the agent again clears it', () => {
    const { id, out } = startedAgent()
    at(300)
    out('zsh: command not found: claude\r\n')
    expect(state(id, 400)).toBe('gone')
    ptyManager.setSessionKind(id, 'shell')
    ptyManager.setSessionKind(id, 'claude')
    expect(state(id, 500)).toBe('starting')
  })
})

// r2 B1 (VERDICT-223-t3): ~2 min after the notice, the liveness sweep read the same pane as "the agent exited"
// and raised a sticky "Needs you · answer" escalation whose "question" was the user's shell prompt. The scenario
// end to end: the real pty-manager facts feed the real liveness host.
describe('D1 through the liveness sweep', () => {
  function sweepHost(ids: string[]) {
    const notify = vi.fn()
    const ports: LivenessHostPorts = {
      panes: () => ids.map((id) => ({ sessionId: id, paneId: `p-${id}`, kind: 'claude', claudeSessionId: null, codexSessionId: null, cwd: '/w', displayName: 'Nora C.' })),
      ptyFacts: (id) => ptyManager.agentLivenessFacts(id),
      conversationPath: async () => null,
      scrollbackTail: async () => '',
      interactions: async () => [],
      markAcknowledgement: async () => {},
      tellAgent: async () => {},
      notify,
      now: () => Date.now(),
    }
    return { host: new AgentLivenessHost(ports), notify }
  }

  it('a pane whose CLI is missing is never an "agent stopped" escalation, and reads "Claude Code isn\'t installed"', async () => {
    const { id, out } = startedAgent()
    at(300)
    out('zsh: command not found: claude\r\n% ')
    const { host, notify } = sweepHost([id])
    at(BOOT_GRACE_MS + 120_000) // well past the boot grace: when the false escalation fired
    await host.sweep()
    expect(host.livenessOf(id)).toMatchObject({ liveness: 'exited', cause: 'cli-missing', relaunchable: false })
    expect(notify).not.toHaveBeenCalled()
    const shown = visibleAgentStatus('gone', false, ptyManager.getSession(id), host.livenessOf(id), Date.now())
    expect(shown).toEqual({ state: 'gone', availability: 'claude-missing' })
    expect(AVAILABILITY_LABEL[shown.availability!]).toBe("Claude Code isn't installed")
  })

  it('control: an agent that really ran and exited still raises the stopped item', async () => {
    const { id, out } = startedAgent()
    at(300)
    out('Welcome to Claude Code\r\n')
    const { host, notify } = sweepHost([id])
    at(BOOT_GRACE_MS + 120_000)
    await host.sweep()
    expect(host.livenessOf(id)).toMatchObject({ liveness: 'exited', cause: 'agent-exited' })
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ sessionId: id, stopped: true }))
  })
})
