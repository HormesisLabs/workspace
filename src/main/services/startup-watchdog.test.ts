import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { armReadyWatchdog, lockOwnerPid, READY_AFTER_SLOW_LOCK_MS, READY_TIMEOUT_MS, SLOW_LOCK_MS, startupStep, STEP_TIMEOUT_MS, stuckLaunchMessage, takeInstanceLock } from './startup-watchdog'

/**
 * 232 (QA-14): a relaunch hung invisibly after "Logger ready" — requestSingleInstanceLock waited 20 s on an instance
 * stuck in a modal, took the lock, and `ready` never fired. These pin the watchdog: every step timed and logged, a stall
 * skipped by name, and a launch that cannot finish turned into an alert that names the other instance.
 */
const logs = () => { const lines: string[] = []; return { lines, log: { info: (m: string) => lines.push(`info ${m}`), warn: (m: string) => lines.push(`warn ${m}`), error: (m: string) => lines.push(`error ${m}`) } } }

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('takeInstanceLock', () => {
  it('logs the lock and how long it took; a quick one is not slow', () => {
    const { lines, log } = logs()
    let t = 1000
    expect(takeInstanceLock(() => { t += 40; return true }, log, () => t)).toEqual({ got: true, waitedMs: 40, slow: false })
    expect(lines).toEqual(['info startup: single-instance lock taken in 40ms'])
  })

  it('a lock handed over after the 20 s handshake timeout is slow, and says the holder never answered', () => {
    const { lines, log } = logs()
    let t = 0
    expect(takeInstanceLock(() => { t += 20_016; return true }, log, () => t)).toMatchObject({ got: true, slow: true })
    expect(lines[0]).toMatch(/^error startup: single-instance lock taken in 20016ms — the instance holding it never answered/)
  })

  it('refused (a healthy instance is running): logged as a hand-off, never slow', () => {
    const { lines, log } = logs()
    expect(takeInstanceLock(() => false, log, () => 0)).toEqual({ got: false, waitedMs: 0, slow: false })
    expect(lines[0]).toMatch(/held by a running instance \(handing off\)/)
  })
})

describe('armReadyWatchdog', () => {
  it('after a slow lock, no `ready` within 5 s → logged and handed to onStuck (the alert + exit)', () => {
    const { lines, log } = logs(), onStuck = vi.fn()
    armReadyWatchdog({ slowLock: true, log, onStuck })
    vi.advanceTimersByTime(READY_AFTER_SLOW_LOCK_MS - 1)
    expect(onStuck).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onStuck).toHaveBeenCalledWith(READY_AFTER_SLOW_LOCK_MS)
    expect(lines.at(-1)).toMatch(/^error startup: Electron 'ready' did not fire within 5 s of a slow single-instance lock/)
  })

  it('otherwise a 30 s ceiling; `ready` in time disarms it', () => {
    const { log } = logs(), onStuck = vi.fn()
    const disarm = armReadyWatchdog({ slowLock: false, log, onStuck })
    vi.advanceTimersByTime(READY_TIMEOUT_MS - 1)
    disarm()
    vi.advanceTimersByTime(60_000)
    expect(onStuck).not.toHaveBeenCalled()
  })
})

describe('startupStep', () => {
  it('logs start and finish with the time, and returns the value', async () => {
    const { lines, log } = logs()
    let t = 0
    const p = startupStep('settings cache', async () => { t += 3; return 7 }, log, { now: () => t })
    await expect(p).resolves.toBe(7)
    expect(lines).toEqual(['info startup: settings cache started', 'info startup: settings cache finished in 3ms'])
  })

  it('a step that never settles is logged BY NAME and skipped — startup continues (never an invisible hang)', async () => {
    const { lines, log } = logs()
    const p = startupStep('Claude plan-usage sync', () => new Promise<void>(() => {}), log)
    await vi.advanceTimersByTimeAsync(STEP_TIMEOUT_MS)
    await expect(p).resolves.toBeUndefined()
    expect(lines.at(-1)).toBe('error startup: Claude plan-usage sync did not finish in 10 s — continuing without it')
  })

  it('a step that throws is logged and skipped the same way', async () => {
    const { lines, log } = logs()
    await expect(startupStep('settings cache', async () => { throw new Error('EACCES') }, log)).resolves.toBeUndefined()
    expect(lines.at(-1)).toMatch(/^warn startup: settings cache failed after \d+ms — continuing without it: Error: EACCES/)
  })
})

describe('the alert a stuck launch shows', () => {
  it('names the other instance by pid (from userData/SingletonLock) and says what to do', () => {
    expect(lockOwnerPid('/ud', (p) => { expect(p).toBe('/ud/SingletonLock'); return 'MacBook-Pro.local-4242' })).toBe(4242)
    expect(lockOwnerPid('/ud', () => { throw new Error('ENOENT') })).toBeNull()
    const m = stuckLaunchMessage(4242, 25_000)
    expect(m.title).toBe('Hormesis Workspace could not open')
    expect(m.body).toMatch(/waited 25 s for another copy of Hormesis Workspace \(process 4242\)/)
    expect(m.body).toMatch(/quit anyway\?/)
    expect(m.body).toMatch(/open Hormesis Workspace again/)
  })

  it('the thresholds hold together: a slow lock is well past a normal one, well short of the 20 s handshake timeout', () => {
    expect(SLOW_LOCK_MS).toBeGreaterThanOrEqual(5_000)
    expect(SLOW_LOCK_MS).toBeLessThan(20_000)
  })
})
