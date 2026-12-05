import { expect, it } from 'vitest'
import { chooseWorkRoot, SSD_ROOT } from './core'
const good = { mounted: true, writable: true, freeBytes: 30e9, safe: true }
it('495 SSD selection changes only the destination root', () => {
  expect(chooseWorkRoot('ssd', '/ud/worker-trees', good)).toEqual({ root: SSD_ROOT })
})
it.each([
  { mounted: false }, { writable: false }, { safe: false }, { freeBytes: null }, { freeBytes: 1e9 },
])('495 unusable SSD falls back explicitly %j', (bad) => {
  expect(chooseWorkRoot('ssd', '/ud/worker-trees', { ...good, ...bad })).toMatchObject({ root: '/ud/worker-trees', warning: expect.any(String) })
})
it('495 internal remains default even with an unavailable SSD', () => {
  expect(chooseWorkRoot('internal', '/ud/worker-trees', { ...good, mounted: false })).toEqual({ root: '/ud/worker-trees' })
})
