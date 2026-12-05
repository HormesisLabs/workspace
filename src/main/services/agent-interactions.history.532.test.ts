import { mkdtemp } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { HISTORY_DEEP_MS, InteractionStore } from './agent-interactions'
import { openInteractionDatabase, saveInteraction } from './interaction-database'
import type { AgentInteraction } from '../../shared/agent-interactions'

const NOW = 1_800_000_000_000
const H = 3_600_000
const base = { kind: 'message' as const, text: 'm', truncated: false, status: 'delivered' as const, source: { paneId: 'a', sessionId: 'pa', title: 'A' }, target: { paneId: 'b', sessionId: 'pb', title: 'B' } }
const rec = (id: string, at: number, over: Partial<AgentInteraction> = {}): AgentInteraction => ({ ...base, id, at, updatedAt: at, ...over })

async function store(rows: AgentInteraction[]) {
  const dir = trackTempDir(await mkdtemp(join(tmpdir(), 'hw532-history-')))
  const path = join(dir, 'agent-interactions.json')
  const db = openInteractionDatabase(path + '.sqlite')
  db.transaction(() => { for (const r of rows) saveInteraction(db, r) })()
  db.close()
  return new InteractionStore(path, () => NOW)
}

describe('532 item 9 · historySince: the whole open-hand-off horizon from the SQLite store', () => {
  it('returns every record inside the horizon, however many (not the newest 200), and none older', async () => {
    const since = NOW - 72 * H
    const rows = [rec('ancient', since - H), rec('old-open', since + 1, { kind: 'delegation', status: 'pending' }),
      ...Array.from({ length: 1500 }, (_, n) => rec(`m${n}`, since + 10 * H + n * 1000))]
    const s = await store(rows)
    const got = await s.historySince(since)
    expect(got).toHaveLength(1501)
    expect(got[0].id).toBe('old-open')
    expect(got.some(r => r.id === 'ancient')).toBe(false)
  })

  it('keeps a record sent before the horizon but closed, reported or changed inside it', async () => {
    const since = NOW - 72 * H
    const s = await store([
      rec('closed-late', since - 5 * 24 * H, { kind: 'delegation', closed: { at: since + H, by: 'delivered', evidence: 'x' } }),
      rec('reported-late', since - 5 * 24 * H, { kind: 'delegation', reported: { at: since + H, line: 'done' } }),
      rec('updated-late', since - 5 * 24 * H, { updatedAt: since + H }),
      rec('closed-early', since - 5 * 24 * H, { kind: 'delegation', closed: { at: since - H, by: 'delivered', evidence: 'x' } }),
      rec('too-deep', since - HISTORY_DEEP_MS - H, { kind: 'delegation', closed: { at: since + H, by: 'delivered', evidence: 'x' } }),
    ])
    expect((await s.historySince(since)).map(r => r.id).sort()).toEqual(['closed-late', 'reported-late', 'updated-late'])
  })
})

describe('532 R1 · the retained journal keeps one row per message and per receipt', () => {
  it('a newer copy of the same interaction replaces the older row; the same id upserts', async () => {
    const s = await store([])
    await s.retainParked('pane', 'pty-1', { id: 'm-old', text: 'ONE', createdAt: 1, interactionId: 'i-1' })
    await s.retainParked('pane', 'pty-2', { id: 'm-new', text: 'ONE', createdAt: 1, interactionId: 'i-1' })
    await s.retainParked('pane', 'pty-3', { id: 'm-new', text: 'ONE', createdAt: 1, interactionId: 'i-1' })
    await s.retainParked('pane', 'pty-3', { id: 'm-other', text: 'TWO', createdAt: 2, interactionId: 'i-2' })
    expect((await s.retainedParked()).map(r => [r.item.id, r.sessionId])).toEqual([['m-new', 'pty-3'], ['m-other', 'pty-3']])
  })
})

describe('532 R1 (X6) · a kept message moving into the Codex journal changes owner in one transaction', () => {
  it('the Codex journal save removes the retained row with the same id; other rows stay', async () => {
    const s = await store([])
    await s.retainParked('pane', 'pty-1', { id: 'm1', text: 'ONE', createdAt: 1, interactionId: 'i-1' })
    await s.retainParked('pane', 'pty-1', { id: 'm2', text: 'TWO', createdAt: 2, interactionId: 'i-2' })
    await s.saveCodexBrief('pane', 'pty-2', { id: 'm1', text: 'ONE', createdAt: 1, interactionId: 'i-1' })
    expect((await s.retainedParked()).map(r => r.item.id)).toEqual(['m2'])
    expect((await s.pendingCodexBriefs()).map(r => r.item.id)).toEqual(['m1'])
  })
})

