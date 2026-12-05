import { capacityGaugeText } from '../../../shared/capacity-gauge'
import { codexCapacitySummary } from '../../../shared/codex-credits'
import { useCapacitySnapshot } from '../../stores/capacityStore'
import { TranscriptArchiveHealth } from './TranscriptArchive'
import { PerfSnapshotHealth } from './PerfSnapshot'
import type { ContextCapsSnapshot } from '../../../shared/context-caps'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { clearAllKeeps, type HealthAction, type HealthActResult, type HealthFinding } from '../../../shared/workspace-health'
import { useWorkspaceHealth, workspaceHealthStore } from '../../stores/workspaceHealth'
import { formatAge } from '../../lib/format-age'
import { FEATURES } from '../../../shared/feature-flags'
import { FOLDER_TRUST_LINE } from '../../../shared/global-config-consent'
import './HealthPill.css'

/**
 * The status bar's Health pill and the panel behind it.
 *
 * Green / amber N / red N: the harness problems Workspace Health found in its
 * last evaluation (terminal budget, stuck states, blocked-on-you, graph stalls,
 * dropped handoffs, restart fallout, notification noise). Clicking opens the
 * findings with their evidence and one-click actions.
 *
 * Actions that change something are shown as a dry run first — the summary of
 * what WOULD happen — and only a second, explicit Confirm applies them. 577: an
 * action marked `oneClick` (Trust) applies on the click: its card says what it does.
 */

export const HEALTH_PANEL_ATTR = 'data-health-panel'

const INVARIANT_LABEL: Record<HealthFinding['invariant'], string> = {
  'terminal-budget': 'Terminals',
  'stuck-state': 'Stuck state',
  'blocked-on-human': 'Blocked on you',
  'graph-health': 'Graph',
  handoff: 'Handoff',
  'restart-fallout': 'Restart',
  'notification-noise': 'Notifications',
  'scratch-disk': 'Disk',
  'host-load': 'Host',
  'auto-retire': 'Retire',
  'code-signing': 'Signing',
  'account-headroom': 'Accounts',
  'context-caps': 'Context',
  'widget-sources': 'Widgets',
  'map-layout': 'Map',
  'secret-exec': 'Secret commands',
}

type Pending = { findingId: string; action: HealthAction; preview?: HealthActResult; busy?: boolean; done?: HealthActResult }

/** 579: dismissing a hung pane is a decision, not tidying: it hands the pane to the budget sweep, so it must not say Hide. */
function dismissHover(code: string): string {
  if (code === 'usage-limit-stop') return 'Dismiss this stop; only a new stop brings it back'
  if (code === 'agent-hung') return 'Leave it running. Workspace may then put it to sleep if it needs the room'
  return 'Hide this finding for a while; it comes back if it is still true'
}

function FindingCard({ f, now, pending, onAction, onConfirm, onCancel, onDismiss }: {
  f: HealthFinding
  now: number
  pending: Pending | null
  onAction: (f: HealthFinding, a: HealthAction) => void
  onConfirm: () => void
  onCancel: () => void
  onDismiss: (f: HealthFinding) => void
}) {
  const mine = pending?.findingId === f.id ? pending : null
  return (
    <li className="health-finding" data-severity={f.severity}>
      <div className="health-finding-head">
        <span aria-hidden className="health-dot" data-severity={f.severity} />
        <span className="health-finding-kind">{INVARIANT_LABEL[f.invariant]}</span>
        <span className="health-finding-age" title={`since ${new Date(f.since).toLocaleString()}`}>{formatAge(now - f.since)}</span>
      </div>
      <div className="health-finding-title">{f.title}</div>
      <p className="health-finding-detail">{f.detail}</p>
      {f.evidence.length > 0 && (
        <details className="health-evidence">
          <summary>Evidence ({f.evidence.length})</summary>
          <ul>{f.evidence.map((e, i) => <li key={i}>{e}</li>)}</ul>
        </details>
      )}
      <div className="health-actions">
        {f.actions.map((a) => (
          <button key={a.id} type="button" className="health-action" data-mutates={a.mutates || undefined}
            disabled={!!mine?.busy} onClick={() => onAction(f, a)}>
            {a.label}
          </button>
        ))}
        <button type="button" className="health-action health-action-quiet" onClick={() => onDismiss(f)} title={dismissHover(f.code)}>{f.code === 'usage-limit-stop' || f.code === 'agent-hung' ? 'Dismiss' : 'Hide'}</button>
      </div>
      {mine && (mine.preview || mine.done || mine.busy) && (
        <div className="health-preview" role="status">
          {mine.busy && <span>Working…</span>}
          {!mine.busy && mine.done && <span data-ok={mine.done.ok}>{mine.done.summary}</span>}
          {!mine.busy && !mine.done && mine.preview && (
            <>
              <span data-ok={mine.preview.ok}>{mine.preview.summary}</span>
              {mine.preview.ok && (
                <span className="health-preview-buttons">
                  <button type="button" className="health-action" data-accent onClick={onConfirm}>Confirm {mine.action.label.toLowerCase()}</button>
                  <button type="button" className="health-action health-action-quiet" onClick={onCancel}>Cancel</button>
                </span>
              )}
            </>
          )}
        </div>
      )}
    </li>
  )
}

