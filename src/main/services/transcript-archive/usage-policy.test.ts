import { expect, it, vi, afterEach } from 'vitest'
import { TranscriptArchiveWorker } from './worker'
import { protectedSessions } from './protected-sessions'
import { TRANSCRIPT_ARCHIVE_DEFAULTS } from '../../../shared/transcript-archive'
import type { LeafNode } from '../../../shared/splitTree'
afterEach(() => vi.useRealTimers())
it('off creates no timers and never starts a pass or enumerates roots', async () => {
 vi.useFakeTimers()
 const roots = vi.fn(() => [])
 const w = new TranscriptArchiveWorker({ roots, live: () => new Set(), pressure: () => false, policy: () => ({ ...TRANSCRIPT_ARCHIVE_DEFAULTS, enabled: false }), save: vi.fn(), log: vi.fn(), activeDays: () => [] })
 const run = vi.spyOn(w, 'run'); w.start(); await vi.advanceTimersByTimeAsync(7200000)
 expect(run).not.toHaveBeenCalled(); await w.run(); expect(roots).not.toHaveBeenCalled(); w.stop()
})
it('a weekend without human use never starts an automatic pass, even for already-old files', async () => {
 vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-25T12:00:00'))
 const roots = vi.fn(() => [])
 const w = new TranscriptArchiveWorker({ roots, live: () => new Set(), pressure: () => false, policy: () => ({ ...TRANSCRIPT_ARCHIVE_DEFAULTS, enabled: true }), save: vi.fn(), log: vi.fn(), activeDays: () => ['2026-10-23'] })
 await w.run(); expect(roots).not.toHaveBeenCalled(); expect(w.status.lastRun).toBeNull()
})
it('protects suspended leads, sleeping panes, and tiered consultants; only ordinary archived-tier panes qualify', () => {
 const pane = (id: string, extra: object = {}) => ({ kind: 'leaf', id, claudeSessionId: id, ...extra }) as LeafNode
 const panes = [pane('open'), pane('sleep', { archived: { at: 1, reason: 'suspend' } }), pane('lead', { agentIdentity: { role: 'Lead' }, archived: { at: 1, archivedTierAt: 2 } }), pane('consultant', { agentIdentity: { role: 'Fable consultant' }, archived: { at: 1, archivedTierAt: 2 } }), pane('closed', { archived: { at: 1, archivedTierAt: 2 } })]
 expect([...protectedSessions(panes.map(tree => ({ tree })))]).toEqual(['open', 'sleep', 'lead', 'consultant'])
})
