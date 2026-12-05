import type { ThroughputInstrument } from './throughput-instrument'
import type { ThroughputSnapshot } from './agent-throughput'
/** Native transcript evidence; completion means a result exists, not task success. */
export interface AgentToolActivity {
  provider: 'claude' | 'codex'
  sessionId: string
  toolId: string
  toolName: string
  summary: string | null
  status: 'started' | 'completed' | 'error'
  evidenceSource: 'claude-jsonl' | 'codex-rollout'
  timestamp: string | null
  observedAt: number
}
export interface AgentActivitySnapshot {
  providerInstrument?: ThroughputInstrument
  accountInstrument?: ThroughputInstrument | null
  throughput?: ThroughputSnapshot
  providerThroughput?: ThroughputSnapshot
  throughputPersistence?: 'memory' | 'ready' | 'error'

  /** Optional for older snapshot producers; absent/null means no phase evidence. */
  compaction?: AgentCompactionActivity | null
  latest: AgentToolActivity | null
  /** Includes overlapping calls, capped at 128. No implied child-agent identity. */
  active: AgentToolActivity[]
  availability: 'available' | 'unresolved-session' | 'unavailable'
  /** Initial history or oversized records were omitted. */
  historyLimited: boolean
}

/** A provider phase, never derived from token usage, tool names or PTY text. */
export interface AgentCompactionActivity {
  provider: 'claude' | 'codex'
  sessionId: string
  phase: 'compaction'
  status: 'compacting' | 'completed' | 'interrupted' | 'unknown'
  phaseId: string | null
  startedAt: number | null
  endedAt: number | null
  elapsedMs: number | null
  updatedAt: number
  evidenceSource: 'claude-hook' | 'claude-jsonl' | 'codex-rollout'
  /** Hooks use receipt time; transcript records use native timestamps. */
  timingSource: 'native' | 'observed'
  progress: { mode: 'indeterminate'; percent: null }
  reason: 'native-start' | 'native-end' | 'subsequent-activity' | 'expired'
}
