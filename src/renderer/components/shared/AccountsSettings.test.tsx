import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccountsSettings, accountRows, signInProject } from './AccountsSettings'
import { useDomainStore } from '../../stores/domainStore'
import type { Domain } from '../../../shared/types'
import type { AccountChip, AccountChipsSnapshot, AccountsSnapshot } from '../../../shared/accounts'
import { __resetAgentPaneStates } from '../../stores/agentPaneStates'

const reset = Math.floor(Date.now() / 1000) + 3600
const quota = (left: number): AccountChip['quota'] => {
  const w = { kind: 'seven_day' as const, usedPercent: 100 - left, leftPercent: left, resetsAt: reset, expired: false }
  return { observedAt: Date.now(), stale: false, windows: [w], binding: w }
}
const chip = (id: string, over: Partial<AccountChip>): AccountChip => ({ id, label: id, isDefault: false, identity: 'verified', fpShort: 'abcd', sameAs: null, quota: null, workers: { live: 0, working: 0 }, ...over })

const snapshot: AccountsSnapshot = {
  defaultId: 'acct_default_claude',
  profiles: [
    { id: 'acct_default_claude', label: 'Default Claude', provider: 'claude', configDir: null, createdAt: 0 },
    { id: 'acct_bbbbbbbb', label: 'Client Max', provider: 'claude', configDir: '/b', createdAt: 1 },
    { id: 'acct_cccccccc', label: 'Old copy of Client', provider: 'claude', configDir: '/c', createdAt: 2 },
  ],
}

function mock(opts: { snapshot?: AccountsSnapshot; chips: AccountChipsSnapshot; panes?: unknown[]; dropped?: unknown[] }) {
  const api = {
    list: vi.fn(async () => ({ ok: true, snapshot: opts.snapshot ?? snapshot })),
    chips: vi.fn(async () => opts.chips),
    rename: vi.fn(async (id: string, label: string) => ({ ok: true, snapshot: { ...(opts.snapshot ?? snapshot), profiles: (opts.snapshot ?? snapshot).profiles.map((p) => (p.id === id ? { ...p, label } : p)) } })),
    acceptIdentity: vi.fn(async () => ({ ok: true, snapshot })),
    setDefault: vi.fn(async () => ({ ok: true, snapshot })),
    create: vi.fn(),
    openLogin: vi.fn(async () => ({ ok: true, snapshot, tabId: 'tab-9', paneId: 'pane-9', existing: false })),
    moveAgent: vi.fn(async () => ({ ok: true, paneId: 'p1', from: 'a', to: 'b', copied: 1, notice: '' })),
    onChanged: vi.fn(() => () => undefined),
    capacity: vi.fn(async () => null),
    droppedMoves: vi.fn(async () => opts.dropped ?? []),
    autoSwitch: { get: vi.fn(async () => ({ enabled: false, profileIds: [], thresholdPercent: 95 })) },
    add: vi.fn(async () => ({ ok: true, snapshot, tabId: 'tab-add', paneId: 'pane-add', existing: false })),
    resign: vi.fn(async () => ({ ok: true, snapshot, tabId: 'tab-re', paneId: 'pane-re', existing: false })),
    remove: vi.fn(async () => ({ ok: true, snapshot })),
    moveAllWhenIdle: vi.fn(async () => ({ ok: true, queued: 2, moved: 0, failed: [] })),
    moveAgentWhenIdle: vi.fn(async () => ({ ok: true, queued: true })),
  }
  ;(window as unknown as { workspace: unknown }).workspace = {
    accounts: api,
    getPath: async () => '/home',
    claudePlanUsageStatus: async () => ({ enabled: true, install: 'installed', chained: false }),
    agentPanes: async () => opts.panes ?? [],
  }
  return api
}
afterEach(() => { __resetAgentPaneStates?.(); delete (window as unknown as { workspace?: unknown }).workspace })

