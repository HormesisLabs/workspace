import { describe, expect, it } from 'vitest'
import { FEED_MAX, FEED_TTL_MS, judgeFeedItem, laneFeedItems, trimFeed } from './event-stream'
import type { LaneRecord } from '../../../shared/lanes'

const NOW = 1_800_000_000_000
const lane = (events: LaneRecord['events'], over: Partial<LaneRecord> = {}): LaneRecord => ({ id: '163/tree', project: 'hw', release: 163, title: 'tree r2', owner: { paneId: 'p-o', name: 'Ben G.' }, reviewer: { paneId: 'p-r', name: 'Daniel A.' }, integrator: { paneId: 'p-i', name: 'Nora D.' }, lead: null, base: '/x', baseSha: null, brief: 'b', state: 'delivered', round: 1, maxRounds: 3, artifacts: {} as LaneRecord['artifacts'], gate: '', gateResult: null, stalled: null, required: [], events, tokens: { owner: 0, reviewer: 0 }, createdAt: NOW - 3_600_000, updatedAt: NOW, ...over } as LaneRecord)

describe('event-stream (cockpit lane 5)', () => {
  it('lane events beyond the previous record become icon · names lines: delivered owner → reviewer, PASS reviewer → integrator, FAIL reviewer → owner, shipped by the integrator', () => {
    const prev = lane([{ at: NOW - 60_000, kind: 'created', round: 1 }, { at: NOW - 50_000, kind: 'delivered', round: 1 }])
    const next = lane([...prev.events, { at: NOW - 20_000, kind: 'passed', round: 1 }, { at: NOW - 10_000, kind: 'failed', round: 2 }, { at: NOW, kind: 'shipped', round: 2 }])
    const items = laneFeedItems(prev, next)
    expect(items.map(i => [i.kind, i.who, i.whom, i.what, i.tone])).toEqual([
      ['passed', 'Daniel A.', 'Nora D.', 'tree r2', 'ok'], ['failed', 'Daniel A.', 'Ben G.', 'tree r2', 'bad'], ['shipped', 'Nora D.', undefined, 'tree r2', 'done'],
    ])
    expect(items[0].target).toEqual({ laneId: '163/tree', paneId: 'p-r', judgeCardId: undefined })
    expect(laneFeedItems(undefined, prev).map(i => i.kind), 'a first sight lists the meaningful events only (created is not one)').toEqual(['delivered'])
  })
  it('a judge card posts once while pending and once when decided; no repeat for the same state', () => {
    const card = { id: 'c1', state: 'pending', title: 'Card icons r5', createdAt: new Date(NOW - 5_000).toISOString(), provenance: { agentName: 'Omar A.', paneId: 'p-o' }, decision: null } as unknown as Parameters<typeof judgeFeedItem>[0]
    const posted = judgeFeedItem(card, undefined, NOW)!
    expect([posted.kind, posted.who, posted.what, posted.tone]).toEqual(['judge-posted', 'Omar A.', 'Card icons r5', 'alert'])
    expect(judgeFeedItem(card, 'pending', NOW)).toBeNull()
    const decided = judgeFeedItem({ ...card, state: 'approved', decision: { choice: 'approve' } } as unknown as Parameters<typeof judgeFeedItem>[0], 'pending', NOW)!
    expect([decided.kind, decided.who, decided.what, decided.tone, decided.icon]).toEqual(['judge-decided', 'you', 'Card icons r5 · approve', 'ok', 'passed'])
    expect(judgeFeedItem({ ...card, state: 'rejected', decision: { choice: 'reject' } } as unknown as Parameters<typeof judgeFeedItem>[0], 'pending', NOW)!.tone).toBe('bad')
  })
  it('the feed keeps the newest FEED_MAX within the ttl, deduped by id', () => {
    const mk = (i: number, at: number) => ({ id: `e${i}`, at, kind: 'delivered' as const, icon: 'sends-to' as const, tone: 'ok' as const, what: `w${i}` })
    const items = [mk(1, NOW - FEED_TTL_MS - 1), ...Array.from({ length: 12 }, (_, i) => mk(10 + i, NOW - i * 1000)), mk(10, NOW)]
    const kept = trimFeed(items, NOW)
    expect(kept).toHaveLength(FEED_MAX); expect(kept[0].id).toBe('e10'); expect(kept.some(i => i.id === 'e1')).toBe(false)
    expect(new Set(kept.map(i => i.id)).size).toBe(FEED_MAX)
  })
})
