import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { chmodSync, lstatSync, lutimesSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join, relative } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { ARCHIVE_BUNDLE_DIR, archiveCopy, listingMatches } from './archive'

/** The archive's manifest (`.hw-archive-git/manifest.json`), spelled out here so the test reads the format, not the code. */
interface ArchiveManifest {
  version: 1
  held: { path: string; mode: string; blob: string; repo: string }[]
  bundles: { file: string; repo: string }[]
}

/**
 * 328 (code audit 325, FINDINGS-budget P1 4 + P1 5): the scratch cleanup never deletes anything it cannot fully restore.
 * Every test here deletes nothing itself; it archives a real copy, then RESTORES it from the archive alone (plus the project
 * repo, after `git gc --prune=now`) and compares the restored tree with the copy, path, bytes and mode.
 */

const env = hermeticEnv(process.env)
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=T', '-c', 'init.defaultBranch=main', ...args], { cwd, stdio: 'pipe', env }).toString()
const ageAll = (dir: string): void => {
  const t = (Date.now() - 2 * 86_400_000) / 1000
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) ageAll(p)
    lutimesSync(p, t, t)
  }
  lutimesSync(dir, t, t)
}

/** What a human would do with an archive: untar it, then write every manifest `held` entry back from the project repo. */
function restore(tgz: string, into: string): ArchiveManifest | null {
  mkdirSync(into, { recursive: true })
  execFileSync('tar', ['-xzf', tgz, '-C', into], { env })
  const mf = join(into, ARCHIVE_BUNDLE_DIR, 'manifest.json')
  let manifest: ArchiveManifest | null = null
  try { manifest = JSON.parse(readFileSync(mf, 'utf8')) as ArchiveManifest } catch { return null }
  for (const h of manifest.held) {
    const out = join(into, h.path)
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, execFileSync('git', ['-C', h.repo, 'cat-file', 'blob', h.blob], { env }))
    chmodSync(out, parseInt(h.mode, 8))
  }
  return manifest
}

/** Every file/link the archive promises to keep (not node_modules, .git, dist, *.dmg): path → bytes + mode (links: target). */
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      const rel = relative(dir, p).normalize('NFD') // v268: bsdtar restores an NFC name decomposed (the same file on APFS)
      if (e.isDirectory()) { if (!['node_modules', '.git', 'dist', ARCHIVE_BUNDLE_DIR].includes(e.name)) walk(p); continue }
      if (e.name.endsWith('.dmg')) continue
      if (e.isSymbolicLink()) { out.set(rel, `link:${readlinkSync(p)}`); continue }
      out.set(rel, `${(lstatSync(p).mode & 0o777).toString(8)}:${readFileSync(p).toString('base64')}`)
    }
  }
  walk(dir)
  return out
}

