import { homedir } from 'os'
import { join } from 'path'
import type { AccountCapacity } from '../../../shared/accounts'
import type { CodexUsageHome, CodexUsageWindow } from '../../../shared/codex-usage'
import { CodexHomeTail } from '../codex-usage'

const HOUR = 3600_000
/** Rollout-only: deliberately never constructs the identity-reading CodexUsageReader. */
export class CodexCapacityReader {
  private tail: CodexHomeTail
  constructor(sessionsDir = join(homedir(), '.codex', 'sessions')) { this.tail = new CodexHomeTail(sessionsDir, true) }

  async read(now = Date.now()): Promise<AccountCapacity> {
    const r = await this.tail.read(now).catch((): CodexUsageHome['reading'] => ({ ok: false, why: 'no-reading', observedAt: null }))
    const week = r.ok ? r.windows.find((w) => w.windowMinutes === 10080) : undefined
    const primary = r.ok ? r.windows.find((w) => w.windowMinutes === 300) : undefined
    const fresh = r.ok && !r.stale && r.observedAt <= now
    const history = this.tail.history(now).sort((a, b) => a.at! - b.at!)
    const burn = (window: CodexUsageWindow | undefined): number | null => {
      if (!fresh || !window || window.expired || window.resetsAt === null) return null
      let first: { at: number; used: number } | null = null
      let maximum = -Infinity
      for (const p of history) {
        const w = p.reading.ok && p.reading.limitId === r.limitId ? p.reading.windows.find((w) => w.windowMinutes === window.windowMinutes) : undefined
        // Codex reset clocks jitter; concurrent sessions can report stale counters.
        // Only an unknown observation or a genuinely different window breaks history.
        if (!w || w.resetsAt === null || Math.abs(w.resetsAt - window.resetsAt) > 60) { first = null; maximum = -Infinity; continue }
        first ??= { at: p.at!, used: w.usedPercent }
        maximum = Math.max(maximum, w.usedPercent)
      }
      if (!first || r.observedAt - first.at < 5 * 60_000) return null
      return (maximum - first.used) * HOUR / (r.observedAt - first.at)
    }
    const pct = burn(week), primaryBurn = burn(primary)
    const wall = (w: CodexUsageWindow | undefined, rate: number | null): number | null => {
      if (!fresh || !w || rate === null || rate <= 0) return null
      const at = r.observedAt + (100 - w.usedPercent) / rate * HOUR
      return w.resetsAt !== null && at < w.resetsAt * 1000 ? Math.max(now, at) : null
    }
    const wallAt = wall(week, pct)
    const parts = ['Codex']
    if (pct !== null) parts.push(`burn ${pct.toFixed(1)} %/h (last hour)`)
    if (wallAt !== null) parts.push(`projected wall ${new Date(wallAt).toISOString()}`)
    return {
      provider: 'codex', id: 'codex', label: 'Codex', fpShort: null, profileIds: [],
      weekLeftPercent: week && !week.expired ? 100 - week.usedPercent : null,
      fiveHourLeftPercent: primary && !primary.expired ? 100 - primary.usedPercent : null,
      gauge: { observedAt: r.observedAt, stale: !fresh, weekResetsAt: week?.resetsAt != null ? week.resetsAt * 1000 : null, fiveHourResetsAt: primary?.resetsAt != null ? primary.resetsAt * 1000 : null, weekResetSince: week?.expired && week.resetsAt !== null ? week.resetsAt * 1000 : null, fiveHourResetSince: primary?.expired && primary.resetsAt !== null ? primary.resetsAt * 1000 : null, attemptedAt: now, error: null },
      ...(r.ok && r.credits ? { credits: r.credits } : {}),
      samples: history.length,
      budget: { tokens: null, low: null, high: null, intervals: 0, r2: null, confidence: 'none' },
      budget5h: { tokens: null, low: null, high: null, intervals: 0, confidence: 'none' },
      burn: { pctPerHour15: null, pctPerHour60: pct, tokensPerMinute15: null, tokensPerMinute60: null },
      wallAt, fiveHourFillsAt: wall(primary, primaryBurn), tokensLeft: null, checks: [], text: parts.join(' · '),
    }
  }
}
export const codexCapacity = new CodexCapacityReader()
