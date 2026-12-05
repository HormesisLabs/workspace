import { expect, it, vi } from 'vitest'
const host = vi.hoisted(() => ({ store: undefined as any, inbox: undefined as any, persistence: undefined as any, startedAt: undefined as number | undefined, available: true }))
vi.mock('./pty-manager', () => ({ sanitizePasteBody: (s: string) => s, ptyManager: {
  setSerialInboxPersistence: (p: any) => { host.persistence = p },
  getSession: () => host.available ? ({ kind: 'codex', agentStartedAt: host.startedAt }) : undefined, getAssignedClaudeSessionId: () => undefined,
  restoreCodexBrief: (id: string, item: any, meta: any) => host.inbox.restoreSerial(id, item, meta),
} }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneById: () => ({ leaf: { id: 'pane', sessionId: 'new-session' } }),
  findPaneBySessionId: () => ({ leaf: { id: 'pane' } }),
  listArchivedAgentPanes: () => [],
  listActiveAgentPanes: () => [{ paneId: 'pane', sessionId: 'new-session', paneKind: 'codex' }],
} }))
vi.mock('./agent-interactions', async original => ({ ...await original<typeof import('./agent-interactions')>(), interactions: () => host.store }))
vi.mock('./agent-receipt', () => ({ transcriptTargetForPane: () => ({}), watchAgentTranscript: async () => ({ confirm: async () => ({ status: 'confirmed' }) }) }))
vi.mock('./logger', () => ({ getLogger: () => ({ warn: vi.fn() }) }))
import { InteractionStore } from './agent-interactions'
import { DraftInbox } from './draft-inbox'
import { startCodexInbox, recoverCodexInbox, stopCodexInbox } from './codex-inbox-host'
import { AgentAutoReply, setAutoReplies } from './agent-auto-reply'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

it('the production recovery host resumes an untyped brief on its stable pane and confirms its original receipt', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw500-recovery-host-')), path = join(dir, 'ledger.json')
  host.store = new InteractionStore(path, () => 100)
  const typed = vi.fn(async (_id: string, _text: string) => ({ typed: true, submitted: true, method: 'raw' as const }))
  try {
    const original = await host.store.begin({ source: { sessionId: 'sender', title: 'Sender' }, target: { paneId: 'pane', sessionId: 'old-session', title: 'Worker' }, kind: 'message', text: 'held text' })
    await host.store.saveCodexBrief('pane', 'old-session', { id: 'claimed', text: 'first', createdAt: 10, dispatchedAt: 150 })
    await host.store.saveCodexBrief('pane', 'old-session', { id: 'held', text: 'held text', createdAt: 20, interactionId: original.id })
    await host.store.dispose(); host.store = new InteractionStore(path, () => 300)
    await host.store.expireOrphans(250)
    setAutoReplies(new AgentAutoReply({ state: host.store, send: async () => false, log: error => { throw error } }))
    host.inbox = new DraftInbox({ exists: () => true, quickHold: () => ({ hold: false }), deliver: typed,
      serial: { enabled: () => true, ready: id => host.persistence.ready(id), save: (id, item) => host.persistence.save(id, item), remove: id => host.persistence.remove(id) } }, () => 310)
    startCodexInbox(); await recoverCodexInbox()
    expect(typed).not.toHaveBeenCalled()
    await host.inbox.completeSerialTurn('new-session', 201, 250)
    for (let i = 0; i < 40; i++) await Promise.resolve()
    expect(typed).toHaveBeenCalledExactlyOnceWith('new-session', 'held text', expect.anything())
    expect(await host.store.get(original.id)).toMatchObject({ status: 'delivered', confirmation: 'transcript' })
    expect(await host.store.notices()).toHaveLength(0)
    expect(await host.store.pendingCodexBriefs()).toEqual([expect.objectContaining({ sessionId: 'new-session', item: expect.objectContaining({ id: 'held', dispatchedAt: 310 }) })])
  } finally { stopCodexInbox(); setAutoReplies(undefined); host.inbox?.dispose(); await host.store.dispose(); rmSync(dir, { recursive: true, force: true }) }
})

