// 434f r2: the agent's REJECT (1) probes (tmp/next191/434-delivery-gaps/f/reviewer-evidence/reviewer434f.test.ts), kept unchanged as
// regressions (only an unused import dropped, for tsc): a close the owner already acknowledged still settles its unread ask, and a late record of a settled
// question is settled while a fresh question stays open. His recovery control comes with them.
import { it, expect, vi, beforeEach } from 'vitest'

/**
 * 434f · Workspace's question router leaves no unacknowledged updates behind.
 *
 * Measured (tmp/next191/434-delivery-gaps/f, read-only): 958 router records on 15 Oct, all `available`, in 11 panes'
 * inboxes (518 in one lead's, 285 in another's), 481k characters; 957 belonged to 370 questions already closed (answered
 * 164, closed 182, handed to the human 18, superseded 6) or were the router's own boot bookkeeping; 1 was a question
 * still open. Through the real coordinator over a mocked inbox: a question's records are acknowledged when its closing
 * record is written, the boot clean-up acknowledges every closed question's records, an open question's never.
 */

type Rec = { id: string; recipientId: string; requestKey: string; content: string; status: string }
const f = {
  panes: [] as any[],
  records: [] as Rec[],
  published: [] as Array<{ recipientId: string; requestKey: string; content: string }>,
  acked: [] as string[],
  ackFails: false,
  logged: [] as string[],
}
let seq = 0

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: (s: string) => { f.logged.push(s) }, warn: (s: string) => { f.logged.push(s) } }) }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ agentRelationships: {} }) }))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => f.panes, findPaneBySessionId: (id:string) => {const p=f.panes.find(p=>p.sessionId===id);return p?{leaf:{id:p.paneId,sessionId:p.sessionId}}:undefined}, findPaneById: (id:string) => {const p=f.panes.find(p=>p.paneId===id);return p?{leaf:{id:p.paneId,sessionId:p.sessionId}}:undefined}, getTabDisplayName: (id: string) => id } }))
vi.mock('./pty-manager', () => ({ ptyManager: { listSessions: () => [], getAgentStates: () => ({}), getSpawnedAt: () => 1, humanKeyAt: () => undefined, queueInput: () => ({ decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true }) }) } }))
vi.mock('./toast', () => ({ pushToast: () => {}, resolveAttentionNotice: () => {} }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./memory', () => ({
  memoryRequest: async (r: any) => {
    const rec = { id: `w${++seq}`, recipientId: r.params.recipientId, requestKey: r.params.requestKey, content: r.params.content, status: 'available' }
    f.published.push(rec); f.records.push(rec)
    return rec
  },
  listContextUpdatesByAuthor: async () => f.records.map((r) => ({ ...r })),
  // The store's rule (ContextDeliveryStore.acknowledgeOwn): the selector sees the author's records not yet acknowledged.
  acknowledgeOwnContextUpdates: async (_author: string, select: (owned: Rec[]) => string[]) => {
    if (f.ackFails) throw new Error('store busy')
    const ids = new Set(select(f.records.filter((r) => r.status !== 'acknowledged')))
    let n = 0
    for (const r of f.records) if (ids.has(r.id) && r.status !== 'acknowledged') { r.status = 'acknowledged'; f.acked.push(r.requestKey); n++ }
    return n
  },
}))

const ask = (id: string, recipientId = 'pane:p-pm', over: Record<string, unknown> = {}): Rec => ({
  id: `r-${id}`, recipientId, requestKey: `question:${id}`, status: 'available',
  content: JSON.stringify({ status: 'waiting-on-you', questionId: id, from: 'Tom R. — Agent', askerPaneId: `pane-of-${id}`, askerSessionId: `s-${id}`, question: `What about ${id}?`, askedAt: Date.now() - 60_000, nudges: 0, closes: 'recorded', order: 1, ...over }),
})
const rec = (id: string, suffix: string, recipientId = 'pane:p-pm'): Rec => ({ id: `r-${id}-${suffix}`, recipientId, requestKey: `question:${id}:${suffix}`, content: '{}', status: 'available' })
const status = (key: string) => f.records.find((r) => r.requestKey === key)?.status

