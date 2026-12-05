/** 266 hotfix-r4 (the agent's graph check, VERDICT-hotfix-r3.md): an active subgraph's inherited badge host and a fresh
 *  packet's endpoints never fold. Fixture from Leo266.graph-packet-r3.test.tsx.
 *  266 hotfix: since 215 the map drew EVERY archived agent pane as a card (568 against 33 live on the founder's machine).
 *  Now an asleep agent is a card only when it is a lead, an end of open work (delegation / review / graph node) or active
 *  in the last 2 h; the rest are one "+N asleep" count on their group. Nothing is closed or archived. */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentInteractions } from './AgentInteractions'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { useDomainStore } from '../stores/domainStore'

const NOW = Date.now(), H = 3_600_000
const leaf = (id: string, archived: Record<string, unknown>, over: Record<string, unknown> = {}) => ({ id, kind: 'leaf', sessionId: `pty-${id}`, paneKind: 'claude', cwd: '/w', userTitle: `Agent ${id}`, archived, ...over })
const tab = (id: string, group: string, tree: unknown): TerminalTab => ({ id, domainId: 'hw', title: id, cwd: '/w', tree, activePaneId: 'x', group } as unknown as TerminalTab)
/** The founder's shape at small scale: 40 old asleep workers in Testing, plus the ones that must stay cards. */
function fleet(): Record<string, TerminalTab> {
  const tabs: TerminalTab[] = [
    tab('t-lead', 'Lead', leaf('lead', { at: NOW - 72 * H, reason: 'suspend' })),
    tab('t-recent', 'Testing', leaf('recent', { at: NOW - 0.5 * H, reason: 'suspend' })),
    tab('t-open', 'Testing', leaf('open', { at: NOW - 48 * H, reason: 'suspend' })),
    tab('t-retired', 'Testing', leaf('retired', { at: NOW - 0.2 * H, reason: 'retire' })),
    ...Array.from({ length: 40 }, (_, i) => tab(`t-old${i}`, 'Testing', leaf(`old${i}`, { at: NOW - (30 + i) * H, reason: 'suspend' }))),
  ]
  return Object.fromEntries(tabs.map(t => [t.id, t]))
}
const original = window.workspace
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear()
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  useDomainStore.setState({ domains: [{ id: 'hw', name: 'HormesisWorkspace' }] as never })
  useTerminalStore.setState({ tabs: fleet() })
  const worker = { sessionId: 'w', paneId: 'live', tabId: 't-live', projectId: 'hw', projectName: 'HormesisWorkspace', title: 'Live worker', group: 'Testing', state: 'working' }
  Object.assign(window, { workspace: { ...original,
    // An open review to the 48 h-old asleep agent: its end stays a card.
    agentInteractions: vi.fn().mockResolvedValue([{ id: 'r1', at: NOW - 60_000, updatedAt: NOW - 60_000, kind: 'review', status: 'delivered', text: 'Review', truncated: false,
      source: { sessionId: 'w', paneId: 'live', projectId: 'hw', title: 'Live worker' }, target: { sessionId: 'pty-open', paneId: 'open', projectId: 'hw', title: 'Agent open' } }]),
    agentPanes: vi.fn().mockResolvedValue([worker]), graph: { status: vi.fn().mockResolvedValue({ runs: [] }) },
    judge: { list: vi.fn().mockResolvedValue({ cards: [] }), onUpdated: vi.fn(() => () => {}) },
    archive: { counts: async () => ({ total: 44 }) },
  } })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); Object.assign(window, { workspace: original }) })

const cardNames = () => [...document.querySelectorAll('[data-home-agent]')].map(el => el.getAttribute('aria-label') ?? '')


import { FEATURES } from '../../shared/feature-flags'


const packetProbe = vi.hoisted(() => ({ current: undefined as any }))
vi.mock('./home/PacketLayer', () => ({ PacketLayer: (props: any) => { packetProbe.current = props; return null } }))

it('keeps a just-completed graph reply packet routable after its node is retired', async () => {
  const prev = FEATURES.agentGraphs; Object.assign(FEATURES, { agentGraphs: true })
  try {
    const now = Date.now()
    const run = { runId: 'finished-graph', graph: 'Verification', root: '/w', domainId: 'hw', startedAt: now - 10000,
      finished: { at: now, ok: true, reason: 'completed' }, launchedBy: { paneId: 'lead', title: 'Agent lead' },
      nodes: { worker: { paneId: 'retired', state: 'passed', attempts: 1, reviewAttempts: 0 } }, edges: { worker: [] }, verifies: {} }
    const reply = { id: 'final-graph-reply', kind: 'reply', status: 'delivered', at: now, updatedAt: now, text: 'Graph finished', truncated: false,
      source: { paneId: 'retired', sessionId: 'pty-retired', title: 'Agent retired', projectId: 'hw' },
      target: { paneId: 'lead', sessionId: 'pty-lead', title: 'Agent lead', projectId: 'hw' } }
    Object.assign(window.workspace, { graph: { status: vi.fn().mockResolvedValue({ runs: [run] }) }, agentInteractions: vi.fn().mockResolvedValue([reply]) })
    render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
    await screen.findByRole('button', { name: /Live worker/ })
    await vi.waitFor(() => expect(packetProbe.current?.events.some((e: any) => e.id === 'rcpt:final-graph-reply:delivered')).toBe(true))
    await vi.waitFor(() => expect(packetProbe.current?.boxOf('lead')).toBeDefined())
    await vi.waitFor(() => expect(document.querySelector('[data-asleep-count]') /* 319: the moon chip says the fold ran */).not.toBeNull())
    expect(packetProbe.current.traceOf('retired', 'lead'), 'fresh graph completion packet must retain a route to real endpoints').toBeDefined()
  } finally { Object.assign(FEATURES, { agentGraphs: prev }) }
})

