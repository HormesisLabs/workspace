/**
 * 298 (founder screenshot, 2 Oct: "29 starting — coming up"): panes restored after a restart, asleep until shown, read as
 * 29 stuck launches. 'starting' is a launch actually in flight; a pane with no agent process by design is asleep; a pane
 * the agent budget is holding says so and starts by itself when a slot frees.
 *
 * Driven through the real PTYManager (fake node-pty), read through the one projection every surface uses
 * (visibleAgentStatus over getAgentStates + getSession, exactly as handlers.ts and agent-list.ts compose it).
 */
import { visibleAgentStatus, AVAILABILITY_LABEL } from '../../shared/agent-visible-status'
import { describe, it, expect, vi, afterEach } from 'vitest'
// 278 r3: this file's fake Claude draws no screen. The Enter's composer evidence (claude-screen.ts) has its own tests
// (claude-screen.278, pty-manager-reassert.278); here it reads as present, so these tests keep testing their own gate.
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))

// pty-manager imports electron + node-pty + several Mac services; stub
// them so the module can be imported under vitest's Node environment
// just to reach the pure `isLoginCapableShell` helper.
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => {
  // Rich enough for create(): each spawn yields an inspectable fake so tests
  // can assert what was typed into the PTY and when.
  const instances: Array<Record<string, unknown>> = []
  return {
    spawn: () => {
      const inst = {
        pid: 4242,
        write: vi.fn(),
        onData: vi.fn(),
        onExit: vi.fn(),
        resize: vi.fn(),
        kill: vi.fn(),
      }
      instances.push(inst)
      return inst
    },
    __ptyInstances: instances,
  }
})
import * as nodePty from 'node-pty'
const ptyInstances = (nodePty as unknown as { __ptyInstances: Array<{ write: ReturnType<typeof vi.fn>; onData: ReturnType<typeof vi.fn> }> })
  .__ptyInstances
vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({
  appendScrollback: () => {},
  readScrollback: () => Promise.resolve({ data: '' }),
}))
vi.mock('./terminal-theme', () => ({
  getColorScheme: () => 'dark',
  colorfgbgFor: () => '15;0',
}))
// The readiness gate's ground-truth signal: does the agent own the tty's
// FOREGROUND process group (the kernel's input-routing answer)? Tests flip
// the mock to simulate the shell vs the agent holding the terminal.
vi.mock('./claude-discovery', () => {
  const agentOwnsForeground = vi.fn(async (_pid: number, _agent: 'claude' | 'codex') => false)
  return {
    agentResidencyObservation: vi.fn(async () => ({ state: 'unknown', takenAt: Date.now(), shellForeground: false })),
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
  // Real module (create() uses its pure helpers, e.g. isFreshClaudeStart /
  // injectClaudeSessionId), with only the env-dependent bits stubbed.
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '',
  claudeThemeFlag: () => '',
  claudeSpawnPromptFlag: () => '',
}))

import { ptyManager } from './pty-manager'

const shown = (id: string) => visibleAgentStatus(ptyManager.getAgentStates()[id] ?? 'gone', false, ptyManager.getSession(id), undefined, Date.now())
const launched = (first: number, tag: string) => ptyInstances.slice(first).filter(p => p.write.mock.calls.some(c => String(c[0]).includes(tag))).length
const ids: string[] = []
afterEach(() => { ids.splice(0).forEach(id => ptyManager.kill(id)); vi.useRealTimers(); vi.restoreAllMocks() })

describe('298: starting means a launch in flight, nothing else', () => {
  it('a restored pane suspended until shown is asleep, not starting', () => {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume restored-298', deferAutoCommand: true })
    ids.push(id)
    ptyManager.markSuspended(id)
    expect(shown(id)).toEqual({ state: 'unknown', availability: 'suspended' })
    expect(AVAILABILITY_LABEL.suspended).toBe('Asleep')
  })

  it('a restored pane whose resume never fired (its terminal never mounted) is asleep, not starting', () => {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex', autoCommand: 'codex resume restored-298', deferAutoCommand: true })
    ids.push(id)
    expect(ptyManager.getSession(id)!.agentStartedAt).toBeUndefined()
    expect(shown(id)).toEqual({ state: 'unknown', availability: 'suspended' })
  })

  it('a pane the restore plan keeps asleep is asleep while it waits for its scheduler turn', () => {
    expect(visibleAgentStatus('gone', 'asleep')).toEqual({ state: 'unknown', availability: 'suspended' })
    // A pane the plan restores LIVE is a launch the scheduler is bringing up.
    expect(visibleAgentStatus('gone', true)).toEqual({ state: 'starting', availability: 'pending' })
  })

  it('a fresh launch counts as starting, then idle once its prompt is proven ready', async () => {
    vi.useFakeTimers()
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude' })
    ids.push(id)
    await vi.advanceTimersByTimeAsync(400)
    expect(ptyManager.getSession(id)!.agentStartedAt).toBeDefined()
    expect(shown(id).state).toBe('starting')
    await vi.advanceTimersByTimeAsync(11_000)
    ptyManager.setAgentHookState(id, 'stop')
    expect(shown(id)).toEqual({ state: 'idle' })
  })
})

describe('298: a launch the agent budget holds', () => {
  it('shows Waiting to start · agent budget full (never starting), then starts by itself when a slot frees', async () => {
    const settings = await import('./settings')
    vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: 1, idleSuspendMinutes: 0, scrollbackMB: 16 })
    vi.useFakeTimers()
    const first = ptyInstances.length
    ids.push(ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume incumbent-298' }))
    // A brand-new agent (no conversation yet), spawned while the budget is full.
    const waiter = ptyManager.create({ cwd: process.cwd(), kind: 'codex', autoCommand: 'codex fresh-298', deferAutoCommand: true })
    ids.push(waiter)
    expect(ptyManager.triggerDeferredAutoCommand(waiter)).toBe(false)
    await vi.advanceTimersByTimeAsync(400)
    expect(launched(first, 'fresh-298')).toBe(0)
    const status = shown(waiter)
    expect(status.state).not.toBe('starting')
    expect(status.availability).toBe('launch-deferred')
    expect(AVAILABILITY_LABEL[status.availability!]).toBe('Queued · budget full') // 308: was 'Waiting to start · agent budget full'
    // Still waiting minutes later: it never drifts into "starting" while it holds.
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(launched(first, 'fresh-298')).toBe(0)
    expect(shown(waiter).state).not.toBe('starting')
    // A slot frees: no reveal, no click — the budget retry starts it.
    ptyManager.kill(ids.shift()!)
    await vi.advanceTimersByTimeAsync(16_000)
    expect(launched(first, 'fresh-298')).toBe(1)
    expect(ptyManager.getSession(waiter)!.launchDeferred).toBe(false)
    expect(shown(waiter).state).toBe('starting')
  })
})
