import { render, screen, act } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { useAgentPaneRows, __resetAgentPaneStates } from './agentPaneStates'
function QuotaProbe() {
  const rows = useAgentPaneRows()
  return <output>{String(rows[0]?.activity?.throughput?.quota?.stale)}</output>
}
describe('pane snapshot emission', () => {
  it('publishes a quota-only staleness update without a new timer/reader', async () => {
    __resetAgentPaneStates(); vi.useFakeTimers()
    const base = { sessionId: 's', tabId: 't', paneId: 'p', projectId: null, projectName: null, title: 'Worker', state: 'working', activity: { throughput: { quota: { stale: false } } } }
    const poll = vi.fn().mockResolvedValue([base])
    Object.assign(window.workspace, { agentPanes: poll })
    const { unmount } = render(<QuotaProbe />)
    await act(async () => { await Promise.resolve() })
    expect(screen.getByRole('status')).toHaveTextContent('false')
    poll.mockResolvedValue([{ ...base, activity: { throughput: { quota: { stale: true } } } }])
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(screen.getByRole('status')).toHaveTextContent('true')
    expect(poll).toHaveBeenCalledTimes(2)
    unmount(); vi.useRealTimers(); __resetAgentPaneStates()
  })
})

import { useAgentPaneStates } from './agentPaneStates'
import { packAgentPanes, type PackableRow } from '../../shared/agent-panes-wire'

describe('the packed poll (agent-panes-wire)', () => {
  const instrument = (rate: number) => ({ key: 'claude', provider: 'claude', profile: null, scope: 'provider', currentRate: rate, unit: 'output-tokens/min', maximum: null, observedPeak: 0, activeWorkers: 1, samples: [{ at: 1, rate, sampleCount: 1 }], sampleCount: 1, lastEvidenceAt: 1, freshness: 'fresh' })
  const rowsAt = (rate: number, state = 'working', tool = 'Bash') => ['s1', 's2'].map((sessionId) => ({
    sessionId, tabId: 't', paneId: `p-${sessionId}`, projectId: null, projectName: null, title: 'Worker', state,
    activity: { latest: { toolName: tool }, active: [], availability: 'available', historyLimited: false, providerInstrument: instrument(rate) },
  })) as unknown as PackableRow[]
  let stateRenders = 0
  function Probe() {
    const states = useAgentPaneStates()
    const rows = useAgentPaneRows()
    stateRenders++
    return <output>{states.s1}:{rows[0]?.activity?.providerInstrument?.currentRate}:{rows[0]?.activity?.latest?.toolName}</output>
  }

  it('sends the last etag back, takes `{ etag }` as "unchanged", and keeps `states` identity on an activity-only tick', async () => {
    __resetAgentPaneStates(); vi.useFakeTimers()
    let rows = rowsAt(100)
    const poll = vi.fn(async (since?: string | null) => packAgentPanes(rows, since))
    const plain = vi.fn()
    Object.assign(window.workspace, { agentPanesPoll: poll, agentPanes: plain })
    const seen: object[] = []
    function StateIdentity() { seen.push(useAgentPaneStates()); return null }
    const { unmount } = render(<><Probe /><StateIdentity /></>)
    await act(async () => { await Promise.resolve() })
    expect(screen.getByRole('status')).toHaveTextContent('working:100:Bash')
    expect(plain).not.toHaveBeenCalled()
    expect(poll).toHaveBeenLastCalledWith(null)
    const firstEtag = (await poll.mock.results[0].value).etag
    // Same content: main answers `{ etag }` alone and nothing re-renders.
    const renders = stateRenders
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(poll).toHaveBeenLastCalledWith(firstEtag)
    expect(await poll.mock.results[1].value).toEqual({ etag: firstEtag })
    expect(stateRenders).toBe(renders)
    // Activity only (rate + tool): the rows reader sees it; `states` keeps its identity.
    const statesBefore = seen.at(-1)
    rows = rowsAt(250, 'working', 'Read')
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(screen.getByRole('status')).toHaveTextContent('working:250:Read')
    expect(seen.at(-1)).toBe(statesBefore)
    // A state change gives a new map.
    rows = rowsAt(250, 'idle', 'Read')
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(screen.getByRole('status')).toHaveTextContent('idle:250:Read')
    expect(seen.at(-1)).not.toBe(statesBefore)
    unmount(); vi.useRealTimers(); __resetAgentPaneStates()
  })

  it('falls back to the plain rows when the preload has no packed poll', async () => {
    __resetAgentPaneStates(); vi.useFakeTimers()
    const plain = vi.fn().mockResolvedValue(rowsAt(7))
    Object.assign(window.workspace, { agentPanesPoll: undefined, agentPanes: plain })
    const { unmount } = render(<Probe />)
    await act(async () => { await Promise.resolve() })
    expect(screen.getByRole('status')).toHaveTextContent('working:7:Bash')
    unmount(); vi.useRealTimers(); __resetAgentPaneStates()
  })
})

it('538: publishes queue-only position and priority changes through the existing poll', async () => {
  __resetAgentPaneStates(); vi.useFakeTimers()
  const base = { sessionId: 's', tabId: 't', paneId: 'p', projectId: null, projectName: null, title: 'Reviewer', state: 'queued', availability: 'launch-deferred', budget: { live: 60, budget: 60, position: 3, priority: 'reviewer' } }
  const poll = vi.fn().mockResolvedValue([base])
  Object.assign(window.workspace, { agentPanesPoll: undefined, agentPanes: poll })
  function QueueProbe() { const row = useAgentPaneRows()[0]; return <output>{row?.budget?.position}:{row?.budget?.priority}</output> }
  const { unmount } = render(<QueueProbe />)
  try {
    await act(async () => { await Promise.resolve() })
    expect(screen.getByRole('status')).toHaveTextContent('3:reviewer')
    poll.mockResolvedValue([{ ...base, budget: { ...base.budget, position: 1, priority: 'aged' } }])
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(screen.getByRole('status')).toHaveTextContent('1:aged')
  } finally { unmount(); vi.useRealTimers(); __resetAgentPaneStates() }
})
