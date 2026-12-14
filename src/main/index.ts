import { installBudgetPriorities } from './services/budget-priority-host'
import { writeFile } from 'fs/promises'
import { stopSecretExecRuns } from './services/secrets/exec-host'
import { FEATURES } from '../shared/feature-flags'
import { app, BrowserWindow, crashReporter, dialog, shell, nativeImage, nativeTheme, powerMonitor, protocol, session } from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import { bootFramesDir, devRendererUrl, guardMainFrame } from './window-safety'
import { initLogger, getLogger } from './services/logger'
import { initDatabase, closeDatabase, getDbPath } from './services/database'
import { registerIpcHandlers } from './ipc/handlers'
import { IPC } from '../shared/ipc-channels'
import { appCommandDirection } from '../shared/app-command'
import { tickEngine } from './services/tick-engine'
import { ptyManager } from './services/pty-manager'
import { agentShortName, decideTeardownAsync, finiteWorkRemaining, teardownNeedsAsking, teardownQuestion as quitQuestion, type BusyAgent, type RunningRun } from './services/quit-guard'
import { describeInstance, quitGuardLine, takeRigQuitConsent, trackQuitCalls, type QuitGuardOutcome, type QuitTrigger } from './services/quit-trigger'
import { armReadyWatchdog, lockOwnerPid, startupStep, stuckLaunchMessage, takeInstanceLock } from './services/startup-watchdog'
import { getRestorePrefsSync, onPerformancePrefsChange, watchSettingsFile } from './services/settings'
import { initializeRestartResumeLaunch, previousLaunchRestoreEvidence, stampRestartResumeQuit, startRestartResume, stopRestartResume } from './services/restart-resume'
import { startAccountTruth, stopAccountTruth } from './services/accounts/account-truth-host'
import { startLoginEvents, stopLoginEvents } from './services/accounts/login-events-host'
import { registerAttentionToastActions } from './services/attention-host'
import { startAttentionPolicy, stopAttentionPolicy } from './services/attention-policy-host'
import { startWidgets, stopWidgets } from './services/widgets/host'
import { startMonitors, stopMonitors } from './services/monitors/host'
import { startHeadroomRouting, stopHeadroomRouting } from './services/accounts/routing-host'
import { startSpreadPlacement } from './services/accounts/placement-host'
import { clearTeardownIntent, currentTeardownIntent, takeRelaunchOnQuit, takeUpdateInstallOnQuit } from './services/restart-resume/teardown-intent'
import { armWaitForRuns, cancelWaitForRuns } from './services/restart-resume/wait-for-runs'
import { listRunsForRestore } from './services/agent-graph/runner'
import { startApiServer, stopApiServer } from './services/api-server'
import { listJudge, startJudgeService, stopJudgeService } from './services/judge-service'
import { startCoordinatorPermissionMaintenance } from './services/permission-coordinator'
import { questionsForOwner, recoverQuestions } from './services/question-coordinator'
import { startPerfMonitor, stopPerfMonitor } from './services/perf-monitor'
import { startWorkspaceHealth, stopWorkspaceHealth } from './services/workspace-health'
import { startHostGovernor, stopHostGovernor } from './services/host-governor'
import { startAgentDialogWatch, startAgentLiveness, stopAgentLiveness } from './services/agent-liveness-wiring'
import { whenToastListener } from './services/toast-listener'
import { startDelegationCloses, stopDelegationCloses } from './services/delegation-close-wiring'
import { restoreSignals, startupScheduler } from './services/startup-scheduler'
import { startupTimeline } from './services/startup-timeline'
import { trackFullScreen } from './services/window-chrome'
import { trafficLightPosition } from '../shared/title-bar'
import { tabStore } from './services/tab-store'
import { accountStore } from './services/accounts/profiles'
import { signInProblem } from './services/accounts/identity-host'
import { legacySignInAction } from './services/accounts/legacy-sign-in'
import { flushInteractions } from './services/agent-interactions'
import { startInteractionRecovery, stopInteractionRecovery } from './services/interaction-startup'

import { flushAutoReplies } from './services/agent-auto-reply'
import { flushThroughputHistoryOnQuit } from './services/agent-activity/throughput-history'
import { flushAll as flushScrollback, flushAllSync as flushScrollbackSync, pruneOrphans as pruneScrollbackOrphans } from './services/scrollback-journal'
import { pushToast, founderView, founderAsks } from './services/toast'
import { registerToastAction } from './services/toast-actions'
import { offerWorktreeMergesWhenListening, recoverWorktreeMergesAtStart, registerWorktreeMergeActions } from './services/worktree-project-host'
import { syncClaudeSkill } from './services/claude-skill-sync'
import { installIntoClaude } from './services/claude-config'
import { apiPort, isSecondaryInstance, mayInstallGlobalConfig, secondaryInstanceProblem } from './services/instance'
import { setHistoryScopeRoots } from './services/history-scope'
import { installIntoCodex } from './services/codex-config'
import { installIntoAntigravity, isAntigravityPresent } from './services/antigravity-config'
import { adoptExistingInstall, hasGlobalConfigConsent, installGlobalConfigConsentGate } from './services/global-config-consent'
import { getApiKey } from './services/api-auth'
import { makeKeptCopiesPrivate } from './services/config-backup'
import { registerHwFileProtocol } from './services/hw-file-protocol'
import { registerHwSurfaceProtocol } from './services/hw-surface-protocol'
import { cspHeadersFor } from './services/csp-headers'
import { APP_USER_MODEL_ID, ensureWindowsToastIdentity } from './services/windows-app-identity'
import { formatShortcut } from '../shared/shortcuts'
// startTaskSync intentionally not imported in simplified mode — re-add
// alongside the `startTaskSync()` call below when the kanban returns.
import { stopTaskSync } from './services/task-sync'
import {
  loadWindowState,
  trackWindowState,
  applyWindowState,
} from './services/window-state'
import { startGraphScheduler, stopGraphScheduler } from './services/agent-graph/scheduler'
import { startPermaSupervisor, stopPermaSupervisor } from './services/perma-agents/host'
import { startScratchGc, stopScratchGc } from './services/scratch-gc/host'
import { startDiskKeeper, stopDiskKeeper } from './services/disk-keeper-host'
import { startLanes, stopLanes } from './services/lanes/host'
import { startPulse, stopPulse } from './services/pulse/host'
import { getDb, domains } from './services/database'
import { installFolderTrustLive } from './services/accounts/folder-trust-host'
import { backfillFolderTrust, seedHumanProjects } from './services/accounts/folder-trust'
import { installSilentWindows } from './services/silent-mode'
import { isNotNull } from 'drizzle-orm'

// Capture native crashes (V8 OOM, segfaults in node-pty / better-sqlite3,
// GPU process death) and dump minidumps to the userData crashpad dir.
// In dev we also log to console; in production we'll wire a submitURL
// when we set up the crash-collection backend.
crashReporter.start({
  productName: 'HormesisWorkspace',
  companyName: 'Hormesis Labs',
  // No submitURL yet — minidumps land at userData/Crashpad/pending until
  // an uploader is configured. Setting submitURL later is one line.
  uploadToServer: false,
  ignoreSystemCrashHandler: false,
})

// Set the display name BEFORE app.whenReady() so the macOS menu bar
// shows "Hormesis Workspace" instead of "Electron" in dev. We pin the
// userData path explicitly first because app.setName() also drives the
// default userData dir — without the pin, the rename would orphan our
// existing data at userData/hormesis-workspace/.
//
// Tests can override userData via HORMESIS_USERDATA_OVERRIDE so each
// Playwright run starts with a clean DB / scrollback / settings dir.
// 553: HW_SILENT=1 (rigs, tests) mutes every window, so no instance but the founder's makes a sound.
installSilentWindows(app)

const userDataOverride = process.env.HORMESIS_USERDATA_OVERRIDE
if (userDataOverride) {
  app.setPath('userData', userDataOverride)
  // A test or replay instance logs under its own userData, never into the
  // real app's ~/Library/Logs main.log (which is the founder's evidence).
  app.setPath('logs', join(userDataOverride, 'logs'))
} else {
  app.setPath('userData', join(app.getPath('appData'), 'hormesis-workspace'))
}
app.setName('Hormesis Workspace')

// Windows attributes toasts to an AppUserModelID, not to the running exe, and
// prints whatever name/logo that AUMID is registered under. Left at Electron's
// default (`electron.app.Electron`) every notification we raise reads
// "Electron" with the atom icon. Claiming our own id has to happen before the
// first Notification — the shell caches the process's AUMID. The other half
// (teaching the shell what this id looks like) is ensureWindowsToastIdentity,
// called after ready. Guarded because the method is Windows-only.
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_USER_MODEL_ID)
}

initLogger()
const logger = getLogger('main')

let mainWindow: BrowserWindow | null = null
// Set once teardown begins so the render-process-gone handler doesn't try to
// reload a renderer we're intentionally tearing down (which would race the
// quit and could re-spawn a black window mid-shutdown).
let isQuitting = false
// Set once the user has confirmed quitting past the "agents are still working"
// guard, so the second app.quit() (which we fire after the confirm) skips it.
let quitConfirmedDespiteBusy = false
// OS session termination is not a user quit: save through the normal teardown,
// but never ask for consent (including when a Cmd-Q sheet is already open).
let sessionEnding = false
let teardownDialogAbort: AbortController | null = null
// 654: a rig's secondary instance is launched with quit consent (HORMESIS_RIG_QUIT_CONSENT=1): it never asks. Read once
// here and removed from the env; the primary (the founder's app) ignores it. quit-trigger.ts has the why.
const rigQuitConsent = takeRigQuitConsent(process.env)
// 654: every app.quit() caller is noted for the length of the call, so a quit can say what started it.
const quitCalls = trackQuitCalls(app)
// Timestamp of the last auto-reload, to throttle renderer crash-loops.
let lastRendererReloadAt = 0

