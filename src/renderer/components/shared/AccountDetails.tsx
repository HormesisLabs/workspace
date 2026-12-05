import { useEffect, useMemo, useState } from 'react'
import type { AccountDetails, AccountQuotaWindow, AccountTrendSample } from '../../../shared/accounts'
import type { AgentPaneRow } from '../../stores/agentPaneStates'
import { AgentStateDot } from './AgentStateDot'
import { quotaLeft, quotaLevel } from './ThroughputInstruments'
import { formatReset } from './AccountChips'
import type { AccountRow } from './AccountsSettings'
import './AccountDetails.css'

/**
 * One account, in detail (founder: "for each instance a details pane"). Icon
 * language: every value carries a symbol and a tooltip sentence, no prose rows.
 *   ●  default         ✓/⊘/⚠  sign-in      #  fingerprint prefix
 *   5h/7d  % left  ↻ reset  ◷ reading age   ⚙  agents   ⇄  move   → ←  moves in/out
 */

export interface AccountDetailsProps {
  row: AccountRow
  rows: AccountRow[]
  fpShort: string | null
  agents: AgentPaneRow[]
  busy: boolean
  now?: number
  onBack(): void
  onRename(label: string): void
  onMakeDefault(): void
  onSignIn(): void
  onAcceptIdentity(): void
  onMove(paneId: string, target: AccountRow): void
}

const IDENTITY_ICON: Record<AccountRow['identity'], { icon: string; text: string }> = {
  verified: { icon: '✓', text: 'Signed in' },
  duplicate: { icon: '✓', text: 'Signed in' },
  changed: { icon: '⚠', text: 'Signed in as a different account' },
  'signed-out': { icon: '⊘', text: 'Not signed in' },
  unknown: { icon: '…', text: 'Checking sign-in' },
}

export function formatAge(ms: number): string {
  if (ms < 60_000) return `${Math.max(0, Math.round(ms / 1000))}s`
  if (ms < 3600_000) return `${Math.round(ms / 60_000)}m`
  return `${Math.round(ms / 3600_000)}h`
}

/** `staleAge` set: the reading is old (the provider has not reported recently),
 *  so it is shown muted with a hatched meter, never with fresh ok/low/critical
 *  colours — same rule as the list row and the status bar. */
