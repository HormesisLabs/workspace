import { expect, it } from 'vitest'
import { externalPathIssue } from './availability'
it('495 disconnected drive is distinct from missing project and comes back without identity changes', () => {
  const path = '/Volumes/OtherSSD/CaseSensitiveProject'
  expect(externalPathIssue(path, { mounted: () => false, exists: () => false })).toMatch(/Drive not connected/)
  expect(externalPathIssue(path, { mounted: () => true, exists: () => false })).toMatch(/Project folder unavailable/)
  expect(externalPathIssue(path, { mounted: () => true, exists: () => true })).toBeNull()
  expect(externalPathIssue('/Users/test/project', { mounted: () => false, exists: () => false })).toBeNull()
})
