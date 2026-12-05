import { expect, it, vi } from 'vitest'
const disk = vi.hoisted(() => ({ data: JSON.stringify({ general: {} }) }))
vi.mock('./logger', () => ({ getLogger: () => ({ warn: vi.fn() }) }))
vi.mock('electron', () => ({ app: { getPath: () => '/virtual' }, safeStorage: {} }))
vi.mock('fs', () => { const api = { existsSync: () => true }; return { ...api, default: api } })
vi.mock('fs/promises', () => { const api = { readFile: async () => disk.data, writeFile: async (_: string, data: string) => { disk.data = data }, mkdir: vi.fn() }; return { ...api, default: api } })

/** 319 (founder pick 4 Oct): both thresholds are settings — sleep after 45 min idle, Archived after 24 h asleep. 674 (PM
 *  ruling 2, 20 Nov): Archived after 7 days asleep; a day to a week asleep is the project's "+N asleep" place. */
it('defaults 45 min / 7 days (674); values set in Settings persist and are reported by getSettings; garbage and extremes clamp', async () => {
  const settings = await import('./settings')
  await settings.warmSettingsCache()
  expect(settings.getArchivePrefsSync()).toEqual({ autoArchive: true, archiveIdleMinutes: 45, archiveTierHours: 168 })
  expect(await settings.setArchivePrefs({ archiveIdleMinutes: 90, archiveTierHours: 48 })).toMatchObject({ archiveIdleMinutes: 90, archiveTierHours: 48 })
  expect(JSON.parse(disk.data).performance).toMatchObject({ archiveIdleMinutes: 90, archiveTierHours: 48 })
  vi.resetModules()
  const reloaded = await import('./settings')
  expect((await reloaded.getSettings()).archive).toEqual({ autoArchive: true, archiveIdleMinutes: 90, archiveTierHours: 48 })
  expect(reloaded.clampArchiveTierHours('x')).toBe(168)
  expect(reloaded.clampArchiveTierHours(0)).toBe(1)
  expect(reloaded.clampArchiveTierHours(10_000)).toBe(720)
  expect(reloaded.clampArchiveTierHours(2.4)).toBe(2)
  // Setting one leaves the other alone.
  await reloaded.setArchivePrefs({ archiveTierHours: 6 })
  expect(reloaded.getArchivePrefsSync()).toMatchObject({ archiveIdleMinutes: 90, archiveTierHours: 6 })
})

async function reloadArchive(value?: Record<string, unknown>) {
  disk.data = JSON.stringify({ general: {}, ...(value ? { transcriptArchive: value } : {}) })
  vi.resetModules()
  const settings = await import('./settings')
  await settings.warmSettingsCache()
  return settings
}

it('466 s3: legacy settings stay off with seven active days', async () => {
  for (const saved of [{ enabled: true, afterHours: 48, maximumAfterDays: 14 }, { enabled: true, afterActiveDays: 2 }]) {
    const settings = await reloadArchive(saved)
    expect(settings.getTranscriptArchivePolicy()).toMatchObject({ enabled: false, afterActiveDays: 7, usageClock: 1 })
    await settings.setTranscriptArchivePolicy({ afterActiveDays: 3 })
    expect(JSON.parse(disk.data).transcriptArchive).toMatchObject({ enabled: false, afterActiveDays: 3, usageClock: 1 })
  }
})
it('466 s3: explicit enable and active-day choices persist across reload', async () => {
  let settings = await reloadArchive({ enabled: true, afterHours: 48, maximumAfterDays: 14 })
  for (const afterActiveDays of [2, 3, 7, 14, 30]) {
    await settings.setTranscriptArchivePolicy({ enabled: true, afterActiveDays })
    const saved = JSON.parse(disk.data).transcriptArchive
    settings = await reloadArchive(saved)
    expect(settings.getTranscriptArchivePolicy()).toMatchObject({ enabled: true, afterActiveDays, usageClock: 1, afterHours: 48, maximumAfterDays: 14 })
  }
  await settings.setTranscriptArchivePolicy({ enabled: false })
  expect(JSON.parse(disk.data).transcriptArchive.enabled).toBe(false)
})
it('466 s3: invalid ages sanitize to seven and only boolean true opts in; legacy engine bounds survive', async () => {
  const settings = await reloadArchive({ enabled: true, usageClock: 1, afterActiveDays: 14 })
  for (const afterActiveDays of [0, 1, 4, 2.5, 365, NaN, '3']) {
    await settings.setTranscriptArchivePolicy({ afterActiveDays } as never)
    expect(settings.getTranscriptArchivePolicy().afterActiveDays).toBe(7)
  }
  for (const enabled of [undefined, 'true', 1, false]) {
    const s = await reloadArchive({ enabled, usageClock: 1 })
    expect(s.getTranscriptArchivePolicy().enabled).toBe(false)
  }
  await settings.setTranscriptArchivePolicy({ afterHours: 0, maximumAfterDays: 14 })
  expect(settings.getTranscriptArchivePolicy()).toMatchObject({ afterHours: 1, maximumAfterDays: 14 })
})

it('534: founder-approved default is on at seven active days, while explicit off survives reload', async () => {
  let settings = await reloadArchive()
  expect(settings.getTranscriptArchivePolicy()).toMatchObject({ enabled: true, afterActiveDays: 7, usageClock: 1 })
  await settings.setTranscriptArchivePolicy({ enabled: false })
  settings = await reloadArchive(JSON.parse(disk.data).transcriptArchive)
  expect(settings.getTranscriptArchivePolicy().enabled).toBe(false)
  settings = await reloadArchive({ enabled: false })
  expect(settings.getTranscriptArchivePolicy().enabled).toBe(false)
})
