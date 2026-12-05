import { it, expect } from 'vitest'
import { countUpAt, COUNT_UP_MS } from './count-up'

/** F1b: a number counts into place: from its start, easing out, landing exactly on its value. */

it('starts at `from`, lands exactly on `to` at the end, and rises monotonically, fastest first', () => {
  expect(countUpAt(0, 7, 0)).toBe(0)
  expect(countUpAt(0, 7, COUNT_UP_MS)).toBe(7)
  expect(countUpAt(0, 7, COUNT_UP_MS * 5)).toBe(7)
  const xs = Array.from({ length: 13 }, (_, i) => countUpAt(0, 12, (i * COUNT_UP_MS) / 12))
  for (let i = 1; i < xs.length; i++) expect(xs[i]).toBeGreaterThanOrEqual(xs[i - 1])
  expect(countUpAt(0, 12, COUNT_UP_MS / 2)).toBeGreaterThan(6) // ease-out: past half-way at half time
})

it('counts down too, from what is on screen to the new value', () => {
  expect(countUpAt(7, 2, 0)).toBe(7)
  expect(countUpAt(7, 2, COUNT_UP_MS / 2)).toBeLessThan(7)
  expect(countUpAt(7, 2, COUNT_UP_MS)).toBe(2)
})

it('a zero duration shows the value at once', () => {
  expect(countUpAt(0, 5, 0, 0)).toBe(5)
})
