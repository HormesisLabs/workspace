import { creditsText } from '../../../shared/codex-credits'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CodexUsageHome, CodexUsageSnapshot } from '../../../shared/codex-usage'
import type { AgentPaneRow } from '../../stores/agentPaneStates'
import { AgentGlyph, ChipLeft, agentName, formatReset } from './AccountChips'
import { closeWhenHidden, publishFoldAccounts, shortName, type FoldAccount } from './accounts-fold'
import { quotaLeft } from './ThroughputInstruments'
import { UNKNOWN_WHY, ageText, codexAccountText, codexChipView, levelFor, windowName } from './codex-usage-model'
import { untilText } from './statusbar-v2-model'
import { ProviderMark } from './ProviderMark'
import './AccountChips.css'

/**
 * Codex plan usage beside the Claude account chips (lane 191): account-level,
 * from the newest rollout under each Codex home — present with no Codex pane
 * open. Same chip, bar and colours as a Claude account; click for every window
 * with % used and reset. Refetch every 30 s (main only stats files and reads
 * appended bytes), on focus, and as soon as a Codex pane reports a new quota.
 */

const POLL_MS = 30_000

/** Workspace's Codex agents on a home: all of them on the home panes run on (`agentsHere`, main), none on any other. */
export function codexAgents(rows: readonly AgentPaneRow[], home: Pick<CodexUsageHome, 'agentsHere'>): { live: number; working: number } {
  const codex = home.agentsHere ? rows.filter((r) => r.provider === 'codex') : []
  return { live: codex.length, working: codex.filter((r) => r.state === 'working').length }
}

/** "2 Codex agents, 1 working". */
export function codexAgentsText({ live, working }: { live: number; working: number }): string {
  return `${live} Codex agent${live === 1 ? '' : 's'}, ${working} working`
}

/** 264: the chip's short name — an email's local part, like the Claude chips; "ChatGPT login" and the like stay whole. */
export function codexShortName(account: string): string {
  return account.includes('@') ? account.split('@')[0] || account : account
}

/** 444: a Codex home as the fold chip and its popover show it (the tightest window's % and reset, as the chip). */
export function codexFoldAccount(home: CodexUsageHome, now: number, agents: readonly AgentPaneRow[]): FoldAccount {
  const view = codexChipView(home, now)
  const account = codexAccountText(home.login)
  const r = home.reading
  const live = r.ok ? r.windows.filter((w) => !w.expired) : []
  const tight = live.length ? live.reduce((a, b) => (quotaLeft(b) < quotaLeft(a) ? b : a)) : null
  return {
    key: `codex:${home.dir}`, provider: 'codex', name: account ? codexShortName(account) : view.name, full: account ? `Codex · ${account}` : `Codex · ${home.dir}`,
    left: view.leftPercent, pct: view.pct, tone: view.level, stale: view.stale, reset: tight?.resetsAt != null ? formatReset(tight.resetsAt, now) : null,
    agents: agents.map(agentName),
  }
}

