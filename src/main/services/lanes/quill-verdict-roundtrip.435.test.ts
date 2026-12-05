// 435 S6 r4: Quill Z.'s quill-verdict-roundtrip.test.ts (s6/r3/reviewer-evidence), adopted as a main test: the real machine
// into the real selector (shared/lane-verdict.ts, re-exported by home/lane-marks). Changed: the two import lines; his
// renderer-only Unicode-branch case is dropped here (it is unchanged in home/quill-s6-verdict.435.test.ts).
import {expect,it} from 'vitest'
import {newLane,transition} from './machine'
import {laneVerdictFor} from '../../../shared/lane-verdict'
const person=(paneId:string)=>({paneId,sessionId:paneId,name:paneId})
const make=()=>newLane({id:'q/review',title:'q',project:'p',release:null,owner:person('w'),reviewer:person('r'),integrator:null,base:'/repo',baseSha:null,brief:'/b',gate:'test'},1)
it('a merge/apply failure before any review must not impersonate a recorded reviewer FAIL',()=>{
 const delivery=transition(make(),{type:'deliver',by:'w',branch:{name:'hw/worker',head:'b'.repeat(40),main:'/repo',baseBranch:'main'},report:'/report'},2)
 expect(delivery.ok).toBe(true);if(!delivery.ok)throw new Error('delivery refused');const r=delivery.record
 const result=transition(r,{type:'gate',ok:false,summary:'branch does not merge on main: conflicts',durationMs:1},2)
 expect(result.ok).toBe(true)
 if(!result.ok)throw new Error('gate did not reach the intended transition')
 expect(result.record.state).toBe('failed');expect(result.record.artifacts.review).toBeNull()
 expect(laneVerdictFor('w','r',[result.record]),'no reviewer verdict has been recorded').toBeNull()
})
it('recorded PASS remains PASS and redelivery clears its mark',()=>{
 let r={...make(),state:'reviewing' as const,round:1,gateResult:{ok:true,summary:'green',at:2,durationMs:1}}
 const passed=transition(r,{type:'review',by:'r',verdict:'PASS',reviewPath:'/review'},3)
 expect(passed.ok).toBe(true);if(!passed.ok)return
 expect(laneVerdictFor('w','r',[passed.record])?.kind).toBe('pass')
 expect(laneVerdictFor('w','r',[{...passed.record,state:'delivered',artifacts:{...passed.record.artifacts,review:null}}])).toBeNull()
})
it('a later base conflict must not rewrite a recorded reviewer PASS as FAIL',()=>{
 let r=make()
 const delivered=transition(r,{type:'deliver',by:'w',branch:{name:'hw/worker',head:'b'.repeat(40),main:'/repo',baseBranch:'main'},report:'/report'},2)
 expect(delivered.ok).toBe(true);if(!delivered.ok)throw new Error('deliver refused')
 const gated=transition(delivered.record,{type:'gate',ok:true,summary:'green',durationMs:1},3)
 expect(gated.ok).toBe(true);if(!gated.ok)throw new Error('gate refused')
 const reviewed=transition(gated.record,{type:'review',by:'r',verdict:'PASS',reviewPath:'/review'},4)
 expect(reviewed.ok).toBe(true);if(!reviewed.ok)throw new Error('review refused')
 expect(laneVerdictFor('w','r',[reviewed.record])?.kind).toBe('pass')
 const conflicted=transition(reviewed.record,{type:'merge-conflict',summary:'base advanced and now conflicts'},5)
 expect(conflicted.ok).toBe(true);if(!conflicted.ok)throw new Error('conflict refused')
 expect(conflicted.record.state).toBe('failed');expect(conflicted.record.artifacts.review).toBe('/review')
 expect(conflicted.record.rebase?.round).toBe(1)
 expect(laneVerdictFor('w','r',[conflicted.record]),'the recorded verdict was PASS; a later merge conflict must draw no reviewer verdict').toBeNull()
})
it('an actual reviewer FAIL is shown; a PASS on a red gate is not a reviewer FAIL',()=>{
 const r={...make(),state:'reviewing' as const,gateResult:{ok:false,summary:'tests red',at:2,durationMs:1}}
 const failed=transition(r,{type:'review',by:'r',verdict:'FAIL',reviewPath:'/review'},3)
 expect(failed.ok).toBe(true);if(!failed.ok)throw new Error('review refused')
 expect(laneVerdictFor('w','r',[failed.record])?.kind).toBe('fail')
 const pass=transition(r,{type:'review',by:'r',verdict:'PASS',reviewPath:'/review'},3)
 expect(pass.ok).toBe(true);if(!pass.ok)throw new Error('review refused')
 expect(pass.record.artifacts.review).toBe('/review');expect(laneVerdictFor('w','r',[pass.record])).toBeNull()
})

it('a founder rejection after reviewer PASS must not impersonate reviewer FAIL',()=>{
 const r={...make(),visible:true,state:'reviewing' as const,gateResult:{ok:true,summary:'green',at:2,durationMs:1}}
 const pass=transition(r,{type:'review',by:'r',verdict:'PASS',reviewPath:'/review'},3)
 expect(pass.ok).toBe(true);if(!pass.ok)throw new Error('review refused')
 const judged=transition(pass.record,{type:'judge',cardId:'card',title:'Look',choice:'Reject'},4)
 expect(judged.ok).toBe(true);if(!judged.ok)throw new Error('judge refused')
 expect(judged.record.state).toBe('failed');expect(judged.record.artifacts.review).toBe('/review')
 expect(laneVerdictFor('w','r',[judged.record])?.kind,'the human rejection must not change the reviewer PASS to reviewer FAIL').not.toBe('fail')
})
