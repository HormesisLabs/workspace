import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ThroughputTracker, RETENTION_MS } from './throughput'
import { FLUSH_EVERY_MS, ThroughputHistory, flushThroughputHistoryOnQuit } from './throughput-history'
import { AgentActivityService } from './index'
import { ActivityParser } from './parser'
/** Holds the next rename (a checkpoint's last step) until released. */
const held = vi.hoisted(() => ({ next: null as Promise<void> | null }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  const rename: typeof fs.rename = async (from, to) => { const wait = held.next; held.next = null; await wait; return fs.rename(from, to) }
  return { ...fs, rename, default: { ...fs, rename } }
})
const t = 1_800_000_000_000
const stamp = (n: number) => new Date(t + n).toISOString()
const c = (n: number, rest: object) => ({ timestamp: stamp(n), sessionId: 'session', ...rest })
const x = (n: number, payload: object) => ({ timestamp: stamp(n), type: 'event_msg', payload })
const user = (n = 1000) => c(n, { type: 'user', uuid: 'u', message: { content: 'SECRET prompt' } })
const usage = (n: number, tokens: unknown, id = 'm') => c(n, { type: 'assistant', message: { id, usage: { output_tokens: tokens }, content: 'SECRET answer' } })
const done = (n = 11_000) => c(n, { type: 'system', subtype: 'turn_duration', uuid: 'end', durationMs: 10_000 })
const total = (n: number, tokens: number) => x(n, { type: 'token_count', info: { total_token_usage: { output_tokens: tokens }, last_token_usage: { output_tokens: 999999 } } })
const ingest = (tracker: ThroughputTracker, ...rows: object[]) => rows.forEach(r => tracker.ingest(r as Record<string, unknown>, t + 60_000))

