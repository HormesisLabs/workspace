import { describe, expect, it } from 'vitest'
import { MOTION_MARGIN_WORLD, isMotionVisible, motionBoxOf, type MotionCamera } from './motion-visibility'

/** A node that answers `getAttribute` from a plain record, like the real DOM read does. */
const node = (attrs: Record<string, string | number>) => (name: string): string | null =>
  name in attrs ? String(attrs[name]) : null

/** A 1600×1000 camera at world origin-ish, the shape `HomeActivityMap` builds from `view` + `size`. */
const CAM: MotionCamera = { left: 100, top: 200, right: 1700, bottom: 1200 }

describe('motionBoxOf', () => {
  it('reads a real SVG box from x/y/width/height (headers and rects)', () => {
    expect(motionBoxOf(node({ x: 10, y: 20, width: 100, height: 50 }))).toEqual({ left: 10, top: 20, right: 110, bottom: 70 })
  })

  it('reads an agent card from data-world-* and treats the world point as its CENTRE', () => {
    // The card <g> draws its halo at n.x - width/2, so the centre is what data-world-x means.
    expect(motionBoxOf(node({ 'data-world-x': 500, 'data-world-y': 400, 'data-world-w': 224, 'data-world-h': 88 })))
      .toEqual({ left: 388, top: 356, right: 612, bottom: 444 })
  })

  it('prefers real SVG geometry when a node somehow carries both', () => {
    expect(motionBoxOf(node({ x: 0, y: 0, width: 10, height: 10, 'data-world-x': 9999, 'data-world-y': 9999 })))
      .toEqual({ left: 0, top: 0, right: 10, bottom: 10 })
  })

  it('falls back to a zero-size box at the centre when the size attributes are missing', () => {
    expect(motionBoxOf(node({ 'data-world-x': 5, 'data-world-y': 6 }))).toEqual({ left: 5, top: 6, right: 5, bottom: 6 })
  })

  it('returns null when the node reports no box at all', () => {
    expect(motionBoxOf(node({ 'data-layout-key': 'k' }))).toBeNull()
  })

  it('returns null rather than NaN for unparseable geometry', () => {
    expect(motionBoxOf(node({ x: 'auto', y: 'auto' }))).toBeNull()
  })
})

describe('isMotionVisible', () => {
  it('a card inside the camera animates', () => {
    const box = motionBoxOf(node({ 'data-world-x': 800, 'data-world-y': 600, 'data-world-w': 224, 'data-world-h': 88 }))
    expect(isMotionVisible(box, CAM, false)).toBe(true)
  })

  /**
   * THE REGRESSION. This is the bug the split-out exists for: agent cards are <g> elements, which have no
   * `x`/`y`/`width`/`height` attribute at all. The previous inline version read exactly those, got NaN, and
   * short-circuited on `Number.isNaN(x) || …` — so every agent card on the map reported visible for ever and
   * the off-screen pause never ran for a single card. A card 6000 world units away must not animate.
   */
  it('a card far outside the camera does NOT animate, though it is a <g> with no SVG geometry', () => {
    const attrs = { 'data-world-x': 7000, 'data-world-y': 6000, 'data-world-w': 224, 'data-world-h': 88, 'data-layout-key': 'node:["pane","p1"]' }
    expect(attrs).not.toHaveProperty('x')                     // pin the premise: a <g> has no x
    expect(isMotionVisible(motionBoxOf(node(attrs)), CAM, false)).toBe(false)
  })

  it('resumes a little before the card lands, so motion is never seen starting', () => {
    const justOutside = motionBoxOf(node({ 'data-world-x': CAM.right + 50, 'data-world-y': 600, 'data-world-w': 0, 'data-world-h': 0 }))
    expect(isMotionVisible(justOutside, CAM, false)).toBe(true)
    const wellOutside = motionBoxOf(node({ 'data-world-x': CAM.right + MOTION_MARGIN_WORLD + 10, 'data-world-y': 600, 'data-world-w': 0, 'data-world-h': 0 }))
    expect(isMotionVisible(wellOutside, CAM, false)).toBe(false)
  })

  it('a hidden document stops everything, on-screen or not', () => {
    const box = motionBoxOf(node({ 'data-world-x': 800, 'data-world-y': 600, 'data-world-w': 224, 'data-world-h': 88 }))
    expect(isMotionVisible(box, CAM, true)).toBe(false)
  })

  it('fails OPEN: a node whose box cannot be read keeps animating', () => {
    // A map that silently stops breathing is a worse bug than one that animates too much, so an unknown node
    // shape must degrade towards motion. The fixture guard is what stops this staying unnoticed.
    expect(isMotionVisible(null, CAM, false)).toBe(true)
  })

  it('a card straddling the camera edge animates', () => {
    const box = motionBoxOf(node({ 'data-world-x': CAM.left, 'data-world-y': 600, 'data-world-w': 224, 'data-world-h': 88 }))
    expect(isMotionVisible(box, CAM, false)).toBe(true)
  })
})
