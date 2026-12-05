import { describe, expect, it } from 'vitest'
import { cardHeadline } from './judge-headline'

/** 238-r3 · Verifier D's headline diff: r2's "a '.' before a lowercase word" rule changed 3 real re-delivery headlines
 *  ("…fell short. v2 draws…"). The rule now: a '.' ends no sentence only when the token before it holds a '.' itself. */
describe('238-r3 · where a headline sentence ends', () => {
  it.each([
    ['I measured it against the density targets and it fell short. v2 widens the lanes. Ship v2?', 'I measured it against the density targets and it fell short.'],
    ['You asked for the providers\' own icons, or some form of them. v2 draws each mark after its provider\'s logo.', 'You asked for the providers\' own icons, or some form of them.'],
    ['Pin the drawer in any tab, e.g. the map or a pane? It stays where you leave it.', 'Pin the drawer in any tab, e.g. the map or a pane?'],
    ['Allow Jo A. to write v1.2. notes.md?', 'Allow Jo A. to write v1.2. notes.md?'],
    ['Rename it to notes.md. then commit?', 'Rename it to notes.md. then commit?'],
    ['Ship the build now. It passed every gate.', 'Ship the build now.'],
  ])('%j', (question, headline) => {
    expect(cardHeadline({ title: '', question }).headline).toBe(headline)
  })
})
