import { expect, it } from 'vitest'
import { diskGrowth, diskBudget } from './model'
it('reports growth only against yesterday, keeps unknown measurements unknown, and takes five largest growers', () => {
  const yesterday = { day: '2026-10-28', classes: { a: 1, b: 2, c: null, d: 1, e: 1, f: 1, g: 1 } }
  const today = { day: '2026-10-29', classes: { a: 2, b: 1, c: 50, d: 5, e: 6, f: 7, g: 8 } }
  expect(diskGrowth(today, yesterday)).toEqual([{ name: 'g', bytes: 7 }, { name: 'f', bytes: 6 }, { name: 'e', bytes: 5 }, { name: 'd', bytes: 4 }, { name: 'a', bytes: 1 }])
  expect(diskGrowth(today, { ...yesterday, day: '2026-10-27' })).toEqual([])
})
it('enforces the configured project budget over all three classes without calling missing measurements zero', () => {
  expect(diskBudget({ workerTrees: 4, scratch: 3, sessionTemp: 2 }, 8)).toEqual({ bytes: 9, exceeded: true })
  expect(diskBudget({ workerTrees: 4, scratch: null, sessionTemp: 2 }, 8)).toEqual({ bytes: null, exceeded: false })
})
