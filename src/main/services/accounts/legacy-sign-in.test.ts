import { describe, expect, it } from 'vitest'
import { legacySignInAction } from './legacy-sign-in'

// Measured 2026-09-24: four "Sign in · Claude MAX2" panes were claude AGENT
// leaves (pre-141 spawn path) whose conversation ids exist on disk nowhere.
const deps = (o: { onDisk?: string[]; signedIn?: boolean } = {}) => ({
  profileIdByLabel: (l: string) => (l === 'Claude MAX2' ? 'acct_max2' : null),
  conversationOnDisk: (id: string) => (o.onDisk ?? []).includes(id),
  signedIn: () => o.signedIn ?? true,
})

describe('legacySignInAction', () => {
  it('a legacy agent-style sign-in pane of a signed-in account closes', () => {
    expect(legacySignInAction('Sign in · Claude MAX2', { paneKind: 'claude', claudeSessionId: 'phantom' }, deps())).toEqual({ action: 'close', profileId: 'acct_max2' })
  })
  it('not yet signed in: becomes the sign-in shell it should have been', () => {
    expect(legacySignInAction('Sign in · Claude MAX2', { paneKind: 'claude', claudeSessionId: 'phantom' }, deps({ signedIn: false }))).toEqual({ action: 'convert', signInFor: 'acct_max2' })
  })
  it('an unknown account label: stops being an agent, with no account to sign in', () => {
    expect(legacySignInAction('Sign in · Gone', { paneKind: 'claude' }, deps())).toEqual({ action: 'convert' })
  })
  it('leaves alone: a pane whose conversation was written (it was used), a current sign-in shell, any other tab', () => {
    expect(legacySignInAction('Sign in · Claude MAX2', { paneKind: 'claude', claudeSessionId: 'real' }, deps({ onDisk: ['real'] }))).toBeNull()
    expect(legacySignInAction('Sign in · Claude MAX2', { paneKind: 'shell' }, deps())).toBeNull()
    expect(legacySignInAction('audit · nightly-audit', { paneKind: 'claude', claudeSessionId: 'phantom' }, deps())).toBeNull()
  })
})
