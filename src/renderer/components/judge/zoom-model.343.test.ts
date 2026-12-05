import { describe, expect, it } from 'vitest'
import { AUTO, anchoredScroll, contentSize, defaultFit, fillsAtFit, effectiveScale, escStep, fitScale, MAX_SCALE, MIN_SCALE, stepScale, toggleActual, wheelFactor, wheelZooms, zoomKey, zoomLabel, zoomTo } from './zoom-model'

/**
 * 343 (founder, 5 Oct): a judge card's board.png (a full-page screenshot, ~1:7) was squeezed to the card's height. The
 * readable default fits a TALL picture to the width and scrolls it; any other picture fits whole; fits never enlarge.
 */
const view = { w: 1400, h: 800 }
const board = { w: 1440, h: 9800 } // the founder's board.png shape: a full-page capture
const wide = { w: 4000, h: 500 }
const normal = { w: 1600, h: 1000 }

describe('343: the readable fit', () => {
  it('a tall picture fits the WIDTH (whole would draw it as a strip), so it scrolls vertically', () => {
    expect(defaultFit(board, view)).toBe('width')
    const s = effectiveScale(AUTO, board, view)
    expect(s).toBeCloseTo(1400 / 1440, 5)
    expect(contentSize(AUTO, board, view)).toEqual({ w: 1400, h: Math.round(9800 * 1400 / 1440) })
    // what the founder saw: fit whole draws it ~114 px wide in a 1400 px view
    expect(Math.round(board.w * fitScale('whole', board, view))).toBe(118)
  })

  it('a wide picture and a normal one fit WHOLE', () => {
    expect(defaultFit(wide, view)).toBe('whole')
    expect(contentSize(AUTO, wide, view)).toEqual({ w: 1400, h: 175 })
    expect(defaultFit(normal, view)).toBe('whole')
    expect(contentSize(AUTO, normal, view)).toEqual({ w: 1280, h: 800 })
  })

  it('a fit never enlarges: a small picture, tall or not, opens at 100 %', () => {
    expect(effectiveScale(AUTO, { w: 200, h: 600 }, view)).toBe(1)
    expect(defaultFit({ w: 200, h: 600 }, view)).toBe('whole')
    expect(fitScale('width', { w: 300, h: 4000 }, view)).toBe(1)
  })

  it('a phone screenshot in the default card fits the width too', () => {
    expect(defaultFit({ w: 1170, h: 2532 }, { w: 730, h: 420 })).toBe('width')
  })

  it('unknown sizes fall back to whole at 100 % (the picture is drawn contain until it loads)', () => {
    expect(defaultFit(null, view)).toBe('whole')
    expect(contentSize(AUTO, null, view)).toBeNull()
    expect(effectiveScale(AUTO, board, null)).toBe(1)
  })
})

describe('343: zoom state', () => {
  it('steps through the stops, clamped', () => {
    expect(stepScale(0.97, 1)).toBe(1)
    expect(stepScale(1, 1)).toBe(1.25)
    expect(stepScale(1, -1)).toBe(0.75)
    expect(stepScale(MAX_SCALE, 1)).toBe(MAX_SCALE)
    expect(stepScale(MIN_SCALE, -1)).toBe(MIN_SCALE)
    expect(zoomTo(99)).toEqual({ fit: null, scale: MAX_SCALE })
    expect(zoomTo(0)).toEqual({ fit: null, scale: MIN_SCALE })
  })

  it('double-click toggles 100 % and the readable fit', () => {
    const actual = toggleActual(AUTO)
    expect(actual).toEqual({ fit: null, scale: 1 })
    expect(toggleActual(actual)).toEqual(AUTO)
    expect(toggleActual({ fit: null, scale: 2 })).toEqual({ fit: null, scale: 1 })
  })

  it('zooming keeps the point under the pointer still', () => {
    const before = { w: 1400, h: 9528 }, after = { w: 2800, h: 19056 }
    const anchor = { x: 300, y: 200 }
    const next = anchoredScroll({ left: 0, top: 1000 }, view, before, after, anchor)
    // the picture point under the pointer: (300, 1200) at 1x → (600, 2400) at 2x
    expect(next).toEqual({ left: 600 - 300, top: 2400 - 200 })
  })

  it('a centred (smaller-than-view) picture maps through its offset, and scroll is clamped', () => {
    const next = anchoredScroll({ left: 0, top: 0 }, view, { w: 700, h: 400 }, { w: 2800, h: 1600 }, { x: 700, y: 400 })
    expect(next).toEqual({ left: 700, top: 400 })
    expect(anchoredScroll({ left: 0, top: 0 }, view, { w: 2800, h: 1600 }, { w: 700, h: 400 }, { x: 0, y: 0 })).toEqual({ left: 0, top: 0 })
  })

  it('the level reads in percent', () => {
    expect(zoomLabel(0.9722)).toBe('97 %')
    expect(zoomLabel(1)).toBe('100 %')
  })
})