vi.mock('./pty-manager',()=>({ptyManager:{},sanitizePasteBody:(s:string)=>s}));
vi.mock('./tab-store',()=>({tabStore:{}}));
vi.mock('./agent-receipt',()=>({transcriptTargetForPane:()=>null,watchAgentTranscript:async()=>null}));
vi.mock('./agent-auto-reply',()=>({autoReplies:()=>undefined}));
vi.mock('./logger',()=>({getLogger:()=>({warn:()=>{}})}));
it.each([false,true])('RC327 X10 retained message survives startup orphan expiry=%s',async expire=>{
 const s=await store([]);
 const original=await s.begin({...base,status:undefined,text:'KEPT ACROSS QUIT'} as any);
 await s.retainParked('b','old-session',{id:'kept',text:original.text,createdAt:NOW,interactionId:original.id});
 const path=(s as any).path;await s.dispose();
 const restarted=new InteractionStore(path,()=>NOW+1000);
 const {RetainedInbox}=await import('./retained-inbox-host');
 const deliver=vi.fn(()=>({settled:new Promise<'settled'>(()=>{})}));
 try{
  if(expire)await restarted.expireOrphans(NOW+500);
  const host=new RetainedInbox({list:after=>restarted.retainedParked(after),remove:id=>restarted.removeRetained(id),interaction:id=>restarted.get(id),drop:async(id,reason)=>{await restarted.finish(id,'failed',reason)},paneSession:()=>({gone:false,sessionId:'new-session'}),deliver,now:()=>NOW+1000});
  await host.recover();
  process.stdout.write(JSON.stringify({expire,status:(await restarted.get(original.id))?.status,retainedRows:(await restarted.retainedParked()).length,deliveryCalls:deliver.mock.calls.length})+'\n');
  expect(deliver,'startup must not discard a durably retained message').toHaveBeenCalledTimes(1);
  expect(await restarted.get(original.id)).toMatchObject({status:'pending'});
 }finally{await restarted.dispose()}
});
it('RC327 X11 withdrawal dominates retained recovery, late failure, and startup expiry',async()=>{
 const s=await store([]);const original=await s.begin({...base,text:'WITHDRAWN KEPT MESSAGE'} as any);
 await s.retainParked('b','old',{id:'cancelled-kept',text:original.text,createdAt:NOW,interactionId:original.id});
 await s.withdraw(original.id,'sender');await s.finish(original.id,'failed','late failure');
 const path=(s as any).path;await s.dispose();const restarted=new InteractionStore(path,()=>NOW+1000);
 try{
  await restarted.expireOrphans(NOW+500);
  const {RetainedInbox}=await import('./retained-inbox-host');const deliver=vi.fn(()=>({settled:Promise.resolve('settled' as const)}));
  const host=new RetainedInbox({list:after=>restarted.retainedParked(after),remove:id=>restarted.removeRetained(id),interaction:id=>restarted.get(id),drop:async(id,reason)=>{await restarted.finish(id,'failed',reason)},paneSession:()=>({gone:false,sessionId:'new'}),deliver,now:()=>NOW+1000});
  await host.recover();expect(deliver).not.toHaveBeenCalled();expect(await restarted.retainedParked()).toEqual([]);expect(await restarted.get(original.id)).toMatchObject({status:'withdrawn'});expect(await restarted.notices()).toEqual([]);
 }finally{await restarted.dispose()}
});

// 326.1 (RC 327 X10): start-up expiry and the retained recovery together, with the destination pane still restoring.
// The kept message is owned durable work from the moment it is kept: expiry leaves it, recovery waits for the pane, then
// delivers once; a pane that never comes back drops it with the sender's notice (never silently).
it('a kept message survives start-up expiry while its pane is still restoring, then goes once the pane is back', async () => {
  const s = await store([])
  const original = await s.begin({ ...base, status: undefined, text: 'KEPT WHILE RESTORING' } as any)
  await s.retainParked('b', 'old-session', { id: 'kept-r', text: original.text, createdAt: NOW, interactionId: original.id })
  const path = (s as any).path; await s.dispose()
  let clock = NOW + 1000
  const restarted = new InteractionStore(path, () => clock)
  const { RetainedInbox, RETAINED_RECOVERY_MAX_MS } = await import('./retained-inbox-host')
  const deliver = vi.fn((_row: unknown, _sessionId: string, _original: unknown) => ({ settled: new Promise<'settled'>(() => {}) }))
  let session: string | undefined
  const ports = { list: (after: number) => restarted.retainedParked(after), remove: (id: string) => restarted.removeRetained(id), interaction: (id: string) => restarted.get(id),
    drop: async (id: string, reason: string) => { await restarted.finish(id, 'failed', reason) }, paneSession: () => ({ gone: false, ...(session ? { sessionId: session } : {}) }), deliver, now: () => clock }
  try {
    expect(await restarted.expireOrphans(NOW + 500)).toEqual([])
    const host = new RetainedInbox(ports)
    await host.recover() // the pane is still restoring: nothing yet, nothing lost
    expect(deliver).not.toHaveBeenCalled()
    expect(await restarted.retainedParked()).toHaveLength(1)
    expect(await restarted.get(original.id)).toMatchObject({ status: 'pending' })
    session = 'new-session'
    await host.recover()
    expect(deliver).toHaveBeenCalledTimes(1)
    expect(deliver.mock.calls[0][1]).toBe('new-session')
    // A pane that never comes back: dropped after the wait, with the sender's notice.
    const other = await restarted.begin({ ...base, status: undefined, text: 'PANE NEVER BACK' } as any)
    await restarted.retainParked('c', 'gone-session', { id: 'kept-x', text: other.text, createdAt: NOW, interactionId: other.id })
    session = undefined
    const late = new RetainedInbox({ ...ports, deliver: vi.fn(() => ({ settled: new Promise<'settled'>(() => {}) })) })
    clock += RETAINED_RECOVERY_MAX_MS + 1
    await late.recover()
    expect(await restarted.get(other.id)).toMatchObject({ status: 'failed', error: expect.stringMatching(/did not come back within 30 min/) })
    expect((await restarted.notices()).map((n: any) => n.interactionId ?? n.id)).toContain(other.id)
  } finally { await restarted.dispose() }
})
