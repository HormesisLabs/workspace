import { expect, it } from 'vitest'
import { permissionCandidate, type CodexInvocationObservation } from './codex-invocation-evidence'
import type { GuardianReview } from './codex-approval-evidence'

// 384 (ruling, 8 Oct): a reviewer verdict is tied to a request only by the exact action, with one invocation and one
// request of it in the turn. r1 and r2 added pairing by time and by the command alone; the final review showed each
// can pick the wrong request. These are the reviewer's matcher cases: each must match nothing.
const common = { paneId: 'pane', providerSessionId: 'provider', rootTurnId: 'turn', actionKey: 'action' }
const pre = (id: string, at: number, extra: Partial<CodexInvocationObservation> = {}): [string, CodexInvocationObservation] =>
  [`pre:${id}`, { ...common, event: 'PreToolUse', requestId: id, nativeToolUseId: id, observedAt: at, ...extra }]
const post = (id: string, at: number, extra: Partial<CodexInvocationObservation> = {}): [string, CodexInvocationObservation] =>
  [`post:${id}`, { ...common, event: 'PostToolUse', requestId: id, nativeToolUseId: id, observedAt: at, ...extra }]
const ask = (n: number, at: number, extra: Partial<CodexInvocationObservation> = {}): [string, CodexInvocationObservation] =>
  [`ask:${n}`, { ...common, event: 'PermissionRequest', requestId: `observation:${n}`, observationId: `observation:${n}`, observedAt: at, ...extra }]
const verdict = (at: number, extra: Partial<GuardianReview> = {}): GuardianReview =>
  ({ id: 'r', parentSessionId: 'provider', rootTurnId: 'turn', actionKey: 'action', requestedAt: at, completedAt: at + 100, outcome: 'allow', ...extra })
const elsewhere = verdict(250, { actionKey: 'action-in-the-real-directory' })

it('the exact case still matches: one PRE, one request, the verdict for that action', () => {
  const review = verdict(120)
  expect(permissionCandidate([pre('a', 50), ask(1, 100)], review, [review])).toEqual({ key: 'ask:1', reason: 'single-request-with-native-pre' })
})
it.each([
  ['8 Oct 15:54:24, the founder\'s item: an earlier PRE of the command with no POST', [pre('exec-ce3a6715', 1_000), pre('exec-64946435', 87_000), ask(1, 87_100)], verdict(87_205)],
  ['the earlier run reported finishing (two PREs of one action in the turn)', [pre('one', 1_000), post('one', 2_000), pre('two', 87_000), ask(1, 87_100)], verdict(87_205)],
  ['two invocations open side by side, two requests, one verdict', [pre('a', 50), ask(1, 100), pre('b', 150), ask(2, 200)], verdict(250)],
  ['another directory: the verdict carries another action key, one request', [pre('a', 50), ask(1, 100)], elsewhere],
  ['another directory, two invocations open (r1 review)', [pre('a', 50), ask(1, 100), pre('b', 150), ask(2, 200)], elsewhere],
  ['another directory, the earlier request lost its PRE (r2 review)', [ask(1, 100), pre('b', 150), ask(2, 200)], elsewhere],
  ['another directory, the same command under two hook action keys (r2 review)', [pre('a', 50), ask(1, 100), pre('b', 150, { actionKey: 'other-hook-key' }), ask(2, 200, { actionKey: 'other-hook-key' })], elsewhere],
  ['a PostToolUse reusing the native id with a contradictory action (r2 review)', [pre('a', 50), post('a', 120, { actionKey: 'different-command' }), pre('b', 150), ask(2, 200)], verdict(250)],
  ['the same, verdict from another directory', [pre('a', 50), post('a', 120, { actionKey: 'different-command' }), pre('b', 150), ask(2, 200)], elsewhere],
  ['the request is in another pane than its PRE', [pre('a', 50), ask(1, 100, { paneId: 'other' })], verdict(120)],
] as Array<[string, Array<[string, CodexInvocationObservation]>, GuardianReview]>)('matches nothing: %s', (_name, history, review) => {
  expect(permissionCandidate(history, review, [review]).key).toBeUndefined()
})
