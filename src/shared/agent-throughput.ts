/** Measurement only. No estimate of model generation speed or remaining capacity. */
export interface ThroughputBucket {
  minute: number
  inputTokens?: number
  /** Uncached input: tokens not served from the prompt cache. Absent on a sample that could not tell. */
  freshInputTokens?: number
  freshInputSamples?: number
  inputSamples?: number
  inputAt?: number
  outputAt?: number
  outputTokens: number
  usageSamples: number
  completedTurns: number
  durationSamples: number
  turnDurationMs: number
  pairedSamples: number
  pairedOutputTokens: number
  pairedElapsedMs: number
}
export interface ThroughputSnapshot {
  version: 1
  provider: 'claude' | 'codex'
  profileId: string | null
  source: 'claude-jsonl-undocumented' | 'codex-rollout-undocumented'
  windowStart: number
  windowEnd: number
  lastEvidenceAt: number | null
  ageMs: number | null
  freshness: 'fresh' | 'stale' | 'unavailable'
  sampleCount: number
  durationSampleCount: number
  pairedSampleCount: number
  outputTokens: number | null
  inputTokensPerMinute?: number | null
  /** Null unless every input sample in the window also reported its uncached share. */
  freshInputTokensPerMinute?: number | null
  outputTokensPerMinute: number | null
  completedTurns: number
  completedTurnsPerMinute: number | null
  meanTurnDurationMs: number | null
  effectiveOutputTokensPerSecond: number | null
  /** Native tool result timestamps do not isolate permission/execution/generation time. */
  toolWaitMs: null
  generationMs: null
  activeTurnElapsedMs: number | null
  quota: null | { source: 'codex-rollout-undocumented' | 'claude-statusline'; observedAt: number; stale: boolean;
    windows: Array<{ windowMinutes: number; usedPercent: number; resetsAt: number | null; trend?: { from: number; to: number; samples: number; percentPerHour: number } }> }
  throttle: null | { kind: 'usage-limit'; observedAt: number; stale: boolean }
  historyLimited: boolean
}
