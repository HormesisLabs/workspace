import { describe, expect, it } from 'vitest'
import type { AccountProfile } from '../../../shared/accounts'
import type { ClaudeIdentity } from './identity'
import { accountGroups, canonicalOf, oneProfilePerAccount, sameAccount } from './account-groups'

/** Two directories, one sign-in = one account everywhere (dedupe, 158 follow-up). Fixtures only. */
const profile = (id: string, over: Partial<AccountProfile> = {}): AccountProfile => ({ id, label: id, provider: 'claude', configDir: `/fx/${id}`, createdAt: 1, ...over })
const signedIn = (fp: string): ClaudeIdentity => ({ state: 'signed-in', fp, orgFp: null })

describe('accountGroups', () => {
  const profiles = [
    profile('acct_default_claude', { configDir: null, fingerprint: 'aaaaaaaaaa', fingerprintSeenAt: 50, createdAt: 0 }),
    profile('acct_max2', { fingerprint: 'aaaaaaaaaa', fingerprintSeenAt: 20, createdAt: 3 }),
    profile('acct_other', { fingerprint: 'bbbbbbbbbb', fingerprintSeenAt: 7 }),
    profile('acct_out'),
  ]
  const ids: Record<string, ClaudeIdentity> = { acct_default_claude: signedIn('aaaaaaaaaa'), acct_max2: signedIn('aaaaaaaaaa'), acct_other: signedIn('bbbbbbbbbb'), acct_out: { state: 'signed-out' } }
  const g = accountGroups(profiles, (p) => ids[p.id])

  it('groups by the LIVE fingerprint; canonical = first to see the account; signed-out profiles stand alone', () => {
    expect(canonicalOf(g, 'acct_default_claude')).toBe('acct_max2')
    expect(canonicalOf(g, 'acct_max2')).toBe('acct_max2')
    expect(g.members.get('acct_max2')).toEqual(['acct_max2', 'acct_default_claude'])
    expect(canonicalOf(g, 'acct_out')).toBe('acct_out')
    expect(sameAccount(g, 'acct_default_claude', 'acct_max2')).toBe(true)
    expect(sameAccount(g, 'acct_default_claude', 'acct_other')).toBe(false)
    expect(oneProfilePerAccount(g, profiles).map((p) => p.id)).toEqual(['acct_max2', 'acct_other', 'acct_out'])
  })

  it('the founder\'s case: a /login that made the default dir the same account as MAX2 (record says "changed") is one account at once', () => {
    const ps = [profile('acct_default_claude', { configDir: null, fingerprint: 'oldoldoldo', fingerprintSeenAt: 1 }), profile('acct_max2', { fingerprint: 'newnewnewn', fingerprintSeenAt: 2 })]
    const g2 = accountGroups(ps, () => signedIn('newnewnewn'))
    expect(sameAccount(g2, 'acct_default_claude', 'acct_max2')).toBe(true)
    expect(canonicalOf(g2, 'acct_default_claude')).toBe('acct_max2')
  })
})
