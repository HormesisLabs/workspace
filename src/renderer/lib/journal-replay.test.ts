import { describe, expect, it } from 'vitest'
import { hasVisibleText, journalBeforeSession } from './journal-replay'

const HANDSHAKE = '\x1b[?9001h\x1b[?1004h'
const BANNER = 'Microsoft Windows [Version 10.0]\r\n(c) Microsoft Corporation.\r\n\r\nC:\\proj>'

describe('journalBeforeSession', () => {
  it('a new pane whose journal is all this session\'s output has no previous session', () => {
    expect(journalBeforeSession(BANNER, HANDSHAKE + BANNER)).toBe('')
    expect(journalBeforeSession(BANNER, BANNER)).toBe('')
  })

  it('a restored pane keeps its history and drops the running session\'s copy', () => {
    const history = 'C:\\proj>npm test\r\n12 passed\r\nC:\\proj>'
    expect(journalBeforeSession(history + BANNER, BANNER)).toBe(history)
    // More arrived live after the journal was read.
    expect(journalBeforeSession(history + BANNER, `${BANNER}dir\r\n`)).toBe(history)
  })

  it('no overlap (a redacted secret, output before the pane listened): the whole journal, as before', () => {
    expect(journalBeforeSession('token [secret:KEY]\r\n$ ', 'token abc\r\n% ')).toBe('token [secret:KEY]\r\n$ ')
    expect(journalBeforeSession('history', '')).toBe('history')
    expect(journalBeforeSession('', BANNER)).toBe('')
  })

  it('whatever is cut is re-emitted live, also on a coincidental match', () => {
    const cases: Array<[string, string]> = [['abcabcab', 'abcabd'], ['aaaa', 'aab'], ['x\r\n', '\r\ny'], ['ababab', 'ababab!'], ['zzab', 'abab']]
    for (const [journal, live] of cases) {
      const before = journalBeforeSession(journal, live)
      const cut = journal.slice(before.length)
      expect(journal.startsWith(before)).toBe(true)
      expect(live.includes(cut)).toBe(true)
    }
  })

  it('is linear on the buffer sizes the pane holds', () => {
    const live = 'a'.repeat(256 * 1024)
    expect(journalBeforeSession(`b${live.slice(1)}`, live)).toBe('b')
  })
})

describe('hasVisibleText', () => {
  it('control bytes alone show nothing; one character does', () => {
    expect(hasVisibleText('')).toBe(false)
    expect(hasVisibleText(`${HANDSHAKE}\x1b[2J\x1b[H\r\n \x1b]0;cmd.exe\x07`)).toBe(false)
    expect(hasVisibleText(`${HANDSHAKE}\x1b[32m>\x1b[0m`)).toBe(true)
  })
})