it('a new process releases an old dispatched claim with a durable sender notice', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw500-restarted-'))
  host.store = new InteractionStore(join(dir, 'ledger.json'), () => 300)
  host.startedAt = 250
  const typed = vi.fn(async () => ({ typed: true, submitted: true, method: 'raw' as const }))
  try {
    const original = await host.store.begin({ source: { sessionId: 'sender', title: 'Sender' }, target: { paneId: 'pane', sessionId: 'old', title: 'Worker' }, kind: 'message', text: 'old brief' })
    await host.store.noteReplyHandover(original.id, 150)
    await host.store.finish(original.id, 'delivered', undefined, 'transcript')
    await host.store.saveCodexBrief('pane', 'old', { id: 'dead-claim', text: 'old brief', createdAt: 100, dispatchedAt: 150, interactionId: original.id })
    host.inbox = new DraftInbox({ exists: () => true, quickHold: () => ({ hold: false }), deliver: typed,
      serial: { enabled: () => true, ready: id => host.persistence.ready(id), save: (id, item) => host.persistence.save(id, item), remove: id => host.persistence.remove(id) } }, () => 310)
    startCodexInbox(); await recoverCodexInbox()
    expect(await host.store.pendingCodexBriefs()).toHaveLength(0)
    expect(JSON.stringify(await host.store.notices())).toContain('its turn was interrupted by a restart')
    await host.store.captureReplyTurn({ from: { paneId: 'pane', sessionId: 'new-session' }, text: 'wrong later answer', at: 400 })
    expect(await host.store.pendingAutoReplies()).toHaveLength(0)
    await host.inbox.submit('new-session', 'next brief').delivery
    expect(typed).toHaveBeenCalledTimes(1)
  } finally { host.startedAt = undefined; stopCodexInbox(); host.inbox?.dispose(); await host.store.dispose(); rmSync(dir, { recursive: true, force: true }) }
})

it('722 r3: a dispatch with no recorded outcome survives a new process: kept, never typed by itself, once on Deliver now', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw722-open-'))
  host.store = new InteractionStore(join(dir, 'ledger.json'), () => 300)
  host.startedAt = 250
  const typed = vi.fn(async (_id: string, _text: string) => ({ typed: true, submitted: true, method: 'raw' as const }))
  try {
    await host.store.saveCodexBrief('pane', 'old', { id: 'open-claim', text: 'held Q1', createdAt: 100, dispatchedAt: 150, dispatchOpen: true })
    host.inbox = new DraftInbox({ exists: () => true, quickHold: () => ({ hold: false }), deliver: typed,
      serial: { enabled: () => true, ready: id => host.persistence.ready(id), save: (id, item) => host.persistence.save(id, item), remove: id => host.persistence.remove(id) } }, () => 310)
    startCodexInbox(); await recoverCodexInbox()
    for (let i = 0; i < 40; i++) await Promise.resolve()
    expect(typed).not.toHaveBeenCalled()
    expect((await host.store.pendingCodexBriefs()).map((r: any) => r.item.text)).toEqual(['held Q1'])
    await host.inbox.deliverNowChecked('new-session')
    expect(typed).toHaveBeenCalledExactlyOnceWith('new-session', 'held Q1', expect.anything())
  } finally { host.startedAt = undefined; stopCodexInbox(); host.inbox?.dispose(); await host.store.dispose(); rmSync(dir, { recursive: true, force: true }) }
})

it('722c: another turn ending while Q1 is not yet typed consumes neither its claim nor its journal row', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw722c-')), path = join(dir, 'ledger.json')
  host.store = new InteractionStore(path, () => 300)
  const typed = vi.fn(async () => ({ typed: true, submitted: true, method: 'raw' as const }))
  let release!: () => void, reached!: () => void
  const held = new Promise<void>(r => { release = r }), atCallback = new Promise<void>(r => { reached = r })
  try {
    host.inbox = new DraftInbox({ exists: () => true, quickHold: () => ({ hold: false }), deliver: typed,
      serial: { enabled: () => true, save: (id, item) => host.persistence.save(id, item), remove: id => host.persistence.remove(id) } }, () => 310)
    startCodexInbox(); await recoverCodexInbox()
    void host.inbox.submit('new-session', 'Q1', { beforeDeliver: async () => { reached(); await held } }).delivery.catch(() => {})
    await atCallback
    // A later-starting turn of the same session, whose prompt is not Q1.
    await host.inbox.completeSerialTurn('new-session', 320, 330, [{ at: 325, hash: 'another prompt' }])
    expect(typed).not.toHaveBeenCalled()
    await host.store.dispose(); host.store = new InteractionStore(path, () => 400)
    expect((await host.store.pendingCodexBriefs()).map((r: any) => r.item.text)).toEqual(['Q1'])
  } finally { release?.(); stopCodexInbox(); host.inbox?.dispose(); await host.store.dispose(); rmSync(dir, { recursive: true, force: true }) }
})

