import {expect,it} from 'vitest'
import {LaneService,type LaneGateRun} from './service'
import {MemoryLaneStore} from './store'
const ticks=async()=>{for(let i=0;i<40;i++)await Promise.resolve()}
it('cannot attach a previous commit gate to a redelivery after a human rejection',async()=>{
 const store=new MemoryLaneStore(); const pending:Array<{sha:string,done:(r:LaneGateRun)=>void}>=[]
 let sha='a'.repeat(40)
 const svc=new LaneService({store,pane:id=>({paneId:id,sessionId:'s-'+id,name:id,projectId:'p',lastOutputAt:null}),brief:async()=>({status:'delivered',detail:''}),
 runGate:r=>new Promise(done=>pending.push({sha:r.artifacts.sha!,done})),resolveBranch:async()=>({ok:true,branch:{name:'hw/w',head:sha,main:'/repo',baseBranch:'main'}}),sha256:async()=>null,fileExists:()=>true,escalate:()=>{},inbox:()=>{},now:()=>1,log:{info(){},warn(){}}})
 expect((await svc.create({id:'q/race',title:'race',owner:'owner',reviewer:'reviewer',base:'/repo',brief:'/brief',visible:true},'lead')).ok).toBe(true)
 expect((await svc.deliver('q/race',{branch:'hw/w',report:'/report'},'owner')).ok).toBe(true)
 await ticks();expect(pending.map(x=>x.sha)).toEqual(['a'.repeat(40)])
 await svc.judgePosted({id:'card',title:'Preview',paneId:'owner',lane:'q/race'})
 await svc.judgeDecided({id:'card',title:'Preview',choice:'reject'})
 expect(store.get('q/race')?.state).toBe('failed')
 sha='b'.repeat(40)
 expect((await svc.deliver('q/race',{branch:'hw/w',report:'/new-report'},'owner')).ok).toBe(true)
 pending[0].done({ok:true,summary:'checked only commit A',durationMs:1});await ticks()
 const result=await svc.review('q/race',{verdict:'PASS',reviewPath:'/review'},'reviewer')
 expect(result,'commit B must not PASS using commit A merge check').toMatchObject({ok:false,code:'gate-pending'})
 expect(pending.map(x=>x.sha),'the redelivery must get its own gate').toContain('b'.repeat(40))
})
