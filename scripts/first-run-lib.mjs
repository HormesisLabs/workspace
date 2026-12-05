/**
 * Guards of the first-run test (lane 369). No side effects on import; every function takes
 * its process/file access as arguments, so scripts/first-run.test.mjs proves each failure
 * path with fakes and never starts the app.
 *
 * The rule they enforce: the test copy must not show a window, reach the login keychain,
 * post a notification, open a link or outlive the run.
 *
 * The barrier is INSIDE the test copy: its entry point is a wrapper (barrierSource) that
 * installs and proves every guard and only then loads the app's own code. No debugger, no
 * breakpoint, no controller has to stay attached: if the guards cannot be proven, the app's
 * code is never loaded and the process ends itself. The test process only observes.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const sysRun = (cmd, argv, opts = {}) => {
  const r = spawnSync(cmd, argv, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts })
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() }
}
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ── 1. GUI session ──
/** Why the first-run test may not start here, or null. It needs the logged-in desktop session. */
export function guiSessionProblem({ platform = process.platform, run = sysRun, username = userInfo().username } = {}) {
  if (platform !== 'darwin') return `macOS only (this is ${platform})`
  const manager = run('/bin/launchctl', ['managername'])
  if (manager.code !== 0 || manager.out !== 'Aqua') return `not a desktop (Aqua) login session: launchd manager is "${manager.out || `exit ${manager.code}`}" (ssh, CI or a background job)`
  const owner = run('/usr/bin/stat', ['-f', '%Su', '/dev/console'])
  if (owner.code !== 0 || owner.out !== username) return `the screen belongs to "${owner.out || `exit ${owner.code}`}", not to ${username} (login window or another user)`
  return null
}

// ── 2. Electron fuses of the supplied build ──
const FUSE_SENTINEL = 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX'
export const FUSE_NAMES = ['RunAsNode', 'EnableCookieEncryption', 'EnableNodeOptionsEnvironmentVariable', 'EnableNodeCliInspectArguments', 'EnableEmbeddedAsarIntegrityValidation', 'OnlyLoadAppFromAsar', 'LoadBrowserProcessSpecificV8Snapshot', 'GrantFileProtocolExtraPrivileges']
/** Every fuse wire in an Electron Framework binary (one per architecture slice). */
export function readFuses(buf) {
  const wires = []
  const sentinel = Buffer.from(FUSE_SENTINEL)
  for (let at = buf.indexOf(sentinel); at >= 0; at = buf.indexOf(sentinel, at + 1)) {
    const p = at + sentinel.length
    const version = buf[p], length = buf[p + 1]
    const fuses = {}
    for (let i = 0; i < (length ?? 0); i++) fuses[FUSE_NAMES[i] ?? `fuse${i}`] = { 0x30: 'off', 0x31: 'on', 0x72: 'removed' }[buf[p + 2 + i]] ?? `byte ${buf[p + 2 + i]}`
    wires.push({ offset: at, version, fuses })
  }
  return wires
}
/**
 * Why this build may not be launched by the test.
 * - Cookie encryption makes Chromium itself read or create the "<app name> Safe Storage"
 *   keychain item at startup, below the safeStorage API the guards replace; the test copy
 *   keeps the app name, so that item would be the founder's.
 * - The barrier is an `app` folder beside the moved archive: with "only load from asar" or
 *   asar integrity on, Electron would not load it, so the app could not be started guarded.
 */
export function fuseProblems(wires) {
  if (!wires.length) return ['no fuse wire found in the Electron Framework binary']
  const problems = []
  for (const w of wires) {
    if (w.version !== 1) problems.push(`fuse wire at ${w.offset}: unknown version ${w.version}`)
    if (w.fuses.EnableCookieEncryption !== 'off') problems.push(`EnableCookieEncryption is ${w.fuses.EnableCookieEncryption ?? 'missing'}: the app would use the login keychain item on its own`)
    for (const name of ['OnlyLoadAppFromAsar', 'EnableEmbeddedAsarIntegrityValidation']) if (w.fuses[name] !== 'off') problems.push(`${name} is ${w.fuses[name] ?? 'missing'}: the guard wrapper would not be loaded before the app`)
  }
  return problems
}

// ── 3. The guards (run inside the test copy's main process, before any app code) ──
/** Every guard that must be proven in place before the app's code may be loaded. */
export const RIG_REQUIRED = [
  'control', 'safeStorage', 'Notification.show', 'shell.openExternal', 'dialog.showOpenDialog', 'dialog.showMessageBox', 'dialog.showErrorBox',
  'window.constructor', 'window._init', 'window.show', 'window.showInactive', 'window.focus', 'window.setOpacity', 'window.setIgnoreMouseEvents', 'window.setFocusable',
]
/**
 * Synchronous: installs every replacement, reads each back, and returns
 * { ok, verified, failures, classes }. Called by the barrier, which loads the app only on ok
 * with every RIG_REQUIRED name verified.
 *
 * Windows: the app gets a guarded BrowserWindow/BaseWindow whose constructor forces
 * show: false and opacity: 0 whatever options the caller passes (quoted, computed, spread,
 * aliased: it is the runtime object that is overridden). A window built any other way reaches
 * Electron's `_init` (the constructor's JS half, before native code applies options) outside
 * the guarded constructor, and the process ends itself there. Self-contained: shipped as
 * source text (toString).
 */