/** 651: how long Clear all's Undo stays (paused while the pointer or keyboard focus is on it). */
export const HEALTH_UNDO_MS = 5_000

type Cleared = { ids: string[]; kept: number }

/**
 * 651 (founder, 18 Nov: "clear workspace health notifications all at once"): one click hides every row the panel lists
 * until its condition clears, with Undo for 5 s. Rows that need his own decision stay (`clearAllKeeps`). It only hides:
 * nothing runs, and the bell, Needs you and judge cards are not touched.
 */
function ClearAllBar({ findings }: { findings: HealthFinding[] }) {
  const [done, setDone] = useState<Cleared | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [held, setHeld] = useState(false)
  const remaining = useRef(HEALTH_UNDO_MS)
  useEffect(() => {
    if (!done || held || !done.ids.length) return
    const started = Date.now()
    const timer = setTimeout(() => setDone(null), remaining.current)
    return () => { clearTimeout(timer); remaining.current = Math.max(0, remaining.current - (Date.now() - started)) }
  }, [done, held])
  const api = window.workspace?.health
  const clearable = findings.filter((f) => !clearAllKeeps(f))
  const kept = findings.length - clearable.length
  const fail = (err: unknown, verb: string) => setError(`Couldn't ${verb}. ${err instanceof Error ? err.message : String(err)}`)

  const clear = async () => {
    if (!api?.clearAll) return
    setBusy(true); setError(null)
    try {
      // Every listed id: main decides what stays (`clearAllKeeps`) and says how many.
      const r = await api.clearAll(findings.map((f) => f.id))
      remaining.current = HEALTH_UNDO_MS
      setDone({ ids: r.cleared, kept: r.kept })
    } catch (err) { fail(err, 'clear the findings') } finally { setBusy(false) }
  }
  const undo = async () => {
    if (!done || !api?.restore) return
    setBusy(true); setError(null)
    try { await api.restore(done.ids); setDone(null) } catch (err) { fail(err, 'undo the clear') } finally { setBusy(false) }
  }

  if (done) {
    return (
      <div className="health-clear-bar" role="status" data-testid="health-clear-bar"
        onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)}
        onFocus={() => setHeld(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setHeld(false) }}>
        <span className="health-clear-count">
          {error ? <span data-ok="false">{error}</span> : <>
            {done.ids.length} cleared
            {done.kept > 0 && <span title="These need your decision: a limit stop, a hung agent or something waiting on you. Each keeps its own button."> · {done.kept} kept</span>}
          </>}
        </span>
        {done.ids.length > 0
          ? <button type="button" className="health-action" data-accent disabled={busy} onClick={() => void undo()}>Undo</button>
          : <button type="button" className="health-action health-action-quiet" onClick={() => setDone(null)}>OK</button>}
      </div>
    )
  }
  if (clearable.length < 2) return null
  return (
    <div className="health-clear-bar" data-testid="health-clear-bar">
      <span className="health-clear-count">{error ? <span data-ok="false">{error}</span> : `${findings.length} findings`}</span>
      <button type="button" className="health-action" disabled={busy || !api?.clearAll} onClick={() => void clear()}
        title={`Hide ${clearable.length} findings until each one clears; one that happens again comes back.${kept ? ` ${kept} that need${kept === 1 ? 's' : ''} your decision stay${kept === 1 ? 's' : ''}.` : ''}`}>
        Clear all ({clearable.length})
      </button>
    </div>
  )
}

