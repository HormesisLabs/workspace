import http from 'node:http'
import { createHash } from 'node:crypto'
import type { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { usePlatform } from './platform.testutil'
import { MAC_FEED_YML, macEngine, startFeed } from './update-engine.testutil'

/**
 * 592 r2 (review 592-r1): "Restart now" must never start teardown against an unsettled native updater, and what it
 * installs must be the update that was verified, proven at the real hand-off, not at app.quit.
 *
 * The real update-notifier, the real verifyMacUpdate (its codesign reads of the RUNNING app answered here), and
 * electron-updater's REAL MacUpdater: download, sha512 check, local proxy server, setFeedURL with Basic auth,
 * quitAndInstall. Only Squirrel.Mac is a stand-in (`squirrel` below): it fetches the feed JSON and the zip from
 * MacUpdater's proxy as Squirrel does, stages what it fetched, and installs what it staged.
 */
const DR = 'designated => anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = ABCDE12345'
const { app, handle, toasts, lines, engine, squirrel } = await vi.hoisted(async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  return {
    app: { isPackaged: true, getVersion: vi.fn(() => '1.0.0'), getPath: vi.fn(() => '/Applications/Hormesis Workspace.app/Contents/MacOS/Hormesis Workspace'), on: vi.fn(), quit: vi.fn() },
    handle: vi.fn(),
    toasts: [] as Array<Record<string, unknown>>,
    lines: [] as Array<{ level: string; text: string }>,
    engine: { current: null as unknown },
    squirrel: new Emitter() as unknown as FakeSquirrel,
  }
})
vi.mock('electron', () => ({ app, ipcMain: { handle }, autoUpdater: squirrel }))
vi.mock('./code-signing', () => ({
  codeSigningState: async () => ({ signed: true, teamId: 'ABCDE12345', authority: 'Developer ID Application: Hormesis Labs (ABCDE12345)' }),
  bundlePathOf: () => '/Applications/Hormesis Workspace.app',
}))
vi.mock('child_process', async (orig) => {
  const real = await orig<typeof import('child_process')>()
  const { promisify } = await import('node:util')
  // verifyMacUpdate's only process calls: `codesign --verify` and `codesign -d -r-` on the running app.
  const execFile = Object.assign(() => { throw new Error('592: execFile is only used promisified here') }, {
    [promisify.custom]: async (cmd: string, args: string[]) => {
      if (cmd !== '/usr/bin/codesign') throw new Error(`592: unexpected ${cmd}`)
      return { stdout: '', stderr: args.includes('-r-') ? `Executable=/Applications/Hormesis Workspace.app\n${DR}\n` : '' }
    },
  })
  const api = { ...real, execFile }
  return { ...api, default: api }
})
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

/** Squirrel.Mac, as MacUpdater drives it. `hold` keeps a check in flight until `release()`. */
interface FakeSquirrel extends EventEmitter {
  feed: { url: string; headers: Record<string, string> } | null
  feedSets: number; checks: number; inFlight: number; hold: boolean; held: boolean; release: () => void
  staged: string | null; installed: string[]
  setFeedURL(o: { url: string; headers: Record<string, string> }): void
  checkForUpdates(): void
  quitAndInstall(): void
}
const get = (url: string, headers: Record<string, string> = {}) => new Promise<Buffer>((resolve, reject) => {
  http.get(url, { headers }, (res) => {
    const chunks: Buffer[] = []
    res.on('data', (c: Buffer) => chunks.push(c))
    res.on('end', () => (res.statusCode === 200 ? resolve(Buffer.concat(chunks)) : reject(new Error(`squirrel: ${res.statusCode}`))))
  }).on('error', reject)
})
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
function resetSquirrel(): void {
  squirrel.removeAllListeners()
  Object.assign(squirrel, { feed: null, feedSets: 0, checks: 0, inFlight: 0, hold: false, held: false, release: () => {}, staged: null, installed: [] })
  squirrel.setFeedURL = (o) => { squirrel.feed = o; squirrel.feedSets++ }
  squirrel.checkForUpdates = () => {
    squirrel.checks++; squirrel.inFlight++
    const feed = squirrel.feed!
    void (async () => {
      try {
        const { url } = JSON.parse((await get(feed.url, feed.headers)).toString()) as { url: string }
        const zip = await get(url)
        if (squirrel.hold) await new Promise<void>((done) => { squirrel.release = done; squirrel.held = true })
        squirrel.staged = sha(zip)
        squirrel.inFlight--
        squirrel.emit('update-downloaded', {}, '', '', new Date(), url)
      } catch (e) { squirrel.inFlight--; squirrel.emit('error', e) }
    })()
  }
  squirrel.quitAndInstall = () => { squirrel.installed.push(squirrel.inFlight > 0 ? 'UNSETTLED' : squirrel.staged ?? 'NOTHING') }
}

const FOUR_HOURS = 4 * 60 * 60 * 1000
const BYTES = { '1.0.1': Buffer.from('PK\u0003\u0004 release 1.0.1 '.repeat(64)), '1.0.2': Buffer.from('PK\u0003\u0004 release 1.0.2 '.repeat(64)) }
type V = keyof typeof BYTES
let closers: Array<() => Promise<void> | void> = []

