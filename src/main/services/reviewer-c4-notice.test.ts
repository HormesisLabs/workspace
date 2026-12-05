import { beforeEach, expect, it, vi } from 'vitest'

// 669c C4 (ToneHill, 20 Nov: "the worker was never told and thought it was still queued"): the production broker tells
// the holder's pane, once, when its slot is taken back: the ticket, the reason and how to bind a run that is still going.
let online=true, failing=false, delivered=0
const queued: Array<{ sessionId: string; text: string; meta: unknown }> = []
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./tab-store', () => ({ tabStore: {
  projectNameOfTab: () => null,
  findPaneById: (paneId: string) => (paneId === 'p-render' ? { leaf: { sessionId: 'pty-render' } } : null),
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getSession: (id: string) => (online && id === 'pty-render' ? {} : undefined),
  queueInput: (sessionId: string, text: string, meta: unknown) => { queued.push({ sessionId, text, meta }); if(failing) return {delivery:Promise.reject(new Error('fixture: session replaced before handoff'))}; delivered++; return { delivery: Promise.resolve({typed:true, submitted:true}) } },
  releaseHeavyHold: () => true,
} }))

beforeEach(() => { queued.length = 0 })


it.each(['asleep','delivery rejected','live'])('reclaim reaches its holder once even when %s',async(mode)=>{
  const {heavySlots,resetHeavySlots}=await import('./heavy-slots')
  resetHeavySlots(); delivered=0; online=mode!=='asleep'; failing=mode==='delivery rejected'
  const b=heavySlots(), host={availableMem:32*1024**3,freeDisk:400*1024**3}
  b.feedSample([],host);const r=b.take({kind:'render',owner:{role:'tp',paneId:'p-render'},pid:500})
  expect(r.granted).toBe(true);for(let i=0;i<3;i++)b.feedSample([],host)
  expect(b.endedTicket(r.ticket.id)?.state).toBe('reclaimed')
  await new Promise(resolve=>setTimeout(resolve,50)); online=true;failing=false
  for(let i=0;i<4;i++) b.feedSample([],host)
  await new Promise(resolve=>setTimeout(resolve,50))
  expect({enqueued:queued.length,delivered}).toMatchObject({delivered:1})
  expect(queued.at(-1)?.text).toContain(r.ticket.id)
})
