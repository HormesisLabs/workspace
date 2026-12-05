import { creditsText, runningOnCredits, capacityHasCredits } from '../../../shared/codex-credits'
import { useEffect, useState } from 'react'
import type { AccountCapacity, CapacitySnapshot } from '../../../shared/accounts'
import { capacityGaugeText } from '../../../shared/capacity-gauge'
import { fableLeftText, fableShareDetail, fableShareLevel } from '../../../shared/fable-share'
import './CapacityPanel.css'

/**
 * Capacity panel (docs/PLAN-CAPACITY.md item 5, R5a slice): per account the
 * estimated weekly budget with its band and confidence, burn rate, the wall,
 * and the brief line. Numbers come from main (accounts/capacity-host): the
 * provider's gauge regressed against the fleet's own spend — an estimate that
 * says how sure it is, never a published limit.
 */
const H = 3600_000

export function shortTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`
  return String(Math.round(n))
}

export function eta(at: number | null, now: number): string {
  if (at === null) return '—'
  const ms = at - now
  if (ms <= 0) return 'now'
  const d = Math.floor(ms / (24 * H)), h = Math.floor((ms % (24 * H)) / H), m = Math.floor((ms % H) / 60_000)
  const when = new Date(at).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })
  return `${d ? `${d} d ${h} h` : h ? `${h} h ${m} m` : `${m} m`} · ${when}`
}

export const CONFIDENCE_TEXT = { none: 'not enough samples yet', low: 'low confidence', medium: 'medium confidence', high: 'high confidence' } as const

/** "5-hour reset 05:00: predicted 24 %, gauge 26 % (−2)" — the estimate against the last reset it saw; "no reset seen yet" otherwise. */
export function checkText(a: AccountCapacity, now: number): string {
  const checks = a.checks ?? []
  if (!checks.length) return a.budget.tokens === null && (a.budget5h?.tokens ?? null) === null ? '—' : 'no reset seen yet'
  return checks.map((c) => `${c.window === 'week' ? 'weekly' : '5-hour'} reset ${new Date(c.resetAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}: predicted ${Math.round(c.predictedPercent)} %, gauge ${Math.round(c.actualPercent)} % (${c.error >= 0 ? '+' : ''}${Math.round(c.error)} pt${now - c.at > 3600_000 ? `, ${eta(now, c.at)} ago` : ''})`).join(' · ')
}

export function budgetText(a: AccountCapacity): string {
  if (a.provider === 'codex') return '—'
  const b = a.budget
  if (b.tokens === null) return `${CONFIDENCE_TEXT.none} (${b.intervals} of 6 intervals)`
  return `~${shortTokens(b.tokens)}${b.low !== null && b.high !== null ? ` (${shortTokens(b.low)}–${shortTokens(b.high)})` : b.low !== null ? ` (≥ ${shortTokens(b.low)})` : ''} · ${CONFIDENCE_TEXT[b.confidence]}${b.r2 !== null ? ` · fit ${Math.round(b.r2 * 100)} %` : ''}`
}

export function CapacityPanel({ snapshot: given, now: givenNow }: { snapshot?: CapacitySnapshot | null; now?: number } = {}) {
  const [snap, setSnap] = useState<CapacitySnapshot | null>(given ?? null)
  const [tick, setNow] = useState(() => Date.now())
  const now = givenNow ?? tick
  useEffect(() => {
    if (given) return
    let live = true
    const load = () => window.workspace.accounts.capacity?.().then((s) => { if (live) { setSnap(s); setNow(Date.now()) } }).catch(() => undefined)
    load()
    const t = setInterval(load, 60_000)
    return () => { live = false; clearInterval(t) }
  }, [given])
  if (!snap) return <section className="capacity-panel" aria-label="Capacity"><p className="capacity-hint">Reading capacity…</p></section>
  return (
    <section className="capacity-panel" aria-label="Capacity">
      <h3 className="capacity-title">Capacity</h3>
      <p className="capacity-hint">The budget behind each Claude account's weekly gauge, estimated from what its agents spent while the gauge moved (weighted tokens: input 1×, cache write 1.25×, cache read 0.1×, output 5×). Refined every 5 minutes; the band is a 95 % bootstrap over half-hour intervals. The 5-hour window gets the same model, and each estimate is checked against the last reset it saw.</p>
      {snap.accounts.some((a) => a.provider === 'codex') && <p className="capacity-hint">Codex reports its remaining quota and credits in session logs. Burn uses observations from the last hour; the wall projects that rate until reset.</p>}
      <table className="capacity-table">
        <thead>
          <tr><th scope="col">Account</th><th scope="col">Week left</th><th scope="col">Fable left</th><th scope="col">Weekly budget (est.)</th><th scope="col">5-hour budget</th><th scope="col">Burn</th><th scope="col">Wall</th><th scope="col">Tokens left</th><th scope="col">Checked</th></tr>
        </thead>
        <tbody>
          {snap.accounts.map((a) => (
            <tr key={a.id} data-testid={`capacity-${a.id}`} data-confidence={a.budget.confidence} data-provider={a.provider}>
              <th scope="row">{a.label}{a.credits && <div className="capacity-sub">{creditsText(a.credits)}</div>}{a.profileIds.length > 1 && <span className="capacity-dirs"> · {a.sameLoginAs?.length ? `same login as ${a.sameLoginAs.join(', ')}` : `${a.profileIds.length} directories`}</span>}</th>
              <td className="capacity-num">{a.weekLeftPercent === null ? a.provider === 'codex' ? '—' : 'unknown' : `${a.weekLeftPercent} %`}{a.fiveHourLeftPercent !== null && <span className="capacity-sub"> · 5 h: {a.fiveHourLeftPercent} %</span>}{a.gauge && <div className="capacity-sub capacity-gauge-time">{a.provider === 'codex' && a.gauge.observedAt === null ? 'Run a Codex turn to read quota' : capacityGaugeText(a.gauge, now)}{a.provider === 'codex' && a.gauge.weekResetsAt !== null && <div>Week resets {new Date(a.gauge.weekResetsAt).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</div>}{a.provider === 'codex' && a.gauge.fiveHourResetsAt !== null && <div>5-hour resets {new Date(a.gauge.fiveHourResetsAt).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</div>}</div>}</td>
              <td className="capacity-num" data-testid={`capacity-fable-${a.id}`} data-level={fableShareLevel(a.fable)} title={fableShareDetail(a.fable) ?? undefined}>{fableLeftText(a.fable) ?? '—'}{a.fable?.source === 'estimate' && <>{' '}<div className="capacity-sub capacity-fable-note">estimate, low confidence</div></>}</td>
              <td>{budgetText(a)}</td>
              <td className="capacity-num" data-testid={`capacity5h-${a.id}`}>{a.provider === 'codex' ? '—' : a.budget5h?.tokens === null || a.budget5h === undefined ? <span className="capacity-sub">{a.budget5h ? `${a.budget5h.intervals} intervals` : '—'}</span> : `~${shortTokens(a.budget5h.tokens)}${a.budget5h.low !== null && a.budget5h.high !== null ? ` (${shortTokens(a.budget5h.low)}–${shortTokens(a.budget5h.high)})` : ''}`}</td>
              <td className="capacity-num">{a.burn.pctPerHour60 === null ? '—' : `${a.burn.pctPerHour60.toFixed(1)} %/h`}{a.provider === 'codex' && a.burn.pctPerHour60 !== null && <span className="capacity-sub"> · last hour</span>}{a.burn.tokensPerMinute60 !== null && <span className="capacity-sub"> · {shortTokens(a.burn.tokensPerMinute60)} tok/min</span>}</td>
              <td className="capacity-num">{runningOnCredits(a, now) ? 'running on credits' : capacityHasCredits(a, now) ? 'credits available' : a.wallAt !== null ? eta(a.wallAt, now) : a.burn.pctPerHour60 ? 'resets first' : '—'}{!capacityHasCredits(a, now) && a.fiveHourFillsAt !== null && <span className="capacity-sub"> · 5 h fills in {eta(a.fiveHourFillsAt, now).split(' · ')[0]}</span>}</td>
              <td className="capacity-num">{a.provider === 'codex' || a.tokensLeft === null ? '—' : `~${shortTokens(a.tokensLeft)}`}</td>
              <td data-testid={`capacity-check-${a.id}`}>{a.provider === 'codex' ? '—' : checkText(a, now)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="capacity-line" data-testid="capacity-line" data-pressure={snap.pressure?.level}>{snap.line}{snap.pressure && snap.pressure.level !== 'unknown' && <span className="capacity-sub"> · {snap.pressure.reason}</span>}</p>
    </section>
  )
}
