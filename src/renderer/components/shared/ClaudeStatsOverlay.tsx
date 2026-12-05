import { useEffect, useMemo, useState } from 'react'
import type { Domain } from '../../../shared/types'
import { basename, prettyPath } from '../../../shared/paths'
import { swatchForColorId } from '../../../shared/tabColors'

/**
 * Claude usage analytics overlay — token + cost summary across every
 * Claude Code conversation on this machine, broken down by project.
 *
 * Triggered from the agents pill header (or Settings → Stats button).
 * Reads from `window.workspace.claudeStatsSummary` which scans the
 * JSONLs under ~/.claude/projects/ on demand. The main-side cache is
 * per-file mtime so reopening this overlay is cheap.
 */

interface Props {
  domains: Domain[]
  onClose: () => void
}

type Window = '7d' | '30d' | '90d' | 'all'

type SummaryShape = Awaited<ReturnType<typeof window.workspace.claudeStatsSummary>>

function dayKeyDaysAgo(n: number): string {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() - n)
  return d.toISOString().slice(0, 10)
}

function fmtUsd(n: number): string {
  if (n < 0.005) return '<$0.01'
  if (n < 100) return `$${n.toFixed(2)}`
  return `$${Math.round(n).toLocaleString()}`
}

function fmtTokens(n: number): string {
  if (n < 1_000) return String(n)
  if (n < 1_000_000) return `${(n / 1_000).toFixed(1)}K`
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  return `${(n / 1_000_000_000).toFixed(2)}B`
}

// Cross-platform last path segment — splits on both `/` and `\` so Windows
// cwds aren't shown in full.
function basenameOf(p: string): string {
  return basename(p)
}

const FAMILY_COLORS: Record<'opus' | 'sonnet' | 'haiku' | 'other', string> = {
  opus: '#B58754',     // accent gold
  sonnet: '#8FB8B3',   // muted teal
  haiku: '#9DAF6B',    // sage
  other: '#7A7468',    // warm grey
}

