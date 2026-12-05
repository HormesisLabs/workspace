import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
// 278 r3: this file's fake Claude draws no screen. The Enter's composer evidence (claude-screen.ts) has its own tests
// (claude-screen.278, pty-manager-reassert.278); here it reads as present, so these tests keep testing their own gate.
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))

// 241: a brief to a pane whose agent has EXITED used to wait the full 60 s and fail as "agent never became ready".
// It now fails at once with AgentExitedError — r2: only on PRESENT evidence (a fresh process walk, nothing agent-like
// since the sweep's verdict), never on the cached verdict alone. The REAL create() → gate path against a fake
// node-pty (the founder.139 / 230 harness), and verifier F's same-PTY restart probe on the REAL AgentLivenessHost.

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
import { agentForegroundObservation, findAgentDescendantPid } from './claude-discovery'
const observe = vi.mocked(agentForegroundObservation)
const walk = vi.mocked(findAgentDescendantPid)
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '',
  claudeThemeFlag: () => '',
  claudeSpawnPromptFlag: () => '',
}))

import { ptyManager } from './pty-manager'

import { AgentExitedError, AgentNotReadyError } from './pty-manager'
import { AgentLivenessHost, type LivenessHostPorts } from './agent-liveness-host'
import { exitedVerdictProbe } from './agent-liveness-wiring'

type Kind = 'claude' | 'codex'
function spawn(kind: Kind = 'claude'): string {
  return ptyManager.create({ cwd: process.cwd(), kind, autoCommand: kind })
}

/** The REAL liveness host, wired to pty-manager exactly as agent-liveness-wiring does (r2: the verdict's time travels). */
function wireLiveness(panes: Array<{ id: string; kind: Kind }>, alive: Record<string, boolean>) {
  const ports: LivenessHostPorts = {
    panes: () => panes.map((p) => ({ sessionId: p.id, paneId: `pane-${p.id}`, kind: p.kind, claudeSessionId: null, codexSessionId: null, cwd: '/w', displayName: p.id })),
    ptyFacts: async (id) => ({ kind: panes.find((p) => p.id === id)!.kind, startedAt: Date.now() - 3_600_000, lastAgentOutputAt: 0, deferred: false, agentProcessAlive: alive[id] ?? true }),
    conversationPath: async () => '/t.jsonl', scrollbackTail: async () => '', interactions: async () => [],
    markAcknowledgement: vi.fn(async () => {}), tellAgent: vi.fn(async () => {}), notify: vi.fn(), now: () => Date.now(),
  }
  const host = new AgentLivenessHost(ports)
  ptyManager.setAgentExitedProbe(exitedVerdictProbe(host)) // the wiring's own probe
  // The fresh walk sees the same truth the sweep does.
  walk.mockImplementation(async () => null)
  const setAlive = (id: string, on: boolean) => { alive[id] = on; walk.mockImplementation(async () => (Object.values(alive).some(Boolean) ? 777 : null)) }
  return { host, setAlive }
}

describe('241 · a brief to an exited agent fails at once — only on present evidence (r2)', () => {
  const ids: string[] = []
  beforeEach(() => {
    vi.useFakeTimers()
    observe.mockReset()
    observe.mockImplementation(async () => ({ owned: false, takenAt: Date.now() })) // an exited agent owns nothing
    walk.mockReset()
    walk.mockImplementation(async () => null)
  })
  afterEach(() => {
    ids.splice(0).forEach((id) => ptyManager.kill(id))
    ptyManager.setAgentExitedProbe(null)
    vi.useRealTimers()
  })

  it('swept exited and the walk finds no agent → rejected within one poll with AgentExitedError, nothing written to the pty', async () => {
    const id = spawn(); ids.push(id)
    const L = wireLiveness([{ id, kind: 'claude' }], { [id]: false })
    await L.host.sweep()
    let err: unknown
    ptyManager.typeSubmit(id, 'the brief').catch((e) => { err = e })
    await vi.advanceTimersByTimeAsync(3_000)
    expect(err).toBeInstanceOf(AgentExitedError)
    expect(err).not.toBeInstanceOf(AgentNotReadyError) // distinct: waiting longer will not help
    expect(String((err as Error).message)).toMatch(/has exited.*nothing was typed/)
    const writes = ptyInstances[ptyInstances.length - 1].write.mock.calls.map((c) => String(c[0]))
    expect(writes.some((w) => w.includes('the brief'))).toBe(false)
  })

  it.each(['claude', 'codex'] as const)('verifier F: %s restarted in the SAME PTY before the next sweep — the stale verdict refuses nothing; the brief waits', async (kind) => {
    const id = spawn(kind); ids.push(id)
    const L = wireLiveness([{ id, kind }], { [id]: false })
    await L.host.sweep()
    expect(L.host.livenessOf(id)?.liveness).toBe('exited')
    L.setAlive(id, true) // `claude --resume` / `codex` typed at the shell prompt: same PTY session id, no sweep yet
    expect(await ptyManager.agentExitedNow(id)).toBe(false)
    let err: unknown
    ptyManager.typeSubmit(id, 'the brief').catch((e) => { err = e })
    await vi.advanceTimersByTimeAsync(10_000) // it is booting: not yet ready, and not refused
    expect(err).toBeUndefined()
  })

  it('a foreground re-take after the verdict outranks it, even before the walk would', async () => {
    const id = spawn(); ids.push(id)
    const L = wireLiveness([{ id, kind: 'claude' }], { [id]: false })
    await L.host.sweep()
    walk.mockImplementation(async () => { throw new Error('the walk must not be needed') })
    observe.mockImplementation(async () => ({ owned: true, takenAt: Date.now() })) // the restarted agent owns the tty
    let err: unknown
    ptyManager.typeSubmit(id, 'the brief').catch((e) => { err = e })
    await vi.advanceTimersByTimeAsync(3_000)
    expect(err).toBeUndefined()
    expect(await ptyManager.agentExitedNow(id)).toBe(false)
  })

  it('no verdict yet (never swept) → waits; a walk that fails → waits (doubt never refuses)', async () => {
    const id = spawn(); ids.push(id)
    const L = wireLiveness([{ id, kind: 'claude' }], { [id]: false })
    expect(await ptyManager.agentExitedNow(id)).toBe(false) // no sweep yet
    await L.host.sweep()
    walk.mockImplementation(async () => { throw new Error('ps failed') })
    expect(await ptyManager.agentExitedNow(id)).toBe(false)
    let err: unknown
    ptyManager.typeSubmit(id, 'the brief').catch((e) => { err = e })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(err).toBeUndefined()
  })

  it('a probe that throws is no evidence; a slow boot with no verdict still waits', async () => {
    const id = spawn(); ids.push(id)
    ptyManager.setAgentExitedProbe(() => { throw new Error('sweep unavailable') })
    expect(await ptyManager.agentExitedNow(id)).toBe(false)
    let err: unknown
    ptyManager.typeSubmit(id, 'the brief').catch((e) => { err = e })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(err).toBeUndefined()
  })
})

it('241 r2: the wiring probe carries the verdict\'s time, `false` without an exited verdict', () => {
  const v: Record<string, unknown> = { a: { liveness: 'exited', observedAt: 1234 }, b: { liveness: 'exited' }, c: { liveness: 'live', observedAt: 9 } }
  const probe = exitedVerdictProbe({ livenessOf: (id: string) => v[id] as never })
  expect([probe('a'), probe('b'), probe('c'), probe('none')]).toEqual([1234, true, false, false])
})