describe('accountRows', () => {
  it('one row per real account: duplicate fingerprints merge, the freshest quota wins, default carries', () => {
    // The chips are already one per ACCOUNT (main groups directories by the live sign-in); rows follow them.
    const rows = accountRows({ ...snapshot, defaultId: 'acct_cccccccc' }, { planUsageEnabled: true, chips: [
      chip('acct_default_claude', {}),
      chip('acct_bbbbbbbb', { identity: 'verified', dirs: [{ id: 'acct_bbbbbbbb', label: 'Client Max' }, { id: 'acct_cccccccc', label: 'Old copy of Client' }], quota: { ...quota(35)!, observedAt: Date.now() + 1000 } }),
    ] })
    expect(rows.map((r) => [r.label, r.profileIds.length, r.isDefault, r.identity])).toEqual([
      ['Default Claude', 1, false, 'verified'],
      ['Client Max', 2, true, 'verified'],
    ])
    expect(rows[1].alsoLabels).toEqual(['Old copy of Client'])
    expect(rows[1].quota?.binding?.leftPercent).toBe(35)
  })
})

describe('signInProject', () => {
  it('prefers the project on screen, else the first live one, else none', () => {
    localStorage.setItem('workspace.activeDomainId', 'b')
    const d = (id: string, over: Partial<Domain> = {}) => ({ id, isActive: true, trashedAt: null, ...over }) as Domain
    expect(signInProject([d('a'), d('b')])?.id).toBe('b')
    expect(signInProject([d('a'), d('b', { trashedAt: 'x' })])?.id).toBe('a')
    expect(signInProject([d('x', { isActive: false })])).toBeNull()
    localStorage.removeItem('workspace.activeDomainId')
  })
})

