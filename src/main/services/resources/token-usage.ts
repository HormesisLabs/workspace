/**
 * Token usage from the providers' own transcripts, per conversation, over a
 * time window (R1a). Pure: the host hands in file text, this returns numbers.
 *
 * Claude (`~/.claude/projects/<cwd>/<session>.jsonl`, plus
 * `<session>/subagents/*.jsonl`): every `assistant` record carries
 * `message.usage`. One API message is written as SEVERAL records (a text
 * block, each tool_use block) sharing `message.id`, and a moved conversation
 * (accounts S4) exists under two roots. The same id is therefore counted once,
 * keeping the LARGEST value seen per counter — the rule the throughput tracker
 * uses — so a partial record never shadows the complete one.
 *
 * Codex (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`): `token_count`
 * events carry `info.total_token_usage`, cumulative for the process. Usage in
 * a window is the delta between consecutive totals (robust to a re-emitted
 * event, unlike summing `last_token_usage`); a decrease is a restarted
 * process, counted from zero. `input_tokens` already INCLUDES
 * `cached_input_tokens`; `output_tokens` already includes reasoning.
 *
 * Working time comes from the same files: Claude's `turn_duration` system
 * record (`durationMs`, stamped at the turn's end) and Codex's
 * `task_started`/`task_complete` pairs. Each interval is clipped to the window.
 *
 * Both formats are undocumented and observed, not guaranteed.
 */

export interface TokenCounts {
  /** Input not served from the cache: fresh input plus cache writes. */
  freshIn: number
  /** Of `freshIn`, the part written to the cache (Claude only; 0 for Codex). */
  cacheWrite: number
  cacheRead: number
  out: number
  /** Distinct API messages (Claude) or usage deltas (Codex) counted. */
  turns: number
}

export const zeroCounts = (): TokenCounts => ({ freshIn: 0, cacheWrite: 0, cacheRead: 0, out: 0, turns: 0 })

export function addCounts(into: TokenCounts, from: TokenCounts): TokenCounts {
  into.freshIn += from.freshIn
  into.cacheWrite += from.cacheWrite
  into.cacheRead += from.cacheRead
  into.out += from.out
  into.turns += from.turns
  return into
}

export interface TimeWindow {
  /** Inclusive epoch ms. */
  start: number
  /** Exclusive epoch ms. */
  end: number
}

/** One Claude API message as observed in a transcript. */
export interface ClaudeMessageUsage {
  id: string
  at: number
  freshIn: number
  cacheWrite: number
  cacheRead: number
  out: number
  /** Model id as the transcript wrote it; pricing needs it (F1). */
  model?: string
  /** Of `cacheWrite`, the part written to the 1-hour cache (2x input, not 1.25x). */
  cacheWrite1h?: number
  /** `standard` or `fast` (fast mode is billed at a multiple). */
  speed?: string
  /** Count only; tool names/arguments are never retained. */
  toolCalls?: number
}

export interface TurnInterval {
  start: number
  end: number
}

/** Everything the ledger needs from one Claude transcript file, unwindowed. */
export interface ClaudeTranscriptUsage {
  messages: ClaudeMessageUsage[]
  turns: TurnInterval[]
  /** First `cwd` seen in the file, for attribution when no pane owns it. */
  cwd: string | null
}

type Obj = Record<string, unknown>
const obj = (x: unknown): Obj => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {})
const count = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.floor(x) : 0)
const stamp = (x: unknown): number => (typeof x === 'string' ? Date.parse(x) : NaN)

// 523 r2: what a saved parser state may hold, record by record (`from` rejects the whole state otherwise).
const counter = (x: unknown): boolean => typeof x === 'number' && Number.isFinite(x) && x >= 0
const optional = (x: unknown, ok: (v: unknown) => boolean): boolean => x === undefined || ok(x)
const nullableString = (x: unknown): boolean => x === null || typeof x === 'string'
const savedTurn = (x: unknown): boolean => {
  const t = obj(x)
  return Number.isFinite(t.start) && Number.isFinite(t.end) && (t.start as number) <= (t.end as number)
}
const savedMessage = (x: unknown): boolean => {
  const m = obj(x)
  return typeof m.id === 'string' && m.id !== '' && Number.isFinite(m.at) && [m.freshIn, m.cacheWrite, m.cacheRead, m.out].every(counter) &&
    optional(m.model, (v) => typeof v === 'string') && optional(m.cacheWrite1h, counter) && optional(m.speed, (v) => typeof v === 'string') && optional(m.toolCalls, counter)
}
const savedSample = (x: unknown): boolean => {
  const s = obj(x)
  return Number.isFinite(s.at) && [s.input, s.cached, s.out].every(counter) && optional(s.model, (v) => typeof v === 'string') && optional(s.context, counter)
}

