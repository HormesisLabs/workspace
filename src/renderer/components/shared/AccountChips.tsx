import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { DEFAULT_CLAUDE_ACCOUNT_ID, type AccountCapacity, type AccountChip, type AccountChipsSnapshot, type CapacitySnapshot, type PlacementStatus } from '../../../shared/accounts'
import { closeWhenHidden, fullName, publishFoldAccounts, shortName, type FoldAccount } from './accounts-fold'
import type { AgentPaneRow } from '../../stores/agentPaneStates'
import { quotaLeft, quotaLevel } from './ThroughputInstruments'
import { capacityGaugeText, gaugeAge } from '../../../shared/capacity-gauge'
import { openAccountsSettings } from './accountsEvents'
import { fableLeftPercent, fableLeftText, fableShareDetail, fableShareLevel, type FableShare } from '../../../shared/fable-share'
import { chipDashWhy, chipFableText, chipIssue, chipLoginLine, chipLabel, chipLeftText, chipName, chipPercentText, chipResetText, chipTone, chipTooltip, isGeneratedLabel, levelOf, untilText, wallText, windowOf, type ChipIssue } from './statusbar-v2-model'
import { SignInKeyIcon, UsageUnreadIcon } from './Icons'
import { ProviderMark } from './ProviderMark'
import { moveAllWithConfirm } from '../../lib/move-agent'
import './AccountChips.css'

/**
 * Per-account status-bar chips, statusbar-v2 (tmp/next165/capacity/STATUSBAR-BRIEF.md):
 * ONE chip per Claude account, reading
 * [Claude mark] name · week bar · "18% left · ↻ 2 d 14 h" · agent count. 264: the name is the local part (whole email
 * on hover, and on the chip when two accounts share it); colour = chipTone (red only when the week is actually low).
 * 201 (founder: "we need to display mail for the different provider accounts"): the whole email, not its local
 * part — two accounts on one person's name differ only after the @. Cut at the end, whole in the hover.
 * Click → the account's capacity panel: gauges with resets, burn, wall in words,
 * Move all agents to…, Set as default. The level is a colour and a hover word,
 * never a paragraph (judge 43847bd3: "text about tight vs not tight pollutes").
 *
 * Data rules stay (docs/reviews/0913/PROVIDER-CAPACITY-AND-ACCOUNT-ROUTING.md §10):
 * the percentage is only ever Claude Code's own reading; identity is a hash in
 * main; the email is display-only from the identity file. A profile with no
 * live account (not signed in, nothing on it) is not a chip. No timer: refetch
 * on the shared 2 s pane poll when something account-related changed.
 */

/** Shared with the throughput chip: one rounding, one set of thresholds. */
export { quotaLeft, quotaLevel }

