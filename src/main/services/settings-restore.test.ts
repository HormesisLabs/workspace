import { expect, it, vi } from 'vitest'
const disk = vi.hoisted(() => ({ data: JSON.stringify({ general: {} }) }))
vi.mock('./logger', () => ({ getLogger: () => ({ warn: vi.fn() }) }))
vi.mock('electron', () => ({ app: { getPath: () => '/virtual' }, safeStorage: {} }))
vi.mock('fs', () => { const api = { existsSync: () => true }; return { ...api, default: api } })
vi.mock('fs/promises', () => { const api = { readFile: async () => disk.data, writeFile: async (_: string, data: string) => { disk.data = data }, mkdir: vi.fn() }; return { ...api, default: api } })

/** Restart-resume (D38, D44): auto-continue on by default since 154 (user-set-aware migration), scheduled-run resume opt-out. */
it('defaults: auto-continue on, scheduled graph resume on; values set in Settings persist; garbage falls back', async () => {
  const settings = await import('./settings')
  await settings.warmSettingsCache()
  expect(settings.getRestorePrefsSync()).toEqual({ autoContinueInterrupted: true, autoResumeScheduledGraphNodes: true, keepAwakeOnPower: true })
  expect(await settings.setRestorePrefs({ autoContinueInterrupted: false, autoResumeScheduledGraphNodes: false })).toEqual({ autoContinueInterrupted: false, autoResumeScheduledGraphNodes: false, keepAwakeOnPower: true })
  expect(JSON.parse(disk.data).restore).toMatchObject({ autoContinueInterrupted: false, autoContinueInterruptedSetBy: 'user' })
  vi.resetModules()
  const reloaded = await import('./settings')
  expect((await reloaded.getSettings()).restore).toEqual({ autoContinueInterrupted: false, autoResumeScheduledGraphNodes: false, keepAwakeOnPower: true })
  // A hand-edited file with a non-boolean is read as the default, and the
  // setter ignores anything but booleans.
  disk.data = JSON.stringify({ restore: { autoContinueInterrupted: 'yes', autoResumeScheduledGraphNodes: 0, autoContinueInterruptedSetBy: 'user' } })
  vi.resetModules()
  const garbage = await import('./settings')
  await garbage.warmSettingsCache()
  expect(garbage.getRestorePrefsSync()).toEqual({ autoContinueInterrupted: true, autoResumeScheduledGraphNodes: true, keepAwakeOnPower: true })
  await garbage.setRestorePrefs({ autoContinueInterrupted: 'false' as unknown as boolean })
  expect(garbage.getRestorePrefsSync().autoContinueInterrupted).toBe(true)
})

it('428: keep-awake is on by default, off sticks across reloads, a non-boolean reads as on', async () => {
  disk.data = JSON.stringify({ general: {} })
  vi.resetModules()
  const settings = await import('./settings')
  await settings.warmSettingsCache()
  expect(settings.getRestorePrefsSync().keepAwakeOnPower).toBe(true)
  expect((await settings.setRestorePrefs({ keepAwakeOnPower: false })).keepAwakeOnPower).toBe(false)
  expect(JSON.parse(disk.data).restore).toMatchObject({ keepAwakeOnPower: false })
  // The other two are not touched by it (auto-continue keeps its "set by the user" rule).
  expect(JSON.parse(disk.data).restore.autoContinueInterruptedSetBy).toBeUndefined()
  vi.resetModules()
  const reloaded = await import('./settings')
  await reloaded.warmSettingsCache()
  expect(reloaded.getRestorePrefsSync()).toEqual({ autoContinueInterrupted: true, autoResumeScheduledGraphNodes: true, keepAwakeOnPower: false })
  disk.data = JSON.stringify({ restore: { keepAwakeOnPower: 'no' } })
  vi.resetModules()
  const garbage = await import('./settings')
  await garbage.warmSettingsCache()
  expect(garbage.getRestorePrefsSync().keepAwakeOnPower).toBe(true)
})

it('154 migration table: a stored value counts only when the Settings toggle wrote it', async () => {
  const { readAutoContinue } = await import('./settings')
  const table: Array<[unknown, boolean]> = [
    [undefined, true], // fresh install
    [{}, true], // restore block without the key
    [{ autoContinueInterrupted: false }, true], // pre-154 file: off was the unwritten default, or a stray write — flipped
    [{ autoContinueInterrupted: true }, true], // opted in before 154
    [{ autoContinueInterrupted: false, autoContinueInterruptedSetBy: 'user' }, false], // turned off in Settings: respected
    [{ autoContinueInterrupted: true, autoContinueInterruptedSetBy: 'user' }, true],
    [{ autoContinueInterruptedSetBy: 'user' }, true], // stamp without a value
    [{ autoContinueInterrupted: false, autoContinueInterruptedSetBy: 'migration' }, true], // anything but 'user'
  ]
  for (const [restore, want] of table) expect(readAutoContinue(restore as never), JSON.stringify(restore)).toBe(want)
})

it('a pre-154 settings file with auto-continue off reads on; turning it off in Settings sticks across reloads', async () => {
  disk.data = JSON.stringify({ restore: { autoContinueInterrupted: false } })
  vi.resetModules()
  const old = await import('./settings')
  await old.warmSettingsCache()
  expect(old.getRestorePrefsSync().autoContinueInterrupted).toBe(true)
  await old.setRestorePrefs({ autoContinueInterrupted: false })
  vi.resetModules()
  const after = await import('./settings')
  await after.warmSettingsCache()
  expect(after.getRestorePrefsSync().autoContinueInterrupted).toBe(false)
})
