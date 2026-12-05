/**
 * 451 (PM ruling A, 21 Oct), the PTY half, through the real PTYManager (fake node-pty; the 308 harness):
 *  - a spawn whose heavy command was queued (202) has its pane at once and its command HELD: no timer, mount trigger,
 *    wake or reveal types it; `releaseHeavyHold` does, when the broker starts the ticket. It reads "Queued · heavy slot".
 *  - at memory red (memory-budget target set by the governor) a BACKGROUND wake waits against the memory-lowered
 *    budget and says so; an explicit spawn is measured against the configured budget as before; clearing the target
 *    and nudging the waiters lets the background wake start.
 */
import { visibleAgentStatus, availabilityLabel } from '../../shared/agent-visible-status'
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
const ptyInstances = (nodePty as unknown as { __ptyInstances: Array<{ write: ReturnType<typeof vi.fn> }> }).__ptyInstances
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => {
  const agentOwnsForeground = vi.fn(async () => false)
  return {
    agentResidencyObservation: vi.fn(async () => ({ state: 'unknown', takenAt: Date.now(), shellForeground: false })),
    findClaudeDescendantPid: vi.fn(async () => null),
    findAgentDescendantPid: vi.fn(async () => null),
    agentOwnsForeground,
    agentForegroundObservation: vi.fn(async () => ({ owned: false, takenAt: Date.now() })),
  }
})
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))

import { ptyManager } from './pty-manager'
import { setMemoryBudgetTarget } from './memory-budget'

const shown = (id: string) => visibleAgentStatus(ptyManager.getAgentStates()[id] ?? 'gone', false, ptyManager.getSession(id), undefined, Date.now())
/** How many PTYs created since `first` were typed `tag` (= that agent was launched). */
let first = 0
const launched = (tag: string) => ptyInstances.slice(first).filter(p => p.write.mock.calls.some(c => String(c[0]).includes(tag))).length
const ids: string[] = []
const live = (tag: string) => { const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude --resume ${tag}` }); ids.push(id); return id }
/** An asleep pane (suspended to its journal) — what a queued-input wake revives. */
const asleep = (tag: string) => {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude --resume ${tag}`, deferAutoCommand: true })
  ids.push(id); ptyManager.markSuspended(id); return id
}
/** workspace.openClaudePane: /api/panes creates the PTY as an explicit spawn. */
const spawn = (tag: string) => { const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: `claude ${tag}`, demand: 'spawn' }); ids.push(id); return id }
const budgetOf = async (n: number) => {
  const settings = await import('./settings')
  vi.spyOn(settings, 'getPerformancePrefsSync').mockReturnValue({ liveAgentBudget: n, idleSuspendMinutes: 0, scrollbackMB: 16 })
}

beforeEach(() => { first = ptyInstances.length; vi.useFakeTimers() })
afterEach(() => {
  setMemoryBudgetTarget(null)
  ptyManager.setAgentBudgetReclaimer(null)
  ids.splice(0).forEach(id => ptyManager.kill(id))
  vi.useRealTimers(); vi.restoreAllMocks()
})


const typed = (tag: string) => ptyInstances.slice(first).some(p => p.write.mock.calls.some(c => String(c[0]).includes(tag)))
const shell = (command: string, ticket?: string) => {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'shell', autoCommand: command, ...(ticket ? { heavyHold: ticket } : {}) })
  ids.push(id); return id
}

describe('451: a queued heavy spawn holds its command until its ticket starts', () => {
  it('nothing types it (spawn timer, mount trigger, a human reveal); releaseHeavyHold does', async () => {
    const id = shell('npx vitest run src/held-451', 'vitest-1')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(typed('held-451')).toBe(false)
    expect(ptyManager.heavyHold(id)).toBe('vitest-1')
    expect(ptyManager.triggerDeferredAutoCommand(id)).toBe(false)
    expect(ptyManager.triggerDeferredAutoCommand(id, true, 'human')).toBe(false)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(typed('held-451')).toBe(false)
    const status = visibleAgentStatus('idle', false, ptyManager.getSession(id), undefined, Date.now())
    expect(status).toEqual({ state: 'queued', availability: 'heavy-queued' })
    expect(availabilityLabel(status)).toBe('Queued · heavy slot')

    expect(ptyManager.releaseHeavyHold(id)).toBe(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(typed('held-451')).toBe(true)
    expect(ptyManager.heavyHold(id)).toBeNull()
    expect(ptyManager.releaseHeavyHold(id)).toBe(false)
  })

  it('a heavy command granted at once is typed as before; a pane that is gone cannot be released', async () => {
    shell('npx vitest run src/free-451')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(typed('free-451')).toBe(true)
    expect(ptyManager.releaseHeavyHold('no-such-pane')).toBe(false)
  })
})

describe('451 E: at memory red a background wake waits; a spawn does not', () => {
  it('the wake is held against the memory-lowered budget and says so; it starts once the target is cleared', async () => {
    await budgetOf(60)
    live('m1-451'); live('m2-451')
    ptyManager.setAgentBudgetReclaimer(vi.fn(async () => {}))
    setMemoryBudgetTarget(1)
    const nap = asleep('nap-451')
    expect(ptyManager.wakeSuspended(nap)).toBe(false)
    expect(ptyManager.budgetHold(nap)).toMatchObject({ tier: 'background', live: 2, budget: 1, memory: true })
    const status = shown(nap)
    expect(status).toEqual({ state: 'queued', availability: 'launch-deferred', budget: { live: 2, budget: 1, memory: true, position: 1, priority: 'fifo', level: 'background' } })
    // Q2 (358): its place and level (a wake with nothing to deliver waits at background).
    expect(availabilityLabel(status)).toBe('Queued · 1st · background · memory red')

    // An explicit spawn is measured against the configured 60: it starts.
    spawn('fresh-451')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(launched('fresh-451')).toBe(1)
    expect(launched('nap-451')).toBe(0)

    setMemoryBudgetTarget(null)
    ptyManager.nudgeBudgetWaiters()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(launched('nap-451')).toBe(1)
  })
})