export function formatReset(epochSeconds: number | null, now: number = Date.now()): string | null {
  if (epochSeconds == null) return null
  const d = new Date(epochSeconds * 1000)
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return d.getTime() - now < 24 * 3600_000 ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`
}

/** "4h" / "23h" for a wall under a day. */
export function shortWall(wallAt: number, now = Date.now()): string {
  const h = Math.max(0, Math.round((wallAt - now) / 3600_000))
  return h < 1 ? '<1h' : `${h}h`
}

/** A chip exists for an account that is signed in somewhere or has agents; a bare, never-signed-in profile is Settings' business. */
export function isLiveAccount(chip: AccountChip): boolean {
  return chip.identity !== 'signed-out' || chip.workers.live > 0 || chip.quota !== null
}

export function AgentGlyph() {
  return <svg className="account-chip-glyph" viewBox="0 0 12 12" width="10" height="10" aria-hidden><circle cx="6" cy="4" r="2.4" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M1.8 11c.5-2.4 2-3.6 4.2-3.6s3.7 1.2 4.2 3.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
}

/** 511 S4: the chip the next spread worker goes to carries this mark (its why in the chip's hover). */
export function NextGlyph() {
  return <svg className="account-chip-glyph" viewBox="0 0 12 12" width="10" height="10" aria-hidden><path d="M2 6h7M6 2.5 9.5 6 6 9.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
}

/** 511 S4: the chip is this account (any of its profile folders). */
export const chipOwns = (chip: AccountChip, id: string): boolean => chip.id === id || !!chip.dirs?.some((d) => d.id === id)

/** 511 S4: the panel's spread line; null while spread is off (nothing to say). */
export function spreadLine(spread: PlacementStatus | null, chips: AccountChip[]): { text: string; why?: string } | null {
  if (!spread?.on) return null
  if (!spread.next) return { text: 'Spread on · no account has room now; new workers start on the usual account' }
  const to = chips.find((c) => chipOwns(c, spread.next!.id))
  return { text: `Spread on · next worker → ${to ? chipLabel(to, chips.filter((c) => c !== to)) : spread.next.id}`, why: spread.next.why }
}

function Chip({ chip, others, capacity, onChanged, next, spread }: { chip: AccountChip; others: AccountChip[]; capacity: AccountCapacity | null; onChanged: () => void; next?: string | null; spread?: { text: string; why?: string } | null }) {
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState({ left: 8, bottom: 44 })
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const id = useId()
  const now = Date.now()
  const week = windowOf(chip, 'seven_day')
  const tone = chipTone(chip)
  const title = next ? `${chipTooltip(chip, now)} · spread on: the next worker starts here (${next})` : chipTooltip(chip, now)
  const reset = chipResetText(chip, now)
  useEffect(() => {
    if (!open) return
    const position = () => {
      const rect = trigger.current?.getBoundingClientRect()
      if (rect) setAnchor({ left: Math.max(8, Math.min(rect.left, window.innerWidth - 388)), bottom: Math.max(8, window.innerHeight - rect.top + 8) })
    }
    position(); panel.current?.focus()
    const dismiss = (e: MouseEvent) => { const t = e.target as Node; if (!trigger.current?.contains(t) && !panel.current?.contains(t)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false); trigger.current?.focus() } }
    document.addEventListener('mousedown', dismiss); document.addEventListener('keydown', key); window.addEventListener('resize', position)
    // 444 r2 (ruling 1): the accounts fold (a narrower bar) → this chip is hidden: close, the focus to the fold chip.
    const hidden = trigger.current ? closeWhenHidden(trigger.current, () => panel.current, () => setOpen(false)) : null
    return () => { document.removeEventListener('mousedown', dismiss); document.removeEventListener('keydown', key); window.removeEventListener('resize', position); hidden?.() }
  }, [open])
  return (
    <span className="account-chip-slot">
      <button ref={trigger} type="button" className="account-chip" data-stale={chip.quota?.stale || undefined} data-capacity={tone} data-identity={chip.identity} data-grouped={chip.dirs && chip.dirs.length > 1 || undefined} data-usage-error={chip.usageError || undefined} aria-label={title} title={title}
        aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? id : undefined} onClick={() => setOpen((v) => !v)}>
        {chip.isDefault && <span className="account-chip-default" aria-hidden />}
        <ProviderMark provider="claude" className="account-chip-mark" />
        <span className="account-chip-name" data-short={shortName(chipLabel(chip, others))}><span className="account-chip-name-full">{chipLabel(chip, others)}</span></span>
        {/* 485 A6 (AUDIT.md): no reading → the chip is the mark and the name, never an empty bar and "—"; why is in its
            hover (chipTooltip's "week: …"). A usage error keeps its words. No live agents → no "0". */}
        {week && <span className="account-chip-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(week.leftPercent)} aria-label={`${Math.round(week.leftPercent)}% of the week left`}>
          <span className="account-chip-fill" style={{ width: `${Math.max(0, Math.min(100, week.leftPercent))}%` }} />
        </span>}
        {(week || chipIssue(chip)) && <ChipLeft pct={chipPercentText(chip)} why={chipDashWhy(chip)} reset={reset} issue={chipIssue(chip)} />}
        {chipFableText(chip) && <span className="account-chip-fable" data-level={fableShareLevel(chip.capacity?.fable)} title={fableShareDetail(chip.capacity?.fable) ?? undefined}>{chipFableText(chip)}</span>}
        {chip.workers.live > 0 && <span className="account-chip-agents"><AgentGlyph />{chip.workers.live}</span>}
        {next && <span className="account-chip-next"><NextGlyph /></span>}
      </button>
      {open && createPortal(
        <div ref={panel} id={id} role="dialog" aria-label={`${chipName(chip)} capacity`} tabIndex={-1} className="account-panel" style={{ left: anchor.left, bottom: anchor.bottom }}>
          <AccountPanel chip={chip} others={others} capacity={capacity} spread={spread} onClose={() => { setOpen(false); trigger.current?.focus() }} onChanged={onChanged} />
        </div>, document.body)}
    </span>
  )
}

/**
 * 264: "93% left" and the reset in two lengths; the status bar's fit steps pick the short one, then drop it
 * (statusbar-fit.ts). A "—" carries why in its own hover. 510 r3 (founder, card a19d7128): no usage to show for a
 * reason (`chipIssue`) is an icon in the %'s place, its sentence and what to do in its label and hover, never words on
 * the chip, so an unreadable account is never wider than one showing "93% left".
 */
export function ChipLeft({ pct, why, reset, issue }: { pct: string; why?: string | null; reset?: { long: string; short: string } | null; issue?: ChipIssue | null }) {
  if (issue) {
    const Glyph = issue === 'sign-in' ? SignInKeyIcon : UsageUnreadIcon
    return <span className="account-chip-left"><span className="account-chip-issue" data-issue={issue} title={why ?? pct}><Glyph size="xs" label={why ?? pct} /></span></span>
  }
  return (
    <span className="account-chip-left">
      <span className="account-chip-pct" title={why ?? undefined}>{pct.endsWith(' left') ? <>{pct.slice(0, -5)}<span className="account-chip-pct-word"> left</span></> : pct}</span>
      {reset && <span className="account-chip-time"><span className="account-chip-time-long"> · {reset.long}</span><span className="account-chip-time-short"> · {reset.short}</span></span>}
    </span>
  )
}

/** The account's capacity panel — the status-bar popover, and the row body in Settings → Accounts (`compact`). */
export function AccountPanel({ chip, others, capacity, onClose, onChanged, compact, spread }: { chip: AccountChip; others: AccountChip[]; capacity: AccountCapacity | null; onClose?: () => void; onChanged: () => void; compact?: boolean; spread?: { text: string; why?: string } | null }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [pickTarget, setPickTarget] = useState(false)
  const [clockTick, setClockTick] = useState(0)
  const now = Date.now()
  const week = windowOf(chip, 'seven_day'), five = windowOf(chip, 'five_hour')
  const gauge = capacity?.gauge
  // An open panel ages even when there are no agent-state changes. Wake exactly at a known reset/stale boundary.
  useEffect(() => {
    if (!gauge) return
    const boundaries = [gauge.weekResetsAt, gauge.fiveHourResetsAt, gauge.observedAt === null ? null : gauge.observedAt + 3600_001]
      .filter((at): at is number => at !== null && at > now)
    const timer = setTimeout(() => setClockTick((tick) => tick + 1), Math.min(60_000, ...boundaries.map((at) => at - now)))
    return () => clearTimeout(timer)
  }, [gauge, clockTick, now])
  const resetSince = (reset: number | null | undefined, left: number | null | undefined) => left != null && reset != null && reset <= now ? reset : null
  const weekResetSince = resetSince(gauge?.weekResetsAt, capacity?.weekLeftPercent), fiveResetSince = resetSince(gauge?.fiveHourResetsAt, capacity?.fiveHourLeftPercent)
  const level = levelOf(chip)
  const wall = wallText(capacity ? capacity.wallAt : chip.capacity?.wallAt ?? null, now)
  const burn = capacity ? capacity.burn.pctPerHour60 : chip.capacity?.pctPerHour ?? null
  const budget = capacity ? capacity.budget.tokens : chip.capacity?.budgetTokens ?? null
  const api = window.workspace?.accounts
  const setDefault = async () => {
    if (!api) return
    setBusy('default')
    try { const r = await api.setDefault(chip.id); setNote(r.ok ? `${chipName(chip)} is the default for new agents` : r.error); if (r.ok) onChanged() } finally { setBusy(null) }
  }
  const moveAll = async (to: AccountChip) => {
    if (!api?.moveAllWhenIdle) return
    setBusy('move'); setPickTarget(false)
    try {
      // 606: one question for the batch: the low-credit OK when the target is under the line, else the plain one.
      const r = await moveAllWithConfirm(chip.id, { id: to.id, label: chipName(to) }, chip.workers.live)
      if (!r) return
      setNote(r.ok ? `${r.queued} queued for their next idle moment${r.moved ? `, ${r.moved} moved now` : ''}${r.failed.length ? `, ${r.failed.length} could not: ${r.failed[0].error}` : ''}` : r.error ?? 'could not queue the moves')
      onChanged()
    } finally { setBusy(null) }
  }
  return (
    <div className="account-panel-body" data-compact={compact || undefined}>
      {!compact && (
        <div className="account-panel-head">
          <strong className="account-panel-email" title={chip.email ?? chip.label}>{chip.email ?? chip.label}</strong>
          <span className="account-panel-level" data-capacity={level} title={chipTooltip(chip, now)}>{level}</span>
          {onClose && <button type="button" className="account-panel-close" aria-label="Close" onClick={onClose}>✕</button>}
        </div>
      )}
      {!compact && <p className="account-panel-sub">{[chip.plan, chip.isDefault ? 'default for new agents' : null, chip.dirs && chip.dirs.length > 1 ? `${chip.dirs.length} profile folders` : null].filter(Boolean).join(' · ') || 'Claude account'}</p>}
      <Gauge label="Week" w={gauge ? weekResetSince !== null ? 100 : capacity!.weekLeftPercent : week ? week.leftPercent : null} level={chipTone(chip)} reset={gauge ? gauge.weekResetsAt === null ? null : gauge.weekResetsAt / 1000 : week?.resetsAt ?? null} resetSince={weekResetSince} now={now} />
      <Gauge label="5-hour" w={gauge ? fiveResetSince !== null ? 100 : capacity!.fiveHourLeftPercent : five ? five.leftPercent : null} level={five && five.leftPercent < 10 ? 'tight' : 'normal'} reset={gauge ? gauge.fiveHourResetsAt === null ? null : gauge.fiveHourResetsAt / 1000 : five?.resetsAt ?? null} resetSince={fiveResetSince} now={now} />
      {fableOf(capacity, chip) && <FableGauge fable={fableOf(capacity, chip)!} now={now} />}
      {gauge && <p className="account-panel-sub">{capacityGaugeText(gauge, now, false)}</p>}
      {chipIssue(chip) && <p className="account-panel-sub" data-issue={chipIssue(chip)}>{chipDashWhy(chip)}</p>}
      {chipLoginLine(chip) && <p className="account-panel-sub account-panel-login" data-issue="login">{chipLoginLine(chip)}</p>}
      {spread && <p className="account-panel-sub account-panel-spread" title={spread.why}>{spread.text}</p>}
      <p className="account-panel-kv">
        <span>burn <b>{burn === null ? '—' : `${burn.toFixed(1)} %/h`}</b></span>
        <span>wall <b>{wall ?? (burn ? 'resets first' : '—')}</b></span>
        {budget !== null && <span>budget <b>~{fmtTokens(budget)}</b>/week (est.)</span>}
        <span>agents <b>{chip.workers.live}</b> · {chip.workers.working} working</span>
      </p>
      <div className="account-panel-actions">
        <button type="button" disabled={!!busy || others.length === 0 || chip.workers.live === 0} title={others.length === 0 ? 'No other account to move to' : chip.workers.live === 0 ? 'No agents on this account' : 'Queue a move-when-idle for every agent on this account'} onClick={() => setPickTarget((v) => !v)}>Move all agents to… ▾</button>
        {pickTarget && others.map((o) => <button key={o.id} type="button" className="account-panel-target" onClick={() => void moveAll(o)}>→ {chipName(o)} ({chipLeftText(o, now)})</button>)}
        <button type="button" className="account-panel-quiet" disabled={!!busy || chip.isDefault} title={chip.isDefault ? 'Already the default for new agents' : 'New agents start on this account'} onClick={() => void setDefault()}>{chip.isDefault ? 'Default' : 'Set as default'}</button>
        {!compact && <button type="button" className="account-panel-quiet" onClick={() => { onClose?.(); openAccountsSettings() }}>Settings → Accounts</button>}
      </div>
      {note && <p className="account-panel-note" role="status">{note}</p>}
    </div>
  )
}

const fableOf = (capacity: AccountCapacity | null, chip: AccountChip): FableShare | null => {
  const fable = capacity?.fable ?? chip.capacity?.fable ?? null
  return fable?.fableSharePercent == null ? null : fable
}

/** 576/700: like Week and 5-hour, the bar shows what is LEFT of the Fable allowance; an empty bar is the 50 % line. */
function FableGauge({ fable, now }: { fable: FableShare; now: number }) {
  const level = fableShareLevel(fable)
  const until = untilText(fable.resetsAt === null ? null : fable.resetsAt / 1000, now)
  const left = fableLeftPercent(fable) ?? 0
  const text = fableLeftText(fable)
  const est = fable.source === 'estimate'
  return (
    <div className="account-gauge" data-capacity={level === 'red' ? 'tight' : level === 'amber' ? 'watch' : 'normal'} data-stale={fable.stale || undefined} data-testid="account-fable-gauge" title={fableShareDetail(fable) ?? undefined}>
      <span className="account-gauge-label">Fable</span>
      <span className="account-gauge-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={left} aria-label={`Fable: ${text!.replace(' %', '%')} left${est ? ' (estimate)' : ''}`}><span className="account-gauge-fill" style={{ width: `${Math.max(0, Math.min(100, left))}%` }} /></span>
      <span className="account-gauge-text">{text} left{est ? ' · estimate, low confidence' : until ? ` · ↻ ${until}` : ''}</span>
    </div>
  )
}

function Gauge({ label, w, level, reset, resetSince, now }: { label: string; w: number | null; level: 'normal' | 'watch' | 'tight' | 'wall'; reset: number | null; resetSince?: number | null; now: number }) {
  const until = untilText(reset, now)
  return (
    <div className="account-gauge" data-capacity={level}>
      <span className="account-gauge-label">{label}</span>
      <span className="account-gauge-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={w ?? undefined} aria-label={`${label}: ${w === null ? 'no reading' : `${Math.round(w)}% left`}`}><span className="account-gauge-fill" style={{ width: `${w === null ? 0 : Math.max(0, Math.min(100, w))}%` }} /></span>
      <span className="account-gauge-text">{w === null ? 'unknown' : `${Math.round(w)} % left`}{resetSince != null ? ` · reset since ${gaugeAge(resetSince, now)}` : reset !== null && reset * 1000 > now && until ? ` · ↻ ${formatReset(reset, now)} (${until})` : ''}</span>
    </div>
  )
}

/** An agent as the fold popover names it. */
export const agentName = (r: AgentPaneRow): string => r.displayName || r.agentIdentity?.name || r.title

/** 444: a Claude account as the fold chip and its popover show it; its agents are the panes on any of its folders. */
export function claudeFoldAccount(chip: AccountChip, others: AccountChip[], rows: readonly AgentPaneRow[]): FoldAccount {
  const week = windowOf(chip, 'seven_day')
  const folders = new Set(chip.dirs?.map((d) => d.id) ?? [chip.id])
  const agents = rows.filter((r) => r.provider !== 'codex' && r.provider !== 'antigravity' && folders.has(r.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID)).map(agentName)
  return {
    key: `claude:${chip.id}`, provider: 'claude', name: chipLabel(chip, others), full: fullName(isGeneratedLabel(chip.label) ? null : chipLabel(chip, others), chip.email ?? chip.label),
    left: week ? Math.round(week.leftPercent) : null, pct: chipPercentText(chip), tone: chipTone(chip), stale: !!chip.quota?.stale,
    reset: week ? formatReset(week.resetsAt) : null,
    agents,
    ...(chipFableText(chip) ? { fable: chipFableText(chip)!, fableLevel: fableShareLevel(chip.capacity?.fable) } : {}),
    ...(!chip.isDefault && chip.workers.live === 0 && !agents.length ? { idle: true } : {}),
    ...(chipIssue(chip) ? { issue: chipIssue(chip)!, why: chipDashWhy(chip) } : {}),
  }
}

export function fmtTokens(n: number): string { return n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(0)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(0)}k` : String(Math.round(n)) }

