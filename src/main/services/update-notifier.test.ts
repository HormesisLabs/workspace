import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { usePlatform } from './platform.testutil'

const signature = vi.hoisted(() => ({ verify: vi.fn() }))
vi.mock('./update-signature', () => ({ verifyMacUpdate: signature.verify }))

const { updater, app, handle, feed } = vi.hoisted(() => ({
  updater: { on: vi.fn(), checkForUpdates: vi.fn(), quitAndInstall: vi.fn(), autoDownload: true, autoInstallOnAppQuit: true },
  app: { isPackaged: true, getVersion: vi.fn(() => '1.0.0-founder.80'), on: vi.fn(), quit: vi.fn() },
  handle: vi.fn(),
  // Which paths "exist": the packed app's feed file is <resourcesPath>/app-update.yml.
  feed: { present: new Set<string>() },
}))
vi.mock('electron', () => ({ app, ipcMain: { handle } }))
// 373: a page that listens for toasts (the updater holds its notices until one does; update-notifier.notice.373).
vi.mock('./toast-listener', () => ({ whenToastListener: (show: () => void) => show() }))
vi.mock('fs', async (orig) => {
  const real = await orig<typeof import('fs')>()
  const api = { ...real, existsSync: (p: string) => feed.present.has(p) }
  return { ...api, default: api }
})
vi.mock('electron-updater', () => ({ autoUpdater: updater, default: { autoUpdater: updater } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }))
vi.mock('./toast', () => ({ pushToast: vi.fn() }))
vi.mock('./tab-store', () => ({ tabStore: { restartAgentPanes: vi.fn() } }))

const RESOURCES = '/nonexistent/update-notifier-test/Hormesis Workspace.app/Contents/Resources'
const realResourcesPath = (process as { resourcesPath?: string }).resourcesPath

usePlatform('darwin') // the updater is macOS-only by design; these tests are about that behaviour
beforeEach(() => {
  vi.stubGlobal('__HW_OFFICIAL_UPDATES__', true)
  vi.resetModules(); vi.clearAllMocks(); vi.stubEnv('HORMESIS_E2E', '0')
  signature.verify.mockResolvedValue(undefined)
  updater.checkForUpdates.mockResolvedValue(undefined)
  ;(process as { resourcesPath?: string }).resourcesPath = RESOURCES
  feed.present = new Set([`${RESOURCES}/app-update.yml`])
})

it('offers a verified download; Later stays put and Restart now enters the guard', async () => {
  vi.useFakeTimers()
  app.getVersion.mockReturnValue('1.0.0')
  const { pushToast } = await import('./toast')
  const { takeUpdateInstallOnQuit } = await import('./restart-resume/teardown-intent')
  const { startUpdateNotifier } = await import('./update-notifier')
  await startUpdateNotifier()
  const downloaded = updater.on.mock.calls.find(c => c[0] === 'update-downloaded')![1]
  downloaded({ version: '1.0.1' })
  await vi.advanceTimersByTimeAsync(0)
  expect(pushToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Update ready — v1.0.1' }))
  handle.mock.calls[0][1](null, { action: 'dismiss' })
  expect(app.quit).not.toHaveBeenCalled()
  handle.mock.calls[0][1](null, { action: 'restart-and-install' })
  expect(app.quit).toHaveBeenCalledOnce()
  expect(updater.quitAndInstall).not.toHaveBeenCalled()
  takeUpdateInstallOnQuit()?.()
  expect(updater.quitAndInstall).toHaveBeenCalledOnce()
})

it('never offers or installs a download that fails signature validation', async () => {
  vi.useFakeTimers()
  signature.verify.mockRejectedValue(new Error('wrong Team ID'))
  app.getVersion.mockReturnValue('1.0.0')
  const { pushToast } = await import('./toast')
  await (await import('./update-notifier')).startUpdateNotifier()
  updater.on.mock.calls.find(c => c[0] === 'update-downloaded')![1]({ version: '1.0.1' })
  await vi.advanceTimersByTimeAsync(0)
  expect(pushToast).not.toHaveBeenCalledWith(expect.objectContaining({ title: 'Update ready — v1.0.1' }))
  handle.mock.calls[0][1](null, { action: 'restart-and-install' })
  expect(app.quit).not.toHaveBeenCalled()
})
afterEach(() => { (process as { resourcesPath?: string }).resourcesPath = realResourcesPath; vi.useRealTimers(); vi.unstubAllEnvs() })

it('checks every four hours without installing on quit or restarting automatically', async () => {
  vi.useFakeTimers()
  app.getVersion.mockReturnValue('1.0.0')
  const { startUpdateNotifier } = await import('./update-notifier')
  await startUpdateNotifier()
  expect(updater.autoInstallOnAppQuit).toBe(false)
  await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
  expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)
  expect(updater.quitAndInstall).not.toHaveBeenCalled()
  handle.mock.calls[0][1](null, { action: 'restart-and-install' })
  expect(app.quit).not.toHaveBeenCalled() // no downloaded/verified update yet
})

