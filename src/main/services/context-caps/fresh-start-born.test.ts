import { describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { trackTempDir } from '../../test-support/temp-dirs'
import { transcriptBornSince } from './fresh-start-born'

// 725 r8: only a conversation born after the attempt may be taken for its successor.
describe('725 a provably fresh conversation', () => {
  const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'fresh-born-')))
  const since = Date.now() - 60_000
  const file = (name: string, lines: unknown[]) => { const p = join(dir, name); writeFileSync(p, lines.map((l) => JSON.stringify(l)).join('\n')); return p }
  const at = (offset: number) => ({ timestamp: new Date(since + offset).toISOString() })

  it('every stamped line after the dispatch, in a file created after it: fresh', () => {
    expect(transcriptBornSince(file('a.jsonl', [{ type: 'summary' }, at(500), at(900)]), since)).toBe(true)
  })
  it('a turn from before it (a resumed or forked thread), no stamp yet, archived or missing: not proven', () => {
    expect(transcriptBornSince(file('b.jsonl', [at(-3_600_000), at(500)]), since)).toBe(false)
    expect(transcriptBornSince(file('c.jsonl', [{ type: 'summary' }]), since)).toBe(false)
    expect(transcriptBornSince(file('d.jsonl.gz', [at(500)]), since)).toBe(false)
    expect(transcriptBornSince(join(dir, 'none.jsonl'), since)).toBe(false)
  })
  it('a file created before the dispatch is not fresh whatever it says', () => {
    expect(transcriptBornSince(file('e.jsonl', [at(500_000)]), Date.now() + 60_000)).toBe(false)
  })
})
