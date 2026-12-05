import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { expect, it } from 'vitest'
import { claimFirstUpdateCheck } from './update-counting'

it('claims once across independent callers without storing an identifier', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw-560-claim-'))
  try {
    expect(claimFirstUpdateCheck(dir)).toBe(true)
    expect(claimFirstUpdateCheck(dir)).toBe(false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
it('treats an existing updater installation as returning', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw-560-returning-'))
  try {
    writeFileSync(join(dir, '.updaterId'), 'not read or transmitted')
    expect(claimFirstUpdateCheck(dir)).toBe(false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
it('fails closed if the marker cannot be persisted', () => {
  expect(claimFirstUpdateCheck('/nonexistent/hw-560-marker')).toBe(false)
})
