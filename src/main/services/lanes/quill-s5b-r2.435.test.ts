// Quill Z.'s probes on S5b r2, adopted for S5b r3 unchanged (one standing reviewer per project; a duplicate delivery
// never replaces the reviewer of a passed commit).
import { expect, it, vi } from 'vitest'
import { standingReviewerFor, type StandingReviewerPorts } from './standing-reviewer'
import { LaneService, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'
import type { LaneRecord } from './schema'
it('coalesces simultaneous first deliveries onto one standing reviewer', async () => {
 let holder: string | null = null, spawned = 0
 let release!: () => void
 const held = new Promise<void>(r => { release = r })
 const ports: StandingReviewerPorts = {
  holderOf: () => holder,
  live: id => ({ paneId: id, sessionId: id, name: id }),
  codexAvailable: () => true,
  spawn: async () => { const id = 'reviewer-' + ++spawned; await held; return {paneId: id, sessionId: id, name: id} },
  claim: (_role, party) => { holder = party.paneId },
  brief: async () => {},
 }
 const lane = (id: string) => ({id, project:'p', base:'/repo',owner:{paneId:id}} as LaneRecord)
 const a = standingReviewerFor(lane('worker-a'), ports)
 const b = standingReviewerFor(lane('worker-b'), ports)
 release(); const [ra, rb] = await Promise.all([a,b])
 expect(ra.ok && rb.ok).toBe(true)
 expect(spawned, 'one standing reviewer per project, including concurrent deliveries').toBe(1)
 if(ra.ok && rb.ok) expect(ra.party.paneId).toBe(rb.party.paneId)
})

it('a delayed duplicate delivery cannot change the reviewer of an already passed commit', async () => {
 const store = new MemoryLaneStore()
 type ReviewerResult = Awaited<ReturnType<NonNullable<LaneServicePorts['standingReviewer']>>>
 const resolve: Array<(result: ReviewerResult) => void> = []
 const s = new LaneService({
  store, pane: id => ({paneId:id,sessionId:id,name:id,projectId:'p',lastOutputAt:null}),
  brief: async()=>({status:'delivered',detail:''}), runGate: async()=>({ok:true,summary:'clean',durationMs:1}),
  sha256:async()=>null,fileExists:()=>true,escalate:()=>{},inbox:()=>{},now:()=>10,log:{info(){},warn(){}},
  resolveBranch:async()=>({ok:true,branch:{name:'hw/w',head:'c'.repeat(40),main:'/repo',baseBranch:'main'}}),
  standingReviewer:()=>new Promise(r=>resolve.push(r)),
 })
 await s.createAuto({id:'auto/w',title:'Worker',owner:'worker',lead:'lead',base:'/repo',brief:'/brief.md',project:'p'})
 const a=s.deliver('auto/w',{branch:'hw/w',report:'/report.md'},'worker')
 const b=s.deliver('auto/w',{branch:'hw/w',report:'/report.md'},'worker')
 // 463 validates/pins the delivery before starting a reviewer; wait for that async boundary.
 await vi.waitFor(() => expect(resolve).toHaveLength(1))
 resolve[0]({ok:true,party:{paneId:'reviewer-a',sessionId:'a',name:'A'},spawned:true})
 expect((await a).ok).toBe(true)
 for(let n=0;n<20;n++)await Promise.resolve()
 expect((await s.review('auto/w',{verdict:'PASS',reviewPath:'/review.md'},'reviewer-a')).ok).toBe(true)
 resolve[1]?.({ok:true,party:{paneId:'reviewer-b',sessionId:'b',name:'B'},spawned:true})
 const duplicate = await b
 if(resolve.length > 1) expect(duplicate).toMatchObject({ok:false,code:'illegal-transition'})
 expect(store.get('auto/w')?.state).toBe('passed')
 expect(store.get('auto/w')?.reviewer.paneId,'a refused duplicate delivery must not replace the reviewer who passed the commit').toBe('reviewer-a')
})
