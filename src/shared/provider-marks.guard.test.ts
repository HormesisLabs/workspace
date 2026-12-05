import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { FEATURES } from './feature-flags'

/**
 * Official artwork remains byte-identical to the brand kits. Public builds require both written permissions
 * in docs/legal/PROVIDER-MARKS.md. Founder builds opt in at the founder's request (5 Oct 2026), identified by
 * founderTools, which founder-build.mjs enables alongside officialProviderMarks and restores afterward.
 * The public renderer's byte exclusion is still enforced by scripts/public-release.mjs assertNoProviderMarks.
 * 359 (founder, 5 Dec 2026): the files stay on the founder line only; the public source has no ASSETS folder at all
 * (scripts/make-public-snapshot.mjs leaves it out), and every provider draws its own glyph there.
 */

const RECORD = resolve('docs/legal/PROVIDER-MARKS.md')
const ASSETS = resolve('src/renderer/assets/provider-marks')
/** The brand-kit files, byte for byte (sources in the record). */
const OFFICIAL_SHA256: Record<string, string> = {
  'antigravity-app.svg': 'b812b4fd4656a736dbd1402d1b9448acd57b46833135311e57c8a0ed3f67f683',
  'claude-spark-clay.svg': '6d53db4be375e899c937c26cf16684a80d6e869b1928d72b37748bef2560e219',
  'openai-blossom-black.svg': '7be72f1fea831d3ba81a545cee79b7e0ae69449d5d7837c9571ccbfb4aa1e00b',
  'openai-blossom-white.svg': 'b94ea61d860fae6f82f43571f36f17111fcf5d348e8e9cc22ae4b441c7560011',
}

/** The permission lines of the record: owner → what it names ("none" until a written permission is on file). */
function permissionLines(record: string): Record<string, string> {
  const lines: Record<string, string> = {}
  for (const m of record.matchAll(/^- (Anthropic|OpenAI|Google) written permission:\s*(.*)$/gm)) lines[m[1]] = m[2].trim()
  return lines
}
const permitted = (value: string | undefined) => !!value && !/^none\b/i.test(value)

describe('official provider marks (280)', () => {
  it('the record names both owners\' permission lines', () => {
    expect(Object.keys(permissionLines(readFileSync(RECORD, 'utf8'))).sort()).toEqual(['Anthropic', 'Google', 'OpenAI'])
  })

  it('public builds require both permissions; founder builds may opt in', () => {
    const lines = permissionLines(readFileSync(RECORD, 'utf8'))
    if (FEATURES.officialProviderMarks && !FEATURES.founderTools) for (const owner of ['Anthropic', 'Google', 'OpenAI'])
      expect(permitted(lines[owner]), `FEATURES.officialProviderMarks is on, but docs/legal/PROVIDER-MARKS.md has no written permission from ${owner}`).toBe(true)
  })

  it('reads a permission line as permission only when it names one', () => {
    expect(permitted('none')).toBe(false)
    expect(permitted('None (asked 2 Oct)')).toBe(false)
    expect(permitted('')).toBe(false)
    expect(permitted(undefined)).toBe(false)
    expect(permitted('2026-10-09, email from marketing@anthropic.com, ref 1234')).toBe(true)
  })

  it('holds exactly the brand-kit files, unaltered (or, in the public source, no folder at all)', () => {
    if (!existsSync(ASSETS)) return
    expect(readdirSync(ASSETS).sort()).toEqual(Object.keys(OFFICIAL_SHA256).sort())
    for (const [file, sha] of Object.entries(OFFICIAL_SHA256))
      expect(createHash('sha256').update(readFileSync(join(ASSETS, file))).digest('hex'), `${file} differs from the owner's file`).toBe(sha)
  })
})
