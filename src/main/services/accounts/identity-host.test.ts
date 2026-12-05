import { trackTempDir } from '../../test-support/temp-dirs'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent' } }))
vi.mock('../claude-paths', () => ({ claudeMcpJsonPath: () => '/nonexistent/.claude.json' }))

import { effectiveDefaultId, setNewAgentRouter, signInProblem } from './identity-host'
import { AccountStore, setAccountStoreForTests } from './profiles'
import type { AccountProfile } from '../../../shared/accounts'
import type { ClaudeIdentity } from './identity'

const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-idhost-')))
afterEach(() => setAccountStoreForTests(null))

describe('signin-fix: new work only goes to signed-in accounts', () => {
  const identities: Record<string, ClaudeIdentity> = {}
  const identity = (p: AccountProfile) => identities[p.id] ?? { state: 'unknown' as const }

  it('the implicit default is always usable; a created account must be signed in', () => {
    const store = new AccountStore({ file: () => join(dir, 'p1.json'), accountsRoot: () => join(dir, 'a1') })
    const b = store.create('Claude MAX2')
    expect(signInProblem(store.get('acct_default_claude')!, identity)).toBeNull()
    identities[b.id] = { state: 'signed-out' }
    expect(signInProblem(b, identity)).toMatch(/Sign in to "Claude MAX2" first/)
    identities[b.id] = { state: 'unknown' }
    expect(signInProblem(b, identity)).toMatch(/first/)
    identities[b.id] = { state: 'signed-in', fp: 'ffffffffff', orgFp: null }
    expect(signInProblem(b, identity)).toBeNull()
  })

  it('a chosen default that is not signed in falls back to the implicit default, and returns once signed in', () => {
    const store = new AccountStore({ file: () => join(dir, 'p2.json'), accountsRoot: () => join(dir, 'a2') })
    setAccountStoreForTests(store)
    const b = store.create('Claude MAX2')
    store.setDefault(b.id) // what 140 allowed before sign-in
    identities[b.id] = { state: 'signed-out' }
    expect(effectiveDefaultId(identity)).toBe('acct_default_claude')
    identities[b.id] = { state: 'signed-in', fp: 'ffffffffff', orgFp: null }
    expect(effectiveDefaultId(identity)).toBe(b.id)
  })

  it('automatic moves may route a new agent, starting from the usable default', () => {
    const store = new AccountStore({ file: () => join(dir, 'p3.json'), accountsRoot: () => join(dir, 'a3') })
    setAccountStoreForTests(store)
    const b = store.create('Claude MAX2')
    identities[b.id] = { state: 'signed-in', fp: 'eeeeeeeeee', orgFp: null }
    store.setDefault(b.id)
    const seen: string[] = []
    setNewAgentRouter((id) => { seen.push(id); return 'acct_default_claude' })
    try {
      expect(effectiveDefaultId(identity)).toBe('acct_default_claude')
      expect(seen).toEqual([b.id])
    } finally {
      setNewAgentRouter(null)
    }
    expect(effectiveDefaultId(identity)).toBe(b.id)
  })
})

afterEach(() => undefined)
