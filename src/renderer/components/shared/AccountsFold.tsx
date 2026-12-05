import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { closeWhenHidden, mostUrgent, shortName, useFoldAccounts, type FoldAccount } from './accounts-fold'
import { ChipLeft } from './AccountChips'
import { openAccountsSettings } from './accountsEvents'
import { ProviderMark } from './ProviderMark'
import './AccountChips.css'

/**
 * 444 (founder, 18 Oct: the chips were cut, "can't see all the accounts used"; rulings 2–3, the agent's addition): when the
 * account chips don't all fit (statusbar-fit.ts, the accounts' fold steps f1–min), they fold into this ONE chip: "Accounts · N", then the most
 * urgent account — its provider mark, its name and its % — so the lowest is never the one out of sight. Click → every
 * account: mark, whole name, % left, reset, the agents on it. Hidden (display: none) at every other fit level.
 */
export function AccountsFold() {
  const accounts = useFoldAccounts()
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState({ left: 8, bottom: 44 })
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const id = useId()
  useEffect(() => {
    if (!open) return
    const position = () => {
      const rect = trigger.current?.getBoundingClientRect()
      if (rect) setAnchor({ left: Math.max(8, Math.min(rect.left, window.innerWidth - 428)), bottom: Math.max(8, window.innerHeight - rect.top + 8) })
    }
    position(); panel.current?.focus()
    const dismiss = (e: MouseEvent) => { const t = e.target as Node; if (!trigger.current?.contains(t) && !panel.current?.contains(t)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false); trigger.current?.focus() } }
    document.addEventListener('mousedown', dismiss); document.addEventListener('keydown', key); window.addEventListener('resize', position)
    // r2 (ruling 1): the accounts unfold (a wider bar) → this chip is hidden: close, the focus to the chips.
    const hidden = trigger.current ? closeWhenHidden(trigger.current, () => panel.current, () => setOpen(false)) : null
    return () => { document.removeEventListener('mousedown', dismiss); document.removeEventListener('keydown', key); window.removeEventListener('resize', position); hidden?.() }
  }, [open])
  const urgent = mostUrgent(accounts)
  // One account is its own chip: nothing to fold (the CSS folds only where this chip exists).
  if (!urgent || accounts.length < 2) return null
  // 510: an idle account heads it only when every account is idle (mostUrgent).
  const title = `Accounts · ${accounts.length} — lowest${urgent.idle ? '' : ' in use'}: ${urgent.full} · ${urgent.pct}`
  const listed = [...accounts].sort((a, b) => (a.left ?? Infinity) - (b.left ?? Infinity))
  return (
    <span className="account-chip-slot accounts-fold-slot">
      <button ref={trigger} type="button" className="account-chip accounts-fold" data-capacity={urgent.tone} data-stale={urgent.stale || undefined} aria-label={title} title={title}
        aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? id : undefined} onClick={() => setOpen((v) => !v)}>
        <span className="accounts-fold-word">Accounts · {accounts.length}</span>
        <ProviderMark provider={urgent.provider} className="account-chip-mark" />
        <span className="account-chip-name accounts-fold-name" data-short={shortName(urgent.name)}><span className="account-chip-name-full">{urgent.name}</span></span>
        <ChipLeft pct={urgent.pct} why={urgent.why} issue={urgent.issue} />
        {/* Narrow bars (fit step f2+): "Accounts · N" gives way to "+N" — the other accounts — after the urgent one. */}
        <span className="accounts-fold-more">+{accounts.length - 1}</span>
      </button>
      {open && createPortal(
        <div ref={panel} id={id} role="dialog" aria-label={`Accounts · ${accounts.length}`} tabIndex={-1} className="account-panel accounts-fold-panel" style={{ left: anchor.left, bottom: anchor.bottom }}>
          <div className="account-panel-head">
            <strong className="account-panel-email">Accounts · {accounts.length}</strong>
            <button type="button" className="account-panel-close" aria-label="Close" onClick={() => { setOpen(false); trigger.current?.focus() }}>✕</button>
          </div>
          <ul className="accounts-fold-list">
            {listed.map((a) => <FoldRow key={a.key} account={a} urgent={a === urgent} />)}
          </ul>
          <div className="account-panel-actions">
            <button type="button" className="account-panel-quiet" onClick={() => { setOpen(false); openAccountsSettings() }}>Settings → Accounts</button>
          </div>
        </div>, document.body)}
    </span>
  )
}

function FoldRow({ account: a, urgent }: { account: FoldAccount; urgent: boolean }) {
  const shown = a.agents.slice(0, 4)
  return (
    <li className="accounts-fold-row" data-capacity={a.tone} data-stale={a.stale || undefined} data-urgent={urgent || undefined} data-fable={a.fable ? '' : undefined}>
      <ProviderMark provider={a.provider} className="account-chip-mark" />
      <span className="accounts-fold-who">
        <b>{a.name}</b>
        {a.full && a.full !== a.name && <span className="accounts-fold-full" title={a.full}>{a.full}</span>}
      </span>
      <span className="accounts-fold-pct">{a.pct}</span>
      <span className="accounts-fold-reset">{a.reset ? `↻ ${a.reset}` : ''}</span>
      {a.fable && <span className="account-chip-fable accounts-fold-fable" data-level={a.fableLevel}>{a.fable}</span>}
      <span className="accounts-fold-agents" title={a.agents.join(', ') || undefined}>
        {a.agents.length ? `${a.agents.length} agent${a.agents.length === 1 ? '' : 's'}: ${shown.join(', ')}${a.agents.length > shown.length ? `, +${a.agents.length - shown.length}` : ''}` : 'no agents'}
      </span>
    </li>
  )
}
