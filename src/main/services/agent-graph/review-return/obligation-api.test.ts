import { it,expect,vi } from 'vitest'
import { mkdtempSync,rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Express,RequestHandler } from 'express'
import { installObligationApi } from './obligation-api'
import { ObligationLedger } from './obligations'
import { ObligationWatchdog } from './watchdog'
import type { Owner } from '../supervision/store'
const o=(id:string):Owner=>({paneId:`leaf-${id}`,ptyId:`pty-${id}`,provider:'codex',providerSessionId:`provider-${id}`})
it('API registration/result resolves actual caller, rejects forged actor, and status works without native wake',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'obligation-api-')),ledger=new ObligationLedger(join(dir,'state.json'))
 const watch=new ObligationWatchdog(ledger,{capability:()=>({state:'unavailable',wakeAckProven:false,reason:'native not installed'}),escalate:vi.fn(async()=>{})})
 const routes=new Map<string,RequestHandler[]>(),app={get:(p:string,...h:RequestHandler[])=>routes.set(`GET ${p}`,h),post:(p:string,...h:RequestHandler[])=>routes.set(`POST ${p}`,h)} as unknown as Express
 const actors=[o('lead'),o('producer'),o('reviewer')];let caller=actors[0]
 const auth=vi.fn((_req,_res,next)=>next()) as RequestHandler
 installObligationApi(app,auth,{runtime:()=>watch,caller:()=>caller,owner:id=>actors.find(o=>o.ptyId===id),history:async(r,n)=>r==='old-run'&&n==='old-node'})
 async function call(body:Record<string,unknown>,method='POST'){
  let status=200,payload:any
  const res={status:(v:number)=>{status=v;return res},json:(v:unknown)=>{payload=v;return res}}
  const handlers=routes.get(`${method} /api/graph/obligations`)!
  for(const h of handlers)await h({body,query:method==='GET'?body:{}} as never,res as never,(()=>{}) as never)
  return {status,payload}
 }
 try{
  expect((await call({action:'register',id:'followup',parentRunId:'old-run',parentNodeId:'old-node',producerPtyId:'pty-producer',reviewerPtyId:'pty-reviewer',candidate:'c1',attempt:'a1',source:o('forged')})).status).toBe(200)
  const id=ledger.snapshot().obligations[0].id
  expect((await call({action:'acknowledge',obligationId:id,eventId:'bad',source:actors[2]})).status).toBe(409)
  caller=actors[2];expect((await call({action:'acknowledge',obligationId:id,eventId:'good'})).status).toBe(200)
  expect((await call({action:'result',eventId:'fail',obligationId:id,kind:'FAIL',candidate:'c1',attempt:'a1',evidence:'Exact findings'})).status).toBe(200)
  const status=await call({},'GET');expect(status.payload.nativeWakeEnabled).toBe(false);expect(status.payload.assignments[0].label).toContain('repair queued')
  const detail=await call({obligationId:id},'GET');expect(detail.payload.obligation.result.evidence).toBe('Exact findings')
  expect((await call({obligationId:'missing'},'GET')).status).toBe(404)
  expect(ledger.snapshot().assignments[0].lead).toEqual(actors[0]);expect(auth).toHaveBeenCalled()
 }finally{watch.stop();rmSync(dir,{recursive:true,force:true})}
})
