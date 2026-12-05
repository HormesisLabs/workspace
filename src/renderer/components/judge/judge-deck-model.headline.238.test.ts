import { describe, expect, it } from 'vitest'
import { cardHeadline } from './judge-deck-model'

/** 238 · QA-28: a headline showed markdown backticks literally ("— `curl -s -o /dev/null…` — allow it?"). Headlines are plain
 *  text on every card, whoever posted it (Workspace or an agent through the API). */
describe('238 · headlines are plain text', () => {
  it('inline-code backticks are dropped from the headline and the why line', () => {
    expect(cardHeadline({ title: 'Ship `v2`?', question: 'Run `npm test` before the release?' })).toEqual({ headline: 'Run npm test before the release?', why: 'Ship v2?' })
  })

  it('a lone backtick in prose is left alone', () => {
    expect(cardHeadline({ title: '', question: 'Keep the ` key mapped to the console?' }).headline).toBe('Keep the ` key mapped to the console?')
  })
})
