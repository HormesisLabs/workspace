import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { ActiveDays, activeDaysSince } from './active-days'
const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach(p => rmSync(p, { recursive: true, force: true })))
const date = (s: string) => new Date(s + 'T12:00:00').getTime()
it('records only explicit usage dates, once each; weekends away add nothing', () => {
 const dir = mkdtempSync(join(tmpdir(), 'hw-466-days-')); dirs.push(dir)
 const file = join(dir, 'days.json'), clock = new ActiveDays(file)
 clock.record(date('2026-10-23')); clock.record(date('2026-10-23'))
 expect(clock.days()).toEqual(['2026-10-23'])
 expect(activeDaysSince(date('2026-10-23'), clock.days(), date('2026-10-25'))).toBe(0)
 clock.record(date('2026-10-26'))
 expect(activeDaysSince(date('2026-10-23'), clock.days(), date('2026-10-26'))).toBe(1)
 expect(new ActiveDays(file).days()).toEqual(['2026-10-23', '2026-10-26'])
 expect(JSON.parse(readFileSync(file, 'utf8')).days).toHaveLength(2)
})
it('keeps at most 64 local dates, sufficient for the 30-active-day maximum', () => {
 const dir = mkdtempSync(join(tmpdir(), 'hw-466-days-')); dirs.push(dir)
 const clock = new ActiveDays(join(dir, 'days.json'))
 for (let n = 0; n < 100; n++) clock.record(new Date(2026, 0, 1 + n, 12).getTime())
 expect(clock.days()).toHaveLength(64)
 expect(activeDaysSince(new Date(2025, 0, 1).getTime(), clock.days(), new Date(2027, 0, 1).getTime())).toBe(64)
})
