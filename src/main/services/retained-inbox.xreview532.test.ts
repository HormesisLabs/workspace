import { it, expect, vi } from 'vitest'
import { DraftInbox } from './draft-inbox'
const env=vi.hoisted(()=>({ rows:new Map<string,any>(), box:undefined as any, retain:undefined as any, seq:0, status:'pending',kind:'claude',removeFails:false }));
vi.mock('./agent-interactions',()=>({interactions:()=>({
 retainParked:async(paneId:string,sessionId:string,item:any)=>{env.rows.set(item.id,{seq:++env.seq,paneId,sessionId,item,retainedAt:1})},
 retainedParked:async(after:number)=>[...env.rows.values()].filter(r=>r.seq>after),
 removeRetained:async(id:string)=>{if(env.removeFails)throw Error('SQLITE_IOERR');env.rows.delete(id)},
 get:async(id:string)=>({id,status:env.status,source:{sessionId:'sender'},target:{sessionId:'old'}}),
 finish:async(_id:string,status:string)=>{env.status=status},
})}));
vi.mock('./agent-auto-reply',()=>({autoReplies:()=>undefined}));
vi.mock('./agent-receipt',()=>({transcriptTargetForPane:()=>null,watchAgentTranscript:async()=>null}));
vi.mock('./logger',()=>({getLogger:()=>({warn:()=>{}})}));
vi.mock('./tab-store',()=>({tabStore:{findPaneBySessionId:()=>({leaf:{id:'pane',sessionId:'new'}}),findPaneById:()=>({leaf:{id:'pane',sessionId:'new'}}),listActiveAgentPanes:()=>[]}}));
vi.mock('./pty-manager',()=>({sanitizePasteBody:(s:string)=>s,ptyManager:{
 setInboxRetention:(p:any)=>{env.retain=p}, getSession:()=>({kind:env.kind}),getAssignedClaudeSessionId:()=>undefined,
 queueInput:(s:string,text:string,meta:any)=>env.box.submit(s,text,meta),
}}));
const flush=async()=>{for(let i=0;i<80;i++)await Promise.resolve()};
it('X1 production recovery plus another quit must retain exactly one copy per interaction',async()=>{
 env.rows.clear();env.seq=0;env.status='pending';
 env.rows.set('original',{seq:++env.seq,paneId:'pane',sessionId:'old',retainedAt:1,item:{id:'original',text:'ONE MESSAGE',createdAt:1,interactionId:'i1'}});
 env.box=new DraftInbox({exists:()=>true,quickHold:()=>({hold:true,reason:'draft',draft:true}),deliver:vi.fn(),retain:(s,item)=>env.retain(s,item)});
 const {startRetainedInbox}=await import('./retained-inbox-host'); const host=startRetainedInbox();await host.recover();await flush();
 expect(env.box.pending('new')).toBe(1);
 await env.box.failAll('quit',1000);await flush();env.box.dispose();
 const retainedCount=env.rows.size;
 vi.resetModules();
 env.box=new DraftInbox({exists:()=>true,quickHold:()=>({hold:true,reason:'draft',draft:true}),deliver:vi.fn(),retain:(s,item)=>env.retain(s,item)});
 const next=(await import('./retained-inbox-host')).startRetainedInbox();await next.recover();await flush();
 const handed=env.box.takeForHook('new','Stop','probe-hook');
 env.box.settleHook('new','probe-hook',true);await flush();env.box.dispose();
 expect(handed.map((r:any)=>r.text),'one handover after third start, retained rows='+retainedCount).toEqual(['ONE MESSAGE']);
});

it.each([false,true])('X6 quit during replacement journal save; retained cleanup fails=%s',async removeFails=>{
 vi.resetModules();env.rows.clear();env.seq=0;env.status='pending';env.kind='codex';env.removeFails=removeFails;
 const original={id:'original',text:'ONE MESSAGE',createdAt:1,interactionId:'i1'};
 env.rows.set(original.id,{seq:++env.seq,paneId:'pane',sessionId:'old',retainedAt:1,item:original});
 const journal=new Map<string,any>();let release!:()=>void;
 const gate=new Promise<void>(r=>{release=r});const typed=vi.fn(async()=>({typed:true,submitted:true,method:'raw' as const}));
 const serial={enabled:()=>true,save:async(_s:string,item:any)=>{await gate;journal.set(item.id,{...item})},remove:async(id:string)=>{journal.delete(id)}};
 env.box=new DraftInbox({exists:()=>true,quickHold:()=>({hold:true,reason:'draft',draft:true}),deliver:typed,serial,retain:(s,item)=>env.retain(s,item)});
 const host=(await import('./retained-inbox-host')).startRetainedInbox();await host.recover();await flush();
 const quitting=env.box.failAll('quit',1000);await flush();
 expect(env.rows.size,'old copy exists while replacement save waits').toBe(1);expect(journal.size).toBe(0);expect(typed).not.toHaveBeenCalled();
 release();await quitting;await flush();env.box.dispose();expect(journal.size).toBe(1);
 // Restart: Codex journal recovery goes first, then retained recovery, as startAutoReplies wires them.
 vi.resetModules();env.removeFails=false;let hold=true;
 env.box=new DraftInbox({exists:()=>true,quickHold:()=>hold?({hold:true,reason:'draft',draft:true}):({hold:false}),deliver:typed,serial,retain:(s,item)=>env.retain(s,item)});
 for(const item of [...journal.values()])env.box.restoreSerial('new',item);
 const next=(await import('./retained-inbox-host')).startRetainedInbox();await next.recover();await flush();
 const pending=env.box.pending('new');hold=false;await env.box.deliverNowChecked('new');await flush();
 await env.box.completeSerialTurn('new',Date.now()+1,Date.now()+2);await flush();
 await env.box.failAll('quit',1000);await flush();env.box.dispose();env.kind='claude';
 expect(typed.mock.calls.length,'one typed copy after interrupted transfer; pending='+pending).toBe(1);
});
