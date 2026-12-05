import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtemp, writeFile, rm, symlink } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'
const h=vi.hoisted(()=>({fail:false,candidates:[] as Array<{sessionId:string;rolloutPath:string;startedAtMs:number}>}))
vi.mock('./codex-discovery',async original=>({...await original<typeof import('./codex-discovery')>(),findCodexSessionsForCwd:async()=>{if(h.fail)throw new Error('fixture unreadable');return h.candidates}}))
vi.mock('./logger',()=>({getLogger:()=>({debug(){},info(){},warn(){},error(){}})}))
import { watchCodexLaunchReceipt, type CodexLaunchReceipt } from './codex-launch-receipt'
let root:string
const watches:CodexLaunchReceipt[]=[]
const uuid='11111111-1111-4111-8111-111111111111'
const user=(text:string,at:number|undefined)=>JSON.stringify({type:'response_item',timestamp:at,payload:{type:'message',role:'user',content:[{type:'input_text',text}]}})
beforeEach(async()=>{root=await mkdtemp(join(tmpdir(),'hw-258-late-'));h.candidates=[];h.fail=false})
afterEach(async()=>{watches.splice(0).forEach(w=>w.dispose());await rm(root,{recursive:true,force:true})})
async function watch(paneId='A',text='the brief',cwd=root) {
 const w=await watchCodexLaunchReceipt({paneId,cwd,sinceMs:Date.now()-1000,text});w.setTypedAt(Date.now()-10);watches.push(w);return w
}
async function file(lines:string[],id=uuid,cwd=root) {
 const path=join(root,id+'.jsonl');await writeFile(path,JSON.stringify({type:'session_meta',payload:{id,cwd,source:'cli'}})+'\n'+lines.join('\n')+'\n')
 h.candidates.push({sessionId:id,rolloutPath:path,startedAtMs:Date.now()});return path
}
const options={timeoutMs:30,pollMs:5}
it('accepts a unique exact first prompt after typedAt, without permitting an Enter retry',async()=>{
 const w=await watch();await file([user('<environment_context>fixture',Date.now()),user('the brief',Date.now())])
 expect(await w.confirm('the brief',options)).toMatchObject({status:'confirmed'})
 expect(w.retryAllowed).toBe(false)
})
it.each(['old','future','undated','different','later-match'])('rejects %s first-message evidence',async mode=>{
 const w=await watch();const at=mode==='old'?Date.now()-10000:mode==='future'?Date.now()+10000:mode==='undated'?undefined:Date.now()
 await file([user(mode==='different'||mode==='later-match'?'someone else':'the brief',at),...(mode==='later-match'?[user('the brief',Date.now())]:[])])
 expect(await w.confirm('the brief',options)).toMatchObject({status:'unconfirmed'})
 expect(w.retryAllowed).toBe(mode==='old')
})
it('overlapping identical receipts latch ambiguity for both even after one closes',async()=>{
 const a=await watch('A');const b=await watch('B');await file([user('the brief',Date.now())])
 expect(await a.confirm('the brief',options)).toMatchObject({status:'unconfirmed'})
 a.dispose();expect(await b.confirm('the brief',options)).toMatchObject({status:'unconfirmed'})
})
it('distinct briefs in a shared cwd find only their own first message',async()=>{
 const a=await watch('A','A brief');const b=await watch('B','B brief');await file([user('B brief',Date.now())])
 expect(await a.confirm('A brief',options)).toMatchObject({status:'unconfirmed'})
 expect(await b.confirm('B brief',options)).toMatchObject({status:'confirmed'})
})
it('identical text in another cwd cannot supply or block this receipt',async()=>{
 const a=await watch('A');await watch('B','the brief',root+'/other');await file([user('the brief',Date.now())])
 expect(await a.confirm('the brief',options)).toMatchObject({status:'confirmed'})
})
it('two matching late roots remain ambiguous',async()=>{
 const a=await watch();await file([user('the brief',Date.now())]);await file([user('the brief',Date.now())],'22222222-2222-4222-8222-222222222222')
 expect(await a.confirm('the brief',options)).toMatchObject({status:'unconfirmed'})
})
it('a root already owned by another pane cannot confirm',async()=>{
 const a=await watchCodexLaunchReceipt({paneId:'A',cwd:root,sinceMs:Date.now()-1000,text:'the brief',claimedElsewhere:()=>true});watches.push(a);a.setTypedAt(Date.now()-10)
 await file([user('the brief',Date.now())]);expect(await a.confirm('the brief',options)).toMatchObject({status:'unconfirmed'})
})

