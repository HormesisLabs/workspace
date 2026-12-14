import { describe, expect, it } from 'vitest'
import { chmod, mkdir, mkdtemp, rename, rm, stat, utimes, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { trackTempDir } from '../../test-support/temp-dirs'
import { beginArchive, changedSince } from './ops'

/**
 * #33: `changedSince` is `find <path> -newer <marker> -o -cnewer <marker>`, and both need a STRICTLY later time. On ext4 a marker
 * and a file written right after it usually carry the identical mtime and ctime, so the write was missed and the copy deleted
 * after archiving. The tick cannot be forced from a test, so every variant runs ROUNDS times back to back and EVERY round must
 * report a change: unfixed code misses a good share of them (60% of back-to-back pairs on the reporting machine), fixed code
 * misses none because the marker is stamped in the past.
 */
const ROUNDS = 25
const OLD = new Date(Date.now() - 48 * 3600_000)

async function fixture() {
  const root = trackTempDir(await mkdtemp(join(tmpdir(), 'hw33-tick-')))
  const copy = join(root, 'hw-copy')
  await mkdir(copy)
  await writeFile(join(copy, 'old.txt'), 'old')
  await utimes(join(copy, 'old.txt'), OLD, OLD)
  return { root, copy, ctx: { archiveRoot: join(root, 'archive') } as never }
}

type Action = (copy: string, root: string, round: number) => Promise<void>
const VARIANTS: Array<[string, Action]> = [
  ['a file created', (copy, _r, i) => writeFile(join(copy, `new-${i}.txt`), 'x')],
  ['a file changed in place (mtime updated)', (copy) => writeFile(join(copy, 'old.txt'), `changed`)],
  ['a file changed in place, mtime put back (ctime only)', async (copy) => {
    await writeFile(join(copy, 'old.txt'), 'changed again'); await utimes(join(copy, 'old.txt'), OLD, OLD)
  }],
  ['a chmod (ctime only)', (copy, _r, i) => chmod(join(copy, 'old.txt'), i % 2 ? 0o600 : 0o644)],
  ['a file renamed into the tree (ctime only)', async (copy, root, i) => {
    const outside = join(root, `outside-${i}.txt`)
    await writeFile(outside, 'x'); await utimes(outside, OLD, OLD)
    await rename(outside, join(copy, `moved-${i}.txt`))
  }],
]

describe('#33 a change in the same timestamp tick as the archive marker keeps the copy', () => {
  it.each(VARIANTS)('%s, right after beginArchive, is reported as changed in every round', async (_name, act) => {
    const { root, copy, ctx } = await fixture()
    try {
      const missed: number[] = []
      for (let i = 0; i < ROUNDS; i++) {
        const marker = await beginArchive(copy, ctx)
        await act(copy, root, i)
        if (!(await changedSince(copy, marker))) missed.push(i)
      }
      expect(missed).toEqual([])
    } finally { await rm(root, { recursive: true, force: true }) }
  })

  it('stamps the marker in the past, so a write in its own tick is strictly newer', async () => {
    const { root, copy, ctx } = await fixture()
    try {
      const marker = await beginArchive(copy, ctx)
      const m = await stat(marker)
      expect(Date.now() - m.mtimeMs).toBeGreaterThanOrEqual(1900)
    } finally { await rm(root, { recursive: true, force: true }) }
  })

  it('still answers false when nothing is newer than the marker (the check is not constant true)', async () => {
    const { root, copy, ctx } = await fixture()
    try {
      const marker = await beginArchive(copy, ctx)
      const ahead = new Date(Date.now() + 60_000)
      await utimes(marker, ahead, ahead)
      expect(await changedSince(copy, marker)).toBe(false)
    } finally { await rm(root, { recursive: true, force: true }) }
  })
})