async function boot() {
  vi.resetModules()
  const c = await import('./question-coordinator')
  await c.recoverQuestions()
  return c
}

beforeEach(() => {
  f.panes = []; f.records = []; f.published = []; f.acked = []; f.ackFails = false; f.logged = []; seq = 0
  vi.useFakeTimers()
  vi.setSystemTime(Date.parse('2026-10-15T16:00:00+03:00'))
  return () => { vi.useRealTimers() }
})


import {ContextDeliveryStore} from './memory/context-delivery'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
it('restart cleanup still recognizes a closing record already acknowledged by the recipient',async()=>{
 const {settledRouterRecordIds}=await import('./question-coordinator');const d=mkdtempSync(join(tmpdir(),'ben-f-'));try{
 const s=new ContextDeliveryStore(join(d,'inbox.json'));const author='workspace:question-router';
 const pub=(key:string)=>s.request({action:'publishUpdate',params:{recipientId:'pane:lead',requestKey:key,content:'{}',version:'1',author}}) as Promise<any>;
 const ask=await pub('question:old');vi.setSystemTime(Date.now()+1);const close=await pub('question:old:answered');
 await s.request({action:'readUpdates',params:{recipientId:'pane:lead',limit:1}});await s.request({action:'acknowledgeUpdate',params:{recipientId:'pane:lead',updateId:close.id,version:'1'}});
 expect(await s.acknowledgeOwn(author,settledRouterRecordIds),'unread ask of closed question was stranded').toBe(1);
 expect((await s.listByAuthor(author)).find(x=>x.id===ask.id)?.status).toBe('acknowledged');
 }finally{rmSync(d,{recursive:true,force:true})}
});
it('late record of an already settled question is cleaned while a fresh episode stays open',async()=>{
 const {settledRouterRecordIds}=await import('./question-coordinator');const d=mkdtempSync(join(tmpdir(),'ben-f-'));try{
 const s=new ContextDeliveryStore(join(d,'inbox.json'));const author='workspace:question-router';const pub=(key:string)=>s.request({action:'publishUpdate',params:{recipientId:'pane:lead',requestKey:key,content:'{}',version:'1',author}}) as Promise<any>;
 await pub('question:old');await pub('question:old:closed');expect(await s.acknowledgeOwn(author,settledRouterRecordIds)).toBe(2);
 const fresh=await pub('question:new');const late=await pub('question:old:nudge:1');
 expect(await s.acknowledgeOwn(author,settledRouterRecordIds),'late closed-question record escaped cleanup').toBe(1);
 const rows=await s.listByAuthor(author);expect(rows.find(x=>x.id===fresh.id)?.status).toBe('available');expect(rows.find(x=>x.id===late.id)?.status).toBe('acknowledged');expect(rows).toHaveLength(4);expect(await s.acknowledgeOwn(author,settledRouterRecordIds)).toBe(0);
 }finally{rmSync(d,{recursive:true,force:true})}
});

it('recovery retains open and newly reopened episodes; repeated cleanup leaves them unread',async()=>{
 f.panes=[{paneId:'p-pm',sessionId:'s-pm',title:'PM'},{paneId:'pane-of-open',sessionId:'s-open',title:'Open'},{paneId:'pane-of-new',sessionId:'s-new',title:'New'}];
 f.records=[ask('old'),rec('old','answered'),ask('open'),ask('new','pane:p-pm',{order:2})];
 const c=await boot();expect(c.questionsForOwner('p-pm').map(q=>q.id).sort()).toEqual(['new','open']);expect(status('question:old')).toBe('acknowledged');expect(status('question:new')).toBe('available');expect(status('question:open')).toBe('available');
 const d=await boot();expect(d.questionsForOwner('p-pm').map(q=>q.id).sort()).toEqual(['new','open']);expect(status('question:new')).toBe('available');expect(status('question:open')).toBe('available');
});
