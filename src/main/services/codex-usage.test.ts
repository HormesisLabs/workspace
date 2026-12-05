import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { CodexHomeTail, CodexUsageReader, discoverCodexHomes, parseRateLimitsLine } from './codex-usage'

const NOW = Date.parse('2026-09-24T05:10:00.000Z')
const RESET = Math.floor(Date.parse('2026-09-26T08:28:42Z') / 1000)

/** A token_count line exactly as codex-cli writes it (captured 2026-09-24, trimmed to the fields that matter). */
function record(at: string, rateLimits: unknown): string {
  return JSON.stringify({ timestamp: at, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } }, rate_limits: rateLimits } }) + '\n'
}
const limits = (used: number, secondary: unknown = null) => ({ limit_id: 'codex', limit_name: null, primary: { used_percent: used, window_minutes: 10080, resets_at: RESET }, secondary, credits: { has_credits: false }, plan_type: 'pro', rate_limit_reached_type: null })
const chat = (text: string) => JSON.stringify({ timestamp: '2026-09-24T05:09:00.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }) + '\n'

describe('parseRateLimitsLine', () => {
  it('reads the real shape: % used, window, reset, plan, and the line timestamp as observedAt', () => {
    const p = parseRateLimitsLine(record('2026-09-24T05:06:46.609Z', limits(57)), NOW)
    expect(p?.reading).toEqual({ ok: true, source: 'codex-rollout-undocumented', observedAt: Date.parse('2026-09-24T05:06:46.609Z'), stale: false, planType: 'pro', limitId: 'codex', credits: { hasCredits: false, unlimited: null, balance: null }, windows: [{ windowMinutes: 10080, usedPercent: 57, resetsAt: RESET, expired: false }] })
  })
  it('keeps the 5-hour secondary window when present', () => {
    const p = parseRateLimitsLine(record('2026-09-24T05:06:00Z', limits(40, { used_percent: 91, window_minutes: 300, resets_at: RESET - 3600 })), NOW)
    expect(p?.reading.ok && p.reading.windows.map((w) => [w.windowMinutes, w.usedPercent])).toEqual([[10080, 40], [300, 91]])
  })
  it('an old record is stale, and a record whose windows all reset is stale', () => {
    expect(parseRateLimitsLine(record('2026-09-24T04:59:00Z', limits(57)), NOW)?.reading).toMatchObject({ ok: true, stale: true })
    expect(parseRateLimitsLine(record('2026-09-24T05:09:00Z', limits(57)), RESET * 1000 + 1)?.reading).toMatchObject({ ok: true, stale: true, windows: [{ expired: true }] })
  })
  it('never guesses: null limits, a changed shape, or a missing timestamp are unknown', () => {
    expect(parseRateLimitsLine(record('2026-09-24T05:06:00Z', null), NOW)?.reading).toMatchObject({ ok: false, why: 'no-limits' })
    expect(parseRateLimitsLine(record('2026-09-24T05:06:00Z', { primary: { used: 57, window_minutes: 10080 } }), NOW)?.reading).toMatchObject({ ok: false, why: 'unparsable' })
    expect(parseRateLimitsLine(record('2026-09-24T05:06:00Z', limits(57, { used_percent: 'high', window_minutes: 300 })), NOW)?.reading).toMatchObject({ ok: false, why: 'unparsable' })
    expect(parseRateLimitsLine(record('2026-09-24T05:06:00Z', limits(140)), NOW)?.reading).toMatchObject({ ok: false, why: 'unparsable' })
    expect(parseRateLimitsLine(record('not a date', limits(57)), NOW)?.reading).toMatchObject({ ok: false, why: 'unparsable' })
  })
  it('only a token_count event is a record, whatever else carries a rate_limits key', () => {
    const other = JSON.stringify({ timestamp: '2026-09-24T05:06:00Z', type: 'event_msg', payload: { type: 'rate_limit_notice', rate_limits: limits(99) } })
    expect(parseRateLimitsLine(other, NOW)).toBeNull()
    expect(parseRateLimitsLine(JSON.stringify({ timestamp: '2026-09-24T05:06:00Z', type: 'response_item', payload: { type: 'token_count', rate_limits: limits(99) } }), NOW)).toBeNull()
  })
  it('a message that merely mentions rate_limits is not a record', () => {
    expect(parseRateLimitsLine(chat('"rate_limits":{"primary":{"used_percent":1}}'), NOW)).toBeNull()
  })
})

describe('CodexHomeTail', () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'codex-usage-')) })
  afterEach(() => rmSync(root, { recursive: true, force: true }))
  const rollout = (day: string, name: string, body: string, mtime: number) => {
    const dir = join(root, ...day.split('/')); mkdirSync(dir, { recursive: true })
    const path = join(dir, `rollout-${name}.jsonl`); writeFileSync(path, body); utimesSync(path, mtime / 1000, mtime / 1000); return path
  }
  const used = (r: Awaited<ReturnType<CodexHomeTail['read']>>) => (r.ok ? r.windows[0].usedPercent : r.why)

  it('the newest-WRITTEN rollout wins, even when it lives under an older start day', async () => {
    // More recent-day rollouts than the candidate cap, all written earlier: a folder-order pick never reaches the old day.
    for (let i = 0; i < 6; i++) rollout('2026/09/24', `today-${i}`, record('2026-09-24T05:00:00Z', limits(50)), NOW - 600_000 - i * 1000)
    rollout('2026/09/17', 'week-old-still-running', record('2026-09-24T05:08:00Z', limits(57)), NOW - 60_000)
    expect(used(await new CodexHomeTail(root).read(NOW))).toBe(57)
  })
  it('orders by the record timestamp, not the file mtime', async () => {
    rollout('2026/09/24', 'a', record('2026-09-24T05:08:00Z', limits(57)) + chat('later text, no usage'), NOW - 10_000)
    rollout('2026/09/24', 'b', record('2026-09-24T05:01:00Z', limits(49)), NOW - 60_000)
    expect(used(await new CodexHomeTail(root).read(NOW))).toBe(57)
  })
  it('a chat line after the record, even one quoting rate_limits, does not replace it', async () => {
    rollout('2026/09/24', 'a', record('2026-09-24T05:08:00Z', limits(57)) + chat('see "rate_limits" in the log'), NOW - 10_000)
    expect(used(await new CodexHomeTail(root).read(NOW))).toBe(57)
  })
  it('the newest record decides: an unparsable one is unknown, not a fallback to an older good one', async () => {
    rollout('2026/09/24', 'old', record('2026-09-24T05:00:00Z', limits(50)), NOW - 600_000)
    rollout('2026/09/24', 'new', record('2026-09-24T05:08:00Z', { primary: { pct: 60 } }), NOW - 10_000)
    expect(await new CodexHomeTail(root).read(NOW)).toMatchObject({ ok: false, why: 'unparsable' })
  })
  // Verifier round 192b (tmp/next191/verify/round192b/usage-probe.ts.txt): an unorderable record must not lose to an older good one.
  it('a newer-written rollout whose record has no timestamp is unknown, not the older good reading', async () => {
    rollout('2026/09/24', 'old', record('2026-09-24T05:09:00.000Z', limits(20)), NOW - 60_000)
    rollout('2026/09/24', 'new', record(undefined as unknown as string, limits(20)), NOW)
    expect(await new CodexHomeTail(root).read(NOW)).toMatchObject({ ok: false, why: 'unparsable' })
  })
  it('the same arrangement with a timestamp on the newest record reads it', async () => {
    rollout('2026/09/24', 'old', record('2026-09-24T05:09:00.000Z', limits(20)), NOW - 60_000)
    rollout('2026/09/24', 'new', record(new Date(NOW).toISOString(), limits(35)), NOW)
    expect(await new CodexHomeTail(root).read(NOW)).toMatchObject({ ok: true, observedAt: NOW, stale: false, windows: [{ usedPercent: 35 }] })
  })
  it('an unorderable record written BEFORE the good one (older file mtime) does not hide it', async () => {
    rollout('2026/09/24', 'older-bad', record(undefined as unknown as string, limits(20)), NOW - 600_000)
    rollout('2026/09/24', 'newer-good', record('2026-09-24T05:09:00.000Z', limits(35)), NOW - 30_000)
    expect(used(await new CodexHomeTail(root).read(NOW))).toBe(35)
  })
  it('an unorderable record whose file was written at the same instant as the good record wins the tie (unknown)', async () => {
    const t = Date.parse('2026-09-24T05:09:00.000Z')
    // Listed good-first (same mtime, name order), so the tie rule itself — not listing order — must decide.
    rollout('2026/09/24', 'a-good', record('2026-09-24T05:09:00.000Z', limits(20)), t)
    rollout('2026/09/24', 'b-bad', record(undefined as unknown as string, limits(20)), t)
    expect(await new CodexHomeTail(root).read(NOW)).toMatchObject({ ok: false, why: 'unparsable' })
  })
  it('a same-size rewrite (new mtime) invalidates the cached reading', async () => {
    const path = rollout('2026/09/24', 'a', record('2026-09-24T05:09:00.000Z', limits(20)), NOW - 1000)
    const tail = new CodexHomeTail(root)
    expect(used(await tail.read(NOW))).toBe(20)
    writeFileSync(path, record('2026-09-24T05:09:00.000Z', limits(80))); utimesSync(path, NOW / 1000, NOW / 1000)
    expect(used(await tail.read(NOW + 1000))).toBe(80)
  })
  it('a replaced file (new inode) is re-read from scratch even when it is larger', async () => {
    const path = rollout('2026/09/24', 'a', record('2026-09-24T05:09:00.000Z', limits(20)), NOW - 1000)
    const tail = new CodexHomeTail(root)
    expect(used(await tail.read(NOW))).toBe(20)
    const tmp = path + '.tmp'
    writeFileSync(tmp, record('2026-09-24T05:09:30.000Z', limits(80)) + chat('a longer tail that makes the new file bigger than the old'))
    rmSync(path); renameSync(tmp, path)
    expect(used(await tail.read(NOW + 1000))).toBe(80)
  })
  it('no record anywhere is no-reading', async () => {
    rollout('2026/09/24', 'a', chat('hello'), NOW)
    expect(await new CodexHomeTail(root).read(NOW)).toEqual({ ok: false, why: 'no-reading', observedAt: null })
  })
  it('reads only appended bytes, nothing when unchanged, and waits for a line to be complete', async () => {
    const pad = chat('x'.repeat(300_000)) // a big session so a full re-read would show
    const path = rollout('2026/09/24', 'a', pad + record('2026-09-24T05:00:00Z', limits(50)), NOW - 1000)
    const tail = new CodexHomeTail(root)
    expect(used(await tail.read(NOW))).toBe(50)
    const first = tail.stats.bytesRead
    await tail.read(NOW + 1000)
    expect(tail.stats.bytesRead).toBe(first)
    const next = record('2026-09-24T05:09:00Z', limits(58))
    // Codex mid-write: a complete line, then the first bytes of the next record.
    const between = chat('ok')
    appendFileSync(path, between + next.slice(0, 40))
    expect(used(await tail.read(NOW + 2000))).toBe(50)
    appendFileSync(path, next.slice(40))
    expect(used(await tail.read(NOW + 3000))).toBe(58)
    expect(tail.stats.bytesRead - first).toBeLessThanOrEqual(between.length + 40 + next.length)
    expect(tail.stats.listings).toBe(1)
  })
})

