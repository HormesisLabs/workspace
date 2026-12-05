import { readFileSync } from 'node:fs'
import { transpileModule } from 'typescript'
import { expect, it, vi } from 'vitest'
import * as quitGuard from './quit-guard'
const { decideTeardownAsync, teardownNeedsAsking } = quitGuard

const source = readFileSync('src/main/index.ts', 'utf8')
const busy = [{ sessionId: 'worker', state: 'working' as const }]

it('session end bypasses the busy decision without recording user consent', async () => {
  const ask = vi.fn(async () => 'cancel' as const)
  const opts = { busy, alreadyConfirmed: false, sessionEnding: true, ask }
  expect(teardownNeedsAsking(opts)).toBe(false)
  await expect(decideTeardownAsync(opts)).resolves.toEqual({ proceed: true, consentGiven: false })
  expect(ask).not.toHaveBeenCalled()
})

// Run the actual before-quit handler, including its save chain. Stub only the
// surrounding Electron/services; no real windows, PTYs, DB or OS termination.
function lifecycle(sessionEnding: boolean) {
  const handlers: Record<string, (event: { preventDefault: () => void }) => void> = {}
  const pending: Array<(value: boolean) => void> = []
  const ask = vi.fn(() => new Promise<boolean>((resolve) => pending.push(resolve)))
  const save = vi.fn(), flushSessions = vi.fn(), closeDatabase = vi.fn()
  const focus = vi.fn(), showOrCreateWindow = vi.fn(), stamp = vi.fn()
  const abort = vi.fn(), clearIntent = vi.fn(), cancelWait = vi.fn(), flushSync = vi.fn()
  const event = { preventDefault: vi.fn() }
  const app = { on: (name: string, fn: typeof handlers[string]) => { handlers[name] = fn }, quit: vi.fn(() => handlers['before-quit'](event)), exit: vi.fn() }
  const env: Record<string, unknown> = {
    mainWindow: { on: (name: string, fn: typeof handlers[string]) => { handlers[name] = fn } },
    teardownDialogAbort: { abort }, clearTeardownIntent: clearIntent, cancelWaitForRuns: cancelWait, flushScrollbackSync: flushSync,
    stampRestartResumeQuit: stamp,
    app, ptyManager: { getBusyClaudeSessionIds: () => ['worker'], flushAllOutput: vi.fn(), shutdownAll: vi.fn() },
    tabStore: { flushClaudeSessionsBeforeQuit: flushSessions, flushPendingSync: save, stopClaudeDetectionSweep: vi.fn(), stopSuspensionSweep: vi.fn() },
    runsInFlight: () => [], teardownNeedsAskingNow: () => true, askTeardownWithBusyAgents: ask,
    quitTriggerNow: () => ({ kind: 'native', appInFront: true }), logQuitNotAsked: vi.fn(),
    BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, isMinimized: () => false, show: vi.fn(), focus }] },
    showOrCreateWindow, logger: { info: vi.fn(), warn: vi.fn() }, closeDatabase, flushScrollback: vi.fn(),
    tickEngine: { stop: vi.fn() }, setTimeout: () => ({ unref: vi.fn() }), clearTimeout: vi.fn(),
  }
  // Background service stops are unrelated to saving; dynamic imports are
  // stubbed too so this harness cannot start or stop live host services.
  for (const name of source.match(/\bstop[A-Z]\w+(?=\()/g) ?? []) env[name] ??= vi.fn()
  const start = source.indexOf('let quitFlushDone = false')
  const end = source.indexOf('// A restart asked for', start)
  const body = source.slice(start, end).replace(/import\('[^']+'\)/g, 'Promise.resolve(new Proxy({}, { get: () => () => {} }))')
  const js = transpileModule(`let isQuitting = false, quitConfirmedDespiteBusy = false, sessionEnding = ${sessionEnding};
    ${body}
    ${source.split('\n').filter((line) => /mainWindow\.on\('(?:query-)?session-end'/.test(line)).join('\n')}
    return () => { sessionEnding = true }`, {}).outputText
  const endSession = new Function(...Object.keys(env), js)(...Object.values(env)) as () => void
  return { stamp, app, ask, save, flushSessions, closeDatabase, focus, showOrCreateWindow, pending, endSession, abort, clearIntent, cancelWait, flushSync, emit: (name: string) => { const osEvent = { preventDefault: vi.fn() }; handlers[name]?.(osEvent); return osEvent }, event }
}

async function drain() { for (let i = 0; i < 100; i++) await Promise.resolve() }

it('before-quit during session end saves once and never opens a sheet', async () => {
  const h = lifecycle(true)
  h.app.quit()
  await drain()
  expect(h.ask).not.toHaveBeenCalled()
  expect(h.stamp).toHaveBeenCalledOnce()
  expect(h.stamp.mock.invocationCallOrder[0]).toBeLessThan(h.flushSessions.mock.invocationCallOrder[0])
  expect(h.flushSessions).toHaveBeenCalledOnce()
  expect(h.save).toHaveBeenCalledOnce()
  expect(h.closeDatabase).toHaveBeenCalledOnce()
  expect(h.app.quit).toHaveBeenCalledTimes(2)
})

it('Cmd-Q still waits for the sheet and Cancel leaves state untouched', async () => {
  const h = lifecycle(false)
  h.app.quit()
  expect(h.ask).toHaveBeenCalledOnce()
  expect(h.stamp).not.toHaveBeenCalled()
  expect(h.save).not.toHaveBeenCalled()
  h.pending[0](false)
  await drain()
  expect(h.focus).toHaveBeenCalledOnce()
  expect(h.save).not.toHaveBeenCalled()
})

it('shutdown overtakes an unanswered Cmd-Q sheet; late Cancel cannot revive a window', async () => {
  const h = lifecycle(false)
  h.app.quit()
  h.endSession()
  h.app.quit()
  await drain()
  expect(h.ask).toHaveBeenCalledOnce()
  expect(h.save).toHaveBeenCalledOnce()
  h.pending[0](false)
  await drain()
  expect(h.focus).not.toHaveBeenCalled()
  expect(h.showOrCreateWindow).not.toHaveBeenCalled()
})

it('powerMonitor shutdown marks session end, aborts an open sheet, then quits', () => {
  const match = source.match(/powerMonitor\.on\('shutdown', \(\) => \{([\s\S]*?)\n    \}\)/)
  expect(match, 'a real OS shutdown listener must drive the flag').not.toBeNull()
  const abort = vi.fn(), quit = vi.fn()
  const run = new Function('app', 'teardownDialogAbort', 'clearTeardownIntent', 'cancelWaitForRuns', `let sessionEnding = false; ${match![1]}; return sessionEnding`)
  expect(run({ quit }, { abort }, vi.fn(), vi.fn())).toBe(true)
  expect(abort).toHaveBeenCalledOnce()
  expect(quit).toHaveBeenCalledOnce()
})

it('shutdown dismisses the actual sheet and cannot arm a late Wait', async () => {
  let signal: AbortSignal | undefined
  let answer!: (value: { response: number }) => void
  const armWaitForRuns = vi.fn(), cancelWaitForRuns = vi.fn()
  const showMessageBox = vi.fn((_parent: unknown, options: { signal: AbortSignal }) => {
    signal = options.signal
    return new Promise<{ response: number }>((resolve) => { answer = resolve })
  })
  const env = {
    ...quitGuard, quitQuestion: (quitGuard as Record<string, unknown>).teardownQuestion,
    teardownCutoff: () => ({ busy, runs: [] }), currentTeardownIntent: () => ({ label: 'quit' }),
    getRestorePrefsSync: () => ({ autoContinueInterrupted: true }), teardownDialogParent: () => ({}),
    dialog: { showMessageBox }, armWaitForRuns, cancelWaitForRuns, clearTeardownIntent: vi.fn(),
    rigQuitConsent: false, logQuitGuard: vi.fn(), logger: { info: vi.fn(), warn: vi.fn() },
  }
  const start = source.indexOf('async function confirmTeardownWithBusyAgents(')
  const end = source.indexOf('/** Graph runs', start)
  const js = transpileModule(`let sessionEnding = false, quitConfirmedDespiteBusy = false, teardownDialogAbort = null;
    ${source.slice(start, end)}
    return { ask: confirmTeardownWithBusyAgents, shutdown: () => { sessionEnding = true; teardownDialogAbort?.abort() } }`, {}).outputText
  const h = new Function(...Object.keys(env), js)(...Object.values(env)) as { ask: () => Promise<boolean>; shutdown: () => void }
  const result = h.ask()
  expect(showMessageBox).toHaveBeenCalledOnce()
  expect(signal?.aborted).toBe(false)
  h.shutdown()
  expect(signal?.aborted).toBe(true)
  // Simulate a Wait click whose result arrives after the shutdown event.
  answer({ response: 1 })
  await expect(result).resolves.toBe(true)
  expect(armWaitForRuns).not.toHaveBeenCalled()
  expect(cancelWaitForRuns).not.toHaveBeenCalled()
})

for (const kind of ['query-session-end', 'session-end']) {
  it(`Windows ${kind} saves immediately, bypasses an open sheet and cancels restart`, async () => {
    const h = lifecycle(false)
    h.app.quit() // an unanswered user quit/restart sheet is open
    h.event.preventDefault.mockClear()
    const osEvent = h.emit(kind)
    expect(osEvent.preventDefault).not.toHaveBeenCalled()
    expect(h.save).toHaveBeenCalledOnce() // before awaiting any shutdown work
    expect(h.stamp).toHaveBeenCalled() // synchronously, before OS teardown can terminate the process
    expect(h.stamp.mock.invocationCallOrder[0]).toBeLessThan(h.save.mock.invocationCallOrder[0])
    expect(h.flushSync).toHaveBeenCalledOnce()
    expect(h.clearIntent).toHaveBeenCalledOnce()
    expect(h.cancelWait).toHaveBeenCalledOnce()
    expect(h.abort).toHaveBeenCalledOnce()
    await drain()
    expect(h.ask).toHaveBeenCalledOnce() // only the initial user question
    expect(h.closeDatabase).toHaveBeenCalledOnce()
    h.pending[0](false)
    await drain()
    expect(h.focus).not.toHaveBeenCalled()
  })
}

it('Windows query followed by session-end does not restart teardown or save after DB close', async () => {
  const h = lifecycle(false)
  h.emit('query-session-end')
  await drain()
  const saves = h.save.mock.calls.length
  expect(saves).toBeGreaterThan(0)
  h.emit('session-end')
  await drain()
  expect(h.save).toHaveBeenCalledTimes(saves)
  expect(h.closeDatabase).toHaveBeenCalledOnce()
})