/** Context caps (165): the five largest contexts, always visible — the fleet's shape even when nothing is over a cap. */
function ContextTop() {
  const [snap, setSnap] = useState<ContextCapsSnapshot | null>(null)
  useEffect(() => {
    let live = true
    const load = () => window.workspace?.contextCaps?.snapshot().then((s) => { if (live) setSnap(s) }).catch(() => undefined)
    void load()
    const t = setInterval(() => void load(), 60_000)
    return () => { live = false; clearInterval(t) }
  }, [])
  if (!snap || snap.top.length === 0) return null
  const k = (n: number) => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${Math.round(n / 1_000)}k` : String(n)
  return (
    <p className="health-context-top" data-testid="health-context-top">
      <span className="health-context-label">Context</span>
      {snap.top.map((t) => <span key={t.paneId} className="health-context-item" data-level={t.level} title={`${t.name}: ${k(t.contextPerTurn)} tokens per turn${t.tokensPerHour !== null ? `, ${k(t.tokensPerHour)}/h` : ''} (${t.role}${t.level !== 'ok' ? `, over ${t.level} cap` : ''})`}>{t.name.split(' — ')[0]} {k(t.contextPerTurn)}</span>)}
      {snap.proposals.length > 0 && <span className="health-context-item">{snap.proposals.length} over threshold</span>}
    </p>
  )
}

/** 545: read-only. Said only where it is true: Workspace writes no trust without the user's Allow, or in a secondary instance. */
function FolderTrustLine() {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    let live = true
    // R2: an Allow of an earlier list writes no trust, so the line would not be true there.
    void window.workspace?.settings?.getGlobalConfigConsent?.().then((s) => { if (live) setShown(s.answer === 'allowed' && !s.earlierAllow && !s.secondary) }).catch(() => {})
    return () => { live = false }
  }, [])
  return shown ? <p className="health-source-errors" data-testid="health-folder-trust">{FOLDER_TRUST_LINE}</p> : null
}

export function HealthPanel({ anchor, onClose }: { anchor: DOMRect | null; onClose: () => void }) {
  const report = useWorkspaceHealth()
  const [now, setNow] = useState(() => Date.now())
  const [pending, setPending] = useState<Pending | null>(null)
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 10_000)
    return () => clearInterval(id)
  }, [])
  const capacity = useCapacitySnapshot()
  const api = window.workspace?.health

  const run = async (findingId: string, action: HealthAction, apply: boolean, applyWith?: HealthActResult['applyWith']) => {
    if (!api) return
    setPending({ findingId, action, busy: true })
    try {
      // Confirm applies exactly what the dry run previewed.
      const result = await api.act({ findingId, actionId: action.id, apply, ...(apply && applyWith ? applyWith : {}) })
      if (action.mutates && !apply) setPending({ findingId, action, preview: result })
      else {
        setPending({ findingId, action, done: result })
        if (action.kind === 'open-pane' && result.ok) onClose()
      }
    } catch (err) {
      setPending({ findingId, action, done: { ok: false, applied: false, summary: err instanceof Error ? err.message : String(err) } })
    }
  }

  const viewportH = typeof window === 'undefined' ? 0 : window.innerHeight
  const style: React.CSSProperties = anchor ? { bottom: Math.max(8, viewportH - anchor.top + 6) } : { bottom: 52 }

  return createPortal(
    <div className="health-panel" style={style} role="dialog" aria-label="Workspace health" {...{ [HEALTH_PANEL_ATTR]: '' }}>
      <div className="health-panel-head">
        <span className="health-dot" data-severity={report.status} aria-hidden />
        <strong>Workspace health</strong>
        <span className="health-panel-meta">
          {report.evaluatedAt ? `checked ${formatAge(now - report.evaluatedAt)} ago` : 'first check pending'}
          {report.dismissed ? ` · ${report.dismissed} hidden` : ''}
        </span>
        <button type="button" className="health-action health-action-quiet" onClick={() => { void api?.refresh().then(workspaceHealthStore.set).catch(() => {}) }}>Check now</button>
        <button type="button" className="health-action health-action-quiet" aria-label="Close health panel" onClick={onClose}>✕</button>
      </div>
      <TranscriptArchiveHealth />
      {capacity?.accounts.filter(a => a.provider === 'codex').map(a => <p key={a.id} className="health-empty">{codexCapacitySummary(a, now)}{a.gauge ? ` · ${capacityGaugeText(a.gauge, now)}` : ''}</p>)}
      {report.dailyDisk && <details className="health-empty">
        <summary>Disk · {report.dailyDisk.freeBytes !== null ? `${(report.dailyDisk.freeBytes / 1e9).toFixed(1)} GB free · ` : ''}{report.dailyDisk.day}</summary>
        {report.dailyDisk.swapBytes !== null && <p>{(report.dailyDisk.swapBytes / 1e9).toFixed(1)} GB swap in use</p>}
        <p>{report.dailyDisk.snapshotBytes !== null ? `${(report.dailyDisk.snapshotBytes / 1e9).toFixed(1)} GB Time Machine local snapshots` : report.dailyDisk.snapshotNote}</p>
        {report.dailyDisk.baselineDay ? <>
          <p>Largest growth since {report.dailyDisk.baselineDay} · estimates include shared clone blocks</p>
          <ul>{report.dailyDisk.growers.map(g => <li key={g.name}>{g.name} · +{(g.bytes / 1e9).toFixed(2)} GB</li>)}</ul>
          {!report.dailyDisk.growers.length && <p>No measured growth.</p>}
        </> : <p>The next daily reading will provide a growth comparison.</p>}
        {!!report.dailyDisk.errors.length && <p>Some locations could not be measured; totals may be incomplete.</p>}
      </details>}
      {report.attention && <details className="health-empty">
        <summary>{report.attention.interrupts} interrupts · last 24 hours</summary>
        {report.attention.auditError && <p>Attention audit is incomplete; counts may be low.</p>}
        <p>{Object.entries(report.attention.channels).map(([channel, n]) => n + ' ' + channel).join(' · ')} · routed items</p>
        <p>{Object.entries(report.attention.bySource).map(([source, n]) => n + ' ' + source).join(' · ') || 'No interruptions'}</p>
        <p>{report.attention.outcomes['not-needed'] ?? 0} marked “Not a question” · {report.attention.outcomes.acted ?? 0} marked answered</p>
      </details>}
      <ClearAllBar findings={report.findings} />
      {report.findings.length === 0 ? (
        <p className="health-empty">{report.evaluatedAt ? (FEATURES.founderTools ? 'No harness problems found.' : 'No problems found.') : 'Workspace Health runs its first check shortly after launch.'}</p>
      ) : (
        <ul className="health-findings">
          {report.findings.map((f) => (
            <FindingCard key={f.id} f={f} now={now} pending={pending}
              onAction={(finding, action) => void run(finding.id, action, action.oneClick === true)}
              onConfirm={() => pending && void run(pending.findingId, pending.action, true, pending.preview?.applyWith)}
              onCancel={() => setPending(null)}
              onDismiss={(finding) => { void api?.dismiss(finding.id) }} />
          ))}
        </ul>
      )}
      {/* 381: the fleet's context sizes are the founder's capacity tooling; a public panel is host and agent health. */}
      {FEATURES.founderTools && <ContextTop />}
      {/* 487: a founder-only 30 s performance snapshot, started by its button and nothing else. */}
      {FEATURES.founderTools && <PerfSnapshotHealth />}
      <FolderTrustLine />
      {report.sourceErrors.length > 0 && <p className="health-source-errors">Partial check: {report.sourceErrors.join('; ')}</p>}
    </div>,
    document.body,
  )
}

/** 213: the Workspace pill's glyph — a pulse (the harness's health). The Host chip's is a server (`HOST_MARK`). */
export const WORKSPACE_PULSE = 'M2 12h4.5l2.5-6 5 12 2.5-6H22'

export function HealthPill() {
  const report = useWorkspaceHealth()
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null
      if (!t || btnRef.current?.contains(t) || t.closest(`[${HEALTH_PANEL_ATTR}]`)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const n = report.counts.red + report.counts.amber
  const label = report.status === 'green'
    ? 'Workspace health: no problems found'
    : `Workspace health: ${report.counts.red} red, ${report.counts.amber} amber — click for details`

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="health-pill"
        data-status={report.status}
        aria-label={label}
        title={label}
        aria-expanded={open}
        onClick={() => {
          setAnchor(btnRef.current?.getBoundingClientRect() ?? null)
          setOpen((o) => !o)
        }}
      >
        {/* 213: the harness's pulse, not a dot — beside the Host chip's machine glyph, the two never look alike. */}
        <svg aria-hidden className="health-pill-glyph" data-workspace-mark data-severity={report.status} viewBox="0 0 24 24"><path d={WORKSPACE_PULSE} /></svg>
        {/* "Workspace", not "Health" (201): beside the Host chip, it names WHOSE health — the harness's. */}
        <span className="health-pill-label">Workspace</span>
        {report.status !== 'green' && <span className="health-pill-count">{report.counts.red || n}</span>}
      </button>
      {open && <HealthPanel anchor={anchor} onClose={() => setOpen(false)} />}
    </>
  )
}
