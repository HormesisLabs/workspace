import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent' } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('../pty-manager', () => ({ ptyManager: {} }))
vi.mock('../tab-store', () => ({ tabStore: {} }))

import { AccountsHost, registerAccountsHandlers, resolveResign } from './accounts-ipc'
import { ACCOUNTS_IPC, type AccountProfile } from '../../../shared/accounts'
import type { AccountStore } from './profiles'

function fakeStore() {
  const profiles: AccountProfile[] = [{ id: 'acct_default_claude', label: 'Default Claude', provider: 'claude', configDir: null, createdAt: 0 }]
  let defaultId = 'acct_default_claude'
  return {
    snapshot: () => ({ profiles: [...profiles], defaultId }),
    get: (id: string) => profiles.find((p) => p.id === id) ?? null,
    create: (label: string) => {
      if (!label) throw new Error('account label must be 1–40 characters')
      const p = { id: 'acct_bbbbbbbb', label, provider: 'claude' as const, configDir: '/b', createdAt: 1 }
      profiles.push(p)
      return p
    },
    rename: vi.fn(),
    setDefault: (id: string) => { defaultId = id },
  } as unknown as AccountStore
}

function host() {
  const store = fakeStore()
  const provision = vi.fn(async () => ({ configDir: '/b', linked: [], seededSettings: true, seededMcp: true, trustedAdded: 0, mcp: 'installed', hooks: 'installed', statusLine: 'skipped' as const, errors: [] }))
  const openLoginPane = vi.fn(() => ({ tabId: 'tab-1', paneId: 'pane-1' }))
  const dirs = { exists: true }
  return { h: new AccountsHost({ store: () => store, provision, openLoginPane, dirExists: () => dirs.exists }), provision, openLoginPane, dirs }
}

