// 435 S6 r3 (r4: the PASS record carries the machine's reviewVerdict): Quill Z.'s quill-s6-verdict.test.ts, the renderer half (re-expressed: a renderer file may not import
// main, tsconfig.web). His assertions unchanged; the two machine records are the ones the main half
// (lanes/quill-s6-verdict.435.test.ts) pins from the real machine. His third case is unchanged.
import {expect,it} from 'vitest'
import type {LaneRecord} from '../../../shared/lanes'
import {laneVerdictFor,laneChipText,isolationChip} from './lane-marks'
const person=(paneId:string)=>({paneId,sessionId:paneId,name:paneId})
const make=():LaneRecord=>({id:'q/review',title:'q',project:'p',release:null,owner:person('w'),reviewer:person('r'),integrator:null,lead:null,base:'/repo',baseSha:null,brief:'/b',gate:'test',
 state:'assigned',round:1,maxRounds:3,gateResult:null,stalled:null,required:[],tokens:{owner:0,reviewer:0},artifacts:{patch:null,sha:null,report:null,review:null,branch:null},events:[],createdAt:1,updatedAt:1,stateSince:1})
const branch={name:'hw/worker',head:'b'.repeat(40),main:'/repo',baseBranch:'main'}
it('a merge/apply failure before any review must not impersonate a recorded reviewer FAIL',()=>{
 // The machine: deliver, then gate {ok:false, 'branch does not merge on main: conflicts'} → failed, no review spent.
 const record:LaneRecord={...make(),state:'failed',stateSince:2,artifacts:{patch:null,sha:branch.head,report:'/report',review:null,branch},
  gateResult:{ok:false,summary:'branch does not merge on main: conflicts',at:2,durationMs:1},events:[{at:2,kind:'failed',round:1,detail:'patch does not apply (round 1, no review round spent)'}]}
 expect(record.state).toBe('failed');expect(record.artifacts.review).toBeNull()
 expect(laneVerdictFor('w','r',[record]),'no reviewer verdict has been recorded').toBeNull()
})
it('recorded PASS remains PASS and redelivery clears its mark',()=>{
 // The machine: review {PASS, '/review'} on a green gate → passed, artifacts.review '/review'.
 const passed:LaneRecord={...make(),state:'passed',stateSince:3,gateResult:{ok:true,summary:'green',at:2,durationMs:1},artifacts:{...make().artifacts,review:'/review',reviewVerdict:{verdict:'PASS',round:1,at:3}},events:[{at:3,kind:'passed',round:1,detail:'/review'}]}
 expect(laneVerdictFor('w','r',[passed])?.kind).toBe('pass')
 expect(laneVerdictFor('w','r',[{...passed,state:'delivered',artifacts:{...passed.artifacts,review:null}}])).toBeNull()
})
it('a long unicode branch shortens before dropping without altering its full tooltip',()=>{
 const branch='hw/'+('界branch-'.repeat(20))+'END'
 const chip=isolationChip({mode:'tree',tree:'/t',main:'/m',branch,baseBranch:'main',baseSha:'a'.repeat(40),at:1})!
 const at=(w:number)=>laneChipText(chip,w)
 expect(at(180)).toContain('…');expect(at(180)).toMatch(/D$/);expect(chip.full).toContain(branch);expect(at(20)).toBeNull()
})
