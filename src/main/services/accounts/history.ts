import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { dirname } from 'path'
import type { AccountMove, AccountTrendSample } from '../../../shared/accounts'
import type { FableReading } from '../../../shared/fable-share'

/**
 * Small per-account history for the details view (accounts-details): today's
 * plan-usage trend and recent moves in and out. Numbers, profile ids, pane ids
 * and agent titles only; no identity, no conversation content.
 *
 * Trend samples come from provider readings already shown on the chips (never
 * synthesized): at most one per account per SAMPLE_GAP_MS, kept for 24 h.
 */

export const TREND_RETAIN_MS = 24 * 3600_000
export const SAMPLE_GAP_MS = 5 * 60_000
const MAX_SAMPLES = Math.ceil(TREND_RETAIN_MS / SAMPLE_GAP_MS) + 1
const MAX_MOVES = 200

interface FileShape {
  version: 1
  latest?: Record<string, AccountTrendSample>
  /** 576: the newest Fable row per profile. Apart from `latest`: on a busy account a statusline reading (no Fable field)
   *  replaces `latest` within minutes of an idle read and the trend's 5-minute spacing can drop that read altogether. */
  fable?: Record<string, FableReading & { fp?: string }>
  trend: Record<string, AccountTrendSample[]>
  moves: AccountMove[]
}

export class AccountHistory {
  private data: FileShape | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly opts: { file?: () => string; now?: () => number; flushDelayMs?: number } = {}) {}

  private now(): number {
    return (this.opts.now ?? Date.now)()
  }

  private load(): FileShape {
    if (this.data) return this.data
    let parsed: FileShape = { version: 1, trend: {}, moves: [] }
    try {
      if (this.opts.file) {
        const raw = JSON.parse(readFileSync(this.opts.file(), 'utf8')) as Partial<FileShape>
        if (raw.version === 1 && raw.trend && typeof raw.trend === 'object' && Array.isArray(raw.moves)) {
          parsed = { version: 1, trend: raw.trend as FileShape['trend'], moves: raw.moves.slice(-MAX_MOVES), latest: raw.latest ?? {}, fable: raw.fable ?? {} }
        }
      }
    } catch {
      /* no history yet */
    }
    this.data = parsed
    return parsed
  }

  private schedule(): void {
    if (!this.opts.file || this.timer) return
    this.timer = setTimeout(() => { this.timer = null; this.flush() }, this.opts.flushDelayMs ?? 10_000)
    this.timer.unref?.()
  }

  flush(): void {
    if (!this.opts.file) return
    try {
      const file = this.opts.file()
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(`${file}.tmp`, JSON.stringify(this.load()), { encoding: 'utf8', mode: 0o600 })
      renameSync(`${file}.tmp`, file)
    } catch {
      /* history is a convenience; losing it is harmless */
    }
  }

  /** Record a provider reading for an account (deduped, spaced, 24 h). */
  observe(profileId: string, reading: AccountTrendSample): void {
    const { fableUsed, fableResetsAt, ...sample } = reading
    const data = this.load()
    const fable = (data.fable ??= {})
    if (fableUsed != null && fableResetsAt != null && (!fable[profileId] || sample.at > fable[profileId].at)) {
      fable[profileId] = { at: sample.at, usedPercent: fableUsed, resetsAt: fableResetsAt, ...(sample.fp ? { fp: sample.fp } : {}) }
      this.schedule()
    }
    const latest = (data.latest ??= {})
    if (!latest[profileId] || sample.at > latest[profileId].at) {
      latest[profileId] = { ...sample }
      this.schedule()
    }
    const list = (data.trend[profileId] ?? []).filter((s) => this.now() - s.at <= TREND_RETAIN_MS)
    const last = list[list.length - 1]
    if (last && (sample.at <= last.at || sample.at - last.at < SAMPLE_GAP_MS)) {
      data.trend[profileId] = list
      return
    }
    list.push(sample)
    data.trend[profileId] = list.slice(-MAX_SAMPLES)
    this.schedule()
  }

  /**
   * Today's trend for a profile. With `fp`, only that account's samples (login
   * isolation: a directory re-signed to another account starts a fresh trend);
   * samples recorded before fingerprints were stored count only while the
   * profile's identity is unchanged (`legacy`).
   */
  trend(profileId: string, fp?: string | null, legacy = true): AccountTrendSample[] {
    return (this.load().trend[profileId] ?? []).filter((s) => this.now() - s.at <= TREND_RETAIN_MS && (!fp || (s.fp ? s.fp === fp : legacy)))
  }

  /** Preserve the last real gauge beyond the estimator's 24-hour history. Never synthesize resets here. */
  latest(profileId: string, fp?: string | null, legacy = true): AccountTrendSample | null {
    const data = this.load()
    const candidates = [...(data.trend[profileId] ?? []), ...(data.latest?.[profileId] ? [data.latest[profileId]] : [])]
    return candidates.filter((s) => !fp || (s.fp ? s.fp === fp : legacy)).reduce<AccountTrendSample | null>((best, s) => !best || s.at > best.at ? s : best, null)
  }

  /** 576: the newest Fable row for this sign-in. With `fp`, a row from another sign-in on the directory is none. */
  fable(profileId: string, fp?: string | null, legacy = true): FableReading | null {
    const row = this.load().fable?.[profileId]
    if (!row || (fp && (row.fp ? row.fp !== fp : !legacy))) return null
    return { at: row.at, usedPercent: row.usedPercent, resetsAt: row.resetsAt }
  }

  recordMove(move: AccountMove): void {
    const data = this.load()
    data.moves = [...data.moves, move].slice(-MAX_MOVES)
    this.schedule()
  }

  /** Moves into or out of an account, newest first. */
  moves(profileId: string, limit = 20): AccountMove[] {
    return this.load().moves.filter((m) => m.fromId === profileId || m.toId === profileId).reverse().slice(0, limit)
  }
}
