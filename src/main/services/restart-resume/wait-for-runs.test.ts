import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { armWaitForRuns, cancelWaitForRuns, isWaitingForRuns } from './wait-for-runs'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cancelWaitForRuns(); vi.useRealTimers() })

function deps(over: Partial<Parameters<typeof armWaitForRuns>[0]> = {}) {
  const d = {
    quiet: false,
    perform: vi.fn(),
    onCancel: vi.fn(),
    actions: null as null | { now: () => void; cancel: () => void },
    notified: [] as string[],
  }
  armWaitForRuns({
    isQuiet: () => d.quiet,
    describe: () => '2 graph runs',
    perform: d.perform,
    onCancel: d.onCancel,
    notify: (text, actions) => { d.notified.push(text); d.actions = actions; return () => {} },
    pollMs: 100,
    ...over,
  })
  return d
}

describe('wait for runs to finish (D44)', () => {
  it('performs the deferred teardown once the workspace is quiet, and only once', () => {
    const d = deps()
    expect(isWaitingForRuns()).toBe(true)
    expect(d.notified[0]).toContain('2 graph runs')
    vi.advanceTimersByTime(250)
    expect(d.perform).not.toHaveBeenCalled()
    d.quiet = true
    vi.advanceTimersByTime(100)
    expect(d.perform).toHaveBeenCalledTimes(1)
    expect(isWaitingForRuns()).toBe(false)
    vi.advanceTimersByTime(500)
    expect(d.perform).toHaveBeenCalledTimes(1)
  })

  it('"now" performs immediately; "keep working" cancels, never performs, and forgets the intent (F3)', () => {
    const a = deps()
    a.actions!.now()
    expect(a.perform).toHaveBeenCalledTimes(1)
    expect(a.onCancel).not.toHaveBeenCalled()
    const b = deps()
    b.actions!.cancel()
    b.quiet = true
    vi.advanceTimersByTime(300)
    expect(b.perform).not.toHaveBeenCalled()
    expect(b.onCancel).toHaveBeenCalledTimes(1)
    expect(isWaitingForRuns()).toBe(false)
  })

  it('cancelWaitForRuns also forgets the intent, once', () => {
    const d = deps()
    cancelWaitForRuns()
    cancelWaitForRuns()
    expect(d.onCancel).toHaveBeenCalledTimes(1)
    expect(d.perform).not.toHaveBeenCalled()
  })

  it('arming again replaces the previous wait; cancelWaitForRuns stops it', () => {
    const first = deps()
    const second = deps()
    first.quiet = second.quiet = true
    vi.advanceTimersByTime(100)
    expect(first.perform).not.toHaveBeenCalled()
    expect(second.perform).toHaveBeenCalledTimes(1)
    const third = deps()
    cancelWaitForRuns()
    third.quiet = true
    vi.advanceTimersByTime(300)
    expect(third.perform).not.toHaveBeenCalled()
  })

  it('a failing check keeps waiting instead of tearing down', () => {
    const log: string[] = []
    const d = deps({ isQuiet: () => { throw new Error('ps failed') }, log: (l) => log.push(l) })
    vi.advanceTimersByTime(300)
    expect(d.perform).not.toHaveBeenCalled()
    expect(log.some((l) => l.includes('check failed'))).toBe(true)
  })
})
