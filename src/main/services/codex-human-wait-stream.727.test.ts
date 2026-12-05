import { describe, expect, it } from 'vitest'
import { ProgramStatusTracker, parseProgramStatus } from './program-status'
import { CODEX_WORDS_MAX_PENDING, codexAwaitsHuman, noteCodexWords, type CodexWords } from '../../shared/codex-human-wait'

/**
 * 727 r3 (review r2 F1, the reviewer's own probe): the production 7501 tracker and the title/report order are fed the SAME
 * chunks, as pty-manager's onData does. A blocked/permission report split over two chunks must still win over the older
 * spinner title it follows. Bytes as codex-cli 0.172.0 sent them (Kip Y.'s journal).
 */
const SPIN = '\u001b]0;⠙ Read paywall copy brief | paywall-v2-copy-20261130\u0007'
const BLOCKED = '\u001b]7501;state=blocked:app=codex:kind=permission\u001b\\'
const WORKING = '\u001b]7501;state=working:app=codex\u001b\\'
const ASK_TITLE = '\u001b]0;[ ! ] Action Required | Read paywall copy brief | paywall-v2-copy-20261130\u0007'

function feed(chunks: string[]) {
  const tracker = new ProgramStatusTracker()
  let words: CodexWords | undefined
  let at = 1000
  for (const c of chunks) {
    tracker.observe(c, at++)
    words = noteCodexWords(c, words, (body) => parseProgramStatus(body) !== null)
  }
  const fact = tracker.asking() ?? tracker.current()
  const titleNewer = words?.title === undefined ? undefined : words.titleSeq > words.reportSeq
  return { fact, words, verdict: codexAwaitsHuman({ report: fact, title: words?.title, titleNewer }) }
}
/** Every way to cut `text` in two. */
const cuts = (text: string) => Array.from({ length: text.length - 1 }, (_, i) => [text.slice(0, i + 1), text.slice(i + 1)])

describe('a report or a title split across chunks keeps its place in the order', () => {
  it('the reviewer\'s probe: a spinner, then blocked/permission split in two: a human', () => {
    const r = feed([SPIN + BLOCKED.slice(0, 20), BLOCKED.slice(20)])
    expect(r.fact).toMatchObject({ state: 'blocked', kind: 'permission' })
    expect(r.verdict).toBe('osc7501')
  })
  it('at every cut of the report, including inside its ST, the verdict is the one-chunk verdict', () => {
    expect(feed([SPIN + BLOCKED]).verdict).toBe('osc7501')
    for (const [a, b] of cuts(BLOCKED)) expect(feed([SPIN + a, b]).verdict).toBe('osc7501')
  })
  it('at every cut of an "Action Required" title after a working report: a human; after a newer working report: nobody', () => {
    for (const [a, b] of cuts(ASK_TITLE)) expect(feed([WORKING + a, b]).verdict).toBe('title')
    for (const [a, b] of cuts(WORKING)) expect(feed([ASK_TITLE + a, b]).verdict).toBeNull()
  })
  it('the human answered: blocked, then a spinner split in two: nobody waits', () => {
    for (const [a, b] of cuts(SPIN)) expect(feed([ASK_TITLE + BLOCKED + a, b]).verdict).toBeNull()
  })
  it('a query, or a report the tracker discards, is not counted as a newer report', () => {
    const r = feed([WORKING, ASK_TITLE, '\u001b]7501;?\u0007', '\u001b]7501;state=bogus\u001b\\'])
    expect(r.verdict).toBe('title')
  })
  it('an open sequence longer than the tracker would keep is dropped, never held forever', () => {
    const w = noteCodexWords(`\u001b]0;${'x'.repeat(CODEX_WORDS_MAX_PENDING + 10)}`, undefined)
    expect(w.pending).toBeUndefined()
    expect(noteCodexWords('\u001b]0;open', undefined).pending).toBe('\u001b]0;open')
    expect(noteCodexWords('\u001b]0;aborted\u001b[31m', undefined).pending).toBeUndefined()
  })
})