describe('native throughput measurements', () => {
  it('deduplicates Claude streaming message updates; pairs tokens only with a full observed turn', () => {
    const a = new ThroughputTracker('claude', 'session')
    ingest(a, user(), usage(2000, 10), usage(2000, 10), usage(3000, 30), usage(4000, 20, 'm2'), done(), done())
    const s = a.snapshot(t + 12_000)
    expect(s.outputTokens).toBe(50); expect(s.sampleCount).toBe(3)
    expect(s.completedTurns).toBe(1); expect(s.meanTurnDurationMs).toBe(10_000)
    expect(s.effectiveOutputTokensPerSecond).toBe(5)
    expect(s.outputTokensPerMinute).toBeCloseTo(50 * 60_000 / 252_000)
    expect(s.toolWaitMs).toBeNull(); expect(s.generationMs).toBeNull()
    expect(JSON.stringify(a.export(t + 12_000))).not.toContain('SECRET')
  })
  it('counts completion-only evidence honestly and refuses bytes/string/negative usage', () => {
    const a = new ThroughputTracker('claude', 'session')
    ingest(a, usage(2000, '200'), usage(3000, -3), done())
    const s = a.snapshot(t + 12_000)
    expect(s.outputTokens).toBeNull(); expect(s.effectiveOutputTokensPerSecond).toBeNull()
    expect(s.completedTurns).toBe(1); expect(s.durationSampleCount).toBe(1)
  })
  it('rejects sidechain, foreign IDs, future, old and timestamp-free records', () => {
    const a = new ThroughputTracker('claude', 'session')
    ingest(a, { ...usage(1000, 999), isSidechain: true }, { ...usage(2000, 999), sessionId: 'foreign' }, { ...usage(3000, 999), session_id: 123 }, usage(100_000, 999), usage(-RETENTION_MS, 999), { type: 'assistant', message: { id: 'm', usage: { output_tokens: 999 } } })
    expect(a.snapshot(t + 12_000).freshness).toBe('unavailable')
  })
  it('uses Codex cumulative differences, not repeated last usage or lifetime totals', () => {
    const a = new ThroughputTracker('codex', 'session')
    ingest(a, total(0, 50_000), x(1000, { type: 'task_started', turn_id: 'turn' }), total(2000, 50_040), total(3000, 50_040), total(4000, 50_100), x(11_000, { type: 'task_complete', turn_id: 'turn' }))
    const s = a.snapshot(t + 12_000)
    expect(s.outputTokens).toBe(100); expect(s.sampleCount).toBe(2); expect(s.effectiveOutputTokensPerSecond).toBe(10)
    expect(s.completedTurns).toBe(1)
  })
  it('does not pair partial Codex usage, foreign turns or aborted turns', () => {
    const a = new ThroughputTracker('codex', 'session')
    ingest(a, x(1000, { type: 'task_started', turn_id: 'turn' }), total(2000, 100), total(3000, 120), x(4000, { type: 'task_complete', turn_id: 'other' }))
    expect(a.snapshot(t + 12_000).effectiveOutputTokensPerSecond).toBeNull()
    ingest(a, x(5000, { type: 'task_started', turn_id: 'turn2' }), x(6000, { type: 'turn_aborted' }))
    expect(a.snapshot(t + 12_000).activeTurnElapsedMs).toBeNull()
  })
  it('never infers account from provider identity, and retains only explicit profile references', () => {
    const a = new ThroughputTracker('claude', 'session')
    ingest(a, { ...usage(1000, 100), ownerAccountUuid: 'secret-account', apiKey: 'sk-SECRET' })
    expect(a.snapshot(t + 2000).profileId).toBeNull()
    expect(a.snapshot(t + 2000, 'acct_explicit_123').profileId).toBe('acct_explicit_123')
    expect(a.snapshot(t + 2000, 'sk-SECRET').profileId).toBeNull()
    expect(JSON.stringify(a.export(t + 2000))).not.toMatch(/secret-account|sk-SECRET/)
  })
  it('exposes provider-supported quota fields only and marks expired windows stale', () => {
    const a = new ThroughputTracker('codex', 'session')
    ingest(a, x(1000, { type: 'token_count', rate_limits: { primary: { window_minutes: 10080, used_percent: 88, resets_at: (t + 5000) / 1000 }, secondary: { used_percent: 500, window_minutes: 300 }, plan_type: 'SECRET', rate_limit_reached_type: 'not-an-enum' } }))
    const s = a.snapshot(t + 6000)
    expect(s.quota?.windows).toEqual([{ windowMinutes: 10080, usedPercent: 88, resetsAt: (t + 5000) / 1000 }]); expect(s.quota?.stale).toBe(true)
    expect(s.throttle).toBeNull(); expect(JSON.stringify(s)).not.toContain('SECRET')
    ingest(a, x(7000, { type: 'token_count', rate_limits: null }))
    expect(a.snapshot(t + 8000).quota).toBeNull()
  })
  it('bounds history and reports freshness independently from polling', () => {
    const a = new ThroughputTracker('claude', 'session')
    ingest(a, usage(1000, 5))
    expect(a.snapshot(t + 70_000).freshness).toBe('stale')
    expect(a.snapshot(t + RETENTION_MS + 1000).outputTokens).toBeNull()
    expect(a.export(t + RETENTION_MS + 1000).buckets).toHaveLength(0)
  })
  it('rotation preserves aggregates without replaying old records or pairing across a gap', () => {
    const a = new ThroughputTracker('claude', 'session')
    ingest(a, user(), usage(2000, 20)); a.reset()
    ingest(a, user(), usage(2000, 20), done())
    const s = a.snapshot(t + 12_000)
    expect(s.outputTokens).toBe(20); expect(s.completedTurns).toBe(1); expect(s.effectiveOutputTokensPerSecond).toBeNull()
  })
  it('invalidates pairing on skipped data and counter rollback; accepts native completion duration', () => {
    const a = new ThroughputTracker('codex', 'session')
    ingest(a, total(0, 500), x(1000, { type: 'task_started', turn_id: 'a' }), total(2000, 550))
    a.gap()
    ingest(a, total(3000, 600), x(5000, { type: 'task_complete', turn_id: 'a', duration_ms: 4000 }))
    expect(a.snapshot(t + 6000).effectiveOutputTokensPerSecond).toBeNull()
    expect(a.snapshot(t + 6000).meanTurnDurationMs).toBe(4000)
    ingest(a, x(7000, { type: 'task_started', turn_id: 'b' }), total(8000, 10), total(9000, 20), x(11000, { type: 'task_complete', turn_id: 'b' }))
    expect(a.snapshot(t + 12000).pairedSampleCount).toBe(0)
  })
  it('flows through the existing parser without separate JSON parsing or content persistence', () => {
    const p = new ActivityParser('claude', 'session')
    for (const row of [user(), usage(2000, 40), done()]) p.ingest(JSON.stringify(row), t + 12_000)
    expect(p.throughput.snapshot(t + 12_000).effectiveOutputTokensPerSecond).toBe(4)
  })
})