export function rigMain(require, CONTROL, REQUIRED, proc) {
  proc = proc || process
  const fs = require('fs'), path = require('path')
  const born = Date.now()
  const eventsFile = path.join(CONTROL, 'rig-events.jsonl')
  const line = (event, extra) => JSON.stringify({ at: Date.now(), sinceStart: Date.now() - born, event, ...extra }) + '\n'
  const ev = (event, extra) => { try { fs.appendFileSync(eventsFile, line(event, extra)) } catch { /* evidence only */ } }
  const failures = [], verified = [], optional = []
  const die = (why) => {
    ev('rig-violation', { why })
    try { proc.kill(proc.pid, 'SIGKILL') } catch { /* next line */ }
    try { proc.reallyExit(97) } catch { /* throw below */ }
    throw new Error('first-run rig violation: ' + why)
  }
  const put = (obj, key, value, label, need = true) => {
    try { obj[key] = value } catch { /* read back below */ }
    let got
    try { got = obj[key] } catch { got = undefined }
    if (got !== value) { try { Object.defineProperty(obj, key, { value, writable: true, configurable: true }); got = obj[key] } catch { /* read back below */ } }
    if (got === value) { if (label) verified.push(label); return true }
    ;(need ? failures : optional).push(`${label || key}: the replacement did not take`)
    return false
  }

  let e = null
  try { e = require('electron') } catch (err) { failures.push('electron: ' + String(err)) }
  if (e && !(e.app && e.BrowserWindow && e.BrowserWindow.prototype && e.safeStorage && e.Notification && e.dialog && e.shell)) { failures.push('electron: the main-process API is not there yet'); e = null }
  if (!e) return { ok: false, failures, verified }
  const { app, BrowserWindow, dialog, shell, safeStorage, Notification } = e
  const EE = require('events').prototype

  // safeStorage: every method refuses, so the login keychain is never asked.
  let probing = false
  const REFUSED = 'safeStorage is off in the first-run test'
  const refuse = (name) => function () {
    if (!probing) ev('safeStorage', { name })
    if (name === 'isEncryptionAvailable') return false
    if (name === 'isAsyncEncryptionAvailable') return Promise.resolve(false)
    if (/Async$/.test(name)) return Promise.reject(new Error(REFUSED))
    throw new Error(REFUSED)
  }
  const storeKeys = new Set(['isEncryptionAvailable', 'encryptString', 'decryptString'])
  for (let p = safeStorage; p && Object.getPrototypeOf(p) !== null && p !== EE; p = Object.getPrototypeOf(p)) {
    for (const k of Object.getOwnPropertyNames(p)) { let v; try { v = safeStorage[k] } catch { continue } if (k !== 'constructor' && typeof v === 'function') storeKeys.add(k) }
  }
  let storeOk = true
  for (const k of storeKeys) {
    if (typeof safeStorage[k] !== 'function') { if (['isEncryptionAvailable', 'encryptString', 'decryptString'].includes(k)) { failures.push(`safeStorage.${k}: missing`); storeOk = false } continue }
    if (!put(safeStorage, k, refuse(k), null)) { failures.push(`safeStorage.${k}: still the original`); storeOk = false }
  }
  if (storeOk) {
    probing = true
    try {
      let threw = ''
      try { safeStorage.encryptString('probe') } catch (err) { threw = String(err && err.message) }
      let threwBack = ''
      try { safeStorage.decryptString(Buffer.alloc(1)) } catch (err) { threwBack = String(err && err.message) }
      if (safeStorage.isEncryptionAvailable() !== false || threw !== REFUSED || threwBack !== REFUSED) failures.push('safeStorage: a call still reaches the original')
      else verified.push('safeStorage')
    } finally { probing = false }
  }

  // Notifications, links, dialogs, login items: recorded, never shown or executed.
  put(Notification.prototype, 'show', function () { ev('notification', { title: this.title, body: this.body }) }, 'Notification.show')
  put(shell, 'openExternal', async (url) => { ev('openExternal', { url }) }, 'shell.openExternal')
  if (typeof shell.openPath === 'function') put(shell, 'openPath', async (p) => { ev('openPath', { path: p }); return '' }, 'shell.openPath')
  if (typeof shell.showItemInFolder === 'function') put(shell, 'showItemInFolder', (p) => { ev('showItemInFolder', { path: p }) }, 'shell.showItemInFolder')
  if (typeof shell.trashItem === 'function') put(shell, 'trashItem', async (p) => { ev('trashItem', { path: p }) }, 'shell.trashItem')
  if (typeof shell.beep === 'function') put(shell, 'beep', () => {}, 'shell.beep')
  const picked = () => {
    const f = path.join(CONTROL, 'dialog-path.txt')
    const p = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : ''
    ev('openDialog', { path: p })
    return p
  }
  const boxOptions = (a) => a.find((x) => x && typeof x === 'object' && 'message' in x) || {}
  put(dialog, 'showOpenDialog', async () => { const p = picked(); return p ? { canceled: false, filePaths: [p] } : { canceled: true, filePaths: [] } }, 'dialog.showOpenDialog')
  if (typeof dialog.showOpenDialogSync === 'function') put(dialog, 'showOpenDialogSync', () => { const p = picked(); return p ? [p] : undefined }, 'dialog.showOpenDialogSync')
  if (typeof dialog.showSaveDialog === 'function') put(dialog, 'showSaveDialog', async () => { ev('saveDialog'); return { canceled: true, filePath: '' } }, 'dialog.showSaveDialog')
  if (typeof dialog.showSaveDialogSync === 'function') put(dialog, 'showSaveDialogSync', () => { ev('saveDialog'); return undefined }, 'dialog.showSaveDialogSync')
  // A question at quit (busy agents) is recorded and answered with its default button, as a user pressing Return would.
  put(dialog, 'showMessageBox', async (...a) => { const o = boxOptions(a); ev('messageBox', { message: o.message, detail: o.detail, buttons: o.buttons }); return { response: o.defaultId ?? 0, checkboxChecked: false } }, 'dialog.showMessageBox')
  if (typeof dialog.showMessageBoxSync === 'function') put(dialog, 'showMessageBoxSync', (...a) => { const o = boxOptions(a); ev('messageBoxSync', { message: o.message, buttons: o.buttons }); return o.defaultId ?? 0 }, 'dialog.showMessageBoxSync')
  put(dialog, 'showErrorBox', (title, content) => { ev('errorBox', { title, content }) }, 'dialog.showErrorBox')
  if (typeof dialog.showCertificateTrustDialog === 'function') put(dialog, 'showCertificateTrustDialog', async () => { ev('certificateDialog') }, 'dialog.showCertificateTrustDialog')
  if (typeof app.setLoginItemSettings === 'function') put(app, 'setLoginItemSettings', (s) => { ev('loginItem', { settings: s }) }, 'app.setLoginItemSettings')
  if (typeof app.setAsDefaultProtocolClient === 'function') put(app, 'setAsDefaultProtocolClient', (p) => { ev('protocolClient', { protocol: p }); return false }, 'app.setAsDefaultProtocolClient')
  if (typeof app.focus === 'function') put(app, 'focus', () => {}, 'app.focus')
  if (typeof app.show === 'function') put(app, 'show', () => {}, 'app.show')

  // Windows: invisible, click-through, never focused. Methods are replaced on the prototypes.
  const chain = []
  for (let p = BrowserWindow.prototype; p && Object.getPrototypeOf(p) !== null && p !== EE; p = Object.getPrototypeOf(p)) chain.push(p)
  const ownerOf = (name) => chain.find((p) => Object.prototype.hasOwnProperty.call(p, name) && typeof p[name] === 'function')
  const original = {}
  for (const name of ['showInactive', 'setOpacity', 'getOpacity', 'setIgnoreMouseEvents', 'setFocusable', 'isVisible', 'setTitle', 'getTitle']) { const p = ownerOf(name); if (p) original[name] = p[name] }
  for (const name of ['showInactive', 'setOpacity', 'getOpacity', 'setIgnoreMouseEvents', 'setFocusable', 'isVisible']) if (!original[name]) failures.push(`window.${name}: not found on the window prototypes`)
  if (failures.length) return { ok: false, failures, verified }
  const guards = {}
  const seen = new WeakSet()
  const harden = (w, where) => {
    try {
      original.setOpacity.call(w, 0); original.setIgnoreMouseEvents.call(w, true); original.setFocusable.call(w, false)
      const opacity = original.getOpacity.call(w)
      if (opacity !== 0) throw new Error('opacity is ' + opacity)
      for (const k of Object.keys(guards)) if (w[k] !== guards[k]) throw new Error(k + ' is no longer the guard')
    } catch (err) { die(`window guard failed in ${where}: ${String(err && err.message || err)}`) }
  }
  const guard = (name, fn, need = true) => {
    const p = ownerOf(name)
    if (!p) { if (need) failures.push(`window.${name}: not found on the window prototypes`); return }
    if (put(p, name, fn, 'window.' + name, need)) guards[name] = fn
  }
  guard('show', function () { harden(this, 'show'); return original.showInactive.call(this) })
  guard('showInactive', function () { harden(this, 'showInactive'); return original.showInactive.call(this) })
  guard('focus', function () {})
  guard('setOpacity', function () { return original.setOpacity.call(this, 0) })
  guard('setIgnoreMouseEvents', function () { return original.setIgnoreMouseEvents.call(this, true) })
  guard('setFocusable', function () { return original.setFocusable.call(this, false) })
  for (const name of ['moveTop', 'flashFrame', 'setAlwaysOnTop', 'setFullScreen', 'setSimpleFullScreen', 'setKiosk', 'setVisibleOnAllWorkspaces']) guard(name, function () {}, false)

  // Construction. `building` is above zero only inside a guarded constructor.
  let building = 0
  const guardedClass = (Native) => {
    const Guarded = class extends Native {
      constructor(options) {
        building++
        // The runtime options object is overridden, so no spelling of the caller's options can win.
        try { super(Object.assign({}, options, { show: false, opacity: 0 })) } finally { building-- }
        let state
        try { state = { opacity: original.getOpacity.call(this), visible: original.isVisible.call(this) } } catch (err) { die('window state unreadable after construction: ' + String(err && err.message || err)) }
        if (state.opacity !== 0 || state.visible) die(`a window left its constructor visible=${state.visible} opacity=${state.opacity}`)
      }
    }
    try { Object.defineProperty(Guarded, 'name', { value: Native.name }) } catch { /* cosmetic */ }
    return Guarded
  }
  const wrapInit = (p, label) => {
    const init = p._init
    return function () {
      // Before native code applies any option: a window not built by the guarded constructor never gets that far.
      if (building === 0) die(`${label} constructed outside the guarded constructor`)
      harden(this, label + '._init')
      if (!seen.has(this)) { seen.add(this); let id; try { id = this.id } catch { id = undefined } ev('window-created', { id }) }
      return init.apply(this, arguments)
    }
  }
  const inits = chain.filter((p) => Object.prototype.hasOwnProperty.call(p, '_init') && typeof p._init === 'function')
  if (!inits.includes(BrowserWindow.prototype)) failures.push('window._init: BrowserWindow.prototype has no _init (this Electron builds windows another way)')
  let initOk = inits.length > 0
  for (const p of inits) { const w = wrapInit(p, p === BrowserWindow.prototype ? 'BrowserWindow' : 'BaseWindow'); if (!put(p, '_init', w, null)) { failures.push('window._init: still the original'); initOk = false } }
  if (initOk && inits.includes(BrowserWindow.prototype)) verified.push('window._init')

  // What `require('electron')` and `import … from 'electron'` hand to the app from now on.
  const classes = { BrowserWindow: guardedClass(BrowserWindow) }
  if (typeof e.BaseWindow === 'function') classes.BaseWindow = guardedClass(e.BaseWindow)
  // Electron's exports are fixed getters, so the module cache entries that hold them (electron,
  // electron/main, electron/common) are replaced by ones that export a facade. Both require()
  // and an ESM import read the exports from that cache entry.
  const Module = require('module')
  const facade = new Proxy(e, { get: (target, key) => (Object.prototype.hasOwnProperty.call(classes, key) ? classes[key] : Reflect.get(target, key)) })
  for (const key of Object.keys(Module._cache)) {
    const cached = Module._cache[key]
    let held
    try { held = cached && cached.exports } catch { continue }
    if (held !== e) continue
    const stand = new Module(cached.id, null)
    stand.filename = cached.filename; stand.loaded = true; stand.exports = facade
    try { Module._cache[key] = stand } catch { /* read back below: the app would get the unguarded class */ }
  }
  let handed
  try { handed = require('electron') } catch (err) { failures.push('window.constructor: ' + String(err)) }
  if (handed && Object.keys(classes).every((name) => handed[name] === classes[name])) verified.push('window.constructor')
  else failures.push('window.constructor: the app would still receive the unguarded window class')

  // Evidence and comfort (not guards): title, lifecycle events, Dock icon.
  const PREFIX = 'RIG · first-run · '
  const retitle = (w, t) => { try { original.setTitle && original.setTitle.call(w, String(t).startsWith(PREFIX) ? t : PREFIX + t) } catch { /* cosmetic */ } }
  if (original.setTitle) guard('setTitle', function (t) { return retitle(this, t) }, false)
  app.on('browser-window-created', (_ev, w) => {
    try {
      retitle(w, original.getTitle ? original.getTitle.call(w) : '')
      w.on('page-title-updated', (pe, t) => { pe.preventDefault(); retitle(w, t) })
      w.once('ready-to-show', () => ev('ready-to-show', { id: w.id }))
      w.webContents.once('did-finish-load', () => ev('did-finish-load', { id: w.id, url: w.webContents.getURL() }))
      w.webContents.on('render-process-gone', (_e, d) => ev('render-process-gone', d))
    } catch (err) { ev('window-evidence-failed', { err: String(err) }) }
  })
  app.on('child-process-gone', (_e, d) => ev('child-process-gone', d))
  app.whenReady().then(() => {
    try { app.dock && app.dock.hide() } catch (err) { ev('dock-hide-failed', { err: String(err) }) }
    const keys = ['home', 'appData', 'userData', 'sessionData', 'logs', 'crashDumps', 'cache', 'temp']
    ev('ready', { paths: Object.fromEntries(keys.map((k) => { try { return [k, app.getPath(k)] } catch { return [k, 'n/a'] } })), name: app.getName(), version: app.getVersion(), packaged: app.isPackaged, exe: app.getPath('exe'), appPath: app.getAppPath(), homedir: require('os').homedir() })
  })
  app.on('will-quit', () => ev('will-quit'))

  // Written (not swallowed): without a writable control folder the test could not observe the app.
  // Two writes: the first proves the folder is writable ('control'); the second is the record the
  // test reads (armedProblem), written only when it is complete, with 'control' in it.
  try { fs.appendFileSync(eventsFile, line('control-check')); verified.push('control') } catch (err) { failures.push('control: cannot write ' + eventsFile + ': ' + String(err && err.message || err)) }
  for (const name of REQUIRED) if (!verified.includes(name) && !failures.some((f) => f.startsWith(name))) failures.push(name + ': not installed')
  if (!failures.length) { try { fs.appendFileSync(eventsFile, line('rig-armed', { verified })) } catch (err) { failures.push('control: cannot write the guard record to ' + eventsFile + ': ' + String(err && err.message || err)) } }
  return failures.length ? { ok: false, failures, verified } : { ok: true, verified, optional, classes, electron: proc.versions && proc.versions.electron }
}
/** The test's check of the guards' own durable record (the last 'rig-armed' since `since`): '' when it names every required guard. */
export function armedProblem(events, since, required = RIG_REQUIRED) {
  const armed = events.findLast((e) => e.event === 'rig-armed' && e.at >= since)
  if (!armed) return 'the barrier passed without a guard record'
  const missing = required.filter((name) => !Array.isArray(armed.verified) || !armed.verified.includes(name))
  return missing.length ? `the barrier passed without a full guard record (missing: ${missing.join(', ')})` : ''
}