it('r3b only a complete empty search permits a fresh retry',async()=>{
 const a=await watch();expect(a.retryAllowed).toBe(false)
 expect(await a.confirm('the brief',options)).toMatchObject({status:'unconfirmed'})
 expect(a.retryAllowed).toBe(true);expect(a.failureReason).toBe('brief not taken')
})
it('r3b a sibling appearing after the empty confirmation revokes retry permission',async()=>{
 const a=await watch();await a.confirm('the brief',options);expect(a.retryAllowed).toBe(true)
 await file([user('sibling text',Date.now())])
 expect(await a.confirm('the brief',{timeoutMs:0})).toMatchObject({status:'unconfirmed'})
 expect(a.retryAllowed).toBe(false)
 h.candidates=[];await a.confirm('the brief',{timeoutMs:0});expect(a.retryAllowed).toBe(false)
})
it('r3b another pane owning the late candidate still forbids a retry',async()=>{
 const a=await watchCodexLaunchReceipt({paneId:'A',cwd:root,sinceMs:Date.now()-1000,text:'the brief',claimedElsewhere:()=>true});watches.push(a);a.setTypedAt(Date.now()-10)
 await file([user('sibling text',Date.now())]);await a.confirm('the brief',options)
 expect(a.retryAllowed).toBe(false)
})
it.each(['many','unreadable','metadata-only'])('r3b %s evidence is unverifiable, never an empty-search retry',async mode=>{
 const a=await watch()
 if(mode==='unreadable') h.fail=true
 else if(mode==='metadata-only') await file([])
 else h.candidates=Array.from({length:17},(_,n)=>({sessionId:String(n),rolloutPath:root+'/'+n,startedAtMs:Date.now()}))
 expect(await a.confirm('the brief',options)).toMatchObject({status:'unconfirmed'})
 expect(a.failureReason).toBe('unverifiable');expect(a.retryAllowed).toBe(false)
})
it.skipIf(process.platform==='win32')('r3b an identical receipt in a symlink alias of the cwd is ambiguous',async()=>{
 const alias=root+'-alias';await symlink(root,alias,'dir')
 try {
  const a=await watch();const b=await watch('B','the brief',alias)
  await a.confirm('the brief',options);await b.confirm('the brief',options)
  expect(a.failureReason).toBe('unverifiable');expect(b.failureReason).toBe('unverifiable')
  expect(a.retryAllowed).toBe(false);expect(b.retryAllowed).toBe(false)
 } finally {await rm(alias)}
})
it('r3b a late own receipt found during the retry scan confirms without another Enter',async()=>{
 const a=await watch();await a.confirm('the brief',options);expect(a.retryAllowed).toBe(true)
 await file([user('the brief',Date.now())])
 expect(await a.confirm('the brief',{timeoutMs:0})).toMatchObject({status:'confirmed'})
 expect(a.retryAllowed).toBe(false)
})

it.each(['multiple','many'])('r3b %s-root ambiguity cannot become a confirmation when roots disappear',async mode=>{
 const a=await watch();await file([user('the brief',Date.now())]);await file([user('the brief',Date.now())],'22222222-2222-4222-8222-222222222222')
 if(mode==='many') h.candidates=Array.from({length:17},()=>h.candidates[0])
 expect(await a.confirm('the brief',options)).toMatchObject({status:'unconfirmed'})
 h.candidates=[h.candidates[0]]
 expect(await a.confirm('the brief',{timeoutMs:0})).toMatchObject({status:'unconfirmed'})
 expect(a.failureReason).toBe('unverifiable');expect(a.retryAllowed).toBe(false)
})