describe('343: input', () => {
  it('a wheel zooms only with a modifier; a pinch (ctrl + wheel) zooms in on a negative delta', () => {
    expect(wheelZooms({})).toBe(false)
    expect(wheelZooms({ ctrlKey: true })).toBe(true)
    expect(wheelZooms({ metaKey: true })).toBe(true)
    expect(wheelZooms({ altKey: true })).toBe(true)
    expect(wheelFactor(-10)).toBeGreaterThan(1)
    expect(wheelFactor(10)).toBeLessThan(1)
    expect(wheelFactor(-1, 1)).toBeCloseTo(wheelFactor(-16), 10)
  })

  it('⌘/Ctrl + − 0 zoom; P opens Preview; arrows pan; anything else is the card\'s', () => {
    expect(zoomKey({ key: '=', metaKey: true })).toEqual({ kind: 'in' })
    expect(zoomKey({ key: '+', ctrlKey: true })).toEqual({ kind: 'in' })
    expect(zoomKey({ key: '-', metaKey: true })).toEqual({ kind: 'out' })
    expect(zoomKey({ key: '0', metaKey: true })).toEqual({ kind: 'reset' })
    expect(zoomKey({ key: 'p' })).toEqual({ kind: 'preview' })
    expect(zoomKey({ key: 'P', shiftKey: true })).toEqual({ kind: 'preview' })
    expect(zoomKey({ key: 'p', metaKey: true })).toEqual({ kind: 'none' })
    expect(zoomKey({ key: 'ArrowDown' })).toEqual({ kind: 'pan', dx: 0, dy: 80 })
    expect(zoomKey({ key: 'ArrowLeft' })).toEqual({ kind: 'pan', dx: -80, dy: 0 })
    expect(zoomKey({ key: 'ArrowDown', shiftKey: true }, view)).toEqual({ kind: 'pan', dx: 0, dy: 640 })
    expect(zoomKey({ key: 'Enter' })).toEqual({ kind: 'none' })
    expect(zoomKey({ key: 'z' })).toEqual({ kind: 'none' })
  })

  it('Esc order: zoom first, then the enlarged view, then the card', () => {
    expect(escStep({ enlarged: true, zoomed: true })).toBe('reset-zoom')
    expect(escStep({ enlarged: true, zoomed: false })).toBe('close-enlarged')
    expect(escStep({ enlarged: false, zoomed: true })).toBe('reset-zoom')
    expect(escStep({ enlarged: false, zoomed: false })).toBe('close-card')
  })
})

describe('343-r2: a filling view (the slider) fills only at a whole fit', () => {
  it('a normal pair fills (271 box); a tall pair takes the width fit; a free scale never fills', () => {
    expect(fillsAtFit(AUTO, { w: 1280, h: 800 }, view)).toBe(true)
    expect(fillsAtFit(AUTO, { w: 1200, h: 6000 }, view)).toBe(false)
    expect(fillsAtFit(AUTO, null, view)).toBe(true)
    expect(fillsAtFit(zoomTo(1), { w: 1280, h: 800 }, view)).toBe(false)
  })
})

