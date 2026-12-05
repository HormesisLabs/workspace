import { describe, it, expect, vi, afterAll } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { Request, Response } from 'express'
import { ClaudePlanUsageStore, createClaudePlanUsageHandler, parseReadingBody, STALE_AFTER_MS, RETAIN_MS, MAX_SESSIONS } from './claude-plan-usage'

const DIR = mkdtempSync(join(tmpdir(), 'hw-plan-usage-'))
afterAll(() => rmSync(DIR, { recursive: true, force: true }))
let n = 0
const file = () => join(DIR, `cache-${n++}.json`)

const NOW = 1_800_000_000_000
const RESET_5H = Math.floor(NOW / 1000) + 3600
const RESET_7D = Math.floor(NOW / 1000) + 5 * 86400
const body = (sessionId: string, observedAt: number, five: number | null, seven: number | null = null) => ({
  sessionId, observedAt,
  windows: {
    ...(five === null ? {} : { fiveHour: { usedPercentage: five, resetsAt: RESET_5H } }),
    ...(seven === null ? {} : { sevenDay: { usedPercentage: seven, resetsAt: RESET_7D } }),
  },
})

describe('claude plan usage store', () => {
  it('254-r2 C2: disk cache rejects a non-hash accountKey independently of the POST parser', async () => {
    const path = file()
    const store = new ClaudePlanUsageStore({ filePath: () => path })
    await store.load(NOW)
    store.record({ ...body('cached-session', NOW, 25), accountKey: 'a'.repeat(64) }, NOW)
    await store.flush()
    const valid = JSON.parse(readFileSync(path, 'utf8'))
    const healthy = new ClaudePlanUsageStore({ filePath: () => path })
    await healthy.load(NOW)
    expect(healthy.quota('cached-session', NOW)).toMatchObject({ accountKey: 'a'.repeat(64) })
    // Tamper on disk, bypassing record()/parseReadingBody entirely.
    valid.entries[0][1].accountKey = 'not-a-hash'
    writeFileSync(path, JSON.stringify(valid))
    const corrupt = new ClaudePlanUsageStore({ filePath: () => path })
    await corrupt.load(NOW)
    expect(corrupt.quota('cached-session', NOW)).toBeNull()
    expect(corrupt.persistence).toBe('error')
  })
  it('254: preserves reporting-account provenance through a move, late delivery and disk reload', async () => {
    const path = file()
    const store = new ClaudePlanUsageStore({ filePath: () => path })
    await store.load(NOW)
    const old = 'a'.repeat(64), next = 'b'.repeat(64)
    expect(store.record({ ...body('same-conversation', NOW - 1000, 91), accountKey: old }, NOW)).toBe('stored')
    expect(store.record({ ...body('same-conversation', NOW, 12), accountKey: next }, NOW)).toBe('stored')
    expect(store.record({ ...body('same-conversation', NOW - 500, 92), accountKey: old }, NOW)).toBe('older')
    expect(store.quota('same-conversation', NOW)).toMatchObject({ accountKey: next, windows: [expect.objectContaining({ usedPercent: 12 })] })
    await store.flush()
    const restored = new ClaudePlanUsageStore({ filePath: () => path })
    await restored.load(NOW)
    expect(restored.quota('same-conversation', NOW)).toMatchObject({ accountKey: next })
    expect(store.record({ ...body('s', NOW, 1), accountKey: '/not/a/hash' }, NOW)).toBe('invalid')
  })

  it('keeps the newest reading per session and never mixes sessions', () => {
    const store = new ClaudePlanUsageStore()
    expect(store.record(body('a', NOW - 2000, 10, 40), NOW)).toBe('stored')
    expect(store.record(body('b', NOW - 1000, 90), NOW)).toBe('stored')
    expect(store.record(body('a', NOW - 500, 12), NOW)).toBe('stored')
    // A late, older reading for `a` does not win.
    expect(store.record(body('a', NOW - 3000, 99, 99), NOW)).toBe('older')
    const a = store.quota('a', NOW)!
    expect(a).toMatchObject({ source: 'claude-statusline', sessionId: 'a', observedAt: NOW - 500, stale: false })
    // Newest REPLACES: the seven-day window a stopped reporting is gone, not merged in.
    expect(a.windows).toEqual([{ kind: 'five_hour', windowMinutes: 300, usedPercent: 12, resetsAt: RESET_5H, expired: false }])
    expect(store.quota('b', NOW)!.windows[0].usedPercent).toBe(90)
    expect(store.quota('c', NOW)).toBeNull()
  })

  it('stale after 10 minutes; a window past its reset is expired and marks the reading stale', () => {
    const store = new ClaudePlanUsageStore()
    store.record(body('a', NOW, 50, 20), NOW)
    expect(store.quota('a', NOW + STALE_AFTER_MS)!.stale).toBe(false)
    expect(store.quota('a', NOW + STALE_AFTER_MS + 1)!.stale).toBe(true)
    const afterReset = store.quota('a', RESET_5H * 1000)!
    expect(afterReset.stale).toBe(true)
    expect(afterReset.windows.map(w => [w.kind, w.expired])).toEqual([['five_hour', true], ['seven_day', false]])
    expect(store.quota('a', NOW + RETAIN_MS + 1)).toBeNull()
  })

  it('rejects anything but the numeric allowlist', () => {
    const ok = body('a', NOW, 1)
    expect(parseReadingBody(ok, NOW)).not.toBeNull()
    for (const bad of [
      { ...ok, cwd: '/secret' },
      { ...ok, windows: { ...ok.windows, spendLimit: { usedPercentage: 1, resetsAt: 1 } } },
      { ...ok, windows: { fiveHour: { usedPercentage: 1, resetsAt: 1, prompt: 'x' } } },
      { ...ok, windows: { fiveHour: { usedPercentage: 101, resetsAt: 1 } } },
      { ...ok, windows: { fiveHour: { usedPercentage: '5', resetsAt: 1 } } },
      { ...ok, windows: { fiveHour: { usedPercentage: 5, resetsAt: 1.5 } } },
      { ...ok, windows: {} },
      { ...ok, sessionId: '' },
      { ...ok, sessionId: 'x'.repeat(513) },
      { ...ok, observedAt: NOW + 61_000 },
      { ...ok, observedAt: NOW - RETAIN_MS - 1 },
      { ...ok, observedAt: 1.5 },
      null, [], 'text',
    ]) expect(parseReadingBody(bad, NOW)).toBeNull()
    // Small forward clock skew is clamped, not trusted.
    expect(parseReadingBody({ ...ok, observedAt: NOW + 30_000 }, NOW)!.reading.observedAt).toBe(NOW)
    expect(parseReadingBody({ ...ok, windows: { fiveHour: { usedPercentage: 5, resetsAt: null } } }, NOW)!.reading.windows[0].resetsAt).toBeNull()
  })

  it('bounds the number of sessions', () => {
    const store = new ClaudePlanUsageStore()
    for (let i = 0; i < MAX_SESSIONS + 5; i++) store.record(body(`s${i}`, NOW - 10_000 + i, i % 100), NOW)
    expect(store.quota('s0', NOW)).toBeNull()
    expect(store.quota(`s${MAX_SESSIONS + 4}`, NOW)).not.toBeNull()
  })

  it('persists hashed, numbers-only; restores; a newer live reading beats the cache', async () => {
    const path = file()
    const first = new ClaudePlanUsageStore({ filePath: () => path, flushDelayMs: 60_000 })
    await first.load(NOW)
    first.record(body('session-secret-id', NOW - 5000, 33, 44), NOW)
    first.record(body('other', NOW - 5000, 70), NOW)
    await first.flush()
    const raw = readFileSync(path, 'utf8')
    expect(raw).not.toContain('session-secret-id')
    expect((statSync(path).mode & 0o777).toString(8)).toBe('600')

    const second = new ClaudePlanUsageStore({ filePath: () => path })
    // A live reading lands before the async load completes.
    second.record(body('other', NOW - 100, 71), NOW)
    await second.load(NOW)
    expect(second.quota('session-secret-id', NOW)!.windows.map(w => w.usedPercent)).toEqual([33, 44])
    expect(second.quota('other', NOW)!.windows[0].usedPercent).toBe(71)
  })

  it('a corrupt or oversized cache starts empty instead of failing', async () => {
    const path = file()
    writeFileSync(path, '{"version":1,"entries":[["nothex",{}]]}')
    const store = new ClaudePlanUsageStore({ filePath: () => path })
    await store.load(NOW)
    expect(store.persistence).toBe('error')
    expect(store.record(body('a', NOW, 5), NOW)).toBe('stored')
    const future = file()
    writeFileSync(future, JSON.stringify({ version: 1, entries: [['a'.repeat(64), { observedAt: NOW + 3_600_000, windows: [{ kind: 'five_hour', usedPercent: 1, resetsAt: null }] }]] }))
    const skewed = new ClaudePlanUsageStore({ filePath: () => future })
    await skewed.load(NOW)
    expect(skewed.persistence).toBe('error')
  })

  it('debounces the durable write after a change', async () => {
    vi.useFakeTimers()
    try {
      const path = file()
      const store = new ClaudePlanUsageStore({ filePath: () => path, flushDelayMs: 5000 })
      await store.load(NOW)
      store.record(body('a', NOW, 5), NOW)
      store.record(body('a', NOW + 1, 6), NOW + 1)
      expect(existsSync(path)).toBe(false)
      await vi.advanceTimersByTimeAsync(5000)
      await store.flush()
      expect(JSON.parse(readFileSync(path, 'utf8')).entries).toHaveLength(1)
    } finally { vi.useRealTimers() }
  })

  it('clear() forgets memory and deletes the cache (opt-out)', async () => {
    const path = file()
    const store = new ClaudePlanUsageStore({ filePath: () => path })
    store.record(body('a', Date.now(), 5))
    await store.flush()
    expect(existsSync(path)).toBe(true)
    await store.clear()
    expect(store.quota('a')).toBeNull()
    expect(existsSync(path)).toBe(false)
  })
})

describe('POST /api/claude-plan-usage handler', () => {
  function invoke(handler: ReturnType<typeof createClaudePlanUsageHandler>, reqBody: unknown) {
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() }
    handler({ body: reqBody } as Request, res as unknown as Response)
    return res
  }

  it('stores only while the opt-in setting is on', () => {
    const store = new ClaudePlanUsageStore()
    let enabled = false
    const handler = createClaudePlanUsageHandler(store, () => enabled)
    const now = Date.now()
    expect(invoke(handler, body('a', now, 5)).status).toHaveBeenCalledWith(409)
    expect(store.quota('a')).toBeNull()
    enabled = true
    expect(invoke(handler, body('a', now, 5)).json).toHaveBeenCalledWith({ ok: true, stored: true })
    expect(invoke(handler, body('a', now - 1000, 6)).json).toHaveBeenCalledWith({ ok: true, stored: false })
    expect(invoke(handler, { ...body('a', now, 5), cwd: '/x' }).status).toHaveBeenCalledWith(400)
    expect(store.quota('a')!.windows[0].usedPercent).toBe(5)
  })
})
