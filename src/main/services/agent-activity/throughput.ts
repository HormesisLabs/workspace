import { createHash } from 'node:crypto'
import type { ThroughputBucket, ThroughputSnapshot } from '../../../shared/agent-throughput'
type Obj = Record<string, unknown>
const obj = (x: unknown): Obj => x && typeof x === 'object' && !Array.isArray(x) ? x as Obj : {}
const count = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0
const key = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && x.length <= 512
export const RETENTION_MS = 60 * 60_000
export interface ThroughputState {
  buckets: ThroughputBucket[]; watermark: number; total: number | null; lastEvidenceAt: number | null
  /** Bounded hashed message usage identities; no transcript IDs or content. */
  claudeUsage?: Array<[string, number]>
  inputTotal?: number | null
  inputUsage?: Array<[string, number]>
  freshInputTotal?: number | null
  freshInputUsage?: Array<[string, number]>
}
export function summarize(provider: 'claude' | 'codex', buckets: ThroughputBucket[], last: number | null, now: number): ThroughputSnapshot {
  const start = Math.floor(now / 60_000) * 60_000 - 4 * 60_000
  const rows = buckets.filter(b => b.minute >= start && b.minute <= now)
  const sum = (field: keyof ThroughputBucket): number => rows.reduce((n, b) => n + (b[field] ?? 0), 0)
  const usage = sum('usageSamples'), turns = sum('completedTurns'), durations = sum('durationSamples'), paired = sum('pairedSamples')
  const elapsed = sum('pairedElapsedMs'), age = last === null ? null : Math.max(0, now - last)
  return { version: 1, provider, profileId: null, source: provider === 'claude' ? 'claude-jsonl-undocumented' : 'codex-rollout-undocumented',
    windowStart: start, windowEnd: now, lastEvidenceAt: last, ageMs: age,
    freshness: age === null ? 'unavailable' : age > 60_000 ? 'stale' : 'fresh',
    sampleCount: usage, durationSampleCount: durations, pairedSampleCount: paired,
    outputTokens: usage ? sum('outputTokens') : null,
    inputTokensPerMinute: sum('inputSamples') ? sum('inputTokens') * 60_000 / (now - start) : null,
    freshInputTokensPerMinute: sum('inputSamples') && sum('freshInputSamples') === sum('inputSamples') ? sum('freshInputTokens') * 60_000 / (now - start) : null,
    outputTokensPerMinute: usage ? sum('outputTokens') * 60_000 / (now - start) : null,
    completedTurns: turns, completedTurnsPerMinute: turns ? turns * 60_000 / (now - start) : null,
    meanTurnDurationMs: durations ? sum('turnDurationMs') / durations : null,
    effectiveOutputTokensPerSecond: paired && elapsed > 0 ? sum('pairedOutputTokens') * 1000 / elapsed : null,
    toolWaitMs: null, generationMs: null, activeTurnElapsedMs: null, quota: null, throttle: null, historyLimited: true }
}
/** Consumes the owner's already-decoded record. Only allowlisted numeric metrics survive. */
export class ThroughputTracker {
  private buckets = new Map<number, ThroughputBucket>()
  private seen = new Map<string, number>()
  private claudeUsage = new Map<string, number>()
  private replayBefore = -1
  private watermark = 0
  private total: number | null = null
  private inputTotal: number | null = null
  private inputUsage = new Map<string, number>()
  private freshInputTotal: number | null = null
  private freshInputUsage = new Map<string, number>()
  private last: number | null = null
  private turn: { id: string; at: number; tokens: number; usage: boolean; valid: boolean; baseline: number | null } | null = null
  private quota: ThroughputSnapshot['quota'] = null
  private quotaReadings = new Map<string, Array<{ at: number; used: number }>>()
  private throttle: ThroughputSnapshot['throttle'] = null
  constructor(readonly provider: 'claude' | 'codex', readonly session: string, state?: ThroughputState) {
    if (state) {
      for (const b of state.buckets) this.buckets.set(b.minute, { ...b })
      this.watermark = state.watermark; this.replayBefore = state.watermark
      this.inputTotal = state.inputTotal ?? null
      this.inputUsage = new Map(state.inputUsage ?? [])
      this.freshInputTotal = state.freshInputTotal ?? null
      this.freshInputUsage = new Map(state.freshInputUsage ?? [])
      this.total = state.total; this.last = state.lastEvidenceAt
      for (const [hash, tokens] of state.claudeUsage ?? []) this.claudeUsage.set(hash, tokens)
    }
  }
  gap(): void { this.turn = null; this.total = null; this.inputTotal = null; this.freshInputTotal = null; this.quotaReadings.clear() }
  reset(): void { this.replayBefore = this.watermark; this.seen.clear(); this.turn = null; this.quota = null; this.quotaReadings.clear(); this.throttle = null }
  private bucket(at: number): ThroughputBucket {
    const minute = Math.floor(at / 60_000) * 60_000
    let b = this.buckets.get(minute)
    if (!b) { b = { minute, outputTokens: 0, usageSamples: 0, completedTurns: 0, durationSamples: 0, turnDurationMs: 0, pairedSamples: 0, pairedOutputTokens: 0, pairedElapsedMs: 0 }; this.buckets.set(minute, b) }
    return b
  }
  private prune(now: number): void { for (const [m] of this.buckets) if (m < now - RETENTION_MS) this.buckets.delete(m) }
  private remember(id: string, value: number): void {
    this.seen.set(id, value)
    while (this.seen.size > 2048) this.seen.delete(this.seen.keys().next().value!)
  }
  ingest(e: Obj, now: number): void {
    const p = obj(e.payload)
    if (e.isSidechain === true || [e.sessionId, e.session_id, e.thread_id, p.thread_id].some(x => x !== undefined && x !== this.session)) return
    const at = typeof e.timestamp === 'string' ? Date.parse(e.timestamp) : NaN
    if (!Number.isFinite(at) || at > now || at < now - RETENTION_MS || at <= this.replayBefore || at < this.watermark) return
    this.prune(now)
    const evidence = (): void => { this.last = Math.max(this.last ?? 0, at); this.watermark = Math.max(this.watermark, at) }
    const done = (id: string, duration: number | null): void => {
      if (this.seen.has('done:' + id)) return
      this.remember('done:' + id, 1); const b = this.bucket(at); b.completedTurns++
      if (duration !== null && duration > 0 && duration <= RETENTION_MS) {
        b.durationSamples++; b.turnDurationMs += duration
        if (this.turn?.usage && this.turn.valid) { b.pairedSamples++; b.pairedOutputTokens += this.turn.tokens; b.pairedElapsedMs += duration }
      }
      this.turn = null; evidence()
    }
    if (this.provider === 'claude') {
      const m = obj(e.message)
      const content = m.content
      const texts = typeof content === 'string' ? [content] : Array.isArray(content) ? content.filter(x => obj(x).type === 'text').map(x => obj(x).text).filter((x): x is string => typeof x === 'string') : []
      const interrupted = texts.some(x => /^\[Request interrupted by user(?: for tool use)?\]/.test(x))
      const localCommand = texts.some(x => /^<(?:command-name|local-command-stdout|local-command-stderr|local-command-caveat)>/.test(x))
      if (e.type === 'user' && interrupted) this.turn = null
      const human = e.type === 'user' && e.isMeta !== true && e.isCompactSummary !== true && !interrupted && !localCommand &&
        texts.length > 0 && !(Array.isArray(content) && content.some(x => obj(x).type === 'tool_result'))
      if (human && key(e.uuid) && !this.seen.has('start:' + e.uuid)) {
        this.remember('start:' + e.uuid, 1)
        // Mid-turn steering does not discard usage already produced in this native turn.
        if (!this.turn) this.turn = { id: e.uuid, at, tokens: 0, usage: false, valid: true, baseline: null }
        evidence()
      }
      if (e.type === 'assistant' && key(m.id)) {
        const u = obj(m.usage)
        // Claude cache fields are additive; absent cache fields mean unavailable total input.
        if ([u.input_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens].every(count)) {
          const n = Number(u.input_tokens) + Number(u.cache_read_input_tokens) + Number(u.cache_creation_input_tokens)
          if (count(n)) {
            const hash = createHash('sha256').update(m.id).digest('hex'), old = this.inputUsage.get(hash)
            if (old === undefined || n > old) {
              this.inputUsage.delete(hash); this.inputUsage.set(hash, n)
              while (this.inputUsage.size > 64) this.inputUsage.delete(this.inputUsage.keys().next().value!)
              const b = this.bucket(at), delta = n - (old ?? 0)
              b.inputTokens = (b.inputTokens ?? 0) + delta; b.inputSamples = (b.inputSamples ?? 0) + 1
              // Uncached = not read from the cache (fresh input plus cache writes). A message first counted
              // before this share was tracked has no baseline, so that one sample stays unknown.
              const fresh = Number(u.input_tokens) + Number(u.cache_creation_input_tokens), oldFresh = this.freshInputUsage.get(hash)
              if (old === undefined || oldFresh !== undefined) {
                b.freshInputTokens = (b.freshInputTokens ?? 0) + Math.max(0, fresh - (oldFresh ?? 0)); b.freshInputSamples = (b.freshInputSamples ?? 0) + 1
              }
              this.freshInputUsage.delete(hash); this.freshInputUsage.set(hash, fresh)
              while (this.freshInputUsage.size > 64) this.freshInputUsage.delete(this.freshInputUsage.keys().next().value!)
              if (delta > 0) b.inputAt = at
              evidence()
            }
          }
        }
        const n = obj(m.usage).output_tokens
        if (count(n)) {
          const recent = this.seen.get('msg:' + m.id)
          if (recent !== undefined && n <= recent) return
          const hash = createHash('sha256').update(m.id).digest('hex')
          const old = recent ?? this.claudeUsage.get(hash)
          if (old !== undefined && n <= old) { this.remember('msg:' + m.id, old); return }
          this.remember('msg:' + m.id, n)
          this.claudeUsage.delete(hash); this.claudeUsage.set(hash, n)
          while (this.claudeUsage.size > 64) this.claudeUsage.delete(this.claudeUsage.keys().next().value!)
          // Each accepted usage observation establishes evidence in its own minute, including later increments.
          const b = this.bucket(at); b.outputTokens += n - (old ?? 0); b.usageSamples++; if (n > (old ?? 0)) b.outputAt = at
          if (this.turn) { this.turn.tokens += n - (old ?? 0); this.turn.usage = true }
          evidence()
        } else if (this.turn) this.turn.valid = false
      }
      if (e.type === 'system' && e.subtype === 'turn_duration' && key(e.uuid) && count(e.durationMs)) done(e.uuid, e.durationMs)
    } else if (e.type === 'event_msg') {
      if (p.type === 'task_started' && key(p.turn_id) && !this.seen.has('start:' + p.turn_id)) {
        this.remember('start:' + p.turn_id, 1)
        this.turn = { id: p.turn_id, at, tokens: 0, usage: false, valid: this.total !== null, baseline: this.total }; evidence()
      }
      if (p.type === 'token_count') {
        // Codex input_tokens already includes cached_input_tokens: never add it twice.
        const input = obj(obj(p.info).total_token_usage).input_tokens
        const cached = obj(obj(p.info).total_token_usage).cached_input_tokens
        const fresh = count(input) && count(cached) && cached <= input ? input - cached : null
        if (count(input)) {
          if (this.inputTotal !== null && input > this.inputTotal) {
            const b = this.bucket(at)
            b.inputTokens = (b.inputTokens ?? 0) + input - this.inputTotal
            b.inputSamples = (b.inputSamples ?? 0) + 1; b.inputAt = at
            if (fresh !== null && this.freshInputTotal !== null && fresh >= this.freshInputTotal) {
              b.freshInputTokens = (b.freshInputTokens ?? 0) + fresh - this.freshInputTotal; b.freshInputSamples = (b.freshInputSamples ?? 0) + 1
            }
          }
          this.inputTotal = input; this.freshInputTotal = fresh; evidence()
        }
        const n = obj(obj(p.info).total_token_usage).output_tokens
        if (count(n)) {
          // First cumulative sample establishes a baseline, never charges lifetime usage to this window.
          if (this.total !== null && n > this.total) {
            const delta = n - this.total, b = this.bucket(at); b.outputTokens += delta; b.usageSamples++; b.outputAt = at
            if (this.turn) { this.turn.tokens += delta; this.turn.usage = true }
          } else if (this.total !== null && n < this.total) { if (this.turn) this.turn.valid = false }
          this.total = n; evidence()
        }
        if ('rate_limits' in p) {
          const limits = obj(p.rate_limits)
          const windows = [limits.primary, limits.secondary].flatMap(raw => {
            const w = obj(raw)
            return typeof w.used_percent === 'number' && Number.isFinite(w.used_percent) && w.used_percent >= 0 && w.used_percent <= 100 && count(w.window_minutes) && w.window_minutes > 0
              ? [{ windowMinutes: w.window_minutes, usedPercent: w.used_percent, resetsAt: count(w.resets_at) ? w.resets_at : null }] : []
          })
          this.observeQuota(windows, at, 'codex-rollout-undocumented')
          // No locally verified throttle enum; quota utilization alone is not a throttle event.
          this.throttle = null
          evidence()
        }
      }
      if (p.type === 'task_complete' && key(p.turn_id)) {
        const matched = this.turn?.id === p.turn_id
        if (!matched) this.turn = null
        done(p.turn_id, count(p.duration_ms) ? p.duration_ms : matched && this.turn ? at - this.turn.at : null)
      }
      if (p.type === 'turn_aborted') { this.turn = null; evidence() }
    }
  }
  /** Per-session native quota; shared trend rules for Codex and opt-in Claude. */
  observeQuota(input: NonNullable<ThroughputSnapshot['quota']>['windows'], at: number, source: NonNullable<ThroughputSnapshot['quota']>['source']): void {
    const windows = input.map(w => ({ windowMinutes: w.windowMinutes, usedPercent: w.usedPercent, resetsAt: w.resetsAt }))
          const alive = new Set<string>()
          for (const w of windows as NonNullable<ThroughputSnapshot['quota']>['windows']) {
            if (w.resetsAt === null || w.resetsAt * 1000 <= at) continue
            const key = `${w.windowMinutes}:${w.resetsAt}`; alive.add(key)
            let samples = this.quotaReadings.get(key) ?? []
            // Never combine different sessions, reset windows or decreasing allowances.
            if (samples.length && w.usedPercent < samples[samples.length - 1].used) samples = []
            samples = samples.filter(s => s.at >= at - RETENTION_MS)
            if (!samples.length || at - samples[samples.length - 1].at >= 60_000) samples.push({ at, used: w.usedPercent })
            samples = samples.slice(-61); this.quotaReadings.set(key, samples)
            const first = samples[0], last = samples[samples.length - 1]
            if (samples.length >= 3 && last.at - first.at >= 5 * 60_000 && last.used > first.used) {
              w.trend = { from: first.at, to: last.at, samples: samples.length, percentPerHour: (last.used - first.used) * 3_600_000 / (last.at - first.at) }
            }
          }
          for (const key of this.quotaReadings.keys()) if (!alive.has(key)) this.quotaReadings.delete(key)
          this.quota = windows.length ? { source, observedAt: at, stale: false, windows } : null
  }
  export(now = Date.now()): ThroughputState {
    this.prune(now)
    return { buckets: [...this.buckets.values()].map(b => ({ ...b })), watermark: this.watermark, total: this.total, inputTotal: this.inputTotal, inputUsage: [...this.inputUsage], freshInputTotal: this.freshInputTotal, freshInputUsage: [...this.freshInputUsage], lastEvidenceAt: this.last, ...(this.provider === 'claude' ? { claudeUsage: [...this.claudeUsage] } : {}) }
  }
  snapshot(now = Date.now(), profileId: string | null = null): ThroughputSnapshot {
    this.prune(now)
    const s = summarize(this.provider, [...this.buckets.values()], this.last, now)
    s.profileId = profileId && /^acct_[a-z0-9_]{8,64}$/.test(profileId) ? profileId : null
    s.activeTurnElapsedMs = this.turn && now >= this.turn.at && now - this.turn.at <= RETENTION_MS ? now - this.turn.at : null
    s.quota = this.quota ? { ...this.quota, windows: this.quota.windows.map(w => ({ ...w })), stale: now - this.quota.observedAt > 600_000 || this.quota.windows.some(w => w.resetsAt !== null && w.resetsAt * 1000 <= now) } : null
    s.throttle = this.throttle ? { ...this.throttle, stale: now - this.throttle.observedAt > 600_000 } : null
    return s
  }
}