// ── 4. The barrier: the test copy's entry point ──
/**
 * Source of the ES module Electron loads INSTEAD of the app. It proves the guards, proves
 * that an ESM import of electron hands out the guarded window classes, and only then imports
 * the app's own entry (awaited at top level, so Electron holds `ready` until the app's module
 * has run, as it does for the app itself). Any doubt: it records why, kills its own process,
 * and the import of the app is never reached. Nothing outside the process is needed for that.
 */
export function barrierSource({ control, appPath, entry, required = RIG_REQUIRED }) {
  return `// Generated by scripts/first-run-lib.mjs (lane 369): guards first, then the app.
import { createRequire } from 'node:module'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
const require = createRequire(import.meta.url)
const CONTROL = ${JSON.stringify(control)}
const REQUIRED = ${JSON.stringify(required)}
const refuse = (why) => {
  try { appendFileSync(join(CONTROL, 'rig-events.jsonl'), JSON.stringify({ at: Date.now(), event: 'barrier-refused', why: String(why) }) + '\\n') } catch {}
  try { process.kill(process.pid, 'SIGKILL') } catch {}
  try { process.reallyExit(97) } catch {}
  throw new Error('first-run barrier refused: ' + why)
}
let ack
try { ack = (${rigMain.toString()})(require, CONTROL, REQUIRED) } catch (err) { refuse('the guards threw: ' + (err && err.stack || err)) }
if (!ack || ack.ok !== true) refuse('guards not in place: ' + ((ack && ack.failures) || ['no answer']).join('; '))
const missing = REQUIRED.filter((name) => !ack.verified.includes(name))
if (missing.length) refuse('guards not proven: ' + missing.join(', '))
// What the app's own \`import { BrowserWindow } from 'electron'\` will receive.
let seen
try { seen = await import('electron') } catch (err) { refuse('electron cannot be imported: ' + err) }
for (const [name, Guarded] of Object.entries(ack.classes)) {
  const named = seen[name], viaDefault = seen.default && seen.default[name]
  if (named === undefined && viaDefault === undefined) refuse('electron exports no ' + name)
  if ((named !== undefined && named !== Guarded) || (viaDefault !== undefined && viaDefault !== Guarded)) refuse('an import of electron still hands out the unguarded ' + name)
}
try { require('electron').app.setAppPath(${JSON.stringify(appPath)}) } catch (err) { refuse('setAppPath failed: ' + err) }
try { appendFileSync(join(CONTROL, 'rig-events.jsonl'), JSON.stringify({ at: Date.now(), event: 'barrier-passed', pid: process.pid }) + '\\n') } catch (err) { refuse('cannot record the barrier: ' + err) }
await import(${JSON.stringify(entry)})
`
}
/** What the barrier of process `pid` recorded since `since`: 'passed', 'refused: why', or null (nothing yet). */
export function barrierVerdict(events, since, pid) {
  const mine = events.filter((e) => e.at >= since)
  const refused = mine.find((e) => e.event === 'barrier-refused' || e.event === 'rig-violation')
  if (refused) return `refused: ${refused.why}`
  return mine.some((e) => e.event === 'barrier-passed' && e.pid === pid) ? 'passed' : null
}
/**
 * Turns the copied app into the guarded test copy: the app's archive moves into
 * Resources/payload/ (so Electron can no longer load it directly), and Resources/app/ holds
 * the barrier with the app's own package.json (name, version, type) pointing at it.
 * Refuses a layout it does not know.
 */
