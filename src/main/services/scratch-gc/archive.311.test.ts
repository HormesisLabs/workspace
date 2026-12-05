import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { lutimesSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { archiveCopy } from './archive'

/**
 * 311: archive, then delete — on a real disk with real git and tar. A copy's file goes into the tarball exactly when its
 * content is not already a git object in a project repo (tmp/cleanup-0928/archive-and-delete-v2.sh, ported), the tarball's
 * listing is counted, and anything written inside within the quiet window refuses the whole archive.
 */

const env = hermeticEnv(process.env)
// No auto gc or maintenance after the test's own commits: on a CI runner it ran detached and wrote into .git/objects
// after ageAll, so the quiet check refused the copy ("written within the last 120 min (deep/er/.git/objects/pack)").
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=T', '-c', 'init.defaultBranch=main', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args], { cwd, stdio: 'pipe', env }).toString()
const listing = (tgz: string) => execFileSync('tar', ['-tzf', tgz], { env }).toString().split('\n').filter((l) => l && !l.endsWith('/')).sort()
/** Everything inside two days old (links too, without following them): the copy is quiet. */
const ageAll = (dir: string): void => {
  const t = (Date.now() - 2 * 86_400_000) / 1000
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) ageAll(p)
    lutimesSync(p, t, t)
  }
  lutimesSync(dir, t, t)
}

