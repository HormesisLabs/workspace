import { FEATURES } from '../../../shared/feature-flags'
import { useEffect, useId, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import type { ThroughputInstrument } from '../../../shared/throughput-instrument'
import { capacityForProfile, capacityGaugeLine, useCapacitySnapshot } from '../../stores/capacityStore'
import type { ThroughputSnapshot } from '../../../shared/agent-throughput'
import type { AgentPaneRow } from '../../stores/agentPaneStates'
import { CLAUDE_PLAN_USAGE_CHANGED, openClaudePlanUsageSetting } from './claudePlanUsageEvents'
import './ThroughputInstruments.css'

type Entry = { instrument: ThroughputInstrument; quota: ThroughputSnapshot['quota']; quotaScope?: string; quotaReadings?: Array<{ label: string; quota: NonNullable<ThroughputSnapshot['quota']> }> }
const PROVIDERS = ['claude', 'codex'] as const
const providerName = (provider: ThroughputInstrument['provider']) => provider === 'claude' ? 'Claude' : 'Codex'
const validRate = (n: number | null): n is number => n !== null && Number.isFinite(n) && n >= 0
const RATE_UNITS = [{ scale: 1, suffix: '', decimals: 0 }, { scale: 1e3, suffix: 'k', decimals: 1 }, { scale: 1e6, suffix: 'M', decimals: 2 }, { scale: 1e9, suffix: 'B', decimals: 2 }] as const
/** Compact rate: at most four digits, so any rate below 1,000B is at most six characters (`999.9M`).
 *  A value that rounds up to 1000 is promoted to the next suffix (999,960 → `1M`, not `1000k`). */
export function formatRate(n: number | null) {
  if (!validRate(n)) return '—'
  for (let i = 0; ; i++) {
    const unit = RATE_UNITS[i], value = n / unit.scale
    const decimals = Math.max(0, Math.min(unit.decimals, 3 - Math.floor(Math.log10(Math.max(1, value)))))
    const rounded = Number(value.toFixed(decimals))
    if (rounded < 1000 || i === RATE_UNITS.length - 1) return `${rounded}${unit.suffix}`
  }
}
const observedRate = (instrument?: ThroughputInstrument) => instrument?.freshness === 'fresh' ? instrument.currentRate : null
const cacheInputRate = (instrument?: ThroughputInstrument) => instrument?.freshness === 'fresh' ? instrument.inputRate ?? null : null
/** Chip IN is uncached input; the cache-inclusive rate is detail, not the headline. */
const freshInputRate = (instrument?: ThroughputInstrument) => instrument?.freshness === 'fresh' ? instrument.freshInputRate ?? null : null
const clock = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })
/** Why a rate shows "—". Null when the rate is available. */
export function rateReason(provider: ThroughputInstrument['provider'], direction: 'input' | 'output', i?: ThroughputInstrument): string | null {
  const name = providerName(provider)
  if (!i || i.freshness === 'unavailable' || i.lastEvidenceAt === null) return `no ${name} activity observed yet`
  if (i.freshness === 'stale') return `no ${name} activity in the last minute · last seen ${clock(i.lastEvidenceAt)}`
  if (direction === 'output') return validRate(i.currentRate) ? null : `no ${name} output sample in the last 5 min`
  if (!validRate(i.inputRate ?? null)) return `no ${name} input sample in the last 5 min`
  return validRate(i.freshInputRate ?? null) ? null : `${name} did not report the uncached share of its input in the last 5 min`
}

