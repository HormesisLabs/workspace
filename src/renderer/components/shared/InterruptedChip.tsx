import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ContinueResult, InterruptedAgent } from '../../../shared/restart-resume'
import { interruptedStore, useInterruptedReport } from '../../stores/interruptedAgents'
import { formatAge } from '../../lib/format-age'
import { InterruptedIcon } from './Icons'
import { ProviderMark } from './ProviderMark'
import './InterruptedChip.css'

/**
 * The status bar's Interrupted chip and the card behind it (D38).
 *
 * The chip is the interrupted icon with its count (GUIDELINES §18: icons, not
 * sentences); it is absent when nothing was cut off. The card lists each agent
 * the restart interrupted with Continue, and Continue all. Continue goes
 * through the pane's draft inbox (WS-027): typed only into an untouched
 * composer, otherwise parked behind the pane's message chip — the row says so
 * and offers the pane instead, so you deliver or send it.
 */

export const INTERRUPTED_CARD_ATTR = 'data-interrupted-card'

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

function navigateTo(a: InterruptedAgent): void {
  window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: a.projectId ?? undefined, tabId: a.tabId, paneId: a.paneId, origin: 'interrupted' } }))
}

function Row({ a, now, busy, result, onContinue }: { a: InterruptedAgent; now: number; busy: boolean; result?: ContinueResult; onContinue: () => void }) {
  // Parked (held for the human) and queued (the inbox is delivering it) both
  // take the Continue button away: a second "continue" is never queued.
  const held = (s: string | undefined) => s === 'parked' || s === 'queued'
  const parked = held(a.continue?.status) ? a.continue! : held(result?.status) ? result! : null
  const refused = result?.status === 'refused' ? result : null
  return (
    <li className="interrupted-row" data-pane-id={a.paneId} data-parked={parked ? '' : undefined} data-continue={parked?.status}>
      <div className="interrupted-row-head">
        <InterruptedIcon size="xs" className="interrupted-glyph" aria-hidden />
        <span className="interrupted-row-title" title={a.title}><ProviderMark provider={a.kind} className="pm-gap" />{a.title}</span>
        {a.run && <span className="interrupted-row-step" title={`Step ${a.run.nodeId} of ${a.run.graph}`}>{a.run.nodeId.replace(/[_-]/g, ' ')} · {a.run.graph}</span>}
        <span className="interrupted-row-age" title={a.cutAt != null ? `cut off at ${new Date(a.cutAt).toLocaleString()}` : undefined}>{a.cutAt != null ? formatAge(now - a.cutAt) : ''}</span>
      </div>
      <p className="interrupted-row-reason">{a.reason}</p>
      <div className="interrupted-row-actions">
        {parked ? (
          <span className="interrupted-parked" role="status" data-queued={parked.status === 'queued' ? '' : undefined}>{parked.status === 'queued' ? 'Continuing — ' : ''}{parked.detail}</span>
        ) : refused ? (
          <span className="interrupted-parked" role="status" data-refused>{refused.detail}</span>
        ) : null}
        {!parked && (
          <button type="button" className="interrupted-action" data-accent disabled={busy} onClick={onContinue}>
            {busy ? 'Continuing…' : 'Continue'}
          </button>
        )}
        <button type="button" className="interrupted-action interrupted-action-quiet" onClick={() => navigateTo(a)}>Open pane</button>
      </div>
    </li>
  )
}