function WindowRow({ kind, window, staleAge }: { kind: '5h' | '7d'; window: AccountQuotaWindow | undefined; staleAge: string | null }) {
  const left = window && !window.expired ? quotaLeft(window) : null
  const reset = window ? formatReset(window.resetsAt) : null
  const name = kind === '5h' ? '5-hour window' : 'weekly window'
  const level = left === null ? 'unknown' : staleAge ? 'stale' : quotaLevel(left)
  const title = left === null
    ? `${name}: no reading`
    : `${name}: ${left}% left${reset ? `, resets ${reset}` : ''}${staleAge ? ` · last reading ${staleAge} ago` : ''}`
  return (
    <div className="account-details-window" data-level={level} title={title}>
      <span className="account-details-window-kind">{kind}</span>
      <span className="account-details-meter" role="meter" aria-label={`${name} left`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={left ?? undefined}>
        <span className="account-details-meter-fill" style={{ width: `${left ?? 0}%` }} />
      </span>
      <span className="account-details-window-left">{left === null ? '—' : `${left}%`}</span>
      <span className="account-details-window-reset">{reset ? `↻${reset}` : ''}</span>
    </div>
  )
}

/** Today's used-% for both windows as two lines (0–100 on Y, time on X). */
export function TrendLines({ samples }: { samples: AccountTrendSample[] }) {
  const paths = useMemo(() => {
    if (samples.length < 2) return null
    const t0 = samples[0].at
    const span = Math.max(1, samples[samples.length - 1].at - t0)
    const line = (pick: (s: AccountTrendSample) => number | null) => {
      let d = ''
      let pen = false
      for (const s of samples) {
        const v = pick(s)
        if (v === null) { pen = false; continue }
        d += `${pen ? 'L' : 'M'}${(2 + ((s.at - t0) / span) * 156).toFixed(1)},${(38 - (v / 100) * 36).toFixed(1)}`
        pen = true
      }
      return d
    }
    return { five: line((s) => s.fiveHourUsed), seven: line((s) => s.sevenDayUsed) }
  }, [samples])
  if (!paths) return <span className="account-details-empty" title="Not enough readings today">—</span>
  return (
    <svg className="account-details-trend" viewBox="0 0 160 40" role="img" aria-label="Used percent today, 5-hour and weekly windows">
      <path className="account-details-trend-five" d={paths.five} />
      <path className="account-details-trend-seven" d={paths.seven} />
    </svg>
  )
}

export function AccountDetailsView(props: AccountDetailsProps) {
  const { row, rows, agents, busy } = props
  const now = props.now ?? Date.now()
  const [details, setDetails] = useState<AccountDetails | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    window.workspace.accounts.details?.(row.id).then((d) => { if (live) setDetails(d) }).catch(() => undefined)
    return () => { live = false }
  }, [row.id])

  const windows = row.quota?.windows ?? []
  const byProject = useMemo(() => {
    const groups = new Map<string, AgentPaneRow[]>()
    for (const a of agents) {
      const key = a.projectName ?? '—'
      groups.set(key, [...(groups.get(key) ?? []), a])
    }
    return [...groups]
  }, [agents])
  const targets = rows.filter((r) => r.id !== row.id && r.canTakeWork)
  const labelOf = (id: string) => rows.find((r) => r.profileIds.includes(id))?.label ?? id
  const id = IDENTITY_ICON[row.identity]

  return (
    <section className="account-details" aria-label={`Account ${row.label}`}>
      <header className="account-details-header">
        <button type="button" className="account-details-back" aria-label="Back to accounts" onClick={props.onBack}>←</button>
        <span className="account-details-default" title={row.isDefault ? 'Default for new agents' : undefined} aria-label={row.isDefault ? 'Default for new agents' : undefined}>{row.isDefault ? '●' : ''}</span>
        {renaming === null ? (
          <span className="account-details-label">{row.label}</span>
        ) : (
          <form className="account-details-rename" onSubmit={(e) => { e.preventDefault(); props.onRename(renaming); setRenaming(null) }}>
            <input className="accounts-settings-input" value={renaming} maxLength={40} autoFocus aria-label={`New name for ${row.label}`}
              onChange={(e) => setRenaming(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setRenaming(null) }} />
          </form>
        )}
        <button type="button" className="accounts-settings-icon" aria-label={`Rename ${row.label}`} title="Rename" disabled={busy} onClick={() => setRenaming(row.label)}>✎</button>
        <span className="account-details-identity" data-identity={row.identity} title={id.text} aria-label={id.text}>{id.icon}</span>
        {props.fpShort && <span className="account-details-fp" title="Account fingerprint (salted, first 4)">#{props.fpShort}</span>}
      </header>

      <div className="account-details-block" aria-label="Plan windows">
        <WindowRow kind="5h" window={windows.find((w) => w.kind === 'five_hour')} staleAge={row.quota?.stale ? formatAge(now - row.quota.observedAt) : null} />
        <WindowRow kind="7d" window={windows.find((w) => w.kind === 'seven_day')} staleAge={row.quota?.stale ? formatAge(now - row.quota.observedAt) : null} />
        <span className="account-details-age" title="Age of the last reading from this account">
          ◷ {row.quota ? formatAge(now - row.quota.observedAt) : '—'}{row.quota?.stale ? ' ◌' : ''}
        </span>
      </div>

      <div className="account-details-block" aria-label="Today">
        <TrendLines samples={details?.trend ?? []} />
        <span className="account-details-legend"><i className="account-details-trend-five-key" />5h <i className="account-details-trend-seven-key" />7d</span>
      </div>

      <div className="account-details-block" aria-label={`Agents on ${row.label}`}>
        <span className="account-details-count" title="Agents on this account">⚙{agents.length}</span>
        {byProject.map(([project, list]) => (
          <div key={project} className="account-details-project">
            <div className="account-details-project-name">{project}</div>
            {list.map((a) => (
              <div key={a.paneId} className="account-details-agent">
                <AgentStateDot state={a.state} slotClassName="account-details-dot" title={a.title} />
                <span className="account-details-agent-title">{a.title}</span>
                {targets.map((t) => (
                  <button key={t.id} type="button" className="accounts-settings-button" disabled={busy} title={`Move to ${t.label}, conversation intact`}
                    onClick={() => props.onMove(a.paneId, t)}>
                    ⇄ {t.label}
                  </button>
                ))}
              </div>
            ))}
          </div>
        ))}
      </div>

      <div className="account-details-block" aria-label="Recent moves">
        {(details?.moves ?? []).length === 0 ? (
          <span className="account-details-empty" title="No moves in or out yet">⇄ —</span>
        ) : (
          (details?.moves ?? []).map((m) => {
            const into = m.toId === row.id || row.profileIds.includes(m.toId)
            return (
              <div key={`${m.at}-${m.paneId}`} className="account-details-move" title={`${into ? `Moved in from ${labelOf(m.fromId)}` : `Moved out to ${labelOf(m.toId)}`}${m.reason?.startsWith('auto') ? ' (automatic)' : ''}`}>
                <span className="account-details-move-dir">{into ? '→' : '←'}</span>
                {m.reason?.startsWith('auto') && <span className="account-details-move-auto" aria-label="automatic">⟳</span>}
                <span className="account-details-agent-title">{m.title}</span>
                <span className="account-details-move-other">{into ? labelOf(m.fromId) : labelOf(m.toId)}</span>
                <span className="account-details-move-at">{formatAge(now - m.at)}</span>
                {into && m.reason?.startsWith('auto') && agents.some((a) => a.paneId === m.paneId) && rows.find((r) => r.profileIds.includes(m.fromId)) && (
                  <button type="button" className="accounts-settings-button" disabled={busy} aria-label={`Undo: move ${m.title} back to ${labelOf(m.fromId)}`} title="Move back"
                    onClick={() => props.onMove(m.paneId, rows.find((r) => r.profileIds.includes(m.fromId))!)}>↶</button>
                )}
              </div>
            )
          })
        )}
      </div>

      <footer className="account-details-actions">
        {!row.isDefault && (
          <button type="button" className="accounts-settings-button" disabled={busy || !row.canTakeWork} title={row.canTakeWork ? 'Use for new agents' : 'Sign in first'} onClick={props.onMakeDefault}>● Default</button>
        )}
        {row.identity === 'changed' && (
          <button type="button" className="accounts-settings-button" disabled={busy} title="Accept the account now signed in here" onClick={props.onAcceptIdentity}>⚠ Accept</button>
        )}
        {row.hasConfigDir && (
          <button type="button" className="accounts-settings-button accounts-settings-primary" disabled={busy} title={row.canTakeWork ? 'Sign in again' : 'Sign in'} onClick={props.onSignIn}>⎋ Sign in</button>
        )}
      </footer>
    </section>
  )
}
