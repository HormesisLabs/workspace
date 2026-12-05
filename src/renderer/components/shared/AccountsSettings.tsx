import { MoveAgentsDialog } from './MoveAgentsDialog'
import { useEffect, useMemo, useState } from 'react'
import type { AccountChip, AccountChipsSnapshot, AccountsResult, AccountsSnapshot, CapacitySnapshot, DiscoveredAccount, DroppedMove } from '../../../shared/accounts'
import { ACCOUNTS_PRIVACY_LINE } from '../../../shared/accounts'
import { signInPlanLine, signInTarget, type SignInPlans } from '../../../shared/sign-in-plan'
import { useSecondaryReason } from '../../lib/instance-info'
import { useAgentPaneRows, type AgentPaneRow } from '../../stores/agentPaneStates'
import { moveAgentWithConfirm, moveAgentWhenIdle } from '../../lib/move-agent'
import { useProviderOf } from '../../lib/provider-of'
import { ProviderMark } from './ProviderMark'
import { ClaudePlanUsageToggle } from './ClaudePlanUsageToggle'
import { AccountPanel, AgentGlyph } from './AccountChips'
import { chipName, levelOf, windowOf } from './statusbar-v2-model'
import { AutoSwitchSettingsPanel } from './AutoSwitchSettings'
import { TermsAutoSettingsPanel } from './TermsAutoSettings'
import { CapacityPanel } from './CapacityPanel'
import { ContextCapsPanel } from './ContextCapsPanel'
import { useDomainStore } from '../../stores/domainStore'
import type { Domain } from '../../../shared/types'
import './AccountsSettings.css'

const ACTIVE_DOMAIN_KEY = 'workspace.activeDomainId'

/** The project whose grid is on screen (App persists it), else the first live
 *  project — the grid renders tabs per project, so a sign-in pane must be in one. */
export function signInProject(domains: Domain[] = useDomainStore.getState().domains): Domain | null {
  const live = domains.filter((d) => d.isActive && !d.trashedAt)
  let active: string | null = null
  try { active = localStorage.getItem(ACTIVE_DOMAIN_KEY) } catch { /* storage unavailable */ }
  return live.find((d) => d.id === active) ?? live[0] ?? null
}

/**
 * THE Accounts surface (status bar "Accounts…" and Settings → Accounts).
 *
 * One row per REAL Claude account: profiles signed in as the same account
 * (same salted fingerprint) are merged. Each row: label, default, sign-in
 * state, % left + reset (Claude's own reading only), and the agents on it —
 * expandable, each with Move. No per-session pickers: sessions already carry
 * their account; moving happens from an agent's menu or from this list.
 */

export interface AccountRow {
  /** The primary profile (first in list order). */
  id: string
  label: string
  profileIds: string[]
  /** Other profile labels merged into this row (same account). */
  alsoLabels: string[]
  /** A Workspace-created profile (sign-in possible); the implicit default is Claude's own. */
  hasConfigDir: boolean
  isDefault: boolean
  pendingDefault: boolean
  identity: AccountChip['identity'] | 'unknown'
  canTakeWork: boolean
  quota: AccountChip['quota']
  /** statusbar-v2: the chip behind the row (email, plan, level, capacity), null before the chips load. */
  chip: AccountChip | null
  /** Profile folders behind the row (label → path; the built-in default has no path). */
  folders: Array<{ id: string; label: string; path: string | null }>
}

/** One row per ACCOUNT. The chips are already one per account (main groups directories by the live
 *  sign-in, `dirs` = every directory of that account); without chips, one row per profile. Pure, for tests. */
