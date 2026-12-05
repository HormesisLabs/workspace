import { beforeEach,afterEach,it,expect,vi } from 'vitest'
import { mkdtempSync,rmSync,readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ObligationLedger,type Assignment,type Capability } from './obligations'
import { ObligationWatchdog } from './watchdog'
import type { Owner } from '../supervision/store'
const make=(id:string):Owner=>({paneId:`leaf-${id}`,ptyId:`pty-${id}`,provider:id==='review'?'claude':'codex',providerSessionId:`provider-${id}`})
const producer=make('producer'),reviewer=make('review'),lead=make('lead')
const available:Capability={state:'native',wakeAckProven:true,reason:'mock accepted boundary'}
const unavailable:Capability={state:'unavailable',wakeAckProven:false,reason:'No native adapter'}
const assignment=(id='task'):Omit<Assignment,'state'|'next'>=>({id,producer,reviewer,lead,parentRunId:'completed-historical-run',parentNodeId:'implement',candidate:'c1',attempt:'a1',ackTimeoutMs:1000,checkpointTimeoutMs:3000})
let dir:string,ledger:ObligationLedger,watch:ObligationWatchdog|undefined
beforeEach(()=>{vi.useFakeTimers();dir=mkdtempSync(join(tmpdir(),'obligations-'));ledger=new ObligationLedger(join(dir,'state.json'))})
afterEach(()=>{watch?.stop();watch=undefined;rmSync(dir,{recursive:true,force:true});vi.useRealTimers()})
it('unattended reject -> exact repair -> same reviewer -> lead integration, without later human input',async()=>{
 ledger.register(lead,assignment());const order:string[]=[],counts=new Map<string,number>()
 watch=new ObligationWatchdog(ledger,{capability:()=>available,escalate:vi.fn(),wake:async o=>{
  counts.set(o.id,(counts.get(o.id)??0)+1);order.push(`${o.kind}:${o.candidate}:${o.owner.paneId}`)
  ledger.acknowledge(o.owner,o.id,`ack-${o.id}`)
  const kind=o.kind==='review'?(o.candidate==='c1'?'FAIL':'PASS'):o.kind==='repair'?'REPAIRED':'INTEGRATED'
  const result={id:`result-${o.id}`,obligationId:o.id,candidate:o.candidate,attempt:o.attempt,kind,evidence:'Explicit mock provider result',...(kind==='REPAIRED'?{nextCandidate:'c2',nextAttempt:'a2'}:{})} as const
  ledger.report(o.owner,result);ledger.report(o.owner,result);watch!.changed();return `receipt-${o.id}`
 }},200)
 watch.start();await vi.advanceTimersByTimeAsync(1000)
 expect(order).toEqual(['review:c1:leaf-review','repair:c1:leaf-producer','review:c2:leaf-review','integration:c2:leaf-lead'])
 expect([...counts.values()]).toEqual([1,1,1,1]);expect(ledger.snapshot().assignments[0].state).toBe('completed')
 expect(ledger.snapshot().obligations.every(o=>o.state==='completed')).toBe(true)
})
it('FAIL and one repair persist atomically; duplicate/restart/stale result cannot create more',()=>{
 ledger.register(lead,assignment());let o=ledger.snapshot().obligations[0];ledger.acknowledge(reviewer,o.id,'ack')
 const v={id:'fail',obligationId:o.id,candidate:'c1',attempt:'a1',kind:'FAIL' as const,evidence:'findings'};ledger.report(reviewer,v)
 ledger=new ObligationLedger(ledger.file);ledger.report(reviewer,v);ledger.acknowledge(reviewer,o.id,'ack')
 expect(ledger.snapshot().obligations).toHaveLength(2);expect(ledger.view()[0].label).toContain('repair queued')
 expect(()=>ledger.report(reviewer,{...v,id:'obsolete'})).toThrow('superseded')
 expect(()=>ledger.report(reviewer,{...v,evidence:'mutated'})).toThrow('conflict')
 o=ledger.snapshot().obligations[1];expect(o.owner).toEqual(producer)
})
it('ACK, provider activity and PASS are not task completion; INTEGRATED required',()=>{
 ledger.register(lead,assignment());const o=ledger.snapshot().obligations[0]
 expect(()=>ledger.report(reviewer,{id:'pass',obligationId:o.id,candidate:'c1',attempt:'a1',kind:'PASS',evidence:'pass'})).toThrow('ACK')
 ledger.acknowledge(reviewer,o.id,'ack');expect(ledger.snapshot().assignments[0].state).toBe('active')
 ledger.report(reviewer,{id:'pass',obligationId:o.id,candidate:'c1',attempt:'a1',kind:'PASS',evidence:'pass'})
 const next=ledger.snapshot().obligations[1];expect(next.kind).toBe('integration');ledger.acknowledge(lead,next.id,'lead-ack')
 expect(ledger.snapshot().assignments[0].state).toBe('active')
 expect(()=>ledger.running(next.id,'guessed-turn','idle/title')).toThrow('Uncorrelated')
})
it('unsupported idle owner becomes stalled on ACK deadline; one human escalation persists across restart',async()=>{
 const escalations=vi.fn(async()=>{});ledger.register(lead,assignment())
 watch=new ObligationWatchdog(ledger,{capability:()=>unavailable,escalate:escalations},200);watch.start()
 await vi.advanceTimersByTimeAsync(1200);expect(ledger.view()[0].label).toBe('Supervision unavailable');expect(escalations).toHaveBeenCalledTimes(1)
 watch.stop();ledger=new ObligationLedger(ledger.file);watch=new ObligationWatchdog(ledger,{capability:()=>unavailable,escalate:escalations},200);watch.start();await vi.advanceTimersByTimeAsync(6000)
 expect(escalations).toHaveBeenCalledTimes(1);expect(ledger.snapshot().escalations[0].recipient).toBe('human')
})
it('ACK deadline and checkpoint deadline differ; capable supervisor receives escalation instead of human',async()=>{
 ledger.register(lead,assignment());const o=ledger.snapshot().obligations[0];ledger.acknowledge(reviewer,o.id,'ack')
 watch=new ObligationWatchdog(ledger,{capability:o=>o.paneId===lead.paneId?available:unavailable,escalate:vi.fn(async()=>{})},200);watch.start()
 await vi.advanceTimersByTimeAsync(1200);expect(ledger.view()[0].blocker).toBeUndefined()
 await vi.advanceTimersByTimeAsync(2000);expect(ledger.view()[0].label).toBe('Checkpoint overdue');expect(ledger.snapshot().escalations[0].recipient).toEqual(lead)
})
it('dead and replaced owners are explicit; no idle/title inference',()=>{
 ledger.register(lead,assignment());ledger.tick(()=>({state:'dead',wakeAckProven:false,reason:'PTY exited'}));expect(ledger.view()[0].label).toBe('Worker stopped')
 ledger.tick(()=>({state:'stale',wakeAckProven:false,reason:'replacement'}));expect(ledger.view()[0].label).toBe('Worker session replaced');expect(ledger.snapshot().escalations).toHaveLength(1)
})
it('atomic competing claims and expired lease never blindly resend after crash',()=>{
 ledger.register(lead,assignment());const o=ledger.snapshot().obligations[0],first=ledger.claim(o.id,available)
 const second=new ObligationLedger(ledger.file);expect(second.claim(o.id,available)).toBeUndefined();expect(first?.token).toBeTruthy()
 vi.advanceTimersByTime(60000);second.recover();second.tick(()=>available)
 expect(second.view()[0].label).toBe('Delivery uncertain');expect(second.claim(o.id,available)).toBeUndefined()
 expect(()=>second.manualRecovery('task',o.id,'retry blindly')).toThrow('reconciled')
})
it('human draft prevents admission; backlog survives restart and Stop prevents later wake',async()=>{
 let draft='unsent original words';const wake=vi.fn(async()=> 'receipt')
 ledger.register(lead,assignment());watch=new ObligationWatchdog(ledger,{capability:()=>draft?{...unavailable,reason:'human draft pending'}:available,escalate:vi.fn(async()=>{}),wake},200);watch.start()
 await vi.advanceTimersByTimeAsync(700);expect(wake).not.toHaveBeenCalled();expect(draft).toBe('unsent original words');expect(readFileSync(ledger.file,'utf8')).not.toContain(draft)
 ledger.cancel(lead,'task');draft='';watch.changed();await vi.advanceTimersByTimeAsync(1000);expect(wake).not.toHaveBeenCalled()
 expect(ledger.view()[0].label).toBe('Stopped by user')
})
it('manual recovery does not mark ACK, Running or send; exact stale target rejected',()=>{
 ledger.register(lead,assignment());const o=ledger.snapshot().obligations[0];vi.advanceTimersByTime(1200);ledger.tick(()=>unavailable)
 ledger.manualRecovery('task',o.id,'Human contacted existing owner outside app')
 const row=ledger.view()[0];expect(row.deliveryState).toBe('queued');expect(row.awaited).toBe('ack');expect(row.automaticallySupervised).toBe(false)
 expect(()=>ledger.manualRecovery('task','stale','note')).toThrow('Stale')
 expect(()=>ledger.manualRecovery('task',o.id,'replace',producer)).toThrow('Independent')
})
it('ambiguous provider send and transient escalation failures use bounded backoff, no prompt retry',async()=>{
 ledger.register(lead,assignment());const wake=vi.fn(async()=>{throw Error('after send')});const escalate=vi.fn(async()=>{throw Error('offline')})
 watch=new ObligationWatchdog(ledger,{capability:()=>available,wake,escalate},200);watch.start();await vi.advanceTimersByTimeAsync(5000)
 expect(wake).toHaveBeenCalledTimes(1);expect(escalate).toHaveBeenCalledTimes(1);expect(ledger.view()[0].label).toBe('Delivery uncertain')
})
it('paused tracking survives restart, suppresses alerts and resumes with fresh deadlines only',async()=>{
 ledger.register(lead,assignment());ledger.pause(lead,'task',true);ledger=new ObligationLedger(ledger.file)
 const escalate=vi.fn(async()=>{});watch=new ObligationWatchdog(ledger,{capability:()=>unavailable,escalate},100);watch.start();await vi.advanceTimersByTimeAsync(6000)
 expect(escalate).not.toHaveBeenCalled();expect(ledger.view()[0].label).toBe('Tracking paused by user')
 ledger.pause(lead,'task',false);watch.changed();await vi.advanceTimersByTimeAsync(500);expect(escalate).not.toHaveBeenCalled();await vi.advanceTimersByTimeAsync(700);expect(escalate).toHaveBeenCalledTimes(1)
})
it('two simultaneous results retain separate repair/integration obligations and one recipient wake per sweep',async()=>{
 for(const id of ['one','two'])ledger.register(lead,assignment(id))
 for(const o of ledger.snapshot().obligations){ledger.acknowledge(reviewer,o.id,`ack-${o.id}`);ledger.report(reviewer,{id:`verdict-${o.id}`,obligationId:o.id,candidate:o.candidate,attempt:o.attempt,kind:'FAIL',evidence:`findings-${o.assignmentId}`})}
 const wake=vi.fn(async()=> 'receipt');watch=new ObligationWatchdog(ledger,{capability:()=>available,escalate:vi.fn(async()=>{}),wake},100);watch.start();await vi.advanceTimersByTimeAsync(100)
 expect(wake).toHaveBeenCalledTimes(1);expect(ledger.snapshot().obligations.filter(o=>o.kind==='repair')).toHaveLength(2)
})