export function ClaudeStatsOverlay({ domains, onClose }: Props) {
  const [windowPref, setWindowPref] = useState<Window>('7d')
  const [summary, setSummary] = useState<SummaryShape | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    let cancelled = false
    setSummary(null)
    setError(null)
    const sinceDay =
      windowPref === 'all'
        ? undefined
        : windowPref === '7d'
          ? dayKeyDaysAgo(7)
          : windowPref === '30d'
            ? dayKeyDaysAgo(30)
            : dayKeyDaysAgo(90)
    ;(async () => {
      try {
        const s = await window.workspace.claudeStatsSummary({ sinceDay })
        if (!cancelled) setSummary(s)
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [windowPref])

  // Match each project row to the workspace's domain record by cwd so we
  // can render the icon + color stripe consistently with the sidebar.
  const domainByCwd = useMemo(() => {
    const m = new Map<string, Domain>()
    for (const d of domains) {
      if (d.projectPath) m.set(d.projectPath, d)
    }
    return m
  }, [domains])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-[min(760px,92vw)] max-h-[85vh] flex flex-col bg-[rgb(var(--bg-panel))] border border-[rgb(var(--border-strong))] rounded-lg shadow-2xl overflow-hidden"
      >
        <header className="px-4 py-2.5 border-b border-[rgb(var(--border))] flex items-center justify-between">
          <div className="flex items-center gap-3">
            <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-[rgb(var(--fg))]">
              Claude usage
            </h2>
            <div className="flex items-center gap-0.5">
              {(['7d', '30d', '90d', 'all'] as Window[]).map((w) => (
                <button
                  key={w}
                  onClick={() => setWindowPref(w)}
                  className={`px-2 h-6 text-[10px] uppercase tracking-wider rounded transition-colors ${
                    windowPref === w
                      ? 'bg-[rgb(var(--bg-elev))] text-[rgb(var(--fg))]'
                      : 'text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]/50'
                  }`}
                >
                  {w === 'all' ? 'All time' : w}
                </button>
              ))}
            </div>
          </div>
          <button
            onClick={onClose}
            title="Close (Esc)"
            className="text-[10px] text-[rgb(var(--fg-faint))] hover:text-[rgb(var(--fg))] px-2 py-0.5 rounded border border-[rgb(var(--border))] font-mono"
          >
            Esc
          </button>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3">
          {error && (
            <div className="text-[11px] text-[rgb(var(--err))] mb-3">Failed to load stats: {error}</div>
          )}
          {!summary && !error && (
            <div className="text-[11px] text-[rgb(var(--fg-faint))] text-center py-8 italic">
              Scanning ~/.claude/projects/…
            </div>
          )}
          {summary && (
            <>
              {/* Totals strip */}
              <section className="grid grid-cols-4 gap-3 mb-4">
                <Stat
                  label="Total cost"
                  value={fmtUsd(summary.totalCostUsd)}
                  accent
                  hint={summary.unpricedTurns > 0 ? unpricedLabel(summary.unpricedTurns) : undefined}
                />
                <Stat label="Turns" value={summary.totalTurns.toLocaleString()} />
                <Stat
                  label="Input + cache"
                  value={fmtTokens(
                    summary.totalInputTokens +
                      summary.totalCacheReadTokens +
                      summary.totalCacheWriteTokens,
                  )}
                  hint={`${fmtTokens(summary.totalInputTokens)} raw · ${fmtTokens(
                    summary.totalCacheReadTokens,
                  )} cache hit · ${fmtTokens(summary.totalCacheWriteTokens)} cache write`}
                />
                <Stat label="Output" value={fmtTokens(summary.totalOutputTokens)} />
              </section>

              {/* Per-family cost split */}
              <section className="mb-4">
                <h3 className="text-[9px] uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))] mb-1.5">
                  By model
                </h3>
                <FamilyBar byFamily={summary.byFamily} total={summary.totalCostUsd} />
              </section>

              {/* Per-project breakdown */}
              <section className="mb-3">
                <h3 className="text-[9px] uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))] mb-1.5">
                  By project · {summary.byProject.length}
                </h3>
                {summary.byProject.length === 0 ? (
                  <div className="text-[11px] text-[rgb(var(--fg-faint))] py-4 italic text-center">
                    No usage in this window.
                  </div>
                ) : (
                  <ul className="space-y-0.5">
                    {summary.byProject.map((p) => {
                      const dom = domainByCwd.get(p.cwd)
                      const display = dom?.name ?? basenameOf(p.cwd)
                      return (
                        <li
                          key={p.cwd}
                          className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-[rgb(var(--bg-elev))] group"
                        >
                          {/* Icon + color stripe consistent with sidebar */}
                          <div className="flex items-center gap-1.5 flex-shrink-0 w-5">
                            {dom?.colorId && (
                              <span
                                aria-hidden
                                className="w-0.5 h-4 rounded-sm flex-shrink-0"
                                style={{ backgroundColor: swatchForColorId(dom.colorId) }}
                              />
                            )}
                            {dom?.iconDataUrl ? (
                              <img
                                src={dom.iconDataUrl}
                                alt=""
                                className="w-3.5 h-3.5 rounded-sm object-contain"
                              />
                            ) : (
                              <span className="w-3.5 h-3.5 rounded-sm bg-[rgb(var(--fg-faint))]/30" />
                            )}
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="text-[12px] text-[rgb(var(--fg))] truncate">{display}</div>
                            <div className="text-[9px] text-[rgb(var(--fg-faint))] font-mono truncate">
                              {prettyPath(p.cwd)}
                            </div>
                          </div>
                          <div className="flex-shrink-0 grid grid-cols-3 gap-2 items-baseline">
                            <div className="text-right">
                              <div className="text-[11px] tabular-nums text-[rgb(var(--accent))]">
                                {p.unpricedTurns > 0 && p.unpricedTurns === p.turns ? 'price unknown' : fmtUsd(p.costUsd)}
                              </div>
                              <div className="text-[8px] text-[rgb(var(--fg-faint))]">
                                {p.unpricedTurns > 0 && p.unpricedTurns < p.turns ? `cost · ${unpricedLabel(p.unpricedTurns)}` : 'cost'}
                              </div>
                            </div>
                            <div className="text-right">
                              <div className="text-[11px] tabular-nums text-[rgb(var(--fg-muted))]">
                                {fmtTokens(
                                  p.inputTokens + p.cacheReadTokens + p.cacheWriteTokens,
                                )}
                              </div>
                              <div className="text-[8px] text-[rgb(var(--fg-faint))]">in+cache</div>
                            </div>
                            <div className="text-right">
                              <div className="text-[11px] tabular-nums text-[rgb(var(--fg-muted))]">
                                {fmtTokens(p.outputTokens)}
                              </div>
                              <div className="text-[8px] text-[rgb(var(--fg-faint))]">out</div>
                            </div>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </section>

              {/* Daily timeline — simple bar chart */}
              {summary.byDay.length > 1 && (
                <section>
                  <h3 className="text-[9px] uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))] mb-1.5">
                    Daily cost · {summary.byDay.length} day{summary.byDay.length === 1 ? '' : 's'}
                  </h3>
                  <DailyBar days={summary.byDay} />
                </section>
              )}
            </>
          )}
        </div>
        <footer className="px-4 py-1.5 border-t border-[rgb(var(--border))] text-[9px] text-[rgb(var(--fg-faint))]">
          Pricing is approximate (Anthropic list, last updated 2026-05). Cache-read tokens are
          billed at ~10% of input rate. Per-file scan results are cached on mtime so reopening is cheap.
        </footer>
      </div>
    </div>
  )
}

/** A model with no listed price is never priced as another: its turns are left out, and said so. */
export function unpricedLabel(n: number): string {
  return `excludes ${n.toLocaleString()} unpriced turn${n === 1 ? '' : 's'}`
}

function Stat({
  label,
  value,
  accent,
  hint,
}: {
  label: string
  value: string
  accent?: boolean
  hint?: string
}) {
  return (
    <div className="bg-[rgb(var(--bg-elev))]/40 rounded px-2 py-2" title={hint}>
      <div className="text-[8px] uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))]">{label}</div>
      <div
        className={`text-[16px] tabular-nums mt-0.5 ${
          accent ? 'text-[rgb(var(--accent))]' : 'text-[rgb(var(--fg))]'
        }`}
      >
        {value}
      </div>
      {hint && <div className="text-[8px] text-[rgb(var(--fg-faint))] mt-0.5 truncate">{hint}</div>}
    </div>
  )
}

function FamilyBar({
  byFamily,
  total,
}: {
  byFamily: Record<'opus' | 'sonnet' | 'haiku' | 'other', number>
  total: number
}) {
  if (total <= 0) {
    return (
      <div className="text-[10px] text-[rgb(var(--fg-faint))] italic">No spend recorded.</div>
    )
  }
  const families: Array<keyof typeof byFamily> = ['opus', 'sonnet', 'haiku', 'other']
  return (
    <>
      <div className="flex h-2 rounded overflow-hidden">
        {families.map((f) => {
          const pct = (byFamily[f] / total) * 100
          if (pct <= 0) return null
          return (
            <div
              key={f}
              style={{ width: `${pct}%`, backgroundColor: FAMILY_COLORS[f] }}
              title={`${f}: ${fmtUsd(byFamily[f])} (${pct.toFixed(1)}%)`}
            />
          )
        })}
      </div>
      <div className="grid grid-cols-4 gap-2 mt-1.5">
        {families.map((f) => (
          <div key={f} className="flex items-center gap-1.5 text-[10px]">
            <span
              className="w-2 h-2 rounded-sm flex-shrink-0"
              style={{ backgroundColor: FAMILY_COLORS[f] }}
            />
            <span className="text-[rgb(var(--fg-muted))] capitalize">{f}</span>
            <span className="text-[rgb(var(--fg))] tabular-nums ml-auto">
              {fmtUsd(byFamily[f])}
            </span>
          </div>
        ))}
      </div>
    </>
  )
}

function DailyBar({ days }: { days: Array<{ day: string; costUsd: number; turns: number }> }) {
  const max = Math.max(...days.map((d) => d.costUsd), 0.0001)
  return (
    <div className="flex items-end gap-0.5 h-16">
      {days.map((d) => {
        const h = (d.costUsd / max) * 100
        return (
          <div
            key={d.day}
            className="flex-1 bg-[rgb(var(--accent))]/40 hover:bg-[rgb(var(--accent))] transition-colors rounded-t"
            style={{ height: `${Math.max(2, h)}%` }}
            title={`${d.day}: ${fmtUsd(d.costUsd)} · ${d.turns} turn${d.turns === 1 ? '' : 's'}`}
          />
        )
      })}
    </div>
  )
}
