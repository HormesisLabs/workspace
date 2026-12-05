import { localDay } from './active-days'
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, existsSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { TranscriptArchiveWorker } from './worker'
import { TRANSCRIPT_ARCHIVE_DEFAULTS } from '../../../shared/transcript-archive'
/** J4 (from an earlier contributor’s 6f641996a): n calendar days ago, local time. Stepping back n × 24 h repeats a day across a clock
 *  change (the last Sunday of October), so 31 steps gave 30 distinct days on the days after it. */
const daysAgo = (n: number): number => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - n); return d.getTime() }
const roots: string[] = []
afterEach(() => { vi.useRealTimers(); roots.splice(0).forEach(p => rmSync(p, { recursive: true, force: true })) })
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'hw-466-worker-')); roots.push(root)
  mkdirSync(join(root, 'project'))
  for (const name of ['a', 'b']) { const p = join(root, 'project', name + '.jsonl'); writeFileSync(p, 'retained\n'.repeat(100)); utimesSync(p, 1, 1) }
  let pressure = false; const logs: string[] = []
  const worker = new TranscriptArchiveWorker({ activeDays: () => Array.from({ length: 31 }, (_, n) => localDay(daysAgo(n))), roots: () => [root], live: () => new Set(), pressure: () => pressure, policy: () => ({ ...TRANSCRIPT_ARCHIVE_DEFAULTS, enabled: true }), save: () => {}, log: t => logs.push(t) })
  return { root, worker, logs, setPressure: (v: boolean) => { pressure = v } }
}
it('pressure stops a pass; a later pass saves bytes and counts only verified archives', async () => {
  const f = setup(); f.setPressure(true); await f.worker.run()
  expect(f.worker.status.paused).toBe(true); expect(existsSync(join(f.root, 'project/a.jsonl'))).toBe(true)
  f.setPressure(false); await f.worker.run()
  expect(f.worker.status.files).toBe(2); expect(f.worker.status.savedBytes).toBeGreaterThan(0)
  expect(f.worker.status.failures).toBe(0)
})
it('failure on one candidate keeps that original and continues with the next', async () => {
  const f = setup(), plan = await f.worker.dryRun()
  // A file disappears between planning and opening, simulating a concurrent move.
  rmSync(plan[0].path)
  vi.spyOn(f.worker, 'dryRun').mockResolvedValue(plan)
  await f.worker.run()
  expect(f.worker.status.failures).toBe(1); expect(f.worker.status.files).toBe(1)
})
it('runs hourly, with a one-minute startup delay; stop prevents later work', async () => {
  const f = setup(); vi.useFakeTimers()
  const run = vi.spyOn(f.worker, 'run').mockResolvedValue()
  f.worker.start(); await vi.advanceTimersByTimeAsync(60000); expect(run).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(3540000); expect(run).toHaveBeenCalledTimes(2)
  f.worker.stop(); await vi.advanceTimersByTimeAsync(3600000); expect(run).toHaveBeenCalledTimes(2)
})
it('overlapping hourly invocations never run two passes concurrently', async () => {
  const f = setup(); const spy = vi.spyOn(f.worker, 'dryRun')
  await Promise.all([f.worker.run(), f.worker.run()])
  expect(spy).toHaveBeenCalledTimes(1); expect(f.worker.status.files).toBe(2)
})
it.each([2, 3, 7, 14, 30])('honours %i active days, including the apply-time recheck', async threshold => {
  const f = setup()
  let days = Array.from({ length: threshold - 1 }, (_, n) => localDay(daysAgo(n)))
  const policy = { ...TRANSCRIPT_ARCHIVE_DEFAULTS, enabled: true, afterActiveDays: threshold }
  const w = new TranscriptArchiveWorker({ activeDays: () => days, roots: () => [f.root], live: () => new Set(), pressure: () => false, policy: () => policy, save: () => {}, log: () => {} })
  expect(await w.dryRun()).toEqual([])
  days = Array.from({ length: threshold }, (_, n) => localDay(daysAgo(n)))
  const plan = await w.dryRun(); expect(plan).toHaveLength(2); expect(plan[0].idleActiveDays).toBe(threshold)
  // The threshold changes after planning: stale candidates must not be applied.
  vi.spyOn(w, 'dryRun').mockImplementation(async () => { days = []; return plan })
  await w.run()
  expect(existsSync(join(f.root, 'project/a.jsonl'))).toBe(true)
  expect(w.status.files).toBe(0)
})
it('a suspended lead with no PTY is never an archive candidate', async () => {
  const { protectedSessions } = await import('./protected-sessions')
  const f = setup()
  const live = protectedSessions([{ tree: { kind: 'leaf', id: 'lead', sessionId: '', paneKind: 'claude', claudeSessionId: 'a', archived: { at: 1, reason: 'suspend' } }, group: 'Lead' }])
  const w = new TranscriptArchiveWorker({ activeDays: () => Array.from({ length: 31 }, (_, n) => localDay(daysAgo(n))), roots: () => [f.root], live: () => live, pressure: () => false, policy: () => ({ ...TRANSCRIPT_ARCHIVE_DEFAULTS, enabled: true }), save: () => {}, log: () => {} })
  await w.run()
  expect(existsSync(join(f.root, 'project/a.jsonl'))).toBe(true)
  expect(existsSync(join(f.root, 'project/a.jsonl.gz'))).toBe(false)
  expect(w.status.files).toBe(1)
})
