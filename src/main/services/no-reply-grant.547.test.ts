import { expect, it } from 'vitest'
import { noReplyGrant, noReplyGranted } from './no-reply-grant'

it('547 N1: only main\'s per-run grant counts; a caller\'s flag alone never does', () => {
  expect(noReplyGranted(noReplyGrant())).toBe(true)
  for (const header of [undefined, '', 'true', 'x'.repeat(36)]) expect(noReplyGranted(header)).toBe(false)
})
