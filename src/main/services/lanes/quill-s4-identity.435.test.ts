import {expect,it} from 'vitest'
import {findLeaf,type LeafNode} from '../../../shared/splitTree'
import {resolvePaneIdAmong} from '../../../shared/pane-identity'
import {LaneService} from './service'
import {MemoryLaneStore} from './store'
it('cannot use an owner PTY alias to create or close its own review',async()=>{
 const owner:LeafNode={kind:'leaf',id:'owner',sessionId:'owner-now',formerSessionIds:['owner-old'],paneKind:'claude'}
 const reviewer:LeafNode={kind:'leaf',id:'reviewer',sessionId:'reviewer-now',paneKind:'codex'}
 const leaves=[owner,reviewer];const store=new MemoryLaneStore()
 const svc=new LaneService({store,pane:id=>{const p=leaves.find(l=>findLeaf(l,id));return p?{paneId:id,sessionId:p.sessionId,name:id,projectId:'p',lastOutputAt:null}:null},brief:async()=>({status:'delivered',detail:''}),runGate:async()=>({ok:true,summary:'checked',durationMs:1}),resolveBranch:async()=>({ok:true,branch:{name:'worker',head:'a'.repeat(40),main:'/repo',baseBranch:'main'}}),sha256:async()=>null,fileExists:()=>true,escalate:()=>{},inbox:()=>{},now:()=>1,log:{info(){},warn(){}}})
 for(const name of ['owner','owner-now','owner-old']){
  const r=await svc.create({id:'q/'+name,title:'self',owner:'owner',reviewer:name,base:'/repo',brief:'/b'},null)
  expect(r.ok,'self/alias must not create a separate reviewer').toBe(false)
 }
 expect((await svc.create({id:'q/good',title:'good',owner:'owner',reviewer:'reviewer',base:'/repo',brief:'/b'},null)).ok).toBe(true)
 await svc.deliver('q/good',{branch:'worker',report:'/r'},'owner');for(let i=0;i<30;i++)await Promise.resolve()
 const caller=resolvePaneIdAmong(leaves,'owner-old')!.leaf.id
 expect(caller).toBe('owner')
 expect(await svc.review('q/good',{verdict:'PASS',reviewPath:'/v'},caller)).toMatchObject({ok:false,code:'not-reviewer'})
 expect((await svc.review('q/good',{verdict:'PASS',reviewPath:'/v'},'reviewer')).ok).toBe(true)
})