usePlatform('darwin') // the updater is macOS-only by design; these tests are about that behaviour
beforeEach(() => {
  vi.stubGlobal('__HW_OFFICIAL_UPDATES__', true) // 564a: source builds compile official updates off
  vi.resetModules(); vi.clearAllMocks(); toasts.length = 0; lines.length = 0; closers = []
  resetSquirrel()
  vi.stubEnv('HORMESIS_E2E', '0')
  ;(process as { resourcesPath?: string }).resourcesPath = '/nonexistent/592/Resources'
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
})
afterEach(async () => {
  for (const [ev, stop] of app.on.mock.calls) if (ev === 'will-quit') (stop as () => void)()
  squirrel.release()
  vi.useRealTimers(); vi.unstubAllEnvs()
  for (const close of closers) await close()
})

async function launched(first: V) {
  const state = { version: first as V, zips: [] as string[] }
  const feed = await startFeed({
    yml: () => ({ status: 200, body: MAC_FEED_YML(state.version, BYTES[state.version]), type: 'text/yaml' }),
    file: (req) => {
      state.zips.push(req.url ?? '')
      const v = (Object.keys(BYTES) as V[]).find((k) => (req.url ?? '').includes(k))!
      return { status: 200, body: BYTES[v], type: 'application/zip' }
    },
  })
  closers.push(feed.close)
  const { updater, dispose } = macEngine(feed.url, squirrel)
  engine.current = updater
  closers.push(() => (updater as unknown as { closeServerIfExists(): void }).closeServerIfExists(), dispose)
  const checks = vi.spyOn(updater, 'checkForUpdates')
  const { takeUpdateInstallOnQuit } = await import('./restart-resume/teardown-intent')
  await (await import('./update-notifier')).startUpdateNotifier()
  return { feed, state, checks, takeUpdateInstallOnQuit }
}
const cards = () => toasts.filter((t) => !t.updateOnly).map((t) => t.title)
const restartNow = () => handle.mock.calls[0]![1](null, { toastId: 't', action: 'restart-and-install' })
async function tick(checks: ReturnType<typeof vi.spyOn>) {
  const before = checks.mock.calls.length
  await vi.advanceTimersByTimeAsync(FOUR_HOURS)
  expect(checks.mock.calls.length, 'the four-hourly check ran').toBe(before + 1)
  await (checks.mock.results.at(-1)!.value as Promise<unknown>).catch(() => undefined)
  await new Promise<void>((done) => setTimeout(done, 50))
}

it('installs the verified 1.0.1 through MacUpdater and Squirrel after checks that see 1.0.2', async () => {
  const { state, checks, takeUpdateInstallOnQuit } = await launched('1.0.1')
  await vi.waitFor(() => expect(cards()).toEqual(['Update available — v1.0.1', 'Update ready — v1.0.1']))
  expect(squirrel.staged).toBe(sha(BYTES['1.0.1']))
  expect([squirrel.feedSets, squirrel.checks]).toEqual([1, 1])

  state.version = '1.0.2'
  await tick(checks)
  // [setFeedURL calls, Squirrel checks, checks in flight]: no second candidate reached the native updater.
  expect([squirrel.feedSets, squirrel.checks, squirrel.inFlight], 'native updater after a check that saw 1.0.2').toEqual([1, 1, 0])
  // The press is deferred (the busy-agent guard can wait for runs); a check runs meanwhile.
  restartNow()
  expect(app.quit).toHaveBeenCalledOnce()
  await tick(checks)

  // The feed was read; nothing was downloaded, and the native updater was not touched again.
  expect(state.zips).toEqual([expect.stringContaining('1.0.1')])
  expect([squirrel.feedSets, squirrel.checks, squirrel.inFlight]).toEqual([1, 1, 0])
  expect(cards()).toEqual(['Update available — v1.0.1', 'Update ready — v1.0.1'])
  expect(lines.some((l) => /v1\.0\.2 is on the feed; v1\.0\.1 stays the one offered/.test(l.text))).toBe(true)

  // will-quit runs the install: MacUpdater.quitAndInstall → Squirrel installs what it staged and verified.
  takeUpdateInstallOnQuit()!()
  expect(squirrel.installed).toEqual([sha(BYTES['1.0.1'])])
})

it('Restart now does nothing while Squirrel is still validating; once it settles, it installs that update', async () => {
  squirrel.hold = true
  const { takeUpdateInstallOnQuit } = await launched('1.0.1')
  await vi.waitFor(() => expect(squirrel.held).toBe(true))
  expect(squirrel.inFlight).toBe(1)
  expect(cards()).toEqual(['Update available — v1.0.1'])
  restartNow()
  expect(app.quit).not.toHaveBeenCalled()
  expect(takeUpdateInstallOnQuit()).toBeNull()

  squirrel.release()
  await vi.waitFor(() => expect(cards()).toEqual(['Update available — v1.0.1', 'Update ready — v1.0.1']))
  restartNow()
  expect(app.quit).toHaveBeenCalledOnce()
  takeUpdateInstallOnQuit()!()
  expect(squirrel.installed).toEqual([sha(BYTES['1.0.1'])])
})

it('Restart now right after a check that saw 1.0.2 installs the settled 1.0.1, never an updater still validating', async () => {
  const { state, checks, takeUpdateInstallOnQuit } = await launched('1.0.1')
  await vi.waitFor(() => expect(cards()).toEqual(['Update available — v1.0.1', 'Update ready — v1.0.1']))
  // From here on Squirrel would hold any new candidate in validation (review 592-r1's probe, at the real hand-off).
  squirrel.hold = true
  state.version = '1.0.2'
  await tick(checks)
  restartNow()
  expect(app.quit).toHaveBeenCalledOnce()
  takeUpdateInstallOnQuit()!()
  expect(squirrel.installed).toEqual([sha(BYTES['1.0.1'])])
})