it('keeps active run retired nodes, ordinary-group coordinator and their packet endpoints', async () => {
  const prev = FEATURES.agentGraphs; Object.assign(FEATURES, { agentGraphs: true })
  try {
    const now = Date.now()
    const run = { runId: 'finished-graph', graph: 'Verification', root: '/w', domainId: 'hw', startedAt: now - 10000,
      launchedBy: { paneId: 'old0', title: 'Agent old0' },
      nodes: { worker: { paneId: 'retired', state: 'passed', attempts: 1, reviewAttempts: 0 } }, edges: { worker: [] }, verifies: {} }
    const reply = { id: 'final-graph-reply', kind: 'reply', status: 'delivered', at: now, updatedAt: now, text: 'Graph finished', truncated: false,
      source: { paneId: 'retired', sessionId: 'pty-retired', title: 'Agent retired', projectId: 'hw' },
      target: { paneId: 'lead', sessionId: 'pty-lead', title: 'Agent lead', projectId: 'hw' } }
    Object.assign(window.workspace, { graph: { status: vi.fn().mockResolvedValue({ runs: [run] }) }, agentInteractions: vi.fn().mockResolvedValue([reply]) })
    render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
    await screen.findByRole('button', { name: /Live worker/ })
    await vi.waitFor(() => expect(packetProbe.current?.events.some((e: any) => e.id === 'rcpt:final-graph-reply:delivered')).toBe(true))
    await vi.waitFor(() => expect(packetProbe.current?.boxOf('lead')).toBeDefined())
    await vi.waitFor(() => expect(document.querySelector('[data-asleep-count]') /* 319: the moon chip says the fold ran */).not.toBeNull())
    expect(cardNames().some(n => n.includes('Agent old0'))).toBe(true)
    expect(cardNames().some(n => n.includes('Agent retired'))).toBe(true)
    expect(packetProbe.current.traceOf('retired', 'lead'), 'fresh graph completion packet must retain a route to real endpoints').toBeDefined()
  } finally { Object.assign(FEATURES, { agentGraphs: prev }) }
})

import { homeRunBadges } from './home-run-badges'
it('retains the inherited badge host of an active subgraph whose parent node has no pane', async () => {
  const prev = FEATURES.agentGraphs; Object.assign(FEATURES, { agentGraphs: true })
  try {
    const parent = { runId: 'parent', graph: 'Parent', root: '/w', domainId: 'hw', startedAt: NOW,
      finished: { at: NOW, ok: true, reason: 'completed' }, launchedBy: { paneId: 'old0', title: 'Agent old0' },
      nodes: { supervisor: { state: 'passed', attempts: 0 } }, edges: { supervisor: [] }, verifies: {} }
    const child = { runId: 'child', graph: 'Child', root: '/w', domainId: 'hw', startedAt: NOW,
      parentRunId: 'parent', parentNodeId: 'supervisor', nodes: { worker: { paneId: 'old1', state: 'running', attempts: 0 } }, edges: { worker: [] }, verifies: {} }
    expect(homeRunBadges([parent, child] as never, NOW).byHost.has('old0')).toBe(true)
    Object.assign(window.workspace, { graph: { status: vi.fn().mockResolvedValue({ runs: [parent, child] }) } })
    render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
    await screen.findByRole('button', { name: /Live worker/ })
    await vi.waitFor(() => expect(document.querySelector('[data-asleep-count]') /* 319: the moon chip says the fold ran */).not.toBeNull())
    expect(cardNames().some(n => n.includes('Agent old1'))).toBe(true)
    expect(cardNames().some(n => n.includes('Agent old0')), 'active subgraph badge host must not fold').toBe(true)
  } finally { Object.assign(FEATURES, { agentGraphs: prev }) }
})

import { PACKET_HOLD_MS, packetEndpoints } from './home/fold-rule'
it('holds packet endpoints only for the packet lifetime or while parked (no history kept)', () => {
  const r = (id: string, status: string, at: number) => ({ id, kind: 'reply', status, at, updatedAt: at, text: '', truncated: false,
    source: { paneId: `${id}-from`, sessionId: 's' }, target: { paneId: `${id}-to`, sessionId: 't' } })
  const ends = packetEndpoints([r('fresh', 'delivered', NOW - 1000), r('old', 'delivered', NOW - PACKET_HOLD_MS - 1), r('parked', 'pending', NOW - 48 * H)] as never, NOW)
  expect(ends.sort()).toEqual(['fresh-from', 'fresh-to', 'parked-from', 'parked-to'])
  expect(packetEndpoints([r('fresh', 'delivered', NOW - 1000)] as never, NOW + PACKET_HOLD_MS)).toEqual([])
})
