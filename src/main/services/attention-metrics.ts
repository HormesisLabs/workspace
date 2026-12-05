import { appendFileSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { ATTENTION_CHANNELS, type AttentionChannel } from '../../shared/attention-policy'

export interface AttentionEvent {
  at: number
  /** `suppressed` (489): an ask a learned "Not a question" rule kept off Needs you. `calm` (671): an inferred ask recorded in
   *  Needs you without an alert, because its agent's own OSC 7501 report said it was not blocked (`rule` = `osc7501:<state>`). */
  kind: 'routed' | 'shown' | 'closed' | 'not-needed' | 'acted' | 'suppressed' | 'calm'
  key: string
  source: string
  rule: string
  admission?: string
  channel?: AttentionChannel
  /** `suppressed`: the rule's agent half and when the founder taught it. */
  agent?: string
  learnedAt?: number
}
export interface AttentionMetricsView {
  channels: Record<string, number>
  interrupts: number
  bySource: Record<string, number>
  outcomes: Record<string, number>
  since: number
  auditError?: boolean
}
/** Counts admitted presentations, not policy evaluations. No titles, commands or transcript text. */
export class AttentionMetrics {
  private events: AttentionEvent[]
  private auditError = false
  constructor(private now: () => number = Date.now, history: AttentionEvent[] = [], private append: (e: AttentionEvent) => void = () => {}) {
    this.events = history.filter(e => e && Number.isFinite(e.at) && typeof e.key === 'string' && typeof e.source === 'string' && typeof e.rule === 'string')
  }
  record(e: Omit<AttentionEvent, 'at'>): void {
    const at = this.now()
    this.events = this.events.filter(x => x.at > at - 86400000)
    // An update/replay of the same incident never counts as another interruption.
    if (e.kind === 'shown') {
      const previous = this.events.findLast(x => x.key === e.key && (x.kind === 'shown' || x.kind === 'closed'))
      if (previous?.kind === 'shown') return
    }
    const event = { ...e, at }
    this.events.push(event)
    try { this.append(event) } catch { this.auditError = true }
    if (this.events.length > 50000) { this.events.splice(0, this.events.length - 50000); this.auditError = true }
  }
  stats(): AttentionMetricsView {
    const since = this.now() - 86400000
    this.events = this.events.filter(e => e.at > since)
    const channels = Object.fromEntries(ATTENTION_CHANNELS.map(c => [c, 0]))
    const bySource: Record<string, number> = {}, outcomes: Record<string, number> = {}
    let interrupts = 0
    for (const e of this.events) {
      if (e.kind === 'routed' && e.channel && e.channel in channels) channels[e.channel]++
      if (e.kind === 'shown') { interrupts++; bySource[e.source] = (bySource[e.source] ?? 0) + 1 }
      else if (e.kind !== 'routed') outcomes[e.kind] = (outcomes[e.kind] ?? 0) + 1
    }
    return { channels, interrupts, bySource, outcomes, since, ...(this.auditError ? { auditError: true } : {}) }
  }
}

let live: AttentionMetrics | undefined
export function attentionMetrics(): AttentionMetrics {
  if (live) return live
  return live = openAttentionMetrics(join(app.getPath('userData'), 'attention'))
}

/** Journal adapter kept separate from Electron so restart/retention can be verified on an isolated directory. */
export function openAttentionMetrics(dir: string, now: () => number = Date.now): AttentionMetrics {
  const day = (at: number) => new Date(at).toISOString().slice(0, 10)
  const file = (at: number) => join(dir, `interrupts-${day(at)}.jsonl`)
  const history: AttentionEvent[] = []
  // Two UTC partitions cover a rolling 24 hours across a restart.
  for (const at of [now() - 86400000, now()]) {
    try {
      for (const line of readFileSync(file(at), 'utf8').split('\n')) {
        try { history.push(JSON.parse(line)) } catch { /* partial last write */ }
      }
    } catch { /* first run has no journal */ }
  }
  let cleanedDay = ''
  return new AttentionMetrics(now, history, e => {
    mkdirSync(dir, { recursive: true })
    // Keep eight daily partitions; only exact journal filenames are eligible.
    if (cleanedDay !== day(e.at)) {
      for (const name of readdirSync(dir)) {
        const match = /^interrupts-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name)
        if (match && Date.parse(match[1]) < e.at - 8 * 86400000) { try { unlinkSync(join(dir, name)) } catch { /* retry next write */ } }
      }
      cleanedDay = day(e.at)
    }
    appendFileSync(file(e.at), JSON.stringify(e) + '\n')
  })
}

/** 489 s2: every `suppressed` event still in the journal (its eight daily partitions), oldest first. What a learned
 *  "Not a question" rule hid, for its row in Settings; nothing older than the journal keeps is known. */
export function readSuppressed(dir: string): AttentionEvent[] {
  const out: AttentionEvent[] = []
  let names: string[] = []
  try { names = readdirSync(dir).filter(n => /^interrupts-\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort() } catch { return out }
  for (const name of names) {
    let text = ''
    try { text = readFileSync(join(dir, name), 'utf8') } catch { continue }
    for (const line of text.split('\n')) {
      if (!line.includes('"suppressed"')) continue
      try { const e = JSON.parse(line); if (e?.kind === 'suppressed' && typeof e.agent === 'string' && typeof e.source === 'string' && Number.isFinite(e.at)) out.push(e) } catch { /* partial last write */ }
    }
  }
  return out
}
export const suppressedHistory = (): AttentionEvent[] => readSuppressed(join(app.getPath('userData'), 'attention'))
