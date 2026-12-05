import { describe, it, expect } from 'vitest'
import { folderShown, signInPlanLine, signInTarget } from './sign-in-plan'
import type { AccountProfile } from './accounts'

/** 730: which folder Settings' sign-in button signs in, and its one line. Pure. */
const expired = (dir: string | null) => ({ configDir: dir, login: { dir, stopAt: 2, okAt: 1, reason: 'time-limit' as const } })
const works = (dir: string | null) => ({ configDir: dir })
const profiles: Record<string, Pick<AccountProfile, 'configDir' | 'login'>> = { max2: works('/h/.claude-accounts/g'), def: expired(null), prev: works('/h/.claude-accounts/x') }
const folders = [{ id: 'max2', path: '/h/.claude-accounts/g' }, { id: 'def', path: null }, { id: 'prev', path: '/h/.claude-accounts/x' }]

describe('730 · signInTarget', () => {
  it('an expired folder of the row is renewed in place, ~/.claude included, before the first folder with a path', () => {
    expect(signInTarget(folders, (id) => profiles[id], true)).toEqual({ kind: 'renew', profileId: 'def' })
  })
  it('of two expired folders, the one with more agents stopped; with none expired, the pre-730 choices', () => {
    const both = { ...profiles, max2: expired('/h/.claude-accounts/g') }
    const plans = { def: { folder: '~/.claude', stopped: [{ folder: '~/.claude', count: 1 }] }, max2: { folder: '~/.claude-accounts/g', stopped: [{ folder: '~/.claude-accounts/g', count: 3 }] } }
    expect(signInTarget(folders, (id) => both[id], true, plans)).toEqual({ kind: 'renew', profileId: 'max2' })
    expect(signInTarget(folders, (id) => both[id], true)).toEqual({ kind: 'renew', profileId: 'max2' }) // row order without counts
    const fine = { ...profiles, def: works(null) }
    expect(signInTarget(folders, (id) => fine[id], true)).toEqual({ kind: 'fresh', profileId: 'max2' })
    expect(signInTarget(folders, (id) => fine[id], false)).toEqual({ kind: 'own', profileId: 'max2' })
    // r2 (review r1 item 4): the built-in default alone, expired, is renewed too; working, it has no button, as before.
    expect(signInTarget([{ id: 'def', path: null }], (id) => profiles[id], true)).toEqual({ kind: 'renew', profileId: 'def' })
    expect(signInTarget([{ id: 'def', path: null }], (id) => fine[id], true)).toBeNull()
  })
})

describe('730 · signInPlanLine', () => {
  it('says nothing when every stopped agent uses the folder it signs in', () => {
    expect(signInPlanLine('~/.claude', [{ folder: '~/.claude', count: 3 }])).toBeNull()
    expect(signInPlanLine('~/.claude', [])).toBeNull()
  })
  it('names the other folders and how many agents use them', () => {
    expect(signInPlanLine('~/.claude', [{ folder: '~/.claude', count: 1 }, { folder: '~/.claude-accounts/a', count: 1 }])).toBe('This signs in ~/.claude; 1 agent uses ~/.claude-accounts/a.')
    expect(signInPlanLine(null, [{ folder: '~/.claude-accounts/a', count: 2 }, { folder: '~/.claude', count: 1 }, { folder: '~/.claude-accounts/a', count: 1 }])).toBe('This signs in a new folder; 4 agents use ~/.claude-accounts/a and ~/.claude.')
  })
  it('shows folders from home', () => {
    expect(folderShown(null, '/Users/u')).toBe('~/.claude')
    expect(folderShown('/Users/u/.claude-accounts/acct_x', '/Users/u/')).toBe('~/.claude-accounts/acct_x')
    expect(folderShown('/Volumes/x/cfg', '/Users/u')).toBe('/Volumes/x/cfg')
    expect(folderShown('/Users/u2/cfg', '/Users/u')).toBe('/Users/u2/cfg')
  })
})
