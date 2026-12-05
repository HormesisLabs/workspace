import { randomUUID } from 'crypto'
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'

// D30: truthful agent state. A resumed or restored agent that paints nothing
// and prints nothing until its next turn used to read "starting" forever (59
// panes on founder.140). Starting now ends on proof of a ready prompt, times
// out to "unknown", and an idle agent with its own background work reads
// "monitoring".

const fg = vi.hoisted(() => ({ owned: false, calls: 0, instants: new Set<number>() }))
const rows = vi.hoisted(() => ({ list: [] as Array<{ pid: number; ppid: number; comm: string; command: string }> }))

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => {
  let pid = 7000
  return {
    spawn: () => {
      let exited: ((event: { exitCode: number }) => void) | undefined
      return { pid: ++pid, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(fn => { exited = fn }), resize: vi.fn(), kill: vi.fn(() => exited?.({ exitCode: 0 })) }
    },
  }
})
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => fg.owned),
  agentForegroundObservation: vi.fn(async () => { fg.calls++; fg.instants.add(Date.now()); return { owned: fg.owned, takenAt: Date.now() } }),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '',
  claudeThemeFlag: () => '',
  claudeSpawnPromptFlag: () => '',
}))
// Real process-tree code over a fake table; no transcript reads in these tests.
vi.mock('./pane-archive-signals', async (orig) => ({
  ...(await orig<typeof import('./pane-archive-signals')>()),
  readProcessRows: vi.fn(async () => rows.list),
  TranscriptScheduleReader: class { async evidenceFor() { return { active: false, evidence: [] } } },
}))

import { ptyManager } from './pty-manager'
import { STARTING_TIMEOUT_MS } from '../../shared/agent-busy'
import { READINESS_BACKOFF_MS } from './pty-manager'

const T0 = 1_789_500_000_000
const ids: string[] = []
const at = (ms: number) => vi.setSystemTime(T0 + ms)
/** Let async probes (foreground observation) settle under fake timers. */
const flush = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0)) }

/** A restored agent pane: a shell holding a deferred `claude --resume`, then
 *  the renderer mounts and the resume fires. */