export function accountRows(snapshot: AccountsSnapshot, chips: AccountChipsSnapshot | null): AccountRow[] {
  const profileOf = new Map(snapshot.profiles.map((p) => [p.id, p]))
  const rows: AccountRow[] = []
  if (chips) {
    const covered = new Set<string>()
    for (const chip of chips.chips) {
      const p = profileOf.get(chip.id)
      if (!p) continue
      const dirs = chip.dirs?.length ? chip.dirs : [{ id: chip.id, label: chip.label }]
      for (const d of dirs) covered.add(d.id)
      const identity = chip.identity === 'duplicate' ? 'verified' : chip.identity
      rows.push({
        id: p.id, label: p.label,
        profileIds: dirs.map((d) => d.id),
        alsoLabels: dirs.filter((d) => d.id !== p.id).map((d) => d.label),
        hasConfigDir: !!p.configDir,
        isDefault: dirs.some((d) => d.id === snapshot.defaultId),
        pendingDefault: dirs.some((d) => d.id === snapshot.pendingDefaultId),
        identity,
        canTakeWork: !p.configDir || identity === 'verified' || identity === 'changed',
        quota: chip.quota,
        chip,
        folders: dirs.map((d) => ({ id: d.id, label: profileOf.get(d.id)?.label ?? d.label, path: profileOf.get(d.id)?.configDir ?? null })),
      })
    }
    // A profile the chips do not know yet (just created): its own row.
    for (const p of snapshot.profiles) if (!covered.has(p.id)) rows.push({ id: p.id, label: p.label, profileIds: [p.id], alsoLabels: [], hasConfigDir: !!p.configDir, isDefault: snapshot.defaultId === p.id, pendingDefault: snapshot.pendingDefaultId === p.id, identity: 'unknown', canTakeWork: !p.configDir, quota: null, chip: null, folders: [{ id: p.id, label: p.label, path: p.configDir }] })
    return rows
  }
  for (const p of snapshot.profiles) {
    rows.push({ id: p.id, label: p.label, profileIds: [p.id], alsoLabels: [], hasConfigDir: !!p.configDir, isDefault: snapshot.defaultId === p.id, pendingDefault: snapshot.pendingDefaultId === p.id, identity: 'unknown', canTakeWork: !p.configDir, quota: null, chip: null, folders: [{ id: p.id, label: p.label, path: p.configDir }] })
  }
  return rows
}

/** One line: auto-switch on/off and what it means (the switch itself is in the panel below). */
function AutoSwitchSummary() {
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => {
    let live = true
    const load = () => window.workspace.accounts.autoSwitch?.get().then((s) => { if (live) setOn(s.enabled) }).catch(() => undefined)
    void load()
    const off = window.workspace.accounts.onChanged?.(() => void load())
    return () => { live = false; off?.() }
  }, [])
  if (on === null) return null
  return <span>Auto-switch <b>{on ? 'on' : 'off'}</b> — {on ? 'idle agents leave an exhausted account for one with headroom' : 'agents stay on their account; new ones still start where there is headroom'}</span>
}


