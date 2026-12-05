import { describe, expect, it } from 'vitest'
import {
  TRACKPAD_POINTS_PER_LINE,
  classifyWheel,
  newWheelState,
  wheelLines,
  type WheelSample,
} from './wheel-scroll'
import recorded from './__fixtures__/wheel-423'

/**
 * Lane 423: "the terminal scrolls too fast on a Mac trackpad".
 *
 * The fixture holds wheel streams captured in the renderer of the lane's rig
 * (rig/harness in the lane folder): what the DOM handed the pane for a slow
 * drag, a reading-speed drag, a fling with its momentum tail, slow notches and
 * a fast spin of a notched wheel. `travelPx` is the finger (or wheel) travel.
 * (Lane 454: the rig gave its notches a legacy delta of 3 × the pixels, which
 * hardware does not; the 16.16 signature still names them. Hardware-shaped
 * streams are in wheel-scroll.454.test.ts.)
 */
type Stream = { name: string; device: 'trackpad' | 'wheel'; travelPx: number; events: WheelSample[] }
const streams = recorded.streams as Stream[]
const ROWS = 40
const at = (deltaY: number, timeStamp: number, more: Partial<WheelSample> = {}): WheelSample => ({
  deltaY,
  deltaMode: 0,
  timeStamp,
  altKey: false,
  ...more,
})

/** Lines the pane scrolls for a stream, by the rule in wheel-scroll. */
function linesOver(events: WheelSample[]) {
  const state = newWheelState()
  let lines = 0
  for (const e of events) lines += wheelLines(state, e, classifyWheel(state, e), 1, ROWS)
  return lines
}

describe('the device is read from the events', () => {
  it.each(streams.map((s) => [s.name, s] as const))('%s', (_name, s) => {
    const state = newWheelState()
    const seen = new Set(s.events.map((e) => classifyWheel(state, e)))
    expect([...seen]).toEqual([s.device === 'trackpad' ? 'precise' : 'notched'])
  })

  it('line and page deltas are a wheel', () => {
    const state = newWheelState()
    expect(classifyWheel(state, at(3, 0, { deltaMode: 1 }))).toBe('notched')
    expect(classifyWheel(state, at(1, 900, { deltaMode: 2 }))).toBe('notched')
  })

  it('a real Mac notch: 4.000244 px with the classic 120 next to it', () => {
    const state = newWheelState()
    expect(classifyWheel(state, at(-4.000244140625, 0, { wheelDeltaY: 120 }))).toBe('notched')
  })

  it('a classic 120-unit wheel with a whole pixel delta is a wheel (Windows, Linux)', () => {
    const state = newWheelState()
    expect(classifyWheel(state, at(100, 0, { wheelDeltaY: -120 }))).toBe('notched')
  })

  it('an accelerated notch that lands on whole pixels stays a wheel inside its gesture', () => {
    const state = newWheelState()
    expect(classifyWheel(state, at(4.000244140625, 0))).toBe('notched')
    expect(classifyWheel(state, at(100, 40))).toBe('notched')
    // …and a new gesture is judged again.
    expect(classifyWheel(state, at(3, 2000, { wheelDeltaY: -9 }))).toBe('precise')
  })
})

/**
 * Final review (the agent): only POSITIVE evidence makes a notched wheel. A pixel
 * delta that is merely fractional is not evidence. `legacy` is how the event's
 * wheelDeltaY is filled: the exact precise ratio, the same rounded to an
 * integer, or absent.
 */