/** A cheap pre-filter so a large transcript is not JSON-parsed line by line.
 *  A line without one of these substrings carries nothing the parser reads;
 *  the host tests them on raw bytes before decoding a line at all. */
export const CLAUDE_LINE_HINTS = ['"usage"', '"turn_duration"'] as const
export const CODEX_LINE_HINTS = ['"token_count"', '"task_started"', '"task_complete"', '"turn_aborted"', '"session_meta"', '"turn_context"', '"function_call"', '"custom_tool_call"'] as const
const CLAUDE_LINE_HINT = new RegExp(CLAUDE_LINE_HINTS.join('|'))
const CODEX_LINE_HINT = new RegExp(CODEX_LINE_HINTS.join('|'))

/** Incremental Claude transcript parser: feed lines as the file grows.
 *  Duplicate `message.id`s collapse to their per-counter maximum here; the
 *  aggregate does the same across files. */
export class ClaudeTranscriptParser {
  private readonly messages = new Map<string, ClaudeMessageUsage>()
  private readonly turns: TurnInterval[] = []
  private cwd: string | null = null

  feed(line: string): void {
    if (!line || !CLAUDE_LINE_HINT.test(line)) return
    let e: Obj
    try {
      e = obj(JSON.parse(line))
    } catch {
      return
    }
    const at = stamp(e.timestamp)
    if (!Number.isFinite(at)) return
    if (this.cwd === null && typeof e.cwd === 'string' && e.cwd) this.cwd = e.cwd
    if (e.type === 'assistant') {
      const m = obj(e.message)
      const u = obj(m.usage)
      if (typeof m.id !== 'string' || !m.id || m.usage === undefined) return
      const next: ClaudeMessageUsage = {
        id: m.id,
        at,
        ...(Array.isArray(m.content) ? { toolCalls: m.content.filter(c => obj(c).type === 'tool_use').length } : {}),
        freshIn: count(u.input_tokens) + count(u.cache_creation_input_tokens),
        cacheWrite: count(u.cache_creation_input_tokens),
        cacheRead: count(u.cache_read_input_tokens),
        out: count(u.output_tokens),
        ...(typeof m.model === 'string' && m.model ? { model: m.model } : {}),
        ...(u.cache_creation !== undefined ? { cacheWrite1h: count(obj(u.cache_creation).ephemeral_1h_input_tokens) } : {}),
        ...(typeof u.speed === 'string' && u.speed ? { speed: u.speed } : {}),
      }
      const prev = this.messages.get(m.id)
      this.messages.set(m.id, prev ? mergeMax(prev, next) : next)
    } else if (e.type === 'system' && e.subtype === 'turn_duration') {
      const ms = count(e.durationMs)
      if (ms > 0) this.turns.push({ start: at - ms, end: at })
    }
  }

  result(): ClaudeTranscriptUsage {
    return { messages: [...this.messages.values()], turns: [...this.turns], cwd: this.cwd }
  }

  /** 523: a parser that carries on from a saved `result()` (the ledger's file store, across a restart). Null unless
   *  every record is one `feed` could have made (r2: a cache on disk may hold anything). */
  static from(saved: unknown): ClaudeTranscriptParser | null {
    const s = obj(saved)
    if (!Array.isArray(s.messages) || !Array.isArray(s.turns) || !nullableString(s.cwd)) return null
    if (!s.messages.every(savedMessage) || !s.turns.every(savedTurn)) return null
    const p = new ClaudeTranscriptParser()
    for (const m of s.messages as ClaudeMessageUsage[]) p.messages.set(m.id, m)
    p.turns.push(...(s.turns as TurnInterval[]))
    p.cwd = s.cwd as string | null
    return p
  }
}

export function parseClaudeTranscript(lines: Iterable<string>): ClaudeTranscriptUsage {
  const p = new ClaudeTranscriptParser()
  for (const line of lines) p.feed(line)
  return p.result()
}

