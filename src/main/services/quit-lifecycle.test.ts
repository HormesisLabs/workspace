import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'

// Exercise the actual before-quit guard wiring without booting Electron or
// killing PTYs. Stop immediately where asynchronous teardown would begin.
const source = readFileSync('src/main/index.ts', 'utf8')
const start = source.indexOf("app.on('before-quit', (e) => {") + "app.on('before-quit', (e) => {".length
const guard = source.slice(start, source.indexOf('  isQuitting = true', start))
// 232: the busy-agent question is asked asynchronously (a sheet), so the guard takes `askTeardownWithBusyAgents`
// (a promise of "proceed") and `teardownNeedsAskingNow` (the visible busy agents / runs the dialog is about).
// 654: the guard also reads what started the quit and logs a quit it did not ask about (stubbed: quit-guard.rig-consent.654.test.ts runs them).
const wiring = new Function('app', 'ptyManager', 'runsInFlight', 'teardownNeedsAskingNow', 'askTeardownWithBusyAgents', 'e', 'teardown', 'BrowserWindow', 'showOrCreateWindow', 'quitTriggerNow', 'logQuitNotAsked', `
  const sessionEnding = false, quitFlushDone = false, isQuitting = false, quitConfirmedDespiteBusy = false;
  ${guard}
  teardown();
`)
const execute = (...args: unknown[]) => wiring(...args, () => ({ kind: 'native', appInFront: true }), () => {})
const window = (show = vi.fn(), focus = vi.fn()) => ({ getAllWindows: () => [{ isDestroyed: () => false, isMinimized: () => false, show, focus }] })

it('an orphan-only busy set proceeds to teardown once without recursively quitting', () => {
  const app = { quit: vi.fn() }, teardown = vi.fn(), ask = vi.fn()
  execute(app, { getBusyClaudeSessionIds: () => ['orphan'] }, () => [], () => false, ask, { preventDefault: vi.fn() }, teardown, {}, vi.fn())
  expect(teardown).toHaveBeenCalledTimes(1)
  expect(app.quit).not.toHaveBeenCalled()
  expect(ask).not.toHaveBeenCalled()
})

it('cancelling the busy guard preserves the window and never starts teardown', async () => {
  const app = { quit: vi.fn() }, teardown = vi.fn(), show = vi.fn(), focus = vi.fn()
  execute(app, { getBusyClaudeSessionIds: () => ['worker'] }, () => [], () => true, async () => false, { preventDefault: vi.fn() }, teardown, window(show, focus), vi.fn())
  await Promise.resolve(); await Promise.resolve()
  expect(teardown).not.toHaveBeenCalled()
  expect(app.quit).not.toHaveBeenCalled()
  expect(focus).toHaveBeenCalledOnce()
})

it('"quit anyway" quits again (consent recorded, so the guard is skipped) and this event never tears down', async () => {
  const app = { quit: vi.fn() }, teardown = vi.fn()
  execute(app, { getBusyClaudeSessionIds: () => ['worker'] }, () => [], () => true, async () => true, { preventDefault: vi.fn() }, teardown, window(), vi.fn())
  await Promise.resolve(); await Promise.resolve()
  expect(app.quit).toHaveBeenCalledOnce()
  expect(teardown).not.toHaveBeenCalled()
})

it('232: the guard returns BEFORE the answer — the quit is held and the main thread is free (no synchronous modal)', () => {
  const app = { quit: vi.fn() }, teardown = vi.fn(), preventDefault = vi.fn()
  execute(app, { getBusyClaudeSessionIds: () => ['worker'] }, () => [], () => true, () => new Promise<boolean>(() => {}), { preventDefault }, teardown, window(), vi.fn())
  expect(preventDefault).toHaveBeenCalledOnce()
  expect(teardown).not.toHaveBeenCalled()
  expect(app.quit).not.toHaveBeenCalled()
})
