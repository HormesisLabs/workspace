import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 640 r2 (review r1, the agent): red memory derived its target only from the live count, which agents stopped at a limit no
 * longer join, so their resident memory was out of its reach. At red they are parked first (tab-store
 * `parkStoppedAgents`, messages held: park-stopped.640.test.ts), and the live count is read after that.
 */
const calls = vi.hoisted(() => [] as string[])
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/hw-governor-640' } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: (m: string) => calls.push(`log:${m}`), warn: (m: string) => calls.push(`warn:${m}`), error: () => {}, debug: () => {} }) }))
vi.mock('./database', () => ({ getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ all: () => [] }) }) }) }), domains: {} }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./tab-store', () => ({ tabStore: {
  listActiveAgentPanes: () => [], listLiveShellPanes: () => [],
  parkStoppedAgents: () => { calls.push('park'); return [{ paneId: 'nora', parked: true, held: 4 }, { paneId: 'elena', parked: false, held: 0, reason: 'unsent text in its composer' }] },
  enforceLiveAgentBudget: async () => { calls.push('enforce') },
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getSessionRuntime: () => null,
  getSuspensionCounts: () => { calls.push('count'); return { liveAgents: 30, suspendedAgents: 0, stoppedAgents: 1 } },
  nudgeBudgetWaiters: () => { calls.push('nudge') },
} }))
vi.mock('./memory-budget', () => ({
  memoryBudgetTarget: (_level: string, live: number) => live - 4,
  setMemoryBudgetTarget: (t: number | null) => { calls.push(`target:${t}`) },
}))

const { applyMemoryBudget } = await import('./host-governor')

beforeEach(() => { calls.length = 0 })

describe('640 r2: red memory reaches agents stopped at a limit', () => {
  it('parks them first, then sets the target from the live count and runs the budget', async () => {
    await applyMemoryBudget('red')
    const steps = calls.filter((c) => !c.startsWith('log:'))
    expect(steps).toEqual(['park', 'count', 'target:26', 'enforce'])
    expect(calls).toContain('log:[memory] red: parked 1 stopped agent(s), 4 message(s) held')
  })
  it('below red it parks nothing', async () => {
    await applyMemoryBudget('amber')
    expect(calls).not.toContain('park')
  })
})
