import { afterAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileCandidates } from './secret-files'

// Opus read, 587 r1 (the agent, tmp/reviews/587-r1/REVIEW-OPUS.md), kept as a permanent test in r2. The agent's proposed
// path reaches fileCandidates (host.ts SECRETS_FILE_CANDIDATES) on the MAIN thread when the human opens the card; r1
// turned its glob into a backtracking RegExp (9 stars against one 40-character name: 3.6 s).
const dir = mkdtempSync(join(tmpdir(), 'opus-587-'))
writeFileSync(join(dir, 'x'.repeat(40)), '')   // one ordinary file with a 40-character name
writeFileSync(join(dir, 'y'.repeat(255)), '')  // and one with the longest name the file system allows
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('opus 587 probe: a proposed path cannot stall the main process', () => {
  it('a 9-star proposal against one 40-character name answers within 250 ms', async () => {
    const proposal = join(dir, '*x'.repeat(9) + 'Z')   // 19 characters; the route allows 1,024
    const t = performance.now()
    expect(await fileCandidates(proposal)).toEqual([])
    const ms = performance.now() - t
    expect(ms).toBeLessThan(250)
  }, 60_000)

  it('r2: a 4-star proposal against a 255-character name answers within 250 ms', async () => {
    const proposal = join(dir, '*y'.repeat(4) + 'Z')   // r1 measured 1.4 s; 5 stars took over 30 s
    const t = performance.now()
    expect(await fileCandidates(proposal)).toEqual([])
    expect(performance.now() - t).toBeLessThan(250)
  }, 60_000)
})
