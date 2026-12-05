import { app, ipcMain } from 'electron'
import { existsSync } from 'fs'
import { join } from 'path'
import { IPC } from '../../shared/ipc-channels'
import { pushToast } from './toast'
// 373: the startup check can answer before the window's page listens for toasts (369: "Found version" 0.2 s before the
// renderer hydrated; r2: also just after it has loaded). A toast sent then is lost, which the digest used to hide. The
// updater's own notices wait for the page's own "listening" signal, then go out once.
import { whenToastListener } from './toast-listener'
import { getLogger } from './logger'
// Static import, not require('./tab-store'): a relative require can't resolve
// inside the bundled main process, so the retheme action below silently
// errored in every packaged build.
import { tabStore } from './tab-store'
import { runToastAction } from './toast-actions'
import { requestRelaunch, requestUpdateInstall } from './restart-resume/teardown-intent'
import { verifyMacUpdate } from './update-signature'
import { claimFirstUpdateCheck } from './update-counting'

/**
 * Auto-update UX wrapper around electron-updater.
 *
 * Without this, the updater silently downloads + installs on next quit;
 * users have no idea an update happened. With this:
 *   - on update-available: info toast ("Downloading v1.2.3…")
 *   - on update-downloaded: sticky toast with a "Restart now" action
 *     that asks the busy-agent guard before teardown, plus "Later"
 *     to keep working without an automatic restart
 *   - on error (412, classifyUpdateError): a check that could not be
 *     made is quiet (one log line, retried at the normal interval); a
 *     download that failed its checksum or failed off the network is
 *     said in plain words, never with the updater's raw error
 *   - after an update is ready (592): the four-hourly check goes on, so a
 *     copy that stays open stays visible to the feed's counter. It only
 *     reads the feed: it downloads nothing, says nothing and never touches
 *     the native updater again, so "Restart now" always installs the update
 *     Squirrel verified. A newer version is fetched after the restart.
 *
 * Only runs when `app.isPackaged` — dev builds don't auto-update.
 *
 * The TOAST_ACTION IPC dispatcher (also registered here) handles the
 * 'restart-and-install' action emitted by the sticky toast button.
 */

// Replaced by electron-vite only for the official signed build. Source/test code fails closed.
declare const __HW_OFFICIAL_UPDATES__: boolean
const officialUpdates = typeof __HW_OFFICIAL_UPDATES__ !== 'undefined' && __HW_OFFICIAL_UPDATES__

const logger = getLogger('update-notifier')

let started = false
export const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000

/**
 * How this build updates:
 *   'manual'  founder.N and E2E builds: personal flags must survive public
 *             releases, so they never read the public feed.
 *   'no-feed' a plain X.Y.Z build packed without a feed (`npm run dist`):
 *             only `npm run dist:public` embeds app-update.yml. Checking
 *             anyway fails on the missing file and toasts "Update check
 *             failed" on every launch.
 *   'auto'    a public build: check on launch, download quietly, offer restart.
 *
 * 549 (#131): a feed file is not enough. The public feed serves macOS only (scripts/public-build.mjs writes
 * latest-mac.yml and nothing else), so a Windows or Linux build that carries app-update.yml checked a file that is
 * not there and logged a 404 on every launch. Those builds are 'no-feed' until a feed exists for them: add the
 * platform here in the change that publishes its feed.
 */
export const UPDATE_FEED_PLATFORMS: readonly NodeJS.Platform[] = ['darwin']

export function updateMode({ version, e2e, hasFeed, platform }: { version: string; e2e: boolean; hasFeed: boolean; platform: NodeJS.Platform }): 'manual' | 'no-feed' | 'auto' {
  if (/-founder\.\d+$/.test(version) || e2e) return 'manual'
  return hasFeed && UPDATE_FEED_PLATFORMS.includes(platform) ? 'auto' : 'no-feed'
}

