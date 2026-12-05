import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const dir = { path: '' }
vi.mock('./logger', () => ({ getLogger: () => ({ warn: vi.fn(), info: vi.fn() }) }))
vi.mock('electron', () => ({ app: { getPath: () => dir.path }, safeStorage: {} }))
beforeEach(() => { vi.resetModules(); dir.path = mkdtempSync(join(tmpdir(), 'hw-597-settings-')) })
afterEach(() => rmSync(dir.path, { recursive: true, force: true }))
it('defaults to 1 and persists bounded percentages through the actual settings writer', async () => {
  const s = await import('./settings')
  await s.getSettings()
  expect(s.getPerformancePrefsSync().heavyMemoryFloorPercent).toBe(1)
  const seen: number[] = []
  s.onPerformancePrefsChange(p => seen.push(p.heavyMemoryFloorPercent ?? 1))
  for (const [input, expected] of [[25, 25], [0, 1], [80, 40], [15.6, 16]]) {
    await s.setPerformancePrefs({ heavyMemoryFloorPercent: input })
    expect(s.getPerformancePrefsSync().heavyMemoryFloorPercent).toBe(expected)
    expect(JSON.parse(readFileSync(join(dir.path, 'settings.json'), 'utf8')).performance.heavyMemoryFloorPercent).toBe(expected)
  }
  expect(seen).toEqual([25, 1, 40, 16])
})
it.each([null, '20', 'bad'])('malformed disk value %j defaults to 1', async bad => {
  writeFileSync(join(dir.path, 'settings.json'), JSON.stringify({ performance: { heavyMemoryFloorPercent: bad } }))
  const s = await import('./settings')
  await s.getSettings()
  expect(s.getPerformancePrefsSync().heavyMemoryFloorPercent).toBe(1)
})
