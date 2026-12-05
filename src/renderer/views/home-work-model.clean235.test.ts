/** 235: cleanWorkText is memoized (the map's top self-time at the founder's size). The cache must be invisible: the same
 *  answer for the same (value, limit), a separate answer per limit, and still right after it fills and clears. */
import { describe, expect, it } from 'vitest'
import { cleanWorkText, cleanWorkTextCacheSize } from './home-work-model'

describe('235: cleanWorkText memo', () => {
  const long = 'Fix the **arrange** drift in [home-layout-engine](x.ts) — see /Users/me/secret/path and `code` then more words to pass the limit of the card line'
  it('answers the same for a repeated call, and per limit', () => {
    const a = cleanWorkText(long), b = cleanWorkText(long)
    expect(b).toBe(a)
    expect(a).not.toContain('/Users/')
    expect(a).not.toContain('**')
    expect(cleanWorkText(long, 30)).not.toBe(a)
    expect(cleanWorkText(long, 30).length).toBeLessThanOrEqual(30)
    expect(cleanWorkText(undefined)).toBe('')
  })
  it('stays right after the cache fills and clears', () => {
    const first = cleanWorkText(long, 40)
    for (let i = 0; i < 4500; i++) cleanWorkText(`agent ${i} **bold** [link](u)`)
    expect(cleanWorkText('agent 7 **bold** [link](u)')).toBe('agent 7 bold link')
    expect(cleanWorkText(long, 40)).toBe(first)
  })
  it('r2: texts sharing a long prefix are cleaned each on its own (the key is the whole text)', () => {
    const head = 'Assignment for lane 235: the arrange drift in the home layout engine, part '
    expect(cleanWorkText(`${head}one`, 200)).toBe(`${head}one`)
    expect(cleanWorkText(`${head}two`, 200)).toBe(`${head}two`)
  })
  it('r2: bounded by count and by size — never more than 4 000 entries, long texts are not kept', () => {
    for (let i = 0; i < 9000; i++) { cleanWorkText(`bounded ${i}`); expect(cleanWorkTextCacheSize()).toBeLessThanOrEqual(4000) }
    const before = cleanWorkTextCacheSize(), brief = `${'word '.repeat(600)}end`
    expect(cleanWorkText(brief, 40)).toBe(cleanWorkText(brief, 40))
    expect(cleanWorkTextCacheSize()).toBe(before)
  })
})