describe.skipIf(process.platform === 'win32')('328 archiveCopy restores everything it lets go (real disk)', () => {
  let root: string
  let repo: string
  let copy: string
  let archiveRoot: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'hw328-'))
    repo = join(root, 'repo')
    copy = join(root, 'hw-328-fixture')
    archiveRoot = join(root, 'archive')
    mkdirSync(join(repo, 'src'), { recursive: true })
    writeFileSync(join(repo, 'src', 'same.ts'), 'export const same = 1\n')
    writeFileSync(join(repo, 'src', 'tool.sh'), 'echo tool\n')
    git(repo, 'init', '-q'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base')
    mkdirSync(join(copy, 'src'), { recursive: true })
    writeFileSync(join(copy, 'src', 'same.ts'), 'export const same = 1\n')
    mkdirSync(join(copy, 'node_modules', 'x'), { recursive: true }); writeFileSync(join(copy, 'node_modules', 'x', 'index.js'), '1\n')
    symlinkSync('/private/tmp/somewhere-else', join(copy, 'link-out'))
  })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  const archiveAndRestore = async (prune = true) => {
    ageAll(copy)
    const before = snapshot(copy)
    const r = await archiveCopy({ path: copy, untouchedForMs: 2 * 3_600_000, archiveRoot, repos: [repo] })
    if (!r.ok || !r.archive) throw new Error(`no archive: ${JSON.stringify(r)}`)
    // The project repo forgets everything no ref reaches (what `git gc` does on its own two weeks later).
    if (prune) { git(repo, 'reflog', 'expire', '--expire=now', '--all'); git(repo, 'gc', '-q', '--prune=now') }
    const out = join(root, 'restored')
    const manifest = restore(r.archive, out)
    return { before, after: snapshot(out), manifest, out }
  }

  // P1 4, first half: the content is a project blob, the PATH is the copy's own.
  it('a renamed file whose bytes git already holds comes back at its new path', async () => {
    rmSync(join(copy, 'src', 'same.ts'))
    mkdirSync(join(copy, 'lib'), { recursive: true })
    writeFileSync(join(copy, 'lib', 'moved.ts'), 'export const same = 1\n')
    const { before, after } = await archiveAndRestore()
    expect(after.get('lib/moved.ts')).toBe(before.get('lib/moved.ts'))
    expect(after).toEqual(before)
  })

  // P1 4, second half: `git add` then `git reset` leaves a blob nothing references; gc deletes it.
  it('a file matching only an unreachable project blob is archived itself, so a later gc cannot take its only copy', async () => {
    writeFileSync(join(repo, 'scratch.txt'), 'the only copy of this idea\n')
    git(repo, 'add', 'scratch.txt'); git(repo, 'reset', '-q')
    rmSync(join(repo, 'scratch.txt'))
    writeFileSync(join(copy, 'IDEA.txt'), 'the only copy of this idea\n')
    const { before, after } = await archiveAndRestore()
    expect(after.get('IDEA.txt')).toBe(before.get('IDEA.txt'))
    expect(after).toEqual(before)
  })

  it('the exec bit of a file git holds as non-executable is kept', async () => {
    writeFileSync(join(copy, 'src', 'tool.sh'), 'echo tool\n'); chmodSync(join(copy, 'src', 'tool.sh'), 0o755)
    const { before, after } = await archiveAndRestore()
    expect(after.get('src/tool.sh')).toBe(before.get('src/tool.sh'))
    expect(after).toEqual(before)
  })

  it('bytes are matched raw: a CRLF file the copy\'s own .gitattributes would normalise to a held LF blob is archived', async () => {
    writeFileSync(join(repo, 'lf.txt'), 'line\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'lf')
    git(copy, 'init', '-q')
    writeFileSync(join(copy, '.gitattributes'), '*.txt text eol=crlf\n')
    writeFileSync(join(copy, 'crlf.txt'), 'line\r\n')
    const { before, after } = await archiveAndRestore()
    expect(after.get('crlf.txt')).toBe(before.get('crlf.txt'))
    expect(after).toEqual(before)
  })

  it('a copy git fully holds at the same paths still round-trips (nothing archived needlessly beyond the manifest)', async () => {
    const { before, after, manifest } = await archiveAndRestore()
    expect(after).toEqual(before)
    expect(manifest?.held.map((h) => h.path)).toEqual(['src/same.ts'])
  })

  // r2 F1 (VERDICT-268): `hash-object --stdin-paths` drops a trailing CR, so `same.ts\r` was hashed as the held `same.ts`,
  // left out of the tgz and restored with the neighbour's bytes (a CRLF script's `> out.txt` makes such names).
  it('a file whose name ends in CR, next to a held file without it, comes back with its own bytes', async () => {
    writeFileSync(join(copy, 'src', 'same.ts\r'), 'THE ONLY COPY of this output\n')
    const { before, after } = await archiveAndRestore()
    expect(after.get('src/same.ts\r')).toBe(before.get('src/same.ts\r'))
    expect(after).toEqual(before)
  })

  // r2 F2: bsdtar stores a precomposed (NFC) name decomposed; an exact name check refused every such copy (kept forever).
  it('a precomposed (NFC) non-ASCII file name archives and round-trips', async () => {
    writeFileSync(join(copy, 'n\u00e9.txt'), 'a note with an accented name\n')
    const { before, after } = await archiveAndRestore()
    expect(after.get('n\u00e9.txt'.normalize('NFD'))).toBe(before.get('n\u00e9.txt'.normalize('NFD')))
    expect(after).toEqual(before)
  })

  // r2 F3: APFS folds ς/σ and NFC/NFD é, which toLowerCase() does not: two bundle names were one file, one history lost.
  for (const [a, b] of [['y/\u03c2', 'y__\u03c3'], ['x/\u00e9', 'x__e\u0301']] as const) {
    it(`nested repos ${JSON.stringify([a, b])} that APFS folds into one bundle name each keep their own history`, async () => {
      for (const rel of [a, b]) {
        const dir = join(copy, rel)
        mkdirSync(dir, { recursive: true }); git(dir, 'init', '-q')
        writeFileSync(join(dir, 'f.txt'), `only in ${rel}\n`); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', `history of ${rel}`)
      }
      const { out } = await archiveAndRestore(false)
      const histories = readdirSync(join(out, ARCHIVE_BUNDLE_DIR)).filter((f) => f.endsWith('.bundle')).map((f, i) => {
        const into = join(root, `fold-${i}`)
        git(root, 'clone', '-q', join(out, ARCHIVE_BUNDLE_DIR, f), into)
        return git(into, 'log', '--format=%s').trim().normalize('NFD')
      })
      expect(histories.sort()).toEqual([a, b].map((r) => `history of ${r}`.normalize('NFD')).sort())
    })
  }

  // P1 4, same flaw in the bundle step: a copy's ref whose commit the project repo has only as a dangling object.
  it('a copy branch whose commit the project repo holds only unreachably is bundled, so gc cannot take that history', async () => {
    git(repo, 'checkout', '-qb', 'tmp')
    writeFileSync(join(repo, 'idea.ts'), 'export const idea = 1\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'the idea')
    rmSync(copy, { recursive: true, force: true })
    git(root, 'clone', '-q', '-b', 'tmp', repo, copy)
    git(repo, 'checkout', '-q', 'main'); git(repo, 'branch', '-qD', 'tmp')
    const { manifest, out } = await archiveAndRestore()
    expect(manifest?.bundles).toEqual([{ file: '_root.bundle', repo: '.' }])
    git(root, 'clone', '-q', '-b', 'tmp', join(out, ARCHIVE_BUNDLE_DIR, '_root.bundle'), join(root, 'back'))
    expect(readFileSync(join(root, 'back', 'idea.ts'), 'utf8')).toBe('export const idea = 1\n')
  })

  // P1 5: `c/d` and `c__d` both used to become `c__d.bundle` (the second overwrote the first); `a/B` and `a__b` differ
  // only in case, which this disk (and an untar onto it) folds into one file.
  it('nested repos whose names flatten to the same bundle each keep their own history', async () => {
    const rels = ['a/B', 'a__b', 'c/d', 'c__d']
    for (const rel of rels) {
      const dir = join(copy, rel)
      mkdirSync(dir, { recursive: true }); git(dir, 'init', '-q')
      writeFileSync(join(dir, 'f.txt'), `only in ${rel}\n`); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', `history of ${rel}`)
    }
    const { manifest, out } = await archiveAndRestore(false)
    // Whatever the names: every history is in some bundle of the archive.
    const histories = readdirSync(join(out, ARCHIVE_BUNDLE_DIR)).filter((f) => f.endsWith('.bundle')).map((f, i) => {
      const into = join(root, `clone-${i}`)
      git(root, 'clone', '-q', join(out, ARCHIVE_BUNDLE_DIR, f), into)
      return git(into, 'log', '--format=%s').trim()
    })
    expect(histories.sort()).toEqual(rels.map((r) => `history of ${r}`).sort())
    // …and the manifest says which bundle is which repo.
    const bundles = manifest?.bundles ?? []
    expect(bundles.map((b) => b.repo).sort()).toEqual([...rels].sort())
    bundles.forEach((b, i) => {
      const into = join(root, `by-manifest-${i}`)
      git(root, 'clone', '-q', join(out, ARCHIVE_BUNDLE_DIR, b.file), into)
      expect(git(into, 'log', '--format=%s')).toBe(`history of ${b.repo}\n`)
    })
  })
})

describe('328 listingMatches \u2014 identities, not a count', () => {
  it('passes the exact set, decoding tar\'s escapes (backslash, tab, newline, octal UTF-8)', () => {
    const names = ['./a.txt', './b\\s\tt\nn', './n\u00e9.txt', '.hw-archive-git/manifest.json']
    const listing = './a.txt\n./b\\\\s\\tt\\nn\n./n\\303\\251.txt\n.hw-archive-git/\n.hw-archive-git/manifest.json\n'
    expect(listingMatches(names, listing)).toBe(true)
  })
  it('fails two copies of one bundle where two different bundles were expected (the old count passed it)', () => {
    expect(listingMatches(['.hw-archive-git/c__d.bundle', '.hw-archive-git/c__d.bundle'], '.hw-archive-git/c__d.bundle\n.hw-archive-git/c__d.bundle\n')).toBe(false)
  })
  it('matches an NFC name against the decomposed name bsdtar lists (r2 F2)', () => {
    expect(listingMatches(['./n\u00e9.txt'], './ne\\314\\201.txt\n')).toBe(true)
  })
  it('fails a missing entry hidden by an extra one', () => {
    expect(listingMatches(['./a', './b'], './a\n./c\n')).toBe(false)
  })
})
