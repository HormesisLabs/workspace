import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, appendFileSync, symlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
const forbidden = vi.hoisted(() => ({ login: vi.fn(), auth: vi.fn() }))
vi.mock('../codex-login', () => ({ codexLogin: { get: forbidden.login } }))
vi.mock('../codex-auth-email', () => ({ codexAuthEmail: { get: forbidden.auth } }))
import { CodexCapacityReader } from './codex-capacity'
const now = Date.parse('2026-10-26T10:00:00Z'), hour = 3600_000
const roots: string[] = []
afterEach(() => { roots.splice(0).forEach((p) => rmSync(p, { recursive: true, force: true })); expect(forbidden.login).not.toHaveBeenCalled(); expect(forbidden.auth).not.toHaveBeenCalled() })
function event(at: number, used: number, reset = now + 24 * hour, credits: unknown = { has_credits: true, unlimited: false, balance: '4.25' }) {
  return JSON.stringify({ timestamp: new Date(at).toISOString(), type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: 20, window_minutes: 300, resets_at: (now + 4 * hour) / 1000 }, secondary: { used_percent: used, window_minutes: 10080, resets_at: reset / 1000 }, credits } } }) + '\n'
}
function fixture(body: string) {
  const root = mkdtempSync(join(tmpdir(), 'hw-496-')); roots.push(root)
  const day = join(root, '2026/10/26'); mkdirSync(day, { recursive: true })
  const file = join(day, 'rollout-fixture.jsonl'); writeFileSync(file, body)
  return { reader: new CodexCapacityReader(root), file }
}
it('reads fixture rollouts, derives 12 percent/hour and a two-hour wall without auth', async () => {
  const { reader } = fixture(event(now - hour, 64) + event(now, 76))
  expect(await reader.read(now)).toMatchObject({ provider: 'codex', label: 'Codex', weekLeftPercent: 24, fiveHourLeftPercent: 80, credits: { hasCredits: true, unlimited: false, balance: 4.25 }, burn: { pctPerHour60: 12 }, wallAt: now + 2 * hour, gauge: { stale: false, weekResetsAt: now + 24 * hour } })
})
it('incremental reads preserve history; duplicate observations do not multiply burn', async () => {
  const { reader, file } = fixture(event(now - hour, 64) + event(now - hour / 2, 70))
  await reader.read(now - hour / 2)
  appendFileSync(file, event(now, 76) + event(now, 76))
  expect((await reader.read(now)).burn.pctPerHour60).toBe(12)
})
it('suppresses predictions for stale, reset or insufficient samples', async () => {
  for (const body of [event(now, 76), event(now - hour, 64, now) + event(now, 76), event(now - 2 * hour, 64) + event(now - hour, 76)]) {
    const a = await fixture(body).reader.read(now)
    expect(a.burn.pctPerHour60).toBeNull(); expect(a.wallAt).toBeNull()
  }
})
it('does not predict exhaustion after reset or revive limits after a null event', async () => {
  expect((await fixture(event(now - hour, 64, now + hour) + event(now, 76, now + hour)).reader.read(now)).wallAt).toBeNull()
  const { reader } = fixture(event(now - hour, 64) + JSON.stringify({ timestamp: new Date(now).toISOString(), type: 'event_msg', payload: { type: 'token_count', rate_limits: null } }) + '\n')
  expect(await reader.read(now)).toMatchObject({ weekLeftPercent: null, wallAt: null, gauge: { stale: true } })
})
it('missing rollouts remain unknown', async () => {
  expect(await fixture('').reader.read(now)).toMatchObject({ weekLeftPercent: null, fiveHourLeftPercent: null, wallAt: null })
})
it('keeps the newest record across rollouts, discards partial tails and omits unsafe credits', async () => {
  const { reader, file } = fixture(event(now - hour, 64) + event(now, 76, now + 24 * hour, { has_credits: false, balance: 'Infinity' }) + '{"timestamp":')
  writeFileSync(join(file, '..', 'rollout-older.jsonl'), event(now - 30 * 60_000, 70))
  expect(await reader.read(now)).toMatchObject({ weekLeftPercent: 24, burn: { pctPerHour60: 12 }, credits: { hasCredits: false, balance: null } })
})
it('never predicts from future observations or an expired weekly gauge', async () => {
  expect(await fixture(event(now - hour, 64) + event(now + hour, 76)).reader.read(now)).toMatchObject({ wallAt: null, gauge: { stale: true } })
  expect(await fixture(event(now - hour, 64, now) + event(now, 76, now)).reader.read(now)).toMatchObject({ weekLeftPercent: null, wallAt: null, burn: { pctPerHour60: null } })
})

it('does not follow a rollout symlink to a non-rollout file', async () => {
  const { reader, file } = fixture('')
  const other = join(file, '..', 'private.json')
  writeFileSync(other, event(now - hour, 64) + event(now, 76))
  symlinkSync(other, join(file, '..', 'rollout-link.jsonl'))
  expect((await reader.read(now)).weekLeftPercent).toBeNull()
})

it('keeps a window through one-second reset jitter and stale interleaved sessions', async () => {
  const reset = now + 24 * hour
  const { reader, file } = fixture(event(now - hour, 29, reset) + event(now - 30 * 60_000, 35, reset + 1000) + event(now - 60_000, 37, reset))
  writeFileSync(join(file, '..', 'rollout-concurrent.jsonl'), event(now - 20 * 60_000, 34, reset) + event(now, 36, reset + 1000))
  expect(await reader.read(now)).toMatchObject({ burn: { pctPerHour60: 8 }, wallAt: now + 8 * hour, gauge: { stale: false } })
})

it('accepts reset jitter through 60 seconds but rejects a different window', async () => {
  const reset = now + 24 * hour
  expect((await fixture(event(now - hour, 29, reset - 60_000) + event(now, 37, reset)).reader.read(now)).burn.pctPerHour60).toBe(8)
  expect((await fixture(event(now - hour, 29, reset - 61_000) + event(now, 37, reset)).reader.read(now)).burn.pctPerHour60).toBeNull()
  expect(await fixture(event(now - hour, 90) + event(now, 76)).reader.read(now)).toMatchObject({ burn: { pctPerHour60: 0 }, wallAt: null })
})
