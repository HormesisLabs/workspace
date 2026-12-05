import { readFileSync } from 'node:fs'
import { transpileModule } from 'typescript'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({ app: { quit: vi.fn(), relaunch: vi.fn() } }))
vi.mock('electron', () => electron)
import { __resetTeardownIntent, clearTeardownIntent, currentTeardownIntent, requestRelaunch, takeRelaunchOnQuit, requestUpdateInstall, takeUpdateInstallOnQuit } from './restart-resume/teardown-intent'
import { armWaitForRuns, cancelWaitForRuns, isWaitingForRuns } from './restart-resume/wait-for-runs'

const source = readFileSync('src/main/index.ts', 'utf8')

// Execute the actual shutdown and will-quit callbacks with the real restart
// intent and deferred-work timer. Electron itself stays mocked: no host quit.
function lifecycle(windows = false) {
  const shutdown = source.match(/powerMonitor\.on\('shutdown', \(\) => \{([\s\S]*?)\n    \}\)/)
  const willQuit = source.match(/app\.on\('will-quit', \(event\) => \{([\s\S]*?)\n\}\)/)
  expect(shutdown).not.toBeNull()
  expect(willQuit).not.toBeNull()
  const abort = vi.fn()
  const windowsBody = source.slice(source.indexOf('function endWindowsSession()'), source.indexOf("app.on('before-quit'"))
  const run = new Function('app', 'clearTeardownIntent', 'cancelWaitForRuns', 'takeRelaunchOnQuit', 'takeUpdateInstallOnQuit', 'event', 'teardownDialogAbort', 'tabStore', 'ptyManager', 'flushScrollbackSync', 'logger', transpileModule(`
    let sessionEnding = false, quitFlushDone = false;
    ${windowsBody}
    return { shutdown: ${windows ? "endWindowsSession" : `() => { ${shutdown![1]} }`}, willQuit: () => { ${willQuit![1]} } };
  `, {}).outputText)
  const handlers = run(electron.app, clearTeardownIntent, cancelWaitForRuns, takeRelaunchOnQuit, takeUpdateInstallOnQuit, { preventDefault: vi.fn() }, { abort }, { flushPendingSync: vi.fn() }, { flushAllOutput: vi.fn() }, vi.fn(), { warn: vi.fn(), error: vi.fn() }) as { shutdown: () => void; willQuit: () => void }
  return { ...handlers, abort }
}

beforeEach(() => { __resetTeardownIntent(); vi.clearAllMocks(); vi.useFakeTimers() })
afterEach(() => { cancelWaitForRuns(); __resetTeardownIntent(); vi.useRealTimers() })

it.each([false, true])('session end with a restart sheet still open aborts it and quits without relaunch (Windows=%s)', (windows) => {
  const h = lifecycle(windows)
  requestRelaunch() // quit is pending on the sheet, with the real relaunch flag armed
  expect(currentTeardownIntent().label).toBe('restart')
  h.shutdown()
  expect(h.abort).toHaveBeenCalledOnce()
  expect(electron.app.quit).toHaveBeenCalledTimes(2)
  h.willQuit()
  expect(electron.app.relaunch).not.toHaveBeenCalled()
  expect(currentTeardownIntent().label).toBe('quit')
  expect(takeRelaunchOnQuit()).toBe(false)
})

it.each([false, true])('session end cancels an armed Restart when finished and its stale Restart now action (Windows=%s)', (windows) => {
  const h = lifecycle(windows)
  requestRelaunch()
  const intent = currentTeardownIntent()
  const perform = vi.fn(intent.perform), dismiss = vi.fn()
  let now!: () => void
  armWaitForRuns({
    isQuiet: () => true, describe: () => 'one reply', perform,
    onCancel: clearTeardownIntent,
    notify: (_text, actions) => { now = actions.now; return dismiss },
  })
  expect(isWaitingForRuns()).toBe(true)
  h.shutdown()
  h.willQuit()
  expect(electron.app.relaunch).not.toHaveBeenCalled()
  expect(isWaitingForRuns()).toBe(false)
  expect(dismiss).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(20_000)
  now()
  expect(perform).not.toHaveBeenCalled()
  expect(electron.app.quit).toHaveBeenCalledTimes(2)
  expect(currentTeardownIntent().label).toBe('quit')
})

it('will-quit suppresses a restart flag rearmed after shutdown started', () => {
  const h = lifecycle()
  h.shutdown()
  requestRelaunch()
  h.willQuit()
  expect(electron.app.relaunch).not.toHaveBeenCalled()
})

it('a normal confirmed restart still relaunches once', () => {
  const h = lifecycle()
  requestRelaunch()
  h.willQuit()
  h.willQuit()
  expect(electron.app.relaunch).toHaveBeenCalledOnce()
})


it('installation runs exactly once after guarded teardown reaches will-quit', () => {
  const h = lifecycle()
  const install = vi.fn()
  requestUpdateInstall(install)
  expect(install).not.toHaveBeenCalled()
  h.willQuit()
  h.willQuit()
  expect(install).toHaveBeenCalledOnce()
})

it.each([false, true])('shutdown cancels pending update install (Windows=%s)', windows => {
  const h = lifecycle(windows)
  const install = vi.fn()
  requestUpdateInstall(install)
  h.shutdown()
  h.willQuit()
  expect(install).not.toHaveBeenCalled()
})