/**
 * 412: what an updater error means for the user, decided by the library's error CODE and by when it happened.
 *
 *   quiet  the update could not be CHECKED (feed missing, 404 / 5xx, a page or text that is not the feed, timeout,
 *          DNS, refused, offline, and any unknown error during the check), or its download was cut by the NETWORK.
 *          Nothing the user can act on: no toast, one log line, the next check at the normal interval.
 *   loud   the downloaded bytes failed the library's checksum (`integrity`), or the download failed for any reason
 *          that is not a plain network one (`download-failed`: disk, permissions, an error with no known code).
 *          The user is told in plain words that nothing was installed.
 *
 * `code` is safe to log and to compare: the library's code when it is a plain token, a Chromium net error name, or
 * one of the names below. Never the message: the library's messages carry URLs, response headers, page bodies and
 * file paths.
 */
export interface UpdateFailure { loud: boolean; category: 'feed-not-found' | 'feed-invalid' | 'network' | 'check-failed' | 'download-network' | 'integrity' | 'download-failed'; code: string }

const NETWORK_CODE = /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|EPIPE|ENETUNREACH|ENETDOWN|EHOSTUNREACH|EHOSTDOWN|HTTP_ERROR_\d{3}|REQUEST_TIMED_OUT|REQUEST_ABORTED|NET_ERR_[A-Z0-9_]{1,60})$/

export function updateErrorCode(err: unknown): string {
  const e = (err && typeof err === 'object' ? err : {}) as { code?: unknown; message?: unknown }
  if (typeof e.code === 'string' && /^[A-Z][A-Z0-9_]{1,60}$/.test(e.code)) return e.code
  const message = typeof e.message === 'string' ? e.message : typeof err === 'string' ? err : ''
  // Electron's net reports Chromium's error by name, in the message.
  const chromium = /\bnet::(ERR_[A-Z0-9_]{1,60})\b/.exec(message)
  if (chromium) return `NET_${chromium[1]}`
  // builder-util-runtime's two transport errors that carry no code (httpExecutor.js).
  if (message === 'Request timed out') return 'REQUEST_TIMED_OUT'
  if (message === 'Request has been aborted by the server') return 'REQUEST_ABORTED'
  return 'UNKNOWN'
}