/** Repeated pane references are snapshots of one aggregate, never additive. */
export function collectInstruments(rows: readonly AgentPaneRow[]): Entry[] {
  const entries = new Map<string, Entry>()
  const scopes = new Map<string, { sessions: Set<string>; profiles: Set<string | null>; readings: Map<string, { label: string; quota: NonNullable<ThroughputSnapshot['quota']> }> }>()
  for (const row of rows) {
    for (const instrument of [row.activity?.providerInstrument, row.activity?.accountInstrument]) {
      if (!instrument || (instrument.scope === 'profile' && !instrument.profile)) continue
      const key = JSON.stringify([instrument.provider, instrument.scope, instrument.key])
      const throughput = row.activity?.throughput
      // Quota belongs only to the explicitly bound profile that supplied it.
      const sourced = throughput?.provider === instrument.provider && (instrument.provider === 'codex' ? throughput.quota?.source === 'codex-rollout-undocumented' : throughput.quota?.source === 'claude-statusline') && (instrument.scope === 'provider' || throughput.profileId === instrument.profile?.id) ? throughput.quota : null
      // A pane moved to another account keeps its session id, so until Claude
      // reports again its last reading is the PREVIOUS account's. Same rule as
      // the account chips (accounts/chips.ts): readings from before the move
      // are not this account's, and count as no reading.
      const quota = sourced && row.accountMovedAt && sourced.observedAt < row.accountMovedAt ? null : sourced
      if (quota?.windows.length) {
        const scope = scopes.get(key) ?? { sessions: new Set<string>(), profiles: new Set<string | null>(), readings: new Map() }
        const session = row.nativeSessionId ?? row.sessionId
        // A reading speaks for the account it was taken on. A bound throughput
        // profile names it explicitly; otherwise, for the Claude aggregate, the
        // Workspace account the pane is pinned to does (one config dir = one
        // sign-in, so every session on it sees the same plan windows). Without
        // this, a founder with 40 sessions on one subscription saw no quota at
        // all: "different sessions" was read as "different accounts".
        const account = instrument.provider === 'claude' && instrument.scope === 'provider' && row.accountProfileId ? `account:${row.accountProfileId}` : null
        const profile = throughput?.profileId ?? account
        scope.sessions.add(session); scope.profiles.add(profile)
        const readingKey = profile ? `profile:${profile}` : `session:${session}`
        const oldReading = scope.readings.get(readingKey)
        const label = oldReading?.label ?? (profile && row.activity?.accountInstrument?.profile?.id === profile
          ? row.activity.accountInstrument.profile.label : `${profile ? 'Account' : 'Session'} ${scope.readings.size + 1}`)
        if (!oldReading || quota.observedAt > oldReading.quota.observedAt) scope.readings.set(readingKey, { label, quota })
        scopes.set(key, scope)
      }
      const old = entries.get(key)
      if (!old || (instrument.lastEvidenceAt ?? -1) > (old.instrument.lastEvidenceAt ?? -1)) {
        entries.set(key, { instrument, quota: old?.quota && (!quota || old.quota.observedAt > quota.observedAt) ? old.quota : quota })
      } else if (quota && (!old.quota || quota.observedAt > old.quota.observedAt)) {
        old.quota = quota
      }
    }
  }
  return [...entries].map(([key, e]) => {
    const scope = scopes.get(key)
    const shared = !scope || scope.sessions.size <= 1 || (scope.profiles.size === 1 && !scope.profiles.has(null))
    return { ...e, quota: shared ? e.quota : null,
      quotaReadings: shared ? undefined : [...scope!.readings.values()],
      quotaScope: e.instrument.scope === 'provider' ? 'Latest session reading · account scope unverified' : 'Latest bound session reading' }
  })
}

/** X follows evidence time. Null/unsampled points break the line, including at zero. */
function Sparkline({ instrument, direction = 'output' }: { instrument: ThroughputInstrument; direction?: 'input' | 'output' }) {
  if (direction === 'input') instrument = { ...instrument, samples: instrument.samples.map(s => ({ ...s, rate: s.inputRate ?? null, sampleCount: s.inputRate == null ? 0 : 1 })) }
  const samples = [...instrument.samples].filter(s => Number.isFinite(s.at)).sort((a, b) => a.at - b.at)
  const known = samples.filter(s => s.sampleCount > 0 && validRate(s.rate))
  if (!known.length) return <span className="throughput-no-history">No samples</span>
  const first = samples[0].at
  const span = Math.max(1, samples[samples.length - 1].at - first)
  const peak = Math.max(1, ...known.map(s => s.rate!))
  let connected = false
  const path = samples.map(s => {
    if (s.sampleCount <= 0 || !validRate(s.rate)) { connected = false; return '' }
    const command = connected ? 'L' : 'M'
    connected = true
    return `${command}${2 + (s.at - first) / span * 76},${22 - s.rate / peak * 20}`
  }).join(' ')
  return <svg className={`throughput-sparkline throughput-${direction}`} viewBox="0 0 80 24" role="img" aria-label={`Observed ${direction} history; scaled to sampled peak, not maximum`}>
    <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" />
    {known.map((s, i) => <circle key={`${s.at}-${i}`} cx={2 + (s.at - first) / span * 76} cy={22 - s.rate! / peak * 20} r="1.5" fill="currentColor" />)}
  </svg>
}

