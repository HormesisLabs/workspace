import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { FEATURES } from './feature-flags'

/**
 * Official artwork remains byte-identical to the brand kits. Public builds require both written permissions
 * in docs/legal/PROVIDER-MARKS.md. Founder builds opt in at the founder's request (5 Oct 2026), identified by
 * founderTools, which founder-build.mjs enables alongside officialProviderMarks and restores afterward.
 * The public renderer's byte exclusion is still enforced by scripts/public-release.mjs assertNoProviderMarks.
 */

const RECORD = resolve('docs/legal/PROVIDER-MARKS.md')
const ASSETS = resolve('src/renderer/assets/provider-marks')
/** The brand-kit files, byte for byte (sources in the record). */
const OFFICIAL_SHA256: Record<string, string> = {
  'antigravity-app.svg': 'a803ccbacb280bb743cbc2fff8a5158d2c675c243eeb50f69abc69c8dda448cf',
  'claude-spark-clay.svg': 'f5b0fbfe2fc64055429456b0df5337ab86c4116deec87f2e5ff0b9a23f6741c9',
  'openai-blossom-black.svg': 'ffe2c6878f9c477c5e08268d6721e6741d11993557f0cee90395c647ed9c034a',
  'openai-blossom-white.svg': 'b3b1c4e79bdaf66766a01389d4b93af27b12abaf6893558a20b8eae3f94780f6',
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

  it('ships exactly the brand-kit files, unaltered', () => {
    expect(readdirSync(ASSETS).sort()).toEqual(Object.keys(OFFICIAL_SHA256).sort())
    for (const [file, sha] of Object.entries(OFFICIAL_SHA256))
      expect(createHash('sha256').update(readFileSync(join(ASSETS, file))).digest('hex'), `${file} differs from the owner's file`).toBe(sha)
  })
})
