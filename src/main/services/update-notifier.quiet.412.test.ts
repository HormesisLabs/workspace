import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { usePlatform } from './platform.testutil'
import { EngineUpdater, FEED_YML, NOT_FOUND_PAGE, UPDATE_BYTES, startFeed, type Feed, type FeedAnswer } from './update-engine.testutil'

/**
 * 412 (alpha audit C-2, row 17): the public feed answered 404 and the app would have said "Update check failed" with
 * the updater's raw error on first launch and every four hours.
 *
 *   quiet  a check that could not be made, or a download the network cut: no toast, one log line, the next check at
 *          the normal interval.
 *   loud   a download that failed the library's checksum, or failed for a reason that is not the network: said in
 *          plain words, nothing installed, nothing offered (r2, the agent's review).
 *   never  the updater's raw error, in a toast or in the log: its messages carry URLs, headers, page bodies and paths.
 *
 * The real update-notifier drives electron-updater's REAL check and download (update-engine.testutil.ts) against a
 * local feed, so each error below is the one the library raises for that answer; none is written here by hand.
 */
const signature = vi.hoisted(() => ({ verify: vi.fn() }))
vi.mock('./update-signature', () => ({ verifyMacUpdate: signature.verify }))
const { app, handle, toasts, lines, engine } = vi.hoisted(() => ({
  app: { isPackaged: true, getVersion: vi.fn(() => '1.0.0'), on: vi.fn(), quit: vi.fn() },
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
vi.mock('./logger', () => {
  const at = (level: string) => (...a: unknown[]) => { lines.push({ level, text: a.map((x) => (x instanceof Error ? (x.stack ?? x.message) : String(x))).join(' ') }) }
  return { getLogger: () => ({ debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') }) }
})
vi.mock('./toast', () => ({ pushToast: vi.fn((p: Record<string, unknown>) => { toasts.push(p) }) }))
vi.mock('./tab-store', () => ({ tabStore: { restartAgentPanes: vi.fn() } }))

const FOUR_HOURS = 4 * 60 * 60 * 1000
const yml = (version: string): FeedAnswer => ({ status: 200, body: FEED_YML(version), type: 'text/yaml' })
let closers: Array<() => Promise<void> | void> = []

usePlatform('darwin') // the updater is macOS-only by design; these tests are about that behaviour
beforeEach(() => {
  vi.stubGlobal('__HW_OFFICIAL_UPDATES__', true)
  vi.resetModules(); vi.clearAllMocks(); toasts.length = 0; lines.length = 0; closers = []
  vi.stubEnv('HORMESIS_E2E', '0')
  signature.verify.mockResolvedValue(undefined)
  ;(process as { resourcesPath?: string }).resourcesPath = '/nonexistent/412/Resources'
  // Only the four-hour interval is faked; sockets and the library's own timers are real.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
})
afterEach(async () => { vi.useRealTimers(); vi.unstubAllEnvs(); for (const close of closers) await close() })

/** The notifier started on a real engine reading `feedUrl`; resolves when its launch check (and download) has ended. */
async function launched(feedUrl: string, opts: { timeoutMs?: number; destination?: string } = {}) {
  const updater = new EngineUpdater(feedUrl, { timeoutMs: opts.timeoutMs })
  if (opts.destination) updater.destination = opts.destination
  const checks = vi.spyOn(updater, 'checkForUpdates')
  const errors: Array<Error & { code?: string; statusCode?: number }> = []
  updater.on('error', (e) => errors.push(e))
  engine.current = updater
  closers.push(() => updater.dispose())
  await (await import('./update-notifier')).startUpdateNotifier()
  return { updater, checks, errors }
}
async function feed(f: Feed) {
  const started = await startFeed(f)
  closers.push(started.close)
  return started
}

/** Toasts a user sees as a card (an in-place correction of an earlier notice is not one). */
const cards = () => toasts.filter((t) => !t.updateOnly)
const failureLines = () => lines.filter((l) => / did not complete /.test(l.text))
/** The whole of what a failure may put in the log: a category and a code. */
const FAILURE_LINE = /^update (check|download) did not complete \(next try at the normal interval\): [a-z-]+ \[[A-Z][A-Z0-9_]*\]$/

/** Nothing the library said about the failure reaches the log or a toast: no URL, header, page body, path or stack. */
function expectNothingRawAnywhere(errors: Array<Error>) {
  const everything = [...lines.map((l) => l.text), JSON.stringify(toasts)].join('\n')
  for (const line of failureLines()) expect(line.text).toMatch(FAILURE_LINE)
  expect(everything).not.toMatch(/Headers:|<html|<!DOCTYPE|\s{4}at \S+ \(|rawData|noCache=/i)
  // eslint-disable-next-line no-control-regex
  for (const line of failureLines()) expect(line.text).not.toMatch(/[\u0000-\u001f\u007f]/)
  for (const e of errors) {
    // No sentence of the raw message survives (its first line, or any 30 characters of it).
    const first = e.message.split('\n')[0]!
    if (first.length >= 30) expect(everything).not.toContain(first.slice(0, 30))
  }
}

/** What a quiet "could not check" looks like, whatever the cause. */
function expectQuiet(errors: Array<Error>, category: string, code: string | RegExp) {
  expect(errors, 'the library raised its error exactly once').toHaveLength(1)
  expect(toasts.map((t) => t.title), 'no toast').toEqual([])
  expect(failureLines().map((l) => l.level), `one log line, not a warning: ${JSON.stringify(failureLines())}`).toEqual(['info'])
  const m = /: ([a-z-]+) \[([A-Z0-9_]+)\]$/.exec(failureLines()[0]!.text)!
  expect(failureLines()[0]!.text).toMatch(/^update check did not complete/)
  expect(m[1]).toBe(category)
  if (typeof code === 'string') expect(m[2]).toBe(code); else expect(m[2]).toMatch(code)
  expect(lines.filter((l) => l.level === 'warn' || l.level === 'error')).toEqual([])
  expectNothingRawAnywhere(errors)
}

describe('412: a check that could not be made is quiet', () => {
  it('the feed answers 404 (today\'s real answer: an HTML page)', async () => {
    const f = await feed({ yml: () => ({ status: 404, body: NOT_FOUND_PAGE }) })
    const { errors } = await launched(f.url)
    expect(errors[0]).toMatchObject({ code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' })
    expect(errors[0]!.message).toMatch(/^Cannot find channel "latest-mac\.yml" update info: HttpError: 404 Not Found/)
    expectQuiet(errors, 'feed-not-found', 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND')
  })

  it.each([500, 502, 503])('the feed answers %i', async (status) => {
    const f = await feed({ yml: () => ({ status, body: '<html><body>Service Unavailable</body></html>' }) })
    const { errors } = await launched(f.url)
    expect(errors[0]).toMatchObject({ name: 'HttpError', statusCode: status, code: `HTTP_ERROR_${status}` })
    expectQuiet(errors, 'network', `HTTP_ERROR_${status}`)
  })

  it('the feed answers 200 with an HTML page instead of the yml', async () => {
    const f = await feed({ yml: () => ({ status: 200, body: NOT_FOUND_PAGE }) })
    const { errors } = await launched(f.url)
    // js-yaml reads the page as one plain string, so the library fails one step later, on the version.
    expect(errors[0]).toMatchObject({ code: 'ERR_UPDATER_INVALID_VERSION' })
    expectQuiet(errors, 'feed-invalid', 'ERR_UPDATER_INVALID_VERSION')
  })

  it('the feed answers 200 with text that is not yml at all (a parse error)', async () => {
    const f = await feed({ yml: () => ({ status: 200, body: 'version: [1.0.1\nfiles: {', type: 'text/yaml' }) })
    const { errors } = await launched(f.url)
    expect(errors[0]).toMatchObject({ code: 'ERR_UPDATER_INVALID_UPDATE_INFO' })
    expect(errors[0]!.message).toContain('rawData: version: [1.0.1')
    expectQuiet(errors, 'feed-invalid', 'ERR_UPDATER_INVALID_UPDATE_INFO')
  })

  it('the feed never answers (the library\'s request timeout)', async () => {
    const f = await feed({ yml: () => 'hang' })
    const { errors } = await launched(f.url, { timeoutMs: 250 })
    expect(errors[0]!.message).toBe('Request timed out')
    expectQuiet(errors, 'network', 'REQUEST_TIMED_OUT')
  })

  it('the host name does not resolve (DNS)', async () => {
    const { errors } = await launched('http://hw-412-no-such-host.invalid/updates')
    expectQuiet(errors, 'network', /^(ENOTFOUND|EAI_AGAIN)$/)
  }, 30_000)

  it('nothing listens at the address (refused, after the library\'s own three retries)', async () => {
    const { errors } = await launched('http://127.0.0.1:1/updates')
    expect(errors[0]).toMatchObject({ code: 'ECONNREFUSED' })
    expectQuiet(errors, 'network', 'ECONNREFUSED')
  }, 30_000)

  it('Chromium\'s network errors, as Electron\'s net reports them in the packaged app, are quiet too', async () => {
    // The one shape this harness cannot raise itself (its transport is node's http): the error text is Chromium's own
    // net error name, e.g. from electron.net with the network off.
    const f = await feed({ yml: () => yml('1.0.0') })
    const { updater } = await launched(f.url)
    lines.length = 0
    const err = new Error('net::ERR_INTERNET_DISCONNECTED')
    updater.emit('error', err, `Cannot check for updates: ${err.stack}`)
    expect(toasts).toEqual([])
    expect(failureLines()).toEqual([{ level: 'info', text: 'update check did not complete (next try at the normal interval): network [NET_ERR_INTERNET_DISCONNECTED]' }])
  })

  it('an error with no known code during the CHECK is quiet, and none of its text is logged', async () => {
    const f = await feed({ yml: () => yml('1.0.0') })
    const { updater } = await launched(f.url)
    lines.length = 0
    const err = Object.assign(new Error("ENOENT: no such file or directory, open '/Users/someone/Library/Application Support/x/secret.yml'\u001b[31m"), { code: 'weird code; rm -rf' })
    updater.emit('error', err, `Cannot check for updates: ${err.stack}`)
    expect(toasts).toEqual([])
    expect(failureLines()).toEqual([{ level: 'info', text: 'update check did not complete (next try at the normal interval): check-failed [UNKNOWN]' }])
    expect(lines.map((l) => l.text).join('\n')).not.toMatch(/someone|secret|rm -rf|\u001b/)
  })

  it('the next check comes at the normal interval, and a feed that came back is then read', async () => {
    let answer: FeedAnswer = { status: 404, body: NOT_FOUND_PAGE }
    const f = await feed({ yml: () => answer })
    const { checks } = await launched(f.url)
    expect(checks).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(FOUR_HOURS - 1)
    expect(checks, 'no early retry, no retry loop').toHaveBeenCalledTimes(1)
    expect(f.requests()).toBe(1)
    answer = yml('1.0.1')
    vi.advanceTimersByTime(1)
    await vi.waitFor(() => expect(toasts.map((t) => t.title)).toEqual(['Update available — v1.0.1', 'Update ready — v1.0.1']))
    expect(checks).toHaveBeenCalledTimes(2)
  })

  it('four failed checks in a row: still no toast, one line each', async () => {
    const f = await feed({ yml: () => ({ status: 404, body: NOT_FOUND_PAGE }) })
    await launched(f.url)
    for (let n = 2; n <= 4; n++) {
      vi.advanceTimersByTime(FOUR_HOURS)
      await vi.waitFor(() => expect(failureLines()).toHaveLength(n))
    }
    expect(f.requests()).toBe(4)
    expect(toasts).toEqual([])
    expect(lines.filter((l) => l.level === 'warn' || l.level === 'error')).toEqual([])
  })
})

describe('412: what the user CAN act on is still said', () => {
  it('a real update found, downloaded and checked: "Update available", then "Update ready" with Restart now', async () => {
    const f = await feed({ yml: () => yml('1.0.1') })
    const { errors } = await launched(f.url)
    await vi.waitFor(() => expect(toasts.map((t) => t.title)).toEqual(['Update available — v1.0.1', 'Update ready — v1.0.1']))
    expect(errors).toEqual([])
    expect((toasts[1]!.actions as Array<{ action: string }>).map((a) => a.action)).toEqual(['restart-and-install', 'dismiss'])
    expect(signature.verify).toHaveBeenCalledOnce()
    expect(failureLines()).toEqual([])
  })

  it('the feed has this same version: nothing is said and nothing is logged as a failure', async () => {
    const f = await feed({ yml: () => yml('1.0.0') })
    const { errors } = await launched(f.url)
    expect(errors).toEqual([])
    expect(toasts).toEqual([])
    expect(failureLines()).toEqual([])
  })

  it('a downloaded update that fails its signature check: one plain warning, never the raw error, never offered', async () => {
    signature.verify.mockRejectedValue(new Error('Running app requirement does not bind Team ID ABCDE12345'))
    const f = await feed({ yml: () => yml('1.0.1') })
    await launched(f.url)
    await vi.waitFor(() => expect(toasts.map((t) => t.title)).toContain('Update could not be verified'))
    expect(toasts.map((t) => t.title)).toEqual(['Update available — v1.0.1', 'Update could not be verified'])
    expect(JSON.stringify(toasts)).not.toMatch(/Team ID|requirement/)
    handle.mock.calls[0]![1](null, { action: 'restart-and-install' })
    expect(app.quit).not.toHaveBeenCalled()
  })
})

describe('412 r2: a download that fails is told apart by the library\'s code', () => {
  const WRONG_BYTES = Buffer.from('PK\u0003\u0004 not the promised update '.repeat(64))

  it('the manifest is valid but the downloaded bytes are not the promised file: LOUD, plain words, nothing offered', async () => {
    const f = await feed({ yml: () => yml('1.0.1'), file: () => ({ status: 200, body: WRONG_BYTES, type: 'application/zip' }) })
    const { errors } = await launched(f.url)
    // The library's own DigestTransform, on the real stream of the real download.
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ code: 'ERR_CHECKSUM_MISMATCH' })
    expect(errors[0]!.message).toMatch(/^sha512 checksum mismatch, expected /)
    expect(cards().map((t) => [t.severity, t.title, t.detail])).toEqual([
      ['info', 'Update available — v1.0.1', 'Downloading in the background. You can keep working.'],
      ['warn', 'Update could not be verified', 'An update could not be verified and was not installed. Workspace will try again later.'],
    ])
    expect(toasts.some((t) => t.actions)).toBe(false)
    expect(signature.verify, 'never reaches the signature step').not.toHaveBeenCalled()
    handle.mock.calls[0]![1](null, { action: 'restart-and-install' })
    expect(app.quit).not.toHaveBeenCalled()
    expect(failureLines()).toEqual([{ level: 'warn', text: 'update download did not complete (next try at the normal interval): integrity [ERR_CHECKSUM_MISMATCH]' }])
    expectNothingRawAnywhere(errors)
  })

  it('negative control: the same feed with the promised bytes is offered', async () => {
    const f = await feed({ yml: () => yml('1.0.1'), file: () => ({ status: 200, body: UPDATE_BYTES, type: 'application/zip' }) })
    const { errors } = await launched(f.url)
    await vi.waitFor(() => expect(toasts.map((t) => t.title)).toEqual(['Update available — v1.0.1', 'Update ready — v1.0.1']))
    expect(errors).toEqual([])
  })

  it('the stale "Downloading in the background" notice is corrected in place when the download fails', async () => {
    const f = await feed({ yml: () => yml('1.0.1'), file: () => ({ status: 200, body: WRONG_BYTES, type: 'application/zip' }) })
    await launched(f.url)
    const available = toasts.find((t) => t.title === 'Update available — v1.0.1')!
    const correction = toasts.find((t) => t.updateOnly)!
    expect(available.attentionKey).toBe('app-update:download:1.0.1')
    expect(correction).toMatchObject({ updateOnly: true, attentionKey: available.attentionKey, title: 'Update v1.0.1 not downloaded', detail: 'The download did not finish. Workspace will try again later.', nativeFallback: false })
    expect(toasts.indexOf(correction)).toBeGreaterThan(toasts.indexOf(available))
  })

  it('in the renderer\'s notification record the correction replaces the stale text (the bell history keeps no "Downloading")', async () => {
    const f = await feed({ yml: () => yml('1.0.1'), file: () => ({ status: 200, body: WRONG_BYTES, type: 'application/zip' }) })
    await launched(f.url)
    // The real store; the two calls ToastContainer makes for these two payloads (record on arrival, then
    // updateAttention for an `updateOnly` payload with a key). ToastContainer itself is not mounted here.
    const storePath = '../../renderer/stores/notificationCenter'
    const { notificationCenter } = await import(storePath) as { notificationCenter: { reset(): void; record(n: unknown): void; updateAttention(key: string, n: unknown): void; getState(): { history?: Array<{ title: string; detail?: string }>; pending: unknown[] } } }
    notificationCenter.reset()
    const available = toasts.find((t) => t.title === 'Update available — v1.0.1')!
    const correction = toasts.find((t) => t.updateOnly)!
    notificationCenter.record({ ...available, id: 't1', createdAt: 1, pending: false })
    expect(notificationCenter.getState().history!.map((n) => n.detail)).toEqual(['Downloading in the background. You can keep working.'])
    notificationCenter.updateAttention(correction.attentionKey as string, correction)
    expect(notificationCenter.getState().history!.map((n) => [n.title, n.detail])).toEqual([['Update v1.0.1 not downloaded', 'The download did not finish. Workspace will try again later.']])
    expect(notificationCenter.getState().pending).toEqual([])
    notificationCenter.reset()
  })

  it('the connection is cut in the middle of the download (a plain network drop): QUIET, the notice corrected, retried', async () => {
    let file: FeedAnswer = { drop: UPDATE_BYTES }
    const f = await feed({ yml: () => yml('1.0.1'), file: () => file })
    const { errors, checks } = await launched(f.url)
    expect(errors).toHaveLength(1)
    expect(errors[0]!.code).toMatch(/^(ECONNRESET|EPIPE|ECONNABORTED)$/)
    expect(cards().map((t) => t.title), 'no failure card').toEqual(['Update available — v1.0.1'])
    expect(toasts.filter((t) => t.updateOnly).map((t) => t.title)).toEqual(['Update v1.0.1 not downloaded'])
    expect(failureLines().map((l) => l.level)).toEqual(['info'])
    expect(failureLines()[0]!.text).toMatch(/^update download did not complete \(next try at the normal interval\): download-network \[(ECONNRESET|EPIPE|ECONNABORTED)\]$/)
    expectNothingRawAnywhere(errors)
    file = { status: 200, body: UPDATE_BYTES, type: 'application/zip' }
    vi.advanceTimersByTime(FOUR_HOURS)
    await vi.waitFor(() => expect(toasts.map((t) => t.title)).toContain('Update ready — v1.0.1'))
    expect(checks).toHaveBeenCalledTimes(2)
  })

  it('the download cannot be written (a real filesystem error): LOUD in plain words, and its private path is nowhere', async () => {
    const f = await feed({ yml: () => yml('1.0.1') })
    const privatePath = join('/private/tmp', 'hw-412-private-fixture-does-not-exist', 'private-download.zip')
    const { errors } = await launched(f.url, { destination: privatePath })
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ code: 'ENOENT' })
    expect(errors[0]!.message, 'the library\'s message does carry the path').toContain(privatePath)
    expect(cards().map((t) => [t.severity, t.title, t.detail])).toEqual([
      ['info', 'Update available — v1.0.1', 'Downloading in the background. You can keep working.'],
      ['warn', 'Update not installed', 'An update could not be downloaded and checked, so it was not installed. Workspace will try again later.'],
    ])
    expect(failureLines()).toEqual([{ level: 'warn', text: 'update download did not complete (next try at the normal interval): download-failed [ENOENT]' }])
    const everything = [...lines.map((l) => l.text), JSON.stringify(toasts)].join('\n')
    expect(everything).not.toMatch(/hw-412-private-fixture|private-download|no such file/)
    expectNothingRawAnywhere(errors)
  })

  it('the file answers 404 after the manifest promised it (the library raises an error with no code): loud, as any unknown failure after a download began', async () => {
    const f = await feed({ yml: () => yml('1.0.1'), file: () => ({ status: 404, body: NOT_FOUND_PAGE }) })
    const { errors } = await launched(f.url)
    expect(errors).toHaveLength(1)
    expect(errors[0]!.code).toBeUndefined()
    expect(errors[0]!.message).toMatch(/^Cannot download ".*", status 404: Not Found$/)
    expect(cards().map((t) => t.title)).toEqual(['Update available — v1.0.1', 'Update not installed'])
    expect(failureLines()).toEqual([{ level: 'warn', text: 'update download did not complete (next try at the normal interval): download-failed [UNKNOWN]' }])
    expectNothingRawAnywhere(errors)
  })

  it('classifyUpdateError: by code and phase; the code is a bounded token, never the message', async () => {
    const { classifyUpdateError, updateErrorCode } = await import('./update-notifier')
    const e = (code: string | undefined, message = 'x') => Object.assign(new Error(message), code === undefined ? {} : { code })
    expect(classifyUpdateError(e('ERR_CHECKSUM_MISMATCH'), 'download')).toEqual({ loud: true, category: 'integrity', code: 'ERR_CHECKSUM_MISMATCH' })
    expect(classifyUpdateError(e('ERR_CHECKSUM_MISMATCH'), 'check').loud).toBe(true)
    for (const code of ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'HTTP_ERROR_503']) {
      expect(classifyUpdateError(e(code), 'check'), code).toEqual({ loud: false, category: 'network', code })
      expect(classifyUpdateError(e(code), 'download'), code).toEqual({ loud: false, category: 'download-network', code })
    }
    for (const code of ['ENOENT', 'EACCES', 'ENOSPC', 'ERR_UPDATER_ZIP_FILE_NOT_FOUND', 'SOMETHING_NEW']) {
      expect(classifyUpdateError(e(code), 'download'), code).toEqual({ loud: true, category: 'download-failed', code })
      expect(classifyUpdateError(e(code), 'check').loud, code).toBe(false)
    }
    expect(classifyUpdateError(e(undefined, 'anything at all'), 'download')).toEqual({ loud: true, category: 'download-failed', code: 'UNKNOWN' })
    expect(classifyUpdateError(e(undefined, 'anything at all'), 'check')).toEqual({ loud: false, category: 'check-failed', code: 'UNKNOWN' })
    expect(classifyUpdateError(e(undefined, 'net::ERR_NAME_NOT_RESOLVED'), 'download')).toEqual({ loud: false, category: 'download-network', code: 'NET_ERR_NAME_NOT_RESOLVED' })
    for (const bad of ['/Users/x/secret', 'lower_case', 'A B', 'A\u0000B', 'A'.repeat(80), '']) expect(updateErrorCode(e(bad)), JSON.stringify(bad)).toBe('UNKNOWN')
    for (const notAnError of [null, undefined, 42, 'net::ERR_FAILED', { code: 7 }]) expect(updateErrorCode(notAnError)).toMatch(/^(UNKNOWN|NET_ERR_FAILED)$/)
  })

  it('no toast anywhere carries the updater\'s raw error text', async () => {
    const source = (await import('fs')).readFileSync(join(__dirname, 'update-notifier.ts'), 'utf8')
    expect(source).not.toMatch(/Update check failed/)
    expect(source).not.toMatch(/detail:\s*msg\b|detail:\s*String\(err|detail:\s*err\b|\.message\.slice|\$\{err\b/)
  })
})
