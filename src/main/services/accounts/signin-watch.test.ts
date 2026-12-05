import { describe, it, expect, vi } from 'vitest'
import { watchForSignIn } from './signin-watch'

function fakeWatch() {
  const listeners: Array<() => void> = []
  const close = vi.fn()
  return { watch: (_dir: string, l: () => void) => { listeners.push(l); return { close } }, fire: () => listeners.forEach((l) => l()), close }
}

describe('watchForSignIn', () => {
  it('flips exactly once when the config dir changes to signed in, then stops watching', async () => {
    vi.useFakeTimers()
    try {
      const w = fakeWatch()
      let signedIn = false
      const onSignedIn = vi.fn()
      watchForSignIn({ dir: '/d', check: () => signedIn, onSignedIn, watch: w.watch, debounceMs: 10 })
      w.fire(); vi.advanceTimersByTime(20)
      expect(onSignedIn).not.toHaveBeenCalled() // theme picker wrote something, not a login
      signedIn = true
      w.fire(); w.fire(); vi.advanceTimersByTime(20)
      expect(onSignedIn).toHaveBeenCalledTimes(1)
      expect(w.close).toHaveBeenCalled()
      w.fire(); vi.advanceTimersByTime(20)
      expect(onSignedIn).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })

  it('reports immediately when already signed in, and gives up after the timeout', () => {
    vi.useFakeTimers()
    try {
      const a = fakeWatch()
      const now = vi.fn()
      watchForSignIn({ dir: '/d', check: () => true, onSignedIn: now, watch: a.watch })
      expect(now).toHaveBeenCalledTimes(1)
      const b = fakeWatch()
      let signedIn = false
      const late = vi.fn()
      watchForSignIn({ dir: '/d', check: () => signedIn, onSignedIn: late, watch: b.watch, timeoutMs: 1000, debounceMs: 10 })
      vi.advanceTimersByTime(1001)
      expect(b.close).toHaveBeenCalled()
      signedIn = true
      b.fire(); vi.advanceTimersByTime(20)
      expect(late).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })

  it('a check that throws (half-written file) is just "not yet"', () => {
    const w = fakeWatch()
    const onSignedIn = vi.fn()
    expect(() => watchForSignIn({ dir: '/d', check: () => { throw new Error('half written') }, onSignedIn, watch: w.watch })).not.toThrow()
    expect(onSignedIn).not.toHaveBeenCalled()
  })
})