export function AccountChips({ rows }: { rows: readonly AgentPaneRow[] }) {
  const [snap, setSnap] = useState<AccountChipsSnapshot | null>(null)
  const [capacity, setCapacity] = useState<CapacitySnapshot | null>(null)
  const [spread, setSpread] = useState<PlacementStatus | null>(null)
  const [tick, setTick] = useState(0)
  const key = useMemo(
    () => JSON.stringify(rows.filter((r) => r.provider === 'claude').map((r) => [r.accountProfileId ?? null, r.nativeSessionId ?? null, r.state, r.activity?.throughput?.quota?.observedAt ?? null])),
    [rows],
  )
  useEffect(() => {
    const onFocus = () => setTick((n) => n + 1)
    window.addEventListener('focus', onFocus)
    const off = window.workspace?.accounts?.onChanged?.(() => setTick((n) => n + 1))
    return () => { window.removeEventListener('focus', onFocus); off?.() }
  }, [])
  useEffect(() => {
    let live = true
    window.workspace?.accounts?.chips?.().then((s) => { if (live) setSnap(s) }).catch(() => undefined)
    window.workspace?.accounts?.capacity?.().then((c) => { if (live) setCapacity(c) }).catch(() => undefined)
    window.workspace?.accounts?.placement?.status?.().then((p) => { if (live) setSpread(p) }).catch(() => undefined)
    return () => { live = false }
  }, [key, tick])

  const chips = snap?.chips.filter(isLiveAccount) ?? []
  // 444: the same accounts, for the fold chip (accounts-fold.ts).
  useEffect(() => { publishFoldAccounts('claude', chips.map((chip) => claudeFoldAccount(chip, chips.filter((c) => c.id !== chip.id), rows))) })
  useEffect(() => () => publishFoldAccounts('claude', []), [])
  if (!chips.length) return null
  return (
    <div className="account-chips" role="group" aria-label="Claude accounts">
      {chips.map((chip) => <Chip key={chip.id} chip={chip} others={chips.filter((c) => c.id !== chip.id)} capacity={capacity?.accounts.find((a) => a.profileIds.includes(chip.id)) ?? null} onChanged={() => setTick((n) => n + 1)}
        next={spread?.on && spread.next && chipOwns(chip, spread.next.id) ? spread.next.why : null} spread={spreadLine(spread, chips)} />)}
    </div>
  )
}