export function installBarrier({ app, control, readPackageJson }) {
  const resources = join(app, 'Contents', 'Resources')
  const archive = join(resources, 'app.asar')
  if (!existsSync(archive)) throw new Error(`no app.asar in ${resources}: unknown app layout`)
  if (existsSync(join(resources, 'app')) || existsSync(join(resources, 'payload'))) throw new Error(`${resources} already has an app or payload folder: not a pristine copy`)
  const pkg = readPackageJson(archive)
  if (!pkg || typeof pkg.main !== 'string') throw new Error('the app archive has no package.json with a main entry')
  const payload = join(resources, 'payload')
  mkdirSync(payload)
  renameSync(archive, join(payload, 'app.asar'))
  if (existsSync(archive + '.unpacked')) renameSync(archive + '.unpacked', join(payload, 'app.asar.unpacked'))
  if (existsSync(archive)) throw new Error('the app archive is still loadable at its original place')
  const appPath = join(payload, 'app.asar')
  const entry = pathToFileURL(join(appPath, pkg.main)).href
  mkdirSync(join(resources, 'app'))
  writeFileSync(join(resources, 'app', 'package.json'), JSON.stringify({ ...pkg, type: 'module', main: 'first-run-barrier.mjs' }, null, 2))
  writeFileSync(join(resources, 'app', 'first-run-barrier.mjs'), barrierSource({ control, appPath, entry }))
  return { appPath, entry, barrier: join(resources, 'app', 'first-run-barrier.mjs') }
}

