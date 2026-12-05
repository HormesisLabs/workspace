import { expect, it } from 'vitest'

it('ordinary tests and guards retain the Node runtime', () => {
  expect(process.versions.electron).toBeUndefined()
  expect(process.release.name).toBe('node')
})
