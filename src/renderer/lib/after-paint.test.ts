import { afterEach, describe, expect, it, vi } from 'vitest'
import { afterPaint, flushAfterPaint } from './after-paint'

describe('afterPaint', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })
  it('runs queued work in order, in one task after the next frame, and schedules one frame for many calls', () => {
    vi.useFakeTimers()
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length })
    const ran: number[] = []
    afterPaint(() => ran.push(1)); afterPaint(() => ran.push(2)); afterPaint(() => ran.push(3))
    expect(frames).toHaveLength(1)
    expect(ran).toEqual([])
    frames[0](0)
    expect(ran).toEqual([]) // not inside the frame: after it
    vi.runAllTimers()
    expect(ran).toEqual([1, 2, 3])
    afterPaint(() => ran.push(4))
    expect(frames).toHaveLength(2)
    flushAfterPaint()
    expect(ran).toEqual([1, 2, 3, 4])
  })
})
