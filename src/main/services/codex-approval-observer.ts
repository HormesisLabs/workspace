import { readCodexGuardianReviews, type GuardianReview } from './codex-approval-evidence'
import { permissionCandidate, type CodexInvocationObservation } from './codex-invocation-evidence'
import { getLogger } from './logger'

export type CodexPermissionObservation = CodexInvocationObservation
/** 279 r3: what an allow proves. `ran` only when the same invocation's PostToolUse was observed;
 *  `invocationId` is the native call id whose PostToolUse would prove it later. */
export type ApprovalProof = { ran: boolean; invocationId?: string }
const RETIRED_LIMIT = 4096

function evictionIdentities(r: CodexPermissionObservation): string[] {
  const keys = [JSON.stringify(['action', r.providerSessionId, r.rootTurnId, r.actionKey])]
  if (r.nativeToolUseId) keys.push(JSON.stringify(['native', r.paneId, r.nativeToolUseId]))
  return keys
}

function related(a: CodexPermissionObservation, b: CodexPermissionObservation): boolean {
  return (a.providerSessionId === b.providerSessionId && a.rootTurnId === b.rootTurnId && a.actionKey === b.actionKey) ||
    (!!a.nativeToolUseId && a.paneId === b.paneId && a.nativeToolUseId === b.nativeToolUseId)
}
function nativePre(history: Map<string, CodexPermissionObservation>, request: CodexPermissionObservation): string | undefined {
  const pre = [...history.values()].filter(r => r.event === 'PreToolUse' && r.paneId === request.paneId &&
    r.providerSessionId === request.providerSessionId && r.rootTurnId === request.rootTurnId && r.actionKey === request.actionKey)
  return pre.length === 1 ? pre[0].nativeToolUseId : request.nativeToolUseId
}
/** Guardian reviews lack native call IDs. History must therefore participate in
 * correlation even after completion: deleting A must never give A's review to B.
 * Equal actions within one provider turn stay visible rather than being guessed. */
export class CodexApprovalObserver {
  private history = new Map<string, CodexPermissionObservation>()
  private pending = new Map<string, { request: CodexPermissionObservation; current: () => boolean; resolve: (proof: ApprovalProof) => void; denied?: () => void; evidenceAfter: number; incomplete: boolean }>()
  private consumed = new Set<string>()
  private diagnosticReasons = new Map<string, string>()
  // Fence only the identities whose evidence was discarded. Hook timestamps
  // precede delivery; unrelated panes/actions must not inherit a recent fence.
  private evictionFences = new Map<string, number>()
  // Overflow folds the oldest identity's fence into this conservative fallback,
  // not the current eviction time. Pending requests keep their admission fence.
  private evictedBefore = -Infinity
  private loggedEviction = false
  private timer?: ReturnType<typeof setTimeout>
  private polling = false
  constructor(private read: (parent: string) => Promise<GuardianReview[]> = readCodexGuardianReviews) {}