function CodexChip({ home, now, agents }: { home: CodexUsageHome; now: number; agents: { live: number; working: number } | null }) {
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState({ left: 8, bottom: 44 })
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const id = useId()
  const view = codexChipView(home, now)
  // 206: the account, as `codex login status` says it (the email, else "ChatGPT login"); the mark says "Codex".
  const account = codexAccountText(home.login)
  const title = `${account ? `Codex · ${account} · ` : ''}${view.title}${agents ? ` · ${codexAgentsText(agents)}` : ''}`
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
  const r = home.reading
  return (
    <span className="account-chip-slot">
      <button ref={trigger} type="button" className="account-chip codex-usage-chip" data-capacity={view.level} data-stale={view.stale || undefined} aria-label={title} title={title}
        aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? id : undefined} onClick={() => setOpen((v) => !v)}>
        <ProviderMark provider="codex" className="account-chip-mark" />
        {/* The account when known; else the default home's name is just "codex" (the mark says it), a second home keeps its name. */}
        {account ? <span className="account-chip-name" data-short={shortName(codexShortName(account))}><span className="account-chip-name-full">{codexShortName(account)}</span></span> : home.label !== 'codex' && <span className="account-chip-name" data-short={shortName(view.name)}><span className="account-chip-name-full">{view.name}</span></span>}
        {/* 485 A6: no reading → mark and name only; "usage unknown: why" is in the chip's hover. No live agents → no "0". */}
        {view.leftPercent !== null && <span className="account-chip-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={view.leftPercent} aria-label={`${view.leftPercent}% of Codex's tightest window left`}>
          <span className="account-chip-fill" style={{ width: `${view.leftPercent}%` }} />
        </span>}
        {view.leftPercent !== null && <ChipLeft pct={view.pct} why={r.ok ? null : `usage unknown: ${UNKNOWN_WHY[r.why]}`} reset={view.tail ? { long: view.tail, short: view.tail } : null} />}
        {!!agents?.live && <span className="account-chip-agents"><AgentGlyph />{agents.live}</span>}
      </button>
      {open && createPortal(
        <div ref={panel} id={id} role="dialog" aria-label={`${view.name} usage`} tabIndex={-1} className="account-panel" style={{ left: anchor.left, bottom: anchor.bottom }}>
          <div className="account-panel-head">
            <strong className="account-panel-email">{account ? `Codex · ${account}` : view.name}</strong>
            {r.ok && <span className="account-panel-level" data-capacity={view.stale ? undefined : view.level} data-stale={view.stale || undefined}>{view.stale ? 'stale' : view.onCredits ? 'running on credits' : view.level}</span>}
            <button type="button" className="account-panel-close" aria-label="Close" onClick={() => { setOpen(false); trigger.current?.focus() }}>✕</button>
          </div>
          <p className="account-panel-sub">{[r.ok ? r.planType : null, home.dir, r.ok ? `${r.stale ? 'as of' : 'read'} ${ageText(now - r.observedAt)}${r.stale ? ' — not current' : ''}` : null].filter(Boolean).join(' · ')}</p>
          {r.ok ? r.windows.map((w, i) => {
            const left = quotaLeft(w), until = untilText(w.resetsAt, now)
            return (
              <div key={i} className="account-gauge" data-capacity={w.expired || view.stale ? undefined : view.onCredits ? 'normal' : levelFor(left)} data-stale={w.expired || view.stale || undefined}>
                <span className="account-gauge-label">{windowName(w.windowMinutes)}</span>
                <span className="account-gauge-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={w.expired ? undefined : left} aria-label={`${windowName(w.windowMinutes)}: ${w.expired ? 'window reset, no reading since' : `${left}% left`}`}><span className="account-gauge-fill" style={{ width: `${w.expired ? 0 : left}%` }} /></span>
                <span className="account-gauge-text">{w.expired ? 'reset — no reading since' : `${left}% left · ${Math.round(w.usedPercent)}% used`}{!w.expired && w.resetsAt !== null && until ? ` · ↻ ${formatReset(w.resetsAt, now)} (${until})` : ''}</span>
              </div>
            )
          }) : <p className="account-panel-note">Usage unknown — {UNKNOWN_WHY[r.why]}.</p>}
          {r.ok && creditsText(r.credits) && <p className="account-panel-sub">{creditsText(r.credits)}{view.onCredits ? ' · running on credits' : ''}</p>}
          <p className="account-panel-note">From Codex's own session logs (<code>rate_limits</code>), a field OpenAI does not document. Usage from another Mac or the web shows only after Codex here runs a turn.</p>
        </div>, document.body)}
    </span>
  )
}

export function CodexUsageChips({ rows }: { rows: readonly AgentPaneRow[] }) {
  const [snap, setSnap] = useState<CodexUsageSnapshot | null>(null)
  const [tick, setTick] = useState(0)
  // A Codex pane that just reported a new quota means a new record on disk: fetch now, not at the next poll.
  const key = useMemo(() => JSON.stringify(rows.filter((r) => r.provider === 'codex').map((r) => r.activity?.throughput?.quota?.observedAt ?? null)), [rows])
  useEffect(() => {
    const bump = () => setTick((n) => n + 1)
    const timer = window.setInterval(bump, POLL_MS)
    window.addEventListener('focus', bump)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', bump) }
  }, [])
  useEffect(() => {
    let live = true
    window.workspace?.codexUsage?.().then((s) => { if (live) setSnap(s) }).catch(() => undefined)
    return () => { live = false }
  }, [key, tick])
  // 444: the same accounts, for the fold chip (accounts-fold.ts).
  useEffect(() => { publishFoldAccounts('codex', (snap?.homes ?? []).map((h) => codexFoldAccount(h, Date.now(), h.agentsHere === undefined ? [] : h.agentsHere ? rows.filter((r) => r.provider === 'codex') : []))) })
  useEffect(() => () => publishFoldAccounts('codex', []), [])
  if (!snap?.homes.length) return null
  const now = Date.now()
  return (
    <div className="account-chips codex-usage-chips" role="group" aria-label="Codex usage">
      {snap.homes.map((h) => <CodexChip key={h.dir} home={h} now={now} agents={h.agentsHere === undefined ? null : codexAgents(rows, h)} />)}
    </div>
  )
}
