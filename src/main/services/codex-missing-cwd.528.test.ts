import { afterAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'

vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }))
import { findCodexSessionsForCwd } from './codex-discovery'

/** 528 (FINDINGS P2, codex-discovery.ts:308): with its drive unplugged, a Codex pane's folder is missing. The plain
 *  lookup matches the saved path as written (no throw); the RECEIPT lookup, a negative proof that a brief was not
 *  taken, refuses to prove anything from a folder it cannot read, and its only caller turns that into "unverifiable",
 *  which forbids a retry. A lexical fallback there would turn it into a certain "brief not taken" and allow re-typing
 *  the brief: kept as it is, on purpose. */
const BASE = mkdtempSync(join(tmpdir(), 'hw-528-codex-'))
afterAll(() => rmSync(BASE, { recursive: true, force: true }))
const gone = `/Volumes/HW-528-not-mounted-${process.pid}/BirdBite`

describe('528: a Codex lookup for a folder on an unplugged drive', () => {
  it('plain: no session, no throw', async () => {
    await expect(findCodexSessionsForCwd({ cwd: gone, sinceMs: 0, baseDir: BASE })).resolves.toEqual([])
  })
  it('receipt: refuses (unverifiable), and the receipt caller turns that into an unverifiable result, never "not taken"', async () => {
    await expect(findCodexSessionsForCwd({ cwd: gone, sinceMs: 0, baseDir: BASE, forReceipt: true })).rejects.toThrow()
    const receipt = readFileSync(resolve('src/main/services/codex-launch-receipt.ts'), 'utf8')
    expect(receipt).toMatch(/catch \{ return unconfirmed\('the rollout search could not verify acceptance', true\) \}/)
  })
})
