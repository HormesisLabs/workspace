import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { packAgentPanesDelta, type AgentPanesSent } from '../../shared/agent-panes-wire'
import { __resetAgentPaneStates, useAgentPaneRows, type AgentPaneRow } from './agentPaneStates'

// 655: the store applies main's delta replies; a row the poll did not change is the same object, so a reader comparing
// rows by identity sees only the changed ones.
const fleet = (n: number): AgentPaneRow[] => Array.from({ length: n }, (_, i) => ({ sessionId: `s${i}`, paneId: `p${i}`, tabId: `t${i}`, projectId: null, projectName: null, state: 'working', title: `Agent ${i}`, lastOutputAt: 1 }))
const tick = (ms = 2000) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
beforeEach(() => { vi.useFakeTimers(); __resetAgentPaneStates() })
afterEach(() => { cleanup(); __resetAgentPaneStates(); vi.clearAllTimers(); vi.useRealTimers() })

/** Main's handler for one window: the delta wire with its per-window `sent`. */
function mainSide(initial: AgentPaneRow[]) {
  let rows = initial, sent: AgentPanesSent | undefined
  const replies: unknown[] = []
  const poll = vi.fn(async (since?: string | null) => { const r = packAgentPanesDelta(rows, since, sent); sent = r.sent; replies.push(r.reply); return r.reply })
  Object.assign(window.workspace, { agentPanesPoll: poll, agentPanes: undefined })
  return { set: (next: AgentPaneRow[]) => { rows = next }, replies, poll, forget: () => { sent = undefined } }
}

it('a poll that changed one row hands readers the same objects for the others', async () => {
  const main = mainSide(fleet(50))
  const seen: AgentPaneRow[][] = []
  function Probe() { seen.push(useAgentPaneRows()); return null }
  render(<Probe />); await tick(0)
  const first = seen.at(-1)!
  expect(first).toHaveLength(50)
  main.set(fleet(50).map((r, i) => i === 7 ? { ...r, state: 'idle' } : r)); await tick()
  const second = seen.at(-1)!
  expect((main.replies.at(-1) as { delta?: { changed: object } }).delta?.changed).toEqual({ p7: expect.objectContaining({ state: 'idle' }) })
  expect(second[7].state).toBe('idle')
  expect(second.filter((r, i) => r !== first[i]).map(r => r.paneId)).toEqual(['p7'])
})

it('a delta it cannot apply makes the next poll ask for everything, and the rows come right', async () => {
  const main = mainSide(fleet(3))
  let last: AgentPaneRow[] = []
  function Probe() { last = useAgentPaneRows(); return null }
  render(<Probe />); await tick(0)
  // Main lost its record of this window (a restarted handler): it answers in full, never a delta onto nothing.
  main.forget(); main.set(fleet(3).map((r): AgentPaneRow => ({ ...r, state: 'blocked' }))); await tick()
  expect(last.map(r => r.state)).toEqual(['blocked', 'blocked', 'blocked'])
  // A delta against a base the store does not hold (another window's, a concurrent reply): resync, then full rows.
  const foreign = packAgentPanesDelta(fleet(3), null, undefined)
  const bad = packAgentPanesDelta(fleet(3).map((r): AgentPaneRow => ({ ...r, state: 'idle' })), foreign.reply.etag, foreign.sent).reply
  main.poll.mockImplementationOnce(async () => bad)
  main.set(fleet(3).map((r): AgentPaneRow => ({ ...r, state: 'monitoring' }))); await tick()
  expect(last.map(r => r.state)).toEqual(['blocked', 'blocked', 'blocked'])
  expect(main.poll.mock.calls.at(-1)?.[0]).not.toBeNull()
  await tick(500)
  expect(main.poll.mock.calls.at(-1)?.[0]).toBeNull()
  expect(last.map(r => r.state)).toEqual(['monitoring', 'monitoring', 'monitoring'])
})