// The app icon — built from the Hormesis Sigil at resources/icon.{svg,png,icns}.
// In dev (running unpackaged), the dock icon is the Electron default unless we
// override it via app.dock.setIcon. In production, electron-builder picks up
// resources/icon.icns automatically.
function getIconPath(): string {
  // resources/ lives at the repo root; from dist/main/index.js that's two up.
  // Use the PNG for cross-platform BrowserWindow icon support; macOS dock uses
  // the .icns separately.
  return join(__dirname, '../../resources/icon.png')
}

function createWindow(): void {
  // Size/position from the last run, clamped onto a display that still exists —
  // a saved rect can point at an unplugged monitor, which would open the window
  // somewhere unreachable. Falls back to 1400x900 with OS placement.
  const savedWindowState = loadWindowState()
  mainWindow = new BrowserWindow({
    ...savedWindowState,
    minWidth: 800,
    minHeight: 600,
    show: false,
    // macOS 26 "Tahoe" (Liquid Glass) note: this window keeps the legacy
    // opaque-dark posture on purpose. `titleBarStyle: 'hiddenInset'` +
    // `trafficLightPosition` still lay out correctly under Tahoe (the traffic
    // lights just render in the new pill), so they're unchanged. We deliberately
    // DO NOT set `vibrancy`/`transparent`: the renderer paints a fully opaque
    // dark theme edge-to-edge, so a translucent material would be painted over
    // (wasted GPU work) or, worse, bleed through at the chrome edges and fight
    // the theme. `backgroundColor` stays opaque to avoid a white flash on show.
    titleBarStyle: 'hiddenInset',
    // 376: centred on the top row's centre line (shared/title-bar.ts), not a number of its own.
    trafficLightPosition: trafficLightPosition(),
    backgroundColor: '#0F0F0E',
    icon: getIconPath(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // Enable <webview> so the in-app Browser view (right-side panel) can
      // host a real web page in an isolated guest. The tag stays unused unless
      // a Browser pane is opened; each guest runs in its own process.
      webviewTag: true,
      // Keep backgroundThrottling at its default (true) — disabling it kept
      // the renderer fully alive but burned CPU/battery when the user wasn't
      // looking. The "history wipes on sleep" symptom is now handled
      // downstream: TerminalPane detects a renderer remount of a still-live
      // session (via the autocommand-already-fired signal) and replays the
      // on-disk journal back into the pane.
    },
  })

  // Auto theme tracking. The renderer's `prefers-color-scheme` matchMedia
  // listener proved unreliable across Electron versions — drive it from main
  // instead. `themeSource = 'system'` is the default, set explicitly so
  // shouldUseDarkColors reflects the OS, and 'updated' fires on every macOS
  // light↔dark flip. The renderer re-applies only when it's in 'auto' mode.
  nativeTheme.themeSource = 'system'
  nativeTheme.on('updated', () => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(IPC.OS_THEME_UPDATED, { dark: nativeTheme.shouldUseDarkColors })
      }
    }
  })

  // Defense-in-depth for the in-app Browser <webview>: now that webviewTag is
  // enabled, enforce the safe guest posture from main rather than trusting the
  // renderer to never set it. Strip any preload and force nodeIntegration off
  // on every attached guest, so a web page (which loads arbitrary URLs) can
  // never reach Node or the workspace bridge even if the markup is tampered.
  mainWindow.webContents.on('will-attach-webview', (_e, webPreferences) => {
    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
  })

  // 419: a mouse's back/forward reaches Windows and Linux as app-command (macOS never fires it). Main never navigates the
  // window: it relays the direction and the renderer routes it like a thumb-button press (the map's own history over
  // the map, the tab stack elsewhere).
  mainWindow.on('app-command', (_e, command) => {
    const dir = appCommandDirection(command)
    if (dir) mainWindow?.webContents.send(IPC.WINDOW_APP_COMMAND, dir)
  })

  // Pipe renderer console through electron-log so it persists to disk.
  // Electron 35+ changed this event's shape: the listener now receives a
  // single `details` object whose `level` is a STRING ('debug' | 'info' |
  // 'warning' | 'error') — the old positional (event, level:number, message,
  // line, sourceId) form is deprecated. Read off the details object.
  const rendererLog = getLogger('renderer')
  mainWindow.webContents.on('console-message', (details) => {
    const { level, message, lineNumber, sourceId } = details
    const source = sourceId ? sourceId.split('/').pop() : ''
    const text = `${message} (${source}:${lineNumber})`
    if (level === 'error') rendererLog.error(text)
    else if (level === 'warning') rendererLog.warn(text)
    else if (level === 'debug') rendererLog.debug(text)
    else rendererLog.info(text)
  })

  // Surface renderer crashes / kills with the actual reason. Without this,
  // a sleep-induced renderer restart was invisible (xterm scrollback just
  // "disappeared"). Now we know whether the GPU process died (crashed),
  // Chromium decided to swap it (oom / killed), etc.
  // Busy-agent guard at the WINDOW level, not just at before-quit.
  //
  // Closing the window destroys the renderer immediately; the quit guard then
  // ran with no window left, so cancelling had to build a NEW one — and a fresh
  // renderer remounts every pane and replays every journal. That is the whole
  // of "I cancel the shutdown and everything restarts": nothing actually
  // restarted except the entire UI process. Confirming HERE means a cancel
  // leaves the live window (and its 35 mounted panes) completely untouched.
  //
  // Proceeding sets quitConfirmedDespiteBusy, so before-quit doesn't ask again.
  // Windows does not emit powerMonitor shutdown or the OS-driven quit events.
  // Query gives us the earliest save opportunity; session-end is the fallback.
  if (process.platform === 'win32') {
    mainWindow.on('query-session-end', endWindowsSession)
    mainWindow.on('session-end', endWindowsSession)
  }
  mainWindow.on('close', (e) => {
    if (sessionEnding || isQuitting || quitConfirmedDespiteBusy) return
    if (!teardownNeedsAskingNow()) return
    // 232: held, then asked on a sheet (the main thread stays live); "Quit" records consent and closes again.
    e.preventDefault()
    const win = mainWindow
    void askTeardownWithBusyAgents({ kind: 'window-close' }).then((proceed) => { if (proceed && win && !win.isDestroyed()) win.close() })
  })

  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    logger.warn(
      `[renderer] process gone — reason=${details.reason} exitCode=${details.exitCode}`,
    )
    pushToast({
      severity: 'warn',
      title: 'Terminal display reset',
      // kbd() (the renderer's shortcut formatter) can't run here in main — no
      // navigator — so use the shared formatter with process.platform to avoid
      // showing Mac glyphs on Windows/Linux.
      detail: `Renderer ${details.reason}. Open ${formatShortcut('⌘⇧↑', process.platform === 'darwin')} in any pane to see the on-disk history.`,
      ttlMs: 8000,
    })
    // Auto-recover the black/empty window. A dead render process leaves the
    // BrowserWindow showing nothing — without an explicit reload it just sits
    // there black forever. `clean-exit` is an intentional teardown (we're
    // quitting), so don't fight it; everything else (crashed/oom/killed) we
    // try to reload. A short throttle prevents a crash-loop from pinning the
    // CPU reloading a renderer that dies on every boot.
    if (details.reason === 'clean-exit' || isQuitting) return
    // Log LOUDLY. A silent reload is indistinguishable from "the workspace
    // randomly reset": panes remount, journals replay from the top, and the
    // user sees the original spawn command instead of recent output. Every
    // one of those reports traced back to here, with nothing in the log to
    // say so. `oom` / `crashed` here means the renderer is being killed —
    // usually memory pressure — and no amount of UI tuning fixes that.
    logger.error(
      `[renderer] render process gone (reason=${details.reason}, exitCode=${details.exitCode}) — ` +
        `reloading. Panes will remount and replay scrollback; this looks like a workspace reset.`,
    )
    const now = Date.now()
    const since = now - lastRendererReloadAt
    if (since < 3000) {
      logger.warn('[renderer] reload throttled — crash loop suspected, leaving window as-is')
      return
    }
    lastRendererReloadAt = now
    try {
      mainWindow?.webContents.reload()
    } catch (err) {
      logger.warn(`[renderer] auto-reload failed: ${err}`)
    }
  })

  // Clear the reference once the window is destroyed. Without this, `mainWindow`
  // keeps pointing at a dead BrowserWindow, so every `!mainWindow` guard (e.g.
  // in the second-instance handler) reads it as "alive" and then throws
  // "Object has been destroyed" the moment it touches a method. This turned a
  // closed window into a headless zombie that held the single-instance lock and
  // blocked every relaunch.
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  // Persist size/position from here on. Maximized and fullscreen are re-applied
  // rather than passed as bounds — BrowserWindow options can't express them,
  // and the saved rect is deliberately the NORMAL (un-maximized) one so
  // un-maximizing after a restart returns to the size the human chose.
  applyWindowState(mainWindow, savedWindowState)
  trackWindowState(mainWindow)
  trackFullScreen(mainWindow)

  mainWindow.on('ready-to-show', () => {
    startupTimeline().mark('window: ready-to-show (painted)')
    mainWindow?.show()
    // Boot recording for the startup-priority replay rig (tools/startup/
    // replay-boot.sh --record): this window's own frames, 2/s for 30 s, into
    // the rig folder. Dev runs only: a packaged app never records (SEC-H1, window-safety.ts).
    const framesDir = bootFramesDir(process.env, app.isPackaged)
    if (framesDir) {
      let n = 0
      const t = setInterval(() => {
        const win = mainWindow
        if (!win || win.isDestroyed() || n >= 60) { clearInterval(t); return }
        const at = Date.now()
        void win.webContents.capturePage().then((img) => writeFile(join(framesDir, `${String(n++).padStart(4, '0')}-${at}.png`), img.toPNG())).catch(() => undefined)
      }, 500)
    }
    // DevTools no longer auto-opens — toggle with Cmd+Option+I.
    // Set HORMESIS_OPEN_DEVTOOLS=1 to opt back in for a session.
    if (is.dev && process.env.HORMESIS_OPEN_DEVTOOLS === '1') {
      mainWindow?.webContents.openDevTools({ mode: 'bottom' })
    }
  })

  // Open external links in browser — but only safe schemes. Untrusted content
  // (e.g. rendered GitHub issue bodies) must never hand file:/custom-scheme/
  // javascript: URLs to shell.openExternal, which would launch them via the OS.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const proto = new URL(url).protocol
      if (proto === 'http:' || proto === 'https:' || proto === 'mailto:') {
        void shell.openExternal(url)
      }
    } catch {
      /* unparseable URL → ignore */
    }
    return { action: 'deny' }
  })

  // SEC-H3: the main frame (it holds the preload bridge) only ever shows the app document; a link or script that tries
  // to leave it is stopped, and a web or mail link opens in the browser instead (window-safety.ts).
  const devUrl = devRendererUrl(process.env, is.dev)
  if (is.dev && process.env.ELECTRON_RENDERER_URL && !devUrl) logger.warn('[window] ELECTRON_RENDERER_URL is not an http(s) URL: loading the packaged renderer file')
  const indexFile = join(__dirname, '../renderer/index.html')
  guardMainFrame(mainWindow.webContents, { indexFile, devUrl }, {
    openExternal: (url) => { void shell.openExternal(url) },
    log: (msg) => logger.warn(msg),
  })

  // Dev: load from vite dev server. Prod: load built files.
  if (devUrl) {
    mainWindow.loadURL(devUrl)
  } else {
    mainWindow.loadFile(indexFile)
  }
}

