import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { sealedTreeOf, sealTreeRecord, writeTreeRecord, type TreeRecord } from './sweep'

describe('sealedTreeOf (545): origin, not location', () => {
  let base: string, root: string, main: string
  const rec = (tree: string): TreeRecord => ({ tree, branch: 'hw/x', baseBranch: 'main', baseSha: 'a'.repeat(40), main, createdAt: 1, owned: [] })

  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'hw-545-sweep-')))
    root = join(base, 'worker-trees'); main = join(base, 'main')
    mkdirSync(join(root, 'p'), { recursive: true }); mkdirSync(main)
  })
  afterEach(() => { rmSync(base, { recursive: true, force: true }) })

  it('a sealed tree and what is below it', () => {
    const tree = join(root, 'p', 'lane'); mkdirSync(join(tree, 'src'), { recursive: true })
    sealTreeRecord(base, rec(tree))
    expect(sealedTreeOf(base, [root], tree)).toEqual({ folder: tree, source: main })
    expect(sealedTreeOf(base, [root], join(tree, 'src'))).toEqual({ folder: tree, source: main })
  })

  it('a plain mkdir, an unsealed record, another tree\'s record and the root itself prove nothing', () => {
    const plain = join(root, 'p', 'plain'); mkdirSync(plain)
    const unsealed = join(root, 'p', 'unsealed'); mkdirSync(unsealed)
    sealTreeRecord(base, rec(join(root, 'p', 'other')))
    writeTreeRecord(rec(unsealed))
    for (const cwd of [plain, unsealed, root, join(root, 'p'), base]) expect(sealedTreeOf(base, [root], cwd)).toBeNull()
  })

  it('a project folder that is a link leads nowhere', () => {
    const elsewhere = join(base, 'elsewhere'); mkdirSync(join(elsewhere, 'lane'), { recursive: true })
    symlinkSync(elsewhere, join(root, 'q'))
    sealTreeRecord(base, rec(join(root, 'q', 'lane')))
    expect(sealedTreeOf(base, [root], join(elsewhere, 'lane'))).toBeNull()
  })
})