// ── 5. Owning the processes the test starts ──
export function parsePs(out) {
  return out.split('\n').map((l) => l.match(/^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/)).filter(Boolean)
    .map(([, pid, ppid, lstart, cmd]) => ({ pid: +pid, ppid: +ppid, lstart: lstart.replace(/\s+/g, ' '), cmd }))
}
/**
 * Tracks each spawned child from the moment it exists, with every descendant ever seen
 * (pid + start time, so a reused pid is never touched). stop() captures descendants BEFORE the
 * root is signalled, awaits the root's exit, kills what is left and says what it could prove:
 * `verified` is true only when the root's exit was seen AND a readable process table shows no
 * descendant. A process table that cannot be read is "unknown", never "empty"; the exact root
 * is still signalled, and the record is kept.
 */
export function createOwner({ run = sysRun, kill = (pid, sig) => process.kill(pid, sig), sleep = realSleep } = {}) {
  const records = new Set()
  const table = () => {
    const r = run('/bin/ps', ['-axo', 'pid=,ppid=,lstart=,command='])
    const rows = r.code === 0 ? parsePs(r.out) : []
    if (!rows.length) throw new Error(`process table unreadable (ps exit ${r.code}): ${r.out.slice(0, 160)}`)
    return rows
  }
  const rootAlive = (rec) => rec.child.exitCode === null && rec.child.signalCode === null
  const sample = (rec, rows = table()) => {
    const byPid = new Map(rows.map((r) => [r.pid, r]))
    const kids = new Map()
    for (const r of rows) { if (!kids.has(r.ppid)) kids.set(r.ppid, []); kids.get(r.ppid).push(r) }
    const seeds = rootAlive(rec) && byPid.has(rec.pid) ? [rec.pid] : []
    for (const d of rec.descendants.values()) if (byPid.get(d.pid)?.lstart === d.lstart) seeds.push(d.pid)
    for (let i = 0; i < seeds.length; i++) for (const k of kids.get(seeds[i]) ?? []) {
      const key = `${k.pid}@${k.lstart}`
      if (k.pid === rec.pid || rec.descendants.has(key)) continue
      rec.descendants.set(key, { pid: k.pid, lstart: k.lstart, cmd: k.cmd })
      seeds.push(k.pid)
    }
    return rec
  }
  // One look at the process table for `rec`. A failed look leaves a gap (rec.gap): children
  // started then are unknown. Only a later look that still finds the root in the table closes
  // it (their parent is there to lead to them). Once the root is gone they are launchd's
  // children and no table can give them back, so the gap stays.
  const observe = (rec) => {
    let rows
    try { rows = table() } catch (e) { rec.gap = e.message; throw e }
    sample(rec, rows)
    if (rootAlive(rec) && rows.some((r) => r.pid === rec.pid)) rec.gap = null
    return rows
  }
  const alive = (rec, rows = table()) => {
    const byPid = new Map(rows.map((r) => [r.pid, r]))
    return [...rec.descendants.values()].filter((d) => byPid.get(d.pid)?.lstart === d.lstart)
  }
  const adopt = (child, label) => {
    if (!child || !Number.isInteger(child.pid)) throw new Error(`${label}: the process did not start`)
    const rec = { child, pid: child.pid, label, descendants: new Map(), stopped: null, gap: null }
    records.add(rec)
    return rec
  }
  const stop = async (rec, { exitMs = 10_000, goneMs = 5_000, signal = 'SIGKILL' } = {}) => {
    if (rec.stopped) return rec.stopped
    let unknown = null
    // The last look before the kill: retried while the root lives, because afterwards it cannot be made up for.
    for (let tries = 0; tries < 5; tries++) {
      try { observe(rec); break } catch { if (!rootAlive(rec) || tries === 4) break; await sleep(100) }
    }
    const killed = []
    if (rootAlive(rec)) { try { kill(rec.pid, signal); killed.push(rec.pid) } catch { /* already gone */ } }
    for (let waited = 0; rootAlive(rec) && waited < exitMs; waited += 50) await sleep(50)
    if (rootAlive(rec) && signal !== 'SIGKILL') { try { kill(rec.pid, 'SIGKILL') } catch { /* gone */ } for (let waited = 0; rootAlive(rec) && waited < 5_000; waited += 50) await sleep(50) }
    let left = []
    for (let waited = 0; ; waited += 200) {
      try { left = alive(rec, observe(rec)); unknown = null } catch (e) { unknown = e.message; left = []; break }
      if (!left.length || waited >= goneMs) break
      for (const d of left) { try { kill(d.pid, 'SIGKILL'); if (!killed.includes(d.pid)) killed.push(d.pid) } catch { /* gone */ } }
      await sleep(200)
    }
    // A readable table now does not repair an earlier gap: what started unseen is not in rec.descendants.
    if (!unknown && rec.gap) unknown = `the process table could not be read at one point while the app ran (${rec.gap}); children started then cannot be traced any more`
    const rootExited = !rootAlive(rec)
    const result = { label: rec.label, pid: rec.pid, rootExited, killed, survivors: left.map((d) => `${d.pid} ${d.cmd.slice(0, 120)}`), unknown, ...(unknown ? { error: `descendants not verified: ${unknown}` } : {}), verified: rootExited && !unknown && left.length === 0 }
    if (result.verified) { rec.stopped = result; records.delete(rec) }
    return result
  }
  let timer = null
  return {
    adopt, sample, alive, stop, rootAlive, records,
    stopAll: async (opts) => { const out = []; for (const rec of [...records]) out.push(await stop(rec, opts)); return out },
    observe,
    startSampling: (ms = 1000) => { timer ??= setInterval(() => { for (const rec of records) { try { observe(rec) } catch { /* recorded as rec.gap; next tick */ } } }, ms); timer.unref?.() },
    stopSampling: () => { if (timer) clearInterval(timer); timer = null },
  }
}
/** What a stop could NOT prove, in words; '' when the tree is verified gone. */
export function stopProblem(result) {
  if (!result) return 'the stop was never attempted'
  if (result.verified) return ''
  return [
    result.rootExited ? '' : `process ${result.pid} is STILL RUNNING (it did not exit after the kill)`,
    result.survivors?.length ? `still running: ${result.survivors.join(' | ')}` : '',
    result.unknown ? `its children could not be checked: ${result.unknown}` : '',
  ].filter(Boolean).join('; ')
}
/**
 * Spawns and owns in one step: the child is registered before anything can fail, and every
 * failure of `startup` stops the whole tree before the error leaves. The error says plainly
 * whether the app was confirmed stopped or not.
 */
