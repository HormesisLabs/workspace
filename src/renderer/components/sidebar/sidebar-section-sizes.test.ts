import { expect, it } from 'vitest'
import { resizeSidebarSections } from './sidebar-section-sizes'

it('keeps headers reachable and total height fixed even beyond the available space', () => {
  const sizes = [180, 400, 220, 36]
  for (const target of [0, 1, 2, 3]) {
    const next = resizeSidebarSections(sizes, target, 2000)
    expect(next.every(n => n >= 36)).toBe(true)
    expect(next.reduce((a, b) => a + b, 0)).toBe(836)
  }
})
it('moves the boundary by the requested delta without touching preceding sections', () => {
  expect(resizeSidebarSections([180, 400, 220, 36], 1, 480)).toEqual([180, 480, 140, 36])
  expect(resizeSidebarSections([180, 400, 220, 36], 1, 300)).toEqual([180, 300, 320, 36])
})
it('does not allocate reclaimed space to a collapsed section', () => {
  expect(resizeSidebarSections([180, 400, 220, 36], 2, 180, 36, [false, false, false, true])).toEqual([180, 440, 180, 36])
})
it('uses unallocated sidebar height when all neighboring sections are collapsed', () => {
  expect(resizeSidebarSections([36, 36, 275, 36], 2, 291, 36, [true, true, false, true], 200)).toEqual([36, 36, 291, 36])
})
