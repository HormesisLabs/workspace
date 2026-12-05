// 435 S6 r3: Quill Z.'s quill-s6-verdict.test.ts, the machine half (re-expressed: a renderer file may not import main,
// tsconfig.web). The real machine's records for his first two cases, pinned on the fields the map's verdict reads
// (`artifacts.review`, the round, the `failed` event's detail); the renderer half feeds the same records to it.
import {expect,it} from 'vitest'
import {newLane,transition} from './machine'
const person=(paneId:string)=>({paneId,sessionId:paneId,name:paneId})
const make=()=>newLane({id:'q/review',title:'q',project:'p',release:null,owner:person('w'),reviewer:person('r'),integrator:null,base:'/repo',baseSha:null,brief:'/b',gate:'test'},1)
it('a merge/apply failure before any review must not impersonate a recorded reviewer FAIL',()=>{
 const delivery=transition(make(),{type:'deliver',by:'w',branch:{name:'hw/worker',head:'b'.repeat(40),main:'/repo',baseBranch:'main'},report:'/report'},2)
 expect(delivery.ok).toBe(true);if(!delivery.ok)throw new Error('delivery refused');const r=delivery.record
 const result=transition(r,{type:'gate',ok:false,summary:'branch does not merge on main: conflicts',durationMs:1},2)
 expect(result.ok).toBe(true)
 if(!result.ok)throw new Error('gate did not reach the intended transition')
 expect(result.record.state).toBe('failed');expect(result.record.artifacts.review).toBeNull()
 expect([...result.record.events].reverse().find(e=>e.kind==='failed')).toMatchObject({round:1,detail:'patch does not apply (round 1, no review round spent)'})
})
it('recorded PASS remains PASS and redelivery clears its mark',()=>{
 let r={...make(),state:'reviewing' as const,round:1,gateResult:{ok:true,summary:'green',at:2,durationMs:1}}
 const passed=transition(r,{type:'review',by:'r',verdict:'PASS',reviewPath:'/review'},3)
 expect(passed.ok).toBe(true);if(!passed.ok)return
 expect(passed.record.state).toBe('passed');expect(passed.record.artifacts.review).toBe('/review')
 expect(passed.record.artifacts.reviewVerdict).toEqual({verdict:'PASS',round:1,at:3})
 expect([...passed.record.events].reverse().find(e=>e.kind==='passed')).toMatchObject({round:1,detail:'/review'})
 const again=transition({...passed.record,state:'working'},{type:'deliver',by:'w',branch:{name:'hw/worker',head:'c'.repeat(40),main:'/repo',baseBranch:'main'},report:'/report'},4)
 expect(again.ok).toBe(true);if(again.ok)expect(again.record.artifacts.review,'a new delivery clears the recorded review').toBeNull()
 if(again.ok)expect(again.record.artifacts.reviewVerdict,'and its verdict').toBeNull()
})
it('a reviewer FAIL is recorded with its review and round; a PASS on a red gate is failed by the gate',()=>{
 const reviewing={...make(),state:'reviewing' as const,round:1}
 const fail=transition({...reviewing,gateResult:{ok:true,summary:'green',at:2,durationMs:1}},{type:'review',by:'r',verdict:'FAIL',reviewPath:'/review'},3)
 expect(fail.ok).toBe(true);if(!fail.ok)return
 expect(fail.record.artifacts.review).toBe('/review')
 expect(fail.record.artifacts.reviewVerdict).toEqual({verdict:'FAIL',round:1,at:3})
 expect([...fail.record.events].reverse().find(e=>e.kind==='failed')).toMatchObject({round:1,detail:'round 1: /review'})
 const red=transition({...reviewing,gateResult:{ok:false,summary:'red',at:2,durationMs:1}},{type:'review',by:'r',verdict:'PASS',reviewPath:'/review'},3)
 expect(red.ok).toBe(true);if(!red.ok)return
 expect(red.record.state).toBe('failed')
 expect([...red.record.events].reverse().find(e=>e.kind==='failed')?.detail).toBe('PASS verdict on a red gate → failed (gate)')
})
