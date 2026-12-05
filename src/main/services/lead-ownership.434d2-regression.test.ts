// 434 D2 r2: the agent's REJECT (4) probes (tmp/next191/434-delivery-gaps/d2/reviewer-evidence/reviewer434d2.test.ts), kept as regressions.
// r3 (the agent, on r2): the `msg()` fixture now carries a delivered status and a delivery time, which a record needs to count
// as input; every assertion is unchanged.
import {it, expect, vi} from 'vitest'
import {readFileSync} from 'node:fs'
vi.mock('./tab-store',()=>({tabStore:{listActiveAgentPanes:()=>[]}}))
vi.mock('./brief-cover',()=>({paneSender:()=>({})}))
import {ownerSpokeLast} from './lead-ownership'
import {turnWait, OWNER_WAIT_RULE} from '../../shared/agent-question'
const rows:any=[{paneId:'lead',sessionId:'lead-session',title:'BirdBite BigLead',group:'Lead',agentIdentity:{name:'BirdBite BigLead',role:'Lead',source:'manual'}},{paneId:'worker',sessionId:'worker-session',title:'Worker',spawnedByPaneId:'lead'}]
const msg=(at:number,source='lead',sessionId='worker-session')=>({at,updatedAt:at,status:'delivered',source:{paneId:source},target:{paneId:'worker',sessionId}})
const ask=(text:string,flag=true)=>turnWait(text,undefined,{ownerNames:['BirdBite BigLead'],youMeansOwner:flag})?.rule===OWNER_WAIT_RULE
it('actual Stop expression respects newer human typing when body supplies pane ID',async()=>{
 const src=readFileSync(process.cwd()+'/src/main/services/api-server.ts','utf8'); const a=src.indexOf('const youMeansOwner =');const b=src.indexOf('const askedQuestion =',a)
 const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor
 const run=new AsyncFunction('ownerNames','ownerSpokeLast','interactions','body','callerSession','req','ptyManager',src.slice(a,b)+'return youMeansOwner')
 const calls:string[]=[]
 const flag=await run(['BirdBite BigLead'],(id:string,opts:any)=>ownerSpokeLast(id,{...opts,rows}),()=>({list:async()=>[msg(200)]}),{paneId:'worker'},()=> 'worker-session',{}, {humanKeyAt:(id:string)=>{calls.push(id);return id==='worker-session'?300:undefined}})
 expect({calls,ask:ask('It waits for your OK typed in this pane.',flag)}).toEqual({calls:['worker-session'],ask:false})
})
it('restart does not treat old-session lead message as proof against lost human keystrokes',()=>{
 expect(ownerSpokeLast('worker-session',{rows,messages:[msg(200,'lead','prior-session')]})).toBe(false)
})
it.each([
 ['fenced code','All done.\n\n```text\nP1 waits on BIG LEAD.\n```'],
 ['single quoted example',"All done.\n\nThe rejected example was 'P1 waits on BIG LEAD.'"],
 ['negation','All done.\n\nP1 is no longer waiting on BIG LEAD.'],
 ['double quoted example','All done.\n\nThe example was "P1 waits on BIG LEAD."'],
 ['inline code','All done.\n\nExample: `P1 waits on BIG LEAD.`'],
 ['other recipient','All done.\n\nP1 waits on Wade Z.'],
])('%s does not create an owner ask',(_,text)=>expect(ask(text)).toBe(false))
it('positive and newer other-agent controls',()=>{
 expect(ask('All done.\n\nP1 waits on BIG LEAD.')).toBe(true)
 expect(ask('All done.\n\nP1 waits on your approval.',false)).toBe(false)
 expect(ownerSpokeLast('worker-session',{rows,humanKeyAt:100,messages:[msg(200)]})).toBe(true)
 expect(ownerSpokeLast('worker-session',{rows,messages:[msg(200),msg(300,'other')]})).toBe(false)
 expect(ownerSpokeLast('lead-session',{rows,messages:[msg(200)]})).toBe(false)
})
it.each(['pending','failed'])('an undelivered %s lead message is not input',status=>{
 const message={...msg(400),status,confirmation:'unconfirmed'}
 expect(ownerSpokeLast('worker-session',{rows,humanKeyAt:300,messages:[message]})).toBe(false)
})
it('delivery order rather than queue creation determines latest input',()=>{
 const leadMessage={...msg(400),status:'delivered',delivery:{mode:'turn-start',at:450}}
 const otherMessage={...msg(200,'other'),status:'delivered',delivery:{mode:'turn-start',at:500}}
 expect(ownerSpokeLast('worker-session',{rows,messages:[leadMessage,otherMessage]})).toBe(false)
})