it('an unavailable restored pane still gives its waiting sender a bounded durable notice', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw500-unavailable-'))
  host.store = new InteractionStore(join(dir, 'ledger.json'))
  host.available = false
  try {
    const original = await host.store.begin({ source: { sessionId: 'sender', title: 'Sender' }, target: { paneId: 'pane', sessionId: 'old', title: 'Worker' }, kind: 'message', text: 'retained offline brief' })
    await host.store.saveCodexBrief('pane', 'old', { id: 'offline-waiting', text: original.text, createdAt: Date.now() - 16 * 60_000, interactionId: original.id })
    startCodexInbox(); await recoverCodexInbox()
    expect(JSON.stringify(await host.store.notices())).toContain('its Codex pane is unavailable')
    const notices = await host.store.notices()
    await recoverCodexInbox()
    expect(await host.store.notices()).toEqual(notices)
    expect((await host.store.pendingCodexBriefs())[0].item.text).toBe(original.text)
  } finally { host.available = true; stopCodexInbox(); await host.store.dispose(); rmSync(dir, { recursive: true, force: true }) }
})

it('retention runs on its maintenance timer, never on a recovery call, and stops at teardown', async () => {
  vi.useFakeTimers()
  const prune = vi.fn(async () => {})
  host.store = { pendingCodexBriefs: async () => [], pruneReplyHistory: prune }
  try {
    startCodexInbox(); await recoverCodexInbox()
    expect(prune).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(prune).toHaveBeenCalledExactlyOnceWith({ paneIds: ['pane'], sessionIds: ['new-session'] })
    stopCodexInbox(); await vi.advanceTimersByTimeAsync(60_000)
    expect(prune).toHaveBeenCalledTimes(1)
  } finally { stopCodexInbox(); vi.useRealTimers() }
})

it('RC327 X2 a withdrawn durable brief is never replayed after a split receipt/journal write', async () => {
  const dir=mkdtempSync(join(tmpdir(),'hw327-withdraw-restart-'));
  host.store=new InteractionStore(join(dir,'ledger.json'),()=>300);
  const typed=vi.fn(async()=>({typed:true,submitted:true,method:'raw' as const}));
  try {
    const original=await host.store.begin({source:{sessionId:'sender',title:'Sender'},target:{paneId:'pane',sessionId:'old',title:'Worker'},kind:'message',text:'CANCELLED instruction'});
    const before=new DraftInbox({exists:()=>true,quickHold:()=>({hold:true,reason:'human draft',draft:true}),deliver:typed,
      serial:{enabled:()=>true,save:(_s,item)=>host.store.saveCodexBrief('pane','old',item),remove:async()=>{throw Error('SQLITE_IOERR')}}});
    const h=before.submit('old',original.text,{interactionId:original.id});await h.decided;
    const rejected=h.delivery.catch(e=>e.message);
    const {installInboxWithdrawApi}=await import('./inbox-withdraw-routes');let route:any;
    installInboxWithdrawApi({post:(_p:any,_a:any,f:any)=>{route=f}} as any,(()=>{}) as any,{
      caller:()=>({paneId:'sender',sessionId:'sender'}),interaction:id=>host.store.get(id),
      pane:id=>id==='sender'?{paneId:'sender',sessionId:'sender'}:{paneId:'pane',sessionId:'old'},
      withdraw:(sid,id)=>before.withdraw(sid,{interactionId:id},'sender'),record:id=>host.store.withdraw(id,'sender')});
    const response={code:200,body:null as any,status(c:number){this.code=c;return this},json(b:any){this.body=b;return this}};
    await route({body:{interactionId:original.id}},response);
    expect(response.body).toMatchObject({ok:true,withdrawn:true});expect(await rejected).toBe('SQLITE_IOERR');
    expect(await host.store.get(original.id)).toMatchObject({status:'withdrawn'});
    expect(await host.store.pendingCodexBriefs()).toHaveLength(1);before.dispose();
    await host.store.dispose();host.store=new InteractionStore(join(dir,'ledger.json'),()=>300);
    // Reopened SQLite and real recovery see the journal row despite the durable withdrawal.

    host.inbox=new DraftInbox({exists:()=>true,quickHold:()=>({hold:false}),deliver:typed,
      serial:{enabled:()=>true,ready:id=>host.persistence.ready(id),save:(id,item)=>host.persistence.save(id,item),remove:id=>host.persistence.remove(id)}},()=>310);
    startCodexInbox();await recoverCodexInbox();
    for(let i=0;i<80;i++)await Promise.resolve();
    expect(typed,'withdrawn bytes must never reach the replacement PTY').not.toHaveBeenCalled();
    expect(await host.store.get(original.id)).toMatchObject({status:'withdrawn'});
  }finally{stopCodexInbox();host.inbox?.dispose();await host.store.dispose();rmSync(dir,{recursive:true,force:true})}
});

