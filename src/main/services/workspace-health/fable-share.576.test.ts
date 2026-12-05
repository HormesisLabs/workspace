import { describe, expect, it } from 'vitest'
import { fableShareFindings, INVARIANTS, type HealthAccount, type HealthSnapshot } from './invariants'
import { fableShare } from '../../../shared/fable-share'

const NOW = 1_800_000_000_000
const provider = (usedPercent: number) => fableShare({ reading: { at: NOW - 60_000, usedPercent, resetsAt: NOW + 3600_000 }, estimateTokens: null, budgetTokens: null, now: NOW })
const estimate = (percent: number) => fableShare({ reading: null, estimateTokens: percent * 10, budgetTokens: 1000, now: NOW })
const acct = (id: string, fable: HealthAccount['fable']): HealthAccount => ({ id, label: id, weekLeftPercent: 50, resetsAt: null, stale: false, agents: 3, newAgentsHere: false, fable })
const snap = (accounts: HealthAccount[]) => ({ now: NOW, accounts }) as unknown as HealthSnapshot

describe('576 one Health line per account past its Fable threshold', () => {
  it('is quiet under 40 %, with no share, and for an account with no reading', () => {
    expect(fableShareFindings(snap([acct('a', provider(79)), acct('b', null), acct('c', undefined), acct('d', estimate(39))]))).toEqual([])
  })

  it('turns amber at 40 %', () => {
    const [f] = fableShareFindings(snap([acct('a', provider(80))]))
    expect(f).toMatchObject({ invariant: 'account-headroom', code: 'fable-near-cap', severity: 'amber', title: 'a has used 40 % of its week on Fable (limit 50 %)' })
    expect(f.evidence.join(' ')).toContain('20 % of the Fable limit left (80 % used)')
  })

  it('turns red at 50 % and says what that costs', () => {
    const [f] = fableShareFindings(snap([acct('a', provider(100))]))
    expect(f).toMatchObject({ code: 'fable-over-cap', severity: 'red', title: 'a is at its Fable limit: Fable now costs usage credits or needs another model' })
  })

  it('one line per account', () => {
    expect(fableShareFindings(snap([acct('a', provider(100)), acct('b', provider(80)), acct('c', provider(10))])).map((f) => f.subject.label)).toEqual(['a', 'b'])
  })

  it('names an estimate as one, never as Anthropic’s number', () => {
    const [f] = fableShareFindings(snap([acct('a', estimate(41))]))
    expect(f.severity).toBe('amber')
    expect(f.title).toContain('~41 %')
    expect(f.evidence.join(' ')).toMatch(/not Anthropic/i)
  })

  it('runs with the account-headroom invariant', () => {
    expect(INVARIANTS['account-headroom'](snap([acct('a', provider(100))])).map((f) => f.code)).toContain('fable-over-cap')
  })
})
