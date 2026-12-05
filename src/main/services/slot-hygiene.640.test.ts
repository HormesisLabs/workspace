/**
 * 640 (founder, 14 Nov: "What are 30 agents filled with since they're doing nothing … it is still problematic").
 * Measured on his fleet that morning (34 live panes, read-only): 8 Claude panes stopped for hours to a day at
 * "You've hit your weekly limit · resets …" (7) or "Please run /login" (1), every one counted live; and ~10 panes of
 * scheduled graph runs that had already FAILED ("no agent slot for 30 min"): the run gave up, but each pane stayed in the
 * slot queue, started when a slot freed, and sat at an empty prompt holding it. Real work waited 30–90 min for slots.
 *
 * Driven through the real PTYManager (fake node-pty), the 308 harness.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))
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
import { switchRefusal } from './accounts/switch'
import { FEATURES } from '../../shared/feature-flags'

const report = (body: string) => `\x1b]7501;${body}\x07`
const QUERY = '\x1b]7501;?\x07'
const PAINT = '\x1b[2J\x1b[H\x1b[38;2;215;119;87m✻\x1b[39m Welcome to Claude Code\r\n╭──╮\r\n❯ \r\n'

let first = 0
const ids: string[] = []
const launched = (tag: string) => ptyInstances.slice(first).filter((p) => p.write.mock.calls.some((c) => String(c[0]).includes(tag))).length
/** A live agent and the function that feeds its PTY output. */
function live(tag: string): { id: string; out: (d: string) => void } {
  const at = ptyInstances.length
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude --resume ${tag}` })
  ids.push(id)
  const out = ptyInstances[at].onData.mock.calls[0][0] as (d: string) => void
  return { id, out }
}
/** workspace.openClaudePane (and a graph node's spawn): an explicit spawn. */
const spawn = (tag: string) => { const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude ${tag}`, demand: 'spawn' }); ids.push(id); return id }
const budgetOf = async (n: number) => {
  const settings = await import('./settings')
  vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: n, idleSuspendMinutes: 0, scrollbackMB: 16 } as never)
}
const counts = () => ptyManager.getSuspensionCounts()

beforeEach(() => { first = ptyInstances.length; vi.useFakeTimers(); (FEATURES as { programStatus: boolean }).programStatus = true })
afterEach(async () => {
  ;(FEATURES as { programStatus: boolean }).programStatus = false
  ptyManager.setAgentBudgetReclaimer(null)
  ids.splice(0).forEach((id) => ptyManager.kill(id))
  await (ptyManager as unknown as { draftInbox: { failAll(r: string, g: number): Promise<void> } }).draftInbox.failAll('test over', 0)
  vi.useRealTimers(); vi.restoreAllMocks()
})

/** The founder's fleet at 09:15Z: 34 live of a 34 budget, 8 of them stopped (7 at the weekly limit, 1 at /login). */
async function founderFleet() {
  await budgetOf(34)
  const panes = Array.from({ length: 34 }, (_, i) => live(`agent-${i}`))
  await vi.advanceTimersByTimeAsync(2_000)
  expect(counts().liveAgents).toBe(34)
  const limitAt = Date.now()
  const usage = panes.slice(0, 7)
  for (const p of usage) {
    p.out(QUERY)
    // Claude's limit menu: it reports blocked (no kind), as on his fleet ("osc7501:blocked").
    p.out(report('state=blocked:app=claude-code'))
    ptyManager.setCapacityStop(p.id, { kind: 'usage', at: limitAt })
  }
  const login = panes[7]
  login.out(QUERY)
  login.out(report('state=blocked:app=claude-code:kind=auth'))
  return { panes, usage, login }
}