it('RC327 X8 original API rejection callback preserves withdrawal a withdrawn durable brief is never replayed after a split receipt/journal write', async () => {
  const dir=mkdtempSync(join(tmpdir(),'hw327-withdraw-restart-'));
  host.store=new InteractionStore(join(dir,'ledger.json'),()=>300);
  const typed=vi.fn(async()=>({typed:true,submitted:true,method:'raw' as const}));
  try {
    const original=await host.store.begin({source:{sessionId:'sender',title:'Sender'},target:{paneId:'pane',sessionId:'old',title:'Worker'},kind:'message',text:'CANCELLED instruction'});
    const before=new DraftInbox({exists:()=>true,quickHold:()=>({hold:true,reason:'human draft',draft:true}),deliver:typed,
      serial:{enabled:()=>true,save:(_s,item)=>host.store.saveCodexBrief('pane','old',item),remove:async()=>{throw Error('SQLITE_IOERR')}}});
    const h=before.submit('old',original.text,{interactionId:original.id});await h.decided;
    const rejected=h.delivery.catch(e=>e.message);
    // Run the production parked-delivery rejection callback, verbatim from api-server.
    const fs = await import('node:fs'); const ts = await import('typescript');
    const source=fs.readFileSync('src/main/services/api-server.ts','utf8');
    const marker='void handle.delivery.then(settle, async (err: unknown) => {';
    const start=source.indexOf(marker)+marker.length;
    const body=source.slice(start,source.indexOf('\n        })',start));
    const js=ts.transpileModule('(async (err: unknown) => {'+body+'})',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
    const callback=new Function('interactions','item','tellSender','let recorded=false; return '+js)(()=>host.store,original,()=>{});
    const callbackDone=h.delivery.then(()=>{},callback);
    const {installInboxWithdrawApi}=await import('./inbox-withdraw-routes');let route:any;
    installInboxWithdrawApi({post:(_p:any,_a:any,f:any)=>{route=f}} as any,(()=>{}) as any,{
      caller:()=>({paneId:'sender',sessionId:'sender'}),interaction:id=>host.store.get(id),
      pane:id=>id==='sender'?{paneId:'sender',sessionId:'sender'}:{paneId:'pane',sessionId:'old'},
      withdraw:(sid,id)=>before.withdraw(sid,{interactionId:id},'sender'),record:id=>host.store.withdraw(id,'sender')});
    const response={code:200,body:null as any,status(c:number){this.code=c;return this},json(b:any){this.body=b;return this}};
    await route({body:{interactionId:original.id}},response);
    expect(response.body).toMatchObject({ok:true,withdrawn:true});expect(await rejected).toBe('SQLITE_IOERR');
    await callbackDone;
    expect(await host.store.pendingCodexBriefs()).toHaveLength(1);before.dispose();
    await host.store.dispose();host.store=new InteractionStore(join(dir,'ledger.json'),()=>300);
    // Reopened SQLite and real recovery see the journal row despite the durable withdrawal.

    host.inbox=new DraftInbox({exists:()=>true,quickHold:()=>({hold:false}),deliver:typed,
      serial:{enabled:()=>true,ready:id=>host.persistence.ready(id),save:(id,item)=>host.persistence.save(id,item),remove:id=>host.persistence.remove(id)}},()=>310);
    startCodexInbox();await recoverCodexInbox();
    for(let i=0;i<80;i++)await Promise.resolve();
    expect(typed,'withdrawn bytes must never reach the replacement PTY').not.toHaveBeenCalled();
    expect(await host.store.get(original.id)).toMatchObject({status:'withdrawn'});
  }finally{stopCodexInbox();host.inbox?.dispose();await host.store.dispose();rmSync(dir,{recursive:true,force:true})}
});

it('RC327 X9 recovery deletion fails a withdrawn durable brief is never replayed after a split receipt/journal write', async () => {
  const dir=mkdtempSync(join(tmpdir(),'hw327-withdraw-restart-'));
  host.store=new InteractionStore(join(dir,'ledger.json'),()=>300);
  const typed=vi.fn(async()=>({typed:true,submitted:true,method:'raw' as const}));
  try {
    const original=await host.store.begin({source:{sessionId:'sender',title:'Sender'},target:{paneId:'pane',sessionId:'old',title:'Worker'},kind:'message',text:'CANCELLED instruction'});
    const before=new DraftInbox({exists:()=>true,quickHold:()=>({hold:true,reason:'human draft',draft:true}),deliver:typed,
      serial:{enabled:()=>true,save:(_s,item)=>host.store.saveCodexBrief('pane','old',item),remove:async()=>{throw Error('SQLITE_IOERR')}}});
    const h=before.submit('old',original.text,{interactionId:original.id});await h.decided;
    const rejected=h.delivery.catch(e=>e.message);
    const {installInboxWithdrawApi}=await import('./inbox-withdraw-routes');let route:any;
    installInboxWithdrawApi({post:(_p:any,_a:any,f:any)=>{route=f}} as any,(()=>{}) as any,{
      caller:()=>({paneId:'sender',sessionId:'sender'}),interaction:id=>host.store.get(id),
      pane:id=>id==='sender'?{paneId:'sender',sessionId:'sender'}:{paneId:'pane',sessionId:'old'},
      withdraw:(sid,id)=>before.withdraw(sid,{interactionId:id},'sender'),record:id=>host.store.withdraw(id,'sender')});
    const response={code:200,body:null as any,status(c:number){this.code=c;return this},json(b:any){this.body=b;return this}};
    await route({body:{interactionId:original.id}},response);
    expect(response.body).toMatchObject({ok:true,withdrawn:true});expect(await rejected).toBe('SQLITE_IOERR');
    expect(await host.store.get(original.id)).toMatchObject({status:'withdrawn'});
    expect(await host.store.pendingCodexBriefs()).toHaveLength(1);before.dispose();
    await host.store.dispose();host.store=new InteractionStore(join(dir,'ledger.json'),()=>300);
    // Deletion fails again during recovery: receipt must fence the bytes.
    vi.spyOn(host.store, 'removeCodexBrief').mockRejectedValue(new Error('SQLITE_IOERR recovery'));

    host.inbox=new DraftInbox({exists:()=>true,quickHold:()=>({hold:false}),deliver:typed,
      serial:{enabled:()=>true,ready:id=>host.persistence.ready(id),save:(id,item)=>host.persistence.save(id,item),remove:id=>host.persistence.remove(id)}},()=>310);
    startCodexInbox();await recoverCodexInbox();
    for(let i=0;i<80;i++)await Promise.resolve();
    await recoverCodexInbox();
    expect(await host.store.pendingCodexBriefs()).toHaveLength(1);
    expect(typed,'withdrawn bytes must never reach the replacement PTY').not.toHaveBeenCalled();
    expect(await host.store.get(original.id)).toMatchObject({status:'withdrawn'});
  }finally{stopCodexInbox();host.inbox?.dispose();await host.store.dispose();rmSync(dir,{recursive:true,force:true})}
});