export function InterruptedCard({ anchor, onClose }: { anchor: DOMRect | null; onClose: () => void }) {
  const report = useInterruptedReport()
  const [now, setNow] = useState(() => Date.now())
  const [busy, setBusy] = useState<Set<string>>(() => new Set())
  const [results, setResults] = useState<Record<string, ContinueResult>>({})
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 10_000)
    return () => clearInterval(id)
  }, [])

  const mark = (ids: string[], on: boolean) => setBusy((b) => { const n = new Set(b); for (const id of ids) on ? n.add(id) : n.delete(id); return n })
  const continueOne = async (paneId: string) => {
    mark([paneId], true)
    try {
      const r = await interruptedStore.continue(paneId)
      setResults((prev) => ({ ...prev, [paneId]: r }))
    } catch (err) {
      setResults((prev) => ({ ...prev, [paneId]: { paneId, status: 'refused', detail: err instanceof Error ? err.message : String(err) } }))
    } finally { mark([paneId], false) }
  }
  const continueAll = async () => {
    const ids = report.agents.filter((a) => a.continue?.status !== 'parked' && a.continue?.status !== 'queued').map((a) => a.paneId)
    mark(ids, true)
    try {
      const rs = await interruptedStore.continueAll(ids)
      setResults((prev) => ({ ...prev, ...Object.fromEntries(rs.map((r) => [r.paneId, r])) }))
    } catch { /* the report push says what happened */ } finally { mark(ids, false) }
  }

  const viewportH = typeof window === 'undefined' ? 0 : window.innerHeight
  const style: React.CSSProperties = anchor ? { bottom: Math.max(8, viewportH - anchor.top + 6) } : { bottom: 52 }
  const n = report.agents.length
  const continuable = report.agents.filter((a) => a.continue?.status !== 'parked' && a.continue?.status !== 'queued').length
  const parked = report.agents.filter((a) => a.continue?.status === 'parked').length

  return createPortal(
    <div className="interrupted-card" style={style} role="dialog" aria-label="Interrupted agents" {...{ [INTERRUPTED_CARD_ATTR]: '' }}>
      <div className="interrupted-card-head">
        <InterruptedIcon size="sm" className="interrupted-glyph" aria-hidden />
        <span className="interrupted-card-title">{n === 0 ? 'Nothing interrupted' : `${n} interrupted by the restart${report.bootAt ? ` at ${clock(report.bootAt)}` : ''}`}</span>
        {continuable > 1 && (
          <button type="button" className="interrupted-action" data-accent disabled={busy.size > 0} onClick={() => void continueAll()} title='Type "continue" into every interrupted agent that nobody typed in since the restart; graph steps resume through their run'>
            Continue all
          </button>
        )}
        <button type="button" className="interrupted-action interrupted-action-quiet" onClick={onClose} aria-label="Close">Close</button>
      </div>
      {n === 0 ? (
        <p className="interrupted-empty">{report.scannedAt == null ? 'Checking what the restart cut off…' : 'Every agent the restart cut off has continued.'}</p>
      ) : (
        <>
          {parked > 0 && <p className="interrupted-note">{parked} parked: someone typed there, so "continue" waits behind the pane's message chip — deliver it there or send it yourself.</p>}
          <ul className="interrupted-rows">
            {report.agents.map((a) => (
              <Row key={a.paneId} a={a} now={now} busy={busy.has(a.paneId)} result={results[a.paneId]} onContinue={() => void continueOne(a.paneId)} />
            ))}
          </ul>
        </>
      )}
      {report.runs.some((r) => r.resumed.length || r.error) && (
        <details className="interrupted-runs">
          <summary>Graph runs recovered ({report.runs.filter((r) => r.recovered).length})</summary>
          <ul>{report.runs.map((r) => <li key={r.runId}>{r.graph}{r.scheduled ? ' (scheduled)' : ''}: {r.recovered ? 'recovered' : `not recovered — ${r.error ?? r.blocked}`}{r.resumed.length ? `; resumed ${r.resumed.join(', ')}` : ''}</li>)}</ul>
        </details>
      )}
    </div>,
    document.body,
  )
}

/** The status bar chip. Renders nothing while nothing is interrupted. */
export function InterruptedChip() {
  const report = useInterruptedReport()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  const n = report.agents.length
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null
      if (t?.closest(`[${INTERRUPTED_CARD_ATTR}]`) || ref.current?.contains(t)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])
  if (n === 0 && !open) return null
  // 154: while the automatic Continue works through the panes, the chip says so ("↻ 3 continuing") and
  // counts down; what is left afterwards (refused, or held behind a draft) is the plain Interrupted count.
  const continuing = (report.continuing ?? []).filter((id) => report.agents.some((a) => a.paneId === id)).length
  const label = continuing > 0 ? `${continuing} continuing after the restart` : `${n} interrupted by the restart`
  return (
    <>
      <button ref={ref} type="button" className="interrupted-chip" data-count={n} data-continuing={continuing || undefined} onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={label} title={continuing > 0 ? `${label} — ${n - continuing > 0 ? `${n - continuing} more need${n - continuing === 1 ? 's' : ''} you` : 'nothing to do'}` : `${label} — Continue`}>
        {continuing > 0
          ? <><span className="interrupted-chip-spin" aria-hidden>↻</span><span className="interrupted-chip-count">{continuing} continuing</span></>
          : <><InterruptedIcon size="xs" className="interrupted-glyph" aria-hidden /><span className="interrupted-chip-count">{n}</span></>}
      </button>
      {open && <InterruptedCard anchor={ref.current?.getBoundingClientRect() ?? null} onClose={() => setOpen(false)} />}
    </>
  )
}