describe('discoverCodexHomes + reader', () => {
  let home: string
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'codex-home-')) })
  afterEach(() => rmSync(home, { recursive: true, force: true }))

  it('one reading per Codex home with sessions; empty or symlinked duplicates are not homes', async () => {
    mkdirSync(join(home, '.codex/sessions'), { recursive: true })
    mkdirSync(join(home, '.codex-work/sessions/2026/09/24'), { recursive: true })
    writeFileSync(join(home, '.codex-work/sessions/2026/09/24/rollout-x.jsonl'), record('2026-09-24T05:08:00Z', limits(12)))
    mkdirSync(join(home, '.codex-empty'))
    symlinkSync(join(home, '.codex'), join(home, '.codex_alias'))
    expect((await discoverCodexHomes({ home, env: {} })).map((h) => h.label)).toEqual(['codex', 'codex-work'])
    const snap = await new CodexUsageReader({ home, env: {} }).read(NOW)
    expect(snap.homes.map((h) => [h.label, h.dir, h.reading.ok ? h.reading.windows[0].usedPercent : h.reading.why])).toEqual([['codex', '~/.codex', 'no-reading'], ['codex-work', '~/.codex-work', 12]])
  })
  it('264: the home the panes run on ($CODEX_HOME, else ~/.codex, symlinks resolved) is the one that counts the Codex agents', async () => {
    mkdirSync(join(home, '.codex/sessions'), { recursive: true })
    mkdirSync(join(home, '.codex-work/sessions'), { recursive: true })
    const here = async (env: NodeJS.ProcessEnv) => (await new CodexUsageReader({ home, env }).read(NOW)).homes.map((h) => [h.label, h.agentsHere])
    expect(await here({})).toEqual([['codex', true], ['codex-work', false]])
    expect(await here({ CODEX_HOME: join(home, '.codex-work') })).toEqual([['CODEX_HOME', true], ['codex', false]])
    symlinkSync(join(home, '.codex-work'), join(home, 'work-link'))
    expect(await here({ CODEX_HOME: join(home, 'work-link') })).toEqual([['CODEX_HOME', true], ['codex', false]])
  })
  it('no Codex home → no homes (the chip hides)', async () => {
    expect((await new CodexUsageReader({ home, env: {} }).read(NOW)).homes).toEqual([])
  })
  it('concurrent callers share one pass', async () => {
    mkdirSync(join(home, '.codex/sessions'), { recursive: true })
    const reader = new CodexUsageReader({ home, env: {} })
    const [a, b] = [reader.read(NOW), reader.read(NOW)]
    expect(a).toBe(b)
    await a
  })
})
