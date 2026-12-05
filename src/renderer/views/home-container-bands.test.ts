import { describe, expect, it } from 'vitest'
import { containerBands, type BandBox } from './home-container-bands'
import type { HomeContainer } from './home-containers'

const box = (key: string, kind: HomeContainer['kind'], left: number, top: number, right: number, bottom: number): HomeContainer => ({ key, sizeKey: `${key}:expanded`, title: key, kind, projectKey: 'lograven', left, top, right, bottom, minWidth: right - left, minHeight: bottom - top })
// LogRaven-like nesting: project ⊃ run ⊃ nested run (4-unit gaps), project ⊃ group (8), plus a sibling project.
const scene = [
  box('project', 'project', 0, 0, 700, 1400), box('other', 'project', 730, 0, 1200, 400),
  box('run', 'run', 8, 60, 320, 1000), box('child', 'run', 12, 250, 316, 700),
  box('group', 'group', 8, 1030, 692, 1392),
]
const overlaps = (a: BandBox, b: BandBox) => Math.min(a.right, b.right) > Math.max(a.left, b.left) && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top)
const inside = (outer: BandBox, inner: BandBox) => inner.left >= outer.left && inner.top >= outer.top && inner.right <= outer.right && inner.bottom <= outer.bottom
const nested = (a: HomeContainer, b: HomeContainer) => a !== b && a.left <= b.left && a.top <= b.top && a.right >= b.right && a.bottom >= b.bottom

describe.each([.4, 1, 2])('container edge bands at zoom %s', zoom => {
  const bands = containerBands(scene, zoom)
  it('are generous where nothing is nested and never exceed the screen-sized half band', () => {
    const other = bands[1]
    expect(other.outer.left).toBeCloseTo(730 - Math.min(10 / zoom, 15)); expect(other.inner.left).toBeCloseTo(730 + 10 / zoom); expect(other.outer.right).toBeCloseTo(1200 + 10 / zoom)
    for (const [i, b] of bands.entries()) {
      const c = scene[i]
      for (const d of [c.left - b.outer.left, b.outer.right - c.right, c.top - b.outer.top, b.outer.bottom - c.bottom, b.inner.left - c.left, c.bottom - b.inner.bottom]) { expect(d).toBeGreaterThanOrEqual(0); expect(d).toBeLessThanOrEqual(10 / zoom + 1e-9) }
    }
  })
  it('never overlap a nested band: each enclosed ring and grip lies inside the enclosing ring', () => {
    for (const [i, a] of scene.entries()) for (const [j, b] of scene.entries()) if (nested(a, b)) {
      expect(inside(bands[i].inner, bands[j].outer), `${a.key} ⊃ ${b.key}`).toBe(true)
      expect(overlaps(bands[i].grip, bands[j].outer), `${a.key} grip over ${b.key} band`).toBe(false)
      expect(inside(bands[i].inner, bands[j].grip), `${b.key} grip inside ${a.key}`).toBe(true)
    }
  })
  it('puts the grip on the real bottom-right corner with a discoverable inward reach', () => {
    for (const [i, b] of bands.entries()) {
      const c = scene[i]
      expect(b.grip.left).toBeLessThan(c.right); expect(b.grip.right).toBeGreaterThanOrEqual(c.right); expect(b.grip.top).toBeLessThan(c.bottom); expect(b.grip.bottom).toBeGreaterThanOrEqual(c.bottom)
      expect(c.right - b.grip.left).toBeGreaterThanOrEqual(Math.min(16 / zoom, c.right - bands[i].inner.right, 6))
    }
  })
})

it('facing siblings split their gap on the separating axis; far or crossing neighbours keep full bands', () => {
  const [a, b, c, d, e] = containerBands([box('a', 'group', 0, 0, 100, 100), box('b', 'group', 112, 20, 200, 80), box('c', 'group', 0, 106, 100, 200), box('far', 'group', 400, 0, 500, 100), box('cross', 'group', 450, 50, 600, 150)], 1)
  expect(a.outer.right).toBe(106); expect(b.outer.left).toBe(106); expect(a.outer.bottom).toBe(103); expect(c.outer.top).toBe(103)
  expect(d.outer.left).toBe(390); expect(e.outer.right).toBe(610)
  const rings = [a, b, c].map(r => r.outer), hit = (p: BandBox, q: BandBox) => Math.min(p.right, q.right) > Math.max(p.left, q.left) && Math.min(p.bottom, q.bottom) > Math.max(p.top, q.top)
  expect(hit(rings[0], rings[1]) || hit(rings[0], rings[2]) || hit(rings[1], rings[2])).toBe(false)
})

it('identical boxes nest once rather than both yielding to each other', () => {
  const [a, b] = containerBands([box('a', 'project', 0, 0, 100, 100), box('b', 'group', 0, 0, 100, 100)], 1)
  expect(a.outer.left).toBe(-10); expect(b.outer.left).toBe(0); expect(a.inner.left).toBe(0)
})
