// 434 D2 r3: the agent's REJECT (1) probe on r2 (tmp/next191/434-delivery-gaps/d2/r2/reviewer-evidence/ben434d2-r2-extra.test.ts), unchanged.
import {it,expect,vi} from 'vitest'
vi.mock('./tab-store',()=>({tabStore:{listActiveAgentPanes:()=>[]}}))
vi.mock('./brief-cover',()=>({paneSender:()=>({})}))
import {ownerSpokeLast} from './lead-ownership'
const rows:any=[{paneId:'lead',sessionId:'ls',title:'BirdBite BigLead',group:'Lead',agentIdentity:{name:'BirdBite BigLead',role:'Lead',source:'manual'}},{paneId:'worker',sessionId:'ws',title:'Worker',spawnedByPaneId:'lead'}]
const inbound=(over:any={})=>({at:100,updatedAt:200,status:'delivered',source:{paneId:'lead',sessionId:'ls'},target:{paneId:'worker',sessionId:'ws'},...over})
it('missing delivery status does not prove the lead supplied input',()=>{
 const unknown=inbound({status:undefined})
 expect(ownerSpokeLast('ws',{rows,humanKeyAt:150,messages:[unknown]})).toBe(false)
})
it('newer human typing wins over a complete delivered record',()=>expect(ownerSpokeLast('ws',{rows,humanKeyAt:300,messages:[inbound()]})).toBe(false))
it('current delivered input passes; previous-session delivery does not',()=>{
 expect(ownerSpokeLast('ws',{rows,humanKeyAt:150,messages:[inbound()]})).toBe(true)
 expect(ownerSpokeLast('ws',{rows,messages:[inbound({target:{paneId:'worker',sessionId:'old'}})]})).toBe(false)
})
it('delivery time and other-agent input outrank send time',()=>{
 const lead=inbound({at:400,updatedAt:500,delivery:{at:600}})
 const other=inbound({at:100,updatedAt:700,source:{paneId:'other',sessionId:'os'}})
 expect(ownerSpokeLast('ws',{rows,messages:[lead,other]})).toBe(false)
 expect(ownerSpokeLast('ws',{rows,humanKeyAt:550,messages:[lead]})).toBe(true)
})
