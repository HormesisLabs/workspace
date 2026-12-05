/** 655: an agent poll that changed one live row hands the map the same sleeper list and the same card objects for every
 *  other agent. Before, the sleepers (~2,700 at the founder's shape) were rebuilt with the live rows on every 2 s poll,
 *  so the fold and every map memo keyed on its lists ran again each time. */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HomeAgent } from './home-map-model'
const seen: Array<{ agents: HomeAgent[]; foldedAgents?: HomeAgent[] }> = []
vi.mock('./HomeActivityMap', () => ({ HomeActivityMap: (p: { agents: HomeAgent[]; foldedAgents?: HomeAgent[] }) => { seen.push(p); return null } }))
import { AgentInteractions } from './AgentInteractions'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { useDomainStore } from '../stores/domainStore'
import { __resetAgentPaneStates, requestAgentPanesPoll, type AgentPaneRow } from '../stores/agentPaneStates'
import { packAgentPanesDelta, type AgentPanesSent } from '../../shared/agent-panes-wire'

const NOW = Date.now(), H = 3_600_000
const leaf = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: 'leaf', sessionId: `pty-${id}`, paneKind: 'claude', cwd: '/w', userTitle: `Agent ${id}`, ...over })
const tab = (id: string, group: string, tree: unknown): TerminalTab => ({ id, domainId: 'hw', title: id, cwd: '/w', tree, activePaneId: 'x', group } as unknown as TerminalTab)
const live = (i: number, extra: Partial<AgentPaneRow> = {}): AgentPaneRow => ({ sessionId: `pty-w${i}`, paneId: `w${i}`, tabId: `t-w${i}`, projectId: 'hw', projectName: 'HormesisWorkspace', title: `Worker ${i}`, group: 'Testing', state: 'working', lastOutputAt: NOW, ...extra })
const original = window.workspace
let rows: AgentPaneRow[] = []
let sent: AgentPanesSent | undefined
beforeEach(() => {
  seen.length = 0
  __resetAgentPaneStates()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear()
  useDomainStore.setState({ domains: [{ id: 'hw', name: 'HormesisWorkspace' }] as never })
  const tabs = [
    ...Array.from({ length: 4 }, (_, i) => tab(`t-w${i}`, 'Testing', leaf(`w${i}`, { lastWorkAt: NOW - 1000 }))),
    ...Array.from({ length: 30 }, (_, i) => tab(`t-old${i}`, 'Testing', leaf(`old${i}`, { archived: { at: NOW - (30 + i) * H, reason: 'suspend' } }))),
  ]
  useTerminalStore.setState({ tabs: Object.fromEntries(tabs.map(t => [t.id, t])) })
  rows = Array.from({ length: 4 }, (_, i) => live(i)); sent = undefined
  Object.assign(window, { workspace: { ...original,
    agentInteractions: vi.fn().mockResolvedValue([]),
    // Main's handler: the delta wire, with this window's last reply.
    agentPanesPoll: vi.fn(async (since?: string | null) => { const r = packAgentPanesDelta(rows.map(x => ({ ...x })), since, sent); sent = r.sent; return r.reply }),
    graph: { status: vi.fn().mockResolvedValue({ runs: [] }) }, archive: { counts: async () => ({ total: 30 }) },
    recentAgentTabs: vi.fn().mockResolvedValue([]), judge: { list: vi.fn().mockResolvedValue({ cards: [] }), onUpdated: vi.fn(() => () => {}) },
  } })
})
afterEach(() => { cleanup(); __resetAgentPaneStates(); vi.restoreAllMocks(); vi.unstubAllGlobals(); Object.assign(window, { workspace: original }) })

it('a poll that changed one live row keeps the sleepers and every other card the same objects', async () => {
  render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  await vi.waitFor(() => { const p = seen.at(-1); if (!p?.foldedAgents?.length || p.agents.filter(a => a.paneId?.startsWith('w')).length < 4) throw new Error('map not fed yet') })
  const before = seen.at(-1)!
  // The store's "no news" rule ignores lastOutputAt alone, so the change here is a state.
  rows = rows.map((r, i) => i === 2 ? { ...r, state: 'idle' } : r)
  const count = seen.length
  await act(async () => { requestAgentPanesPoll(); await new Promise(r => setTimeout(r, 450)) })
  await vi.waitFor(() => { if (!seen.slice(count).some(p => p.agents.find(a => a.paneId === 'w2')?.state === 'idle')) throw new Error('poll not drawn yet') })
  const after = seen.at(-1)!
  expect(after.foldedAgents).toBe(before.foldedAgents)
  const byPane = (p: typeof before) => new Map(p.agents.map(a => [a.paneId, a]))
  const b = byPane(before), a = byPane(after)
  const changed = [...a.keys()].filter(k => a.get(k) !== b.get(k))
  expect(changed).toEqual(['w2'])
})