describe('640: an agent stopped at its limit or a sign-in prompt holds no live slot', () => {
  it('founder shape: 34 live with 8 stopped counts 26 live, and real work starts at once', async () => {
    const { usage, login } = await founderFleet()
    expect(ptyManager.getAgentStates()[usage[0].id]).toBe('blocked')
    expect(counts()).toMatchObject({ liveAgents: 26, stoppedAgents: 8 })
    expect(ptyManager.capacityStopOf(login.id)?.kind).toBe('login')
    expect(ptyManager.capacityStopOf(usage[0].id)?.kind).toBe('usage')
    expect(ptyManager.liveAgentsShown()).toBe(26)
    // The suspension sweep reads the same arithmetic.
    expect(ptyManager.getSuspensionSnapshot().filter((r) => !r.suspended && !r.uncounted)).toHaveLength(26)
    const work = spawn('real-work-640')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ptyManager.budgetHold(work)).toBeNull()
    expect(launched('real-work-640')).toBe(1)
  })

  it('a stopped pane can be moved: it reads idle to the move, a real prompt still reads blocked', async () => {
    const { usage, panes } = await founderFleet()
    const move = ptyManager.getMoveSnapshot(usage[0].id)!
    expect(move.state).toBe('idle')
    expect(move.capacityStop?.kind).toBe('usage')
    expect(switchRefusal(move, false)).toBeNull()
    // A permission prompt is not a stop: still blocked, still counted, still refused.
    const asking = panes[20]
    asking.out(QUERY)
    asking.out(report('state=blocked:app=claude-code:kind=permission'))
    expect(ptyManager.capacityStopOf(asking.id)).toBeNull()
    expect(switchRefusal(ptyManager.getMoveSnapshot(asking.id), false)?.code).toBe('turn')
  })

  it('keys pressed on the limit menu are not a draft once the composer is known empty; typed text still is', async () => {
    const { usage } = await founderFleet()
    ptyManager.write(usage[1].id, '\r') // an answer on the limit menu: the line tracker knows the composer is empty
    expect(ptyManager.getMoveSnapshot(usage[1].id)?.draft).toBe(false)
    ptyManager.write(usage[2].id, 'half a sentence')
    expect(ptyManager.getMoveSnapshot(usage[2].id)?.draft).toBe(true)
  })

  it('it counts again the moment it works, and a stop older than its run never counts', async () => {
    const { usage } = await founderFleet()
    // Booted (painted, quiet): only then does a report other than blocked decide the state (579).
    usage[0].out(PAINT)
    await vi.advanceTimersByTimeAsync(12_000)
    expect(ptyManager.capacityStopOf(usage[0].id)?.kind).toBe('usage')
    usage[0].out(report('state=working:app=claude-code'))
    expect(ptyManager.capacityStopOf(usage[0].id)).toBeNull()
    expect(counts()).toMatchObject({ liveAgents: 27, stoppedAgents: 7 })
    // Health clears it (a newer turn in the transcript): counted.
    ptyManager.setCapacityStop(usage[1].id, null)
    expect(counts().stoppedAgents).toBe(6)
    // A relaunched agent (moved to another account) whose transcript still ends on the old stop.
    const fresh = live('moved-640')
    await vi.advanceTimersByTimeAsync(1_000)
    ptyManager.setCapacityStop(fresh.id, { kind: 'usage', at: Date.now() - 60 * 60_000 })
    expect(ptyManager.capacityStopOf(fresh.id)).toBeNull()
  })
})

describe('640: a graph node the run gave up on does not start later and hold a slot', () => {
  it('founder shape: 10 queued node panes dropped, 8 stops free 8 slots, the real worker gets one at once', async () => {
    await budgetOf(34)
    Array.from({ length: 34 }, (_, i) => live(`busy-${i}`))
    await vi.advanceTimersByTimeAsync(2_000)
    const nodes = Array.from({ length: 10 }, (_, i) => spawn(`node-${i}-640`))
    await vi.advanceTimersByTimeAsync(1_000)
    for (const n of nodes) expect(ptyManager.budgetHold(n)).not.toBeNull()
    // Each run: "no agent slot for 30 min", its brief withdrawn → the runner drops the pane's queued start.
    for (const n of nodes) expect(ptyManager.dropQueuedStart(n)).toBe(true)
    for (const n of nodes) expect(ptyManager.budgetHold(n)).toBeNull()
    const worker = spawn('real-worker-640')
    // 8 agents stop at their limit: 8 slots free.
    const live34 = ids.slice(0, 34)
    for (const id of live34.slice(0, 8)) ptyManager.setCapacityStop(id, { kind: 'usage', at: Date.now() })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(launched('real-worker-640')).toBe(1)
    expect(ptyManager.budgetHold(worker)).toBeNull()
    expect(nodes.filter((_, i) => launched(`node-${i}-640`) > 0)).toHaveLength(0)
    expect(counts().liveAgents).toBe(27)
  })

  it('a dropped pane stays asleep and wakes (queued again) on a message; a pane with mail waiting is never dropped', async () => {
    await budgetOf(1)
    live('one-640')
    await vi.advanceTimersByTimeAsync(1_000)
    const node = spawn('node-wake-640')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ptyManager.dropQueuedStart(node)).toBe(true)
    expect(ptyManager.getMoveSnapshot(node)?.suspended).toBe(true)
    void ptyManager.queueInput(node, 'the run resumed: here is your brief', { source: 'graph-resume' }).delivery.catch(() => {})
    await vi.advanceTimersByTimeAsync(100)
    expect(ptyManager.budgetHold(node)).not.toBeNull()
    // Mail waits in its inbox: the drop refuses.
    expect(ptyManager.dropQueuedStart(node)).toBe(false)
    expect(ptyManager.dropQueuedStart('no-such-pane')).toBe(false)
  })
})