// Real find/git/tar (macOS + Linux); on Windows the archive fails closed and the copy is kept.
describe.skipIf(process.platform === 'win32')('311 archiveCopy (real disk)', () => {
let root: string
let repo: string
let copy: string
let archiveRoot: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hw311-'))
  repo = join(root, 'repo')
  copy = join(root, 'hw-311-fixture')
  archiveRoot = join(root, 'archive')
  mkdirSync(join(repo, 'src'), { recursive: true })
  writeFileSync(join(repo, 'src', 'same.ts'), 'export const same = 1\n')
  writeFileSync(join(repo, 'src', 'edited.ts'), 'export const v = 1\n')
  git(repo, 'init', '-q'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base')
  // The copy: one file identical to the repo, one edited, one new, a note, plus regenerable output and its own repo.
  mkdirSync(join(copy, 'src'), { recursive: true })
  writeFileSync(join(copy, 'src', 'same.ts'), 'export const same = 1\n')
  writeFileSync(join(copy, 'src', 'edited.ts'), 'export const v = 2 // the lane\'s fix\n')
  writeFileSync(join(copy, 'src', 'new.311.test.ts'), 'it("new", () => {})\n')
  writeFileSync(join(copy, 'NOTES.md'), 'only copy of these notes\n')
  mkdirSync(join(copy, 'node_modules', 'x'), { recursive: true }); writeFileSync(join(copy, 'node_modules', 'x', 'index.js'), 'module.exports = 1\n')
  mkdirSync(join(copy, 'dist'), { recursive: true }); writeFileSync(join(copy, 'dist', 'main.js'), 'built\n')
  writeFileSync(join(copy, 'build.dmg'), 'dmg\n')
  git(copy, 'init', '-q')
  symlinkSync('/private/tmp/somewhere-else', join(copy, 'link-out'))
  ageAll(copy)
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

describe('311 archiveCopy', () => {
  it('archives exactly what git does not hold (edited, new, notes, links) and leaves out what it does and what regenerates', async () => {
    const r = await archiveCopy({ path: copy, untouchedForMs: 2 * 3_600_000, archiveRoot, repos: [repo], now: Date.parse('2026-10-03T16:17:00Z') })
    expect(r).toMatchObject({ ok: true, files: 5, archive: expect.stringMatching(/hw-311-fixture-20261003-1617-[a-f0-9-]+\.tgz$/) })
    if (!r.ok || !r.archive) throw new Error('no archive')
    expect(listing(r.archive)).toEqual(['./NOTES.md', './link-out', './src/edited.ts', './src/new.311.test.ts', '.hw-archive-git/manifest.json'])
    // The content round-trips.
    const out = join(root, 'restored'); mkdirSync(out)
    execFileSync('tar', ['-xzf', r.archive, '-C', out], { env })
    expect(readFileSync(join(out, 'src', 'edited.ts'), 'utf8')).toBe('export const v = 2 // the lane\'s fix\n')
  })

  it('with no project repo to compare against, archives every file (never assumes git has it)', async () => {
    const r = await archiveCopy({ path: copy, untouchedForMs: 0, archiveRoot, repos: [join(root, 'not-a-repo')] })
    expect(r).toMatchObject({ ok: true, files: 6 })
  })

  // 328: still an archive — its manifest is the only record of which path held which blob.
  it('a copy git already holds entirely leaves an archive of just the manifest', async () => {
    rmSync(join(copy, 'src', 'edited.ts')); rmSync(join(copy, 'src', 'new.311.test.ts')); rmSync(join(copy, 'NOTES.md')); rmSync(join(copy, 'link-out'))
    ageAll(copy)
    const r = await archiveCopy({ path: copy, untouchedForMs: 2 * 3_600_000, archiveRoot, repos: [repo] })
    if (!r.ok || !r.archive) throw new Error(`no archive: ${JSON.stringify(r)}`)
    expect(listing(r.archive)).toEqual(['.hw-archive-git/manifest.json'])
  })

  it('an empty copy leaves no archive and may go', async () => {
    rmSync(copy, { recursive: true, force: true }); mkdirSync(copy); ageAll(copy)
    expect(await archiveCopy({ path: copy, untouchedForMs: 2 * 3_600_000, archiveRoot, repos: [repo] })).toEqual({ ok: true, archive: null, files: 0, bytes: 0 })
  })

  it('refuses when anything inside was written within the quiet window (re-proved on the disk, not from the scan)', async () => {
    writeFileSync(join(copy, 'src', 'edited.ts'), 'export const v = 3\n')
    const r = await archiveCopy({ path: copy, untouchedForMs: 2 * 3_600_000, archiveRoot, repos: [repo] })
    expect(r).toMatchObject({ ok: false, why: expect.stringMatching(/^written within the last 120 min/) })
  })

  it('refuses a release tree and anything that is not an hw copy', async () => {
    expect(await archiveCopy({ path: join(root, 'hw-264-release'), untouchedForMs: 0, archiveRoot, repos: [repo] })).toMatchObject({ ok: false, why: expect.stringMatching(/release tree/) })
    expect(await archiveCopy({ path: repo, untouchedForMs: 0, archiveRoot, repos: [repo] })).toMatchObject({ ok: false, why: expect.stringMatching(/not a worker copy/) })
  })
})

  // ── 311-r2 (PM ruling): the archive gaps, closed cheaply ──
  it('a copy whose own repo has commits the project repo lacks gets a git bundle of those refs in the tgz (nested repos too)', async () => {
    writeFileSync(join(copy, 'src', 'edited.ts'), 'export const v = 2 // committed in the copy\n')
    git(copy, 'add', '-A'); git(copy, 'commit', '-qm', 'the lane commit')
    mkdirSync(join(copy, 'deep', 'er'), { recursive: true }); git(join(copy, 'deep', 'er'), 'init', '-q')
    writeFileSync(join(copy, 'deep', 'er', 'x.txt'), 'nested\n'); git(join(copy, 'deep', 'er'), 'add', '-A'); git(join(copy, 'deep', 'er'), 'commit', '-qm', 'nested only')
    ageAll(copy)
    const r = await archiveCopy({ path: copy, untouchedForMs: 2 * 3_600_000, archiveRoot, repos: [repo] })
    if (!r.ok || !r.archive) throw new Error(`no archive: ${JSON.stringify(r)}`)
    const names = listing(r.archive)
    expect(names).toEqual(expect.arrayContaining(['.hw-archive-git/_root.bundle', '.hw-archive-git/deep__er.bundle']))
    const out = join(root, 'restored'); mkdirSync(out)
    execFileSync('tar', ['-xzf', r.archive, '-C', out], { env })
    expect(git(out, 'bundle', 'list-heads', join(out, '.hw-archive-git', '_root.bundle'))).toMatch(/refs\/heads\/main/)
    // The history comes back: clone the bundle and read the committed file.
    git(out, 'clone', '-q', join(out, '.hw-archive-git', '_root.bundle'), join(out, 'from-bundle'))
    expect(readFileSync(join(out, 'from-bundle', 'src', 'edited.ts'), 'utf8')).toBe('export const v = 2 // committed in the copy\n')
  })

  it('no bundle when every ref of the copy repo is already in the project repo', async () => {
    rmSync(join(copy, '.git'), { recursive: true, force: true })
    git(root, 'clone', '-q', repo, join(root, 'hw-clone-only'))
    ageAll(join(root, 'hw-clone-only'))
    const r = await archiveCopy({ path: join(root, 'hw-clone-only'), untouchedForMs: 2 * 3_600_000, archiveRoot, repos: [repo] })
    if (!r.ok || !r.archive) throw new Error(`no archive: ${JSON.stringify(r)}`)
    expect(listing(r.archive)).toEqual(['.hw-archive-git/manifest.json'])
  })

  it('takes back text under out/ and REPORT / VERDICT / DELIVERY markdown anywhere — never binaries, asar or node_modules', async () => {
    mkdirSync(join(copy, 'out', 'run'), { recursive: true })
    writeFileSync(join(copy, 'out', 'REPORT.md'), '# the only report\n')
    writeFileSync(join(copy, 'out', 'run', 'log.txt'), 'a log\n')
    writeFileSync(join(copy, 'out', 'run', 'shot.bin'), Buffer.from([0x89, 0x50, 0x00, 0x01]))
    writeFileSync(join(copy, 'out', 'app.asar'), 'asar\n')
    writeFileSync(join(copy, 'dist', 'VERDICT-311.md'), 'verdict\n')
    writeFileSync(join(copy, 'node_modules', 'x', 'DELIVERY.md'), 'a package readme\n')
    ageAll(copy)
    const r = await archiveCopy({ path: copy, untouchedForMs: 2 * 3_600_000, archiveRoot, repos: [repo] })
    if (!r.ok || !r.archive) throw new Error('no archive')
    expect(listing(r.archive)).toEqual(['./NOTES.md', './dist/VERDICT-311.md', './link-out', './out/REPORT.md', './out/run/log.txt', './src/edited.ts', './src/new.311.test.ts', '.hw-archive-git/manifest.json'])
  })

})