export function mergeMax(a: ClaudeMessageUsage, b: ClaudeMessageUsage): ClaudeMessageUsage {
  return {
    id: a.id,
    at: Math.min(a.at, b.at),
    freshIn: Math.max(a.freshIn, b.freshIn),
    cacheWrite: Math.max(a.cacheWrite, b.cacheWrite),
    cacheRead: Math.max(a.cacheRead, b.cacheRead),
    out: Math.max(a.out, b.out),
    ...(a.toolCalls !== undefined || b.toolCalls !== undefined ? { toolCalls: Math.max(a.toolCalls ?? 0, b.toolCalls ?? 0) } : {}),
    ...((a.model ?? b.model) ? { model: a.model ?? b.model } : {}),
    ...(a.cacheWrite1h !== undefined || b.cacheWrite1h !== undefined ? { cacheWrite1h: Math.max(a.cacheWrite1h ?? 0, b.cacheWrite1h ?? 0) } : {}),
    ...((a.speed ?? b.speed) ? { speed: a.speed ?? b.speed } : {}),
  }
}

/** Codex cumulative usage as observed at one `token_count` event. */
export interface CodexTotalSample {
  at: number
  input: number
  cached: number
  /** Input of this provider turn, distinct from cumulative usage. */
  context?: number
  out: number
  /** Model of the turn this total was reported in (the latest turn_context). */
  model?: string
}

export interface CodexRolloutUsage {
  samples: CodexTotalSample[]
  toolCalls?: number[]
  turns: TurnInterval[]
  /** Start stamps of turns still running (task_started without an end). */
  open: number[]
  cwd: string | null
}

/** Incremental Codex rollout parser; an open turn survives between feeds. */
export class CodexRolloutParser {
  private readonly samples: CodexTotalSample[] = []
  private readonly toolCalls: number[] = []
  private readonly turns: TurnInterval[] = []
  private readonly open = new Map<string, number>()
  private cwd: string | null = null
  private model: string | null = null

  feed(line: string): void {
    if (!line || !CODEX_LINE_HINT.test(line)) return
    let e: Obj
    try {
      e = obj(JSON.parse(line))
    } catch {
      return
    }
    const p = obj(e.payload)
    const at = stamp(e.timestamp)
    if (e.type === 'session_meta') {
      if (this.cwd === null && typeof p.cwd === 'string' && p.cwd) this.cwd = p.cwd
      return
    }
    if (e.type === 'turn_context') {
      if (typeof p.model === 'string' && p.model) this.model = p.model
      return
    }
    if (e.type === 'response_item' && Number.isFinite(at) && (p.type === 'function_call' || p.type === 'custom_tool_call')) this.toolCalls.push(at)
    if (e.type !== 'event_msg' || !Number.isFinite(at)) return
    if (p.type === 'token_count') {
      const t = obj(obj(p.info).total_token_usage)
      if (typeof t.input_tokens !== 'number' && typeof t.output_tokens !== 'number') return
      const last = obj(obj(p.info).last_token_usage)
      this.samples.push({ at, ...(typeof last.input_tokens === 'number' ? { context: count(last.input_tokens) } : {}), input: count(t.input_tokens), cached: count(t.cached_input_tokens), out: count(t.output_tokens), ...(this.model ? { model: this.model } : {}) })
    } else if (p.type === 'task_started' && typeof p.turn_id === 'string') {
      if (!this.open.has(p.turn_id)) this.open.set(p.turn_id, at)
    } else if ((p.type === 'task_complete' || p.type === 'turn_aborted') && typeof p.turn_id === 'string') {
      const started = this.open.get(p.turn_id)
      if (started !== undefined) {
        this.open.delete(p.turn_id)
        if (at > started) this.turns.push({ start: started, end: at })
      }
    }
  }

  result(): CodexRolloutUsage {
    return { samples: [...this.samples], toolCalls: [...this.toolCalls], turns: [...this.turns], open: [...this.open.values()], cwd: this.cwd }
  }

  /** 523: everything `feed` needs to carry on, open turns by id and the current model included. */
  state(): { samples: CodexTotalSample[]; toolCalls?: number[]; turns: TurnInterval[]; open: Array<[string, number]>; cwd: string | null; model: string | null } {
    return { samples: [...this.samples], toolCalls: [...this.toolCalls], turns: [...this.turns], open: [...this.open], cwd: this.cwd, model: this.model }
  }

