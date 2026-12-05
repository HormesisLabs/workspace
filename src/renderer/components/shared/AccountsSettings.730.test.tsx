/**
 * 730 (founder on 354, 1 Dec: "problem remains even after logging in from settings"). His login-1 row held three folders:
 * "Claude MAX2 (previous account)", "Default Claude" (~/.claude, expired since 06:29:40Z, PROD Lead stopped there) and
 * "Default Claude (previous account)". Settings' "Sign in again" re-signed the row's FIRST folder with a path into a fresh
 * folder (measured: `~/.claude-accounts/acct_4rkyog6b` was born 06:40:11Z and adopted by that profile); ~/.claude, the
 * folder PROD Lead reads its sign-in from, was never signed in. Now the button renews the expired folder in place, and one
 * line says when the stopped agents use another folder than the one it signs in.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AccountsSettings } from './AccountsSettings'
import { useDomainStore } from '../../stores/domainStore'
import type { Domain } from '../../../shared/types'
import type { AccountChip, AccountChipsSnapshot, AccountProfile, AccountsSnapshot } from '../../../shared/accounts'
import type { SignInPlans } from '../../../shared/sign-in-plan'
import { __resetAgentPaneStates } from '../../stores/agentPaneStates'

const STOP = Date.parse('2026-12-01T06:29:40Z')
const expired = { dir: null, stopAt: STOP, okAt: STOP - 3_600_000, reason: 'time-limit' as const }
const profiles = (over: Partial<Record<string, Partial<AccountProfile>>> = {}): AccountProfile[] => [
  { id: 'acct_ndv5k5nc', label: 'Claude MAX2 (previous account)', provider: 'claude', configDir: '/home/.claude-accounts/acct_4rkyog6b', createdAt: 1, ...over.acct_ndv5k5nc },
  { id: 'acct_default_claude', label: 'Default Claude', provider: 'claude', configDir: null, createdAt: 0, login: expired, ...over.acct_default_claude },
  { id: 'acct_q7m2k9xz', label: 'Default Claude (previous account)', provider: 'claude', configDir: '/home/.claude-accounts/acct_ha39e3yp', createdAt: 2, ...over.acct_q7m2k9xz },
] as AccountProfile[]
const dirs = [{ id: 'acct_ndv5k5nc', label: 'Claude MAX2 (previous account)' }, { id: 'acct_default_claude', label: 'Default Claude' }, { id: 'acct_q7m2k9xz', label: 'Default Claude (previous account)' }]
const chips: AccountChipsSnapshot = { planUsageEnabled: true, chips: [
  { id: 'acct_ndv5k5nc', label: 'Claude MAX2 (previous account)', isDefault: false, identity: 'verified', fpShort: '5m24', sameAs: null, quota: null, workers: { live: 3, working: 1 }, email: 'login1@example.com', dirs } as AccountChip,
] }
const plan = (over: SignInPlans = {}): SignInPlans => ({
  acct_ndv5k5nc: { folder: '~/.claude-accounts/acct_4rkyog6b', stopped: [] },
  acct_default_claude: { folder: '~/.claude', stopped: [] },
  acct_q7m2k9xz: { folder: '~/.claude-accounts/acct_ha39e3yp', stopped: [] },
  ...over,
})

function mock(snapshot: AccountsSnapshot, plans: SignInPlans) {
  const api = {
    list: vi.fn(async () => ({ ok: true, snapshot })),
    chips: vi.fn(async () => chips),
    onChanged: vi.fn(() => () => undefined),
    capacity: vi.fn(async () => null),
    droppedMoves: vi.fn(async () => []),
    autoSwitch: { get: vi.fn(async () => ({ enabled: false, profileIds: [], thresholdPercent: 95 })) },
    openLogin: vi.fn(async () => ({ ok: true, snapshot, tabId: 'tab-9', paneId: 'pane-9', existing: false })),
    resign: vi.fn(async () => ({ ok: true, snapshot, tabId: 'tab-re', paneId: 'pane-re', existing: false })),
    renewLogin: vi.fn(async () => ({ ok: true, snapshot, tabId: 'tab-renew', paneId: 'pane-renew', existing: false })),
    signInPlans: vi.fn(async () => plans),
  }
  ;(window as unknown as { workspace: unknown }).workspace = {
    accounts: api,
    getPath: async () => '/home',
    claudePlanUsageStatus: async () => ({ enabled: true, install: 'installed', chained: false }),
    agentPanes: async () => [],
  }
  useDomainStore.getState().setDomains([{ id: 'dom', name: 'D', projectPath: '/d', isActive: true, trashedAt: null } as Domain])
  return api
}
afterEach(() => { __resetAgentPaneStates?.(); useDomainStore.getState().setDomains([]); delete (window as unknown as { workspace?: unknown }).workspace })
const row = async () => (await screen.findByText('login1@example.com')).closest('li')!

it('730: with ~/.claude expired, Sign in again renews ~/.claude in place, never a fresh folder for the first profile with a path', async () => {
  const api = mock({ defaultId: 'acct_q7m2k9xz', profiles: profiles() }, plan({ acct_default_claude: { folder: '~/.claude', stopped: [{ folder: '~/.claude', count: 1 }] } }))
  render(<AccountsSettings />)
  fireEvent.click(within(await row()).getByRole('button', { name: 'Sign in again' }))
  await waitFor(() => expect(api.renewLogin).toHaveBeenCalledWith({ id: 'acct_default_claude', cwd: '/d', domainId: 'dom' }))
  expect(api.resign).not.toHaveBeenCalled()
  // Every stopped agent uses the folder it signs in: nothing to add.
  expect(within(await row()).queryByRole('note')).toBeNull()
})

it('730: agents stopped in a folder the button does not sign in are named in one line', async () => {
  // Two expired folders: the button takes the one with the most agents stopped; the other folder's agent is said.
  mock({ defaultId: 'acct_q7m2k9xz', profiles: profiles({ acct_ndv5k5nc: { login: { dir: '/home/.claude-accounts/acct_4rkyog6b', stopAt: STOP, reason: 'time-limit' } } }) }, plan({
    acct_default_claude: { folder: '~/.claude', stopped: [{ folder: '~/.claude', count: 2 }] },
    acct_ndv5k5nc: { folder: '~/.claude-accounts/acct_4rkyog6b', stopped: [{ folder: '~/.claude-accounts/acct_4rkyog6b', count: 1 }] },
  }))
  render(<AccountsSettings />)
  await waitFor(async () => expect(within(await row()).getByRole('note').textContent).toBe('This signs in ~/.claude; 1 agent uses ~/.claude-accounts/acct_4rkyog6b.'))
})

it('730: a re-sign signs in a new folder; agents still running in the old folder are said', async () => {
  // Nothing recorded expired (Health counts no evidence from a process in a folder the profile no longer uses), but
  // two agents launched before the re-sign are stopped in the profile's previous folder.
  const api = mock({ defaultId: 'acct_q7m2k9xz', profiles: profiles({ acct_default_claude: { login: undefined } }) }, plan({
    acct_ndv5k5nc: { folder: '~/.claude-accounts/acct_4rkyog6b', stopped: [{ folder: '~/.claude-accounts/acct_ndv5k5nc', count: 2 }] },
  }))
  render(<AccountsSettings />)
  await waitFor(async () => expect(within(await row()).getByRole('note').textContent).toBe('This signs in a new folder; 2 agents use ~/.claude-accounts/acct_ndv5k5nc.'))
  fireEvent.click(within(await row()).getByRole('button', { name: 'Sign in again' }))
  await waitFor(() => expect(api.resign).toHaveBeenCalledWith({ id: 'acct_ndv5k5nc', cwd: '/d', domainId: 'dom' }))
  expect(api.renewLogin).not.toHaveBeenCalled()
})

it('730 r2: a row whose only folder is the built-in default gets the sign-in button once that folder\'s sign-in ran out', async () => {
  const only = { id: 'acct_default_claude', label: 'Default Claude', isDefault: true, identity: 'verified', fpShort: '5m24', sameAs: null, quota: null, workers: { live: 1, working: 0 }, email: 'solo@example.com' } as AccountChip
  const one = (login?: AccountProfile['login']) => ({ defaultId: 'acct_default_claude', profiles: [{ id: 'acct_default_claude', label: 'Default Claude', provider: 'claude', configDir: null, createdAt: 0, ...(login ? { login } : {}) }] as AccountProfile[] })
  const api = mock(one(expired), { acct_default_claude: { folder: '~/.claude', stopped: [{ folder: '~/.claude', count: 1 }] } })
  api.chips.mockResolvedValue({ planUsageEnabled: true, chips: [only] })
  const view = render(<AccountsSettings />)
  const solo = async () => (await screen.findByText('solo@example.com')).closest('li')!
  fireEvent.click(within(await solo()).getByRole('button', { name: 'Sign in again' }))
  await waitFor(() => expect(api.renewLogin).toHaveBeenCalledWith({ id: 'acct_default_claude', cwd: '/d', domainId: 'dom' }))
  view.unmount()
  // Working, it has none, as before (the built-in default signs in through Claude itself).
  const api2 = mock(one(), {})
  api2.chips.mockResolvedValue({ planUsageEnabled: true, chips: [only] })
  render(<AccountsSettings />)
  expect(within(await solo()).queryByRole('button', { name: /Sign in/ })).toBeNull()
})
