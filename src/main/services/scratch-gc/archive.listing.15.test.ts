import { afterEach, describe, expect, it } from 'vitest'
import { lutimesSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { archiveCopy, listingMatches } from './archive'

/**
 * #15: the listing check on Linux. The fixtures below are the real `LC_ALL=C tar -t` stdout for a tree made with
 * `touch x/é "x/a b" 'x/back\slash' x/plain $'x/nl\nname' $'x/tab\tname' $'x/cr\rname' x/e<U+0301>` (GNU tar 1.35 and
 * bsdtar 3.8.11 on Linux), one line per entry, in the order the tools printed them.
 */
const GNU_LISTING = [
  'x/',
  'x/tab\\tname',
  'x/nl\\nname',
  'x/\\303\\251',
  'x/cr\\rname',
  'x/plain',
  'x/back\\\\slash',
  'x/a b',
  'x/e\\314\\201',
  '',
].join('\n')
// bsdtar prints the same bytes on stdout (it also exits 1 with a "can't be converted" warning on stderr under LC_ALL=C).
const BSDTAR_LISTING = GNU_LISTING

const NFC = 'x/é'
const NFD = 'x/é'
const NAMES = ['x/tab\tname', 'x/nl\nname', NFC, 'x/cr\rname', 'x/plain', 'x/back\\slash', 'x/a b', NFD]

describe('15 listingMatches on Linux (platform injected, exact names)', () => {
  it.each([['GNU tar', GNU_LISTING], ['bsdtar', BSDTAR_LISTING]])('matches %s output with non-ASCII, space, backslash, tab, CR, and newline names', (_tool, listing) => {
    expect(listingMatches(NAMES, listing, 'linux')).toBe(true)
  })

  it('matches a precomposed and a decomposed sibling that are two different files on Linux', () => {
    // Both are expected, distinct on disk, and distinct in the listing: the NFD fold made them collide and refused a correct archive.
    expect(listingMatches([NFC, NFD], 'x/\\303\\251\nx/e\\314\\201\n', 'linux')).toBe(true)
  })

  it('refuses a precomposed name expected but a decomposed one listed (Linux does not fold, so that is a different file)', () => {
    expect(listingMatches([NFC], 'x/e\\314\\201\n', 'linux')).toBe(false)
    expect(listingMatches([NFD], 'x/\\303\\251\n', 'linux')).toBe(false)
  })

  it('refuses a listing with one sibling missing or one extra', () => {
    expect(listingMatches([NFC, NFD], 'x/\\303\\251\n', 'linux')).toBe(false)
    expect(listingMatches([NFC], 'x/\\303\\251\nx/e\\314\\201\n', 'linux')).toBe(false)
  })

  it('refuses a listing that shows one of two siblings twice', () => {
    expect(listingMatches([NFC, NFD], 'x/\\303\\251\nx/\\303\\251\n', 'linux')).toBe(false)
  })

  it('decodes a backslash, a newline, and digits after a backslash exactly', () => {
    expect(listingMatches(['a\\123', 'b\nc'], 'a\\\\123\nb\\nc\n', 'linux')).toBe(true)
    // `a\\123` is a, a backslash, 1, 2, 3 — not the octal escape \123 (the letter S).
    expect(listingMatches(['aS'], 'a\\\\123\n', 'linux')).toBe(false)
    expect(listingMatches(['a\\123'], 'a\\123\n', 'linux')).toBe(false)
  })

  it('refuses a name a newline would split into two entries', () => {
    expect(listingMatches(['a\nb'], 'a\nb\n', 'linux')).toBe(false)
  })

  it('still ignores directory entries and a leading ./ and still refuses duplicate expected names', () => {
    expect(listingMatches(['./x/plain'], 'x/\n./x/plain\n', 'linux')).toBe(true)
    expect(listingMatches(['x/plain', 'x/plain'], 'x/plain\nx/plain\n', 'linux')).toBe(false)
  })
})

describe('15 listingMatches keeps the folding on every other platform', () => {
  it.each(['darwin', 'win32', undefined] as const)('%s: a precomposed name matches the decomposed name bsdtar lists', (platform) => {
    expect(listingMatches([NFC], 'x/e\\314\\201\n', platform)).toBe(true)
  })
  it.each(['darwin', 'win32', undefined] as const)('%s: a precomposed and a decomposed sibling are still refused as one name', (platform) => {
    expect(listingMatches([NFC, NFD], 'x/\\303\\251\nx/e\\314\\201\n', platform)).toBe(false)
  })
})

describe.skipIf(process.platform === 'win32')('15 archiveCopy with the tar this machine has (real disk)', () => {
  let root = ''
  afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }) })
  const age = (dir: string): void => {
    const t = (Date.now() - 2 * 86_400_000) / 1000
    for (const e of readdirSync(dir, { withFileTypes: true })) { if (e.isDirectory()) age(join(dir, e.name)); else lutimesSync(join(dir, e.name), t, t) }
    lutimesSync(dir, t, t)
  }

  it('archives a tree whose names hold a space, a backslash, a tab, a newline, and a non-ASCII letter', async () => {
    root = mkdtempSync(join(tmpdir(), 'hw15-'))
    const copy = join(root, 'hw-15-fixture')
    mkdirSync(join(copy, 'x'), { recursive: true })
    for (const n of ['a b', 'back\\slash', 'tab\tname', 'nl\nname', 'caf\u00e9']) writeFileSync(join(copy, 'x', n), `${JSON.stringify(n)}\n`)
    age(copy)
    // No platform passed: whatever tar (GNU or bsd) and platform run this test, the listing must verify.
    const r = await archiveCopy({ path: copy, untouchedForMs: 2 * 3_600_000, archiveRoot: join(root, 'archive'), repos: [] })
    expect(r).toMatchObject({ ok: true })
    expect(r.ok && r.files).toBe(6)
  })
})
