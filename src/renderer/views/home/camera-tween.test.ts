/** P-V1: the eased camera move — curve, in-between cameras, the rAF driver, reduced motion and cancel. */
import { describe, expect, it } from 'vitest'
import { cameraAt, ease, runTween } from './camera-tween'
import type { Camera } from '../home-camera'

const size = { width: 1200, height: 800 }
const screenOf = (c: Camera, w: { x: number; y: number }) => ({ x: (w.x - c.x) * c.zoom, y: (w.y - c.y) * c.zoom })

describe('ease', () => {
  it('matches CSS: ends pinned, ease-in-out symmetric and slow at both ends, linear is identity', () => {
    for (const e of ['ease-in-out', 'ease-in', 'ease-out', 'linear'] as const) { expect(ease(e, 0)).toBe(0); expect(ease(e, 1)).toBe(1) }
    expect(ease('ease-in-out', .5)).toBeCloseTo(.5, 4)
    expect(ease('ease-in-out', .25) + ease('ease-in-out', .75)).toBeCloseTo(1, 4)
    expect(ease('ease-in-out', .1)).toBeLessThan(.05)
    expect(ease('ease-in', .5)).toBeLessThan(.5); expect(ease('ease-out', .5)).toBeGreaterThan(.5)
    expect(ease('linear', .37)).toBeCloseTo(.37, 5)
    let last = 0
    for (let t = .01; t <= 1; t += .01) { const v = ease('ease-in-out', t); expect(v).toBeGreaterThanOrEqual(last); last = v }
  })
})

describe('cameraAt', () => {
  const far: Camera = { x: -200, y: -100, zoom: .3 }
  const near: Camera = { x: 1400, y: 900, zoom: 1 }
  it('returns the exact endpoints', () => {
    expect(cameraAt(far, near, size, 0)).toBe(far)
    expect(cameraAt(far, near, size, 1)).toBe(near)
  })
  it('zooms geometrically: halfway in time is the geometric mean zoom', () => {
    expect(cameraAt(far, near, size, .5).zoom).toBeCloseTo(Math.sqrt(.3 * 1), 6)
  })
  it('is a zoom about one fixed screen point: that point stays put at every step (no swing, no overshoot)', () => {
    // The fixed point of the move from→to: the world point with the same screen position in both cameras.
    const s = (far.zoom * far.x - near.zoom * near.x) / (far.zoom - near.zoom), t = (far.zoom * far.y - near.zoom * near.y) / (far.zoom - near.zoom)
    const anchor = screenOf(far, { x: s, y: t })
    expect(screenOf(near, { x: s, y: t }).x).toBeCloseTo(anchor.x, 6)
    for (const e of [.1, .3, .5, .7, .9]) {
      const p = screenOf(cameraAt(far, near, size, e), { x: s, y: t })
      expect(p.x).toBeCloseTo(anchor.x, 4); expect(p.y).toBeCloseTo(anchor.y, 4)
    }
  })
  it('a pure pan (same zoom) moves the centre linearly with progress', () => {
    const a: Camera = { x: 0, y: 0, zoom: .6 }, b: Camera = { x: 1000, y: -500, zoom: .6 }
    const mid = cameraAt(a, b, size, .25)
    expect(mid.zoom).toBe(.6); expect(mid.x).toBeCloseTo(250, 6); expect(mid.y).toBeCloseTo(-125, 6)
  })
})

describe('runTween', () => {
  const clock = () => {
    let now = 0, id = 0; const queue = new Map<number, () => void>()
    return {
      now: () => now, raf: (cb: (t: number) => void) => { queue.set(++id, () => cb(now)); return id }, caf: (h: number) => { queue.delete(h) },
      advance(ms: number) { now += ms; const due = [...queue.values()]; queue.clear(); for (const f of due) f() },
      pending: () => queue.size,
    }
  }
  const from: Camera = { x: 0, y: 0, zoom: .3 }, to: Camera = { x: 500, y: 300, zoom: 1 }

  it('eases over durationMs, then lands exactly on `to` once', () => {
    const c = clock(), frames: Camera[] = [], done: Camera[] = []
    runTween({ from, to, size, durationMs: 900, easing: 'ease-in-out', reducedMotion: false, onFrame: f => frames.push(f), onDone: d => done.push(d), ...c })
    for (let i = 0; i < 20 && c.pending(); i++) c.advance(100)
    expect(frames.length).toBeGreaterThanOrEqual(8)
    expect(done).toEqual([to])
    const zooms = frames.map(f => f.zoom)
    expect(zooms.every((z, i) => i === 0 || z >= zooms[i - 1])).toBe(true)
    expect(zooms[0]).toBeGreaterThan(.3); expect(zooms.at(-1)!).toBeLessThan(1)
  })
  it('reduced motion (or durationMs 0) lands on `to` synchronously with no in-between frame', () => {
    for (const [reducedMotion, durationMs] of [[true, 900], [false, 0]] as const) {
      const c = clock(), frames: Camera[] = [], done: Camera[] = []
      const t = runTween({ from, to, size, durationMs, easing: 'ease-in-out', reducedMotion, onFrame: f => frames.push(f), onDone: d => done.push(d), ...c })
      expect(frames).toEqual([]); expect(done).toEqual([to]); expect(t.done).toBe(true); expect(c.pending()).toBe(0)
    }
  })
  it('cancel stops where it is: no more frames, no onDone', () => {
    const c = clock(), frames: Camera[] = [], done: Camera[] = []
    const t = runTween({ from, to, size, durationMs: 900, easing: 'linear', reducedMotion: false, onFrame: f => frames.push(f), onDone: d => done.push(d), ...c })
    c.advance(100); c.advance(100)
    const seen = frames.length
    t.cancel(); c.advance(2000)
    expect(frames.length).toBe(seen); expect(done).toEqual([]); expect(c.pending()).toBe(0)
  })
})