type Window = NonNullable<ThroughputSnapshot['quota']>['windows'][number]
/** Always name the window next to a remaining percentage: "7% left this week". */
export const windowPhrase = (w: Window) => w.windowMinutes === 10080 ? 'this week' : `this ${w.windowMinutes === 300 ? '5-hour' : `${w.windowMinutes / 60}-hour`} window`
const windowAdjective = (w: Window) => w.windowMinutes === 10080 ? 'weekly' : w.windowMinutes === 300 ? '5-hour' : `${w.windowMinutes / 60}-hour`
const weekdayTime = (ms: number) => new Date(ms).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
const resetTime = (at: number) => weekdayTime(at * 1000)
/** Quota is shown as what is LEFT; the bar shrinks as usage grows. */
export const quotaLeft = (w: Pick<Window, 'usedPercent'>) => Math.max(0, Math.min(100, Math.round(100 - w.usedPercent)))
export const quotaLevel = (left: number): 'ok' | 'low' | 'critical' => left >= 30 ? 'ok' : left >= 10 ? 'low' : 'critical'
/** "93% used · resets Sat 11:10 · at this pace lasts until Thu 14:05 (~18h)" */
export function quotaSummary(w: Window, quota: NonNullable<ThroughputSnapshot['quota']>) {
  const estimate = quotaEstimate(w, quota.observedAt, quota.stale)
  return [`${Math.round(w.usedPercent)}% used`, w.resetsAt !== null ? `resets ${resetTime(w.resetsAt)}` : null, estimate?.runout ?? null, quota.stale ? 'last reading' : null]
    .filter(Boolean).join(' · ')
}
function QuotaBar({ left }: { left: number }) {
  return <span className="throughput-quota-bar" aria-hidden="true"><span className="throughput-quota-fill" style={{ '--quota-left': `${left}%` } as CSSProperties} /></span>
}
export function quotaEstimate(w: Window, observedAt: number, stale: boolean) {
  if (stale || w.resetsAt === null || w.resetsAt * 1000 <= observedAt) return null
  const elapsed = (observedAt - (w.resetsAt * 1000 - w.windowMinutes * 60_000)) / (w.windowMinutes * 60_000)
  if (elapsed <= 0 || elapsed >= 1) return null
  const trend = w.trend
  let runout: string | null = null
  if (trend && trend.samples >= 3 && trend.to - trend.from >= 300_000 && observedAt - trend.to <= 600_000 &&
      trend.to <= observedAt && Number.isFinite(trend.percentPerHour) && trend.percentPerHour > 0 && w.usedPercent < 100) {
    const hours = (100 - w.usedPercent) / trend.percentPerHour
    if (hours * 3_600_000 < w.resetsAt * 1000 - observedAt) {
      runout = `at this pace lasts until ${weekdayTime(observedAt + hours * 3_600_000)} (~${hours < 1 ? `${Math.max(1, Math.round(hours * 60))}min` : `${Math.round(hours)}h`})`
    } else runout = 'at this pace lasts until reset'
  }
  return { elapsedPercent: elapsed * 100, pace: w.usedPercent / (elapsed * 100), runout }
}
function Quota({ quota, profileId }: { quota: ThroughputSnapshot['quota']; profileId?: string | null }) {
  const capacity = capacityGaugeLine(capacityForProfile(useCapacitySnapshot(), profileId), Date.now())
  if (!quota?.windows.length) return null
  return <div className="throughput-quota" title="Latest reading collected on this machine. The allowance may include usage on other devices; other accounts may differ.">
    {quota.windows.map((w, index) => {
      const estimate = quotaEstimate(w, quota.observedAt, quota.stale), left = quotaLeft(w)
      return <div key={index} className="throughput-quota-window" data-level={quotaLevel(left)}>
        <strong className="throughput-quota-left">{left}% left {windowPhrase(w)}</strong>
        <QuotaBar left={left} />
        <p>{quotaSummary(w, quota)}</p>
        {estimate && <p>{Math.round(estimate.elapsedPercent)}% of window elapsed · {estimate.pace.toFixed(1)}× pace</p>}
        {estimate && <small>Estimate from this machine’s sessions</small>}
        {w.windowMinutes >= 7 * 24 * 60 && capacity && <p className="throughput-capacity" title="Estimated from what this account's agents spent while its gauge moved (Settings → Accounts → Capacity)">{capacity}</p>}
      </div>
    })}
  </div>
}
function Details({ entry, label }: { entry: Entry; label: string }) {
  const { instrument: i, quota } = entry
  const maximum = i.maximum && validRate(i.maximum.value) ? i.maximum : null
  const cache = cacheInputRate(i), inputReason = rateReason(i.provider, 'input', i), outputReason = rateReason(i.provider, 'output', i)
  return <section className="throughput-detail" aria-label={label}>
    <h4>{label}</h4>
    <dl>
      <dt>Input</dt><dd className="throughput-input" title={inputReason ?? 'Uncached input tokens per minute.'}>
        <span>{formatRate(freshInputRate(i))} /min</span>{cache !== null && <span className="throughput-cache"> · incl. cache {formatRate(cache)}</span>}
        {inputReason && <small className="throughput-reason">{inputReason}</small>}</dd>
      <dt>Output</dt><dd className="throughput-output" title={outputReason ?? 'Output tokens per minute.'}>
        <span>{formatRate(observedRate(i))} /min</span>{outputReason && <small className="throughput-reason">{outputReason}</small>}</dd>
      <dt>Working</dt><dd>{i.activeWorkers}</dd>
      {i.observedPeak !== null && <><dt>Recent peak</dt><dd>{formatRate(i.observedPeak)} out/min</dd></>}
      {maximum && <><dt>Maximum</dt><dd>{formatRate(maximum.value)} out/min</dd></>}
    </dl>
    {i.lastEvidenceAt !== null && <p title={`${i.sampleCount} output observations`}>Updated {new Date(i.lastEvidenceAt).toLocaleTimeString()}{i.freshness === 'fresh' ? '' : ' · last reading'}</p>}
    {i.samples.some(s => s.inputRate != null) && <><span className="throughput-input">↓ IN history · incl. cache</span><Sparkline instrument={i} direction="input" /></>}
    {i.samples.some(s => s.rate != null) && <><span className="throughput-output">↑ OUT history</span><Sparkline instrument={i} /></>}
    {entry.quotaReadings?.length ? entry.quotaReadings.map((r, index) => <section key={index} aria-label={r.label}><h4>{r.label}</h4><Quota quota={r.quota} profileId={entry.instrument.profile?.id} /></section>) : <Quota quota={quota} profileId={entry.instrument.profile?.id} />}
  </section>
}

