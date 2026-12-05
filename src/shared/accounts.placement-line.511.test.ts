import { describe, expect, it } from 'vitest'
import { placementLine, reroutedPlacement, rerouteBlockerWords, type RerouteBlocker } from './accounts'

describe('511 S4 · placementLine (the account badge’s "why this account")', () => {
  it('a spread or moved pane says its own why, as a sentence', () => {
    expect(placementLine({ via: 'spread', why: 'spread: 62 % of its 5-hour window left, 2 busy here · B: 40 % of its 5-hour window left, 1 busy' }))
      .toBe('Spread: 62\u00a0% of its 5-hour window left, 2 busy here · B: 40\u00a0% of its 5-hour window left, 1 busy')
    expect(placementLine({ via: 'spread', why: 'rebalanced off A, near its 5-hour limit; spread: …' })).toBe('Rebalanced off A, near its 5-hour limit; spread: …')
    expect(placementLine({ via: 'moved', why: 'moved here by hand' })).toBe('Moved here by hand')
  })

  it('a number keeps its percent sign on the same line', () => {
    expect(placementLine({ via: 'spread', why: 'spread: 31 % left' })).toBe('Spread: 31\u00a0% left')
  })

  it('every other rule names itself in plain words', () => {
    expect(placementLine({ via: 'explicit' })).toBe('Chosen when it was started')
    expect(placementLine({ via: 'resume' })).toBe('Resumed on the account it ran on')
    expect(placementLine({ via: 'lineage' })).toBe('Same account as the agent that started it')
    expect(placementLine({ via: 'default' })).toBe('The account new agents start on')
    expect(placementLine({ via: 'spread', why: '  ' })).toBe('Spread across accounts')
  })

  it('a pane started before 511 has no record: nothing is printed', () => {
    expect(placementLine(undefined)).toBeNull()
    expect(placementLine(null)).toBeNull()
  })
})

describe('518 × 511 · a scheduled node rerouted off its pin (Lena, 28 Oct)', () => {
  it('says which account it left, why, and the new account’s week', () => {
    const p = reroutedPlacement({ id: 'acct_b', label: 'Client Max' }, { kind: 'zero-five-hour' }, 40, 5)
    expect(p).toEqual({ via: 'rerouted', at: 5, from: 'acct_b', reason: '0 % of its 5-hour window left', why: 'moved off Client Max (0 % of its 5-hour window left). This account has 40 % of its week left' })
    expect(placementLine(p)).toBe('Moved off Client Max (0\u00a0% of its 5-hour window left). This account has 40\u00a0% of its week left')
    expect(placementLine(reroutedPlacement({ id: 'acct_b' }, { kind: 'limit-stop' }, 72, 5))).toBe('Moved off acct_b (stopped at its usage limit). This account has 72\u00a0% of its week left')
  })

  it('without a why of its own it still names itself', () => {
    expect(placementLine({ via: 'rerouted' })).toBe('Started here because the account it was set to use couldn’t take work')
  })

  it.each([
    [{ kind: 'low-week', weekLeft: 6 }, '6 % of its week left'],
    [{ kind: 'zero-five-hour' }, '0 % of its 5-hour window left'],
    [{ kind: 'zero-week' }, '0 % of its week left'],
    [{ kind: 'limit-stop' }, 'stopped at its usage limit'],
    [{ kind: 'terms' }, 'waiting at Claude’s new-terms screen'],
    [{ kind: 'login' }, 'waiting at Claude’s sign-in screen'],
    [{ kind: 'signed-out' }, 'not signed in'],
  ] as Array<[RerouteBlocker, string]>)('blocker %o reads "%s"', (b, words) => {
    expect(rerouteBlockerWords(b)).toBe(words)
  })
})