function restoredAgent(): string {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude --resume ${randomUUID()}`, deferAutoCommand: true })
  ids.push(id)
  return id
}

const state = (id: string, ms: number) => ptyManager.getAgentStates(T0 + ms)[id]

beforeEach(() => {
  // Only the clock: the foreground probe is a real async chain (a dynamic
  // import, then the observation) that must be able to settle.
  vi.useFakeTimers({ toFake: ['Date'] })
  at(0)
  fg.owned = false
  fg.calls = 0
  fg.instants.clear()
  rows.list = []
})
afterEach(() => {
  for (const id of ids.splice(0)) ptyManager.kill(id)
  vi.useRealTimers()
})

describe('D30: starting ends on proof of a ready prompt', () => {
  it('a restored pane whose resume never fired is idle, not starting', () => {
    const id = restoredAgent()
    at(STARTING_TIMEOUT_MS * 2)
    expect(state(id, STARTING_TIMEOUT_MS * 2)).toBe('idle')
  })

  it('a resumed agent that paints nothing settles to idle once it owns the terminal and is quiet', async () => {
    const id = restoredAgent()
    ptyManager.triggerDeferredAutoCommand(id)
    at(11_000) // past the boot-reprint grace
    expect(state(id, 11_000)).toBe('starting')
    fg.owned = true
    ptyManager.getAgentStates(T0 + 11_000) // kicks the foreground probe
    await flush()
    at(13_500) // owned ≥2s, output quiet since spawn
    ptyManager.getAgentStates(T0 + 13_500)
    await flush()
    expect(state(id, 13_500)).toBe('idle')
    // Latched: losing the foreground later does not bring "starting" back.
    fg.owned = false
    at(30_000)
    expect(state(id, 30_000)).toBe('idle')
  })

  it('never proven ready: starting until the timeout, then unknown', async () => {
    const id = restoredAgent()
    ptyManager.triggerDeferredAutoCommand(id)
    at(STARTING_TIMEOUT_MS - 1)
    ptyManager.getAgentStates(T0 + STARTING_TIMEOUT_MS - 1)
    await flush()
    expect(state(id, STARTING_TIMEOUT_MS - 1)).toBe('starting')
    at(STARTING_TIMEOUT_MS + 1)
    expect(state(id, STARTING_TIMEOUT_MS + 1)).toBe('unknown')
  })

  it('a lifecycle hook from the agent proves its prompt', () => {
    const id = restoredAgent()
    ptyManager.triggerDeferredAutoCommand(id)
    at(11_000)
    ptyManager.setAgentHookState(id, 'stop')
    expect(state(id, 11_000)).toBe('idle')
  })

  it('human typing after the agent started proves it; typing into the shell before does not', () => {
    const id = restoredAgent()
    at(1_000)
    ptyManager.write(id, 'x') // shell, before the resume
    at(2_000)
    ptyManager.triggerDeferredAutoCommand(id)
    at(12_000)
    expect(state(id, 12_000)).toBe('starting')
    at(12_500)
    ptyManager.write(id, 'y')
    at(20_000)
    expect(state(id, 20_000)).toBe('idle')
  })

  it('a new run of the agent (suspend then wake) must prove readiness again', () => {
    const id = restoredAgent()
    ptyManager.triggerDeferredAutoCommand(id)
    at(11_000)
    ptyManager.setAgentHookState(id, 'stop')
    expect(state(id, 11_000)).toBe('idle')
    ptyManager.markSuspended(id)
    expect(state(id, 11_000)).toBe('idle') // suspended reads idle
    // Wake: the deferred command is gone, so re-arm one and fire it.
    ;(ptyManager.getSession(id) as { pendingAutoCommand: string | null }).pendingAutoCommand = 'claude --resume 11111111-2222-4333-8444-555555555555'
    at(12_000)
    ptyManager.wakeSuspended(id)
    at(23_000)
    expect(state(id, 23_000)).toBe('starting')
  })
})

describe('D30: monitoring', () => {
  it('an idle agent with a live background task of its own reads monitoring; the task ending returns it to idle', async () => {
    const id = restoredAgent()
    ptyManager.triggerDeferredAutoCommand(id)
    at(11_000)
    ptyManager.setAgentHookState(id, 'stop')
    const shell = ptyManager.getSession(id)!.pty.pid
    rows.list = [
      { pid: shell, ppid: 1, comm: '-zsh', command: '-zsh' },
      { pid: shell + 1, ppid: shell, comm: 'claude', command: 'claude --resume x' },
      { pid: shell + 2, ppid: shell + 1, comm: 'tail', command: 'tail -f deploy.log' },
    ]
    const probes = (ptyManager as unknown as { monitoringProbes(): Parameters<typeof ptyManager.monitoringTracker.refresh>[0] }).monitoringProbes()
    await ptyManager.monitoringTracker.refresh(probes, T0 + 11_000)
    expect(state(id, 11_000)).toBe('monitoring')
    expect(ptyManager.monitoringTracker.get(id, T0 + 11_000)?.evidence).toEqual(['background task: tail -f deploy.log'])

    rows.list = rows.list.slice(0, 2)
    await ptyManager.monitoringTracker.refresh(probes, T0 + 12_000)
    expect(state(id, 12_000)).toBe('idle')
  })

  it('monitoring never hides work or a question', async () => {
    const id = restoredAgent()
    ptyManager.triggerDeferredAutoCommand(id)
    at(11_000)
    const shell = ptyManager.getSession(id)!.pty.pid
    rows.list = [
      { pid: shell, ppid: 1, comm: '-zsh', command: '-zsh' },
      { pid: shell + 1, ppid: shell, comm: 'claude', command: 'claude' },
      { pid: shell + 2, ppid: shell + 1, comm: 'sleep', command: 'sleep 600' },
    ]
    const probes = (ptyManager as unknown as { monitoringProbes(): Parameters<typeof ptyManager.monitoringTracker.refresh>[0] }).monitoringProbes()
    await ptyManager.monitoringTracker.refresh(probes, T0 + 11_000)
    ptyManager.setAgentHookState(id, 'notification', 'Claude needs your permission to use Bash')
    expect(state(id, 11_000)).toBe('blocked')
  })
})

describe('D30 r2: readiness probes stay cheap (every probe is a fleet-wide ps)', () => {
  it('a codex pane with a lifecycle state is never foreground-probed, however often states are read', async () => {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex', autoCommand: 'codex resume 019', deferAutoCommand: true })
    ids.push(id)
    ptyManager.triggerDeferredAutoCommand(id)
    ptyManager.setCodexLifecycle(id, 'idle')
    for (let t = 11_000; t < 60_000; t += 500) { at(t); ptyManager.getAgentStates(T0 + t) }
    await flush()
    expect(fg.calls).toBe(0)
  })

  it('an unknown pane (never ready) is probed at most once per backoff window, not on every read', async () => {
    const id = restoredAgent()
    ptyManager.triggerDeferredAutoCommand(id)
    at(STARTING_TIMEOUT_MS + 1)
    expect(state(id, STARTING_TIMEOUT_MS + 1)).toBe('unknown')
    await flush()
    const before = fg.calls
    for (let t = STARTING_TIMEOUT_MS + 500; t < STARTING_TIMEOUT_MS + READINESS_BACKOFF_MS; t += 500) { at(t); ptyManager.getAgentStates(T0 + t) }
    await flush()
    expect(fg.calls - before).toBe(0)
    at(STARTING_TIMEOUT_MS + READINESS_BACKOFF_MS + 1)
    ptyManager.getAgentStates(T0 + STARTING_TIMEOUT_MS + READINESS_BACKOFF_MS + 1)
    await flush()
    expect(fg.calls - before).toBe(1)
  })

  it('a hook-proven pane is not probed either', async () => {
    const id = restoredAgent()
    ptyManager.triggerDeferredAutoCommand(id)
    at(11_000)
    ptyManager.setAgentHookState(id, 'stop')
    for (let t = 11_000; t < 20_000; t += 500) { at(t); ptyManager.getAgentStates(T0 + t) }
    await flush()
    expect(fg.calls).toBe(0)
  })
})

describe('D30 r2: monitoring is at its prompt', () => {
  it('a monitoring Claude keeps its composer draft after Ctrl-L (WS-027 r7: any key press is a draft)', async () => {
    const id = restoredAgent()
    ptyManager.triggerDeferredAutoCommand(id)
    at(11_000)
    ptyManager.setAgentHookState(id, 'stop')
    const shell = ptyManager.getSession(id)!.pty.pid
    rows.list = [
      { pid: shell, ppid: 1, comm: '-zsh', command: '-zsh' },
      { pid: shell + 1, ppid: shell, comm: 'claude', command: 'claude' },
      { pid: shell + 2, ppid: shell + 1, comm: 'sh', command: 'sh -c until test -f done; do sleep 30; done' },
    ]
    const probes = (ptyManager as unknown as { monitoringProbes(): Parameters<typeof ptyManager.monitoringTracker.refresh>[0] }).monitoringProbes()
    await ptyManager.monitoringTracker.refresh(probes, T0 + 11_000)
    expect(state(id, 11_000)).toBe('monitoring')
    at(12_000)
    ptyManager.write(id, 'half a thought')
    expect(ptyManager.getMoveSnapshot(id, T0 + 12_000)?.draft).toBe(true)
    at(13_000)
    ptyManager.write(id, '\x0c')
    expect(ptyManager.getMoveSnapshot(id, T0 + 13_000)?.draft).toBe(true)
  })
})

describe('D30 r3: past-timeout probing is bounded at FLEET level', () => {
  it('12 never-ready panes with staggered starts, read by three callers at different cadences: ≤ 20 probe instants in 300 s', async () => {
    // Panes resume 1.3 s apart, so they cross STARTING_TIMEOUT_MS at different
    // moments; per-pane stamps let their 15 s phases spread into a ps every
    // couple of seconds (120 instants in 300 s on r2).
    const panes: string[] = []
    for (let i = 0; i < 12; i++) {
      at(i * 1_300)
      const id = restoredAgent()
      ptyManager.triggerDeferredAutoCommand(id)
      panes.push(id)
    }
    const callers: Array<{ every: number; read: (now: number) => unknown }> = [
      { every: 2_000, read: (now) => ptyManager.getAgentStates(now) }, // renderer poll
      { every: 3_000, read: (now) => ptyManager.getAgentActivity(now) }, // coordinator list
      { every: 7_500, read: (now) => ptyManager.getHealthRows(now) }, // Health
    ]
    // A probe instant = the moment kickStateProbes asks, recorded at entry
    // (the real observation shares one ps snapshot per instant).
    const asked: number[] = []
    const mgr = ptyManager as unknown as { agentOwnsPaneForeground(s: unknown): Promise<boolean> }
    const original = mgr.agentOwnsPaneForeground.bind(ptyManager)
    const spy = vi.spyOn(mgr, 'agentOwnsPaneForeground').mockImplementation((s) => { asked.push(Date.now()); return original(s) })
    const START = 120_000 // every pane is past the timeout
    const END = START + 300_000
    for (let t = 16_000; t <= END; t += 500) {
      at(t)
      for (const c of callers) if (t % c.every === 0) c.read(T0 + t)
      if (t === START) { await flush(); asked.length = 0 }
      if (t % 5_000 === 0) await flush()
    }
    await flush()
    spy.mockRestore()
    expect(panes.every((id) => state(id, END) === 'unknown')).toBe(true)
    const instants = new Set(asked)
    expect(instants.size).toBeGreaterThan(0) // still re-checked, just rarely
    expect(instants.size).toBeLessThanOrEqual(20)
    // …and every due pane is asked at the same instant (one shared ps each).
    expect(asked.length).toBe(instants.size * 12)
  })
})


it.each(['claude', 'codex'] as const)('542 %s cold attachment snapshots the current screen with the matching output offset', async kind => {
  const id = ptyManager.create({ cwd: process.cwd(), kind })
  ids.push(id)
  const session = ptyManager.getSession(id)!
  const output = vi.mocked(session.pty.onData).mock.calls[0][0]
  const before = '\x1b[2J\x1b[1;1HWhich launch date?'
  output(before)
  const framePromise = ptyManager.terminalSnapshot(id)
  output(' NEW')
  const frame = await framePromise
  expect(frame?.offset).toBe(before.length)
  expect(frame?.data).toContain('Which launch date?')
  expect(frame?.data).not.toContain('NEW')
  const newer = await ptyManager.terminalSnapshot(id)
  expect(newer?.offset).toBe(before.length + 4)
  expect(newer?.data).toContain(' NEW')
  expect(session.pty.write).not.toHaveBeenCalled()
})

it('542 current screen includes Workspace notices shown only in the renderer stream', async () => {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude' })
  ids.push(id)
  const session = ptyManager.getSession(id)!
  vi.mocked(session.pty.onData).mock.calls[0][0]('Ready')
  ptyManager.printNotice(id, 'Waiting for your sign-in')
  const frame = await ptyManager.terminalSnapshot(id)
  expect(frame?.data).toContain('Waiting for your sign-in')
  expect(session.pty.write).not.toHaveBeenCalled()
})
