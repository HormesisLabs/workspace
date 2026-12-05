import { describe, expect, it } from 'vitest'
import { CODEX_ACTION_REQUIRED_TITLE, codexAwaitsHuman, codexPaneWord, lastOscTitle, noteCodexWords } from './codex-human-wait'

// 727: the bytes codex-cli 0.172.0 sent, copied from Kip Y.'s pane journal (30 Nov, scrollback 2080f942…, offset ~252 KB),
// in the order they came: two spinner frames while it worked, then the human's prompt.
const SPIN = '\u001b]0;⠋ Read paywall copy brief | paywall-v2-copy-20261130\u0007\u001b]0;⠙ Read paywall copy brief | paywall-v2-copy-20261130\u0007'
const ASK = '\u001b]0;[ ! ] Action Required | Read paywall copy brief | paywall-v2-copy-20261130\u0007\u001b]7501;state=blocked:app=codex:kind=permission\u001b\\'
const BLINK = '\u001b]0;[ . ] Action Required | Read paywall copy brief | paywall-v2-copy-20261130\u0007'

describe('Codex\'s own title', () => {
  it('reads the last whole title in a chunk', () => {
    expect(lastOscTitle(SPIN)).toBe('⠙ Read paywall copy brief | paywall-v2-copy-20261130')
    expect(lastOscTitle(SPIN + ASK)).toBe('[ ! ] Action Required | Read paywall copy brief | paywall-v2-copy-20261130')
    expect(lastOscTitle('plain output')).toBeUndefined()
    expect(lastOscTitle('\u001b]0;half a tit')).toBeUndefined()
  })
  it('"Action Required" in both blink frames, never in a spinner frame or a thread merely named so', () => {
    expect(CODEX_ACTION_REQUIRED_TITLE.test(lastOscTitle(ASK)!)).toBe(true)
    expect(CODEX_ACTION_REQUIRED_TITLE.test(lastOscTitle(BLINK)!)).toBe(true)
    expect(CODEX_ACTION_REQUIRED_TITLE.test(lastOscTitle(SPIN)!)).toBe(false)
    expect(CODEX_ACTION_REQUIRED_TITLE.test('⠋ Fix the Action Required banner | app')).toBe(false)
  })
})

describe('who must answer', () => {
  it('its 7501 report blocked/permission: a human', () => {
    expect(codexAwaitsHuman({ report: { state: 'blocked', kind: 'permission' } })).toBe('osc7501')
  })
  it('its report working (its reviewer deciding): nobody, whatever a lagging title says', () => {
    expect(codexAwaitsHuman({ report: { state: 'working' }, title: lastOscTitle(ASK) })).toBeNull()
  })
  it('a blocked report of another kind (a sign-in, a question) is not a permission click', () => {
    expect(codexAwaitsHuman({ report: { state: 'blocked', kind: 'auth' } })).toBeNull()
    expect(codexAwaitsHuman({ report: { state: 'blocked', kind: 'question' } })).toBeNull()
  })
  it('no report (public builds: programStatus off): the title decides', () => {
    expect(codexAwaitsHuman({ title: lastOscTitle(ASK) })).toBe('title')
    expect(codexAwaitsHuman({ title: lastOscTitle(SPIN) })).toBeNull()
    expect(codexAwaitsHuman({})).toBeNull()
  })
  it('the pane word: human, resting (its own report says the turn is over) or nothing', () => {
    expect(codexPaneWord({ report: { state: 'blocked', kind: 'permission' } })).toBe('human')
    expect(codexPaneWord({ report: { state: 'done' } })).toBe('resting')
    expect(codexPaneWord({ report: { state: 'idle' } })).toBe('resting')
    expect(codexPaneWord({ report: { state: 'working' } })).toBeNull()
    expect(codexPaneWord({ title: lastOscTitle(SPIN) })).toBeNull()
  })
})

// r2 (review F3): the newer of the two words decides, in the order the stream carried them.
describe('title and 7501 in the order they came', () => {
  const WORKING = '\u001b]7501;state=working:app=codex\u001b\\'
  const TITLE_ONLY_ASK = '\u001b]0;[ ! ] Action Required | Read paywall copy brief | paywall-v2-copy-20261130\u0007'
  const facts = (...chunks: string[]) => {
    let w = undefined as ReturnType<typeof noteCodexWords> | undefined
    for (const c of chunks) w = noteCodexWords(c, w)
    return { title: w?.title, titleNewer: w?.title === undefined ? undefined : w!.titleSeq > w!.reportSeq }
  }
  it('the reviewer\'s case: an earlier `working` report, then a later "Action Required" title: a human', () => {
    const f = facts(SPIN, WORKING, TITLE_ONLY_ASK)
    expect(f.titleNewer).toBe(true)
    expect(codexAwaitsHuman({ report: { state: 'working' }, ...f })).toBe('title')
  })
  it('a lagging "Action Required" title, then a newer `working` report: nobody', () => {
    const f = facts(TITLE_ONLY_ASK, WORKING)
    expect(f.titleNewer).toBe(false)
    expect(codexAwaitsHuman({ report: { state: 'working' }, ...f })).toBeNull()
  })
  it('within one chunk the order holds too, and a 7501 query is not a report', () => {
    expect(facts(WORKING + TITLE_ONLY_ASK).titleNewer).toBe(true)
    expect(facts(TITLE_ONLY_ASK + WORKING).titleNewer).toBe(false)
    expect(facts(WORKING + TITLE_ONLY_ASK + '\u001b]7501;?\u0007').titleNewer).toBe(true)
  })
  it('the human answered: a newer spinner title after the blocked report says nobody waits; a stale blocked report alone still does', () => {
    const f = facts(ASK, SPIN)
    expect(codexAwaitsHuman({ report: { state: 'blocked', kind: 'permission' }, ...f })).toBeNull()
    expect(codexAwaitsHuman({ report: { state: 'blocked', kind: 'permission' }, ...facts(ASK) })).toBe('osc7501')
  })
  it('no order known: the report decides, as before', () => {
    expect(codexAwaitsHuman({ report: { state: 'working' }, title: lastOscTitle(ASK) })).toBeNull()
  })
  it('resting needs the report to be the newer word', () => {
    expect(codexPaneWord({ report: { state: 'done' }, ...facts('\u001b]7501;state=done:app=codex\u001b\\', SPIN) })).toBeNull()
    expect(codexPaneWord({ report: { state: 'done' }, ...facts(SPIN, '\u001b]7501;state=done:app=codex\u001b\\') })).toBe('resting')
  })
})