function Port({ direction, rate, at, reason, cache }: { direction: 'input' | 'output'; rate: number | null; at?: number | null; reason: string | null; cache?: number | null }) {
  const previous = useRef(at)
  const [pulse, setPulse] = useState<number | null>(null)
  useEffect(() => {
    if (at && at !== previous.current && Date.now() - at >= 0 && Date.now() - at < 10_000) setPulse(at)
    previous.current = at
  }, [at])
  const title = rate === null ? `${direction === 'input' ? 'Input' : 'Output'} —: ${reason ?? 'no recent sample'}`
    : direction === 'input' ? `Input ${formatRate(rate)} tokens/min uncached${validRate(cache ?? null) ? ` · incl. cache ${formatRate(cache!)}` : ''}` : `Output ${formatRate(rate)} tokens/min`
  return <span className={`throughput-port throughput-${direction}`} title={title}>
    <i key={pulse} className={`throughput-led${pulse === at && pulse !== null ? ' throughput-pulse' : ''}`} data-available={rate !== null} aria-hidden="true" />
    <span className="throughput-port-arrow" aria-hidden="true">{direction === 'input' ? '↓' : '↑'}</span>
    <b>{formatRate(rate)}</b>
  </span>
}

export function selectChipQuota(quota: ThroughputSnapshot['quota'], now = Date.now()): Window | null {
  if (!quota || quota.stale || now - quota.observedAt > 600_000 || quota.observedAt > now) return null
  return quota.windows.filter(w => w.resetsAt === null || w.resetsAt * 1000 > now)
    .reduce<Window | null>((best, w) => !best || w.usedPercent > best.usedPercent ? w : best, null)
}