// Bring the app to the foreground, rebuilding the window if it's gone. The
// window can be destroyed while the process lives on (e.g. the user closes it
// but cancels the agent-busy quit guard), so callers must never assume
// `mainWindow` is still alive — reach for this helper instead of poking the
// window directly.
/**
 * "Quit Hormesis Workspace?" (243) Shared by the window-close guard and the before-quit guard so the two can
 * never drift, and so confirming once covers the whole teardown. Decision logic lives in services/quit-guard.ts
 * (tested); this is the wiring. `teardownCutoff` is what a teardown would cut off now; `askTeardownWithBusyAgents`
 * asks (a sheet, 232) and resolves true when teardown may proceed.
 */
function teardownCutoff(): { busy: BusyAgent[]; runs: RunningRun[] } {
  // Name the panes. The dialog used to say how many and never which, so a
  // human who could see nothing working had no way to check the count \u2014 which
  // is how #102 reached the founder as a report rather than as a glance.
  //
  // COUNT ONLY WHAT THE HUMAN CAN SEE. This guard and the status bar were
  // counting different populations: the guard walks every PTY session main
  // holds, while the status bar (TERMINAL_AGENT_PANES) walks
  // tabStore.listActiveClaudePanes() \u2014 sessions that still have a pane. A PTY
  // that outlives its pane is therefore "busy" here and invisible everywhere
  // else, which is exactly the reported symptom: a quit dialog naming 4 running
  // agents while the bar reads 0 working, with no pane to go look at.
  //
  // An agent with no pane is not a reason to refuse to quit. The human cannot
  // watch it, steer it, or take it over; blocking teardown on it just makes the
  // dialog un-actionable. So orphans are dropped from the decision \u2014 but they
  // are a LEAK (a PTY whose pane went away should have been killed with it), so
  // they are logged rather than silently swallowed. A rising count here is the
  // signal that pane teardown is dropping sessions somewhere.
  // listActiveClaudePanes() is the SAME call TERMINAL_AGENT_PANES feeds the
  // status bar from, so passing it as the `only` filter makes the two counts
  // agree by construction instead of by coincidence.
  const visible = tabStore.listActiveClaudePanes()
  // 243: the agent's name as Home shows it, not its tab's title ("Orchestrator · builds + fixes, BIG LEAD").
  const paneBySession = new Map(visible.map((p) => [p.sessionId, p]))
  const busy = ptyManager.getBusyAgents(visible.map((p) => p.sessionId)).map((a) => {
    const pane = paneBySession.get(a.sessionId)
    return { ...a, name: pane ? agentShortName({ displayName: pane.displayName, identityName: pane.agentIdentity?.name }) : undefined }
  })
  const orphanCount = ptyManager.getBusyAgents().length - busy.length
  if (orphanCount > 0) {
    logger.warn(
      `quit guard: ${orphanCount} busy agent(s) have no pane \u2014 their PTYs outlived ` +
        `their panes and are not blocking quit. A rising count means pane teardown ` +
        `is leaking sessions.`,
    )
  }
  return { busy, runs: runsInFlight() }
}

/** Whether a quit / window close has anything to ask about right now (visible busy agents or runs in flight, no consent
 *  yet — the human's Quit, or a rig's launch-time consent, 654). */
function teardownNeedsAskingNow(): boolean {
  return teardownNeedsAsking({ ...teardownCutoff(), alreadyConfirmed: quitConfirmedDespiteBusy || rigQuitConsent, sessionEnding })
}

/** 654: what started this quit. Read at the top of before-quit, while Electron is still inside any app.quit() call. */
function quitTriggerNow(): QuitTrigger {
  if (sessionEnding) return { kind: 'session-end' }
  const call = quitCalls.current()
  if (call) return { kind: 'app-quit', caller: call.caller, intent: currentTeardownIntent().label }
  return { kind: 'native', appInFront: BrowserWindow.getFocusedWindow() != null }
}

/** 654: the quit guard's one line — what it did, what started the quit, and which instance this is. */
function logQuitGuard(outcome: QuitGuardOutcome, trigger: QuitTrigger, busy: number, runs: number): void {
  try {
    const instance = describeInstance({ pid: process.pid, secondary: isSecondaryInstance(), rigQuitConsent, apiPort: apiPort(), userData: app.getPath('userData'), packaged: app.isPackaged })
    logger.info(quitGuardLine({ outcome, trigger, instance, busy, runs }))
  } catch (err) { logger.warn(`quit guard: could not log the quit's trigger: ${err}`) }
}

/** 654: the line for a quit that goes ahead without asking. Counts without names (no orphan warning: the guard's own
 *  check already wrote it), and says when a rig's consent is what skipped a question. */
function logQuitNotAsked(trigger: QuitTrigger): void {
  if (sessionEnding) { logQuitGuard('session-end', trigger, 0, 0); return }
  let busy: BusyAgent[] = [], runs: RunningRun[] = []
  try { busy = ptyManager.getBusyAgents(tabStore.listActiveClaudePanes().map((p) => p.sessionId)); runs = runsInFlight() } catch { /* counts are best-effort */ }
  const skipped = rigQuitConsent && teardownNeedsAsking({ busy, runs, alreadyConfirmed: false })
  logQuitGuard(skipped ? 'rig-consent' : 'nothing-to-ask', trigger, busy.length, runs.length)
}

/** 232: the window the question is a SHEET on — so the main thread stays live while it waits (a synchronous modal held
 *  the single-instance lock, and a relaunch hung invisibly behind it). Brought forward if it was minimised or hidden. */
function teardownDialogParent(): BrowserWindow | null {
  const w = mainWindow && !mainWindow.isDestroyed() ? mainWindow : BrowserWindow.getAllWindows().find((x) => !x.isDestroyed()) ?? null
  if (!w) return null
  if (w.isMinimized()) w.restore()
  if (!w.isVisible()) w.show()
  return w
}

/** One busy-agent question at a time: a second quit or close while it is open waits on the same answer. */
let teardownQuestion: Promise<boolean> | null = null
function askTeardownWithBusyAgents(trigger: QuitTrigger): Promise<boolean> {
  if (sessionEnding) return Promise.resolve(true)
  teardownQuestion ??= confirmTeardownWithBusyAgents(trigger).finally(() => { teardownQuestion = null; teardownDialogAbort = null })
  return teardownQuestion
}

async function confirmTeardownWithBusyAgents(trigger: QuitTrigger): Promise<boolean> {
  const { busy, runs } = teardownCutoff()
  // Graph runs still scheduling are counted with the agents (D44): a restart
  // cuts every node mid-turn. The intent (quit / restart-to-install) words
  // the title and buttons, and "Quit when … finish" performs that same intent
  // once the finite work is done (restart-resume/wait-for-runs.ts). 243: it is
  // offered, and waits, only for replies and one-shot runs — a scheduled run
  // never finishes, so waiting on it would never quit.
  const intent = currentTeardownIntent()
  let waitsFor = ''
  const { proceed, consentGiven, wait } = await decideTeardownAsync({
    busy,
    runs,
    alreadyConfirmed: quitConfirmedDespiteBusy || rigQuitConsent,
    sessionEnding,
    ask: async (rows, inFlight) => {
      logQuitGuard('asking', trigger, rows.length, inFlight.length)
      const q = quitQuestion(rows, inFlight, { intent: intent.label, autoContinue: getRestorePrefsSync().autoContinueInterrupted })
      waitsFor = q.waitsFor
      const options = { type: 'warning' as const, buttons: q.buttons, defaultId: q.defaultId, cancelId: q.cancelId, message: q.message, detail: q.detail }
      const parent = teardownDialogParent()
      teardownDialogAbort = new AbortController()
      const dialogOptions = { ...options, signal: teardownDialogAbort.signal }
      const { response: chosen } = parent ? await dialog.showMessageBox(parent, dialogOptions) : await dialog.showMessageBox(dialogOptions)
      const said = chosen === q.proceedId ? 'proceed' : chosen === q.waitId ? 'wait' : 'cancel'
      logger.info(`quit guard: the human chose ${said}${sessionEnding ? ' (the OS was already ending the session)' : ''}`)
      return said
    },
  })
  // An aborted sheet resolves as Cancel; a previously clicked Wait can also
  // settle after shutdown began. Neither may delay or revive this session.
  if (sessionEnding) return true
  if (consentGiven) quitConfirmedDespiteBusy = true
  if (wait) {
    const finiteWorkNow = () => finiteWorkRemaining(ptyManager.getBusyAgents(tabStore.listActiveClaudePanes().map((p) => p.sessionId)), runsInFlight())
    armWaitForRuns({
      isQuiet: () => finiteWorkNow() === '',
      describe: () => finiteWorkNow() || 'nothing',
      perform: () => { quitConfirmedDespiteBusy = true; intent.perform() },
      // "Keep working": the restart is off the table until asked for again.
      onCancel: () => clearTeardownIntent(),
      notify: (text, actions) => {
        pushToast({
          severity: 'info',
          title: `${intent.label === 'restart' ? 'Restarting' : 'Quitting'} when ${waitsFor} finish`,
          detail: text,
          ttlMs: 0,
          actions: [
            { label: intent.label === 'restart' ? 'Restart now' : 'Quit now', action: 'wait-for-runs:now', accent: true },
            { label: 'Keep working', action: 'wait-for-runs:cancel' },
          ],
        })
        const offNow = registerToastAction('wait-for-runs:now', actions.now)
        const offCancel = registerToastAction('wait-for-runs:cancel', actions.cancel)
        return () => { offNow(); offCancel() }
      },
      log: (line) => logger.info(line),
    })
  } else if (!proceed) {
    clearTeardownIntent()
    cancelWaitForRuns()
  }
  return proceed
}

