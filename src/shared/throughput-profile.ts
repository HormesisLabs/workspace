/** Explicit user declarations only. Profiles do not establish independent quotas. */
export type ThroughputProvider = 'claude' | 'codex'

export interface CreateThroughputProfile {
  label: string
  provider: ThroughputProvider
  declaredMaxOutputTokensPerMinute?: number
}

export interface RegisterThroughputProfile extends CreateThroughputProfile {
  /** Opaque local reference, never an API key or provider account identifier. */
  id: string
}

export interface ThroughputProfile {
  readonly id: string
  readonly label: string
  readonly provider: ThroughputProvider
  readonly declaredMaxOutputTokensPerMinute: number | null
  /** Timestamp for the declaration; not provider-measured evidence. */
  readonly registeredAt: number
}

export interface ThroughputProfileBinding {
  readonly provider: ThroughputProvider
  readonly nativeSessionId: string
  readonly profileId: string
}

export const THROUGHPUT_PROFILE_LIMITS = Object.freeze({
  profiles: 128,
  bindings: 4096,
  labelLength: 80,
  nativeSessionIdLength: 256,
  fileBytes: 2 * 1024 * 1024
})