function ProviderChip({ provider, entries, claudePlanUsage }: { provider: ThroughputInstrument['provider']; entries: Entry[]; claudePlanUsage?: boolean | null }) {
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState({ left: 8, bottom: 44 })
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const id = useId()
  const name = providerName(provider)
  const aggregate = entries.find(e => e.instrument.scope === 'provider')
  const instrument = aggregate?.instrument
  const outputRate = observedRate(instrument), inputRate = freshInputRate(instrument)
  const inputReason = rateReason(provider, 'input', instrument), outputReason = rateReason(provider, 'output', instrument)
  const quota = aggregate?.quota
  const quotaWindow = selectChipQuota(quota ?? null)
  const freshness = instrument?.freshness ?? 'unavailable'
  const usageEnabled = useClaudePlanUsageEnabled(provider === 'claude', claudePlanUsage)
  const planUsage = provider !== 'claude' || quotaWindow || aggregate?.quotaReadings?.length ? null : usageEnabled === false ? 'off' : usageEnabled ? 'waiting' : null
  const left = quotaWindow ? quotaLeft(quotaWindow) : null
  const quotaLabel = quotaWindow && quota ? `${left} percent of ${windowAdjective(quotaWindow)} ${name} limit left${quotaWindow.resetsAt !== null ? `, resets ${resetTime(quotaWindow.resetsAt)}` : ''}` : null
  const quotaTitle = quotaWindow && quota ? `${left}% left ${windowPhrase(quotaWindow)} · ${quotaSummary(quotaWindow, quota)}` : undefined
  const spoken = (rate: number | null, reason: string | null) => rate === null ? `unavailable, ${reason ?? 'no recent sample'}` : `${formatRate(rate)} per minute`

  useEffect(() => {
    if (!open) return
    const position = () => {
      const rect = trigger.current?.getBoundingClientRect()
      if (rect) setAnchor({ left: Math.max(8, Math.min(rect.left, window.innerWidth - 368)), bottom: Math.max(8, window.innerHeight - rect.top + 8) })
    }
    position()
    panel.current?.focus()
    const dismiss = (event: MouseEvent) => {
      const target = event.target as Node
      if (!trigger.current?.contains(target) && !panel.current?.contains(target)) setOpen(false)
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); setOpen(false); trigger.current?.focus() }
    }
    const focus = (event: FocusEvent) => {
      const target = event.target as Node
      if (!trigger.current?.contains(target) && !panel.current?.contains(target)) setOpen(false)
    }
    document.addEventListener('mousedown', dismiss)
    document.addEventListener('keydown', key)
    document.addEventListener('focusin', focus)
    window.addEventListener('resize', position)
    return () => {
      document.removeEventListener('mousedown', dismiss)
      document.removeEventListener('keydown', key)
      document.removeEventListener('focusin', focus)
      window.removeEventListener('resize', position)
    }
  }, [open])

  return <span className="throughput-chip-slot">
    <button ref={trigger} type="button" className="throughput-chip" data-freshness={freshness}
      aria-label={`${name} throughput: input ${spoken(inputRate, inputReason)}, output ${spoken(outputRate, outputReason)}; ${instrument?.activeWorkers ?? 'unknown'} active workers; ${freshness}${quotaLabel ? `; ${quotaLabel}` : planUsage === 'waiting' ? `; plan usage waiting for next ${name} reply` : planUsage === 'off' ? '; plan usage is off' : ''}`}
      aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? id : undefined}
      onClick={() => setOpen(value => !value)}>
      <span className="throughput-chip-name">{name}</span>
      <span className="throughput-chip-ports"><Port direction="input" rate={inputRate} cache={cacheInputRate(instrument)} reason={inputReason} at={instrument?.inputAt} /><Port direction="output" rate={outputRate} reason={outputReason} at={instrument?.outputAt} /></span>
      <span className="throughput-chip-workers">{instrument?.activeWorkers ?? '—'} working</span>
      <span className="throughput-chip-quota">
        {quotaWindow && left !== null && <span className="throughput-quota-meter" data-level={quotaLevel(left)} title={quotaTitle}>
          <span className="throughput-quota-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={left} aria-valuetext={`${left}% left`} aria-label={quotaLabel!}>
            <span className="throughput-quota-fill" style={{ '--quota-left': `${left}%` } as CSSProperties} />
          </span>
          <span className="throughput-quota-label">{left}% left</span>
        </span>}
        {/* The chip is already named Claude, so the visible text drops it; hover and aria keep the full sentence. */}
        {planUsage === 'waiting' && <span className="throughput-plan-waiting" title={`Plan usage: waiting for next ${name} reply`}>
          <span className="throughput-wide">waiting for next reply</span><span className="throughput-narrow">waiting for reply</span></span>}
        {/* Space for the "Enable usage" button, which cannot nest inside this button. */}
        {planUsage === 'off' && FEATURES.accounts && <span className="throughput-enable-space" aria-hidden="true">Enable usage</span>}
      </span>
    </button>
    {planUsage === 'off' && FEATURES.accounts && <button type="button" className="throughput-enable-usage" title="Show Claude plan usage: opens Accounts" onClick={openClaudePlanUsageSetting}>Enable usage</button>}
    {open && createPortal(<div ref={panel} id={id} role="dialog" aria-label={`${name} throughput details`} tabIndex={-1}
      className="throughput-popover" style={{ left: anchor.left, bottom: anchor.bottom }}>
      <button type="button" className="throughput-close" aria-label={`Close ${name} throughput details`} onClick={() => { setOpen(false); trigger.current?.focus() }}>Close</button>
      <h3>{name} throughput</h3>
      {aggregate ? <Details entry={aggregate} label="Activity" /> : <span title="No recent usage received">—</span>}
      {planUsage === 'off' && FEATURES.accounts && <p className="throughput-plan-usage">Claude plan usage is off. <button type="button" className="throughput-enable-link" onClick={openClaudePlanUsageSetting}>Enable usage</button></p>}
      {planUsage === 'waiting' && <p className="throughput-plan-usage">Claude plan usage: waiting for next {name} reply.</p>}
    </div>, document.body)}
  </span>
}