describe('a fractional pixel delta alone is never a notched wheel', () => {
  const legacies = [
    ['exact 3x legacy delta', (d: number) => ({ wheelDeltaY: -3 * d })],
    ['integer legacy delta', (d: number) => ({ wheelDeltaY: Math.round(-3 * d) })],
    ['no legacy delta', (_d: number) => ({})],
  ] as const

  it.each(legacies)('200 events of 0.5 px are 100 px: ten lines, not 44 (%s)', (_n, legacy) => {
    const events = Array.from({ length: 200 }, (_, i) => at(0.5, 1000 + i * 8, legacy(0.5)))
    expect(linesOver(events)).toBe(10)
  })

  it.each(legacies)('1, 0.5, 1 px: the gesture stays on the trackpad (%s)', (_n, legacy) => {
    const state = newWheelState()
    expect(classifyWheel(state, at(1, 1000, legacy(1)))).toBe('precise')
    expect(classifyWheel(state, at(0.5, 1008, legacy(0.5)))).toBe('precise')
    expect(classifyWheel(state, at(1, 1016, legacy(1)))).toBe('precise')
  })

  it.each([0.5, 0.25, 1.5, 2.5, 3.3, 4.5, 7.75, 12.4, 0.000244, 3.9])('a gesture that starts with %s px is precise', (d) => {
    expect(classifyWheel(newWheelState(), at(d, 0))).toBe('precise')
    expect(classifyWheel(newWheelState(), at(-d, 0, { wheelDeltaY: 3 * d }))).toBe('precise')
  })

  it('a mixed whole and fractional stream scrolls travel / 10', () => {
    const deltas = Array.from({ length: 120 }, (_, i) => [1, 0.5, 2, 1.25, 0.75, 3][i % 6])
    const travel = deltas.reduce((a, b) => a + b, 0)
    const events = deltas.map((d, i) => at(d, 1000 + i * 8, { wheelDeltaY: -3 * d }))
    expect(Math.abs(linesOver(events) - travel / 10)).toBeLessThanOrEqual(1)
  })

  it('a legacy delta that is off the 3x ratio but not a 120-unit step is not evidence', () => {
    expect(classifyWheel(newWheelState(), at(25, 0, { wheelDeltaY: -30 }))).toBe('precise')
    expect(classifyWheel(newWheelState(), at(7, 0, { wheelDeltaY: -40 }))).toBe('precise')
  })

  it('the classic notched wheel stays a wheel, and the next event is judged again', () => {
    const state = newWheelState()
    expect(classifyWheel(state, at(100, 1000, { wheelDeltaY: -120 }))).toBe('notched')
    expect(classifyWheel(state, at(1, 1500, { wheelDeltaY: -3 }))).toBe('precise')
  })

  it.each([1, 2, 3, 7, 13, 23])('the macOS notch signature, %s tenths of a line, is a wheel', (n) => {
    // Both ways the OS may round n tenths of a line in 16.16 fixed point.
    // (A multiple of five tenths can land on whole pixels: no evidence on its own.)
    expect(classifyWheel(newWheelState(), at(n * 4.000244140625, 0))).toBe('notched')
    expect(classifyWheel(newWheelState(), at(-(Math.round(6553.6 * n) * 40) / 65536, 0))).toBe('notched')
  })

  it('a notch seen inside a gesture that began on whole pixels makes it a wheel', () => {
    const state = newWheelState()
    expect(classifyWheel(state, at(40, 0))).toBe('precise')
    expect(classifyWheel(state, at(12.000732421875, 30))).toBe('notched')
    expect(classifyWheel(state, at(40, 60))).toBe('notched')
  })
})

describe('a trackpad: one line per ten points of travel, as iTerm2 does by default', () => {
  it('the ratio is one named constant', () => {
    expect(TRACKPAD_POINTS_PER_LINE).toBe(10)
  })

  const pad = streams.filter((s) => s.device === 'trackpad')
  it.each(pad.map((s) => [s.name, s] as const))('%s: lines = travel / 10', (_name, s) => {
    expect(Math.abs(linesOver(s.events) - s.travelPx / 10)).toBeLessThanOrEqual(1)
  })

  it('a drag of 1 px events is not lost: 105 px is ten lines', () => {
    expect(linesOver(Array.from({ length: 105 }, (_, i) => at(1, i * 8)))).toBe(10)
  })

  it('turning round does not pay back the leftover of the way up', () => {
    const state = newWheelState()
    const run = (e: WheelSample) => wheelLines(state, e, classifyWheel(state, e))
    expect(run(at(-9, 0))).toBe(0)
    expect(run(at(2, 16))).toBe(0)
    expect(run(at(10, 32))).toBe(1)
  })
})

describe('a notched wheel (lane 454): macOS lines, at least one per notch; no factor of 8', () => {
  const wheel = streams.filter((s) => s.device === 'wheel')
  it.each(wheel.map((s) => [s.name, s] as const))('%s: one line per notch, or macOS\'s lines when more', (_name, s) => {
    const expected = s.events.reduce((n, e) => n + Math.sign(e.deltaY) * Math.max(1, Math.round(Math.abs(e.deltaY) / 40)), 0)
    expect(linesOver(s.events)).toBe(expected)
    // The released factor on the same stream, for the record: 8 px per px over an 18 px cell.
    expect(Math.abs((s.travelPx * 8) / 18)).toBeGreaterThan(Math.abs(expected) * 1.5)
  })

  it('line deltas are lines', () => {
    const state = newWheelState()
    const e = at(3, 0, { deltaMode: 1 })
    expect(wheelLines(state, e, classifyWheel(state, e), 1, ROWS)).toBe(3)
  })
})