/** Graph runs still scheduling (not finished, not paused by an earlier
 *  restart), with the nodes in flight — what a quit would cut off. */
function runsInFlight(): RunningRun[] {
  try {
    // A run between nodes (e.g. waiting on a decision) has nothing a quit
    // would cut off; only runs with a node in flight raise the dialog.
    return listRunsForRestore().filter((r) => !r.finished && !r.interrupted && r.running.length > 0).map((r) => ({ runId: r.runId, graph: r.graph, nodes: r.running, scheduled: r.scheduled }))
  } catch (err) {
    logger.warn(`quit guard: could not list graph runs: ${err}`)
    return []
  }
}

function showOrCreateWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

// Single-instance lock. Without this, every `open -a` (Spotlight, Dock,
// reinstall script, etc.) spawns ANOTHER full HW process — we saw 10 piled
// up in the Dock once. The lock makes the second launch hand off to the
// running one (which we re-focus) and exit immediately. Must run BEFORE
// whenReady() so the second-instance's whenReady doesn't trigger any of
// the heavy boot work (DB open, IPC register, MCP install, etc.).
// A secondary instance (demo profile) that could collide with the primary's
// data dir or port stops here, before it takes any lock or opens anything.
const secondaryProblem = secondaryInstanceProblem(process.env, join(app.getPath('appData'), 'hormesis-workspace'))
if (secondaryProblem) {
  console.error(`[instance] refusing to start: ${secondaryProblem}`)
  app.exit(1)
}
// 232: timed and logged. A lock the running holder never answered (it sat in a modal) is handed over after ~20 s, and
// that launch never gets `ready` — so a watchdog turns "no ready" into an alert naming the other instance, then exits.
const instanceLock = takeInstanceLock(() => app.requestSingleInstanceLock(), logger)
if (!instanceLock.got) {
  app.exit(0)
} else {
  const disarmReadyWatchdog = armReadyWatchdog({
    slowLock: instanceLock.slow,
    log: logger,
    onStuck: (waitedMs) => {
      const { title, body } = stuckLaunchMessage(lockOwnerPid(app.getPath('userData')), instanceLock.waitedMs + waitedMs)
      try { dialog.showErrorBox(title, body) } catch (err) { logger.error(`startup: could not show the error box: ${err}`) }
      app.exit(1)
    },
  })
  app.once('ready', () => { disarmReadyWatchdog(); logger.info('startup: Electron ready') })
}

// Register the hw-file:// scheme as "secure + standard + supportFetchAPI"
// BEFORE app.whenReady(). protocol.handle() can only be called after ready,
// but the scheme privileges have to be declared synchronously at module
// load. Without `standard: true`, URLs like `hw-file:///path/to.png` are
// parsed as opaque blobs and the pathname comes out empty. With
// `supportFetchAPI: true`, the renderer can also `fetch()` the same URLs
// (useful for text preview that wants to read the file as a string).
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'hw-file',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true, // enable range requests for video scrubbing
      bypassCSP: false,
    },
  },
  // hw-surface://surface/<id>/<version>: an agent's HTML surface as its own
  // origin with its own CSP header (see hw-surface-protocol.ts). No fetch API:
  // nothing in the renderer needs to read these as text.
  {
    scheme: 'hw-surface',
    privileges: { standard: true, secure: true, supportFetchAPI: false, stream: false, bypassCSP: false },
  },
])

app.on('second-instance', () => {
  // A relaunch handed off to us — surface a window. Recreate it if the previous
  // one was destroyed, so a headless-but-alive process can still be revived by
  // clicking the app again instead of silently swallowing every launch.
  showOrCreateWindow()
})

