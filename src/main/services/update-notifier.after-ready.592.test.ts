import type http from 'node:http'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { usePlatform } from './platform.testutil'
import { EngineUpdater, FEED_YML, UPDATE_BYTES, startFeed, type FeedAnswer } from './update-engine.testutil'

/**
 * 592 (lane 590, Fix 2): once an update was downloaded and verified, `check()` returned early until relaunch, so a
 * running copy stopped asking the feed. Copies that stay open went silent on the public counter the day a release
 * shipped. Now the four-hourly check keeps going after an update is ready:
 *   - each check is one GET of latest-mac.yml with the app's User-Agent;
 *   - whatever version the feed names, nothing is downloaded or verified again and no notice is shown: the verified
 *     update stays the one offered (r2: a newer one is fetched after the restart, so the native updater is never
 *     handed a second candidate; the hand-off itself is proven in update-notifier.handoff.592.test.ts).
 *
 * electron-updater's REAL check and download run against a local feed (update-engine.testutil.ts).
 */
const signature = vi.hoisted(() => ({ verify: vi.fn() }))
vi.mock('./update-signature', () => ({ verifyMacUpdate: signature.verify }))
const { app, handle, toasts, lines, engine } = vi.hoisted(() => ({
  app: { isPackaged: true, getVersion: vi.fn(() => '1.0.0'), getPath: vi.fn(() => '/nonexistent/592/userData'), on: vi.fn(), quit: vi.fn() },
  handle: vi.fn(),
  toasts: [] as Array<Record<string, unknown>>,
  lines: [] as Array<{ level: string; text: string }>,
  engine: { current: null as unknown },
}))
vi.mock('electron', () => ({ app, ipcMain: { handle } }))
vi.mock('./toast-listener', () => ({ whenToastListener: (show: () => void) => show() }))
vi.mock('fs', async (orig) => {
  const real = await orig<typeof import('fs')>()
  const api = { ...real, existsSync: (p: string) => p.endsWith('app-update.yml') || real.existsSync(p) }
  return { ...api, default: api }
})
vi.mock('electron-updater', () => ({ get autoUpdater() { return engine.current }, default: { get autoUpdater() { return engine.current } } }))
vi.mock('./update-counting', () => ({ claimFirstUpdateCheck: () => false }))
vi.mock('./logger', () => {
  const at = (level: string) => (...a: unknown[]) => { lines.push({ level, text: a.map((x) => String(x)).join(' ') }) }
  return { getLogger: () => ({ debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') }) }
})
vi.mock('./toast', () => ({ pushToast: vi.fn((p: Record<string, unknown>) => { toasts.push(p) }) }))
vi.mock('./tab-store', () => ({ tabStore: { restartAgentPanes: vi.fn() } }))

const FOUR_HOURS = 4 * 60 * 60 * 1000
const yml = (version: string): FeedAnswer => ({ status: 200, body: FEED_YML(version), type: 'text/yaml' })
let closers: Array<() => Promise<void> | void> = []

usePlatform('darwin') // the updater is macOS-only by design; these tests are about that behaviour
beforeEach(() => {
  vi.stubGlobal('__HW_OFFICIAL_UPDATES__', true) // 564a: source builds compile official updates off
  vi.resetModules(); vi.clearAllMocks(); toasts.length = 0; lines.length = 0; closers = []
  vi.stubEnv('HORMESIS_E2E', '0')
  // mockReset, not only clearAllMocks: a once-rejection left by a failed attempt must not reach a retry.
  signature.verify.mockReset().mockResolvedValue(undefined)
  ;(process as { resourcesPath?: string }).resourcesPath = '/nonexistent/592/Resources'
  // Only the four-hour interval is faked; sockets and the library's own timers are real.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
})
afterEach(async () => {
  for (const [ev, stop] of app.on.mock.calls) if (ev === 'will-quit') (stop as () => void)()
  vi.useRealTimers(); vi.unstubAllEnvs()
  for (const close of closers) await close()
})

/** A feed whose version can move, counting what each request asked for and with which headers. */
async function movingFeed(first: string) {
  const state = { version: first, ymlHeaders: [] as http.IncomingHttpHeaders[], files: [] as string[], file: { status: 200, body: UPDATE_BYTES, type: 'application/zip' } as FeedAnswer }
  const f = await startFeed({
    yml: (req) => { state.ymlHeaders.push(req.headers); return yml(state.version) },
    file: (req) => { state.files.push(req.url ?? ''); return state.file },
  })
  closers.push(f.close)
  return { url: f.url, state }
}

async function launched(feedUrl: string) {
  const updater = new EngineUpdater(feedUrl)
  const checks = vi.spyOn(updater, 'checkForUpdates')
  const downloads = vi.spyOn(updater, 'downloadUpdate')
  engine.current = updater
  closers.push(() => updater.dispose())
  await (await import('./update-notifier')).startUpdateNotifier()
  return { updater, checks, downloads }
}

const cards = () => toasts.filter((t) => !t.updateOnly).map((t) => t.title)
const settle = () => new Promise<void>((done) => setTimeout(done, 50))
const restartNow = () => handle.mock.calls[0]![1](null, { toastId: 't', action: 'restart-and-install' })

/** Launch on 1.0.0 with 1.0.1 on the feed: downloaded, verified and offered, as before 592. */
async function readyOn101() {
  const feed = await movingFeed('1.0.1')
  const run = await launched(feed.url)
  await vi.waitFor(() => expect(cards()).toEqual(['Update available — v1.0.1', 'Update ready — v1.0.1']))
  expect(feed.state.files).toHaveLength(1)
  expect(signature.verify).toHaveBeenCalledTimes(1)
  return { feed, ...run }
}

/** The next four-hourly tick. */
async function tick(checks: ReturnType<typeof vi.spyOn>) {
  const before = checks.mock.calls.length
  await vi.advanceTimersByTimeAsync(FOUR_HOURS)
  expect(checks.mock.calls.length, 'the four-hourly check ran').toBe(before + 1)
  await (checks.mock.results.at(-1)!.value as Promise<unknown>).catch(() => undefined)
  await settle()
}

it('keeps asking the feed every four hours once an update is ready, with the app\'s User-Agent', async () => {
  const { feed, checks, downloads } = await readyOn101()
  await tick(checks)
  await tick(checks)
  expect(feed.state.ymlHeaders).toHaveLength(3)
  for (const h of feed.state.ymlHeaders) expect(h['user-agent']).toBe('Hormesis Workspace/1.0.0')
  // The ready update is not fetched or verified again, and the user is not told about it again.
  expect(downloads).toHaveBeenCalledTimes(1)
  expect(feed.state.files).toHaveLength(1)
  expect(signature.verify).toHaveBeenCalledTimes(1)
  expect(cards()).toEqual(['Update available — v1.0.1', 'Update ready — v1.0.1'])
  expect(lines.filter((l) => l.level === 'warn' || l.level === 'error')).toEqual([])
})

it('a feed back on the running version downloads nothing and keeps the ready update offered', async () => {
  const { feed, checks, downloads } = await readyOn101()
  feed.state.version = '1.0.0'
  await tick(checks)
  expect(feed.state.ymlHeaders).toHaveLength(2)
  expect(downloads).toHaveBeenCalledTimes(1)
  expect(cards()).toEqual(['Update available — v1.0.1', 'Update ready — v1.0.1'])
  restartNow()
  expect(app.quit).toHaveBeenCalledOnce()
})

it('a newer version on the feed is not fetched while one is ready; it is left for the launch after the restart', async () => {
  const { feed, checks, downloads } = await readyOn101()
  feed.state.version = '1.0.2'
  await tick(checks)
  await tick(checks)
  expect(feed.state.ymlHeaders).toHaveLength(3)
  expect(downloads).toHaveBeenCalledTimes(1)
  expect(feed.state.files).toEqual([expect.stringContaining('1.0.1')])
  expect(signature.verify).toHaveBeenCalledTimes(1)
  expect(cards()).toEqual(['Update available — v1.0.1', 'Update ready — v1.0.1'])
  expect(lines.filter((l) => /is on the feed/.test(l.text)).map((l) => l.text))
    .toEqual(Array(2).fill('update v1.0.2 is on the feed; v1.0.1 stays the one offered until restart'))
  expect(lines.filter((l) => l.level === 'warn' || l.level === 'error')).toEqual([])
  restartNow()
  expect(app.quit).toHaveBeenCalledOnce()
})
