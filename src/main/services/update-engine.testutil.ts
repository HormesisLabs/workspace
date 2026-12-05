import http from 'node:http'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { AppUpdater } from 'electron-updater/out/AppUpdater'
import type { AppAdapter } from 'electron-updater/out/AppAdapter'
import type { MacUpdater } from 'electron-updater/out/MacUpdater'
import { CancellationToken, HttpExecutor, configureRequestOptions, configureRequestUrl, type DownloadOptions } from 'builder-util-runtime'

/**
 * 412: electron-updater's REAL check and download, outside Electron. Its own AppUpdater, GenericProvider, yml parsing,
 * version comparison, HttpExecutor and DigestTransform (the sha512 check on the downloaded bytes) run against a local
 * feed, so every error a test sees is one the library raised itself (code, name, message and all), not a string
 * written by hand. Stand-ins:
 *   - the transport: node's http in place of Electron's `net` (the same HttpExecutor base class handles the response);
 *   - the installer: the file is downloaded and checked for real, then "update-downloaded" is announced. Nothing is
 *     unpacked or handed to Squirrel.
 */
class NodeHttpExecutor extends HttpExecutor<http.ClientRequest> {
  constructor(private readonly timeoutMs: number) { super() }
  createRequest(options: object, callback: (response: unknown) => void): http.ClientRequest {
    return http.request({ ...options, protocol: 'http:' }, callback as (res: http.IncomingMessage) => void)
  }
  // The library's own timeout handler ("Request timed out"), at a test's patience instead of its 60 s default.
  override doApiRequest(...args: Parameters<HttpExecutor<http.ClientRequest>['doApiRequest']>): Promise<string> {
    const [options, ...rest] = args
    return super.doApiRequest({ ...options, timeout: this.timeoutMs }, ...rest)
  }
  // As ElectronHttpExecutor.download: the base class's doDownload pipes the body through DigestTransform into the file.
  download(url: URL, destination: string, options: DownloadOptions): Promise<string> {
    return options.cancellationToken.createPromise<string>((resolve, reject, onCancel) => {
      const requestOptions = { headers: options.headers || undefined, redirect: 'manual' as const, timeout: this.timeoutMs }
      configureRequestUrl(url, requestOptions)
      configureRequestOptions(requestOptions)
      this.doDownload(requestOptions, { destination, options, onCancel, callback: (error) => (error == null ? resolve(destination) : reject(error)), responseHandler: null }, 0)
    })
  }
}

export class EngineUpdater extends AppUpdater {
  /** Where the download is written. A test may point it somewhere that cannot be written. */
  destination: string
  readonly quitAndInstall = (): void => {}
  private readonly dir: string
  private readonly executor: NodeHttpExecutor

  constructor(feedUrl: string, { version = '1.0.0', timeoutMs = 60_000 } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'hw-update-engine-'))
    const adapter: AppAdapter = {
      version, name: 'engine', isPackaged: true, appUpdateConfigPath: join(dir, 'app-update.yml'), userDataPath: dir, baseCachePath: dir,
      whenReady: () => Promise.resolve(), relaunch: () => {}, quit: () => {}, onQuit: () => {},
    }
    super(undefined, adapter)
    this.dir = dir
    this.destination = join(dir, 'update.zip')
    this.executor = new NodeHttpExecutor(timeoutMs)
    ;(this as unknown as { httpExecutor: unknown }).httpExecutor = this.executor
    this.setFeedURL({ provider: 'generic', url: feedUrl })
  }

  protected async doDownloadUpdate(): Promise<string[]> {
    const { info, provider } = this.updateInfoAndProvider!
    const file = provider.resolveFiles(info)[0]!
    await this.executor.download(file.url, this.destination, { cancellationToken: new CancellationToken(), sha512: file.info.sha512 })
    this.dispatchUpdateDownloaded({ ...info, downloadedFile: this.destination })
    return [this.destination]
  }

  dispose(): void { rmSync(this.dir, { recursive: true, force: true }) }
}

/**
 * 592: electron-updater's REAL MacUpdater, outside Electron: its real check, download (sha512 checked), cache, and its
 * hand-off to the native updater: the local proxy server, `setFeedURL` with Basic auth, `checkForUpdates` and
 * `quitAndInstall`. `native` stands in for Electron's `autoUpdater` (Squirrel.Mac). MacUpdater reads
 * `require("electron").autoUpdater` once, in its constructor, so that one require is answered with `native` and the
 * module cache is put back at once. The transport is node's http, as in EngineUpdater.
 */