app.whenReady().then(async () => {
  // F1: no write to the user's Claude/Codex config without their consent —
  // armed before anything (IPC, API, timers) can reach a writer.
  installGlobalConfigConsentGate()
  // RC F1 (Codex #1, #2): before any client, server or install is handed the key: the key file, and the copies Workspace
  // kept of configs that hold it, are owner-only, whatever an earlier version left.
  try {
    getApiKey()
    for (const problem of makeKeptCopiesPrivate()) logger.warn(`kept copy left as it is: ${problem}`)
  } catch (err) { logger.error('making the key and kept copies private failed', err) }
  // 401: our own menu (Electron's default has no Help); Help → Report a bug… works with no window.
  try { (await import('./services/app-menu-host')).installAppMenu() } catch (err) { logger.error('app menu failed', err) }
  // 306 r2 (F4): before any PTY, API route or log line can carry a stored secret, start unlocking the secret store;
  // until it has, output that could carry a value is held or refused (secrets/host.ts beginSecretsRedaction).
  try { (await import('./services/secrets/host')).beginSecretsRedaction() } catch (err) { logger.error('secrets redaction start failed', err) }
  // Register the hw-file:// handler now that the protocol module is live.
  // Hardened against arbitrary-execution (realpath + executable-bit +
  // extension allowlist); see hw-file-protocol.ts for the threat model.
  try {
    registerHwFileProtocol()
    registerHwSurfaceProtocol()
  } catch (err) {
    logger.error('failed to register hw-file:// protocol:', err)
  }

  // Content-Security-Policy — defense-in-depth behind the renderer's own input
  // sanitisation. The load-bearing directive is `script-src 'self'`: it blocks
  // inline scripts AND `javascript:` URIs, so even if some untrusted-content
  // sink were missed, it can't execute code. Everything else is deliberately
  // permissive so it doesn't break the app: 'unsafe-inline' styles (React inline
  // styles + Tailwind), data:/blob:/hw-file: for images/media/PDF iframes, and
  // the loopback API. Skipped ONLY when loading from Vite's dev server (HMR
  // needs inline scripts/eval/ws:); applied on every loadFile path, i.e. the
  // packaged app AND the e2e build — so the e2e suite exercises this policy.
  // SEC-H3: skipped only on the real dev-server branch, never on an environment variable alone.
  if (!devRendererUrl(process.env, is.dev)) {
    // The terminal image decoder uses bundled WASM. Allow compilation of
    // that module without allowing JavaScript eval or inline scripts.
    const csp = [
      "default-src 'self'",
      "script-src 'self' 'wasm-unsafe-eval'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: hw-file:",
      "media-src 'self' blob: hw-file:",
      "frame-src 'self' blob: data: hw-file: hw-surface:",
      "font-src 'self' data:",
      // This instance's own API port: a secondary's renderer may not reach the primary's (F4-r3).
      `connect-src 'self' http://127.0.0.1:${apiPort()} ws://127.0.0.1:${apiPort()}`,
    ].join('; ')
    // A hw-surface:// document keeps the strict policy its protocol handler
    // set; everything else gets the app policy (csp-headers.ts).
    session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
      cb({ responseHeaders: cspHeadersFor(details.url, details.responseHeaders, csp) })
    })
  }

  // Log macOS sleep/wake so we can correlate "history disappeared" with the
  // actual system events. If a render-process-gone fires within a few seconds
  // of `resume`, that's the sleep-wake renderer wipe; if not, something else.
  try {
    // macOS emits this for shutdown, restart and logout. Set the flag before
    // app.quit() reaches before-quit; keep its existing bounded save sequence.
    powerMonitor.on('shutdown', () => {
      sessionEnding = true
      // OS termination supersedes an open restart sheet or deferred restart.
      clearTeardownIntent()
      cancelWaitForRuns()
      teardownDialogAbort?.abort()
      app.quit()
    })
    powerMonitor.on('suspend', () => logger.info('[power] system suspending'))
    powerMonitor.on('resume', () => logger.info('[power] system resumed'))
    // 362: a locked screen is looking away: notices about the pane on screen alert again (toast.ts founderView).
    powerMonitor.on('lock-screen', () => { logger.info('[power] screen locked'); founderView.setLocked(true) })
    powerMonitor.on('unlock-screen', () => { logger.info('[power] screen unlocked'); founderView.setLocked(false) })
  } catch (err) {
    logger.warn('powerMonitor wire-up failed', err)
  }

  // macOS dock icon override (dev only — production gets it from the bundle).
  if (process.platform === 'darwin' && app.dock) {
    try {
      const iconPath = getIconPath()
      const image = nativeImage.createFromPath(iconPath)
      if (!image.isEmpty()) app.dock.setIcon(image)
    } catch (err) {
      logger.warn('Failed to set dock icon', err)
    }
  }

  // Hydrate the settings cache from disk BEFORE the tab restore below: the
  // restore reads getSessionStateSync() to eager-start the focused tab's
  // agents, and pushToast's synchronous prefs lookup wants real data on the
  // first tick. One small JSON read — awaiting it costs ~a millisecond.
  // 232: every awaited step before the database is timed and logged, and skipped (logged by name) if it stalls.
  await startupStep('settings cache', () => import('./services/settings').then((m) => m.warmSettingsCache()), logger)

  await startupStep('Claude plan-usage sync', () => import('./services/claude-plan-usage-ipc').then(m => m.claudePlanUsageControl.syncOnBoot()), logger)

  // Kick a background login-env capture for the fast-shell path: this boot's
  // fleet uses the cache from the PREVIOUS boot (or full login shells on the
  // very first run); this refresh serves late spawns and the next boot.
  void import('./services/login-env')
    .then((m) => m.refreshLoginEnvCache())
    .catch(() => undefined)

  try {
    // Initialize database
    initDatabase()
    logger.info('Database initialized at', getDbPath())
    // F4c: in a secondary instance, transcript history is limited to its own registered project folders.
    setHistoryScopeRoots(() => getDb().select({ path: domains.projectPath }).from(domains).all().map((d) => d.path))
    // 545: before the tab store restores any pane. 577: the seed reads the accounts before anything new is written to them.
    installFolderTrustLive()
    seedHumanProjects()
    backfillFolderTrust()
  } catch (err) {
    // The database is load-bearing — without it the tab store can't
    // hydrate, all writes throw, the app is in undefined state. Fail
    // loudly instead of silently proceeding with a broken store.
    logger.error('Database init FAILED — cannot continue', err)
    const message = err instanceof Error ? err.message : String(err)
    dialog.showErrorBox(
      'HormesisWorkspace — database error',
      `Could not open the workspace database at:\n\n${getDbPath()}\n\n${message}\n\n` +
        `The app cannot continue. Check disk permissions, restore from a backup if you have one, ` +
        `or delete the file to start fresh (you will lose tab + project state).`,
    )
    app.exit(1)
    return
  }

  // Consume the previous launch even if the later resume scan finds nothing.
  initializeRestartResumeLaunch()

  // Startup scheduler (startup-priority): the persisted signals the restore
  // orders by — open handoffs and open graph nodes — from two small JSON
  // stores. Bounded: if they take longer than 400 ms the restore goes without
  // them (every pane still restores, just in the default order).
  try {
    const signals = await Promise.race([
      (async () => {
        const [{ interactions }, runner] = await Promise.all([import('./services/agent-interactions'), import('./services/agent-graph/runner')])
        await runner.restoreRunHistory().catch(() => undefined)
        return restoreSignals(await interactions().list(), runner.runHealthSnapshot(), Date.now())
      })(),
      new Promise<null>((r) => setTimeout(() => r(null), 400)),
    ])
    // 265: the previous launch's own stamp (synchronous, already read) says who was mid-turn at quit.
    const quit = previousLaunchRestoreEvidence()
    const merged = { ...(signals ?? { needsYou: new Set<string>(), graphOpen: new Set<string>() }), ...(quit ? { liveAtQuit: quit.live ?? new Set<string>(), workingAtQuit: quit.working, turnCut: quit.turnCut, queuedAtQuit: quit.queued, quitAt: quit.quitAt } : {}) }
    tabStore.setRestoreSignals({ ...merged, liveAtQuit: merged.liveAtQuit ?? new Set<string>() })
    startupTimeline().mark(`restore signals: ${signals ? `${signals.needsYou.size} needs-you, ${signals.graphOpen.size} graph-open, ${signals.graphRunning?.size ?? 0} graph-running` : 'not ready in 400 ms, default order'}; quit stamp: ${quit ? `${quit.working.size} working, ${quit.turnCut.size} turn-cut` : 'none (no valid previous launch)'}`)
  } catch (err) {
    logger.warn('restore signals unavailable', err)
  }

  let restoreFailures: number | null = null
  try {
    // Hydrate the authoritative tab store from SQLite BEFORE IPC handlers
    // register (so the first `tabs:snapshot` invoke from the renderer has
    // data ready to return).
    tabStore.init()
    installBudgetPriorities()
    startupTimeline().mark('tabs hydrated')
    // Every leaf hydrated from the DB has a sessionId pointing at a PTY
    // that died with the previous process. Walk the trees, spawn fresh
    // PTYs, and rewrite the sessionIds in place — before the window opens.
    // Without this, restored tabs come back visually but every xterm is
    // attached to a dead pty and just sits there.
    // 193: pre-141 agent-style sign-in panes stop being agents before they respawn.
    try {
      const store = accountStore()
      const retired = tabStore.retireLegacySignInPanes((title, leaf) => legacySignInAction(title, leaf, {
        profileIdByLabel: (label) => store.snapshot().profiles.find((p) => p.label === label)?.id ?? null,
        conversationOnDisk: (id) => store.profileForClaudeSession(id) !== null,
        signedIn: (id) => { const p = store.get(id); return !!p && signInProblem(p) === null },
      }))
      if (retired.closed || retired.converted) logger.info(`legacy sign-in panes: closed ${retired.closed}, converted ${retired.converted} to sign-in shells`)
    } catch (err) {
      logger.warn(`legacy sign-in pane migration skipped: ${err}`)
    }
    // 201: Memory UI hidden → a restored Memory tab is closed, not shown with no way back to it.
    try {
      const memoryClosed = tabStore.retireMemoryViewPanes()
      if (memoryClosed) logger.info(`memory UI hidden: closed ${memoryClosed} restored Memory pane(s)`)
    } catch (err) {
      logger.warn(`memory pane cleanup skipped: ${err}`)
    }
    // 265 r2: an open delegation wakes its delegate only when the delegate's last turn was not a finished hand-back
    // (DELIVERED, a verdict, a toast, a question). Needs the hydrated panes, so it runs here, bounded: not ready in
    // 400 ms → no delegation evidence this boot (the other evidence is unaffected).
    const delegations = tabStore.getRestoreSignals().delegatedBy
    if (delegations?.size) {
      // r3 (PM): a slow read never costs the protection. Unchecked, every delegation keeps its delegate asleep and out of
      // the archive, not live; a later idle sweep may archive it once it is seen to be done.
      const [{ delegationEvidence }, host] = await Promise.all([import('./services/restore-working'), import('./services/restore-working-host')])
      const { patch, mark } = await delegationEvidence(delegations, host.openDelegations)
      tabStore.setRestoreSignals({ ...tabStore.getRestoreSignals(), ...patch })
      startupTimeline().mark(mark)
    }
    // 383 r2: finish a project merge (or its undo) that a crash interrupted, before any pane restores. Nothing is
    // merged here on its own: that takes the human's click.
    recoverWorktreeMergesAtStart()
    // 437: a restart never archives. Once, before the first restore of this version, panes an earlier restart
    // archived (`startup`, last 7 days) go back to asleep with no terminal; nothing starts.
    try {
      const { runArchiveRepairOnce } = await import('./services/restore-archive-repair')
      const repair = runArchiveRepairOnce({
        markerPath: join(app.getPath('userData'), 'restore-archive-repair-437.json'),
        list: () => tabStore.listArchivedForRepair(),
        clear: (ids) => tabStore.clearRestoreArchives(ids),
        flush: () => tabStore.flushConfirmed(),
        now: () => Date.now(),
      })
      if (repair.ran) startupTimeline().mark(`restore archive repair (437): ${repair.cleared} back to asleep`)
    } catch (err) {
      logger.warn('restore archive repair skipped', err)
    }
    restoreFailures = tabStore.restoreLeafSessions()
    void startInteractionRecovery(Date.now() - process.uptime() * 1000).catch(err => logger.warn('interaction recovery failed', err))
    // 669: pending "move when idle" requests (a "Move all" batch, an agent's move awaiting the founder) survive the restart.
    // After the tabs are back, so each move finds its pane.
    void import('./services/accounts/move-when-idle-host').then(m => m.restoreMoveWhenIdle())
      .then(n => { if (n) logger.info(`move-when-idle: ${n} pending move(s) restored`) })
      .catch(err => logger.warn('move-when-idle restore failed', err))
    startupTimeline().mark('restore: focused tab spawned, the rest queued')
    startupTimeline().watch(startupScheduler())
    // Prune scrollback journal files for paneIds that no longer exist
    // (closed tabs from a previous session). Logs the kept/removed count.
    const pruned = pruneScrollbackOrphans(tabStore.listAllPaneIds())
    logger.info(`scrollback: kept ${pruned.kept}, removed ${pruned.removed} orphan journal(s)`)
  } catch (err) {
    logger.error('TabStore init failed', err)
  }

  try {
    // Register IPC handlers
    registerIpcHandlers()
    console.log('[main] IPC handlers registered')
  } catch (err) {
    console.error('[main] IPC registration failed:', err)
  }

  // Second half of the Windows toast identity (see windows-app-identity.ts):
  // register the AUMID we claimed above with the shell so notifications carry
  // "Hormesis Workspace" and the Sigil instead of Electron's defaults. Async +
  // idempotent (shells out to `reg`), so it stays off the boot critical path.
  void ensureWindowsToastIdentity({
    appPath: app.getAppPath(),
    userDataPath: app.getPath('userData'),
  })
    .then((r) => {
      if (r.status === 'registered') logger.info(`registered Windows toast identity → ${r.iconPath}`)
      else if (r.status === 'skipped' && r.reason === 'no-source-icon') {
        logger.warn('toast identity: resources/icon.png not found; toasts keep the default branding')
      }
    })
    .catch((err) => logger.warn('windows toast identity registration failed:', err))

  // Install/refresh the Claude Code skill, the MCP entry and hooks in
  // ~/.claude*, account profiles, and Codex's config — the user's GLOBAL CLI
  // setup. First run F1: none of it happens until the user has agreed on the
  // "What Workspace changes" screen (global-config-consent.ts). The gate sits
  // in the writers' own chokepoint (instance.ts), so a button, an API route
  // or a timer can't go around it; this block just doesn't try.
  //
  // SKIPPED under E2E and in a secondary instance: a test boot must never touch
  // the developer's real config (its userData — where the hook script lives —
  // is deleted on cleanup), and a secondary's global config belongs to the
  // primary. Their skill copy goes to their own userData.
  if (!mayInstallGlobalConfig()) {
    try {
      syncClaudeSkill({ appPath: app.getAppPath(), targetDirOverride: join(app.getPath('userData'), 'test-claude-skill') })
    } catch (err) {
      logger.error('claude-skill-sync failed:', err)
    }
    logger.info('claude self-install skipped (E2E or secondary instance: global config belongs to the primary)')
  } else {
    void adoptExistingInstall()
      .catch((err) => logger.warn('global config: existing-install check failed:', err))
      .then(() => {
        if (!hasGlobalConfigConsent()) {
          logger.info('claude/codex self-install waits for the user (no consent recorded; nothing written)')
          return
        }
        refreshGlobalConfigAtBoot()
      })
  }

  // Tick engine (pressure/health) is intentionally NOT started: nothing in
  // the renderer reads pressure/momentum/healthStatus/healthData yet (the
  // HealthDot is removed), but each 15s tick did N×2 SQL reads + N writes AND
  // broadcast DOMAINS_UPDATED — forcing a domains refetch + sidebar re-render
  // every 15s for data nobody renders. Re-enable `tickEngine.start()` here
  // when the health UI lands. See src/main/services/tick-engine.ts.
  void tickEngine

  // Scheduled agent graphs. No-op unless FEATURES.agentGraphs; when on, one
  // walk a minute over every project root with a projectPath, starting any
  // graph whose cron matches. Roots are re-read each tick so a project added
  // mid-session is picked up without a restart.
  if (FEATURES.agentGraphs) void import('./services/agent-graph/runner').then(m => m.restoreRunHistory()).catch(err => console.error('Graph history restoration failed', err))
  startGraphScheduler(() =>
    getDb()
      .select({ id: domains.id, projectPath: domains.projectPath })
      .from(domains)
      .where(isNotNull(domains.projectPath))
      .all()
      .map((d) => ({ root: d.projectPath as string, domainId: d.id })),
  )

  // Perma agents (docs/PLAN-PERMA-AGENTS.md P1): once a minute, first pass
  // 25 s after boot, every `.hormesis/agents/<id>.json` gets what its
  // lifecycle asks for — an always-on agent is spawned or woken, a scheduled
  // one fires on its cron (a missed turn once, with catchUp), and a late
  // liveness artifact escalates. Runs in main, so unlike an in-session cron
  // it survives restarts (D35). No definitions → nothing happens.
  // BACKGROUND WORK waits for the startup scheduler: the focused terminal,
  // the viewport agents and the working agents restore first (≥ 5 s, ≤ 30 s),
  // then the supervisors, sweeps, audits and scans start on their own delays.
  let backgroundPhase = 0
  const afterStartup = (name: string, fn: () => void) => {
    // Starting every service in one resolved-promise turn also aligned their
    // minute timers forever. Give each service its own deterministic phase.
    const delay = backgroundPhase++ * 1_700
    void startupScheduler().whenSettled().then(() => {
      const timer = setTimeout(() => {
        if (isQuitting) return
        startupTimeline().mark(`background: ${name}`)
        try { fn() } catch (err) { logger.error(`${name} start failed`, err) }
      }, delay)
      timer.unref?.()
    })
  }
  afterStartup('perma-agent supervisor', () => startPermaSupervisor())

  // Lanes v1 (docs/PLAN-LANES.md): the stall detector ticks every 30 s; events
  // fire from the API calls themselves (deliver → gate → reviewer brief).
  try {
    startLanes()
  } catch (err) {
    logger.error('lanes start failed', err)
  }
  // Project Pulse (lane 360): thread stalls every 30 s, the 09:00 / 17:30 digest check every 60 s.
  try {
    startPulse()
  } catch (err) {
    logger.error('pulse start failed', err)
  }

  // Scratch GC (docs/PLAN-SCRATCH-GC.md): 90 s after boot, hourly, and after a
  // pane archive/close, list dead sessions' scratch for Health; delete only on
  // the human's confirm or the scratchGc.auto setting (default off).
  // Not in a secondary instance: its session ledger cannot see the primary's
  // dormant panes, so it could judge the primary's scratch dead (F4-r2).
  try {
    if (!isSecondaryInstance()) {
      startScratchGc()
      startDiskKeeper()
    }
  } catch (err) {
    logger.error('scratch GC start failed', err)
  }
  // 435 S3 r3: worker-tree cleanup is suggest-only: the human's IPC (list, preview, clean up); nothing on a timer.
  // S8: worker trees are on by default from this release; the one-time notice once the window and settings are up.
  void import('./services/worker-trees/live').then((m) => {
    m.installWorkerTreesIpc()
    setTimeout(() => { void m.workerTreesNoticeOnce().catch(() => undefined) }, 20_000).unref?.()
  }).catch((err) => logger.error('worker-tree IPC install failed', err))

  // Coordinator permission episodes: restore persisted deadlines once tabs and
  // PTYs exist, before hooks can arrive, then prune notification inbox records.
  // Fire-and-forget; failures are logged there and routing recovers lazily.
  void startCoordinatorPermissionMaintenance()
  // Open questions are durable in their owners' inboxes; restore this process's nudge clocks from them.
  void recoverQuestions()

  // Local HTTP API on 127.0.0.1:7020 — used by the workspace MCP server.
  // Skipped during E2E runs so parallel test Electrons don't collide on
  // the port. Tests that need to exercise the HTTP surface can unset
  // HORMESIS_DISABLE_API_SERVER on a per-spec basis via launchApp env.
  if (process.env.HORMESIS_DISABLE_API_SERVER !== '1') {
    try {
      startApiServer()
    } catch (err) {
      logger.error('API server start failed', err)
    }
  } else {
    logger.info('API server disabled (HORMESIS_DISABLE_API_SERVER=1)')
  }
  // Judge cards: expiry and parked-reply retries (J1). Cheap 15s tick.
  try {
    startJudgeService()
  } catch (err) {
    logger.error('judge service start failed', err)
  }

  // Start the Claude-detection sweep so shells running `claude` get
  // promoted to paneKind='claude' + tracked claudeSessionId. The sweep
  // ticks every 60s and runs one immediate pass on start.
  afterStartup('claude detection sweep', () => tabStore.startClaudeDetectionSweep())

  // The live-agent budget's enforcement (performance.liveAgentBudget /
  // idleSuspendMinutes). No-op every tick while both are 0.
  afterStartup('suspension sweep', () => tabStore.startSuspensionSweep())
  // A budget change applies now, from the Settings UI or an edit to
  // settings.json (191: it used to wait for a restart). Lower → the sweep
  // suspends down to it; higher → the waiters are admitted into the new room.
  onPerformancePrefsChange(() => {
    void tabStore.enforceLiveAgentBudget().catch((err) => logger.warn(`budget enforcement failed: ${err}`))
    ptyManager.nudgeBudgetWaiters()
  })
  watchSettingsFile()
  afterStartup('transcript archive', () => void import('./services/transcript-archive/host').then(m => m.startTranscriptArchive()).catch(err => logger.error('transcript archive start failed', err)))
  // Archive GC (founder.139): timer tier, PTY-pressure tier, and the
  // reconcile of panes restore archived before run history loaded.
  // 335: the Archived tier keeps a pane a worker's question or a lead-stage approval waits on.
  afterStartup('pane archive GC', () => void Promise.all([import('./services/pane-archive-host'), import('./services/permission-approvals-host'), import('./services/archived-asks')]).then(([m, a, held]) => {
    // 389: a lead holding an archived agent's ask is kept like one holding a worker's question.
    m.setNeedsYouSource((p) => questionsForOwner(p.paneId).length + held.heldCount(p.paneId) + a.approvals().list().filter((e) => e.stage === 'lead' && (e.lead?.paneId === p.paneId || e.lead?.sessionId === p.sessionId)).length)
    // 645: nor a pane whose own judge card or Needs-you ask waits on the founder (read once per snapshot).
    m.setDecisionSource?.(() => new Set([
      ...listJudge({ state: 'pending' }).map((c) => c.provenance.paneId).filter((id): id is string => !!id),
      ...founderAsks().map((ask) => ask.sessionId),
    ]))
    m.startPaneArchiveGc()
  }).catch((err) => logger.error('pane archive GC start failed', err)))
  // 389: asks from agents that are archived or gone leave the founder's Needs you for the agent's lead (at start-up
  // too, once, for what was already open).
  afterStartup('archived asks', () => void Promise.all([import('./services/archived-asks-host'), import('./services/archived-asks-sources'), import('./services/agent-graph/review-return/obligation-runtime'), import('./services/lanes/host')]).then(([m, src, obligations, lanes]) => {
    // r2: the Needs-you rows that are not toasts or judge cards (human-blocked assignments, escalated lanes).
    m.setAskSources([src.obligationAskSource(() => obligations.obligationRuntime().ledger, m.askerNameOf), src.laneAskSource(() => lanes.lanes(), m.askerNameOf)])
    m.startArchivedAsks()
  }).catch((err) => logger.error('archived asks start failed', err)))
  // Auto-retire (154): the pass runs every 5 min but only acts when retire.enabled
  // (OFF by default). Background like the archive GC beside it: its first dry
  // run (60 s after it starts) waits for the scheduler too.
  afterStartup('auto-retire', () => void import('./services/retire-host').then((m) => m.startRetire()).catch((err) => logger.error('retire start failed', err)))
  // Context caps (165): 60 s tick; proposes rotations, tells agents, rotates only at a boundary and only with contextCaps.rotate on.
  afterStartup('context-caps', () => void import('./services/context-caps/live').then((m) => m.startContextCaps()).catch((err) => logger.error('context caps start failed', err)))
  // Role watchdog (fleet continuity s1): 60 s tick. context-caps watches an
  // agent's CONTEXT and the lanes ticker watches a lane's CLOCK; neither asks
  // whether the pane holding a role still exists. A role unheld past its grace
  // period gets a successor, rebound through the verbs that already exist, and
  // ONE line in the Orchestrator inbox — the integrator vanished overnight and
  // nothing said so.
  afterStartup('role watchdog', () => void import('./services/role-watchdog-live').then((m) => m.startRoleWatchdog()).catch((err) => logger.error('role watchdog start failed', err)))

  // Perf heartbeat: main-loop drift + IPC volume + fleet size, once a minute
  // in the real log (grep `[perf]`). PTY writes transit this process, so a
  // stalled loop IS typing latency.
  try {
    startPerfMonitor({ getAgentCounts: () => ({ ...ptyManager.getSuspensionCounts(), liveAgents: ptyManager.liveAgentsShown() }) })
  } catch (err) {
    logger.error('perf monitor start failed', err)
  }

  // Workspace Health: the harness invariants (terminal budget, stuck states,
  // blocked-on-human, graph stalls, dropped handoffs, restart fallout,
  // notification noise) once a minute, first look 20s after boot. Findings go
  // to the status-bar pill; grep `[health]` in the log.
  afterStartup('workspace health', () => startWorkspaceHealth())

  // Host governor (startup-priority step 0): load / RAM / disk every 30 s,
  // the offenders by name, and no new harness or test spawns while red.
  try {
    startHostGovernor()
  } catch (err) {
    logger.error('host governor start failed', err)
  }

  // Agent liveness (Codex delivery lane): every minute, is each agent pane a
  // REAL target — process up AND a conversation of its own — and has every
  // routed assignment been acknowledged. A pane stuck in a CLI session picker
  // looks idle to every other signal we have; this is the one that says so.
  afterStartup('agent liveness', () => startAgentLiveness())
  // 557: its dialog watch (the human's item for Claude's sign-in, folder trust, terms) starts the moment a window can
  // show a card, not 11th in this queue: a stranger's sign-in card came 18 s after Claude's sign-in screen (526).
  whenToastListener(() => {
    if (isQuitting) return
    startupTimeline().mark('agent dialog watch')
    try { startAgentDialogWatch() } catch (err) { logger.error('agent dialog watch start failed', err) }
  })
  // 428: keep the Mac from idle sleep while the fleet is live (AC power), and say so after a sleep that paused agents.
  afterStartup('keep awake', () => void import('./services/keep-awake-host').then((m) => m.startKeepAwake()))
  // 213 B: a hand-off closes when its assignee's pane closes or is archived, says DELIVERED/DONE, or the sender marks it.
  afterStartup('delegation closes', () => startDelegationCloses())

  // Restart-resume (D38, D44): 30s after boot, recover interrupted graph
  // runs, resume scheduled ones, and mark every agent whose turn the restart
  // cut off (Interrupted badge + Continue). Nothing is typed into an agent
  // pane without the setting, except a scheduled run's own resume.
  // Restart-resume starts once the working agents (P3) are up, so its boot
  // scan finds them resumed and "continue" reaches them early.
  afterStartup('restart-resume', () => startRestartResume({ bootDelayMs: 5_000 }))

  // account-truth (founder.149): which account each Claude pane REALLY runs
  // on, from its process and transcript, reconciled into the pane record.
  afterStartup('account-truth', () => startAccountTruth())
  afterStartup('login events', () => startLoginEvents())
  afterStartup('headroom routing', () => startHeadroomRouting())
  // 511: spread placement for workers agents spawn (off unless the founder turned it on after the usage-terms notice).
  afterStartup('spread placement', () => startSpreadPlacement())
  // 685: new agents (lineage, default) follow the same account's working folder when one folder's sign-in ran out.
  // 726: the resume records (once per stop across restarts) live beside the other account files.
  afterStartup('login stops', () => { void import('./services/login-stop-host').then((m) => m.startLoginStops({ resumeFile: join(app.getPath('userData'), 'login-resume-v1.json') })) })
  afterStartup('attention', () => { registerAttentionToastActions(); startAttentionPolicy(pushToast) })
  afterStartup('widgets', () => { startWidgets() })
  afterStartup('secrets', () => void import('./services/secrets/host').then((m) => m.startSecrets()).catch((err) => logger.error('secrets start failed', err)))
  // 529: the Workspace link (founder builds only). Its helper sits outside app.asar (electron-builder extraResources).
  if (FEATURES.workspaceLink) afterStartup('workspace link', () => void import('./services/link/host').then((m) => m.startLink({
    userData: app.getPath('userData'),
    helperPath: app.isPackaged ? join(process.resourcesPath, 'link', 'hormesis-link.mjs') : join(app.getAppPath(), 'resources', 'link', 'hormesis-link.mjs'),
  })).catch((err) => logger.error('workspace link start failed', err)))
  // 434: memory updates an agent published to a pane: marked delivered when they land, told when they do not.
  afterStartup('context updates', () => void import('./services/memory/update-delivery-host').then((m) => m.startContextUpdateDelivery()).catch((err) => logger.error('context update delivery start failed', err)))
  if (FEATURES.reports && FEATURES.monitors) afterStartup('monitors', () => { startMonitors() })

  // Task-sync (PLAN.md ↔ tasks watcher) disabled in simplified mode
  // (2026-05-16). The kanban + PLAN sync surfaces aren't active in the
  // UI, so the watcher would just churn for no benefit. Re-enable by
  // restoring startTaskSync() here when the kanban returns.

  // Create window
  createWindow()

  // Auto-update with proper UX — sticky toast + restart action when an
  // update is ready. Gated on app.isPackaged inside the notifier.
  void import('./services/update-notifier').then((m) => m.startUpdateNotifier()).catch((err) => {
    logger.warn('update-notifier failed to start:', err)
  })

  // Surface restore failures as a toast once the renderer can receive
  // them. The toast service buffers until a window is registered, but
  // we wait for ready-to-show to avoid the toast appearing before the
  // sidebar paints.
  // 383 r2: the one-time offer for a project that is a worktree of another project's repository. It waits for a page
  // that is listening for toasts (loaded is not subscribed), so it cannot be sent into nothing.
  registerWorktreeMergeActions()
  offerWorktreeMergesWhenListening()
  if (restoreFailures && restoreFailures > 0) {
    const failedCount = restoreFailures
    mainWindow?.webContents.once('did-finish-load', () => {
      pushToast({
        severity: 'warn',
        title: `${failedCount} pane${failedCount === 1 ? '' : 's'} failed to restore`,
        detail:
          'Their cwd may have been removed or the shell command failed. Check the log; affected tabs show as blank — close and reopen them.',
        ttlMs: 8_000,
      })
    })
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) showOrCreateWindow()
  })
})

