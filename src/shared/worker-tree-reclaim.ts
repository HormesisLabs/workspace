export interface ReclaimPreview {
  tree: string
  eligible: boolean
  reason: string
  token: string | null
  lane?: string
  project?: string
  owner?: string
  head?: string
  dirty?: boolean
  bytes?: number
}
export interface ReclaimResult {
  tree: string
  ok: boolean
  reason: string
  rescue?: string
  beforeBytes?: number
  afterBytes?: number
  deltaBytes?: number
}
