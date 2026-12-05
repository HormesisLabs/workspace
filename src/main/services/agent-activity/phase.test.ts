import { describe, expect, it } from 'vitest'
import { CompactionTracker, COMPACTION_LEASE_MS } from './phase'
import { ActivityParser } from './parser'
import { AgentActivityService } from './index'

const at = 1_800_000_000_000
const event = (type: string, time: number, itemId = 'phase-a', extra = {}) => ({
  type: 'event_msg', timestamp: new Date(time).toISOString(),
  payload: { type, thread_id: 's', turn_id: 'turn', item: { type: 'ContextCompaction', id: itemId }, ...extra },
})
describe('native compaction phases', () => {
  it('pairs Codex lifecycle IDs and timestamps, never converts time or unverified numbers to percent', () => {
    const t = new CompactionTracker('codex', 's')
    t.ingest(event('item_started', at, 'phase-a', { percent: 45, progress: 0.5 }), at)
    expect(t.snapshot(at + 1200)).toMatchObject({ status: 'compacting', phaseId: 'phase-a', elapsedMs: 1200, progress: { mode: 'indeterminate', percent: null } })
    t.ingest(event('item_completed', at + 2000, 'other'), at + 2000)
    expect(t.snapshot(at + 2000)?.status).toBe('compacting')
    t.ingest(event('item_completed', at + 3000), at + 3000)
    expect(t.snapshot(at + 9000)).toMatchObject({ status: 'completed', elapsedMs: 3000, endedAt: at + 3000 })
    t.ingest(event('item_started', at), at + 9000)
    expect(t.snapshot(at + 9000)?.status).toBe('completed')
  })
  it('uses actual native elapsed timestamps even when only the completed item was retained', () => {
    const t = new CompactionTracker('codex', 's')
    t.ingest(event('item_completed', at + 5000, 'phase-a', { started_at_ms: at, completed_at_ms: at + 4000 }), at + 8000)
    expect(t.snapshot(at + 9000)).toMatchObject({ status: 'completed', startedAt: at, endedAt: at + 4000, elapsedMs: 4000 })
  })
  it('reports completion-only native records without fabricating a start or duration', () => {
    const c = new CompactionTracker('claude', 's')
    c.ingest({ type: 'system', subtype: 'compact_boundary', uuid: 'boundary', timestamp: new Date(at).toISOString(), compactMetadata: { preTokens: 170000 } }, at)
    expect(c.snapshot(at)).toMatchObject({ status: 'completed', startedAt: null, elapsedMs: null, progress: { percent: null } })
    const x = new CompactionTracker('codex', 's')
    x.ingest({ type: 'event_msg', timestamp: new Date(at).toISOString(), payload: { type: 'context_compacted' } }, at)
    expect(x.snapshot(at)).toMatchObject({ status: 'completed', startedAt: null, elapsedMs: null })
  })
  it('pairs Claude hooks with boundary/PostCompact and expires dropped end signals without success', () => {
    const t = new CompactionTracker('claude', 's')
    t.hook('PreCompact', at); t.hook('PreCompact', at)
    expect(t.snapshot(at + 1000)).toMatchObject({ status: 'compacting', elapsedMs: 1000, timingSource: 'observed' })
    t.hook('PostCompact', at + 2000)
    expect(t.snapshot(at + 3000)).toMatchObject({ status: 'completed', elapsedMs: 2000 })
    t.hook('PreCompact', at + 4000)
    expect(t.snapshot(at + 4000 + COMPACTION_LEASE_MS + 1)).toMatchObject({ status: 'unknown', reason: 'expired', elapsedMs: null, endedAt: null })
  })
  it('clears running phase on subsequent native work, rejects old queued starts and explicit foreign sessions', () => {
    const t = new CompactionTracker('claude', 's')
    t.hook('PreCompact', at)
    t.ingest({ type: 'assistant', timestamp: new Date(at + 1000).toISOString() }, at + 1000)
    expect(t.snapshot(at + 1000)).toMatchObject({ status: 'interrupted', reason: 'subsequent-activity' })
    const late = new CompactionTracker('claude', 's')
    late.ingest({ type: 'assistant', timestamp: new Date(at + 1000).toISOString() }, at + 1000)
    late.hook('PreCompact', at); expect(late.snapshot(at + 1000)).toBeNull()
    const p = new ActivityParser('claude', 's')
    p.ingest(JSON.stringify({ type: 'system', subtype: 'compact_boundary', sessionId: 'foreign' }), at)
    expect(p.compaction.snapshot(at)).toBeNull()
    const x = new CompactionTracker('codex', 's')
    const foreign = event('item_started', at); foreign.payload.thread_id = 'foreign'
    x.ingest(foreign, at); expect(x.snapshot(at)).toBeNull()
  })
  it('reset/rotation forgets old phases and ordinary prose or token pressure never starts compaction', () => {
    const p = new ActivityParser('codex', 's')
    p.ingest(JSON.stringify(event('item_started', at)), at); p.reset()
    expect(p.compaction.snapshot(at)).toBeNull()
    p.ingest(JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', percent: 99 } }), at)
    p.ingest(JSON.stringify({ type: 'response_item', payload: { type: 'message', content: 'Compacting 50%' } }), at)
    expect(p.compaction.snapshot(at)).toBeNull()
  })
  it('exposes hooks without a transcript, and clears phase on session change and closure', async () => {
    const service = new AgentActivityService(async () => null)
    const pane = { sessionId: 'pty', kind: 'claude' as const, claudeSessionId: 's', codexSessionId: null, cwd: '/tmp' }
    service.observeClaudePhase('s', 'PreCompact')
    expect((await service.poll([pane])).get('pty')?.compaction?.status).toBe('compacting')
    expect((await service.poll([{ ...pane, claudeSessionId: 'new' }])).get('pty')?.compaction).toBeNull()
    await service.poll([])
    expect((await service.poll([pane])).get('pty')?.compaction).toBeNull()
  })
})

it('retains paired elapsed when both boundary and PostCompact report completion', () => {
  const t = new CompactionTracker('claude', 's')
  t.hook('PreCompact', at)
  t.ingest({ type: 'system', subtype: 'compact_boundary', timestamp: new Date(at + 1000).toISOString() }, at + 1000)
  t.hook('PostCompact', at + 1100)
  expect(t.snapshot(at + 2000)).toMatchObject({ status: 'completed', elapsedMs: 1000, endedAt: at + 1000 })
})

it('pairs a queued PreCompact received before a boundary read in the same batch without reopening it', () => {
  const t = new CompactionTracker('claude', 's')
  t.ingest({ type: 'system', subtype: 'compact_boundary', timestamp: new Date(at + 1000).toISOString() }, at + 1000)
  t.hook('PreCompact', at)
  t.hook('PostCompact', at + 1100)
  expect(t.snapshot(at + 2000)).toMatchObject({ status: 'completed', startedAt: at, elapsedMs: 1000 })
})