export function classifyUpdateError(err: unknown, phase: 'check' | 'download'): UpdateFailure {
  const code = updateErrorCode(err)
  const network = NETWORK_CODE.test(code)
  if (code === 'ERR_CHECKSUM_MISMATCH') return { loud: true, category: 'integrity', code }
  if (phase === 'download') return network ? { loud: false, category: 'download-network', code } : { loud: true, category: 'download-failed', code }
  if (code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND') return { loud: false, category: 'feed-not-found', code }
  if (code.startsWith('ERR_UPDATER_')) return { loud: false, category: 'feed-invalid', code }
  return { loud: false, category: network ? 'network' : 'check-failed', code }
}

export async function startUpdateNotifier(): Promise<void> {
  if (started) return
  started = true
  const mode = updateMode({
    version: app.getVersion(),
    e2e: process.env.HORMESIS_E2E === '1',
    // electron-builder writes the feed file next to app.asar only when a publish config was given.
    hasFeed: officialUpdates && app.isPackaged && typeof process.resourcesPath === 'string' && existsSync(join(process.resourcesPath, 'app-update.yml')),
    platform: process.platform,
  })
  const manualUpdates = mode !== 'auto'
  let autoUpdater: typeof import('electron-updater').autoUpdater | null = null
  // The toast-action dispatcher is registered in dev too: relaunch, retheme
  // and the restart-resume "wait for runs" buttons are not updater features.
  let updateReady = false
  // 592: the version Squirrel staged and verified. It stays the one offered until the app restarts.
  let readyVersion: string | null = null
  let validating = false
  registerToastActionDispatcher(() => updateReady && !validating ? autoUpdater : null, manualUpdates)
  if (!app.isPackaged) {
    logger.info('skipping update-notifier in dev (app.isPackaged=false)')
    return
  }
  try {
    // electron-updater is CommonJS. Under the bundled ESM main process the
    // dynamic import lands its exports on `mod.default`, so `mod.autoUpdater`
    // is undefined — which crashed one line later ("Cannot set properties of
    // undefined (setting 'autoDownload')") and silently disabled auto-update
    // in every packaged build. Resolve both interop shapes and bail loudly
    // if neither yields the instance.
    const mod = await import('electron-updater')
    const viaDefault = (mod as unknown as { default?: { autoUpdater?: typeof mod.autoUpdater } })
      .default?.autoUpdater
    autoUpdater = mod.autoUpdater ?? viaDefault!
    if (!autoUpdater) {
      logger.warn('electron-updater loaded but autoUpdater missing on both interop shapes')
      return
    }
  } catch (err) {
    logger.warn('electron-updater unavailable:', err)
    return
  }

  // Never let the wrapper initiate installation/restart itself. Native staging
  // below verifies the signature; only the guarded human action restarts.
  autoUpdater.autoDownload = !manualUpdates
  autoUpdater.autoInstallOnAppQuit = false
  // Pipe updater logs through our logger so users running with
  // diagnostics on can see what's happening. One line is left out: the updater's own 'error' listener logs
  // "Error: <stack, response headers, page body>" for the same event our handler below writes in one line (412).
  // Its other error lines (a differential download falling back, a missing cache name) pass through.
  const echoOfErrorEvent = (a: unknown[]): boolean => typeof a[0] === 'string' && a[0].startsWith('Error: ')
  autoUpdater.logger = {
    info: (...a: unknown[]) => logger.info(...a),
    warn: (...a: unknown[]) => logger.warn(...a),
    debug: (...a: unknown[]) => logger.debug(...a),
    error: (...a: unknown[]) => { if (!echoOfErrorEvent(a)) logger.error(...a) },
  } as unknown as Console

  // 412: the download this build started and has not seen end: its version, and the key of its "Downloading" notice.
  let downloading: { version: string; noticeKey: string } | null = null
  autoUpdater.on('update-available', (info) => {
    // 592: once an update is ready, a check only reads the feed and says nothing.
    if (updateReady) return
    const noticeKey = `app-update:download:${String(info.version).replace(/[^\w.+-]/g, '').slice(0, 40)}`
    if (autoUpdater!.autoDownload) downloading = { version: String(info.version), noticeKey }
    whenToastListener(() => pushToast({
      severity: 'info',
      attentionClass: 'release',
      // 373: at once and quietly (in the app, no OS banner): a new user learns an update is on its way.
      appUpdate: true,
      nativeFallback: false,
      // 412: so the notice can be corrected in place if the download does not finish.
      attentionKey: noticeKey,
      title: `Update available — v${info.version}`,
      detail: 'Downloading in the background. You can keep working.',
      ttlMs: 5_000,
    }))
  })

  autoUpdater.on('update-downloaded', (info) => {
    downloading = null
    if (manualUpdates || validating || updateReady) return
    validating = true
    void verifyMacUpdate().then(() => {
      updateReady = true
      readyVersion = String(info.version)
      logger.info(`update signature validated; v${info.version} ready`)
      whenToastListener(() => pushToast({
        severity: 'info',
        attentionClass: 'release',
        appUpdate: true,
        nativeFallback: false,
        title: `Update ready — v${info.version}`,
        detail: 'Restart to install. Busy agents will be listed before restarting. Your tabs and agent sessions will be restored.',
        ttlMs: 0,
        actions: [
          { label: 'Restart now', action: 'restart-and-install', accent: true },
          { label: 'Later', action: 'dismiss' },
        ],
      }))
    }).catch((err) => {
      logger.warn('update signature validation failed:', err)
      pushToast({ severity: 'warn', title: 'Update could not be verified', detail: 'The update was not offered for restart. Try again later.', ttlMs: 6_000 })
    }).finally(() => { validating = false })
  })

  // 412: see classifyUpdateError. A check that could not be made, or a download the network cut, is quiet: one log
  // line and the next check at the normal interval. A download that failed its checksum, or failed for a reason that
  // is not the network, is said in plain words. The updater's raw error is never shown and never logged.
  let reported: unknown
  const failed = (err: unknown): void => {
    reported = err
    // Squirrel's verdict on a downloaded update arrives here too; verifyMacUpdate hears the same event and the
    // handler above says "Update could not be verified". Once an update is ready, nothing more is in flight.
    const phase = downloading ? 'download' : 'check'
    const failure = validating || updateReady ? { loud: false, category: validating ? 'signature-check' : 'after-ready', code: updateErrorCode(err) } : classifyUpdateError(err, phase)
    const line = `update ${phase} did not complete (next try at the normal interval): ${failure.category} [${failure.code}]`
    if (failure.loud) logger.warn(line); else logger.info(line)
    const stale = downloading
    downloading = null
    if (stale) {
      // The "Downloading in the background" notice is no longer true: correct it where it stands (no new card).
      whenToastListener(() => pushToast({
        severity: 'info', attentionClass: 'release', appUpdate: true, nativeFallback: false, updateOnly: true, attentionKey: stale.noticeKey,
        title: `Update v${stale.version} not downloaded`,
        detail: 'The download did not finish. Workspace will try again later.',
      }))
    }
    if (!failure.loud) return
    pushToast(failure.category === 'integrity'
      ? { severity: 'warn', title: 'Update could not be verified', detail: 'An update could not be verified and was not installed. Workspace will try again later.', ttlMs: 6_000 }
      : { severity: 'warn', title: 'Update not installed', detail: 'An update could not be downloaded and checked, so it was not installed. Workspace will try again later.', ttlMs: 6_000 })
  }
  autoUpdater.on('error', failed)

  if (manualUpdates) {
    logger.info(mode === 'manual' ? 'public updates disabled for personal/test builds'
      : UPDATE_FEED_PLATFORMS.includes(process.platform) ? 'no update feed in this build (not packed by dist:public)'
        : `no update feed for ${process.platform} yet (the public feed serves macOS only); updates are manual`)
    return
  }
  // 560: the public counter needs the app version, never the library's persistent staging ID.
  // An empty override suppresses that ID in electron-updater's computeFinalHeaders.
  autoUpdater.requestHeaders = {
    ...autoUpdater.requestHeaders,
    'User-Agent': `Hormesis Workspace/${app.getVersion()}`,
    'x-user-staging-id': '',
  }
  let firstRun = false
  try { firstRun = claimFirstUpdateCheck(app.getPath('userData')) } catch { /* No persisted claim, no count. */ }
  if (firstRun) autoUpdater.requestHeaders['X-Hormesis-First-Run'] = '1'
  const clearFirstRun = () => { delete autoUpdater!.requestHeaders!['X-Hormesis-First-Run'] }
  // Clear before the library starts downloading; only the feed check gets the marker.
  autoUpdater.on('update-available', clearFirstRun)
  autoUpdater.on('update-not-available', clearFirstRun)
  autoUpdater.on('error', clearFirstRun)
  let checking = false
  const check = async () => {
    // 592: no `updateReady` here. A copy with an update ready keeps asking the feed: that GET is how the public counter
    // sees running copies (lane 590 found every open copy silent after a release). It downloads nothing then. A download
    // would hand a new candidate to the native updater (Squirrel) that holds the verified one, and "Restart now" would
    // point at an unsettled updater (592 r1 review). A newer version is fetched by the launch after the restart.
    if (checking || validating) return
    checking = true
    try {
      autoUpdater!.autoDownload = !updateReady
      const result = await autoUpdater!.checkForUpdates()
      if (updateReady && result?.isUpdateAvailable && String(result.updateInfo.version) !== readyVersion) {
        logger.info(`update v${result.updateInfo.version} is on the feed; v${readyVersion} stays the one offered until restart`)
      }
      // checkForUpdates resolves before the background download finishes.
      await result?.downloadPromise
    } catch (err) {
      // The updater emits 'error' before it rejects, and that handler dealt with it; do it here only if it did not.
      if (reported !== err) failed(err)
    } finally { clearFirstRun(); checking = false; downloading = null }
  }
  const timer = setInterval(() => { void check() }, UPDATE_CHECK_INTERVAL_MS)
  timer.unref?.()
  app.on('will-quit', () => clearInterval(timer))
  await check()
}

/** The TOAST_ACTION IPC handler: registered actions first (toast-actions.ts),
 *  then the updater's own. Restart and install go through the teardown guard
 *  (restart-resume/teardown-intent.ts), never app.exit: the guard lists the
 *  agents and graph runs a restart would cut off and can wait for them. */
function registerToastActionDispatcher(updater: () => typeof import('electron-updater').autoUpdater | null, manualUpdates: boolean): void {
  ipcMain.handle(
    IPC.TOAST_ACTION,
    (e, params: { toastId: string; action: string }) => {
      // 438 r2: a Needs-you clearing action answers with what its handler really did ({ ok: false, reason } included).
      // 439 s1 r2: the event goes along, so a sender-checked action (a secret's Allow / Enter / Decline) can verify that
      // it came from the app's own top frame before it acts for the human.
      const taken = runToastAction(params.action, params.toastId, e)
      if (taken) return taken
      const autoUpdater = updater()
      if (params.action === 'restart-and-install' && !manualUpdates && autoUpdater) {
        // 592 r2: decided again when the install runs (at will-quit, after the busy-agent guard, maybe much later): only
        // a verified update with nothing in flight is installed. Otherwise this throws and will-quit quits uninstalled.
        requestUpdateInstall(() => {
          const settled = updater()
          if (!settled) throw new Error('no verified update is settled for install')
          settled.quitAndInstall(false, true)
        })
      } else if (params.action === 'relaunch-app') {
        // Fired by the theme-toggle toast in the renderer. Claude reads its
        // theme once at startup, exposes no signal/escape to re-detect, and
        // its `/theme` is picker-only — a full relaunch is the only way to
        // re-spawn running panes with the new COLORFGBG/--settings.
        try {
          requestRelaunch()
        } catch (err) {
          logger.error('relaunch failed:', err)
        }
      } else if (params.action.startsWith('accounts-auto-undo:')) {
        // "Undo" on an automatic-move toast: move that batch back.
        const batchId = params.action.slice('accounts-auto-undo:'.length)
        void import('./accounts/autoswitch-host')
          .then((m) => m.autoSwitch().undo(batchId))
          .then((n) => pushToast({ severity: 'info', title: n > 0 ? `↶ ${n} agent${n === 1 ? '' : 's'} moved back` : 'Nothing to move back', ttlMs: 5000 }))
          .catch((err) => logger.error('accounts auto-undo failed:', err))
      } else if (params.action === 'retheme-agent-panes') {
        // Fired by the theme-switch toast: restart every claude/codex pane so
        // each respawns with the CURRENT theme (deferred autocommand re-reads
        // COLORFGBG at trigger). Lighter than a full app relaunch — non-agent
        // panes and app state are untouched.
        try {
          const n = tabStore.restartAgentPanes()
          pushToast({
            severity: 'info',
            title: n > 0 ? `Re-themed ${n} agent pane${n === 1 ? '' : 's'}` : 'No agent panes to re-theme',
            ttlMs: 3500,
          })
        } catch (err) {
          logger.error('retheme-agent-panes failed:', err)
        }
      }
      // Other actions are no-ops here — the renderer dismisses the
      // toast locally on any click.
      return { ok: true }
    },
  )
}