app.on('window-all-closed', () => {
  // Single-window workspace app: closing the window means "I'm done", so quit
  // on EVERY platform — including macOS, where the default (keep running,
  // headless, in the dock) forced the user to Cmd+Q separately and left a
  // process holding the single-instance lock that blocks the next relaunch.
  // The before-quit busy-agent guard still runs; if the user cancels there,
  // showOrCreateWindow() brings the window back, so this never strands them.
  app.quit()
})

let quitFlushDone = false
/** Windows can terminate us as soon as a session-end callback returns. Save
 *  pending state synchronously, then explicitly enter the normal bounded quit
 *  sequence for detection, final output and PTY cleanup if time permits.
 *  Never prevent the OS event or wait for a human to answer a sheet. */
function endWindowsSession(): void {
  if (quitFlushDone) return
  sessionEnding = true
  clearTeardownIntent()
  cancelWaitForRuns()
  teardownDialogAbort?.abort()
  for (const [label, save] of [
    ['restart-resume last alive', () => stampRestartResumeQuit()],
    ['pending tabs', () => tabStore.flushPendingSync()],
    ['pending PTY output', () => ptyManager.flushAllOutput()],
    ['scrollback', () => flushScrollbackSync()],
  ] as const) {
    try { save() }
    catch (err) { logger.warn(`session-end: could not save ${label}: ${err}`) }
  }
  app.quit()
}
/** A quit step that may wait at most `ms` (the 15 s backstop stays the final word). */
function withinMs(work: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([work, new Promise<void>((r) => { timer = setTimeout(r, ms) })]).finally(() => clearTimeout(timer))
}
app.on('before-quit', (e) => {
  if (quitFlushDone) return
  // Repeated Cmd-Q must not run teardown against the same sessions/DB twice.
  if (isQuitting) { e.preventDefault(); return }
  // 654: what started this quit, read now (Electron is still inside any app.quit() call). The founder's "random
  // prompts to quit" were rig instances stopped by SIGTERM, and no line said which instance asked or why.
  const trigger = quitTriggerNow()

  // Agent-busy guard: if any claude pane is mid-response, confirm before we
  // tear everything down. The agents resume their conversations on relaunch,
  // but an in-progress response is interrupted — so give the user the choice.
  // The quit is held while the question is open (a sheet — never a modal that
  // holds the main thread, 232); the "Quit" path re-fires app.quit() with
  // the confirm flag set so this block is skipped the second time.
  if (!sessionEnding && !quitConfirmedDespiteBusy) {
    const busy = ptyManager.getBusyClaudeSessionIds()
    if ((busy.length > 0 || runsInFlight().length > 0) && teardownNeedsAskingNow()) {
      // 232: the quit is held and the question asked on a SHEET, so the main thread stays live while it waits. A
      // synchronous modal here (Electron quits on SIGTERM the same way, so nobody may be at it) held the single-instance
      // lock, and the next launch hung invisibly behind it. "Quit" records consent and quits again.
      e.preventDefault()
      void askTeardownWithBusyAgents(trigger).then((proceed) => {
        if (sessionEnding) return
        if (proceed) { app.quit(); return }
        // Cancel — stay running. Only materialise a window if there genuinely
        // isn't one: this quit may have come from ⌘Q with the window still
        // open, and calling showOrCreateWindow() then built a SECOND window
        // whose fresh renderer re-mounted every pane and replayed every
        // journal — the "workspace resets weirdly after cancelling" report.
        // A live window just needs focusing.
        const existing = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
        if (existing) {
          if (existing.isMinimized()) existing.restore()
          existing.show()
          existing.focus()
        } else {
          // Quit came from closing the last window (window-all-closed →
          // app.quit()), so the window is already gone. Without recreating it
          // we'd strand a headless process holding the single-instance lock
          // and blocking every relaunch.
          showOrCreateWindow()
        }
      })
      return
    }
    // Otherwise continue this quit directly. An orphan-only busy set needs no dialog,
    // so it leaves the consent flag false. Re-entering app.quit() here would loop
    // forever on that same orphan-only set.
  }
  // 654: one line for a quit that did not ask (a rig's consent, nothing busy, the OS ending the session). A quit the
  // human answered logged its question and answer already, so the app.quit() re-fired after "Quit" adds nothing.
  if (sessionEnding || !quitConfirmedDespiteBusy) logQuitNotAsked(trigger)

  isQuitting = true
  stopSecretExecRuns()
  stampRestartResumeQuit()
  // Hold the quit just long enough to do a final detection pass over
  // every claude leaf. The periodic sweep may have missed a recent
  // `/exit` + new `claude --resume <other-id>` inside a pane; without
  // this catch the next boot would resume the previous id. Capped at
  // ~2.5s so a borked lsof can't stretch shutdown forever.
  e.preventDefault()

  // Hard backstop: no matter what happens below — a teardown step throws,
  // an asynchronous step stalls — exit once the event loop can service it.
  // Without this, an exception anywhere in teardown left the main process
  // alive holding a renderer-gone (black) window that wouldn't close.
  const forceExit = setTimeout(() => {
    logger.warn('before-quit: teardown exceeded 15s — forcing exit')
    // 293: even a forced exit saves what it can synchronously, and no PTY may still be alive to deliver its exit
    // into the dying JS environment (that aborts the process). SIGKILL is near-instant; give the exits one beat.
    for (const [label, save] of [
      ['pending tabs', () => tabStore.flushPendingSync()],
      ['pending PTY output', () => ptyManager.flushAllOutput()],
      ['scrollback', () => flushScrollbackSync()],
    ] as const) {
      try { save() } catch (err) { logger.warn(`before-quit: forced exit could not save ${label}: ${err}`) }
    }
    let killed = 0
    try { killed = ptyManager.killAllNow() } catch (err) { logger.warn(`before-quit: forced exit could not kill terminals: ${err}`) }
    setTimeout(() => app.exit(0), killed ? 500 : 0)
  }, 15000)
  forceExit.unref?.()

  void (async () => {
    // Every step is best-effort: one failing teardown must not block the
    // rest, and MUST NOT prevent the final quit. `runStep` swallows +
    // logs so the chain always reaches `app.quit()` in the finally.
    const runStep = async (label: string, fn: () => void | Promise<void>) => {
      const started = Date.now()
      logger.info(`before-quit: ${label} started`)
      try { await fn() }
      catch (err) { logger.warn(`before-quit: ${label} failed: ${err}`) }
      finally { logger.info(`before-quit: ${label} finished in ${Date.now() - started}ms`) }
    }

    try {
      await runStep('flushClaudeSessions', () => tabStore.flushClaudeSessionsBeforeQuit())
      runStep('stopClaudeDetectionSweep', () => tabStore.stopClaudeDetectionSweep())
      runStep('stopSuspensionSweep', () => tabStore.stopSuspensionSweep())
      runStep('stopPaneArchiveGc', () => void import('./services/pane-archive-host').then((m) => m.stopPaneArchiveGc()))
      runStep('stopPerfMonitor', () => stopPerfMonitor())
      runStep('stopWorkspaceHealth', () => stopWorkspaceHealth())
      runStep('stopDiskKeeper', () => stopDiskKeeper())
      runStep('stopHostGovernor', () => stopHostGovernor())
      runStep('stopAgentLiveness', () => stopAgentLiveness())
      runStep('stopKeepAwake', () => void import('./services/keep-awake-host').then((m) => m.stopKeepAwake()))
      runStep('stopDelegationCloses', () => stopDelegationCloses())
      runStep('stopInteractionRecovery', () => stopInteractionRecovery())
      runStep('stopMoveWhenIdle', () => void import('./services/accounts/move-when-idle-host').then((m) => m.stopMoveWhenIdle()))
      runStep('stopPermissionSync', () => void import('./services/accounts/permission-sync-host').then((m) => m.stopPermissionSync()))
      runStep('stopAccountTruth', () => stopAccountTruth())
      runStep('stopHeadroomRouting', () => stopHeadroomRouting())
      runStep('stopLoginEvents', () => stopLoginEvents())
      runStep('stopAttentionPolicy', () => stopAttentionPolicy())
      runStep('stopWidgets', () => stopWidgets())
      runStep('stopMonitors', () => stopMonitors())
      runStep('stopRestartResume', () => stopRestartResume())
      // Flush any pending tab mutations BEFORE closing the DB — the persist
      // queue would otherwise lose the last 0-50ms of changes (including the
      // detection writes we just did).
      await runStep('flushPendingSync', () => tabStore.flushPendingSync())
      runStep('stopTaskSync', () => stopTaskSync())
      runStep('tickEngine.stop', () => tickEngine.stop())
      runStep('stopGraphScheduler', () => stopGraphScheduler())
      runStep('stopPermaSupervisor', () => stopPermaSupervisor())
      runStep('stopScratchGc', () => stopScratchGc())
      runStep('stopContextCaps', () => void import('./services/context-caps/live').then((m) => m.stopContextCaps()).catch(() => {}))
      runStep('stopLanes', () => stopLanes())
      runStep('stopPulse', () => stopPulse())
      runStep('stopRoleWatchdog', () => { void import('./services/role-watchdog-live').then((m) => m.stopRoleWatchdog()).catch(() => {}) })
      runStep('stopApiServer', () => stopApiServer())
      runStep('stopJudgeService', () => stopJudgeService())
      // Flush scrollback to disk BEFORE killing PTYs so any in-flight output
      // is captured. Drain the per-session output coalescers first so their
      // last (un-journaled) bytes land in the journal. Await async writes so
      // large histories do not block the event loop or race a periodic write.
      await runStep('flushAllOutput', () => ptyManager.flushAllOutput())
      await runStep('flushScrollback', () => flushScrollback())
      // shutdownAll, never a fire-and-forget kill: it AWAITS the PTY exit callbacks (bounded:
      // SIGHUP, then SIGKILL) for every PTY ever spawned, so node-pty's
      // threadsafe callbacks can't land in a dying JS env — which aborted
      // quits under a large fleet (SIGABRT via
      // Napi::Error::ThrowAsJavaScriptException; see shutdownAll's doc, 293).
      await runStep('shutdownAll', async () => { await ptyManager.shutdownAll() })
      // Everything below must land before exit: an async write still in flight
      // at exit also widens the window teardown has to wait in (293).
      await runStep('flushFinalScrollback', () => flushScrollback())
      await runStep('flushAutoReplies', () => withinMs(flushAutoReplies(), 2000))
      await runStep('flushInteractions', () => withinMs(flushInteractions(), 2000))
      await runStep('flushThroughputHistory', () => withinMs(flushThroughputHistoryOnQuit(), 2000))
      await runStep('closeDatabase', () => closeDatabase())
    } finally {
      clearTimeout(forceExit)
      quitFlushDone = true
      app.quit()
    }
  })()
})

