import type { AgentCompactionActivity } from '../../../shared/agent-activity'

type Obj = Record<string, unknown>
const object = (v: unknown): Obj => v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {}
const identifier = (v: unknown): string | null => typeof v === 'string' && v.length > 0 && v.length <= 512 ? v : null
export const COMPACTION_LEASE_MS = 10 * 60_000

/** One phase per exact provider session. No percentage protocol is currently evidenced. */
export class CompactionTracker {
  private value: AgentCompactionActivity | null = null
  private resumedAt = -Infinity
  private seen = new Set<string>()
  constructor(private provider: 'claude' | 'codex', private sessionId: string) {}
  reset(): void { this.value = null; this.seen.clear(); this.resumedAt = -Infinity }
  snapshot(now = Date.now()): AgentCompactionActivity | null {
    const v = this.value
    if (!v) return null
    if (v.status === 'compacting' && now - v.updatedAt > COMPACTION_LEASE_MS) {
      this.value = { ...v, status: 'unknown', reason: 'expired', elapsedMs: null }
    }
    const current = this.value!
    return { ...current, elapsedMs: current.status === 'compacting' && current.startedAt !== null
      ? Math.min(COMPACTION_LEASE_MS, Math.max(0, now - current.startedAt)) : current.elapsedMs }
  }
  hook(event: string, at: number): void {
    if (this.provider !== 'claude' || !['PreCompact', 'PostCompact'].includes(event)) return
    // A batch can read the boundary before draining the earlier hook receipt.
    // Recover its duration without reopening a completed phase.
    const previous = this.value
    if (event === 'PreCompact' && previous?.status === 'completed' && previous.startedAt === null &&
      previous.endedAt !== null && at <= previous.endedAt && previous.endedAt - at <= COMPACTION_LEASE_MS) {
      this.value = { ...previous, startedAt: at, elapsedMs: previous.endedAt - at, timingSource: 'observed' }
      return
    }
    this.transition(event === 'PreCompact', at, 'claude-hook', 'observed', null, `${event}:${at}`)
  }
  private transition(start: boolean, at: number, source: AgentCompactionActivity['evidenceSource'], timing: AgentCompactionActivity['timingSource'], phaseId: string | null, key: string): void {
    if ((start && at <= this.resumedAt) || !Number.isFinite(at) || this.seen.has(key) || (this.value && at < this.value.updatedAt)) return
    this.seen.add(key)
    while (this.seen.size > 64) this.seen.delete(this.seen.values().next().value!)
    const previous = this.value
    // Boundary and PostCompact can describe the same completion. Keep its paired duration.
    if (!start && previous?.status === 'completed' && phaseId === null && previous.phaseId === null &&
      source !== previous.evidenceSource && at - previous.updatedAt < 5000) return
    if (start && previous?.status === 'compacting' && previous.phaseId === phaseId) return
    // A completion for a different native item cannot finish the current item.
    if (!start && previous?.status === 'compacting' && phaseId && previous.phaseId && phaseId !== previous.phaseId) return
    const paired = !start && previous?.status === 'compacting' && at - previous.updatedAt <= COMPACTION_LEASE_MS
    const startedAt = start ? at : paired ? previous!.startedAt : null
    this.value = {
      provider: this.provider, sessionId: this.sessionId, phase: 'compaction', phaseId,
      status: start ? 'compacting' : 'completed', startedAt, endedAt: start ? null : at,
      elapsedMs: !start && startedAt !== null ? Math.max(0, at - startedAt) : null,
      updatedAt: at, evidenceSource: source, timingSource: paired ? previous!.timingSource : timing,
      progress: { mode: 'indeterminate', percent: null }, reason: start ? 'native-start' : 'native-end',
    }
  }
  ingest(e: Obj, observedAt: number): void {
    const nativeAt = typeof e.timestamp === 'string' ? Date.parse(e.timestamp) : NaN
    const at = Number.isFinite(nativeAt) ? nativeAt : observedAt
    const timing = Number.isFinite(nativeAt) ? 'native' : 'observed'
    const b = object(e.payload)
    if (identifier(b.thread_id) && b.thread_id !== this.sessionId) return
    if (this.provider === 'claude' && e.type === 'system' && e.subtype === 'compact_boundary') {
      this.transition(false, at, 'claude-jsonl', timing, null, `boundary:${e.uuid ?? at}`)
    } else if (this.provider === 'codex') {
      const item = object(b.item)
      if (e.type === 'event_msg' && ['item_started', 'item_completed'].includes(String(b.type)) &&
        ['ContextCompaction', 'contextCompaction'].includes(String(item.type)) && identifier(item.id)) {
        const startMs = typeof b.started_at_ms === 'number' && Number.isFinite(b.started_at_ms) ? b.started_at_ms : null
        const endMs = typeof b.completed_at_ms === 'number' && Number.isFinite(b.completed_at_ms) ? b.completed_at_ms : null
        if (b.type === 'item_completed' && startMs !== null && endMs !== null && startMs <= endMs) {
          this.transition(true, startMs, 'codex-rollout', 'native', identifier(item.id), `item_started:${item.id}`)
        }
        this.transition(b.type === 'item_started', (b.type === 'item_started' ? startMs : endMs) ?? at, 'codex-rollout', (b.type === 'item_started' ? startMs : endMs) !== null ? 'native' : timing, identifier(item.id), `${b.type}:${item.id}`)
      } else if ((e.type === 'event_msg' && b.type === 'context_compacted') || e.type === 'compacted') {
        this.transition(false, at, 'codex-rollout', timing, null, `compacted:${at}`)
      }
    }
    const resumed = this.provider === 'claude' ? ['assistant', 'user'].includes(String(e.type)) && e.isMeta !== true && e.isCompactSummary !== true
      : (e.type === 'response_item' && ['message', 'function_call', 'custom_tool_call'].includes(String(b.type))) ||
        (e.type === 'event_msg' && ['task_complete', 'turn_aborted', 'task_started'].includes(String(b.type)))
    if (resumed) this.resumedAt = Math.max(this.resumedAt, at)
    if (resumed && this.value?.status === 'compacting' && at >= this.value.updatedAt) {
      this.value = { ...this.value, status: 'interrupted', endedAt: at, elapsedMs: this.value.startedAt === null ? null : Math.min(COMPACTION_LEASE_MS, at - this.value.startedAt), updatedAt: at, reason: 'subsequent-activity' }
    }
  }
}