  /** `resolve` runs when an allow is matched (its proof says whether the exec is known to have RUN);
   *  279 r3: `denied` when a deny is matched. */
  track(request: CodexPermissionObservation, current: () => boolean, resolve: (proof: ApprovalProof) => void, denied?: () => void): void {
    const key = JSON.stringify([request.paneId, request.requestId, request.providerSessionId, request.rootTurnId, request.actionKey, request.event])
    if (this.history.has(key)) return
    this.sweep()
    this.history.set(key, { ...request })
    const evidenceAfter = this.evidenceFence(request)
    if (current()) this.pending.set(key, { request: { ...request }, current, resolve, denied,
      evidenceAfter, incomplete: request.observedAt <= evidenceAfter })
    this.trim()
    getLogger('codex-approval').info('Native approval observation', {
      ...request, pending: this.pending.has(key), historySize: this.history.size,
      related: [...this.history.entries()].filter(([, r]) => r.providerSessionId === request.providerSessionId &&
        r.rootTurnId === request.rootTurnId && r.actionKey === request.actionKey).slice(0, 16)
        .map(([id, r]) => ({ event: r.event, requestId: r.requestId, nativeToolUseId: r.nativeToolUseId,
          observationId: r.observationId, pending: this.pending.has(id) })),
    })
    this.schedule()
  }
  forget(paneId: string, requestId?: string): void {
    for (const [key, entry] of this.pending) if (entry.request.paneId === paneId && (!requestId || requestId === entry.request.requestId)) this.pending.delete(key)
    this.sweep()
    this.trim()
  }
  private sweep(): void {
    // Age alone never retires a live approval. Exact completion, turn/exit
    // forget(), or the authoritative current() predicate releases its callbacks.
    for (const [key, entry] of this.pending) if (!entry.current()) this.pending.delete(key)
    if (!this.pending.size) {
      clearTimeout(this.timer); this.timer = undefined
      this.diagnosticReasons.clear()
    }
  }
  private evidenceFence(request: CodexPermissionObservation): number {
    return Math.max(this.evictedBefore, ...evictionIdentities(request).map(key => this.evictionFences.get(key) ?? -Infinity))
  }
  private fenceEviction(observation: CodexPermissionObservation): void {
    // Use the time evidence was lost, not its old hook timestamp: a delayed
    // hook between that timestamp and a never-consumed review is still unsafe.
    const at = Math.max(Date.now(), observation.observedAt)
    for (const key of evictionIdentities(observation)) {
      const latest = Math.max(this.evictionFences.get(key) ?? -Infinity, at)
      this.evictionFences.delete(key)
      this.evictionFences.set(key, latest)
      if (this.evictionFences.size > RETIRED_LIMIT) {
        const [oldest, fence] = this.evictionFences.entries().next().value!
        this.evictedBefore = Math.max(this.evictedBefore, fence)
        this.evictionFences.delete(oldest)
      }
    }
  }
  private eviction(): void {
    if (this.loggedEviction) return
    this.loggedEviction = true
    getLogger('codex-approval').debug('Evicting retired approval evidence', { limit: RETIRED_LIMIT })
  }
  private trim(): void {
    // Live obligations are not an archive and have no eviction cap. Memory is
    // O(live pending + RETIRED_LIMIT), never O(process-lifetime hook traffic).
    if (this.history.size - this.pending.size > RETIRED_LIMIT) {
      const entries = [...this.pending.values()]
      const protectedKeys = new Set<string>()
      const nativeIds = new Set<string>()
      for (const [key, observation] of this.history) {
        if (entries.some(entry => related(observation, entry.request))) {
          protectedKeys.add(key)
          if (observation.nativeToolUseId) nativeIds.add(JSON.stringify([observation.paneId, observation.nativeToolUseId]))
        }
      }
      for (const [key, observation] of this.history) {
        if (observation.nativeToolUseId && nativeIds.has(JSON.stringify([observation.paneId, observation.nativeToolUseId]))) protectedKeys.add(key)
      }
      // Prefer unrelated settled evidence; retain PRE/POST and contradictory
      // native IDs needed to prove an already-pending request.
      for (const protect of [true, false]) {
        for (const [key, observation] of this.history) {
          if (this.history.size - this.pending.size <= RETIRED_LIMIT) break
          if (this.pending.has(key) || (protect && protectedKeys.has(key))) continue
          if (protectedKeys.has(key)) {
            // An adversarial single turn can itself exceed the archive budget.
            // Keep every pending entry but stop inference with incomplete proof.
            for (const entry of entries) {
              if (related(observation, entry.request) || [...this.history.values()].some(r =>
                related(r, entry.request) && !!r.nativeToolUseId && r.paneId === observation.paneId && r.nativeToolUseId === observation.nativeToolUseId)) entry.incomplete = true
            }
          }
          this.history.delete(key)
          this.fenceEviction(observation)
          this.eviction()
        }
      }
    }
    while (this.consumed.size > RETIRED_LIMIT) {
      this.consumed.delete(this.consumed.values().next().value!)
      this.eviction()
    }
    while (this.diagnosticReasons.size > RETIRED_LIMIT) {
      this.diagnosticReasons.delete(this.diagnosticReasons.keys().next().value!)
      this.eviction()
    }
  }
  private schedule(): void {
    if (this.timer || this.polling || !this.pending.size) return
    this.timer = setTimeout(() => { this.timer = undefined; void this.poll().catch(() => { /* observer failure never answers a request */ }) }, 1000)
    this.timer.unref?.()
  }
  async poll(): Promise<void> {
    if (this.polling) return
    this.polling = true
    try {
      this.sweep()
      this.trim()
      for (const parent of new Set([...this.pending.values()].map(e => e.request.providerSessionId))) {
        let reviews: GuardianReview[]
        try { reviews = await this.read(parent) } catch { continue }
        for (const review of reviews) {
          if ((review.outcome !== 'allow' && review.outcome !== 'deny') || this.consumed.has(review.id)) continue
          const decision = permissionCandidate([...this.history.entries()], review, reviews)
          if (!decision.key) {
            if (this.diagnosticReasons.get(review.id) !== decision.reason) {
              this.diagnosticReasons.set(review.id, decision.reason)
              this.trim()
              getLogger('codex-approval').info('Observed approval held', {
                reviewId: review.id, reason: decision.reason, providerSessionId: review.parentSessionId,
                rootTurnId: review.rootTurnId, actionKey: review.actionKey,
              })
            }
            continue
          }
          const key = decision.key
          const request = this.history.get(key)!
          const entry = this.pending.get(key)
          if (!entry || entry.incomplete || !entry.current() || review.requestedAt <= entry.evidenceAfter || request.observedAt > review.requestedAt ||
            review.completedAt < review.requestedAt || review.completedAt > Date.now()) continue
          // Never reuse this review, including after a duplicate hook delivery.
          this.consumed.add(review.id)
          this.pending.delete(key)
          this.diagnosticReasons.delete(review.id)
          this.trim()
          if (review.outcome === 'deny') {
            // 279 r3: a matched deny is positive evidence that nothing will run: the card is raised now.
            getLogger('codex-approval').info('Observed approval denied', {
              paneId: request.paneId, requestId: request.requestId, reviewId: review.id, reason: decision.reason,
            })
            entry.denied?.()
            continue
          }
          getLogger('codex-approval').info('Observed approval resolved', {
            paneId: request.paneId, requestId: request.requestId, observationId: request.observationId,
            nativeToolUseId: request.nativeToolUseId, invocationId: decision.invocationId, reviewId: review.id, reason: decision.reason,
            providerSessionId: request.providerSessionId, rootTurnId: request.rootTurnId, actionKey: request.actionKey,
          })
          entry.resolve({ ran: decision.reason === 'native-pre-post-invocation', invocationId: decision.invocationId ?? nativePre(this.history, request) })
        }
      }
    } finally { this.polling = false; this.sweep(); this.trim(); this.schedule() }
  }
}
export const codexApprovalObserver = new CodexApprovalObserver()
