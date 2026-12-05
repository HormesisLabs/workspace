import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { packAgentPanes, type AgentPanesPacked } from '../../shared/agent-panes-wire'
import { __resetAgentPaneStates, useAgentPaneRows, type AgentPaneRow } from './agentPaneStates'

const row = (state: AgentPaneRow['state'], title = state): AgentPaneRow => ({
  sessionId: 's', paneId: 'p', tabId: 't', projectId: null, projectName: null, state, title,
})
function Probe() {
  const rows = useAgentPaneRows()
  return <output>{rows[0]?.state ?? 'empty'}:{rows[0]?.title}</output>
}
const tick = (ms = 2000) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
beforeEach(() => { vi.useFakeTimers(); __resetAgentPaneStates() })
afterEach(() => { cleanup(); __resetAgentPaneStates(); vi.clearAllTimers(); vi.useRealTimers() })

// Both preload contracts must progress despite sustained successful latency.
it.each(['packed', 'plain'] as const)('%s publishes every slow success without waiting for a quiet interval', async mode => {
  let current = row('working')
  let latency = 0
  const fetch = vi.fn(async (since?: string | null) => {
    if (latency) await new Promise(resolve => setTimeout(resolve, latency))
    return mode === 'packed' ? packAgentPanes([current], since) : [current]
  })
  Object.assign(window.workspace, {
    agentPanesPoll: mode === 'packed' ? fetch : undefined,
    agentPanes: mode === 'plain' ? fetch : undefined,
  })
  render(<Probe />); await tick(0)
  expect(screen.getByRole('status')).toHaveTextContent('working:working')
  latency = 2500
  current = row('blocked'); await tick(6500)
  expect(screen.getByRole('status')).toHaveTextContent('blocked:blocked')
  current = row('idle'); await tick(6000)
  expect(screen.getByRole('status')).toHaveTextContent('idle:idle')
  expect(fetch.mock.calls.length).toBeGreaterThan(5)
})

function controlled() {
  const calls: Array<{ since: string | null; resolve: (reply: AgentPanesPacked<AgentPaneRow>) => void; reject: (error: Error) => void }> = []
  const poll = vi.fn((since: string | null) => new Promise<AgentPanesPacked<AgentPaneRow>>((resolve, reject) => calls.push({ since, resolve, reject })))
  Object.assign(window.workspace, { agentPanesPoll: poll })
  const deliver = (i: number, state: AgentPaneRow['state']) => act(async () => { calls[i].resolve(packAgentPanes([row(state)], calls[i].since)) })
  return { calls, deliver }
}

it('a newer failed request does not invalidate an earlier successful response', async () => {
  const h = controlled(); render(<Probe />)
  await h.deliver(0, 'working'); await tick(); await tick()
  await act(async () => { h.calls[2].reject(new Error('transport')) })
  await h.deliver(1, 'blocked')
  expect(screen.getByRole('status')).toHaveTextContent('blocked:blocked')
  await tick()
  expect(h.calls[3].since).toBe(packAgentPanes([row('blocked')]).etag)
})

it('an older success cannot overwrite a newer settled row or its ETag', async () => {
  const h = controlled(); render(<Probe />)
  await h.deliver(0, 'working'); await tick(); await tick()
  await h.deliver(2, 'blocked'); await h.deliver(1, 'idle')
  expect(screen.getByRole('status')).toHaveTextContent('blocked:blocked')
  await tick(); expect(h.calls[3].since).toBe(packAgentPanes([row('blocked')]).etag)
})

it('an unchanged reply for an old request tag cannot detach the ETag from the cached rows', async () => {
  const h = controlled(); render(<Probe />)
  await h.deliver(0, 'working'); await tick(); await tick()
  // Both requests sent the working tag. First settles blocked; the second
  // returns just its original working tag, without working row bytes.
  await h.deliver(1, 'blocked')
  await h.deliver(2, 'working')
  expect(screen.getByRole('status')).toHaveTextContent('blocked:blocked')
  await tick(); expect(h.calls[3].since).toBe(packAgentPanes([row('blocked')]).etag)
  await h.deliver(3, 'working')
  expect(screen.getByRole('status')).toHaveTextContent('working:working')
})

it.each(['unsubscribe', 'reset'] as const)('%s invalidates pending rows and ETags from the previous generation', async mode => {
  const h = controlled(); const view = render(<Probe />)
  await h.deliver(0, 'working'); await tick()
  if (mode === 'unsubscribe') { view.unmount(); render(<Probe />) }
  else { __resetAgentPaneStates(); await tick() }
  await h.deliver(2, 'blocked'); await h.deliver(1, 'idle')
  expect(screen.getByRole('status')).toHaveTextContent('blocked:blocked')
  await tick(); expect(h.calls[3].since).toBe(packAgentPanes([row('blocked')]).etag)
})
