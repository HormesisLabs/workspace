/** 266 hotfix-r5 (the agent's r4 P2, VERDICT-hotfix-r4.md): a packet from ANY source (here the lane feed, no receipt) keeps its
 *  folded ends as cards for its lifetime, and a packet to a folded pane of an all-folded group lands on the project header.
 *  Fixture from Leo266.feed-r4.test.tsx.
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




const packetProbe = vi.hoisted(() => ({ current: undefined as any }))
vi.mock('./home/PacketLayer', () => ({ PacketLayer: (props: any) => { packetProbe.current = props; return null } }))


import { act } from '@testing-library/react'
import { lanesStore } from '../stores/lanes'
import { __resetFeedForTest } from './home/event-stream'
afterEach(() => { lanesStore.__set([]); __resetFeedForTest() })
it.each([false, true])('routes lane-feed packets with receipt-free all-asleep endpoints (control keep=%s)', async keep => {
  // Rule C: only the human's touch keeps a sleeper (the archive time no longer does), so the control touches both.
  if (keep) Object.assign(window.workspace, { recentAgentTabs: vi.fn().mockResolvedValue([{ tabId: 't-old0', lastInteractionAt: Date.now() - 60_000 }, { tabId: 't-old1', lastInteractionAt: Date.now() - 60_000 }]) })
  const tabs = fleet(); tabs['t-old0'].group = 'Isolated'; tabs['t-old1'].group = 'Isolated'
  useTerminalStore.setState({ tabs })
  const now = Date.now()
  const lane = { id: 'packet-lane', project: 'hw', release: null, title: 'Packet route',
    owner: { paneId: 'old0', sessionId: 'pty-old0', name: 'Agent old0' }, reviewer: { paneId: 'old1', sessionId: 'pty-old1', name: 'Agent old1' },
    integrator: null, lead: null, base: '/w', baseSha: null, brief: '/w/brief', state: 'working', round: 1, maxRounds: 3,
    artifacts: { patch: null, sha: null, report: null, review: null }, gate: '', gateResult: null, stalled: null, required: [], events: [],
    tokens: { owner: 0, reviewer: 0 }, createdAt: now, updatedAt: now, stateSince: now }
  Object.assign(window.workspace, { lanes: { list: vi.fn().mockResolvedValue({ lanes: [lane] }), onUpdated: vi.fn(() => () => {}) }, agentInteractions: vi.fn().mockResolvedValue([]) })
  render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  await screen.findByRole('button', { name: /Live worker/ })
  await vi.waitFor(() => expect(document.querySelector('[data-asleep-count]') /* 319: the moon chip says the fold ran */).not.toBeNull())
  // 674 (PM ruling 2, r2): an in-flight lane's owner and assigned reviewer never fold, touched or not.
  expect(cardNames().some(n => n.includes('Agent old0'))).toBe(true)
  expect(cardNames().some(n => n.includes('Agent old1'))).toBe(true)
  act(() => lanesStore.__set([{ ...lane, state: 'delivered', updatedAt: Date.now(), events: [{ kind: 'delivered', at: Date.now(), round: 1 }] }] as never))
  await vi.waitFor(() => expect(packetProbe.current?.events.some((e: any) => e.id === 'feed:lane:packet-lane:0')).toBe(true))
  expect(packetProbe.current.traceOf('old0', 'old1'), 'live lane-feed packet must retain route even without an interaction receipt').toBeDefined()
})

import { HomeActivityMap } from './HomeActivityMap'
import { PACKET_HOLD_MS, heldPanes, holdPacketEnds, packetHoldUntil } from './home/fold-rule'
import { GLOW_MS, HISTORIC_MS, PACKET_MS } from './home/packets'
it('holds packet ends for the packet lifetime only (PASS inside, FAIL after), from any source', () => {
  const feed = { id: 'feed:lane:x:0', from: 'a', to: 'b', kind: 'delivered' as const, at: NOW }
  const parked = { id: 'rcpt:p:pending', from: 'c', to: 'd', kind: 'parked' as const, at: NOW }
  expect(packetHoldUntil(feed)).toBe(NOW + PACKET_MS + GLOW_MS)
  expect(packetHoldUntil({ ...feed, kind: 'failed' })).toBe(NOW + 2 * PACKET_MS + GLOW_MS)
  expect(packetHoldUntil(parked)).toBe(NOW + PACKET_HOLD_MS)
  const holds = holdPacketEnds({}, [feed, parked], NOW)
  expect(heldPanes(holds, NOW + 1).sort()).toEqual(['a', 'b', 'c', 'd'])
  expect(heldPanes(holds, NOW + PACKET_MS + GLOW_MS).sort()).toEqual(['c', 'd'])
  expect(heldPanes(holds, NOW + PACKET_HOLD_MS)).toEqual([])
  // Expired holds are dropped on the next update: nothing historical is kept.
  expect(holdPacketEnds(holds, [], NOW + PACKET_HOLD_MS)).toEqual({})
  expect(holdPacketEnds({}, [{ ...feed, at: NOW - 60_000 }], NOW)).toEqual({})
  // A later packet on the same pane extends its hold.
  expect(holdPacketEnds(holds, [{ ...feed, at: NOW + 1000 }], NOW + 1).a).toBe(NOW + 1000 + PACKET_MS + GLOW_MS)
})

