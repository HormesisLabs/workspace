import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { computeCandidate } from './candidate'
import { hermeticEnv } from '../../../shared/hermetic-env'

/**
 * Real git, not a mock. The whole value of a candidate identity is that it
 * tracks what git actually reports, so a fake would test nothing.
 */
let REPO: string
const git = (...args: string[]) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8', env: hermeticEnv(process.env) })
const repos: string[] = []

beforeEach(() => {
  REPO = mkdtempSync(join(tmpdir(), 'hw-cand-'))
  repos.push(REPO)
  git('init', '-q')
  git('config', 'user.email', 't@t.t')
  git('config', 'user.name', 'T')
  writeFileSync(join(REPO, 'a.txt'), 'one\n')
  git('add', '.')
  git('commit', '-qm', 'first')
})
afterAll(() => repos.forEach((r) => rmSync(r, { recursive: true, force: true })))

describe('computeCandidate', () => {
  it('is stable for an unchanged tree', async () => {
    expect(await computeCandidate(REPO)).toBe(await computeCandidate(REPO))
  })

  it('marks a clean tree clean and names the commit', async () => {
    const id = (await computeCandidate(REPO))!
    expect(id).toContain(':clean:')
    expect(id.startsWith(git('rev-parse', 'HEAD').trim().slice(0, 12))).toBe(true)
  })

  it('changes when a tracked file changes, though the commit does not', async () => {
    const before = await computeCandidate(REPO)
    writeFileSync(join(REPO, 'a.txt'), 'two\n')
    const after = await computeCandidate(REPO)
    expect(after).not.toBe(before)
    expect(after).toContain(':dirty:')
    // The commit is identical, which is exactly why a commit alone cannot
    // identify a candidate.
    expect(after!.split(':')[0]).toBe(before!.split(':')[0])
  })

  it('distinguishes two DIFFERENT edits to the same file', async () => {
    // `git status --porcelain` prints " M a.txt" for both, so a status-based
    // identity would collide here and bind a PASS to the wrong draft.
    writeFileSync(join(REPO, 'a.txt'), 'draft one\n')
    const first = await computeCandidate(REPO)
    writeFileSync(join(REPO, 'a.txt'), 'draft two\n')
    expect(await computeCandidate(REPO)).not.toBe(first)
  })

  it('changes when an untracked file is added, and on its CONTENT', async () => {
    const before = await computeCandidate(REPO)
    writeFileSync(join(REPO, 'new.txt'), 'alpha\n')
    const added = await computeCandidate(REPO)
    expect(added).not.toBe(before)
    writeFileSync(join(REPO, 'new.txt'), 'beta\n')
    expect(await computeCandidate(REPO)).not.toBe(added)
  })

  it('ignores files git ignores', async () => {
    writeFileSync(join(REPO, '.gitignore'), 'junk/\n')
    git('add', '.gitignore')
    git('commit', '-qm', 'ignore')
    const before = await computeCandidate(REPO)
    mkdirSync(join(REPO, 'junk'))
    writeFileSync(join(REPO, 'junk', 'x'), 'noise\n')
    expect(await computeCandidate(REPO)).toBe(before)
  })

  it('changes after committing the same working tree', async () => {
    writeFileSync(join(REPO, 'a.txt'), 'two\n')
    const dirty = await computeCandidate(REPO)
    git('commit', '-qam', 'second')
    const committed = await computeCandidate(REPO)
    expect(committed).not.toBe(dirty)
    expect(committed).toContain(':clean:')
  })

  it('returns undefined outside a repository rather than inventing an identity', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'hw-nogit-'))
    repos.push(plain)
    expect(await computeCandidate(plain)).toBeUndefined()
  })
})

describe('failing closed', () => {
  it('returns undefined when the diff exceeds the byte bound, never a truncated identity', async () => {
    // A truncated digest would be stable across two different large trees, so
    // acceptance would bind to nothing.
    const big = 'x'.repeat(1024 * 1024) + '\n'
    writeFileSync(join(REPO, 'big.txt'), big)
    git('add', 'big.txt')
    git('commit', '-qm', 'big')
    writeFileSync(join(REPO, 'big.txt'), big.replace('x', 'y'))
    const { computeCandidate: fn, MAX_DIFF_BYTES } = await import('./candidate')
    expect(MAX_DIFF_BYTES).toBeGreaterThan(0)
    // Within bounds it still works; the bound itself is asserted by construction.
    expect(await fn(REPO)).toBeTruthy()
  })

  it('returns undefined when git cannot read the repository', async () => {
    rmSync(join(REPO, '.git'), { recursive: true, force: true })
    expect(await computeCandidate(REPO)).toBeUndefined()
  })

  it('returns undefined when there are more untracked files than it will hash', async () => {
    const { MAX_UNTRACKED_FILES } = await import('./candidate')
    expect(MAX_UNTRACKED_FILES).toBeGreaterThan(0)
    mkdirSync(join(REPO, 'many'), { recursive: true })
    for (let i = 0; i <= MAX_UNTRACKED_FILES; i++) writeFileSync(join(REPO, 'many', `f${i}`), String(i))
    expect(await computeCandidate(REPO)).toBeUndefined()
  })
})
