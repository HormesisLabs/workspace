import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 191: `performance.liveAgentBudget` was read from a cache filled once at
// startup — the founder edited settings.json and nothing happened until a
// restart. These run against a real file on disk, watched the way the app does.

const dir = { path: '' }
vi.mock('./logger', () => ({ getLogger: () => ({ warn: vi.fn(), info: vi.fn() }) }))
vi.mock('electron', () => ({ app: { getPath: () => dir.path }, safeStorage: {} }))

let tick = 0
/** Write settings.json with an mtime that is certainly new to the poller. */
function writeSettings(raw: string): void {
  const file = join(dir.path, 'settings.json')
  writeFileSync(file, raw)
  const t = new Date(Date.now() + ++tick * 5_000)
  utimesSync(file, t, t)
}

describe('performance prefs apply without a restart', () => {
  let stop: (() => void) | null = null
  beforeEach(() => {
    vi.resetModules()
    dir.path = mkdtempSync(join(tmpdir(), 'hw-191-settings-'))
  })
  afterEach(() => {
    stop?.()
    stop = null
    rmSync(dir.path, { recursive: true, force: true })
  })

  it('548: idle sleep is on at 30 min for an install that never set it; a stored 0 stays off', async () => {
    writeSettings(JSON.stringify({ performance: {} }))
    let settings = await import('./settings')
    await settings.getSettings()
    expect(settings.getPerformancePrefsSync().idleSuspendMinutes).toBe(30)
    vi.resetModules()
    writeSettings(JSON.stringify({ performance: { idleSuspendMinutes: 0 } }))
    settings = await import('./settings')
    await settings.getSettings()
    expect(settings.getPerformancePrefsSync().idleSuspendMinutes).toBe(0)
  })

  it('an edit to settings.json changes the budget and tells the enforcer', async () => {
    writeSettings(JSON.stringify({ performance: { liveAgentBudget: 60 } }))
    const settings = await import('./settings')
    await settings.getSettings()
    expect(settings.getPerformancePrefsSync().liveAgentBudget).toBe(60)
    const seen: number[] = []
    let told!: () => void
    const enforcerTold = new Promise<void>((resolve) => { told = resolve })
    settings.onPerformancePrefsChange((p) => { seen.push(p.liveAgentBudget); told() })
    const watch = settings.watchSettingsFile(20)
    stop = watch
    // 203: an edit made before the watcher's baseline stat used to become the
    // baseline and was never reported, whatever the deadline. Edit once it's ready.
    await watch.ready

    writeSettings(JSON.stringify({ performance: { liveAgentBudget: 40 } }))
    await enforcerTold
    expect(settings.getPerformancePrefsSync().liveAgentBudget).toBe(40)
    expect(seen).toEqual([40])
  }, 10_000)

  it('an edit made while the watcher starts is still applied', async () => {
    writeSettings(JSON.stringify({ performance: { liveAgentBudget: 60 } }))
    const settings = await import('./settings')
    await settings.getSettings()
    const seen: number[] = []
    settings.onPerformancePrefsChange((p) => seen.push(p.liveAgentBudget))
    const watch = settings.watchSettingsFile(20)
    stop = watch
    // Lands before the watcher's first stat can run: the 203 flake, every time.
    writeSettings(JSON.stringify({ performance: { liveAgentBudget: 40 } }))
    await watch.ready
    expect(settings.getPerformancePrefsSync().liveAgentBudget).toBe(40)
    expect(seen).toEqual([40])
  })

  it('a file that does not parse leaves the loaded budget in force and tells no one', async () => {
    writeSettings(JSON.stringify({ performance: { liveAgentBudget: 60 } }))
    const settings = await import('./settings')
    await settings.getSettings()
    const seen: number[] = []
    settings.onPerformancePrefsChange((p) => seen.push(p.liveAgentBudget))
    writeSettings('{ "performance": { "liveAgentBudget": 4')
    await settings.reloadSettingsFromDisk()
    expect(settings.getPerformancePrefsSync().liveAgentBudget).toBe(60)
    expect(seen).toEqual([])
  })

  it('an edit to an unrelated key tells no one', async () => {
    writeSettings(JSON.stringify({ performance: { liveAgentBudget: 60 }, ui: { recentVisibleRows: 5 } }))
    const settings = await import('./settings')
    await settings.getSettings()
    const seen: number[] = []
    settings.onPerformancePrefsChange((p) => seen.push(p.liveAgentBudget))
    writeSettings(JSON.stringify({ performance: { liveAgentBudget: 60 }, ui: { recentVisibleRows: 7 } }))
    await settings.reloadSettingsFromDisk()
    expect(seen).toEqual([])
  })

  it('the Settings UI path tells the enforcer too', async () => {
    writeSettings(JSON.stringify({ performance: { liveAgentBudget: 60 } }))
    const settings = await import('./settings')
    await settings.getSettings()
    const seen: number[] = []
    settings.onPerformancePrefsChange((p) => seen.push(p.liveAgentBudget))
    await settings.setPerformancePrefs({ liveAgentBudget: 12 })
    expect(seen).toEqual([12])
  })
})
