import type { GuardianReview } from './codex-approval-evidence'

export interface CodexInvocationObservation {
  paneId: string
  requestId: string
  providerSessionId: string
  rootTurnId: string
  actionKey: string
  observedAt: number
  event?: 'PreToolUse' | 'PermissionRequest' | 'PostToolUse'
  nativeToolUseId?: string
  observationId?: string
}
export function nativeInvocationId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 &&
    !/[\x00-\x20\x7f]/.test(value) && !value.startsWith('observation:')
}

/** No inferred call IDs: retain the original observation and native IDs. A
 * completion counts as the same invocation only with a unique native PRE/POST
 * pair around the request and review. Repeated equal actions remain ambiguous,
 * including completed history; neither output nor command equality is enough. */
export function permissionCandidate(
  history: Array<[string, CodexInvocationObservation]>,
  review: GuardianReview,
  reviews: GuardianReview[],
): { key?: string; reason: string; invocationId?: string } {
  const matches = history.filter(([, r]) => r.providerSessionId === review.parentSessionId &&
    r.rootTurnId === review.rootTurnId && r.actionKey === review.actionKey)
  const pre = matches.filter(([, r]) => r.event === 'PreToolUse')
  const requests = matches.filter(([, r]) => r.event !== 'PreToolUse')
  // Existing single-observation guardian policy, unchanged without native PRE.
  if (!pre.length) return requests.length === 1
    ? { key: requests[0][0], reason: 'single-observation' } : { reason: 'missing-pre-or-ambiguous-history' }
  if (pre.length !== 1) return { reason: 'multiple-native-invocations' }
  const invocation = pre[0][1]
  if (!nativeInvocationId(invocation.nativeToolUseId) || invocation.requestId !== invocation.nativeToolUseId)
    return { reason: 'invalid-native-pre' }
  // A reused native ID with contradictory context is not a new proof.
  if (history.some(([, r]) => r.paneId === invocation.paneId && r.nativeToolUseId === invocation.nativeToolUseId &&
    (r.providerSessionId !== invocation.providerSessionId || r.rootTurnId !== invocation.rootTurnId || r.actionKey !== invocation.actionKey)))
    return { reason: 'contradictory-native-id' }
  const permissions = requests.filter(([, r]) => r.event === 'PermissionRequest')
  const posts = requests.filter(([, r]) => r.event === 'PostToolUse')
  if (permissions.length !== 1 || requests.length !== 1 + posts.length || posts.length > 1)
    return { reason: 'ambiguous-permission-history' }
  const [key, permission] = permissions[0]
  if (matches.some(([, r]) => r.paneId !== invocation.paneId) || invocation.observedAt > permission.observedAt ||
    (permission.nativeToolUseId && permission.nativeToolUseId !== invocation.nativeToolUseId))
    return { reason: 'request-outside-invocation' }
  if (!posts.length) return { key, reason: 'single-request-with-native-pre' }
  const completion = posts[0][1]
  if (permission.nativeToolUseId || !permission.observationId || permission.requestId !== permission.observationId ||
    completion.nativeToolUseId !== invocation.nativeToolUseId || completion.requestId !== invocation.nativeToolUseId)
    return { reason: 'unproven-completion-identity' }
  if (completion.observedAt < permission.observedAt || review.completedAt > completion.observedAt)
    return { reason: 'completion-before-review-or-request' }
  // A deny, second review or reused equal-action review makes this new join
  // ambiguous. Preserve the native obligation rather than choose an outcome.
  if (reviews.filter(r => r.parentSessionId === review.parentSessionId && r.rootTurnId === review.rootTurnId &&
    r.actionKey === review.actionKey).length !== 1) return { reason: 'ambiguous-review-history' }
  return { key, reason: 'native-pre-post-invocation', invocationId: invocation.nativeToolUseId }
}

/**
 * 341 (founder, 5 Oct: "mostly Codex"): a PermissionRequest under auto-review arrives with an OBSERVATION id, while the
 * command's own PreToolUse/PostToolUse carry its native call id. When the reviewer's verdict cannot be read (5 Oct: 7 of
 * 7 founder cards had no review matched, `held [] resolved []`), the PostToolUse retired `call:exec-…` and never
 * `call:observation:…`, so the 30 s hold raised "Needs approval" for a command that had already run 8–22 s before.
 * The join is exact or nothing: the POST's native id has its ONE native PRE (same session, turn and action), and
 * exactly one PermissionRequest of that same action was observed between them and is still pending. Anything else
 * (repeated equal actions in flight, a second open PRE of that action, a missing PRE) stays pending: fail safe, as before.
 * A POST consumes its PRE. The route only RECORDS the join while the 30 s hold is open and lets the hold decide.
 */
export interface RunJoinAction { session: string; turn: string; actionKey: string; at: number }
export class CodexRunJoin {
  private pres = new Map<string, Map<string, RunJoinAction>>()
  private permissions = new Map<string, Map<string, RunJoinAction>>()
  private static remember(map: Map<string, Map<string, RunJoinAction>>, paneId: string, id: string, a: RunJoinAction): void {
    const m = map.get(paneId) ?? new Map<string, RunJoinAction>()
    m.delete(id); m.set(id, a)
    if (m.size > 256) m.delete(m.keys().next().value!)
    map.delete(paneId); map.set(paneId, m)
    if (map.size > 500) map.delete(map.keys().next().value!)
  }
  pre(paneId: string, nativeId: string, a: RunJoinAction): void { CodexRunJoin.remember(this.pres, paneId, nativeId, a) }
  permission(paneId: string, observationId: string, a: RunJoinAction): void { CodexRunJoin.remember(this.permissions, paneId, observationId, a) }
  /** The observation id this run settles (forgotten here), or undefined when the join is not exact. */
  post(paneId: string, nativeId: string, a: RunJoinAction, pending: readonly string[]): string | undefined {
    const pres = this.pres.get(paneId)
    const pre = pres?.get(nativeId)
    pres?.delete(nativeId)
    if (!pre || pre.session !== a.session || pre.turn !== a.turn || pre.actionKey !== a.actionKey) return undefined
    // Another invocation of the same action still open (its PRE without a POST): which one the request was for is a guess.
    const same = (p: RunJoinAction) => p.session === pre.session && p.turn === pre.turn && p.actionKey === pre.actionKey
    if ([...(pres ?? [])].some(([, p]) => same(p) && p.at <= a.at)) return undefined
    const between = [...(this.permissions.get(paneId) ?? [])].filter(([, p]) => p.session === pre.session && p.turn === pre.turn &&
      p.actionKey === pre.actionKey && p.at >= pre.at && p.at <= a.at)
    if (between.length !== 1 || !pending.includes(`call:${between[0][0]}`)) return undefined
    this.permissions.get(paneId)!.delete(between[0][0])
    return between[0][0]
  }
}