/** "Show Claude plan usage" state; null until read (or when it cannot be read). */
function useClaudePlanUsageEnabled(active: boolean, initial: boolean | null = null) {
  const [enabled, setEnabled] = useState<boolean | null>(initial)
  useEffect(() => {
    if (!active) return
    let live = true
    const read = () => Promise.resolve().then(() => window.workspace?.claudePlanUsageStatus?.())
      .then(status => { if (live && status) setEnabled(status.enabled) }).catch(() => undefined)
    const changed = (event: Event) => { const detail = (event as CustomEvent<{ enabled?: unknown }>).detail; if (typeof detail?.enabled === 'boolean') setEnabled(detail.enabled); else void read() }
    void read()
    window.addEventListener(CLAUDE_PLAN_USAGE_CHANGED, changed)
    return () => { live = false; window.removeEventListener(CLAUDE_PLAN_USAGE_CHANGED, changed) }
  }, [active])
  return enabled
}

/** `claudePlanUsage` seeds the opt-in state before it is read (static renders measure every chip state with it). */
export function ThroughputInstruments({ rows, claudePlanUsage }: { rows: readonly AgentPaneRow[]; claudePlanUsage?: boolean | null }) {
  const entries = collectInstruments(rows)
  return <div className="throughput-instruments" role="group" aria-label="Provider throughput">
    {PROVIDERS.map(provider => <ProviderChip key={provider} provider={provider} claudePlanUsage={claudePlanUsage} entries={entries.filter(e => e.instrument.provider === provider)} />)}
  </div>
}