export async function launchOwned({ owner, label, spawnChild, startup }) {
  const rec = owner.adopt(spawnChild(), label)
  try { return { rec, value: await startup(rec.child, rec) } } catch (err) {
    err.stopped = await owner.stop(rec)
    const problem = stopProblem(err.stopped)
    err.message = problem ? `${err.message}\nNOT CONFIRMED STOPPED: ${problem}` : `${err.message}\n(the app and its children were stopped, verified)`
    throw err
  }
}
/**
 * One watchdog tick. The watchdog stands by in its own process and remembers every descendant
 * of the app it has seen (pid + start time). While the test process lives it only watches.
 * Once the test process is gone it kills the app root (if still the same process) and every
 * remembered descendant still alive, also when the root exited first and left orphans. It
 * leaves when nothing it knows is alive. A reused pid (other start time) is never touched.
 */
export function watchdogTick(state, rows, parentAlive) {
  const byPid = new Map(rows.map((r) => [r.pid, r]))
  const same = (p) => { const r = byPid.get(p.pid); return !!r && r.lstart === p.lstart }
  const root = { pid: state.twin, lstart: state.lstart }
  const seeds = same(root) ? [root.pid] : []
  for (const d of state.known.values()) if (same(d)) seeds.push(d.pid)
  for (let i = 0; i < seeds.length; i++) for (const r of rows) {
    if (r.ppid !== seeds[i] || r.pid === state.twin || state.known.has(r.pid + '@' + r.lstart)) continue
    state.known.set(r.pid + '@' + r.lstart, { pid: r.pid, lstart: r.lstart })
    seeds.push(r.pid)
  }
  const alive = [...(same(root) ? [root] : []), ...[...state.known.values()].filter(same)]
  if (!alive.length) return { kill: [], exit: true }
  if (parentAlive) return { kill: [], exit: false }
  state.orphanTicks = (state.orphanTicks || 0) + 1
  return { kill: alive.map((p) => p.pid), exit: state.orphanTicks > 40 }
}
/** argv: parentPid twinPid twinLstart. */
export const WATCHDOG_SOURCE = `
const { execFileSync } = require('child_process')
const tick = ${watchdogTick.toString()}
const parent = Number(process.argv[1])
const state = { twin: Number(process.argv[2]), lstart: process.argv[3], known: new Map() }
const ps = () => execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,lstart=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\\n')
  .map((l) => l.match(/^\\s*(\\d+)\\s+(\\d+)\\s+(\\w{3}\\s+\\w{3}\\s+\\d+\\s+[\\d:]+\\s+\\d{4})\\s+(.*)$/)).filter(Boolean).map((m) => ({ pid: +m[1], ppid: +m[2], lstart: m[3].replace(/\\s+/g, ' ') }))
const alive = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }
setInterval(() => {
  let rows
  try { rows = ps() } catch { return }
  if (!rows.length) return
  const todo = tick(state, rows, alive(parent))
  for (const pid of todo.kill) { try { process.kill(pid, 'SIGKILL') } catch {} }
  if (todo.exit) process.exit(0)
}, 250)
`

