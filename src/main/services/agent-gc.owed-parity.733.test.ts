/** 733 · GC and the views read one rule: for every hand-off below, GC keeps its sending lead awake for an asleep worker
 *  (`handoffInFlight` status 'owed') exactly when `owedHandoffs` keeps that worker on Home and in the sidebar. GC's snapshot
 *  carries the reply's words only as `goesOn` (`agent-gc-host.ts` `toGc`), so the words are read here the way it reads them. */
import { expect, it } from 'vitest'
import { handoffInFlight, OPEN_INTERACTION_HORIZON_MS, type GcSnapshot } from './agent-gc'
import { owedHandoffs } from '../../shared/handoff-owed'
import { workGoesOn } from '../../shared/answer-line'

const NOW = 1_800_000_000_000, H = 3_600_000
const pane = (paneId: string, o: Record<string, unknown> = {}) => ({ paneId, sessionId: `s-${paneId}`, tabId: 't', kind: 'claude', title: paneId, projectId: 'p', group: null, state: 'idle', suspended: false,
  visible: false, pinned: false, conversationId: 'c', lastAgentOutputAt: 0, lastHumanInputAt: 0, lastOutputAt: 0, ...o })
const ix = (id: string, kind: string, ago: number, o: Record<string, unknown> = {}) => ({ id, kind, status: 'delivered', at: NOW - ago, updatedAt: NOW - ago, text: '',
  source: { paneId: kind === 'reply' ? 'worker' : 'lead', sessionId: kind === 'reply' ? 's-worker' : 's-lead' }, target: { paneId: kind === 'reply' ? 'lead' : 'worker', sessionId: kind === 'reply' ? 's-lead' : 's-worker' }, ...o })

const cases: Array<[string, ReturnType<typeof ix>[]]> = [
  ['no reply, 25 h', [ix('d', 'delegation', 25 * H)]],
  ['ACK only, 25 h', [ix('d', 'delegation', 25 * H), ix('a', 'reply', 24 * H, { replyTo: 'd', text: 'ACK w1, waiting.' })]],
  ['NOT DELIVERED in flight', [ix('d', 'delegation', 5 * H), ix('a', 'reply', 4 * H, { replyTo: 'd', text: 'NOT DELIVERED T-1: waiting on the slot' })]],
  ['DELIVERED reply', [ix('d', 'delegation', 25 * H), ix('a', 'reply', 2 * H, { replyTo: 'd', text: 'DELIVERED T-1: done' })]],
  ['plain report reply', [ix('d', 'delegation', 25 * H), ix('a', 'reply', 2 * H, { replyTo: 'd', text: 'Here is what I found.' })]],
  ['reply still pending', [ix('d', 'delegation', 25 * H), ix('a', 'reply', 2 * H, { replyTo: 'd', text: 'DELIVERED', status: 'pending' })]],
  ['closed', [ix('d', 'delegation', 25 * H, { closed: { at: NOW - H } })]],
  ['withdrawn', [ix('d', 'review', 25 * H, { status: 'withdrawn' })]],
  ['past the horizon', [ix('d', 'delegation', OPEN_INTERACTION_HORIZON_MS + H)]],
  ['review, ACK only', [ix('d', 'review', 30 * H), ix('a', 'reply', 29 * H, { replyTo: 'd', text: '**ACK** starting' })]],
]

it.each(cases)('%s: GC keeps the lead awake for the asleep worker exactly when the views keep the worker', (_name, items) => {
  const snap = { now: NOW, panes: [pane('lead'), pane('worker', { archived: true, suspended: true })], runs: [], assignments: [],
    interactions: items.map(i => ({ ...i, ...(i.kind === 'reply' && workGoesOn(i.text) ? { goesOn: true } : {}), text: undefined })) } as unknown as GcSnapshot
  const gc = handoffInFlight(snap, snap.panes[0])?.status === 'owed'
  const views = owedHandoffs(items, NOW).length > 0
  expect(views).toBe(gc)
})