export function AccountsSettings({ onLeave, focusPlanUsage = false }: { onLeave?: () => void; focusPlanUsage?: boolean } = {}) {
  const [snapshot, setSnapshot] = useState<AccountsSnapshot | null>(null)
  const [chips, setChips] = useState<AccountChipsSnapshot | null>(null)
  const [moveAccount, setMoveAccount] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [foldersOpen, setFoldersOpen] = useState<string | null>(null)
  const [capacity, setCapacity] = useState<CapacitySnapshot | null>(null)
  const [dropped, setDropped] = useState<DroppedMove[]>([])
  const [removing, setRemoving] = useState<string | null>(null)
  const [found, setFound] = useState<DiscoveredAccount[]>([])
  /** 730: per profile, its folder and the agents stopped at a sign-in by the folder they run in. */
  const [plans, setPlans] = useState<SignInPlans | null>(null)
  const refreshFound = () =>
    window.workspace.accounts.discover?.()
      .then((f) => setFound(f))
      .catch(() => undefined)
  const paneRows = useAgentPaneRows()
  const secondaryReason = useSecondaryReason()
  const providerOf = useProviderOf()

  const refreshChips = () =>
    Promise.all([
      window.workspace.accounts.chips?.().then((s) => setChips(s)),
      window.workspace.accounts.capacity?.().then((c) => setCapacity(c)),
      window.workspace.accounts.droppedMoves?.().then((d) => setDropped(d)),
      window.workspace.accounts.signInPlans?.().then((p) => setPlans(p)),
    ]).then(() => undefined).catch(() => undefined)

  useEffect(() => {
    let live = true
    const load = () => {
      window.workspace.accounts.list()
        .then((r) => { if (live) apply(r) })
        .catch(() => { if (live) setNotice('Accounts are unavailable.') })
      void refreshChips()
      void refreshFound()
    }
    load()
    // A sign-in finishing in its pane flips the row without reopening Settings.
    const off = window.workspace.accounts.onChanged?.(load)
    return () => { live = false; off?.() }
  }, [])

  function apply(result: AccountsResult): boolean {
    if (result.ok) {
      setSnapshot(result.snapshot)
      return true
    }
    setNotice(result.error)
    return false
  }

  async function run(action: () => Promise<boolean | void>) {
    setBusy(true)
    setNotice('')
    try {
      await action()
      await refreshChips()
    } catch {
      setNotice('Something went wrong. Try again.')
    } finally {
      setBusy(false)
    }
  }

  /** Take the human to a sign-in pane: Settings is modal, so a pane opened behind it is a pane nobody sees. */
  async function goToSignIn(open: (where: { cwd: string; domainId: string }) => Promise<AccountsResult & { tabId?: string }>) {
    const project = signInProject()
    if (!project) { setNotice('Open a project first, then sign in.'); return }
    const cwd = project.projectPath || (await window.workspace.getPath('home'))
    const result = await open({ cwd, domainId: project.id })
    if (!apply(result) || !result.ok || !result.tabId) return
    window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { tabId: result.tabId, domainId: result.domainId ?? project.id, paneId: result.paneId } }))
    onLeave?.()
  }
  /** A not-signed-in profile signs in to its own (empty) folder. */
  const signIn = (id: string) => goToSignIn((where) => window.workspace.accounts.openLogin({ id, ...where }))
  /** Part 3: re-sign = a fresh folder; the profile adopts it when the identity matches, else it becomes a new account. */
  const resign = (id: string) => goToSignIn((where) => window.workspace.accounts.resign({ id, ...where }))
  /** 730: a folder whose sign-in ran out signs in again IN PLACE (~/.claude included): its stopped agents read only it. */
  const renew = (id: string) => goToSignIn((where) => window.workspace.accounts.renewLogin({ id, ...where }))
  const profileOf = (id: string) => snapshot?.profiles.find((p) => p.id === id)
  /** Part 3: add = a fresh, dedicated folder every time; nothing existing is touched. */
  const addAccount = () => goToSignIn((where) => window.workspace.accounts.add(where))

  const rows = useMemo(() => (snapshot ? accountRows(snapshot, chips) : []), [snapshot, chips])
  const agentsOn = (row: AccountRow): AgentPaneRow[] =>
    paneRows.filter((r) => r.provider === 'claude' && r.accountProfileId && row.profileIds.includes(r.accountProfileId))

  /** statusbar-v2: forget a profile folder (nothing on disk is touched); refused by main while agents run on it. */
  async function removeProfile(row: AccountRow, folder: AccountRow['folders'][number]) {
    const n = agentsOn(row).filter((a) => a.accountProfileId === folder.id).length
    if (!window.confirm(`Remove profile "${folder.label}" — Workspace forgets the folder (nothing on disk is deleted)${n ? `; its ${n} agent${n === 1 ? '' : 's'} must move first` : ''}. Continue?`)) return
    setRemoving(null)
    await run(async () => { if (apply(await window.workspace.accounts.remove(folder.id))) setNotice(`Profile "${folder.label}" removed; its folder is untouched.`) })
  }

  const liveRows = rows.filter((r) => r.chip && (r.chip.identity !== 'signed-out' || r.chip.workers.live > 0 || r.chip.quota))
  const weekLeft = liveRows.filter((r) => !r.chip?.quota?.stale).map((r) => (r.chip ? windowOf(r.chip, 'seven_day')?.leftPercent ?? null : null)).filter((x): x is number => x !== null)
  const routedTo = chips?.autoSwitchTarget ? rows.find((r) => r.id === chips.autoSwitchTarget) : rows.find((r) => r.isDefault)

  // Accounts live in the shared ~/.claude-accounts: a secondary instance (a demo) leaves them to the main Workspace (F4-r2).
  if (secondaryReason) return <section className="accounts-settings" aria-label="Accounts"><p className="instance-secondary-note">{secondaryReason}</p></section>
  return (
    <section className="accounts-settings" aria-label="Claude accounts">
      {/* statusbar-v2 §Part 2: the top summary — where things stand and where new agents go. */}
      <div className="accounts-summary" role="status">
        <span>Week left across accounts <b>{weekLeft.length ? `${Math.round(weekLeft.reduce((a, b) => a + b, 0) / weekLeft.length)} %` : '—'}</b></span>
        <span>New agents → <b>{routedTo?.chip ? chipName(routedTo.chip) : routedTo?.label ?? '—'}</b>{chips?.autoSwitchTarget ? ' (most headroom)' : ' (default)'}</span>
        <AutoSwitchSummary />
      </div>
      <button type="button" className="accounts-settings-button" onClick={() => setMoveAccount('')}>Move agents…</button>
      {moveAccount !== null && <MoveAgentsDialog account={moveAccount} onClose={() => setMoveAccount(null)} />}
      <ul className="accounts-settings-list">
        {rows.map((row) => {
          const agents = agentsOn(row)
          const chip = row.chip
          const open = expanded === row.id
          const others = rows.filter((r) => r.id !== row.id && r.canTakeWork && r.chip).map((r) => r.chip!)
          const pending = agents.filter((a) => a.pendingMove)
          const failed = dropped.filter((d) => row.profileIds.includes(d.fromId ?? '') || agents.some((a) => a.paneId === d.paneId))
          const signedIn = chip ? chip.identity === 'verified' || chip.identity === 'changed' || chip.identity === 'duplicate' : false
          const level = chip ? levelOf(chip) : 'normal'
          // 730: what the sign-in button signs in, and the one line when the agents its sign-in stopped use another folder.
          const target = signInTarget(row.folders, profileOf, signedIn, plans)
          const targetFolder = !target ? undefined : target.kind === 'fresh' ? null : plans?.[target.profileId]?.folder
          const planLine = target && targetFolder !== undefined ? signInPlanLine(targetFolder, row.profileIds.flatMap((id) => plans?.[id]?.stopped ?? [])) : null
          return (
            <li key={row.id} className="accounts-row" data-default={row.isDefault || undefined} data-capacity={level}>
              <div className="accounts-row-who">
                <div className="accounts-row-email" title={chip?.email ?? undefined}>
                  <span className="accounts-row-identity">{signedIn && chip ? (chip.email ?? row.label) : <span className="accounts-row-muted">Not signed in</span>}</span>
                  {signedIn && <span className="account-panel-level" data-capacity={level} title={`Capacity level: ${level}`}>{level}</span>}
                  {row.isDefault && <span className="account-chip-default" title="Default for new agents" aria-label="Default for new agents" />}
                  {row.pendingDefault && <span className="accounts-settings-note" title="New agents use the current default until this account is signed in">default after sign-in</span>}
                </div>
                <div className="accounts-row-plan">{signedIn ? [chip?.plan, row.isDefault ? 'default for new agents' : null].filter(Boolean).join(' · ') || 'Claude account' : `profile “${row.label}” · no account on it`}</div>
                <div className="accounts-row-profiles">
                  {row.folders.length} profile{row.folders.length === 1 ? '' : 's'}: {row.folders.map((f) => f.label).join(', ')}
                  {' · '}<button type="button" className="accounts-row-disclose" aria-expanded={foldersOpen === row.id} onClick={() => setFoldersOpen(foldersOpen === row.id ? null : row.id)}>{foldersOpen === row.id ? '▾' : '▸'} folders</button>
                </div>
                {foldersOpen === row.id && <ul className="accounts-row-folders">{row.folders.map((f) => <li key={f.id}><span>{f.label}</span> <code>{f.path ?? '~/.claude (the built-in default)'}</code></li>)}</ul>}
                {row.identity === 'changed' && <button type="button" className="accounts-settings-button" title="This folder now signs in as a different Claude account than before" disabled={busy}
                  onClick={() => run(async () => { if (apply(await window.workspace.accounts.acceptIdentity(row.id))) setNotice(`${row.label} now tracks the account signed in there.`) })}>Accept new sign-in</button>}
              </div>
              <div className="accounts-row-body">
                {chip && signedIn ? (
                  <AccountPanel chip={chip} others={others} capacity={capacity?.accounts.find((a) => a.profileIds.includes(chip.id)) ?? null} onChanged={() => { void refreshChips(); void window.workspace.accounts.list().then(apply) }} compact />
                ) : (
                  <p className="accounts-row-muted">Sign in to see its quota; nothing runs on it.</p>
                )}
                <button type="button" className="accounts-row-agents" aria-expanded={open} disabled={agents.length === 0} title={agents.length ? 'List the agents on this account' : 'No agents on this account'} onClick={() => setExpanded(open ? null : row.id)}>
                  <AgentGlyph /> {agents.length} agent{agents.length === 1 ? '' : 's'}{agents.length ? (open ? ' ▾' : ' ▸') : ''}
                </button>
                {open && (
                  <ul className="accounts-settings-agent-list" aria-label={`Agents on ${row.label}`}>
                    {agents.map((a) => (
                      <li key={a.paneId} className="accounts-settings-agent">
                        <span className="accounts-settings-agent-title" title={a.projectName ?? undefined}><ProviderMark provider={a.provider} className="pm-gap" />{a.title}</span>
                        <span className="accounts-settings-agent-state">{a.state}{a.pendingMove ? ` · moving to ${a.pendingMove.toLabel} when idle` : ''}</span>
                        {others.map((t) => <button key={t.id} type="button" className="accounts-settings-button" disabled={busy} title={`Move this agent to ${chipName(t)}, conversation intact`}
                          onClick={() => run(async () => { await moveAgentWithConfirm(a.paneId, t.id, chipName(t)) })}>Move → {chipName(t)}</button>)}
                      </li>
                    ))}
                  </ul>
                )}
                {(pending.length > 0 || failed.length > 0) && (
                  <p className="accounts-row-moves">
                    {pending.length > 0 && <b>{pending.length} agent{pending.length === 1 ? '' : 's'} waiting to move</b>}
                    {pending.length > 0 && ` to ${pending[0].pendingMove!.toLabel} at their next idle moment`}
                    {pending.length > 0 && failed.length > 0 && ' · '}
                    {failed.map((d) => <span key={d.paneId}>{providerOf(d.paneId) && <ProviderMark provider={providerOf(d.paneId)} className="pm-gap" />}{d.title} failed: {d.reason} → <button type="button" className="accounts-settings-button" disabled={busy} onClick={() => run(async () => { await moveAgentWhenIdle(d.paneId, d.toId, d.toLabel); await refreshChips() })}>Retry</button> </span>)}
                  </p>
                )}
                {planLine && <p className="accounts-row-muted" role="note">{planLine}</p>}
              </div>
              <div className="accounts-row-actions">
                <button type="button" className="accounts-settings-button" onClick={() => setMoveAccount(row.id)}>Move agents…</button>
                {target && (target.kind === 'renew'
                  ? <button type="button" className={signedIn ? 'accounts-settings-button' : 'accounts-settings-button accounts-settings-primary'} disabled={busy} title={`Sign ${targetFolder ?? 'this folder'} in again, in place: the agents its sign-in stopped carry on`} onClick={() => run(() => renew(target.profileId))}>{signedIn ? 'Sign in again' : 'Sign in'}</button>
                  : target.kind === 'fresh'
                    ? <button type="button" className="accounts-settings-button" disabled={busy} title="Sign in again in a fresh folder; this profile adopts it when it is the same account, otherwise the sign-in becomes a new account and this one is left as it is" onClick={() => run(() => resign(target.profileId))}>Sign in again</button>
                    : <button type="button" className="accounts-settings-button accounts-settings-primary" disabled={busy} title="Open the sign-in pane for this profile" onClick={() => run(() => signIn(target.profileId))}>Sign in</button>)}
                {row.folders.some((f) => f.path) && (
                  <span className="accounts-row-remove">
                    <button type="button" className="accounts-settings-button accounts-settings-quiet" disabled={busy || row.isDefault} title={row.isDefault ? 'Set another default first' : 'Forget a profile folder (nothing on disk is deleted)'} onClick={() => row.folders.filter((f) => f.path).length === 1 ? void removeProfile(row, row.folders.find((f) => f.path)!) : setRemoving(removing === row.id ? null : row.id)}>Remove profile{row.folders.filter((f) => f.path).length > 1 ? ' ▾' : ''}</button>
                    {removing === row.id && row.folders.filter((f) => f.path).map((f) => <button key={f.id} type="button" className="accounts-settings-button" onClick={() => void removeProfile(row, f)}>{f.label}</button>)}
                  </span>
                )}
              </div>
            </li>
          )
        })}
      </ul>
      {snapshot && rows.length === 1 && (
        <p className="accounts-settings-hint">Only your default Claude account is set up. Add another subscription to run agents on it.</p>
      )}
      {found.length > 0 && (
        <div className="accounts-settings-found" aria-label="Found on this Mac">
          <div className="accounts-settings-found-title">Found on this Mac</div>
          <ul className="accounts-settings-list">
            {found.map((f) => (
              <li key={f.dir} className="accounts-settings-row accounts-settings-found-row">
                <div className="accounts-settings-main">
                  <span className="accounts-settings-label" title={f.dir}>{f.name}</span>
                  <span className="accounts-settings-identity" data-identity={f.state === 'signed-in' ? 'verified' : f.state}
                    title={f.state === 'signed-in' ? `Signed in (fp ${f.fpShort})` : f.state === 'signed-out' ? 'Not signed in' : 'Could not read sign-in'}>
                    {f.state === 'signed-in' ? `✓ ${f.fpShort}` : f.state === 'signed-out' ? '⊘' : '…'}
                  </span>
                  {f.source === 'running-process' && <span className="accounts-settings-note" title="A running Claude uses this folder">⚙ running</span>}
                  {(f.sameAs || f.duplicateOfFound) && (
                    <span className="accounts-settings-note" title="The same Claude account; importing it does not add capacity">⇄ same as {f.sameAs ?? f.duplicateOfFound}</span>
                  )}
                  <button type="button" className="accounts-settings-button accounts-settings-primary" disabled={busy}
                    title={`Use ${f.dir} as an account, in place`}
                    onClick={() => run(async () => {
                      const result = await window.workspace.accounts.importFound(f.dir)
                      if (!apply(result)) return
                      setNotice(`Imported ${f.name}${result.ok && result.attributed ? ` · ${result.attributed} running agent${result.attributed === 1 ? '' : 's'} now shown on it` : ''}.`)
                      await refreshFound()
                    })}>
                    Import
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="accounts-settings-add">
        <button type="button" className="accounts-settings-button accounts-settings-primary" disabled={busy} title="Sign in to another Claude account in a fresh, dedicated folder — nothing existing is touched; it appears as its own row" onClick={() => run(addAccount)}>Add account</button>
        <span className="accounts-settings-hint">A fresh folder every time; switching is choosing: “Set as default” for new agents, “Move all agents to…” for the running ones. No /login needed after the first sign-in.</span>
        <p className="accounts-settings-hint accounts-settings-privacy">{ACCOUNTS_PRIVACY_LINE}</p>
      </div>
      <AutoSwitchSettingsPanel rows={rows} />
      <TermsAutoSettingsPanel />
      <CapacityPanel />
      <ContextCapsPanel />
      <ClaudePlanUsageToggle focusRequest={focusPlanUsage ? 1 : 0} />
      {notice && <p className="accounts-settings-notice" role="status">{notice}</p>}
    </section>
  )
}
