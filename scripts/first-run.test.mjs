// Failure-path proofs of the first-run test's guards (lane 369 r4). Nothing here starts the
// app, mounts an image or touches the real home: Electron, the process table, hdiutil and the
// home folder are fakes. The barrier and watchdog tests start small real processes (plain
// node with a fake `electron` package, /bin/sleep) under a temp folder.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'
import {
  armedProblem, barrierSource, barrierVerdict, classifyFounderPath, cleanOwnedLibrary, compareFounder, createOwner, detachVerified, fuseProblems,
  guiSessionProblem, installBarrier, launchOwned, libraryEntries, mountsUnder, parsePs, readFuses, removeRunRoot, retireWatchdogs, rigMain,
  RIG_REQUIRED, snapshotFounder, stopProblem, unverifiedStops, WATCHDOG_SOURCE, watchdogTick,
} from './first-run-lib.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const nodeRequire = createRequire(import.meta.url)
const scratch = (t) => { const d = realpathSync(mkdtempSync(join(tmpdir(), 'first-run-probe-'))); t.after(() => rmSync(d, { recursive: true, force: true })); return d }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const ENV = { PATH: '/usr/bin:/bin' } // nothing of the caller's environment reaches a child started here

// ── A fake Electron main process (same shape as the real one where the guards touch it) ──
function fakeElectron(mode = {}) {
  let ids = 0
  const real = { opened: [], notified: [], shown: [], built: [] }
  class BaseWindow extends EventEmitter {
    constructor(options = {}) {
      super()
      Object.assign(this, { id: ++ids, opacity: 1, visible: false, focusable: true, clickThrough: false, title: '', webContents: { once() {}, on() {}, getURL: () => 'app://x' } })
      this._init()
      // Like Electron: native code applies the options AFTER the JS half (_init) has run.
      if (options.opacity !== undefined && !mode.opacitySticks) this.opacity = options.opacity
      if (options.show !== false) { this.visible = true; real.shown.push(this.id) }
      real.built.push({ show: options.show, opacity: options.opacity })
    }
  }
  Object.assign(BaseWindow.prototype, {
    _init() {},
    show() { this.visible = true; real.shown.push(this.id) },
    showInactive() { this.shownInactive = true },
    focus() { this.focused = true },
    setOpacity(v) { if (mode.opacityThrows) throw new Error('opacity failed'); if (!mode.opacitySticks) this.opacity = v },
    getOpacity() { return this.opacity },
    setIgnoreMouseEvents(v) { this.clickThrough = v },
    setFocusable(v) { this.focusable = v },
    isVisible() { return this.visible },
    isDestroyed() { return false },
    setTitle(t) { this.title = t },
    getTitle() { return this.title },
    setFullScreen() { this.fullScreen = true },
  })
  const app = Object.assign(new EventEmitter(), { whenReady: () => new Promise(() => {}), setLoginItemSettings: () => { real.loginItem = true }, focus: () => { real.appFocused = true } })
  class BrowserWindow extends BaseWindow {}
  if (!mode.noInit) BrowserWindow.prototype._init = function () { BaseWindow.prototype._init.call(this); app.emit('browser-window-created', {}, this) }
  const safeStorage = { isEncryptionAvailable: () => true, encryptString: () => { real.keychain = true; return Buffer.from('enc') }, decryptString: () => { real.keychain = true; return 'plain' }, encryptStringAsync: async () => { real.keychain = true } }
  if (mode.frozenStorage) Object.freeze(safeStorage)
  class Notification { constructor(o) { Object.assign(this, o) } }
  Notification.prototype.show = function () { real.notified.push(this.title) }
  if (mode.lockedNotification) Object.defineProperty(Notification.prototype, 'show', { value: Notification.prototype.show, writable: false, configurable: false })
  const shell = { openExternal: async (u) => { real.opened.push(u) }, openPath: async (p) => { real.opened.push(p); return '' } }
  if (mode.lockedShell) Object.defineProperty(shell, 'openExternal', { value: shell.openExternal, writable: false, configurable: false })
  const dialog = { showOpenDialog: async () => { real.dialog = true }, showMessageBox: async () => { real.dialog = true }, showErrorBox: () => { real.dialog = true }, showSaveDialog: async () => { real.dialog = true } }
  // Electron's exports: fixed getters (enumerable, not configurable), held by module cache entries.
  const electron = {}
  for (const [name, value] of Object.entries({ app, BrowserWindow, BaseWindow, safeStorage, Notification, shell, dialog })) Object.defineProperty(electron, name, { enumerable: true, get: () => value })
  class Module { constructor(id) { this.id = id; this.exports = {} } }
  Module._cache = {}
  for (const key of ['electron', 'electron/main', 'electron/common']) { const m = new Module('electron'); m.filename = key; Object.defineProperty(m, 'exports', { get: () => electron }); Module._cache[key] = m }
  if (mode.frozenCache) Object.freeze(Module._cache)
  return { electron, Module, real, native: { BrowserWindow, BaseWindow } }
}
function arm(t, mode = {}, rig = rigMain) {
  const control = mode.noControl ? '/nonexistent/first-run-probe' : scratch(t)
  const fake = fakeElectron(mode)
  const killed = []
  const proc = { pid: 4242, kill: (pid, sig) => killed.push(`${pid} ${sig}`), versions: { electron: '42.7.1' } }
  const require = (name) => {
    if (name === 'electron') { if (mode.electronThrows) throw new Error('Cannot find module electron'); return mode.electronNotReady ? {} : fake.Module._cache.electron.exports }
    if (name === 'module') return fake.Module
    // The folder is writable, but the write of the guard record itself fails.
    if (name === 'fs' && mode.recordWriteFails) { const fs = nodeRequire('fs'); return { ...fs, appendFileSync: (file, data) => { if (String(data).includes('"rig-armed"')) throw new Error('ENOSPC: no space left'); return fs.appendFileSync(file, data) } } }
    return nodeRequire(name)
  }
  const ack = rig(require, control, RIG_REQUIRED, proc)
  const events = () => (existsSync(join(control, 'rig-events.jsonl')) ? readFileSync(join(control, 'rig-events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [])
  return { ack, ...fake, appSees: () => require('electron'), killed, events, control }
}

// ── The guards ──
test('guards: every required replacement is installed, read back and acknowledged', { skip: process.platform !== 'darwin' }, (t) => {
  const { ack, appSees, real, events } = arm(t)
  assert.equal(ack.ok, true)
  assert.deepEqual(RIG_REQUIRED.filter((name) => !ack.verified.includes(name)), [])
  const electron = appSees()
  assert.equal(electron.safeStorage.isEncryptionAvailable(), false)
  assert.throws(() => electron.safeStorage.encryptString('secret'), /safeStorage is off/)
  assert.throws(() => electron.safeStorage.decryptString(Buffer.from('x')), /safeStorage is off/)
  new electron.Notification({ title: 'hello' }).show()
  electron.app.setLoginItemSettings({ openAtLogin: true })
  assert.deepEqual([real.keychain, real.notified, real.loginItem], [undefined, [], undefined])
  // The guards' own read-back probes are not counted as the app calling safeStorage.
  assert.deepEqual(events().filter((e) => e.event === 'safeStorage').map((e) => e.name), ['isEncryptionAvailable', 'encryptString', 'decryptString'])
  assert.ok(events().some((e) => e.event === 'rig-armed'))
})

test('guard record: what the guards write to disk is what the test accepts (armedProblem on the real record); a failed write gives neither a record nor an ok', { skip: process.platform !== 'darwin' }, (t) => {
  // Success: the record as serialized by rigMain, read back from the file, through the driver's own check.
  const good = arm(t)
  assert.equal(good.ack.ok, true)
  const armed = good.events().filter((e) => e.event === 'rig-armed')
  assert.equal(armed.length, 1)
  assert.deepEqual(RIG_REQUIRED.filter((name) => !armed[0].verified.includes(name)), [])
  assert.deepEqual([...armed[0].verified].sort(), [...good.ack.verified].sort()) // the record and the answer agree
  assert.equal(armedProblem(good.events(), 0), '')
  // The driver uses exactly this check, with the launch time, and nothing weaker beside it.
  const driver = readFileSync(join(HERE, 'first-run-test.mjs'), 'utf8')
  assert.match(driver, /const unarmed = armedProblem\(rigEvents\(\), started\)\n\s+if \(unarmed\) throw new Error\(unarmed\)/)
  assert.doesNotMatch(driver, /RIG_REQUIRED/)
  // The check itself: an older record, a missing name, a record without a list.
  assert.match(armedProblem(good.events(), Date.now() + 60_000), /without a guard record/)
  assert.match(armedProblem([{ ...armed[0], verified: armed[0].verified.filter((n) => n !== 'control') }], 0), /missing: control/)
  assert.match(armedProblem([{ event: 'rig-armed', at: 5 }], 0), /missing: control, safeStorage/)
  // The record cannot be written although the folder is writable: no ok, no record.
  const full = arm(t, { recordWriteFails: true })
  assert.equal(full.ack.ok, false)
  assert.match(full.ack.failures.join(' | '), /control: cannot write the guard record/)
  assert.equal(full.ack.classes, undefined)
  assert.match(armedProblem(full.events(), 0), /without a guard record/)
  // The folder is not writable: no ok, no record.
  const none = arm(t, { noControl: true })
  assert.equal(none.ack.ok, false)
  assert.match(armedProblem(none.events(), 0), /without a guard record/)
  // A guard that did not take: no complete record is published for the test to accept.
  for (const mode of [{ lockedShell: true }, { noInit: true }, { frozenCache: true }]) {
    const partial = arm(t, mode)
    assert.equal(partial.ack.ok, false)
    assert.match(armedProblem(partial.events(), 0), /without a guard record/, JSON.stringify(mode))
  }
})

test('guards: links and dialogs are recorded, never executed',{ skip: process.platform !== 'darwin' }, async (t) => {
  const { appSees, real, events, control } = arm(t)
  const electron = appSees()
  await electron.shell.openExternal('https://example.test/')
  await electron.shell.openPath('/Applications')
  assert.deepEqual(await electron.dialog.showOpenDialog(), { canceled: true, filePaths: [] })
  writeFileSync(join(control, 'dialog-path.txt'), '/tmp/My First Project\n')
  assert.deepEqual(await electron.dialog.showOpenDialog(), { canceled: false, filePaths: ['/tmp/My First Project'] })
  assert.deepEqual(await electron.dialog.showMessageBox({ message: 'Quit?', defaultId: 1 }), { response: 1, checkboxChecked: false })
  electron.dialog.showErrorBox('t', 'c')
  assert.deepEqual([real.opened, real.dialog], [[], undefined])
  assert.deepEqual(events().filter((e) => e.event === 'openExternal').map((e) => e.url), ['https://example.test/'])
})

test('guards refuse (no ok) when Electron is not there, a replacement does not take, the record cannot be written or the window hook is missing', { skip: process.platform !== 'darwin' }, (t) => {
  for (const [mode, why] of [
    [{ electronNotReady: true }, /electron/], [{ electronThrows: true }, /electron/],
    [{ frozenStorage: true }, /safeStorage\.encryptString: still the original/], [{ lockedNotification: true }, /Notification\.show/], [{ lockedShell: true }, /shell\.openExternal/],
    [{ noControl: true }, /control: cannot write/], [{ noInit: true }, /window\._init/],
    [{ frozenCache: true }, /window\.constructor: the app would still receive the unguarded window class/],
  ]) {
    const { ack } = arm(t, mode)
    assert.equal(ack.ok, false, JSON.stringify(mode))
    assert.match(ack.failures.join(' | '), why)
    assert.equal(ack.classes, undefined)
  }
  assert.equal(arm(t, { frozenStorage: true }).electron.safeStorage.isEncryptionAvailable(), true) // the original is live: the barrier must not load the app
})

test('guards: whatever options the app passes, the window is constructed hidden and transparent', { skip: process.platform !== 'darwin' }, (t) => {
  const { ack, appSees, real, killed, events } = arm(t)
  const { BrowserWindow, BrowserWindow: Pop, BaseWindow } = appSees()
  assert.equal(BrowserWindow, ack.classes.BrowserWindow)
  assert.equal(appSees().BaseWindow, ack.classes.BaseWindow)
  const saved = { show: true, opacity: 0.9 }
  const options = [
    { show: true }, { show: false, 'show': true, 'opacity': 1 }, { ['sh' + 'ow']: true, ['opa' + 'city']: 1 }, { show: false, ...saved }, {}, undefined,
  ]
  const windows = options.map((o) => new BrowserWindow(o))
  windows.push(new Pop({ show: true, opacity: 1 }), new BaseWindow({ show: true, opacity: 1 }), new (class Sub extends BrowserWindow {})({ show: true, opacity: 1 }))
  assert.deepEqual(real.built, windows.map(() => ({ show: false, opacity: 0 })))
  assert.deepEqual(real.shown, [])
  for (const w of windows) assert.deepEqual({ opacity: w.opacity, visible: w.visible, clickThrough: w.clickThrough, focusable: w.focusable }, { opacity: 0, visible: false, clickThrough: true, focusable: false })
  assert.ok(windows[0] instanceof BrowserWindow)
  assert.deepEqual(killed, [])
  assert.equal(events().filter((e) => e.event === 'window-created').length, windows.length)
  const w = windows[0]
  w.show(); w.focus(); w.setOpacity(1); w.setFocusable(true); w.setIgnoreMouseEvents(false); w.setFullScreen(true)
  assert.deepEqual({ opacity: w.opacity, shownInactive: w.shownInactive, visible: w.visible, focused: w.focused, focusable: w.focusable, clickThrough: w.clickThrough, fullScreen: w.fullScreen },
    { opacity: 0, shownInactive: true, visible: false, focused: undefined, focusable: false, clickThrough: true, fullScreen: undefined })
  assert.match(w.title, /^RIG · first-run · /)
})

test('guards: a window built around the guarded class ends the process in its constructor, before native code applies any option', { skip: process.platform !== 'darwin' }, (t) => {
  for (const reach of [(x) => x.native.BrowserWindow, (x) => x.native.BaseWindow, (x) => Object.getPrototypeOf(x.appSees().BrowserWindow), (x) => x.electron.BrowserWindow]) {
    const rigged = arm(t)
    const Unguarded = reach(rigged)
    assert.throws(() => new Unguarded({ show: true, opacity: 1 }), /constructed outside the guarded constructor/)
    assert.deepEqual(rigged.killed, ['4242 SIGKILL'])
    assert.deepEqual([rigged.real.shown, rigged.real.built], [[], []]) // killed in _init: options never applied, never shown
    assert.match(rigged.events().find((e) => e.event === 'rig-violation').why, /outside the guarded constructor/)
  }
})

test('guards: a window guard that cannot hold ends the process (never swallowed)', { skip: process.platform !== 'darwin' }, (t) => {
  for (const mode of [{ opacityThrows: true }, { opacitySticks: true }]) {
    const { appSees, real, killed, events } = arm(t, mode)
    const { BrowserWindow } = appSees()
    assert.throws(() => new BrowserWindow({ show: true }), /first-run rig violation/)
    assert.deepEqual(killed, ['4242 SIGKILL'])
    assert.deepEqual(real.shown, [])
    assert.match(events().find((e) => e.event === 'rig-violation').why, /window guard failed in BrowserWindow\._init/)
  }
  const shadow = arm(t)
  const w = new (shadow.appSees().BrowserWindow)({ show: false })
  w.show = () => {}
  assert.throws(() => w.showInactive(), /is no longer the guard/)
  assert.deepEqual(shadow.killed, ['4242 SIGKILL'])
})

test('guards: the source that is shipped into the app is self-contained (runs in an empty realm)', { skip: process.platform !== 'darwin' }, (t) => {
  const isolated = vm.runInNewContext(`(${rigMain.toString()})`, { Buffer })
  const { ack, appSees, electron } = arm(t, {}, isolated)
  assert.equal(ack.ok, true)
  assert.deepEqual(RIG_REQUIRED.filter((n) => !ack.verified.includes(n)), [])
  const w = new (appSees().BrowserWindow)({ show: true, opacity: 1 })
  assert.deepEqual([w.opacity, w.visible], [0, false])
  assert.equal(Object.prototype.hasOwnProperty.call(electron.safeStorage, 'hasOwnProperty'), false)
})

// ── The barrier: real processes, nobody attached ──
// A stand-in `electron` package for plain node. FAKE_MODE breaks one thing at a time.
const FAKE_ELECTRON = String.raw`
const { EventEmitter } = require('events')
const fs = require('fs')
const mode = process.env.FAKE_MODE || ''
const note = (line) => fs.appendFileSync(process.env.FAKE_LOG, line + '\n')
class BaseWindow extends EventEmitter {
  constructor(options = {}) {
    super(); this.id = 1; this.opacity = 1; this.visible = false; this.webContents = { once() {}, on() {}, getURL: () => 'app://x' }
    this._init()
    if (options.opacity !== undefined) this.opacity = options.opacity
    if (options.show !== false) this.visible = true
    note('window built show=' + options.show + ' opacity=' + options.opacity + ' visible=' + this.visible)
  }
}
Object.assign(BaseWindow.prototype, { _init() {}, show() { this.visible = true; note('NATIVE SHOW') }, showInactive() {}, focus() {}, setOpacity(v) { this.opacity = v }, getOpacity() { return this.opacity },
  setIgnoreMouseEvents() {}, setFocusable() {}, isVisible() { return this.visible }, isDestroyed() { return false }, setTitle() {}, getTitle() { return '' } })
class BrowserWindow extends BaseWindow {}
const app = Object.assign(new EventEmitter(), { whenReady: () => new Promise(() => {}), setAppPath: (p) => note('setAppPath ' + p) })
BrowserWindow.prototype._init = function () { BaseWindow.prototype._init.call(this); app.emit('browser-window-created', {}, this) }
const safeStorage = { isEncryptionAvailable: () => true, encryptString: () => { note('KEYCHAIN'); return Buffer.from('x') }, decryptString: () => { note('KEYCHAIN'); return '' } }
if (mode === 'frozen-storage') Object.freeze(safeStorage)
class Notification { show() { note('NOTIFICATION SHOWN') } }
const shell = { openExternal: async (u) => note('OPENED ' + u) }
const dialog = { showOpenDialog: async () => note('DIALOG'), showMessageBox: async () => note('DIALOG'), showErrorBox: () => note('DIALOG') }
for (const [name, value] of Object.entries({ app, BrowserWindow, BaseWindow, safeStorage, Notification, shell, dialog })) Object.defineProperty(module.exports, name, { enumerable: true, get: () => value })
`
const FAKE_APP = String.raw`
import { appendFileSync } from 'node:fs'
import electron from 'electron'
const { BrowserWindow, safeStorage, shell, Notification } = electron
appendFileSync(process.env.FAKE_LOG, 'APP CODE RAN\n')
const w = new BrowserWindow({ show: true, "opacity": 1 })
w.show()
appendFileSync(process.env.FAKE_LOG, 'app sees opacity=' + w.opacity + ' visible=' + w.visible + ' storage=' + safeStorage.isEncryptionAvailable() + '\n')
await shell.openExternal('https://example.test/')
new Notification().show()
process.exit(0)
`
function barrierFixture(t, { control, esmBypass = false } = {}) {
  const dir = scratch(t)
  const controlDir = control ?? join(dir, 'control')
  if (!control) mkdirSync(controlDir)
  mkdirSync(join(dir, 'node_modules/electron'), { recursive: true })
  writeFileSync(join(dir, 'node_modules/electron/index.js'), FAKE_ELECTRON)
  // esmBypass: an ESM import of the package gets a different file that hands out the unguarded class.
  writeFileSync(join(dir, 'node_modules/electron/package.json'), JSON.stringify(esmBypass ? { name: 'electron', exports: { import: './esm.mjs', require: './index.js' } } : { name: 'electron', main: 'index.js' }))
  if (esmBypass) writeFileSync(join(dir, 'node_modules/electron/esm.mjs'), "import { createRequire } from 'node:module'\nconst real = createRequire(import.meta.url)('./index.js')\nexport const BrowserWindow = Object.getOwnPropertyDescriptor(real, 'BrowserWindow').get()\nexport default real\n")
  writeFileSync(join(dir, 'app.mjs'), FAKE_APP)
  writeFileSync(join(dir, 'barrier.mjs'), barrierSource({ control: controlDir, appPath: join(dir, 'payload/app.asar'), entry: pathToFileURL(join(dir, 'app.mjs')).href }))
  const log = join(dir, 'fake.log')
  writeFileSync(log, '')
  const launch = (mode = '') => new Promise((resolve) => {
    // Started with no pipe, no debugger and no channel: whatever happens, happens inside the process.
    const child = spawn(process.execPath, [join(dir, 'barrier.mjs')], { cwd: dir, stdio: 'ignore', env: { ...ENV, FAKE_MODE: mode, FAKE_LOG: log } })
    child.on('exit', (code, signal) => resolve({ code, signal, log: readFileSync(log, 'utf8'), events: existsSync(join(controlDir, 'rig-events.jsonl')) ? readFileSync(join(controlDir, 'rig-events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [], pid: child.pid }))
  })
  return { dir, launch }
}

test('barrier: with the guards proven, the app code runs behind them (hidden window, no keychain, no link, no notification)', { skip: process.platform !== 'darwin' }, async (t) => {
  const { dir, launch } = barrierFixture(t)
  const run = await launch()
  assert.deepEqual([run.code, run.signal], [0, null])
  assert.match(run.log, /^setAppPath .*payload\/app\.asar\nAPP CODE RAN\nwindow built show=false opacity=0 visible=false\napp sees opacity=0 visible=false storage=false\n$/)
  assert.doesNotMatch(run.log, /NATIVE SHOW|KEYCHAIN|OPENED|NOTIFICATION SHOWN|DIALOG/)
  assert.equal(barrierVerdict(run.events, 0, run.pid), 'passed')
  assert.equal(barrierVerdict(run.events, 0, run.pid + 1), null) // another process's record does not count
  assert.ok(existsSync(join(dir, 'barrier.mjs')))
})

test('barrier: when a guard cannot be proven the process ends itself and the app code NEVER runs, with nobody attached to stop it', { skip: process.platform !== 'darwin' }, async (t) => {
  const frozen = await barrierFixture(t).launch('frozen-storage')
  assert.equal(frozen.signal, 'SIGKILL')
  assert.doesNotMatch(frozen.log, /APP CODE RAN|window built/)
  assert.match(barrierVerdict(frozen.events, 0, frozen.pid), /^refused: guards not in place: .*safeStorage\.encryptString: still the original/)

  const noRecord = await barrierFixture(t, { control: '/nonexistent/first-run-probe' }).launch()
  assert.equal(noRecord.signal, 'SIGKILL')
  assert.doesNotMatch(noRecord.log, /APP CODE RAN/)

  const bypass = await barrierFixture(t, { esmBypass: true }).launch()
  assert.equal(bypass.signal, 'SIGKILL')
  assert.doesNotMatch(bypass.log, /APP CODE RAN/)
  assert.match(barrierVerdict(bypass.events, 0, bypass.pid), /refused: an import of electron still hands out the unguarded BrowserWindow/)
})

test('barrier source: the app entry is imported last, after every refusal point, and nothing waits for a controller', { skip: process.platform !== 'darwin' }, () => {
  const source = barrierSource({ control: '/c', appPath: '/a/payload/app.asar', entry: 'file:///a/payload/app.asar/dist/main/index.js' })
  const entryAt = source.lastIndexOf('await import("file:///a/payload/app.asar/dist/main/index.js")')
  assert.ok(entryAt > 0 && source.trimEnd().endsWith('await import("file:///a/payload/app.asar/dist/main/index.js")'))
  for (const refusal of ['guards not in place', 'guards not proven', 'still hands out the unguarded', 'setAppPath failed', 'cannot record the barrier']) assert.ok(source.indexOf(refusal) > 0 && source.indexOf(refusal) < entryAt, refusal)
  assert.doesNotMatch(source, /inspect|debugger|WebSocket|waitFor|process\.send/)
})

test('installBarrier: the app archive moves where Electron cannot load it, and the barrier becomes the entry point', { skip: process.platform !== 'darwin' }, (t) => {
  const app = join(scratch(t), 'HW First Run Test.app')
  const resources = join(app, 'Contents/Resources')
  mkdirSync(join(resources, 'app.asar.unpacked/node_modules/node-pty'), { recursive: true })
  writeFileSync(join(resources, 'app.asar'), 'ARCHIVE-BYTES')
  writeFileSync(join(resources, 'app-update.yml'), 'provider: generic')
  const done = installBarrier({ app, control: '/run/control', readPackageJson: () => ({ name: 'hormesis-workspace', productName: 'Hormesis Workspace', version: '1.0.0', type: 'module', main: 'dist/main/index.js' }) })
  assert.equal(existsSync(join(resources, 'app.asar')), false)
  assert.equal(existsSync(join(resources, 'app.asar.unpacked')), false)
  assert.equal(readFileSync(join(resources, 'payload/app.asar'), 'utf8'), 'ARCHIVE-BYTES')
  assert.ok(existsSync(join(resources, 'payload/app.asar.unpacked/node_modules/node-pty')))
  assert.deepEqual(JSON.parse(readFileSync(join(resources, 'app/package.json'), 'utf8')), { name: 'hormesis-workspace', productName: 'Hormesis Workspace', version: '1.0.0', type: 'module', main: 'first-run-barrier.mjs' })
  const barrier = readFileSync(done.barrier, 'utf8')
  assert.ok(barrier.includes('"/run/control"') && barrier.trimEnd().endsWith(`await import(${JSON.stringify(pathToFileURL(join(resources, 'payload/app.asar/dist/main/index.js')).href)})`))
  assert.throws(() => installBarrier({ app, control: '/c', readPackageJson: () => ({ main: 'x.js' }) }), /no app\.asar/)
  const second = join(scratch(t), 'B.app')
  mkdirSync(join(second, 'Contents/Resources/app'), { recursive: true })
  writeFileSync(join(second, 'Contents/Resources/app.asar'), 'x')
  assert.throws(() => installBarrier({ app: second, control: '/c', readPackageJson: () => ({ main: 'x.js' }) }), /not a pristine copy/)
  assert.ok(existsSync(join(second, 'Contents/Resources/app.asar')))
})

// ── Owning processes; honest termination ──
const T0 = 'Wed Oct  8 08:56:01 2026', T1 = 'Wed Oct  8 08:56:02 2026', T2 = 'Wed Oct  8 09:10:00 2026'
function fakeHost(rows, { unkillable = [], psFails = () => false } = {}) {
  const procs = new Map(rows.map((r) => [r.pid, { ...r }]))
  const log = []
  const child = { pid: rows[0].pid, exitCode: null, signalCode: null }
  return {
    procs, log, child,
    run: (cmd) => {
      if (!cmd.endsWith('ps')) throw new Error(`unexpected ${cmd}`)
      log.push('table read')
      if (psFails()) return { code: 1, out: 'ps: operation not permitted' }
      return { code: 0, out: [...procs.values()].map((p) => `${String(p.pid).padStart(5)} ${String(p.ppid).padStart(5)} ${p.lstart} ${p.cmd}`).join('\n') }
    },
    kill: (pid, sig) => {
      log.push(`kill ${pid} ${sig}`)
      if (!procs.has(pid)) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
      if (unkillable.includes(pid)) return
      procs.delete(pid)
      for (const p of procs.values()) if (p.ppid === pid) p.ppid = 1 // orphans go to launchd
      if (pid === child.pid) child.signalCode = sig
    },
    sleep: async () => {},
  }
}
const TREE = [
  { pid: 500, ppid: 77, lstart: T0, cmd: '/run/Applications/HW First Run Test.app/Contents/MacOS/Hormesis Workspace' },
  { pid: 501, ppid: 500, lstart: T0, cmd: 'Hormesis Workspace Helper (GPU)' },
  { pid: 502, ppid: 500, lstart: T1, cmd: '/bin/zsh -l' },
  { pid: 503, ppid: 502, lstart: T1, cmd: 'du -sk /private/tmp/claude-501' },
  { pid: 900, ppid: 1, lstart: T0, cmd: '/Applications/Hormesis Workspace.app/Contents/MacOS/Hormesis Workspace' },
]

test('parsePs reads pid, ppid, start time and command', { skip: process.platform !== 'darwin' }, () => {
  assert.deepEqual(parsePs(`  501   500 ${T0} Hormesis Workspace Helper (GPU)\ngarbage`), [{ pid: 501, ppid: 500, lstart: 'Wed Oct 8 08:56:01 2026', cmd: 'Hormesis Workspace Helper (GPU)' }])
})

test('owner.stop: descendants are captured before the root is signalled, all are killed, the founder app is not', { skip: process.platform !== 'darwin' }, async () => {
  const host = fakeHost(TREE)
  const owner = createOwner(host)
  const rec = owner.adopt(host.child, 'twin')
  const result = await owner.stop(rec)
  assert.ok(host.log.indexOf('table read') >= 0 && host.log.indexOf('table read') < host.log.indexOf('kill 500 SIGKILL'))
  assert.deepEqual(host.log.filter((l) => l.startsWith('kill')).sort(), ['kill 500 SIGKILL', 'kill 501 SIGKILL', 'kill 502 SIGKILL', 'kill 503 SIGKILL'])
  assert.deepEqual([result.verified, result.rootExited, result.survivors, result.unknown], [true, true, [], null])
  assert.equal(stopProblem(result), '')
  assert.ok(host.procs.has(900))
  assert.equal(owner.records.size, 0)
})

test('owner: a descendant seen once is still killed after it was re-parented; a reused pid is left alone', { skip: process.platform !== 'darwin' }, async () => {
  const host = fakeHost(TREE)
  const owner = createOwner(host)
  const rec = owner.adopt(host.child, 'twin')
  owner.sample(rec)
  host.procs.delete(502) // the shell exits: its du child is re-parented to launchd
  host.procs.get(503).ppid = 1
  host.procs.set(501, { pid: 501, ppid: 1, lstart: T2, cmd: 'somebody else, same pid' }) // pid 501 reused by another program
  const result = await owner.stop(rec)
  const kills = host.log.filter((l) => l.startsWith('kill'))
  assert.ok(kills.includes('kill 503 SIGKILL'))
  assert.ok(!kills.includes('kill 501 SIGKILL'))
  assert.equal(host.procs.get(501).cmd, 'somebody else, same pid')
  assert.equal(result.verified, true)
})

test('owner.stop: a survivor, a root that will not die and an unreadable process table are each reported, never certified', { skip: process.platform !== 'darwin' }, async () => {
  const straggler = fakeHost(TREE, { unkillable: [503] })
  let owner = createOwner(straggler)
  let result = await owner.stop(owner.adopt(straggler.child, 'twin'), { goneMs: 400 })
  assert.deepEqual([result.verified, result.survivors.length], [false, 1])
  assert.match(stopProblem(result), /still running: 503 du -sk/)
  assert.equal(owner.records.size, 1)

  const immortal = fakeHost(TREE, { unkillable: [500] })
  owner = createOwner(immortal)
  result = await owner.stop(owner.adopt(immortal.child, 'twin'), { exitMs: 200, goneMs: 200 })
  assert.deepEqual([result.verified, result.rootExited], [false, false])
  assert.match(stopProblem(result), /process 500 is STILL RUNNING/)
  assert.equal(owner.records.size, 1)

  // ps fails throughout: the exact root is still signalled, but nothing about its children is certified.
  const blind = fakeHost(TREE, { psFails: () => true })
  owner = createOwner(blind)
  result = await owner.stop(owner.adopt(blind.child, 'twin'))
  assert.ok(blind.log.includes('kill 500 SIGKILL'))
  assert.deepEqual([result.verified, result.rootExited, result.survivors], [false, true, []])
  assert.match(result.unknown, /process table unreadable \(ps exit 1\)/)
  assert.match(stopProblem(result), /children could not be checked/)
  assert.equal(owner.records.size, 1)
  assert.throws(() => owner.alive([...owner.records][0]), /process table unreadable/)
  // An empty answer with exit 0 is not a process table either.
  assert.throws(() => createOwner({ run: () => ({ code: 0, out: '' }) }).sample({ child: {}, pid: 1, descendants: new Map() }), /process table unreadable/)
})

test('owner.stop: a process table that fails before the kill and reads fine afterwards is not a verified stop (a child seen by nobody is launchd\'s by then)', { skip: process.platform !== 'darwin' }, async () => {
  // Never sampled, every look before the kill fails; afterwards the table is readable and shows no descendant of the (dead) root.
  let fail = true
  const host = fakeHost(TREE, { psFails: () => fail })
  const kill = host.kill
  host.kill = (pid, sig) => { kill(pid, sig); fail = false }
  let owner = createOwner(host)
  let rec = owner.adopt(host.child, 'twin')
  let result = await owner.stop(rec)
  assert.ok(host.log.includes('kill 500 SIGKILL')) // the exact root is still stopped
  assert.ok(host.log.indexOf('kill 500 SIGKILL') >= 5) // after the retries
  assert.deepEqual([result.verified, result.rootExited, result.survivors], [false, true, []])
  assert.match(result.unknown, /could not be read at one point while the app ran .*cannot be traced any more/)
  assert.match(stopProblem(result), /children could not be checked/)
  assert.ok(owner.records.has(rec))
  assert.ok([501, 502, 503].every((pid) => host.procs.has(pid))) // the orphans it could not know about are still there: "verified" would have been false
  // Asking again does not turn it into a verified stop.
  assert.equal((await owner.stop(rec)).verified, false)

  // A failed look that is followed by a good one WHILE the root lives is repaired: the root leads to every child.
  let flaky = 2
  const host2 = fakeHost(TREE, { psFails: () => flaky-- > 0 })
  owner = createOwner(host2)
  rec = owner.adopt(host2.child, 'twin')
  result = await owner.stop(rec)
  assert.equal(result.verified, true)
  assert.deepEqual([...host2.procs.keys()], [900])

  // The same during the run (the 1 s sampling): a gap closed while the root lives is no gap; one left open at the root's exit stays.
  const host3 = fakeHost(TREE)
  let blind = false
  const run3 = host3.run
  host3.run = (cmd) => (blind ? { code: 1, out: 'ps: resource temporarily unavailable' } : run3(cmd))
  owner = createOwner(host3)
  rec = owner.adopt(host3.child, 'twin')
  owner.observe(rec)
  blind = true
  assert.throws(() => owner.observe(rec), /process table unreadable/)
  assert.match(rec.gap, /process table unreadable/)
  blind = false
  owner.observe(rec)
  assert.equal(rec.gap, null)
  blind = true
  assert.throws(() => owner.observe(rec))
  host3.procs.delete(500); host3.child.exitCode = 0 // the app quits on its own during the gap
  host3.procs.set(504, { pid: 504, ppid: 1, lstart: T2, cmd: 'started during the gap, now an orphan' })
  blind = false
  result = await owner.stop(rec)
  assert.equal(result.verified, false)
  assert.ok(host3.procs.has(504))
  assert.ok(owner.records.has(rec))
})

test('owner.stop (real processes): a real orphan missed by a failed look before the kill is alive afterwards, and the stop says "not verified"', { skip: process.platform !== 'darwin' }, async (t) => {
  const dir = scratch(t)
  const gone = (pid) => { try { process.kill(pid, 0); return false } catch { return true } }
  const until = async (fn, ms) => { for (const end = Date.now() + ms; Date.now() < end;) { if (fn()) return true; await wait(50) } return fn() }
  const pidFile = join(dir, 'child.pid')
  const standIn = ["const run = require('node:child_' + 'process')", "const c = run['spa' + 'wn']('/bin/sleep', ['60'], { stdio: 'ignore', env: { PATH: '/usr/bin:/bin' } })", `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid))`, 'setInterval(() => {}, 1000)'].join('\n')
  const app = spawn(process.execPath, ['-e', standIn], { stdio: 'ignore', env: ENV })
  let orphan = 0
  t.after(() => { try { app.kill('SIGKILL') } catch { /* gone */ } if (orphan) { try { process.kill(orphan, 'SIGKILL') } catch { /* gone */ } } })
  assert.equal(await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').length > 0, 5000), true)
  orphan = Number(readFileSync(pidFile, 'utf8'))
  // The real process table, except that it cannot be read until the root has been signalled.
  let blind = true
  const table = () => spawnSync('/bin/ps', ['-axo', 'pid=,ppid=,lstart=,command='], { encoding: 'utf8', env: ENV, maxBuffer: 32 * 1024 * 1024 })
  const owner = createOwner({
    run: () => { if (blind) return { code: 1, out: 'injected: process table unreadable' }; const r = table(); return { code: r.status, out: r.stdout ?? '' } },
    kill: (pid, sig) => { process.kill(pid, sig); blind = false },
  })
  const rec = owner.adopt(app, 'stand-in app')
  const result = await owner.stop(rec)
  assert.equal(result.rootExited, true)
  assert.deepEqual(result.killed, [app.pid])
  assert.equal(gone(orphan), false) // the child is alive, re-parented, and in no list of the owner
  assert.equal(rec.descendants.size, 0)
  assert.equal(result.verified, false)
  assert.ok(owner.records.has(rec))
})

test('cleanup with a stop that is not verified: the watchdogs are left running and the run folder is kept', { skip: process.platform !== 'darwin' }, () => {
  const verified = { label: 'first launch', pid: 500, rootExited: true, killed: [500], survivors: [], unknown: null, verified: true }
  const lost = { label: 'relaunch', pid: 600, rootExited: true, killed: [600], survivors: [], unknown: 'the process table could not be read at one point', verified: false }
  const detach = { ok: true, remaining: [] }
  for (const stopped of [[verified, lost], [{ ...verified, verified: false, rootExited: false }], undefined, null, [undefined], 'ok']) {
    const dogs = [{ exitCode: null, signalCode: null, kill: () => { throw new Error('a watchdog was killed') } }]
    const kept = retireWatchdogs({ stopped, watchdogs: dogs })
    assert.equal(kept.retired, false, JSON.stringify(stopped))
    assert.match(kept.why, /left running to finish the cleanup/)
    const removed = []
    const root = removeRunRoot({ root: '/fixture/run', detach, stopped, rm: (p) => removed.push(p) })
    assert.equal(root.removed, false)
    assert.match(root.why, /not verified gone|has no result/)
    assert.deepEqual(removed, [])
  }
  assert.match(unverifiedStops([verified, lost]), /^relaunch: its children could not be checked/)
  // Everything verified (or nothing was ever started): watchdogs retired, folder removed.
  for (const stopped of [[verified], []]) {
    const killed = []
    const dogs = [{ exitCode: null, signalCode: null, kill: (sig) => killed.push(sig) }, { exitCode: 0, signalCode: null, kill: () => killed.push('a finished one') }]
    assert.deepEqual(retireWatchdogs({ stopped, watchdogs: dogs }), { retired: true })
    assert.deepEqual(killed, ['SIGKILL'])
    const removed = []
    assert.deepEqual(removeRunRoot({ root: '/fixture/run', detach, stopped, rm: (p) => removed.push(p) }), { removed: true })
    assert.deepEqual(removed, ['/fixture/run'])
  }
  // The driver's cleanup goes through both, with the stop results, and kills no watchdog on its own.
  const driver = readFileSync(join(HERE, 'first-run-test.mjs'), 'utf8')
  const cleanup = driver.slice(driver.indexOf('const cleanupRun = '), driver.indexOf("for (const sig of ['SIGINT'"))
  assert.match(cleanup, /out\.stopped = await owner\.stopAll\(\)\n[^]*out\.watchdogs = retireWatchdogs\(\{ stopped: out\.stopped, watchdogs \}\)/)
  assert.match(cleanup, /removeRunRoot\(\{ root: ROOT, detach: out\.detach, stopped: out\.stopped \}\)/)
  assert.doesNotMatch(driver, /dog\.kill/)
})

test('launchOwned: the child is owned before startup runs; every startup failure stops the tree and says whether that was confirmed', { skip: process.platform !== 'darwin' }, async () => {
  for (const failure of ['the test copy did not pass its barrier (refused: guards not in place)', 'connectOverCDP: Timeout 30000ms exceeded', 'no app window over CDP']) {
    const host = fakeHost(TREE)
    const owner = createOwner(host)
    let ownedAtStartup = 0
    const error = await launchOwned({ owner, label: 'twin', spawnChild: () => host.child, startup: async () => { ownedAtStartup = owner.records.size; throw new Error(failure) } }).catch((e) => e)
    assert.equal(ownedAtStartup, 1)
    assert.equal(error.message, `${failure}\n(the app and its children were stopped, verified)`)
    assert.equal(error.stopped.verified, true)
    assert.deepEqual([...host.procs.keys()], [900])
  }
  // The kill does not take: the error must say so, not claim the app was stopped.
  const host = fakeHost(TREE, { unkillable: [500] })
  const owner = createOwner({ ...host, sleep: async () => {} })
  const stop = owner.stop
  owner.stop = (rec) => stop(rec, { exitMs: 200, goneMs: 200 })
  const error = await launchOwned({ owner, label: 'twin', spawnChild: () => host.child, startup: async () => { throw new Error('no app window over CDP') } }).catch((e) => e)
  assert.match(error.message, /^no app window over CDP\nNOT CONFIRMED STOPPED: process 500 is STILL RUNNING/)
  assert.doesNotMatch(error.message, /were stopped, verified/)
  assert.equal(owner.records.size, 1)
  await assert.rejects(launchOwned({ owner: createOwner(fakeHost(TREE)), label: 'twin', spawnChild: () => ({ pid: undefined }), startup: async () => {} }), /did not start/)
})

// ── Watchdog ──
const row = (pid, ppid, lstart = 'Thu Oct 8 09:00:00 2026') => ({ pid, ppid, lstart })
test('watchdogTick: remembers children, kills them after the test process died even when the root exited first, never a reused pid', { skip: process.platform !== 'darwin' }, () => {
  const state = { twin: 4101, lstart: 'Thu Oct 8 09:00:00 2026', known: new Map() }
  assert.deepEqual(watchdogTick(state, [row(4101, 99), row(4102, 4101), row(4103, 4102), row(7, 1)], true), { kill: [], exit: false })
  // Root gone, children orphaned, test process still alive: keep watching, touch nothing.
  assert.deepEqual(watchdogTick(state, [row(4102, 1), row(4103, 4102), row(7, 1)], true), { kill: [], exit: false })
  // A grandchild appears under a remembered orphan; then the test process dies.
  const todo = watchdogTick(state, [row(4102, 1), row(4103, 4102), row(4104, 4103), row(7, 1), row(4101, 1, 'Thu Oct 8 09:30:00 2026')], false)
  assert.deepEqual(todo.kill.sort(), [4102, 4103, 4104]) // not 4101: that pid now belongs to another program
  assert.equal(todo.exit, false)
  assert.deepEqual(watchdogTick(state, [row(7, 1), row(4102, 1, 'Thu Oct 8 09:31:00 2026')], false), { kill: [], exit: true })
  // Root alive when the test process dies: root and children.
  const fresh = { twin: 4101, lstart: 'Thu Oct 8 09:00:00 2026', known: new Map() }
  assert.deepEqual(watchdogTick(fresh, [row(4101, 99), row(4102, 4101)], false).kill.sort(), [4101, 4102])
})

test('watchdog source (as shipped): an orphan seen earlier is killed once the test process is gone', { skip: process.platform !== 'darwin' }, () => {
  let tick, rows = '4101 99 Thu Oct 8 09:00:00 2026 root\n4102 4101 Thu Oct 8 09:00:00 2026 child'
  let parentAlive = true
  const killed = [], exits = []
  vm.runInNewContext(WATCHDOG_SOURCE, {
    require: () => ({ execFileSync: () => rows }),
    process: { argv: ['node', '99', '4101', 'Thu Oct 8 09:00:00 2026'], kill: (pid, sig) => { if (sig === 0) { if (parentAlive) return; throw new Error('gone') } killed.push(pid) }, exit: (c) => exits.push(c) },
    setInterval: (fn) => { tick = fn },
  })
  tick()
  rows = '4102 1 Thu Oct 8 09:00:00 2026 child'; parentAlive = false; tick()
  assert.deepEqual([killed, exits], [[4102], []])
  rows = '1 0 Thu Oct 8 08:00:00 2026 launchd'; tick()
  assert.deepEqual(exits, [0])
})

test('watchdog (real processes): kills the app and its orphaned child when the test process dies; leaves when all is gone; never touches the test process', { skip: process.platform !== 'darwin' }, async (t) => {
  const dir = scratch(t)
  const lstartOf = (pid) => spawnSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='], { encoding: 'utf8', env: ENV }).stdout.replace(/\s+/g, ' ').trim()
  const gone = (pid) => { try { process.kill(pid, 0); return false } catch { return true } }
  const until = async (fn, ms) => { for (const end = Date.now() + ms; Date.now() < end;) { if (fn()) return true; await wait(50) } return fn() }
  const exited = (p) => new Promise((r) => (p.exitCode !== null || p.signalCode !== null ? r() : p.once('exit', r)))
  const within = (p, ms) => Promise.race([exited(p).then(() => true), wait(ms).then(() => false)])
  const started = [], pids = []
  t.after(() => { for (const p of started) { try { p.kill('SIGKILL') } catch { /* gone */ } } for (const pid of pids) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } } })
  const start = (cmd, args) => { const p = spawn(cmd, args, { stdio: 'ignore', env: ENV }); started.push(p); return p }
  // A stand-in app: starts a child (with an explicit environment), writes the child's pid, idles.
  const standIn = (pidFile) => ["const run = require('node:child_' + 'process')", "const c = run['spa' + 'wn']('/bin/sleep', ['120'], { stdio: 'ignore', env: { PATH: '/usr/bin:/bin' } })", `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid))`, 'setInterval(() => {}, 1000)'].join('\n')
  const appWithChild = (name) => start(process.execPath, ['-e', standIn(join(dir, name))])
  const childPid = async (name) => { await until(() => existsSync(join(dir, name)), 5000); const pid = Number(readFileSync(join(dir, name), 'utf8')); pids.push(pid); return pid }

  // 1. The root is killed first (as owner.stop does), the child survives as an orphan, then the test process dies.
  const parent = start(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
  const app = appWithChild('a.pid')
  const orphan = await childPid('a.pid')
  const dog = start(process.execPath, ['-e', WATCHDOG_SOURCE, String(parent.pid), String(app.pid), lstartOf(app.pid)])
  await wait(900) // the watchdog sees the child under the root
  app.kill('SIGKILL')
  await exited(app)
  await wait(600)
  assert.equal(gone(orphan), false) // test process alive: the watchdog only watches
  assert.equal(dog.exitCode, null)
  parent.kill('SIGKILL')
  assert.equal(await until(() => gone(orphan), 5000), true)
  assert.equal(await within(dog, 5000), true)

  // 2. Root alive when the test process dies: root and child are killed.
  const parent2 = start(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
  const app2 = appWithChild('b.pid')
  const child2 = await childPid('b.pid')
  const dog2 = start(process.execPath, ['-e', WATCHDOG_SOURCE, String(parent2.pid), String(app2.pid), lstartOf(app2.pid)])
  await wait(900)
  parent2.kill('SIGKILL')
  assert.equal(await within(app2, 5000), true)
  assert.equal(app2.signalCode, 'SIGKILL')
  assert.equal(await until(() => gone(child2), 5000), true)
  assert.equal(await within(dog2, 5000), true)

  // 3. Everything ends on its own: the watchdog leaves and has touched neither the test process nor a pid with another start time.
  const parent3 = start(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
  const app3 = start('/bin/sleep', ['120'])
  const dog3 = start(process.execPath, ['-e', WATCHDOG_SOURCE, String(parent3.pid), String(app3.pid), lstartOf(app3.pid)])
  const other = start('/bin/sleep', ['120'])
  const dog4 = start(process.execPath, ['-e', WATCHDOG_SOURCE, String(parent.pid), String(other.pid), 'Mon Jan 1 00:00:00 2001'])
  await wait(400)
  app3.kill('SIGTERM')
  assert.equal(await within(dog3, 5000), true)
  assert.equal(await within(dog4, 5000), true)
  assert.deepEqual([parent3.signalCode, other.signalCode], [null, null])
})

// ── Disk image, ~/Library: unknown is never "empty" ──
test('detach: verified by a readable mount table; busy, or a mount table that cannot be read, keeps the run folder', { skip: process.platform !== 'darwin' }, async () => {
  const mounted = '/dev/disk9s1 on /private/tmp/hw-first-run-AbC/mnt/Hormesis Workspace 1.0.0 (hfs, local, nodev, nosuid, read-only, noowners, quarantine, mounted by me)\n/dev/disk3s1 on / (apfs, sealed, local, read-only, journaled)\n/dev/disk8s1 on /Volumes/Other (hfs, local)'
  let table = mounted
  const calls = []
  const run = (cmd, argv) => { if (cmd.endsWith('mount')) return { code: 0, out: table }; calls.push(argv.join(' ')); if (argv.includes('-force')) table = table.split('\n').slice(1).join('\n'); return { code: argv.includes('-force') ? 0 : 16, out: 'hdiutil: couldn\'t unmount "disk9" - Resource busy' } }
  assert.deepEqual(mountsUnder('/private/tmp/hw-first-run-AbC', run), [{ device: '/dev/disk9s1', at: '/private/tmp/hw-first-run-AbC/mnt/Hormesis Workspace 1.0.0' }])
  const forced = await detachVerified({ dir: '/private/tmp/hw-first-run-AbC', device: '/dev/disk9s1', run, sleep: async () => {} })
  assert.equal(forced.ok, true)
  assert.deepEqual(calls, ['detach /dev/disk9s1', 'detach /dev/disk9s1 -force'])

  const removed = []
  const rm = (p) => removed.push(p)
  const busy = (cmd) => (cmd.endsWith('mount') ? { code: 0, out: mounted } : { code: 16, out: 'Resource busy' })
  const stuck = await detachVerified({ dir: '/private/tmp/hw-first-run-AbC', run: busy, sleep: async () => {} })
  assert.equal(stuck.ok, false)
  assert.match(stuck.remaining[0], /disk9s1 on \/private\/tmp\/hw-first-run-AbC\/mnt/)
  assert.match(removeRunRoot({ root: '/private/tmp/hw-first-run-AbC', detach: stuck, stopped: [], rm }).why, /still mounted/)

  for (const answer of [{ code: 1, out: 'mount: operation not permitted' }, { code: 0, out: '' }, { code: 0, out: 'garbage that is not a mount table' }, { code: null, out: '' }]) {
    const detachCalls = []
    const blind = await detachVerified({ dir: '/fixture/run', device: '/dev/disk9s1', run: (cmd, argv) => { if (cmd.endsWith('mount')) return answer; detachCalls.push(argv.join(' ')); return { code: 0, out: '' } }, sleep: async () => {} })
    assert.equal(blind.ok, false, JSON.stringify(answer))
    assert.match(blind.unknown, /mount table unreadable/)
    assert.ok(detachCalls.length >= 1) // the known device is still detached; the result is just not certified
    assert.match(removeRunRoot({ root: '/fixture/run', detach: blind, stopped: [], rm }).why, /cannot tell whether an image is still mounted/)
    assert.throws(() => mountsUnder('/fixture/run', () => answer), /mount table unreadable/)
  }
  assert.equal(removeRunRoot({ root: '/x', detach: undefined, rm }).removed, false)
  assert.deepEqual(removed, [])
  assert.deepEqual(removeRunRoot({ root: '/private/tmp/hw-first-run-AbC', detach: forced, stopped: [], rm }), { removed: true })
  assert.deepEqual(removed, ['/private/tmp/hw-first-run-AbC'])
})

test('library: only entries this run created are removed; a folder that cannot be listed is an error, a missing one is empty', { skip: process.platform !== 'darwin' }, (t) => {
  const home = scratch(t)
  const prefs = join(home, 'Library/Preferences')
  mkdirSync(join(home, 'Library/Saved Application State'), { recursive: true })
  mkdirSync(prefs, { recursive: true })
  const mine = 'com.hormesislabs.workspace.firstruntest.r0a1b2c3d', other = 'com.hormesislabs.workspace.firstruntest.rffffffff'
  for (const n of [`${other}.plist`, 'com.hormesislabs.workspace.firstruntest.plist', 'com.hormesislabs.workspace.plist']) writeFileSync(join(prefs, n), 'x')
  const before = libraryEntries(home, mine) // most Library folders do not exist in this home: that is "none", not an error
  assert.deepEqual(before, [])
  writeFileSync(join(prefs, `${mine}.plist`), 'x')
  mkdirSync(join(home, 'Library/Saved Application State', `${mine}.savedState`))
  const calls = []
  const result = cleanOwnedLibrary({ before, after: libraryEntries(home, mine), id: mine, run: (cmd, argv) => { calls.push(argv.join(' ')); return { code: 0, out: '' } } })
  assert.equal(result.created.length, 2)
  assert.deepEqual(calls, [`delete ${mine}`])
  assert.deepEqual(libraryEntries(home, mine), [])
  for (const n of [`${other}.plist`, 'com.hormesislabs.workspace.firstruntest.plist', 'com.hormesislabs.workspace.plist']) assert.ok(existsSync(join(prefs, n)), `${n} untouched`)

  writeFileSync(join(prefs, `${mine}.plist`), 'pre-existing')
  const again = libraryEntries(home, mine)
  const kept = cleanOwnedLibrary({ before: again, after: again, id: mine, run: () => { throw new Error('must not run defaults') } })
  assert.deepEqual([kept.created, kept.foreign.length], [[], 1])
  assert.ok(existsSync(join(prefs, `${mine}.plist`)))

  for (const code of ['EACCES', 'EPERM', 'EIO']) assert.throws(() => libraryEntries(home, mine, { list: () => { throw Object.assign(new Error(code), { code }) } }), new RegExp(`cannot list ~/Library/Preferences \\(${code}\\)`))
  assert.deepEqual(libraryEntries(home, mine, { list: () => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }) } }), [])
})

// ── The founder's files ──
const UD = 'Library/Application Support/hormesis-workspace'
function fakeHome(t) {
  const home = scratch(t)
  const put = (rel, text) => { mkdirSync(dirname(join(home, rel)), { recursive: true }); writeFileSync(join(home, rel), text) }
  put('.claude/settings.json', '{"hooks":{}}')
  put('.claude.json', '{"mcpServers":{}}')
  put('.codex/config.toml', 'notify = []')
  put('.codex/hooks.json', '{}')
  put('.codex/auth.json', '{"token":"SECRET-TOKEN-VALUE"}')
  put('.codex/state_5.sqlite-wal', 'wal-1')
  put('.codex/sessions/2026/a.jsonl', 'session')
  put(`${UD}/settings.json`, '{"theme":"dark"}')
  put(`${UD}/api-key`, 'FOUNDER-API-KEY')
  put(`${UD}/hook-toast.js`, '// hook')
  put(`${UD}/workspace.db`, 'aaaa')
  put(`${UD}/workspace.db-wal`, 'db-1')
  put(`${UD}/scrollback/pane-1.txt`, 'scroll')
  symlinkSync('host-1', join(home, UD, 'SingletonLock')) // points at nothing, like Chromium's
  const app = join(home, 'Applications/Hormesis Workspace.app')
  put('Applications/Hormesis Workspace.app/Contents/Info.plist', '<plist/>')
  put('Applications/Hormesis Workspace.app/Contents/Resources/app.asar', 'asar')
  const targets = () => [join(home, '.claude/settings.json'), join(home, '.claude.json'), join(home, '.codex'), join(home, UD), join(app, 'Contents/Info.plist'), join(app, 'Contents/Resources/app.asar')]
  return { home, put, snap: () => snapshotFounder(home, targets()) }
}

test('founder files: an untouched home is the only thing that is certified byte-identical', { skip: process.platform !== 'darwin' }, (t) => {
  const { home, snap } = fakeHome(t)
  const first = snap()
  assert.ok([...first.values()].filter((e) => e.t === 'f').every((e) => /^[0-9a-f]{64}$/.test(e.sha))) // every file is hashed, live-state files too
  assert.deepEqual(compareFounder(first, snap(), { home, markers: ['hw-first-run-AbC'] }), { ok: true, certified: true, mode: 'strict', strict: [], volatile: [], traces: [] })
})

test('founder files (default): ANY changed byte fails, in settings, hooks, credentials and in the live-state files alike', { skip: process.platform !== 'darwin' }, (t) => {
  for (const [what, change] of [
    ['~/.claude/settings.json rewritten (same size)', (h) => h.put('.claude/settings.json', '{"hookz":{}}')],
    ['~/.claude.json grows', (h) => h.put('.claude.json', '{"mcpServers":{"hormesis-workspace":{}}}')],
    ['~/.codex/config.toml', (h) => h.put('.codex/config.toml', 'notify = ["node"]')],
    ['~/.codex/hooks.json', (h) => h.put('.codex/hooks.json', '{"x":1}')],
    ['a new file in ~/.codex', (h) => h.put('.codex/skills/hormesis-workspace/SKILL.md', 'skill')],
    ['userData settings.json', (h) => h.put(`${UD}/settings.json`, '{"theme":"lite"}')],
    ['userData hook script', (h) => h.put(`${UD}/hook-toast.js`, '// hooq')],
    ['userData api-key', (h) => h.put(`${UD}/api-key`, 'FOUNDER-API-KEX')],
    ['a strict file removed', (h) => rmSync(join(h.home, '.codex/hooks.json'))],
    ['the installed app', (h) => h.put('Applications/Hormesis Workspace.app/Contents/Resources/app.asar', 'asaR')],
    ['userData database, marker-free', (h) => h.put(`${UD}/workspace.db`, 'different bytes')],
    ['a Codex session log', (h) => h.put('.codex/sessions/2026/b.jsonl', 'new session')],
    ['scrollback', (h) => h.put(`${UD}/scrollback/pane-2.txt`, 'more')],
  ]) {
    const h = fakeHome(t)
    const before = h.snap()
    change(h)
    const result = compareFounder(before, h.snap(), { home: h.home, markers: ['hw-first-run-AbC'] })
    assert.deepEqual([result.ok, result.certified], [false, false], what)
    assert.ok(result.strict.length + result.volatile.length >= 1, what)
  }
})

test('founder files: same size and restored mtime is still a difference (bytes are compared, not metadata)', { skip: process.platform !== 'darwin' }, (t) => {
  for (const rel of [`${UD}/workspace.db`, '.claude/settings.json']) {
    const h = fakeHome(t)
    const stamp = new Date('2026-01-01T00:00:00.000Z')
    h.put(rel, 'aaaa'); utimesSync(join(h.home, rel), stamp, stamp)
    const before = h.snap()
    h.put(rel, 'bbbb'); utimesSync(join(h.home, rel), stamp, stamp)
    for (const live of [false, true]) {
      const result = compareFounder(before, h.snap(), { home: h.home, live })
      assert.equal(result.certified, false, rel)
      assert.equal(result.strict.length + result.volatile.length, 1, rel)
    }
  }
})

test('founder files: what a symlink points at is compared too (file target, folder target, dangling)', { skip: process.platform !== 'darwin' }, (t) => {
  const home = scratch(t)
  mkdirSync(join(home, '.claude'))
  mkdirSync(join(home, 'elsewhere/skills'), { recursive: true })
  writeFileSync(join(home, '.claude/actual.json'), 'aaaa')
  writeFileSync(join(home, 'elsewhere/skills/SKILL.md'), 'one')
  symlinkSync('actual.json', join(home, '.claude/settings.json'))
  symlinkSync(join(home, 'elsewhere/skills'), join(home, '.claude/skills'))
  symlinkSync('nowhere', join(home, '.claude/dangling'))
  symlinkSync('.', join(home, 'elsewhere/skills/loop')) // a cycle must not hang the walk
  const targets = [join(home, '.claude/settings.json'), join(home, '.claude/skills'), join(home, '.claude/dangling')]
  const before = snapshotFounder(home, targets)
  assert.equal(compareFounder(before, snapshotFounder(home, targets), { home }).certified, true)
  writeFileSync(join(home, '.claude/actual.json'), 'bbbb') // the link text is unchanged
  let result = compareFounder(before, snapshotFounder(home, targets), { home })
  assert.deepEqual([result.ok, result.strict.map((r) => r.path)], [false, [join(home, '.claude/settings.json')]])
  writeFileSync(join(home, '.claude/actual.json'), 'aaaa')
  writeFileSync(join(home, 'elsewhere/skills/SKILL.md'), 'two')
  result = compareFounder(before, snapshotFounder(home, targets), { home })
  assert.deepEqual([result.ok, result.strict.map((r) => r.path)], [false, [join(home, '.claude/skills/SKILL.md')]])
  writeFileSync(join(home, 'elsewhere/skills/SKILL.md'), 'one')
  writeFileSync(join(home, '.claude/nowhere'), 'now it exists')
  assert.equal(compareFounder(before, snapshotFounder(home, targets), { home }).ok, false)
})

test('founder files (--founder-live, chosen explicitly): live-state files may differ but nothing is certified; config and marked files still fail', { skip: process.platform !== 'darwin' }, (t) => {
  const h = fakeHome(t)
  const before = h.snap()
  h.put('.codex/state_5.sqlite-wal', 'wal-2 longer')
  h.put('.codex/sessions/2026/b.jsonl', 'ls /tmp/hw-first-run-AbC') // a transcript may name the run
  h.put(`${UD}/workspace.db-wal`, 'db-2 longer')
  h.put(`${UD}/scrollback/pane-2.txt`, 'ls /tmp/hw-first-run-AbC')
  const live = compareFounder(before, h.snap(), { home: h.home, markers: ['hw-first-run-AbC'], live: true })
  assert.deepEqual([live.ok, live.certified, live.mode, live.volatile.length, live.traces], [true, false, 'live', 4, []])
  assert.equal(compareFounder(before, h.snap(), { home: h.home, markers: ['hw-first-run-AbC'] }).ok, false) // the default still fails on the same state
  // The app's own state naming the run is a leak: the test copy registered its project in the founder's database.
  h.put(`${UD}/workspace.db-wal`, 'INSERT domain /tmp/hw-first-run-AbC/home/Projects/My First Project')
  const leaked = compareFounder(before, h.snap(), { home: h.home, markers: ['hw-first-run-AbC'], live: true })
  assert.deepEqual([leaked.ok, leaked.traces], [false, [join(h.home, UD, 'workspace.db-wal')]])
  h.put(`${UD}/workspace.db-wal`, 'db-1')
  h.put('.codex/config.toml', 'notify = ["node"]')
  assert.equal(compareFounder(before, h.snap(), { home: h.home, live: true }).ok, false)
  // No hook, settings, MCP or credential file is on the live-state list.
  for (const rel of ['.codex/config.toml', '.codex/hooks.json', '.codex/auth.json', '.codex/skills/x/SKILL.md', '.codex/plugins/p.json', `${UD}/settings.json`, `${UD}/api-key`, `${UD}/hook-toast.js`, `${UD}/codex-notify.js`, `${UD}/shell-integration/zsh/.zshrc`, `${UD}/global-config-consent.json`, '.claude/settings.json', '.claude.json']) {
    assert.equal(classifyFounderPath(h.home, join(h.home, rel)).volatile, false, rel)
  }
})

test('founder files: the result never carries content or digests, and an unreadable file is a failure', { skip: process.platform !== 'darwin' }, (t) => {
  const h = fakeHome(t)
  const before = h.snap()
  h.put('.codex/auth.json', '{"token":"ANOTHER-SECRET-VALUE"}')
  const result = compareFounder(before, h.snap(), { home: h.home })
  assert.equal(result.strict.length, 1)
  const text = JSON.stringify(result)
  assert.doesNotMatch(text, /SECRET|[0-9a-f]{64}/)
  assert.match(text, /auth\.json/)
  const unreadable = new Map(before)
  unreadable.set(join(h.home, '.claude.json'), { t: 'unreadable', err: 'EACCES' })
  const blind = compareFounder(unreadable, unreadable, { home: h.home })
  assert.deepEqual([blind.ok, blind.certified], [false, false])
  assert.match(blind.strict[0].change, /identity not proven/)
})

test('the driver calls it byte-identical only when certified, and its relaxed mode says "NOT certified"', { skip: process.platform !== 'darwin' }, () => {
  const driver = readFileSync(join(HERE, 'first-run-test.mjs'), 'utf8')
  assert.match(driver, /const FOUNDER_LIVE = flag\('--founder-live'\)/)
  assert.match(driver, /live: FOUNDER_LIVE/)
  assert.match(driver, /report\.founderByteIdentity = files\.certified \? 'certified: every byte identical' : 'NOT certified'/)
  assert.match(driver, /if \(!FOUNDER_LIVE\) \{\s*check\('founder', 'every byte of [^']+ is identical', files\.certified,/)
  assert.doesNotMatch(driver, /strict-founder|mtime/)
})

// ── GUI session ──
test('guiSessionProblem: refuses ssh/CI/background sessions, another user\'s screen and other platforms', { skip: process.platform !== 'darwin' }, () => {
  const session = (manager, consoleUser) => (cmd) => (cmd.endsWith('launchctl') ? { code: 0, out: manager } : { code: 0, out: consoleUser })
  assert.equal(guiSessionProblem({ platform: 'darwin', run: session('Aqua', 'me'), username: 'me' }), null)
  assert.match(guiSessionProblem({ platform: 'darwin', run: session('Background', 'me'), username: 'me' }), /not a desktop \(Aqua\) login session.*Background/)
  assert.match(guiSessionProblem({ platform: 'darwin', run: session('System', 'root'), username: 'me' }), /not a desktop/)
  assert.match(guiSessionProblem({ platform: 'darwin', run: session('Aqua', 'root'), username: 'me' }), /screen belongs to "root"/)
  assert.match(guiSessionProblem({ platform: 'darwin', run: () => ({ code: 1, out: '' }), username: 'me' }), /not a desktop/)
  assert.match(guiSessionProblem({ platform: 'linux' }), /macOS only/)
})

test('GUI preflight comes before any side effect: in the test before it creates or mounts anything, in the build before it builds', { skip: process.platform !== 'darwin' }, () => {
  const driver = readFileSync(join(HERE, 'first-run-test.mjs'), 'utf8')
  const at = driver.indexOf('guiSessionProblem()')
  assert.ok(at > 0)
  for (const sideEffect of ['mkdirSync(OUT', 'mkdtempSync(', 'createServer((req', 'createOwner(', "must('hdiutil'", 'spawnChild: () =>']) assert.ok(driver.indexOf(sideEffect) > at, `${sideEffect} comes after the preflight`)
  const build = readFileSync(join(HERE, 'public-build.mjs'), 'utf8')
  const guard = build.indexOf('const firstRunRefused = firstRun ? guiSessionProblem() : null')
  assert.ok(guard > 0)
  assert.match(build, /const firstRun = process\.argv\.includes\('--first-run'\)/) // opt-in, off by default
  for (const step of ['resolveSigningIdentity(', "run('npx'", 'builderArgs({', 'rmSync(']) { const i = build.indexOf(step, build.indexOf('const packOnly')); assert.ok(i > guard, `${step} comes after the preflight`) }
})

// ── The driver's shape ──
test('the test copy: own bundle id per run, launched by its binary with no debugger hold, guarded from inside', { skip: process.platform !== 'darwin' }, () => {
  const driver = readFileSync(join(HERE, 'first-run-test.mjs'), 'utf8')
  assert.match(driver, /const TWIN_ID = `com\.hormesislabs\.workspace\.firstruntest\.r\$\{randomBytes\(4\)\.toString\('hex'\)\}`/)
  assert.doesNotMatch(driver, /-name|TWIN_ID\}\*|defaults', \['delete'/)
  assert.doesNotMatch(driver, /\bopen -a\b|\('open'/)
  assert.doesNotMatch(driver, /--inspect|Debugger\.|WebSocket/)
  const barrierAt = driver.indexOf('installBarrier({ app: TWIN_APP')
  assert.ok(barrierAt > 0 && barrierAt < driver.indexOf("must('codesign', ['--force', '--deep', '--sign', '-', TWIN_APP])") && barrierAt < driver.indexOf("launchTwin('first launch')"))
  assert.match(driver, /barrierVerdict\(rigEvents\(\), started, child\.pid\)/)
})

// ── Per-DMG assertions ──
const wire = (bytes) => Buffer.concat([Buffer.from('junk'), Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX'), Buffer.from([1, bytes.length]), Buffer.from(bytes), Buffer.from('tail')])
test('fuses: cookie encryption on, or a build that would not load the guard wrapper, refuses the launch; every architecture slice is checked', { skip: process.platform !== 'darwin' }, () => {
  const good = readFuses(wire('10110001'))
  assert.deepEqual(fuseProblems(good), [])
  assert.equal(good[0].fuses.EnableCookieEncryption, 'off')
  assert.deepEqual(fuseProblems(readFuses(wire('10000001'))), []) // the inspector is no longer needed
  assert.match(fuseProblems(readFuses(wire('11110001'))).join(), /EnableCookieEncryption is on/)
  assert.match(fuseProblems(readFuses(wire('1r110001'))).join(), /EnableCookieEncryption is removed/)
  assert.match(fuseProblems(readFuses(wire('10110101'))).join(), /OnlyLoadAppFromAsar is on/)
  assert.match(fuseProblems(readFuses(wire('10111001'))).join(), /EnableEmbeddedAsarIntegrityValidation is on/)
  assert.match(fuseProblems(readFuses(wire('1011'))).join(), /OnlyLoadAppFromAsar is missing/)
  assert.match(fuseProblems(readFuses(Buffer.concat([wire('10110001'), wire('11110001')]))).join(), /EnableCookieEncryption is on/)
  assert.deepEqual(fuseProblems(readFuses(Buffer.from('no wire here'))), ['no fuse wire found in the Electron Framework binary'])
  assert.match(fuseProblems([{ offset: 0, version: 2, fuses: {} }]).join(), /unknown version 2/)
})

test('fuses: the real Electron binary in node_modules parses and would be accepted', { skip: process.platform !== 'darwin' }, (t) => {
  const binary = join(HERE, '..', 'node_modules/electron/dist/Electron.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework')
  if (!existsSync(binary)) return t.skip('no Electron in node_modules')
  const wires = readFuses(readFileSync(binary))
  assert.ok(wires.length >= 1)
  assert.deepEqual(fuseProblems(wires), [])
})
