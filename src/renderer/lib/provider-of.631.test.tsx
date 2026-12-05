/** 631 (release332: renderer long tasks while agents message each other): every agent mark (Work rail and Needs-you
 *  rows, status boards, waiting badges, Home) read the whole agent rows and the whole tabs, so every 2 s poll that moved
 *  a state, an activity step or a clock, and every tab title or work clock, redrew each of them. A mark changes only when
 *  an agent comes, goes or changes provider, or a leaf changes its kind: those, and only those, redraw a reader. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { __resetAgentPaneStates, requestAgentPanesPoll, subscribeAgentPanes } from '../stores/agentPaneStates'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { useProviderOf } from './provider-of'
import type { SplitNode } from '../../shared/splitTree'

const row = (i: number, over: Record<string, unknown> = {}) => ({ sessionId: `s${i}`, tabId: `t${i}`, paneId: `p${i}`, projectId: 'd1', projectName: 'P', title: `a${i}`, state: 'idle', provider: i % 5 ? 'claude' : 'codex', ...over })
let reply: unknown[] = []
let polls = 0
const tab = (i: number, kind = 'claude', title = `Tab ${i}`): TerminalTab => ({ id: `t${i}`, domainId: 'd1', cwd: '/w', title, activePaneId: `q${i}`, tree: { kind: 'leaf', id: `q${i}`, sessionId: `qs${i}`, paneKind: kind } as unknown as SplitNode })
const tabs = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`t${i}`, tab(i)]))

let renders = 0
let answers: Array<string | null> = []
function Marks({ ids }: { ids: string[] }) {
  renders++
  const providerOf = useProviderOf()
  answers = ids.map(id => providerOf(id))
  return null
}
async function poll(next: unknown[]) {
  reply = next
  const before = polls
  await act(async () => { requestAgentPanesPoll() })
  await waitFor(() => expect(polls).toBeGreaterThan(before))
  await act(async () => { await new Promise(r => setTimeout(r, 20)) })
}

beforeEach(() => {
  __resetAgentPaneStates()
  polls = 0
  reply = Array.from({ length: 60 }, (_, i) => row(i))
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = { agentPanes: vi.fn(async () => { polls++; return reply }), tabs: { onChange: () => () => {} } }
  useTerminalStore.setState({ tabs: tabs(200) })
})
afterEach(() => cleanup())

describe('631 · an agent mark redraws only when a provider can have changed', () => {
  it('a poll that moves states, activity and clocks redraws no reader; a new agent or a changed provider does', async () => {
    const off = subscribeAgentPanes(() => {})
    try {
      render(<Marks ids={['p0', 'p1', 's2', 'p70', 'q3']} />)
      await waitFor(() => expect(answers).toEqual(['codex', 'claude', 'claude', null, 'claude']))
      const settled = renders
      for (let k = 1; k <= 5; k++) await poll(Array.from({ length: 60 }, (_, i) => row(i, { state: (i + k) % 3 ? 'idle' : 'working', lastOutputAt: 1000 * k, activity: { latest: { summary: `step ${k}` } } })))
      expect(renders - settled, 'redraws for five polls that changed no provider').toBe(0)
      await poll([...Array.from({ length: 60 }, (_, i) => row(i)), row(70, { provider: 'antigravity' })])
      expect(answers).toEqual(['codex', 'claude', 'claude', 'antigravity', 'claude'])
      const afterNew = renders
      await poll([...Array.from({ length: 60 }, (_, i) => row(i, i === 1 ? { provider: 'codex' } : {})), row(70, { provider: 'antigravity' })])
      expect(renders).toBeGreaterThan(afterNew)
      expect(answers[1]).toBe('codex')
    } finally { off() }
  })

  it('a tab title or work clock redraws no reader; a leaf that changes kind does', async () => {
    render(<Marks ids={['q3', 'q4']} />)
    expect(answers).toEqual(['claude', 'claude'])
    const settled = renders
    act(() => { useTerminalStore.setState(s => ({ tabs: { ...s.tabs, t3: { ...s.tabs.t3, title: 'Renamed' }, t9: { ...s.tabs.t9, title: 'Busy' } } })) })
    act(() => { useTerminalStore.setState(s => ({ tabs: { ...s.tabs } })) })
    expect(renders - settled, 'redraws for tab changes that change no kind').toBe(0)
    act(() => { useTerminalStore.setState(s => ({ tabs: { ...s.tabs, t4: tab(4, 'shell') } })) })
    expect(renders).toBeGreaterThan(settled)
    expect(answers).toEqual(['claude', null])
  })
})
