/** Metadata only. Never pass input bytes, DOM text/values, or exception messages. */
export const INPUT_DIAG_LIMIT = 64
export const INPUT_DIAG_SAMPLE_MS = 1000
export const INPUT_DIAG_STAGES = ['data', 'key', 'pointer', 'focus', 'blur', 'show', 'hide', 'attach', 'detach', 'wf', 'wb', 'vf', 'vh', 'received', 'missing', 'ok', 'error'] as const
export type InputStage = typeof INPUT_DIAG_STAGES[number]
export type InputFocus = {
  doc?: 'visible' | 'hidden' | 'other'
  focused?: boolean
  visible?: boolean
  active?: boolean
  rendered?: boolean
  target?: 'self' | 'terminal' | 'editor' | 'control' | 'document' | 'other'
  window?: boolean
  contents?: boolean
}
type Row = { s: string; g: number; first: number; last: number; c: Partial<Record<InputStage, number>>; f?: InputFocus & { at: number; e: InputStage }; err?: string }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const errors = new Set(['EIO', 'EBADF', 'EPIPE', 'ESRCH', 'EINVAL'])
export function inputErrorCode(error: unknown): string {
  try {
    const code = (error as { code?: unknown } | null)?.code
    return typeof code === 'string' && errors.has(code) ? code : 'other'
  } catch { return 'other' }
}
function safeFocus(input: InputFocus): InputFocus {
  const result: InputFocus = {}
  for (const field of ['focused', 'visible', 'active', 'rendered', 'window', 'contents'] as const) {
    if (typeof input[field] === 'boolean') result[field] = input[field]
  }
  if (input.doc === 'visible' || input.doc === 'hidden' || input.doc === 'other') result.doc = input.doc
  if (['self', 'terminal', 'editor', 'control', 'document', 'other'].includes(input.target ?? '')) result.target = input.target
  return result
}

/** Fixed-capacity, interval counters. Overflow is explicit; no unbounded history. */
export class InputDiagnostics {
  private rows = new Map<string, Row>()
  private sampleAt = new Map<string, number>()
  private overflowRows = 0
  private overflowEvents = 0
  private sampleSecond = -1
  private samplesThisSecond = 0
  constructor(private readonly now: () => number = Date.now) {}

  count(sessionId: string, generation: number, stage: InputStage, focus?: () => InputFocus, error?: unknown): void {
    if (!INPUT_DIAG_STAGES.includes(stage)) return
    const at = this.now()
    const s = typeof sessionId === 'string' && sessionId.length === 36 && uuid.test(sessionId) ? sessionId.toLowerCase() : 'invalid'
    const g = Number.isSafeInteger(generation) && generation >= 0 ? generation : 0
    const key = `${s}:${g}`
    let row = this.rows.get(key)
    if (!row) {
      if (this.rows.size >= INPUT_DIAG_LIMIT) {
        const oldest = this.rows.keys().next().value!
        const evicted = this.rows.get(oldest)!
        this.overflowRows++
        this.overflowEvents += Object.values(evicted.c).reduce((a, b) => a + b, 0)
        this.rows.delete(oldest)
      }
      row = { s, g, first: at, last: at, c: {} }
      this.rows.set(key, row)
    }
    row.last = at
    row.c[stage] = (row.c[stage] ?? 0) + 1
    if (stage === 'error') row.err = inputErrorCode(error)
    // At most 1 snapshot/session/second and 8 snapshots/process/second.
    const second = Math.floor(at / INPUT_DIAG_SAMPLE_MS)
    if (second !== this.sampleSecond) { this.sampleSecond = second; this.samplesThisSecond = 0; this.sampleAt.clear() }
    if (focus && this.sampleAt.get(key) !== second && this.samplesThisSecond < 8) {
      this.sampleAt.set(key, second)
      this.samplesThisSecond++
      try { row.f = { ...safeFocus(focus()), at, e: stage } } catch { /* diagnostics never block input */ }
    }
  }

  /** <=129 lines, each <=500 chars (existing PERF_REPORT transport limit). */
  drain(side: 'renderer' | 'main'): string[] {
    const lines: string[] = []
    if (this.overflowRows) lines.push(`[input:${side}] ${JSON.stringify({ overflowRows: this.overflowRows, overflowEvents: this.overflowEvents })}`)
    for (const row of this.rows.values()) {
      // Individual counts saturate in the serialized view; stored counters are
      // numeric only. Even a malicious packet storm cannot grow a log line.
      const c = Object.fromEntries(Object.entries(row.c).map(([k, v]) => [k, Math.min(v!, 999999999)]))
      const { f, ...counts } = row
      lines.push(`[input:${side}] ${JSON.stringify({ ...counts, c })}`)
      if (f) lines.push(`[input:${side}] ${JSON.stringify({ s: row.s, g: row.g, f })}`)
    }
    this.rows.clear()
    this.overflowRows = 0
    this.overflowEvents = 0
    return lines
  }
}
