import { describe, it, expect } from 'vitest'
import { stableTitleKey, shortPaneLabel, composeSplitTabTitle } from './title-key'

/**
 * The Recent-list-rearranges-while-typing bug, reduced to its cause: agent
 * titles animate a leading spinner glyph, and any key built from the raw
 * title changes with every frame. These lock the normalization that keeps
 * order and identity still while the WORDS are still.
 */
describe('stableTitleKey', () => {
  it('yields one key across spinner frames and status glyphs', () => {
    const frames = ['⠋ build the thing', '⠙ build the thing', '⠹ build the thing', '✳ build the thing', '· build the thing']
    const keys = new Set(frames.map(stableTitleKey))
    expect([...keys]).toEqual(['build the thing'])
  })

  it('keeps real words apart — a rename still moves the row', () => {
    expect(stableTitleKey('⠋ build the thing')).not.toBe(stableTitleKey('⠋ ship the thing'))
  })

  it('leaves plain titles intact (case-folded), including digit-led ones', () => {
    expect(stableTitleKey('Landing CRO')).toBe('landing cro')
    expect(stableTitleKey('3d-wave-pond')).toBe('3d-wave-pond')
    expect(stableTitleKey('alexmorgan@Morgans-MBP:~/Work/BirdBite')).toBe(
      'alexmorgan@morgans-mbp:~/work/birdbite',
    )
  })

  it('keeps unicode letters as the anchor (non-latin titles work)', () => {
    expect(stableTitleKey('✳ Écran de licence')).toBe('écran de licence')
  })

  it('degrades safely on decoration-only or empty titles', () => {
    expect(stableTitleKey('⠋ ')).toBe('')
    expect(stableTitleKey('')).toBe('')
  })
})

/**
 * A tab holding three agents does not have one title (#96). These lock the
 * form that says so: short enough for the strip, plural on its face, and
 * still different between two such tabs — which is the only reason the human
 * looks at the strip at all.
 */
describe('shortPaneLabel', () => {
  it('cuts on a word boundary rather than mid-word', () => {
    expect(shortPaneLabel('re-verify release checklist')).toBe('re-verify')
    expect(shortPaneLabel('capture deck shots')).toBe('capture deck')
  })

  it('leaves a label that already fits alone', () => {
    expect(shortPaneLabel('fix packager')).toBe('fix packager')
  })

  it('drops the spinner, so a fragment holds still while the agent works', () => {
    expect(shortPaneLabel('⠙ alpha work')).toBe(shortPaneLabel('✳ alpha work'))
  })

  it('takes a hard cut when there is no word boundary to use', () => {
    expect(shortPaneLabel('supercalifragilisticexpialidocious')).toBe('supercalifragili')
  })
})

describe('composeSplitTabTitle', () => {
  it('never reads as one agent’s title', () => {
    const labels = ['re-verify release checklist', 'capture deck shots', 'fix the packager']
    const composed = composeSplitTabTitle(labels)
    expect(labels).not.toContain(composed)
    expect(composed).toBe('re-verify · capture deck +1')
  })

  it('shows both when there are exactly two, with no phantom +0', () => {
    expect(composeSplitTabTitle(['alpha work', 'beta work'])).toBe('alpha work · beta work')
  })

  it('distinguishes two multi-agent tabs from each other', () => {
    expect(composeSplitTabTitle(['alpha work', 'beta work'])).not.toBe(
      composeSplitTabTitle(['gamma work', 'delta work']),
    )
  })

  it('degrades to empty rather than to punctuation when nothing has a name', () => {
    expect(composeSplitTabTitle([])).toBe('')
    expect(composeSplitTabTitle(['', '  '])).toBe('')
  })
})
