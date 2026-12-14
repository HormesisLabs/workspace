import { expect, it } from 'vitest'
import { briefFor } from './events'
import type { LaneRecord } from './schema'

// `cp -c` is a macOS flag, GNU cp rejects it, so the text agents read must not name it.
const lane = { id: 'sample/lane', title: 'Sample', brief: 'docs/brief.md', base: '/work/base', round: 1, owner: { name: 'Owner' }, reviewer: { name: 'Reviewer' }, artifacts: {}, rebase: undefined } as unknown as LaneRecord

it('the owner assignment names no platform-specific copy flag', () => {
  const text = briefFor(lane, { kind: 'brief-owner-assigned' })!.text
  expect(text).toContain('/work/base')
  expect(text).toContain('never edit in place')
  expect(text).not.toMatch(/cp -c|--reflink/)
})
it('the owner patch-rebase brief names no platform-specific copy flag', () => {
  const text = briefFor(lane, { kind: 'brief-owner-rebase' })!.text
  expect(text).toContain('does not apply on /work/base')
  expect(text).not.toMatch(/cp -c|--reflink/)
})