it('does not overlap a background download and clears its interval on quit', async () => {
  vi.useFakeTimers()
  app.getVersion.mockReturnValue('1.0.0')
  let finish!: () => void
  updater.checkForUpdates.mockResolvedValue({ downloadPromise: new Promise<void>(resolve => { finish = resolve }) })
  const pending = (await import('./update-notifier')).startUpdateNotifier()
  await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
  expect(updater.checkForUpdates).toHaveBeenCalledOnce()
  finish()
  await pending
  await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
  expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)
  app.on.mock.calls.find(c => c[0] === 'will-quit')![1]()
  await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
  expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)
})

it('keeps founder builds on manual updates while registering toast actions', async () => {
  app.getVersion.mockReturnValue('1.0.0-founder.80')
  const { startUpdateNotifier } = await import('./update-notifier')
  await startUpdateNotifier()
  expect(updater.checkForUpdates).not.toHaveBeenCalled()
  expect(updater.autoDownload).toBe(false)
  expect(updater.autoInstallOnAppQuit).toBe(false)
  expect(handle).toHaveBeenCalled()
  handle.mock.calls[0][1](null, { action: 'restart-and-install' })
  expect(updater.quitAndInstall).not.toHaveBeenCalled()
})

it('continues checking public releases', async () => {
  app.getVersion.mockReturnValue('1.0.0')
  const { startUpdateNotifier } = await import('./update-notifier')
  await startUpdateNotifier()
  expect(updater.checkForUpdates).toHaveBeenCalledOnce()
  expect(updater.autoDownload).toBe(true)
})

it('does not check a plain X.Y.Z build packed without a feed (npm run dist)', async () => {
  // Without app-update.yml, checkForUpdates fails on the missing file and
  // toasts "Update check failed" on every launch of such a build.
  app.getVersion.mockReturnValue('1.0.0')
  feed.present = new Set()
  const { startUpdateNotifier } = await import('./update-notifier')
  await startUpdateNotifier()
  expect(updater.checkForUpdates).not.toHaveBeenCalled()
  expect(updater.autoDownload).toBe(false)
})

it('updateMode: founder.N and E2E are manual whatever the feed; X.Y.Z follows the feed file', async () => {
  const { updateMode } = await import('./update-notifier')
  const mac = { platform: 'darwin' as const }
  expect(updateMode({ version: '1.0.0-founder.223', e2e: false, hasFeed: true, ...mac })).toBe('manual')
  expect(updateMode({ version: '1.0.1', e2e: true, hasFeed: true, ...mac })).toBe('manual')
  expect(updateMode({ version: '1.0.1', e2e: false, hasFeed: true, ...mac })).toBe('auto')
  expect(updateMode({ version: '1.0.1', e2e: false, hasFeed: false, ...mac })).toBe('no-feed')
})

// 549 (#131): the installed Windows 1.0.0 carries app-update.yml and logged "HttpError: 404" on every launch.
it('a Windows build with a feed file does not check: the public feed serves macOS only', async () => {
  const { updateMode } = await import('./update-notifier')
  expect(updateMode({ version: '1.0.1', e2e: false, hasFeed: true, platform: 'win32' })).toBe('no-feed')
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    app.getVersion.mockReturnValue('1.0.1')
    const { startUpdateNotifier } = await import('./update-notifier')
    await startUpdateNotifier()
    expect(updater.checkForUpdates).not.toHaveBeenCalled()
  } finally {
    Object.defineProperty(process, 'platform', platform)
  }
})