  /** 523: a parser that carries on from a saved `state()`. Null unless every record is one `feed` could have made. */
  static from(saved: unknown): CodexRolloutParser | null {
    const s = obj(saved)
    if (!Array.isArray(s.samples) || !Array.isArray(s.turns) || !Array.isArray(s.open) || !nullableString(s.cwd) || !nullableString(s.model)) return null
    if (s.toolCalls !== undefined && (!Array.isArray(s.toolCalls) || !s.toolCalls.every(Number.isFinite))) return null
    if (!s.samples.every(savedSample) || !s.turns.every(savedTurn)) return null
    if (!s.open.every((e) => Array.isArray(e) && e.length === 2 && typeof e[0] === 'string' && Number.isFinite(e[1]))) return null
    const p = new CodexRolloutParser()
    p.samples.push(...(s.samples as CodexTotalSample[]))
    p.toolCalls.push(...((s.toolCalls ?? []) as number[]))
    p.turns.push(...(s.turns as TurnInterval[]))
    for (const [turnId, at] of s.open as Array<[string, number]>) p.open.set(turnId, at)
    p.cwd = s.cwd as string | null
    p.model = s.model as string | null
    return p
  }
}

export function parseCodexRollout(lines: Iterable<string>): CodexRolloutUsage {
  const p = new CodexRolloutParser()
  for (const line of lines) p.feed(line)
  return p.result()
}

/** Codex tokens used inside the window: deltas of the cumulative totals whose
 *  event falls in the window. A decreasing total is a restarted process and
 *  its first sample counts from zero. */
export function codexCountsInWindow(samples: CodexTotalSample[], w: TimeWindow): TokenCounts {
  const out = zeroCounts()
  let prev: CodexTotalSample | null = null
  for (const s of samples) {
    const base = prev && s.input >= prev.input && s.out >= prev.out ? prev : null
    prev = s
    if (s.at < w.start || s.at >= w.end) continue
    const dIn = s.input - (base?.input ?? 0)
    const dCached = s.cached - (base?.cached ?? 0)
    const dOut = s.out - (base?.out ?? 0)
    if (dIn === 0 && dOut === 0) continue
    // input includes cached; a cached delta above the input delta is a
    // provider inconsistency, clamp rather than report negative fresh input.
    const cached = Math.max(0, Math.min(dCached, dIn))
    out.freshIn += dIn - cached
    out.cacheRead += cached
    out.out += dOut
    out.turns += 1
  }
  return out
}

/** Sum of deduped Claude messages whose timestamp is inside the window. */
export function claudeCountsInWindow(messages: Iterable<ClaudeMessageUsage>, w: TimeWindow): TokenCounts {
  const out = zeroCounts()
  for (const m of messages) {
    if (m.at < w.start || m.at >= w.end) continue
    out.freshIn += m.freshIn
    out.cacheWrite += m.cacheWrite
    out.cacheRead += m.cacheRead
    out.out += m.out
    out.turns += 1
  }
  return out
}

/** Milliseconds of the intervals that fall inside the window. Overlapping
 *  intervals (a parent turn and its subagent's) are merged first, so an
 *  agent is never working more than wall-clock time. */
export function workingMsInWindow(turns: TurnInterval[], w: TimeWindow): number {
  const clipped = turns
    .map((t) => ({ start: Math.max(t.start, w.start), end: Math.min(t.end, w.end) }))
    .filter((t) => t.end > t.start)
    .sort((a, b) => a.start - b.start)
  let total = 0
  let cur: TurnInterval | null = null
  for (const t of clipped) {
    if (cur && t.start <= cur.end) {
      cur.end = Math.max(cur.end, t.end)
      continue
    }
    if (cur) total += cur.end - cur.start
    cur = { ...t }
  }
  if (cur) total += cur.end - cur.start
  return total
}

/** Iterate `\n`-separated lines without building an array of every line. */
export function* splitLines(text: string): Generator<string> {
  let from = 0
  while (from < text.length) {
    const nl = text.indexOf('\n', from)
    if (nl === -1) {
      yield text.slice(from)
      return
    }
    yield text.slice(from, nl)
    from = nl + 1
  }
}
