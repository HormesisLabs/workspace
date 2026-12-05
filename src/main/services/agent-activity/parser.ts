import { ThroughputTracker } from './throughput'
import { CompactionTracker } from './phase'
import type { AgentToolActivity } from '../../../shared/agent-activity'
type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {}
const id = (v: unknown): string | null => typeof v === 'string' && v.length > 0 && v.length <= 512 ? v : null
const bounded = (v: unknown, n: number): string | null => typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, n) : null
function summary(input: unknown): string | null {
  if (typeof input === 'string') {
    try { input = JSON.parse(input) } catch { return bounded(input, 240) }
  }
  const p = obj(input)
  return bounded(p.file_path ?? p.path ?? p.command ?? p.cmd, 240)
}

/** Stateful correlation is confined to one exact provider session. */
export class ActivityParser {
  private calls = new Map<string, AgentToolActivity>()
  latest: AgentToolActivity | null = null
  readonly throughput: ThroughputTracker
  readonly compaction: CompactionTracker
  constructor(readonly provider: 'claude' | 'codex', readonly sessionId: string, throughput?: ThroughputTracker) { this.throughput = throughput ?? new ThroughputTracker(provider, sessionId); this.compaction = new CompactionTracker(provider, sessionId) }
  get active(): AgentToolActivity[] { return [...this.calls.values()].filter(x => x.status === 'started').slice(-128) }
  reset(): void { this.calls.clear(); this.latest = null; this.compaction.reset(); this.throughput.reset() }
  ingest(line: string, observedAt = Date.now()): void {
    let e: Obj
    try { e = obj(JSON.parse(line)) } catch { return }
    // Never attribute sidechain records or explicit foreign sessions to a pane.
    if (e.isSidechain === true || (id(e.sessionId) && e.sessionId !== this.sessionId) ||
      (id(e.session_id) && e.session_id !== this.sessionId)) return
    this.throughput.ingest(e, observedAt)
    this.compaction.ingest(e, observedAt)
    const timestamp = typeof e.timestamp === 'string' && Number.isFinite(Date.parse(e.timestamp)) ? e.timestamp : null
    const accept = (b: Obj, start: boolean, toolId: unknown, error = false): void => {
      const key = id(toolId)
      if (!key) return
      const prior = this.calls.get(key)
      if (start && prior) return
      if (!start && (!prior || prior.status !== 'started')) return
      const name = start ? bounded(b.name, 96) : prior!.toolName
      if (!name) return
      const activity: AgentToolActivity = {
        provider: this.provider, sessionId: this.sessionId, toolId: key,
        toolName: name, summary: start ? summary(b.input ?? b.arguments) : prior!.summary,
        status: start ? 'started' : error ? 'error' : 'completed',
        evidenceSource: this.provider === 'claude' ? 'claude-jsonl' : 'codex-rollout', timestamp, observedAt,
      }
      this.calls.delete(key); this.calls.set(key, activity); this.latest = activity
      while (this.calls.size > 1024) this.calls.delete(this.calls.keys().next().value!)
    }
    if (this.provider === 'claude') {
      const blocks = obj(e.message).content
      if (!Array.isArray(blocks)) return
      for (const raw of blocks) {
        const b = obj(raw)
        if (e.type === 'assistant' && b.type === 'tool_use') accept(b, true, b.id)
        if (e.type === 'user' && b.type === 'tool_result') accept(b, false, b.tool_use_id, b.is_error === true)
      }
    } else if (e.type === 'response_item') {
      const b = obj(e.payload)
      if (b.type === 'function_call' || b.type === 'custom_tool_call') accept(b, true, b.call_id)
      if (b.type === 'function_call_output' || b.type === 'custom_tool_call_output') {
        // Only structured failure evidence; natural-language output is not a status protocol.
        let output = b.output
        if (typeof output === 'string') { try { output = JSON.parse(output) } catch { /* opaque output */ } }
        const result = obj(output)
        const code = result.exit_code ?? obj(result.metadata).exit_code
        accept(b, false, b.call_id, result.is_error === true || result.isError === true || (typeof code === 'number' && code !== 0))
      }
    }
  }
}
