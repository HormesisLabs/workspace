import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { packAgentPanes } from '../../shared/agent-panes-wire'
import { __resetAgentPaneStates, useAgentPaneRows, type AgentPaneRow } from './agentPaneStates'

/** 201: a pane that becomes an agent (added, or a shell promoted to the claude running in it) is on the map within a
 *  second — the store polls on the tab change instead of waiting out its 2 s interval. */
const labs = (paneId: string): AgentPaneRow => ({ sessionId: `s-${paneId}`, paneId, tabId: `t-${paneId}`, projectId: 'labs', projectName: 'HormesisLabs', state: 'starting', title: paneId })
function Probe() {
  const rows = useAgentPaneRows()
  return <output>{rows.map(r => r.paneId).join(',') || 'empty'}</output>
}
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
let emit: (change: { id: string; kind: 'added' | 'updated' | 'removed' }) => void = () => {}
let current: AgentPaneRow[] = []
const poll = vi.fn(async (since?: string | null) => packAgentPanes(current, since))
beforeEach(() => {
  vi.useFakeTimers(); __resetAgentPaneStates(); poll.mockClear(); current = []
  Object.assign(window.workspace, {
    agentPanesPoll: poll,
    tabs: { ...(window.workspace as { tabs?: object }).tabs, onChange: (cb: typeof emit) => { emit = cb; return () => { emit = () => {} } } },
  })
})
afterEach(() => { cleanup(); __resetAgentPaneStates(); vi.clearAllTimers(); vi.useRealTimers() })

it('a pane promoted in main is listed within 1 s of its tab change, not on the next 2 s tick', async () => {
  render(<Probe />); await tick(0)
  expect(screen.getByRole('status')).toHaveTextContent('empty')
  await tick(100) // the interval's next poll is 1.9 s away
  current = [labs('lograven')]
  emit({ id: 't-lograven', kind: 'updated' })
  await tick(999)
  expect(screen.getByRole('status')).toHaveTextContent('lograven')
})

it('a burst of tab changes costs one poll, not one each', async () => {
  render(<Probe />); await tick(0)
  const before = poll.mock.calls.length
  for (let i = 0; i < 20; i++) emit({ id: `t-${i}`, kind: 'updated' })
  await tick(450)
  expect(poll.mock.calls.length - before).toBe(1)
})

it('stops listening when the last reader unmounts', async () => {
  const r = render(<Probe />); await tick(0)
  r.unmount()
  const before = poll.mock.calls.length
  emit({ id: 't-x', kind: 'added' })
  await tick(3000)
  expect(poll.mock.calls.length).toBe(before)
})