describe('AccountsSettings (statusbar-v2 Part 2 + 3: one row per account by email; add, choose, move, re-sign, remove)', () => {
  it('a row per account headed by the email + plan + level; profiles are a detail; the summary says where new agents go; agents listed on click; per-agent move', async () => {
    const api = mock({
      snapshot: { ...snapshot, profiles: snapshot.profiles.slice(0, 2) },
      chips: { planUsageEnabled: true, chips: [
        chip('acct_default_claude', { email: 'alexmo@example.com', plan: 'Claude Max', isDefault: true, quota: quota(11), workers: { live: 2, working: 1 }, capacityLevel: { level: 'tight', why: '120 % projected', rotated: 3, paused: false, laneHold: true } }),
        chip('acct_bbbbbbbb', { email: 'moss@example.com', quota: quota(80) }),
      ] },
      panes: [
        { sessionId: 's1', tabId: 't', paneId: 'p1', projectId: null, projectName: 'HW', title: 'Orchestrator', state: 'idle', provider: 'claude', accountProfileId: 'acct_default_claude', pendingMove: { toId: 'acct_bbbbbbbb', toLabel: 'Client Max', requestedAt: 1, expiresAt: 2, requestedBy: 'human', status: 'pending' } },
        { sessionId: 's2', tabId: 't', paneId: 'p2', projectId: null, projectName: 'HW', title: 'Worker', state: 'working', provider: 'claude', accountProfileId: 'acct_default_claude' },
      ],
      dropped: [{ paneId: 'p9', title: 'Old worker', fromId: 'acct_default_claude', toId: 'acct_bbbbbbbb', toLabel: 'Client Max', reason: 'transcript missing', at: 1 }],
    })
    render(<AccountsSettings />)
    expect(await screen.findByText('alexmo@example.com')).toBeTruthy()
    expect(screen.getByText('moss@example.com')).toBeTruthy()
    expect(screen.queryByText('Default Claude', { selector: '.accounts-row-email' })).toBeNull(); expect(screen.queryByText('Client Max', { selector: '.accounts-row-email' })).toBeNull()
    expect(screen.getByText(/Week left across accounts/).textContent).toMatch(/46 %/)
    expect(screen.getByText(/New agents →/).textContent).toMatch(/alexmo/)
    expect(screen.getByText(/Auto-switch/).textContent).toMatch(/off/)
    const row = screen.getByText('alexmo@example.com').closest('li')!
    expect(within(row).getByText('tight')).toBeTruthy()
    expect(row.querySelector('.accounts-row-profiles')?.textContent).toMatch(/1 profile: Default Claude/)
    expect(within(row).getByRole('meter', { name: /Week: 11% left/ })).toBeTruthy()
    expect(row.querySelector('.accounts-row-moves')?.textContent).toMatch(/1 agent waiting to move to Client Max.*Old worker failed: transcript missing/)
    fireEvent.click(within(row).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(api.moveAgentWhenIdle).toHaveBeenCalledWith('p9', 'acct_bbbbbbbb', { confirmLowQuota: undefined })) // 606: through lib/move-agent (low-credit dialog)
    fireEvent.click(within(row).getByRole('button', { name: /2 agents/ }))
    const list = screen.getByRole('list', { name: 'Agents on Default Claude' })
    expect(within(list).getByText('Orchestrator')).toBeTruthy()
    fireEvent.click(within(list).getAllByRole('button', { name: 'Move → moss' })[0])
    await waitFor(() => expect(api.moveAgent).toHaveBeenCalledWith('p1', 'acct_bbbbbbbb', undefined))
    expect(document.body.textContent).not.toMatch(/⚙|fingerprint|\(previous account\)/)
    expect(document.body.textContent).not.toMatch(/no new lane starts on it/) // judge 43847bd3: no level prose in the rows
  })

  it('a profile that is not signed in says so with a Sign in button; Sign in goes to its pane; Add account = a fresh folder', async () => {
    const api = mock({
      snapshot: { ...snapshot, profiles: snapshot.profiles.slice(0, 2), pendingDefaultId: 'acct_bbbbbbbb' },
      chips: { planUsageEnabled: true, chips: [chip('acct_default_claude', { email: 'alexmo@example.com' }), chip('acct_bbbbbbbb', { identity: 'signed-out' })] },
    })
    const onLeave = vi.fn()
    const nav = vi.fn()
    window.addEventListener('workspace-navigate', nav)
    useDomainStore.getState().setDomains([
      { id: 'dom-first', name: 'First', projectPath: '/first', isActive: true, trashedAt: null } as Domain,
      { id: 'dom-shown', name: 'Shown', projectPath: '/shown', isActive: true, trashedAt: null } as Domain,
    ])
    localStorage.setItem('workspace.activeDomainId', 'dom-shown')
    render(<AccountsSettings onLeave={onLeave} />)
    const row = (await screen.findByText('Not signed in')).closest('li')!
    expect(within(row).getByText(/profile “Client Max” · no account on it/)).toBeTruthy()
    expect(within(row).getByText('default after sign-in')).toBeTruthy()
    fireEvent.click(within(row).getByRole('button', { name: 'Sign in' }))
    await waitFor(() => expect(onLeave).toHaveBeenCalled())
    expect(api.openLogin).toHaveBeenCalledWith({ id: 'acct_bbbbbbbb', cwd: '/shown', domainId: 'dom-shown' })
    expect((nav.mock.calls[0][0] as CustomEvent).detail).toMatchObject({ tabId: 'tab-9', paneId: 'pane-9', domainId: 'dom-shown' })
    fireEvent.click(screen.getByRole('button', { name: 'Add account' }))
    await waitFor(() => expect(api.add).toHaveBeenCalledWith({ cwd: '/shown', domainId: 'dom-shown' }))
    localStorage.removeItem('workspace.activeDomainId')
    useDomainStore.getState().setDomains([])
    window.removeEventListener('workspace-navigate', nav)
  })

  it('Sign in again = re-sign in a fresh folder; Remove profile confirms and is refused for the default; Accept new sign-in stays', async () => {
    const api = mock({ snapshot: { ...snapshot, profiles: snapshot.profiles.slice(0, 2) }, chips: { planUsageEnabled: true, chips: [chip('acct_default_claude', { email: 'alexmo@example.com', isDefault: true }), chip('acct_bbbbbbbb', { email: 'moss@example.com', identity: 'changed' })] } })
    useDomainStore.getState().setDomains([{ id: 'dom', name: 'D', projectPath: '/d', isActive: true, trashedAt: null } as Domain])
    render(<AccountsSettings />)
    const row = (await screen.findByText('moss@example.com')).closest('li')!
    fireEvent.click(within(row).getByRole('button', { name: 'Sign in again' }))
    await waitFor(() => expect(api.resign).toHaveBeenCalledWith({ id: 'acct_bbbbbbbb', cwd: '/d', domainId: 'dom' }))
    const confirm = vi.fn(() => true); (window as unknown as { confirm: unknown }).confirm = confirm
    fireEvent.click(within(row).getByRole('button', { name: 'Remove profile' }))
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith('acct_bbbbbbbb'))
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/nothing on disk is deleted/))
    const def = screen.getByText('alexmo@example.com').closest('li')!
    expect(within(def).queryByRole('button', { name: /Remove profile/ })).toBeNull() // the built-in default has no folder to remove
    fireEvent.click(within(row).getByRole('button', { name: 'Accept new sign-in' }))
    await waitFor(() => expect(api.acceptIdentity).toHaveBeenCalledWith('acct_bbbbbbbb'))
    useDomainStore.getState().setDomains([])
  })

  it('accounts-auto: shows Claude folders found on this Mac with sign-in state and duplicates, and imports one in place', async () => {
    const api = mock({ snapshot: { ...snapshot, profiles: snapshot.profiles.slice(0, 1) }, chips: { planUsageEnabled: true, chips: [chip('acct_default_claude', {})] } })
    const found = [
      { dir: '/Users/me/.claude-work', name: 'claude-work', source: 'home', state: 'signed-in', fpShort: 'zt53', sameAs: null, duplicateOfFound: null },
      { dir: '/Users/me/.claude-copy', name: 'claude-copy', source: 'running-process', state: 'signed-in', fpShort: 'zt53', sameAs: null, duplicateOfFound: 'claude-work' },
      { dir: '/Users/me/.claude-old', name: 'claude-old', source: 'home', state: 'signed-out', fpShort: null, sameAs: null, duplicateOfFound: null },
    ]
    const discover = vi.fn(async () => found)
    const importFound = vi.fn(async () => ({ ok: true, snapshot, attributed: 2 }))
    Object.assign(window.workspace.accounts, { discover, importFound })
    render(<AccountsSettings />)
    const section = await screen.findByLabelText('Found on this Mac')
    expect(within(section).getAllByText('✓ zt53')).toHaveLength(2)
    expect(within(section).getByText('⇄ same as claude-work')).toBeTruthy()
    expect(within(section).getByText('⚙ running')).toBeTruthy()
    expect(within(section).getByText('⊘')).toBeTruthy()
    fireEvent.click(within(section).getAllByRole('button', { name: 'Import' })[0])
    await waitFor(() => expect(importFound).toHaveBeenCalledWith('/Users/me/.claude-work'))
    expect(await screen.findByText(/Imported claude-work · 2 running agents now shown on it/)).toBeTruthy()
    expect(api.list).toHaveBeenCalled()
  })

  it('only the default account: says so and offers Add account', async () => {
    mock({ snapshot: { ...snapshot, profiles: snapshot.profiles.slice(0, 1) }, chips: { planUsageEnabled: false, chips: [chip('acct_default_claude', {})] } })
    render(<AccountsSettings />)
    expect(await screen.findByText(/Only your default Claude account is set up/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add account' })).toBeTruthy()
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('302 r2 (PM ruling F3): the add-account step says exactly what adding an account copies, beside the button', async () => {
    mock({ snapshot: { ...snapshot, profiles: snapshot.profiles.slice(0, 1) }, chips: { planUsageEnabled: false, chips: [chip('acct_default_claude', {})] } })
    render(<AccountsSettings />)
    const add = await screen.findByRole('button', { name: 'Add account' })
    // The ruling's words, literally (tmp/next191/302-accounts-public/RULING-F3.md), not the constant: the copy may not drift.
    const line = screen.getByText("Workspace never reads, copies or sends your Claude login. When you add an account, your MCP server settings (including their keys) are copied into that account's local profile on your machine, so your tools keep working there. Nothing leaves your machine.")
    expect(line.closest('.accounts-settings-add')).toBe(add.closest('.accounts-settings-add'))
    expect(screen.getAllByText(/your MCP server settings \(including their keys\)/)).toHaveLength(1)
  })
})

describe('Claude account counts and unknown readings', () => {
  it('excludes a working Codex pane even if it carries the same synthetic profile ID; missing quota is not exhausted quota', async () => {
    const panes = [
      { sessionId: 'claude-idle', tabId: 't', paneId: 'claude-idle', projectId: null, projectName: 'Fixture', title: 'Idle Claude', state: 'idle', provider: 'claude', accountProfileId: 'acct_default_claude' },
      { sessionId: 'codex-working', tabId: 't', paneId: 'codex-working', projectId: null, projectName: 'Fixture', title: 'Working Codex', state: 'working', provider: 'codex', accountProfileId: 'acct_default_claude' },
      { sessionId: 'other-claude', tabId: 't', paneId: 'other-claude', projectId: null, projectName: 'Fixture', title: 'Other Claude', state: 'working', provider: 'claude', accountProfileId: 'acct_bbbbbbbb' },
    ]
    const api = mock({ panes, chips: { planUsageEnabled: true, chips: [
      chip('acct_default_claude', { email: 'unknown@example.test', workers: { live: 1, working: 0 } }),
      chip('acct_bbbbbbbb', { email: 'exhausted@example.test', quota: quota(0), workers: { live: 1, working: 1 } }),
    ] } })
    render(<AccountsSettings />)
    const unknown = (await screen.findByText('unknown@example.test')).closest('li')!
    const exhausted = (await screen.findByText('exhausted@example.test')).closest('li')!
    await waitFor(() => expect(within(unknown).getByRole('button', { name: /1 agent/ })).not.toBeDisabled())
    expect(within(unknown).getByRole('meter', { name: 'Week: no reading' })).not.toHaveAttribute('aria-valuenow')
    expect(within(exhausted).getByRole('meter', { name: 'Week: 0% left' })).toHaveAttribute('aria-valuenow', '0')
    expect(unknown.querySelector('.account-panel-kv')).toHaveTextContent('agents 1 · 0 working')
    fireEvent.click(within(unknown).getByRole('button', { name: /1 agent/ }))
    expect(within(unknown).getByText('Idle Claude')).toBeTruthy()
    expect(within(unknown).queryByText('Working Codex')).toBeNull()
    expect(within(unknown).queryByText('Other Claude')).toBeNull()
    for (const action of [api.setDefault, api.openLogin, api.resign, api.remove, api.moveAgent, api.moveAllWhenIdle]) expect(action).not.toHaveBeenCalled()
  })
})

it('349 F3: the summary excludes stale and reset-expired windows', async () => {
 const stale=quota(2)!;stale.stale=true
 const expired=quota(10)!;expired.windows[0].expired=true
 mock({ chips: { planUsageEnabled:true, chips:[
  chip('acct_default_claude',{quota:stale}),chip('acct_bbbbbbbb',{quota:quota(80)}),chip('acct_cccccccc',{quota:expired}),
 ] } })
 render(<AccountsSettings />)
 await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Week left across accounts 80 %'))
})
