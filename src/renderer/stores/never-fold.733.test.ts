/** 733 · the sidebar's never-fold set (`never-fold.ts`, read by the Asleep row) agrees with Home's open set:
 *  - required 2: the owner of a lane's Needs-you row is kept however stale the lane (an ordinary stale lane keeps nobody);
 *  - required 3: both ends of a hand-off still owed by GC's reading (`shared/handoff-owed.ts`) are kept: no reply, or a
 *    reply that only says the work goes on ("ACK w1, waiting."), inside GC's horizon. */
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useNeverFoldKey } from './never-fold'
import { lanesStore } from './lanes'
import type { AgentInteraction } from '../../shared/agent-interactions'

const H = 3_600_000, D = 24 * H
const original = window.workspace
let receipts: unknown[] = []
const lane = (id: string, state: string, movedAgo: number, o: Record<string, unknown> = {}) => ({ id, project: 'p', title: id, brief: '/b', round: 1, required: [], stalled: null,
  artifacts: { patch: null, sha: null, report: null, review: null }, state, owner: { paneId: `o-${id}`, sessionId: null }, reviewer: { paneId: `r-${id}`, sessionId: null },
  additionalReviewer: null, integrator: null, lead: null, stateSince: Date.now() - movedAgo, updatedAt: Date.now() - movedAgo, ...o })
const receipt = (id: string, kind: AgentInteraction['kind'], from: string, to: string, ago: number, o: Partial<AgentInteraction> = {}) =>
  ({ id, kind, status: 'delivered', text: kind === 'delegation' ? 'Lane 1 · do it' : '', at: Date.now() - ago, updatedAt: Date.now() - ago,
    source: { paneId: from, sessionId: `s-${from}`, title: from }, target: { paneId: to, sessionId: `s-${to}`, title: to }, ...o }) as AgentInteraction

beforeEach(() => {
  receipts = []
  Object.assign(window, { workspace: { ...original, agentInteractions: vi.fn(async () => receipts) } })
})
afterEach(() => { lanesStore.__set([]); Object.assign(window, { workspace: original }); vi.restoreAllMocks() })

const kept = (key: string) => (key ? key.split('\n') : [])

it('required 2: the owner of a stale escalated lane stays out of the Asleep row; its reviewer and an ordinary stale lane fold', async () => {
  lanesStore.__set([lane('esc', 'escalated', 8 * D), lane('old', 'working', 8 * D), lane('auto', 'escalated', 8 * D, { auto: true })] as never)
  const { result, unmount } = renderHook(() => useNeverFoldKey())
  expect(kept(result.current)).toEqual(['o-esc'])
  unmount()
})

it('required 3: an ACK-only reply leaves the hand-off owed: both ends kept; a real answer releases them', async () => {
  receipts = [receipt('d1', 'delegation', 'lead', 'worker', 25 * H), receipt('a1', 'reply', 'worker', 'lead', 24 * H, { replyTo: 'd1', text: 'ACK w1, waiting.' })]
  const { result, unmount } = renderHook(() => useNeverFoldKey())
  await waitFor(() => expect(kept(result.current)).toEqual(['lead', 'worker']))
  unmount()
  receipts = [...receipts, receipt('a2', 'reply', 'worker', 'lead', H, { replyTo: 'd1', text: 'DELIVERED: patch at /x' })]
  const again = renderHook(() => useNeverFoldKey())
  await act(async () => { await Promise.resolve() })
  await waitFor(() => expect(kept(again.result.current)).toEqual([]))
  again.unmount()
})

it('required 3: an unanswered hand-off inside GC\'s 72 h horizon keeps both ends; past it, or closed, nothing', async () => {
  receipts = [receipt('d1', 'delegation', 'lead', 'w1', 30 * H), receipt('d2', 'review', 'lead', 'w2', 73 * H), receipt('d3', 'delegation', 'lead', 'w3', 2 * H, { closed: { at: Date.now() - H, by: 'sender' } as never })]
  const { result, unmount } = renderHook(() => useNeverFoldKey())
  await waitFor(() => expect(kept(result.current)).toEqual(['lead', 'w1']))
  unmount()
})

it('required 3: a hand-off older than Home\'s ledger: main\'s owed list keeps its ends', async () => {
  Object.assign(window, { workspace: { ...window.workspace, owedHandoffEnds: vi.fn(async () => ['lead-x', 'worker-old']) } })
  const { result, unmount } = renderHook(() => useNeverFoldKey())
  await waitFor(() => expect(kept(result.current)).toEqual(['lead-x', 'worker-old']))
  unmount()
})
