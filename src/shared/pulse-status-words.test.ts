import { describe, expect, it } from 'vitest'
import { ordinal, QUEUE_BLOCKERS, STATUS_KEYS, statusSentence } from './pulse-status-words'

/** Every word a card sentence may contain. A new word is a decision, not a side effect: add it here on purpose. */
const VOCABULARY = new Set(`
the owner's pane is gone with work open closed before was delivered owner stopped at a usage limit asleep
no progress for in running turn waiting on you asks oldest review failed ago nobody has picked it up not
lead question waited asked started due test slot machine short of memory every taken admission another run holds
brief reached agent yet shipped merged release by tests line passed ready round fixing after building
progress answered nothing reading just into base deployed build
now min h d
`.split(/\s+/).filter(Boolean))
const words = (s: string) => s.toLowerCase().replace(/\d+(st|nd|rd|th)?/g, ' ').split(/[^a-z']+/).filter(Boolean)

describe('statusSentence: generated from a fixed vocabulary', () => {
  const samples = [{}, { age: 0 }, { age: 45 * 60_000 }, { age: 3 * 3_600_000 + 20 * 60_000 }, { age: 9 * 86_400_000 }, { count: 3, age: 7_200_000 }, { round: 4 }, { position: 2 }, ...QUEUE_BLOCKERS.map((blocker) => ({ blocker, age: 3 * 3_600_000 }))]
  it('every key, every sample: known words only, one line, 140 characters at most', () => {
    for (const key of STATUS_KEYS) {
      for (const inputs of samples) {
        const s = statusSentence(key, inputs)
        expect(s.key).toBe(key)
        expect(s.text.length, `${key} ${JSON.stringify(inputs)}`).toBeLessThanOrEqual(140)
        expect(s.text).not.toMatch(/[\n\r]/)
        for (const w of words(s.text)) expect(VOCABULARY.has(w), `"${w}" in ${key}: ${s.text}`).toBe(true)
      }
    }
  })
  it('keeps its inputs, cleaned, so the board can re-phrase without reading anything else', () => {
    expect(statusSentence('waiting-lead-delivery', { age: 2 * 3_600_000 + 30 * 60_000 })).toEqual({ key: 'waiting-lead-delivery', text: 'Delivered 2 h 30 min ago. Waiting for the lead.', inputs: { age: 9_000_000 } })
    expect(statusSentence('in-review', { round: 2.7 }).inputs).toEqual({ round: 2 })
    expect(statusSentence('late', { age: -5 }).text).toBe('Due just now.')
    expect(statusSentence('queue-blocked', { age: 3_600_000, blocker: 'spoofed' as never })).toEqual({ key: 'queue-blocked', text: 'Waiting 1 h for a test slot: another run holds it.', inputs: { age: 3_600_000 } })
  })
  it('one ask and several read differently', () => {
    expect(statusSentence('waiting-you', { count: 1, age: 3_600_000 }).text).toBe('Waiting on you for 1 h.')
    expect(statusSentence('waiting-you', { count: 2, age: 3_600_000 }).text).toBe('Waiting on you: 2 asks, the oldest for 1 h.')
  })
  it('a pending brief, a pane-closed task and a failed close never read as delivered', () => {
    for (const key of ['pending', 'owner-closed', 'not-delivered', 'failed-review'] as const) expect(statusSentence(key, { age: 60_000 }).text).not.toMatch(/^Delivered|Review passed/)
  })
})

describe('ordinal', () => {
  it('English suffixes, teens included', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th'])
  })
})