it('fair sweep rotates beyond 64 blocked assignments instead of starving later work',async()=>{
 for(let i=0;i<66;i++)ledger.register(lead,{...assignment(`burst-${i}`),reviewer:make(`review-${i}`)})
 const wake=vi.fn(async(_o:import('./obligations').Obligation)=> 'receipt')
 watch=new ObligationWatchdog(ledger,{capability:o=>o.paneId==='leaf-review-65'?available:unavailable,escalate:vi.fn(async()=>{}),wake},200)
 watch.start();await vi.advanceTimersByTimeAsync(100);expect(wake).not.toHaveBeenCalled()
 await vi.advanceTimersByTimeAsync(200);expect(wake).toHaveBeenCalledTimes(1);expect(wake.mock.calls[0]?.[0].assignmentId).toBe('burst-65')
})
it('queued escalation is not emitted after human cancels or a result advances the obligation',async()=>{
 ledger.register(lead,assignment());vi.advanceTimersByTime(1200);ledger.tick(()=>unavailable)
 expect(ledger.snapshot().escalations).toHaveLength(1);ledger.cancel(lead,'task')
 const escalate=vi.fn(async()=>{});watch=new ObligationWatchdog(ledger,{capability:()=>unavailable,escalate},200);watch.start();await vi.advanceTimersByTimeAsync(200)
 expect(escalate).not.toHaveBeenCalled();expect(watch.nextCheckAt).toBeUndefined()
})

it('replacement requires its own explicit ACK and preserves prior-owner recovery provenance',()=>{
 ledger.register(lead,assignment());const o=ledger.snapshot().obligations[0];ledger.acknowledge(reviewer,o.id,'ack-original')
 const replacement=make('new-reviewer');ledger.manualRecovery('task',o.id,'Human selected verified replacement',replacement)
 expect(ledger.view()[0].awaited).toBe('ack');expect(ledger.view()[0].deliveryState).toBe('queued')
 expect(()=>ledger.report(replacement,{id:'pass',obligationId:o.id,candidate:'c1',attempt:'a1',kind:'PASS',evidence:'result without ACK'})).toThrow('ACK')
 expect(readFileSync(ledger.file,'utf8')).toContain('previousOwner')
})
