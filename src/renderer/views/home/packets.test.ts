import { describe, expect, it } from 'vitest'
import { BATCH_PER_SEC, batchPackets, GLOW_MS, heartbeat, HISTORIC_MS, isStalled, observeReceipts, PACKET_MS, packetProgress, packetsFromFeed, packetsFromReceipts, packetTtl, STALL_MS, traceGlow, type SeenReceipts } from './packets'
import type { AgentInteraction } from '../../../shared/agent-interactions'

const NOW = 1_800_000_000_000
const r = (id: string, status: AgentInteraction['status'], at = NOW - 1000, over: Partial<AgentInteraction> = {}): AgentInteraction => ({ id, at, updatedAt: at, source: { sessionId: 'a', paneId: 'p-a', title: 'A' }, target: { sessionId: 'b', paneId: 'p-b', title: 'B' }, kind: 'delegation', status, text: 't', truncated: false, ...over })

describe('handoff packets (cockpit addendum 1)', () => {
  it('a new or changed receipt is a packet sender → recipient: delivered = message, pending = parked, failed = red bounce; the first snapshot posts nothing', () => {
    expect(packetsFromReceipts(undefined, [r('1', 'delivered')], NOW)).toEqual([])
    const prev = [r('1', 'delivered'), r('2', 'pending')]
    const next = [r('1', 'delivered'), { ...r('2', 'pending'), status: 'delivered' as const, updatedAt: NOW - 100 }, r('3', 'failed', NOW - 50), r('4', 'pending', NOW - 20), r('5', 'delivered', NOW, { source: { sessionId: 'a', paneId: 'p-a', title: 'A' }, target: { sessionId: 'a', paneId: 'p-a', title: 'A' } })]
    const out = packetsFromReceipts(prev, next, NOW)
    expect(out.map(p => [p.from, p.to, p.kind])).toEqual([['p-a', 'p-b', 'message'], ['p-a', 'p-b', 'failed'], ['p-a', 'p-b', 'parked']])
    expect(out.every(p => p.at <= NOW && p.at >= NOW - 5_000)).toBe(true)
  })
  it('hotfix 170: a receipt animates exactly once — mount with 50 historic events → 0; a new event → 1; five re-observations of the same ledger → still 1; a status move → 1 more, once', () => {
    const seen: SeenReceipts = new Map()
    const historic = Array.from({ length: 50 }, (_, i) => r(`h${i}`, 'delivered', NOW - HISTORIC_MS - 1000 - i * 60_000))
    expect(observeReceipts(seen, historic, NOW)).toEqual([])                                       // mount: history, never animated
    const fresh = [...historic, r('n1', 'delivered', NOW - 500)]
    expect(observeReceipts(seen, fresh, NOW).map(p => p.id)).toEqual(['rcpt:n1:delivered'])         // the new event: once
    for (let i = 0; i < 5; i++) expect(observeReceipts(seen, [...fresh], NOW + 1000 * i), 're-render / poll with the same ledger').toEqual([])
    const moved = fresh.map(x => x.id === 'n1' ? { ...x, status: 'failed' as const, updatedAt: NOW + 6000 } : x)
    expect(observeReceipts(seen, moved, NOW + 6000).map(p => p.id)).toEqual(['rcpt:n1:failed'])   // a real transition: once
    expect(observeReceipts(seen, moved, NOW + 7000)).toEqual([])
    // A status flapping back to one already animated does not replay.
    const back = moved.map(x => x.id === 'n1' ? { ...x, status: 'delivered' as const, updatedAt: NOW + 8000 } : x)
    expect(observeReceipts(seen, back, NOW + 8000)).toEqual([])
    // After mount, a receipt first seen when already old is history too.
    expect(observeReceipts(seen, [...back, r('old', 'delivered', NOW - 60_000)], NOW + 9000)).toEqual([])
  })
  it('lane feed items ride the lane parties: delivered owner → reviewer, passed reviewer → integrator, failed reviewer → owner', () => {
    const lanes = new Map([['l1', { owner: 'p-o', reviewer: 'p-r', integrator: 'p-i' }]])
    const item = (kind: 'delivered' | 'passed' | 'failed' | 'staged', id: string) => ({ id, at: NOW, kind, icon: 'passed' as const, tone: 'ok' as const, what: 'x', target: { laneId: 'l1' } })
    expect(packetsFromFeed([item('delivered', 'a'), item('passed', 'b'), item('failed', 'c'), item('staged', 'd')], lanes).map(p => [p.from, p.to, p.kind])).toEqual([['p-o', 'p-r', 'delivered'], ['p-r', 'p-i', 'passed'], ['p-r', 'p-o', 'failed']])
  })
  it(`≥ ${BATCH_PER_SEC} events on one trace within a second become one stream with the count; fewer stay single`, () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ id: `m${i}`, from: 'a', to: 'b', kind: 'message' as const, at: NOW + i * 100 }))
    const few = [{ id: 'f1', from: 'b', to: 'c', kind: 'message' as const, at: NOW + 50 }, { id: 'f2', from: 'b', to: 'c', kind: 'message' as const, at: NOW + 60 }]
    const out = batchPackets([...many, ...few])
    expect(out.map(p => [p.id, p.count ?? 1])).toEqual([['m0', 6], ['f1', 1], ['f2', 1]])
  })
  it('a packet runs 0 → 1 over 600 ms then the trace glows 2 s; failed runs out and back; parked stops at the port', () => {
    const e = { id: 'e', from: 'a', to: 'b', kind: 'message' as const, at: NOW }
    expect(packetProgress(e, NOW).fraction).toBe(0); expect(packetProgress(e, NOW + PACKET_MS / 2).fraction).toBeCloseTo(0.5, 5); expect(packetProgress(e, NOW + PACKET_MS)).toEqual({ fraction: 1, phase: 'done' })
    expect(traceGlow(e, NOW + PACKET_MS - 1)).toBe(0); expect(traceGlow(e, NOW + PACKET_MS)).toBe(1); expect(traceGlow(e, NOW + PACKET_MS + GLOW_MS / 2)).toBeCloseTo(0.5, 5); expect(traceGlow(e, NOW + PACKET_MS + GLOW_MS)).toBe(0)
    const f = { ...e, kind: 'failed' as const }
    expect(packetProgress(f, NOW + PACKET_MS * 1.5).phase).toBe('back'); expect(packetProgress(f, NOW + PACKET_MS * 2 + 1).phase).toBe('done')
    expect(packetProgress({ ...e, kind: 'parked' }, NOW + 5000)).toEqual({ fraction: 1, phase: 'parked' })
    expect(packetTtl(e)).toBe(PACKET_MS + GLOW_MS); expect(packetTtl(f)).toBe(PACKET_MS * 2 + GLOW_MS); expect(packetTtl({ ...e, kind: 'parked' })).toBe(Infinity)
  })
  it('heartbeat: one pulse per new observation, at most 2 Hz; stalled after 20 min without output while working', () => {
    let s = heartbeat(null, NOW - 100, null, NOW); expect(s).toEqual({ token: NOW - 100, beatAt: NOW })
    s = heartbeat(s.token, NOW - 100, s.beatAt, NOW + 200); expect(s.beatAt).toBe(NOW)                      // same observation: no new beat
    s = heartbeat(s.token, NOW + 200, s.beatAt, NOW + 300); expect(s.beatAt).toBe(NOW)                      // too soon (< 500 ms): token moves, no beat
    s = heartbeat(s.token, NOW + 600, s.beatAt, NOW + 700); expect(s.beatAt).toBe(NOW + 700)
    expect(isStalled('working', NOW - STALL_MS - 1, NOW)).toBe(true); expect(isStalled('working', NOW - 1000, NOW)).toBe(false); expect(isStalled('idle', NOW - STALL_MS - 1, NOW)).toBe(false)
  })
})