// ── 6. The disk image ──
/** Mounts under `dir`. Throws when the mount table cannot be read: unknown is not empty. */
export function mountsUnder(dir, run = sysRun) {
  const r = run('/sbin/mount', [])
  const rows = r.code === 0 ? r.out.split('\n').map((l) => l.match(/^(\S+) on (.+) \([^()]*\)$/)).filter(Boolean) : []
  if (!rows.some(([, , at]) => at === '/')) throw new Error(`mount table unreadable (mount exit ${r.code}): ${r.out.slice(0, 160)}`)
  const roots = [dir, dir.replace(/^\/private\//, '/')]
  return rows.filter(([, , at]) => roots.some((root) => at === root || at.startsWith(root + '/'))).map(([, device, at]) => ({ device, at }))
}
/** Detaches until a READABLE mount table shows nothing under `dir`. ok is true only then. */
export async function detachVerified({ dir, device = null, run = sysRun, sleep = realSleep, tries = 3 }) {
  const attempts = []
  let unknown = null
  for (let i = 0; i <= tries; i++) {
    let left = null
    try { left = mountsUnder(dir, run); unknown = null } catch (e) { unknown = e.message }
    if (left && !left.length) return { ok: true, attempts, remaining: [] }
    if (i === tries) return { ok: false, attempts, remaining: (left ?? []).map((m) => `${m.device} on ${m.at}`), ...(unknown ? { unknown } : {}) }
    for (const target of new Set([...(device ? [device] : []), ...(left ?? []).map((m) => m.device)])) {
      const r = run('/usr/bin/hdiutil', ['detach', target, ...(i ? ['-force'] : [])])
      attempts.push({ target, force: i > 0, code: r.code, out: r.out.slice(0, 200) })
    }
    await sleep(500)
  }
}
/** Deletes the run folder only when a verified detach says nothing is mounted inside it. */
/** '' only when `stopped` (owner.stopAll's results) is a list in which every stop is verified. */
export function unverifiedStops(stopped) {
  if (!Array.isArray(stopped)) return 'the stop of the processes this run started has no result'
  return stopped.filter((s) => s?.verified !== true).map((s) => `${s?.label ?? 'a process'}: ${stopProblem(s)}`).join(' || ')
}
/**
 * The watchdogs are the last thing that can still end a process this run started (they act
 * once the test process is gone). They are retired only when every stop is verified.
 */
export function retireWatchdogs({ stopped, watchdogs, kill = (dog) => dog.kill('SIGKILL') }) {
  const open = unverifiedStops(stopped)
  if (open) return { retired: false, why: `left running to finish the cleanup after this process ends: ${open}` }
  for (const dog of watchdogs) if (dog.exitCode === null && dog.signalCode === null) { try { kill(dog) } catch { /* gone */ } }
  return { retired: true }
}
export function removeRunRoot({ root, detach, stopped, rm = (p) => rmSync(p, { recursive: true, force: true }) }) {
  const open = unverifiedStops(stopped)
  if (open) return { removed: false, why: `a process this run started is not verified gone; the run folder is kept as evidence (${open})` }
  if (detach?.ok !== true) return { removed: false, why: detach?.unknown ? `cannot tell whether an image is still mounted under ${root}: ${detach.unknown}` : `an image is still mounted under ${root}: ${(detach?.remaining ?? ['detach not verified']).join(', ')}` }
  rm(root)
  return { removed: true }
}

// ── 7. What macOS keeps outside any temp HOME (keyed by bundle id) ──
const LIBRARY_DIRS = ['Preferences', 'Preferences/ByHost', 'Saved Application State', 'Caches', 'HTTPStorages', 'WebKit', 'Application Support', 'Application Scripts', 'Containers', 'Cookies', 'Logs', 'LaunchAgents']
/**
 * Entries of the real ~/Library named after this run's bundle id (unique per run). A folder
 * that does not exist has none; a folder that cannot be listed is an error, not "none".
 */
export function libraryEntries(realHome, id, { list = (d) => readdirSync(d) } = {}) {
  const found = []
  for (const d of LIBRARY_DIRS) {
    let names
    try { names = list(join(realHome, 'Library', d)) } catch (e) {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') continue
      throw new Error(`cannot list ~/Library/${d} (${e.code ?? e.message}): entries of ${id} unknown${e.code === 'EPERM' ? ' (macOS privacy protection: the app this runs from needs Full Disk Access, or run in a test account)' : ''}`)
    }
    for (const n of names) if (n.includes(id)) found.push(join(realHome, 'Library', d, n))
  }
  return found.sort()
}
/** Removes exactly the entries this run created (absent before, named after its id); never by prefix. */
export function cleanOwnedLibrary({ before, after, id, run = sysRun, rm = (p) => rmSync(p, { recursive: true, force: true }) }) {
  const created = after.filter((p) => !before.includes(p) && p.includes(id))
  const foreign = after.filter((p) => before.includes(p))
  if (created.some((p) => p.endsWith(`/Library/Preferences/${id}.plist`))) run('/usr/bin/defaults', ['delete', id])
  for (const p of created) rm(p)
  return { created, foreign }
}

// ── 8. The founder's files, before and after ──
/**
 * Files the founder's own running Workspace, Codex sessions and Finder rewrite all day. They
 * are hashed like every other file. By default a difference in them FAILS the comparison too:
 * the test then cannot certify byte identity, whoever wrote them. Only the explicitly chosen
 * live mode (compareFounder({ live: true }), driver flag --founder-live) lets them differ, and
 * it reports "not certified", never "byte-identical". No hook, settings, MCP, skill, plugin or
 * credential file is on this list. `observer` files (transcripts, the scratch scanner's
 * listing of /private/tmp) are not searched for this run's markers in live mode.
 */
export const FOUNDER_VOLATILE = [
  {
    root: '.codex',
    why: 'state of Codex sessions running on this Mac (databases, history, session logs, caches)',
    observer: /^([^/]+\.sqlite(-wal|-shm)?|history\.jsonl|session_index\.jsonl|(sessions|shell_snapshots|log)(\/.*)?)$/,
    re: /^(\.DS_Store|[^/]+\.sqlite(-wal|-shm)?|history\.jsonl|session_index\.jsonl|models_cache\.json|version\.json|(sessions|shell_snapshots|thread-writer-locks|log|cache|\.tmp|tmp|app-server-control|app-server-daemon)(\/.*)?)$/,
  },
  {
    root: 'Library/Application Support/hormesis-workspace',
    why: "state the founder's running Workspace writes (database, journals, scrollback, cards, usage history, Chromium profile)",
    observer: /^(scrollback|scratch-gc)(\/.*)?$/,
    re: new RegExp('^(' + [
      '\\.DS_Store', 'workspace\\.db(-wal|-shm)?', 'account-history-v1\\.json', 'claude-plan-usage-v1\\.json', 'throughput-history-v1\\.json', 'restart-resume-launch\\.json',
      'surfaces\\.json', 'agent-interactions\\.json', 'agent-interactions-archive\\.jsonl', 'context-caps\\.json', 'judge-cards\\.json', 'graph-supervision\\.json',
      'window-state\\.json', 'claude-statusline-state[^/]*\\.json', 'Preferences', 'Network Persistent State', 'DIPS(-wal|-shm)?', 'SharedStorage(-wal|-shm)?',
      'Cookies(-journal)?', 'Trust Tokens(-journal)?', 'Singleton(Cookie|Lock|Socket)',
      '(surfaces|widgets|judge|scrollback|scratch-gc|graph-runs|graph-supervision-evidence|memory|monitors|perma-agents|review-return|idle-usage|attention|telemetry|agent-gc|pane-archive|retired|logs|'
        + 'Cache|Code Cache|GPUCache|DawnGraphiteCache|DawnWebGPUCache|Session Storage|Local Storage|blob_storage|Notification Resources|Partitions|shared_proto_db|Shared Dictionary|VideoDecodeStats|Crashpad)(/.*)?',
    ].join('|') + ')$'),
  },
]
/** The hard-rule locations (plus the skill folder, prefs and installed app the test also guards). */
export function founderTargets(home, { app = '/Applications/Hormesis Workspace.app' } = {}) {
  return [
    join(home, '.claude', 'settings.json'), join(home, '.claude.json'), join(home, '.codex'),
    join(home, 'Library/Application Support/hormesis-workspace'),
    join(home, '.agents', 'skills', 'hormesis-workspace'), join(home, 'Library/Preferences/com.hormesislabs.workspace.plist'),
    join(app, 'Contents/Info.plist'), join(app, 'Contents/Resources/app.asar'),
  ]
}
export function classifyFounderPath(home, p) {
  for (const v of FOUNDER_VOLATILE) {
    const root = join(home, v.root)
    if (p.startsWith(root + '/') && v.re.test(p.slice(root.length + 1))) return { volatile: true, why: v.why, observer: v.observer.test(p.slice(root.length + 1)) }
  }
  return { volatile: false }
}
function hashFile(p) {
  const h = createHash('sha256'), buf = Buffer.allocUnsafe(1 << 20)
  const fd = openSync(p, 'r')
  try { for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(buf.subarray(0, n)) } finally { closeSync(fd) }
  return h.digest('hex')
}
/**
 * path → entry, for every file under the targets. EVERY regular file is hashed (sha256 of its
 * bytes; the digest stays in memory: reports carry sizes only). A symlink is recorded with its
 * text AND what it points at: the target file's bytes are hashed, a target folder is walked,
 * a dangling link is recorded as such. Anything that cannot be read is `unreadable`, which
 * never compares equal.
 */
export function snapshotFounder(home, targets = founderTargets(home)) {
  const snap = new Map()
  const walked = new Set(), linked = new Map()
  const file = (p, size, extra = {}) => {
    try { return { t: 'f', size, sha: hashFile(p), ...extra } } catch (e) { return e.code === 'ENOENT' ? null : { t: 'unreadable', err: e.code ?? String(e) } }
  }
  const folder = (p) => {
    let real
    try { real = realpathSync(p) } catch (e) { snap.set(p, { t: 'unreadable', err: e.code }); return }
    if (walked.has(real)) return
    walked.add(real)
    let names
    try { names = readdirSync(p).sort() } catch (e) { snap.set(p, { t: 'unreadable', err: e.code }); return }
    for (const n of names) visit(join(p, n), false)
  }
  const visit = (p, top) => {
    let st
    try { st = lstatSync(p) } catch (e) { if (top || e.code !== 'ENOENT') snap.set(p, e.code === 'ENOENT' ? { t: 'absent' } : { t: 'unreadable', err: e.code }); return }
    if (st.isSymbolicLink()) {
      let link
      try { link = readlinkSync(p) } catch (e) { snap.set(p, { t: 'unreadable', err: e.code }); return }
      let target
      try { target = statSync(p) } catch (e) { snap.set(p, e.code === 'ENOENT' ? { t: 'l', link, to: 'nothing' } : { t: 'unreadable', err: e.code }); return }
      if (target.isFile()) {
        // Many links can share one target (forty links to one large binary): its bytes are read once per snapshot.
        let real = p
        try { real = realpathSync(p) } catch { /* hash through the link */ }
        if (!linked.has(real)) linked.set(real, file(p, target.size, { t: 'l', to: 'file' }))
        const entry = linked.get(real)
        snap.set(p, !entry ? { t: 'l', link, to: 'nothing' } : entry.t === 'unreadable' ? entry : { ...entry, link })
        return
      }
      snap.set(p, { t: 'l', link, to: target.isDirectory() ? 'folder' : 'other' })
      if (target.isDirectory()) folder(p)
      return
    }
    if (st.isDirectory()) { snap.set(p, { t: 'd' }); folder(p); return }
    if (!st.isFile()) { snap.set(p, { t: 'other' }); return }
    const entry = file(p, st.size)
    if (entry) snap.set(p, entry)
  }
  for (const t of targets) visit(t, true)
  return snap
}
const sameEntry = (a, b) => !!a && !!b && a.t === b.t && a.t !== 'unreadable' && (
  a.t === 'f' ? a.size === b.size && a.sha === b.sha
    : a.t === 'l' ? a.link === b.link && a.to === b.to && a.size === b.size && a.sha === b.sha
      : true)
const brief = (e) => (!e ? 'absent' : e.t === 'f' ? `file ${e.size} b` : e.t === 'l' ? `link to ${e.to}` : e.t === 'unreadable' ? `unreadable (${e.err})` : e.t)
/**
 * strict: differences in files nobody but the founder's deliberate action should change.
 * volatile: differences in the live-state files (FOUNDER_VOLATILE), by content.
 * traces: live-state files that changed AND carry one of this run's markers.
 * certified: true only when there is NO difference at all: the one case in which the result
 * may be called byte-identical.
 * ok: `certified` by default. With { live: true } (explicitly chosen): no strict difference
 * and no trace; `certified` stays false and must be reported as such.
 */
export function compareFounder(before, after, { home, markers = [], live = false, read = (p) => readFileSync(p), scanLimit = 64 * 1024 * 1024 }) {
  const strict = [], volatile = [], traces = []
  for (const p of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(p), b = after.get(p)
    if (sameEntry(a, b)) continue
    const row = { path: p, change: !a ? 'added' : !b ? 'removed' : a.t === 'unreadable' || b.t === 'unreadable' ? 'unreadable: identity not proven' : 'changed', before: brief(a), after: brief(b) }
    const c = classifyFounderPath(home, p)
    if (!c.volatile) { strict.push(row); continue }
    row.why = c.why
    if (b && (b.t === 'f' || (b.t === 'l' && b.to === 'file')) && markers.length) {
      if (c.observer) row.markerScan = 'not scanned (transcript or /private/tmp listing)'
      else if (b.size > scanLimit) row.markerScan = 'skipped (size)'
      else { try { const bytes = read(p); if (markers.some((m) => bytes.includes(m))) traces.push(p) } catch (e) { row.markerScan = `unreadable (${e.code ?? e})` } }
    }
    volatile.push(row)
  }
  const certified = strict.length === 0 && volatile.length === 0
  return { ok: live ? strict.length === 0 && traces.length === 0 : certified, certified, mode: live ? 'live' : 'strict', strict, volatile, traces }
}
