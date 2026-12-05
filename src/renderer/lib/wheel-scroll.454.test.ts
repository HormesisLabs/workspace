import { describe, expect, it } from 'vitest'
import {
  FAST_SCROLL_FACTOR,
  classifyWheel,
  newWheelState,
  wheelLines,
  type WheelSample,
} from './wheel-scroll'
import model from './__fixtures__/wheel-454'

/**
 * Lane 454: "we don't seem to be properly applying scaling of scroll on mouse
 * vs touchpad like general mac does". The rule is iTerm2's: a terminal line is
 * a macOS line, i.e. 10 points of trackpad travel, and a notch scrolls macOS's
 * own accelerated line count, at least one per physical notch.
 *
 * The fixture is the lane's model gestures in the shape a Mac delivers them to
 * the DOM (a notch: 40 px per macOS line in 16.16 fixed point, wheelDeltaY 120
 * per physical notch; a trackpad: whole points, wheelDeltaY 3x). Synthetic
 * until the founder records real ones with the lane's recorder.
 */
type Stream = { name: string; device: 'wheel' | 'trackpad'; macLines?: number[]; events: WheelSample[] }
const streams = model.streams as Stream[]
const wheels = streams.filter((s) => s.device === 'wheel')
const pads = streams.filter((s) => s.device === 'trackpad')

/** iTerm2's own count for a notch (iTermScrollAccumulator: round, at least one). */
const itermNotch = (macLines: number) => Math.sign(macLines) * Math.max(1, Math.round(Math.abs(macLines)))

/** The same event as Chromium hands it over at window zoom `z`: both deltas divided, the legacy one truncated. */
const zoomed = (e: WheelSample, z: number): WheelSample => ({
  ...e,
  deltaY: e.deltaY / z,
  wheelDeltaY: e.wheelDeltaY === undefined ? undefined : Math.trunc(e.wheelDeltaY / z),
})

function run(events: WheelSample[], zoom = 1) {
  const state = newWheelState()
  const sources = new Set<string>()
  let lines = 0
  const perEvent: number[] = []
  for (const e of events) {
    const source = classifyWheel(state, e, zoom)
    sources.add(source)
    const n = wheelLines(state, e, source, zoom)
    perEvent.push(n)
    lines += n
  }
  return { lines, perEvent, sources: [...sources] }
}

describe('a notched wheel scrolls macOS\'s own lines, at least one per notch', () => {
  it.each(wheels.map((s) => [s.name, s] as const))('%s: exactly what iTerm2 scrolls', (_n, s) => {
    const r = run(s.events)
    expect(r.sources).toEqual(['notched'])
    expect(r.perEvent).toEqual(s.macLines!.map(itermNotch))
  })

  it('a slow notch is one line, not 1.8 (×8 over a 17.5 px cell)', () => {
    expect(run(wheels[0].events).perEvent).toEqual([1, 1, 1, 1, 1])
  })

  it('a notch macOS sped up to L lines is round(L) lines, nothing added', () => {
    const state = newWheelState()
    for (const [px, lines] of [[148.0091, 4], [120, 3], [60, 2], [27.9998, 1]] as const) {
      const e: WheelSample = { deltaY: px, deltaMode: 0, wheelDeltaY: -120, timeStamp: 0, altKey: false }
      expect(wheelLines(state, e, classifyWheel(state, e))).toBe(lines)
    }
  })

  it('Chromium coalesced two notches into one event: at least two lines', () => {
    const state = newWheelState()
    const e: WheelSample = { deltaY: 8.000488, deltaMode: 0, wheelDeltaY: -240, timeStamp: 0, altKey: false }
    expect(wheelLines(state, e, classifyWheel(state, e))).toBe(2)
  })

  it(`Alt: ${FAST_SCROLL_FACTOR} times as far`, () => {
    const state = newWheelState()
    const e: WheelSample = { deltaY: -4.000244140625, deltaMode: 0, wheelDeltaY: 120, timeStamp: 0, altKey: true }
    expect(wheelLines(state, e, classifyWheel(state, e))).toBe(-FAST_SCROLL_FACTOR)
  })
})

describe('a trackpad: one line per 10 points, the rest carried (unchanged from lane 423)', () => {
  it.each(pads.map((s) => [s.name, s] as const))('%s', (_n, s) => {
    const travel = s.events.reduce((a, e) => a + e.deltaY, 0)
    const r = run(s.events)
    expect(r.sources).toEqual(['precise'])
    expect(r.lines).toBe(Math.trunc(travel / 10))
  })

  it('a flick is not capped at a line per event: its fast events carry several', () => {
    const flick = pads.find((s) => s.name.includes('flick'))!
    expect(Math.max(...run(flick.events).perEvent)).toBeGreaterThanOrEqual(3)
  })
})

describe('the window zoom (View → Zoom In / Out) no longer hides the device', () => {
  const zooms = [0.5, 0.67, 0.9, 1.1, 1.25, 1.5, 2]
  it.each(zooms)('at %s every notch is a notch and every trackpad event a trackpad, with the same lines', (z) => {
    for (const s of streams) {
      const plain = run(s.events)
      const r = run(s.events.map((e) => zoomed(e, z)), z)
      expect(r.sources, s.name).toEqual([s.device === 'wheel' ? 'notched' : 'precise'])
      expect(Math.abs(r.lines - plain.lines), s.name).toBeLessThanOrEqual(1)
    }
  })

  it('without the zoom a zoomed notch reads as a trackpad: what release310 did at 125 %', () => {
    const notch = zoomed(wheels[0].events[0], 1.25)
    expect(notch.deltaY).toBeCloseTo(3.2002, 4)
    expect(notch.wheelDeltaY).toBe(-96)
    expect(classifyWheel(newWheelState(), notch, 1)).toBe('precise')
    expect(classifyWheel(newWheelState(), notch, 1.25)).toBe('notched')
  })
})

describe('each event proves its own device', () => {
  const notch: WheelSample = { deltaY: 4.000244140625, deltaMode: 0, wheelDeltaY: -120, timeStamp: 1000, altKey: false }
  const pad = (deltaY: number, timeStamp: number): WheelSample => ({ deltaY, deltaMode: 0, wheelDeltaY: -3 * deltaY, timeStamp, altKey: false })

  it('a trackpad event 100 ms after a notch is a trackpad (it was the wheel\'s ×8 before)', () => {
    const state = newWheelState()
    expect(classifyWheel(state, notch)).toBe('notched')
    const e = pad(10, 1100)
    expect(classifyWheel(state, e)).toBe('precise')
    expect(wheelLines(state, e, 'precise')).toBe(1)
  })

  it('a notch 100 ms into a trackpad gesture is a notch', () => {
    const state = newWheelState()
    expect(classifyWheel(state, pad(3, 1000))).toBe('precise')
    expect(classifyWheel(state, { ...notch, timeStamp: 1100 })).toBe('notched')
  })

  it('the one shape that fits both (40 px, 120) follows its gesture, and starts one as the slower notch', () => {
    const both = (t: number): WheelSample => ({ deltaY: 40, deltaMode: 0, wheelDeltaY: -120, timeStamp: t, altKey: false })
    let state = newWheelState()
    classifyWheel(state, pad(30, 1000))
    expect(classifyWheel(state, both(1012))).toBe('precise')
    state = newWheelState()
    classifyWheel(state, notch)
    expect(classifyWheel(state, both(1035))).toBe('notched')
    state = newWheelState()
    const first = both(5000)
    const source = classifyWheel(state, first)
    expect(source).toBe('notched')
    expect(wheelLines(state, first, source)).toBe(1) // not the 4 a trackpad reading would give
  })
})