// A restart asked for through the guarded quit path (requestRelaunch —
// theme relaunch, Health's "Restart Workspace", a deferred "wait for runs")
// relaunches only if this quit actually went through.
app.on('will-quit', (event) => {
  const install = takeUpdateInstallOnQuit()
  if (install && !sessionEnding) {
    event.preventDefault()
    try { install() } catch (err) { logger.error('update install failed:', err); app.quit() }
    return
  }
  if (takeRelaunchOnQuit() && !sessionEnding) app.relaunch()
})

export function getMainWindow(): BrowserWindow | null {
  return mainWindow
}

/** The consented boot refresh: idempotent re-install of what the user agreed
 *  to (only writes when something drifted — see each installer). */
function refreshGlobalConfigAtBoot(): void {
  // Content-hashed: only writes on first run or when the bundled copy has
  // genuinely changed (avoids touching the file on every boot).
  try {
    const result = syncClaudeSkill({ appPath: app.getAppPath() })
    if (result.status === 'wrote') {
      logger.info(`installed Claude skill → ${result.targetPath}`)
    } else if (result.status === 'missing-source') {
      logger.warn(`bundled SKILL.md not found at expected path; skipped install`)
    }
  } catch (err) {
    logger.error('claude-skill-sync failed:', err)
  }
  // Idempotent: only writes when the registered command/args actually differ.
  installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })
    .then((r) => {
      if (r.mcp.status === 'installed' || r.mcp.status === 'updated') {
        logger.info(`claude MCP self-install: mcp=${r.mcp.status}`)
      } else if (r.mcp.status === 'error') {
        logger.warn(`claude MCP self-install error: ${r.mcp.message}`)
      }
    })
    .catch((err) => logger.error('installIntoClaude failed:', err))
  // Account profiles (S4): same hooks/MCP/statusline in every config dir.
  // Then the founder's permission allow-list into every profile, and again on
  // every change of ~/.claude/settings.json (207). After provisioning, so a new
  // profile's settings.json is seeded first.
  void import('./services/accounts/accounts-ipc')
    .then((m) => m.accountsHost.provisionAll())
    .catch((err) => logger.warn('account provisioning failed:', err))
    .then(() => import('./services/accounts/permission-sync-host'))
    .then((m) => m.startPermissionSync())
    .catch((err) => logger.warn('permission sync failed to start:', err))
  // Same for OpenAI's Codex CLI (~/.codex/config.toml). Internally guarded:
  // no-ops when Codex isn't installed, so this never creates config for a
  // CLI the user doesn't have. A8 (357 G2b): and only under an Allow that
  // listed Codex's files; a Codex installed after a Claude-only Allow waits
  // for the update dialog's answer (claimConsentUpdate).
  if (!hasGlobalConfigConsent('codex')) {
    logger.info('codex self-install waits for the user (the Allow on record did not list Codex; nothing written)')
  } else {
    installIntoCodex({ onlyInstallIfMissing: true })
      .then((r) => {
        if (r.mcp.status === 'installed' || r.mcp.status === 'updated') {
          logger.info(`codex MCP self-install: mcp=${r.mcp.status}`)
        } else if (r.mcp.status === 'error') {
          logger.warn(`codex MCP self-install error: ${r.mcp.message}`)
        }
      })
      .catch((err) => logger.error('installIntoCodex failed:', err))
  }
  if (!hasGlobalConfigConsent('antigravity')) {
    logger.info('antigravity self-install waits for the user (the Allow on record did not list Antigravity; nothing written)')
  } else {
    void isAntigravityPresent()
      .then((present) => (present ? installIntoAntigravity() : null))
      .then((r) => {
        if (!r) return
        if (r.mcp.status === 'installed' || r.mcp.status === 'updated') {
          logger.info(`antigravity MCP self-install: mcp=${r.mcp.status}`)
        } else if (r.mcp.status === 'error') {
          logger.warn(`antigravity MCP self-install error: ${r.mcp.message}`)
        }
      })
      .catch((err) => logger.error('installIntoAntigravity failed:', err))
  }
}
