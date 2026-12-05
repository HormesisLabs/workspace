import { expect, it } from 'vitest'
import { permissionCandidate, nativeInvocationId, type CodexInvocationObservation } from './codex-invocation-evidence'
import type { GuardianReview } from './codex-approval-evidence'
const review: GuardianReview = { id: 'guardian:review', parentSessionId: 'provider', rootTurnId: 'turn', actionKey: 'action', requestedAt: 12, completedAt: 20, outcome: 'allow' }
function evidence(): Array<[string, CodexInvocationObservation]> {
 const common = {paneId:'pane',providerSessionId:'provider',rootTurnId:'turn',actionKey:'action'}
 return [
  ['pre',{...common,event:'PreToolUse',requestId:'native',nativeToolUseId:'native',observedAt:1}],
  ['request',{...common,event:'PermissionRequest',requestId:'observation:one',observationId:'observation:one',observedAt:10}],
  ['post',{...common,event:'PostToolUse',requestId:'native',nativeToolUseId:'native',observedAt:30}],
 ]
}
it('joins only a unique native pre/post invocation and retains the actual observation key', () => {
 expect(permissionCandidate(evidence(),review,[review])).toEqual({key:'request',reason:'native-pre-post-invocation',invocationId:'native'})
})
it.each(['missing-pre','wrong-completion','late-pre','early-completion','unfinished-review','second-pre','second-request','second-post','other-pane','other-turn','other-provider','reused-native','unknown-permission','native-request','deny-and-allow'])(
 'holds %s instead of coalescing action equality', mode => {
  const rows=evidence();let reviews=[review]
  if(mode==='missing-pre') rows.shift()
  if(mode==='wrong-completion') rows[2][1].nativeToolUseId='other'
  if(mode==='late-pre') rows[0][1].observedAt=11
  if(mode==='early-completion') rows[2][1].observedAt=9
  if(mode==='unfinished-review') rows[2][1].observedAt=19
  if(mode==='second-pre') rows.push(['otherpre',{...rows[0][1],requestId:'other',nativeToolUseId:'other'}])
  if(mode==='second-request') rows.push(['otherrequest',{...rows[1][1],requestId:'observation:two',observationId:'observation:two'}])
  if(mode==='second-post') rows.push(['otherpost',{...rows[2][1],requestId:'other',nativeToolUseId:'other'}])
  if(mode==='other-pane') rows[2][1].paneId='other'
  if(mode==='other-turn') rows[0][1].rootTurnId='other'
  if(mode==='other-provider') rows[0][1].providerSessionId='other'
  if(mode==='reused-native') rows.push(['contradiction',{...rows[0][1],actionKey:'other'}])
  if(mode==='unknown-permission') delete rows[1][1].observationId
  if(mode==='native-request') rows[1][1].nativeToolUseId='different'
  if(mode==='deny-and-allow') reviews=[{...review,id:'denial',outcome:'deny'},review]
  expect(permissionCandidate(rows,review,reviews).key).toBeUndefined()
 })
it.each(['', 'observation:one', 'native\0id', 'native\nid', 'a'.repeat(257), undefined, 1])('rejects invalid native ID %s', id => {
 expect(nativeInvocationId(id)).toBe(false)
})