describe('AccountsHost', () => {
  it('creating an account provisions its directory before anything runs in it', async () => {
    const { h, provision } = host()
    const r = await h.create('Client Max')
    expect(r).toMatchObject({ ok: true, profile: { id: 'acct_bbbbbbbb' } })
    expect(provision).toHaveBeenCalledWith(expect.objectContaining({ id: 'acct_bbbbbbbb' }))
    expect(await h.create('')).toMatchObject({ ok: false })
  })

  it('opens a sign-in pane only for a real profile, re-provisioning first', async () => {
    const { h, provision, openLoginPane } = host()
    await h.create('B')
    provision.mockClear()
    expect(await h.openLogin({ id: 'acct_bbbbbbbb', cwd: '/home', domainId: 'dom-1' })).toMatchObject({ ok: true, tabId: 'tab-1' })
    expect(provision).toHaveBeenCalledTimes(1)
    expect(openLoginPane).toHaveBeenCalledWith(expect.objectContaining({ id: 'acct_bbbbbbbb' }), { cwd: '/home', domainId: 'dom-1' })
    expect(await h.openLogin({ id: 'acct_default_claude', cwd: '/home' })).toMatchObject({ ok: false })
    expect(await h.openLogin({ id: 'acct_nope', cwd: '/home' })).toMatchObject({ ok: false })
    expect(await h.openLogin({ id: 'acct_bbbbbbbb' })).toMatchObject({ ok: false })
  })

  it('boot provisioning skips the default directory and survives one bad profile', async () => {
    const { h, provision } = host()
    await h.create('B')
    provision.mockClear()
    provision.mockRejectedValueOnce(new Error('disk full'))
    await expect(h.provisionAll()).resolves.toBeUndefined()
    expect(provision).toHaveBeenCalledTimes(1)
  })

  it('R1: boot provisioning never recreates a deleted account folder', async () => {
    const { h, provision, dirs } = host()
    await h.create('B')
    provision.mockClear()
    dirs.exists = false
    await h.provisionAll()
    expect(provision).not.toHaveBeenCalled()
    // An explicit human sign-in is allowed to recreate it.
    await h.openLogin({ id: 'acct_bbbbbbbb', cwd: '/home', domainId: 'dom-1' })
    expect(provision).toHaveBeenCalledTimes(1)
  })

  describe('signin-fix', () => {
    function host2(state: Record<string, 'signed-in' | 'signed-out'>) {
      const base = host()
      const findLoginPane = vi.fn((_id: string): { tabId: string; paneId: string; domainId: string | null } | null => null)
      const watchSignIn = vi.fn()
      const h = new AccountsHost({
        store: () => (base.h as unknown as { deps: { store(): AccountStore } }).deps.store(),
        provision: base.provision,
        openLoginPane: base.openLoginPane,
        findLoginPane,
        watchSignIn,
        signInProblem: (p) => (p.configDir && state[p.id] !== 'signed-in' ? `Sign in to "${p.label}" first` : null),
        effectiveDefaultId: () => 'acct_default_claude',
      })
      return { ...base, h, findLoginPane, watchSignIn }
    }

    it('r2 R1: a sign-in pane needs a project (the grid shows tabs per project) and reports where it went', async () => {
      const t = host2({})
      await t.h.create('Claude MAX2')
      expect(await t.h.openLogin({ id: 'acct_bbbbbbbb', cwd: '/home', domainId: null })).toMatchObject({ ok: false, error: expect.stringMatching(/open a project first/) })
      expect(t.openLoginPane).not.toHaveBeenCalled()
      expect(await t.h.openLogin({ id: 'acct_bbbbbbbb', cwd: '/proj', domainId: 'dom-shown' })).toMatchObject({ ok: true, domainId: 'dom-shown' })
      expect(t.openLoginPane).toHaveBeenCalledWith(expect.objectContaining({ id: 'acct_bbbbbbbb' }), { cwd: '/proj', domainId: 'dom-shown' })
      t.findLoginPane.mockReturnValue({ tabId: 'tab-1', paneId: 'pane-1', domainId: 'dom-shown' })
      expect(await t.h.openLogin({ id: 'acct_bbbbbbbb', cwd: '/proj', domainId: 'other' })).toMatchObject({ ok: true, tabId: 'tab-1', domainId: 'dom-shown', existing: true })
    })

    it('refuses to make a not-signed-in account the default', async () => {
      const { h } = host2({})
      await h.create('Claude MAX2')
      expect(h.setDefault('acct_bbbbbbbb')).toMatchObject({ ok: false, error: expect.stringMatching(/Sign in to "Claude MAX2" first/) })
    })

    it('one sign-in pane per account: a second click focuses the first, without provisioning or spawning', async () => {
      const t = host2({})
      await t.h.create('Claude MAX2')
      t.provision.mockClear()
      const first = await t.h.openLogin({ id: 'acct_bbbbbbbb', cwd: '/home', domainId: 'dom-1' })
      expect(first).toMatchObject({ ok: true, tabId: 'tab-1', paneId: 'pane-1', existing: false })
      expect(t.watchSignIn).toHaveBeenCalledTimes(1)
      t.findLoginPane.mockReturnValue({ tabId: 'tab-1', paneId: 'pane-1', domainId: null })
      t.provision.mockClear()
      t.openLoginPane.mockClear()
      const second = await t.h.openLogin({ id: 'acct_bbbbbbbb', cwd: '/home', domainId: 'dom-1' })
      expect(second).toMatchObject({ ok: true, tabId: 'tab-1', existing: true })
      expect(t.openLoginPane).not.toHaveBeenCalled()
      expect(t.provision).not.toHaveBeenCalled()
    })
  })

  it('registers renderer IPC only — the management surface is human-only', () => {
    const handle = vi.fn()
    registerAccountsHandlers({ handle }, host().h)
    expect(handle.mock.calls.map((c) => c[0]).sort()).toEqual(Object.values(ACCOUNTS_IPC).sort())
  })
})

describe('Part 3: re-sign resolves by identity; add opens a sign-in in a fresh profile', () => {
  it('same fingerprint → adopt; different → fork with a notice; unknown original identity → adopt', () => {
    expect(resolveResign({ id: 'a', label: 'alexmo', fingerprint: 'fp-A' }, 'fp-A')).toEqual({ outcome: 'adopt' })
    expect(resolveResign({ id: 'a', label: 'alexmo' }, 'fp-A')).toEqual({ outcome: 'adopt' })
    expect(resolveResign({ id: 'a', label: 'alexmo', fingerprint: 'fp-A' }, 'fp-B')).toMatchObject({ outcome: 'fork', notice: expect.stringMatching(/"alexmo" was left untouched/) })
  })
  it('addAccount creates a new profile and opens its sign-in pane; remove is refused while agents run on the profile', async () => {
    const { h, openLoginPane } = host()
    const r = await h.addAccount({ cwd: '/proj', domainId: 'dom' })
    expect(r.ok).toBe(true); expect(openLoginPane).toHaveBeenCalledWith(expect.objectContaining({ id: 'acct_bbbbbbbb', label: 'Account 2' }), { cwd: '/proj', domainId: 'dom' })
    const busy = new AccountsHost({ store: () => (host() as unknown as { h: { deps: { store: () => AccountStore } } }).h.deps.store(), provision: vi.fn(), openLoginPane: vi.fn(), agentsOn: () => 3 })
    expect(busy.remove('acct_default_claude')).toMatchObject({ ok: false, error: expect.stringMatching(/3 agents still run/) })
  })
})