describe('bounded durable history and native owner integration', () => {
  it('round trips aggregate-only history and prevents restart double count', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'throughput-test-'))
    try {
      const path = join(dir, 'history.json'), h = new ThroughputHistory(path), a = new ThroughputTracker('claude', 'session')
      await h.load(t); ingest(a, user(), usage(2000, 50), done())
      h.update('claude', 'session', a.export(t + 12_000), t + 12_000); await h.flush(t + 12_000)
      const raw = await readFile(path, 'utf8'); expect(raw).not.toMatch(/SECRET|session|prompt|message/)
      const restored = new ThroughputHistory(path); await restored.load(t + 13_000)
      const b = new ThroughputTracker('claude', 'session', restored.get('claude', 'session'))
      ingest(b, user(), usage(2000, 50), done()); expect(b.snapshot(t + 13_000).outputTokens).toBe(50)
      ingest(b, usage(14_000, 30, 'new')); restored.update('claude', 'session', b.export(t + 15_000), t + 15_000)
      await restored.flush(t + 15_000)
      ingest(b, usage(16_000, 40, 'next')); restored.update('claude', 'session', b.export(t + 17_000), t + 17_000)
      const before = await readFile(path, 'utf8'); await restored.flush(t + 17_000)
      expect(await readFile(path, 'utf8')).toBe(before)
      const later = t + 15_000 + FLUSH_EVERY_MS
      await restored.flush(later); expect(await readFile(path, 'utf8')).not.toBe(before)
      expect(restored.snapshot('claude', t + 46_000).outputTokens).toBe(120)
      expect(restored.snapshot('claude', t + 46_000).quota).toBeNull()
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
  it('rewrites the file at most every 5 minutes while dirty, and once more at quit (R3-F5)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'throughput-test-'))
    try {
      const path = join(dir, 'history.json'), h = new ThroughputHistory(path), a = new ThroughputTracker('claude', 'session')
      const writes: string[] = []
      const step = async (n: number, at: number) => {
        ingest(a, usage(1000 + n, n, 'm' + n)); h.update('claude', 'session', a.export(at), at); await h.flush(at)
        const raw = await readFile(path, 'utf8').catch(() => '')
        if (raw && raw !== writes.at(-1)) writes.push(raw)
      }
      // A poll every 30 s for 10 minutes, always with new tokens: the old cadence wrote 20 files.
      for (let i = 0; i <= 20; i++) await step(i + 1, t + i * 30_000)
      expect(writes).toHaveLength(3) // at 0, 5 and 10 minutes
      expect(FLUSH_EVERY_MS).toBe(300_000)
      // Quit writes what the last minutes gathered, without waiting for the 5 minutes.
      ingest(a, usage(5000, 7, 'quit')); h.update('claude', 'session', a.export(t + 630_000), t + 630_000)
      await flushThroughputHistoryOnQuit()
      expect(await readFile(path, 'utf8')).not.toBe(writes.at(-1))
      const restored = new ThroughputHistory(path); await restored.load(t + 631_000)
      expect(restored.get('claude', 'session')).toEqual(h.get('claude', 'session'))
      // Nothing new: the quit flush writes nothing.
      const before = await readFile(path, 'utf8'); await flushThroughputHistoryOnQuit()
      expect(await readFile(path, 'utf8')).toBe(before)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
  it('quit waits for a checkpoint still being written, though the history is already clean', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'throughput-test-'))
    try {
      const path = join(dir, 'history.json'), h = new ThroughputHistory(path), a = new ThroughputTracker('claude', 'session')
      ingest(a, usage(1000, 5)); h.update('claude', 'session', a.export(t + 2000), t + 2000)
      let release!: () => void
      held.next = new Promise<void>(resolve => { release = resolve })
      const poll = h.flush(t + 2000)
      await vi.waitFor(() => expect(held.next).toBeNull()) // the poll is inside its rename
      let quit = false
      const quitting = flushThroughputHistoryOnQuit().then(() => { quit = true })
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(quit).toBe(false)
      release()
      await Promise.all([poll, quitting])
      expect(await readFile(path, 'utf8')).toContain('"version":1')
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
  it('fails closed on corrupt or oversized persistence and preserves measurements in memory', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'throughput-test-'))
    try {
      const path = join(dir, 'bad'); await writeFile(path, '{bad')
      const h = new ThroughputHistory(path); await h.load(t); expect(h.persistence).toBe('error')
      await writeFile(path, 'x'.repeat(4 * 1024 * 1024 + 1)); await h.load(t); expect(h.persistence).toBe('error')
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
  it('bounds durable session cardinality and prunes expired history', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'throughput-test-'))
    try {
      const path = join(dir, 'history'), h = new ThroughputHistory(path)
      for (let i = 0; i < 150; i++) {
        const a = new ThroughputTracker('claude', 'session')
        ingest(a, usage(1000, 1)); h.update('claude', 's' + i, a.export(t + 2000), t + 2000)
      }
      await h.flush(t + 2000)
      expect(JSON.parse(await readFile(path, 'utf8')).entries).toHaveLength(128)
      expect(h.snapshot('claude', t + 2000).outputTokens).toBe(128)
      const expired = new ThroughputHistory(path); await expired.load(t + RETENTION_MS + 2000)
      expect(expired.snapshot('claude', t + RETENTION_MS + 2000).outputTokens).toBeNull()
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
  it('deduplicates duplicate panes in provider rollup and emits on the existing batch', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'throughput-test-'))
    try {
      const now = Date.now(), path = join(dir, 'native.jsonl')
      const row = { ...usage(1000, 25), timestamp: new Date(now - 1000).toISOString() }
      await writeFile(path, JSON.stringify(row) + '\n')
      const service = new AgentActivityService(async () => path, async () => join(dir, 'history.json'))
      const pane = { sessionId: 'pane1', kind: 'claude' as const, claudeSessionId: 'session', codexSessionId: null, cwd: dir }
      const snapshots = await service.poll([pane, { ...pane, sessionId: 'pane2' }])
      expect(snapshots.get('pane1')?.throughput?.outputTokens).toBe(25)
      expect(snapshots.get('pane2')?.providerThroughput?.outputTokens).toBe(25)
      expect(snapshots.get('pane1')?.throughputPersistence).toBe('ready')
      const again = await service.poll([pane]); expect(again.get('pane1')?.providerThroughput?.outputTokens).toBe(25)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
})
