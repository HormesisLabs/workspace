import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// A fake Web Audio context: enough of the API for one beep, plus the events
// Chromium fires when the output device fails (#10 in the Windows perf report).
class FakeAudioContext extends EventTarget {
  static made: FakeAudioContext[] = []
  state: AudioContextState = 'running'
  currentTime = 0
  destination = {}
  constructor() {
    super()
    FakeAudioContext.made.push(this)
  }
  resume = vi.fn(async () => {})
  close = vi.fn(async () => { this.setState('closed') })
  setState(state: AudioContextState) {
    this.state = state
    this.dispatchEvent(new Event('statechange'))
  }
  createOscillator() {
    return { connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), frequency: {}, type: '', onended: null }
  }
  createGain() {
    return { connect: vi.fn(), disconnect: vi.fn(), gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() } }
  }
}

let play: () => void
const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

beforeEach(async () => {
  vi.useFakeTimers()
  FakeAudioContext.made = []
  vi.stubGlobal('AudioContext', FakeAudioContext)
  vi.resetModules()
  play = (await import('./ToastContainer')).playNotificationSound
  warn.mockClear()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('reuses one context while sounds keep coming', () => {
  play()
  vi.advanceTimersByTime(5_000)
  play()
  expect(FakeAudioContext.made).toHaveLength(1)
  expect(warn).not.toHaveBeenCalled()
})

it('a context whose error event fires is replaced at the next sound, with one warning', () => {
  play()
  const first = FakeAudioContext.made[0]
  first.dispatchEvent(new Event('error'))
  expect(first.close).toHaveBeenCalledOnce()
  play()
  expect(FakeAudioContext.made).toHaveLength(2)
  expect(FakeAudioContext.made[1]).not.toBe(first)
  expect(warn.mock.calls.map(([line]) => line)).toEqual([
    '[toast] notification sound: audio device error; the next sound opens a new audio context',
  ])
})

it('an interrupted or closed context is replaced', () => {
  play()
  FakeAudioContext.made[0].setState('interrupted')
  play()
  expect(FakeAudioContext.made).toHaveLength(2)
  // Closed under us without an event reaching the listener (state read at the next sound).
  FakeAudioContext.made[1].state = 'closed'
  play()
  expect(FakeAudioContext.made).toHaveLength(3)
  expect(warn).toHaveBeenCalledTimes(2)
})

it('closes the context after 10 s without a sound, quietly, and opens a new one for the next', () => {
  play()
  const first = FakeAudioContext.made[0]
  vi.advanceTimersByTime(9_999)
  expect(first.close).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(first.close).toHaveBeenCalledOnce()
  play()
  expect(FakeAudioContext.made).toHaveLength(2)
  expect(warn).not.toHaveBeenCalled()
})