export function macEngine(feedUrl: string, native: object, { version = '1.0.0', timeoutMs = 60_000 } = {}): { updater: MacUpdater; dispose: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'hw-mac-engine-'))
  writeFileSync(join(dir, 'app-update.yml'), `provider: generic\nurl: ${feedUrl}\nupdaterCacheDirName: hw-mac-engine\n`)
  const adapter: AppAdapter = {
    version, name: 'engine', isPackaged: true, appUpdateConfigPath: join(dir, 'app-update.yml'), userDataPath: dir, baseCachePath: dir,
    whenReady: () => Promise.resolve(), relaunch: () => {}, quit: () => {}, onQuit: () => {},
  }
  const req = createRequire(import.meta.url)
  const macPath = req.resolve('electron-updater/out/MacUpdater')
  const electronPath = createRequire(macPath).resolve('electron')
  const previous = req.cache[electronPath]
  req.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { autoUpdater: native } } as NodeJS.Module
  let updater: MacUpdater
  try {
    const { MacUpdater: Mac } = req(macPath) as typeof import('electron-updater/out/MacUpdater')
    updater = new Mac(undefined, adapter)
  } finally {
    if (previous) req.cache[electronPath] = previous; else delete req.cache[electronPath]
  }
  ;(updater as unknown as { httpExecutor: unknown }).httpExecutor = new NodeHttpExecutor(timeoutMs)
  updater.setFeedURL({ provider: 'generic', url: feedUrl })
  return { updater, dispose: () => rmSync(dir, { recursive: true, force: true }) }
}

/** 592: a mac feed whose file name carries no arch, so MacUpdater's arch filter keeps it on arm64 and x64 alike. */
export const MAC_FEED_YML = (version: string, bytes: Buffer): string =>
  `version: ${version}\nfiles:\n  - url: Hormesis-Workspace-${version}-mac.zip\n    sha512: ${sha512Of(bytes)}\n    size: ${bytes.length}\npath: Hormesis-Workspace-${version}-mac.zip\nsha512: ${sha512Of(bytes)}\nreleaseDate: 2026-11-07T00:00:00.000Z\n`

/** The update the feed promises. */
export const UPDATE_BYTES = Buffer.from('PK\u0003\u0004 the promised update, version 1.0.1 '.repeat(64))
export const sha512Of = (bytes: Buffer): string => createHash('sha512').update(bytes).digest('base64')

export const FEED_YML = (version: string, bytes: Buffer = UPDATE_BYTES): string =>
  `version: ${version}\nfiles:\n  - url: Hormesis-Workspace-${version}-arm64-mac.zip\n    sha512: ${sha512Of(bytes)}\n    size: ${bytes.length}\npath: Hormesis-Workspace-${version}-arm64-mac.zip\nsha512: ${sha512Of(bytes)}\nreleaseDate: 2026-10-11T00:00:00.000Z\n`

/** What the site answers today for a path it does not have: an HTML page. */
export const NOT_FOUND_PAGE = '<!DOCTYPE html><html><head><title>404: This page could not be found</title></head><body><div id="__next"><h1>404</h1><h2>This page could not be found.</h2></div></body></html>'

/** 'hang' never answers; 'drop' sends the headers and half the body, then cuts the connection. */
export type FeedAnswer = { status: number; body: string | Buffer; type?: string } | 'hang' | { drop: Buffer }
/** Each answer is decided per request; a test may read the request (592: the headers an after-ready check sends). */
export interface Feed { yml: (req: http.IncomingMessage) => FeedAnswer; file?: (req: http.IncomingMessage) => FeedAnswer }

/** A local update feed: `<url>/latest-mac.yml` answers `yml()`, any other path under it `file()`, as of that moment. */
export async function startFeed(feed: Feed): Promise<{ url: string; requests: () => number; close: () => Promise<void> }> {
  let requests = 0
  const server = http.createServer((req, res) => {
    const isYml = (req.url ?? '').includes('latest-mac.yml')
    if (isYml) requests++
    const a = isYml ? feed.yml(req) : (feed.file ?? (() => ({ status: 200, body: UPDATE_BYTES, type: 'application/zip' })))(req)
    if (a === 'hang') return
    if ('drop' in a) {
      res.writeHead(200, { 'content-type': 'application/zip', 'content-length': String(a.drop.length) })
      res.write(a.drop.subarray(0, Math.floor(a.drop.length / 2)), () => res.socket?.destroy())
      return
    }
    res.statusCode = a.status
    res.setHeader('content-type', a.type ?? 'text/html')
    res.end(a.body)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/updates`,
    requests: () => requests,
    close: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()) }),
  }
}
