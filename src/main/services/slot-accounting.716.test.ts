/**
 * 716 (founder.344, 27 Nov: agentSlots 31 live of 30, 14 queued all night; a pane in state gone, idle 1568 min, still
 * counted). A pane whose agent is gone (exited to its shell, proven by a process census) holds no live slot in the slot
 * snapshot (the sweep, 711's shortfall, heavy_status, the queued panel). Admission keeps its short proof (571).
 *
 * Driven through the real PTYManager (fake node-pty), the 640 harness.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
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
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  agentResidencyObservation: vi.fn(async () => ({ state: 'unknown', takenAt: Date.now(), shellForeground: false })),
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => false),
  agentForegroundObservation: vi.fn(async () => ({ owned: false, takenAt: Date.now() })),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))

import { ptyManager } from './pty-manager'
import * as discovery from './claude-discovery'
import { countsLive, pickSuspensionCandidates, suspensionOrder, type SuspensionRow } from './agent-suspension'
import { describeSlotHolds, type SlotHoldRow } from './slot-holds'

const probe = vi.mocked(discovery.agentResidencyObservation)
const observe = (state: 'present' | 'absent' | 'unknown') => probe.mockImplementation(async () => ({ state, takenAt: Date.now(), shellForeground: state === 'absent' }))
const ids: string[] = []
const agent = (tag: string) => { const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude --resume ${tag}` }); ids.push(id); return id }
const rowOf = (id: string) => ptyManager.getSuspensionSnapshot().find((r) => r.sessionId === id)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { ids.splice(0).forEach((id) => ptyManager.kill(id)); probe.mockReset(); vi.useRealTimers(); vi.restoreAllMocks() })

/** Seen alive by one census, then gone with the shell back on the terminal. */
async function exited(tag: string) {
  const id = agent(tag)
  await vi.advanceTimersByTimeAsync(10 * 60_000) // the launch line is typed and its start watch (with its one relaunch) is over
  observe('present'); await ptyManager.refreshAgentResidents()
  await vi.advanceTimersByTimeAsync(500)
  observe('absent'); await ptyManager.refreshAgentResidents()
  return id
}

describe('716: a gone agent holds no live slot in the snapshot', () => {
  it('stays uncounted long after the census (Ravi X., 1568 min), and stays listed', async () => {
    const id = await exited('ravi')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    const row = rowOf(id)
    expect(row).toMatchObject({ gone: true, uncounted: true })
    expect(countsLive(row!)).toBe(false)
  })

  it('is listed within the 2 s proof too (the base dropped it from the list)', async () => {
    const id = await exited('fresh')
    expect(rowOf(id)).toMatchObject({ gone: true, uncounted: true })
  })

  it('counts again on a human key in that shell, until a new census proves it gone', async () => {
    const id = await exited('typed')
    await vi.advanceTimersByTimeAsync(5_000)
    ptyManager.write(id, 'claude')
    expect(rowOf(id)!.gone).toBeUndefined()
    expect(countsLive(rowOf(id)!)).toBe(true)
  })

  it('control: an unreadable census keeps it counted', async () => {
    const id = await exited('unreadable')
    observe('unknown'); await ptyManager.refreshAgentResidents()
    expect(countsLive(rowOf(id)!)).toBe(true)
  })

  it('an agent only the foreground probe saw alive (a promoted shell: no launch line) is proven gone too', async () => {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'shell' }); ids.push(id)
    ptyManager.setSessionKind(id, 'claude')
    await vi.advanceTimersByTimeAsync(500)
    vi.mocked(discovery.agentForegroundObservation).mockImplementationOnce(async () => ({ owned: true, takenAt: Date.now() }))
    const pm = ptyManager as unknown as { sessions: Map<string, unknown>; agentOwnsPaneForeground(s: unknown): Promise<boolean> }
    await pm.agentOwnsPaneForeground(pm.sessions.get(id))
    await vi.advanceTimersByTimeAsync(61_000)
    observe('absent'); await ptyManager.refreshAgentResidents()
    expect(countsLive(rowOf(id)!)).toBe(false)
  })

  it('control: never seen alive and no launch line stays counted (absence alone proves nothing)', async () => {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'shell' }); ids.push(id)
    ptyManager.setSessionKind(id, 'claude')
    await vi.advanceTimersByTimeAsync(61_000)
    observe('absent'); await ptyManager.refreshAgentResidents()
    expect(countsLive(rowOf(id)!)).toBe(true)
  })
})

const NOW = 1_795_700_000_000
const MIN = 60_000
const srow = (o: Partial<SuspensionRow> & { sessionId: string }): SuspensionRow => ({
  kind: 'claude', visible: false, lastVisibleAt: 0, lastOutputAt: NOW - 60 * MIN, lastHumanInputAt: 0, busy: false, suspended: false, resumable: true, obligations: [], ...o,
})

describe('716: the sweep never offers a gone pane, so its conversation and asks stay as they are', () => {
  const rows = [srow({ sessionId: 'gone', gone: true, uncounted: true }), srow({ sessionId: 'a' })]
  it('neither the idle timer nor a waiter picks it, and it is not counted toward the budget', () => {
    expect(suspensionOrder(rows, MIN, NOW, 'queued', { reclaim: true }).map((r) => r.sessionId)).toEqual(['a'])
    expect(pickSuspensionCandidates(rows, { liveAgentBudget: 1, idleSuspendMinutes: 0 }, NOW, 0, 'queued')).toEqual([])
    expect(pickSuspensionCandidates(rows, { liveAgentBudget: 9, idleSuspendMinutes: 20 }, NOW)).toEqual(['a'])
  })
})

describe('716: the queued panel shows a gone pane as stopped', () => {
  it('lists it under stopped with plain words, not among the slot holders', () => {
    const row: SlotHoldRow = { sessionId: 'g', name: 'Ravi', state: 'idle', visible: true, suspended: false, idleMs: 1568 * MIN, gone: true }
    const holds = describeSlotHolds([row], new Map(), { budget: 30, idleSuspendMinutes: 20, queued: 14, now: NOW })
    expect(holds.live).toBe(0)
    expect(holds.held).toEqual([])
    expect(holds.stopped).toMatchObject([{ name: 'Ravi', reason: 'stopped', why: 'stopped: its agent exited; open to restart or close' }])
  })
})
