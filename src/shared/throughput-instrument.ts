/** Observed activity, never a quota or model-speed capacity percentage. */
export interface ThroughputInstrument {
  key: string
  provider: 'claude' | 'codex'
  profile: { id: string; label: string } | null
  scope: 'provider' | 'profile'
  /** Includes cache reads and writes. */
  inputRate?: number | null
  /** Uncached input per minute (not served from the prompt cache). */
  freshInputRate?: number | null
  inputAt?: number | null
  outputAt?: number | null
  currentRate: number | null
  unit: 'output-tokens/min'
  maximum: { value: number; source: 'declared' | 'provider-measured'; at: number } | null
  observedPeak: number | null
  activeWorkers: number
  samples: Array<{ at: number; rate: number | null; inputRate?: number | null; sampleCount: number }>
  sampleCount: number
  lastEvidenceAt: number | null
  freshness: 'fresh' | 'stale' | 'unavailable'
}