it.each([true, false])('a packet to a folded pane of an all-folded group lands on its project header (folded agents passed: %s)', async passed => {
  const now = Date.now()
  const live = { sessionId: 'w', paneId: 'live', tabId: 't-live', projectId: 'hw', projectName: 'HormesisWorkspace', title: 'Live worker', group: 'Testing', state: 'working' }
  const folded = { sessionId: 'pty-f1', paneId: 'f1', tabId: 't-f1', projectId: 'hw', projectName: 'HormesisWorkspace', title: 'Agent f1', group: 'Isolated', state: 'idle', asleep: true }
  const receipt = { id: 'fb', kind: 'reply', status: 'delivered', at: now, updatedAt: now, text: 'Done', truncated: false,
    source: { paneId: 'f1', sessionId: 'pty-f1', title: 'Agent f1', projectId: 'hw' }, target: { paneId: 'live', sessionId: 'w', title: 'Live worker', projectId: 'hw' } }
  const onPackets = vi.fn()
  render(<HomeActivityMap runs={[]} agents={[live] as never} receipts={[receipt] as never} now={now} query="" onQuery={() => {}} onInspect={() => {}} onAgent={() => {}} onRun={() => {}} foldedAgents={passed ? [folded] as never : undefined} onPackets={onPackets} />)
  await vi.waitFor(() => expect(packetProbe.current?.events.some((e: any) => e.id === 'rcpt:fb:delivered')).toBe(true))
  expect(onPackets).toHaveBeenCalledWith([expect.objectContaining({ from: 'f1', to: 'live' })])
  expect(cardNames().some(n => n.includes('Agent f1'))).toBe(false)
  expect(packetProbe.current.boxOf('f1') !== undefined, 'folded endpoint resolves to its project header').toBe(passed)
  expect(packetProbe.current.traceOf('f1', 'live') !== undefined, 'packet from an all-folded group routes to the project header').toBe(passed)
})

// hotfix-r6 (the agent's r5 P2, Leo266.delayed-feed-r5): the lane feed delivers events up to 5 s old; the hold runs from when the
// map first shows the packet, not from the event's recorded time.
it.each([0, 4000])('keeps endpoints for newly observed lane packets aged %s ms', async ageMs => {
  // 674 r2: the lane is in flight, so both ends are cards from the start (no `keep` control needed here).
  const tabs = fleet(); tabs['t-old0'].group = 'Isolated'; tabs['t-old1'].group = 'Isolated'
  useTerminalStore.setState({ tabs })
  const now = Date.now()
  const lane = { id: 'packet-lane', project: 'hw', release: null, title: 'Packet route',
    owner: { paneId: 'old0', sessionId: 'pty-old0', name: 'Agent old0' }, reviewer: { paneId: 'old1', sessionId: 'pty-old1', name: 'Agent old1' },
    integrator: null, lead: null, base: '/w', baseSha: null, brief: '/w/brief', state: 'working', round: 1, maxRounds: 3,
    artifacts: { patch: null, sha: null, report: null, review: null }, gate: '', gateResult: null, stalled: null, required: [], events: [],
    tokens: { owner: 0, reviewer: 0 }, createdAt: now, updatedAt: now, stateSince: now }
  Object.assign(window.workspace, { lanes: { list: vi.fn().mockResolvedValue({ lanes: [lane] }), onUpdated: vi.fn(() => () => {}) }, agentInteractions: vi.fn().mockResolvedValue([]) })
  render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  await screen.findByRole('button', { name: /Live worker/ })
  await vi.waitFor(() => expect(document.querySelector('[data-asleep-count]') /* 319: the moon chip says the fold ran */).not.toBeNull())
  // 674 (PM ruling 2, r2): an in-flight lane's owner and assigned reviewer never fold, touched or not.
  expect(cardNames().some(n => n.includes('Agent old0'))).toBe(true)
  expect(cardNames().some(n => n.includes('Agent old1'))).toBe(true)
  act(() => lanesStore.__set([{ ...lane, state: 'delivered', updatedAt: Date.now(), events: [{ kind: 'delivered', at: Date.now() - ageMs, round: 1 }] }] as never))
  await vi.waitFor(() => expect(packetProbe.current?.events.some((e: any) => e.id === 'feed:lane:packet-lane:0')).toBe(true))
  expect(packetProbe.current.traceOf('old0', 'old1'), 'a newly displayed packet must keep its route despite event delivery delay').toBeDefined()
})

it('hotfix-r6: the hold runs from first display, capped at the freshness window (a stale event holds nothing)', () => {
  const feed = { id: 'feed:lane:x:0', from: 'a', to: 'b', kind: 'delivered' as const, at: NOW - 4000 }
  expect(packetHoldUntil(feed, NOW)).toBe(NOW + PACKET_MS + GLOW_MS)
  expect(heldPanes(holdPacketEnds({}, [feed], NOW), NOW + PACKET_MS).sort()).toEqual(['a', 'b'])
  // Seen long after it happened: the start is capped at at + HISTORIC_MS, so it is already over.
  expect(packetHoldUntil({ ...feed, at: NOW - 60_000 }, NOW)).toBe(NOW - 60_000 + HISTORIC_MS + PACKET_MS + GLOW_MS)
  expect(holdPacketEnds({}, [{ ...feed, at: NOW - 60_000 }], NOW)).toEqual({})
})
