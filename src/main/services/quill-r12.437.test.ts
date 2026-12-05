import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
// 278 r3: this file's fake Claude draws no screen. The Enter's composer evidence (claude-screen.ts) has its own tests
// (claude-screen.278, pty-manager-reassert.278); here it reads as present, so these tests keep testing their own gate.
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))

// (Mocks and helpers below are copied from pty-manager-hook-wake.277.test.ts.)
// WS-027 r7, end to end through the REAL pty-manager. A human's keys arrive via
// write() (the renderer's TERMINAL_WRITE funnel); another agent's message
// arrives via queueInput. The structural rule under test:
//  - a message is TYPED only into an untouched composer (no real key press
//    since Workspace last delivered to the pane);
//  - otherwise it parks, and is released only by the human ("Deliver now",
//    which inserts without an Enter) or by a Claude hook boundary
//    (takeInboxForHook), which hands it over without touching the composer.
// No probe from the review rounds may end with a relay typed onto a touched
// composer: each either stays parked or is delivered through the hook.

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) }, app: { getPath: () => '/tmp' } }))
vi.mock('node-pty', () => {
  const instances: Array<Record<string, unknown>> = []
  return {
    spawn: () => {
      const inst = { pid: 4242, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }
      instances.push(inst)
      return inst
    },
    __ptyInstances: instances,
  }
})
import * as nodePty from 'node-pty'
type FakePty = { write: ReturnType<typeof vi.fn>; onData: ReturnType<typeof vi.fn> }
const ptyInstances = (nodePty as unknown as { __ptyInstances: FakePty[] }).__ptyInstances
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => true), // the agent is up
  agentForegroundObservation: vi.fn(async () => ({ owned: true, takenAt: Date.now() })),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))

// Lane 258: these Codex fixtures now supply the session/receipt evidence a
// real TUI provides; draft safety is still exercised through the real inbox.
// This suite drives fake time; provider disk IO belongs to the real-file receipt suite.
vi.mock('./agent-last-message', async original => ({ ...await original<typeof import('./agent-last-message')>(), readAgentLastMessage: async () => ({found:false,conversationId:null,reason:'draft fixture'}) }))
vi.mock('./codex-launch-receipt', async original => ({ ...(await original<typeof import('./codex-launch-receipt')>()), watchCodexLaunchReceipt: async () => ({confirm: async () => ({status:'confirmed'}),retryAllowed:true,setTypedAt() {},dispose() {}}) }))
vi.mock('./tab-store', () => ({tabStore: {findPaneBySessionId: () => ({leaf:{codexSessionId:'fixture'}})}}))

import { ptyManager } from './pty-manager'
import { INBOX } from './draft-inbox'

function spawn(kind: 'claude' | 'codex' | 'shell' = 'claude') {
  const id = ptyManager.create({ cwd: process.cwd(), kind })
  const pty = ptyInstances[ptyInstances.length - 1]
  // founder.139 gate: the agent's TUI has turned its input mode on.
  if (kind !== 'shell') (pty.onData.mock.calls[0][0] as (d: string) => void)('\x1b[?2004h')
  const writes = () => pty.write.mock.calls.map((c) => String(c[0]))
  return { id, pty, writes }
}
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { trackTempDir } from '../test-support/temp-dirs'
import { type HookCaller, type WakeReply } from './hook-wake'

// 437 r6: the process tables the verdict reads. `shared` = the shared snapshot (what any caller sees within 1 s);
// `fresh` = a read started after the call. The pane's terminal is the fake pty (pid 4242), a shell; its Claude is 6000.
// r7: `starts` gives a pid its process start time (ms), as readProcessTable derives it from `ps` elapsed time.
const tables = vi.hoisted(() => ({ nomination: undefined as string | undefined, failLive: false, shared: '', fresh: '', reads: [] as string[], starts: new Map<number, number>(), liveStarts: new Map<number, number>() }))
vi.mock('./pane-claude-process', async (orig) => {
  const real = await orig<typeof import('./pane-claude-process')>()
  return { ...real, readProcessTable: async (opts: { fresh?: boolean; pids?: readonly number[] } = {}) => {
    // r8: `pids` = the owner's identity read (one small `ps -p`, not the table).
    tables.reads.push(opts.pids ? 'pids' : opts.fresh ? 'fresh' : 'shared')
    if(tables.failLive && (opts.pids || opts.fresh))throw new Error('independent simulated ps failure')
    const t = real.parseProcessTable(opts.pids ? tables.fresh : opts.fresh ? (tables.nomination ?? tables.fresh) : tables.shared) // a `ps -p` is a live read
    for (const [pid, startedAt] of (opts.fresh || opts.pids ? tables.liveStarts : tables.starts)) { const row = t.get(pid); if (row) t.set(pid, { ...row, startedAt }) }
    return t
  } }
})
const SHELL_ONLY = '4242 1 /bin/zsh -l\n'
const WITH_CLAUDE = SHELL_ONLY + '6000 4242 claude --resume conv-r1\n'


import {readFileSync} from 'node:fs'
import ts from 'typescript'

describe('Reviewer r9 independent handover privilege probes',()=>{
 const ids:string[]=[];let dir='',transcript=''
 // 437 r15: complete terminal evidence: the pane's terminal (4242) has a start time on every read, as a real ps row does.
 beforeEach(()=>{vi.useFakeTimers();dir=trackTempDir(mkdtempSync(join(tmpdir(),'hw-437-r9-review-')));transcript=join(dir,'review.jsonl');writeFileSync(transcript,'{"type":"system","subtype":"turn_duration"}\n');tables.nomination=undefined;tables.failLive=false;tables.reads.length=0;tables.starts.clear();tables.liveStarts.clear();tables.starts.set(4242,1000000);tables.liveStarts.set(4242,1000000)})
 afterEach(async()=>{ids.splice(0).forEach(id=>ptyManager.kill(id));await vi.advanceTimersByTimeAsync(INBOX.sweepMs);(ptyManager as any).draftInbox.dispose();vi.useRealTimers();rmSync(dir,{recursive:true,force:true})})
 const settle=async()=>{for(let n=0;n<8;n++)await vi.advanceTimersByTimeAsync(0)}
 const OWNER={sessionId:'bound-conversation',claudePid:6000}
 const NESTED=SHELL_ONLY+'7000 4242 claude --resume replacement\n6000 7000 claude --resume bound-conversation\n'
 const queue=(id:string)=>{void ptyManager.queueInput(id,'PRIVATE RELAY',{source:'review'}).delivery.catch(()=>{})}
 async function owner(n=1){
  const p=spawn();ids.push(p.id);tables.shared=tables.fresh=WITH_CLAUDE;tables.starts.set(6000,1000000);tables.liveStarts.set(6000,1000000)
  const cancel=ptyManager.inboxPoll(p.id,{event:'SessionStart',source:'resume',transcriptPath:transcript,...OWNER},()=>{})
  await settle();cancel();ptyManager.noteTurnStart(p.id,{...OWNER})
  for(let i=0;i<n;i++)queue(p.id)
  await settle();expect(ptyManager.getInboxItems(p.id)).toHaveLength(n);tables.reads.length=0;return p
 }

 async function actualToolRoute(paneId:string, caller:HookCaller, atCheck?:()=>void){
  const text=readFileSync('src/main/services/api-server.ts','utf8');const start=text.indexOf("app.post('/api/agent-tool-done'");const end=text.indexOf('  // ── Toast',start)
  expect(start).toBeGreaterThan(0);expect(end).toBeGreaterThan(start)
  const script=ts.transpileModule(text.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
  let handle:any;const noop=()=>{}
  const bindings={app:{post:(_p:string,_auth:unknown,h:unknown)=>{handle=h}},requireAuth:noop,
   hookCaller:(sid:string,pid:number)=>({sessionId:sid,claudePid:pid}),
   ptyManager:{hookIsForeign:(id:string,event:string,c:HookCaller)=>{const result=ptyManager.hookIsForeign(id,event,c);atCheck?.();return result},takeInboxForHook:ptyManager.takeInboxForHook.bind(ptyManager),clearAgentBlockedOnToolUse:noop},
   clearNativePermissionSlot:noop,settleCoordinatorPermission:noop,resolvePaneQuestion:noop,
  }
  new Function(...Object.keys(bindings),script)(...Object.values(bindings))
  const res={json:vi.fn().mockReturnThis(),status:vi.fn().mockReturnThis()}
  await handle({body:{paneId,sessionId:caller.sessionId,claudePid:caller.claudePid}},res)
  expect(res.status).not.toHaveBeenCalled();expect(res.json).toHaveBeenCalledTimes(1)
  return res.json.mock.calls[0][0] as {additionalContext?:string}
 }


 it.each(['nested','start','missing','error'])('first binding refuses stale nomination: %s',async(change)=>{
  const p=spawn();ids.push(p.id);tables.shared=WITH_CLAUDE;tables.fresh=change==='nested'?NESTED:change==='missing'?SHELL_ONLY:WITH_CLAUDE;
  tables.starts.set(6000,1000000);tables.liveStarts.set(6000,change==='start'?1090000:1000000);tables.failLive=change==='error';
  const replies:WakeReply[]=[];ptyManager.inboxPoll(p.id,{event:'SessionStart',source:'resume',transcriptPath:transcript,...OWNER},r=>replies.push(r));await settle();
  expect.soft((ptyManager as any).hookWake.session(p.id),'failed nomination cannot bind a session').toBeUndefined();expect.soft(replies,'no first grant from stale nomination').toEqual([{release:false}]);expect((ptyManager as any).hookOwnPids.get(p.id)?.has(6000)??false).toBe(false);
 });
 it('an intermediate shell exec into Claude is refused even with unchanged pid and start time',async()=>{
  const p=spawn();ids.push(p.id);
  tables.shared=SHELL_ONLY+'5000 4242 /bin/zsh -l\n6000 5000 claude --resume child\n';
  tables.fresh=SHELL_ONLY+'5000 4242 claude --resume parent\n6000 5000 claude --resume child\n';
  for(const pid of [4242,5000,6000]){tables.starts.set(pid,1000000);tables.liveStarts.set(pid,1000000)}
  const replies:WakeReply[]=[];ptyManager.inboxPoll(p.id,{event:'SessionStart',source:'resume',transcriptPath:transcript,...OWNER},r=>replies.push(r));await settle();
  expect.soft(replies,'live parent Claude makes this a nested caller').toEqual([{release:false}]);
  expect.soft((ptyManager as any).hookOwnPids.get(p.id)?.has(6000)??false,'must not cache nested live ancestry').toBe(false);
  ptyManager.noteTurnStart(p.id,{...OWNER});queue(p.id);await settle();const out=await actualToolRoute(p.id,{...OWNER});expect.soft(out.additionalContext,'nested exec ancestry must never get the relay').toBeUndefined();expect.soft(ptyManager.getInboxItems(p.id)).toHaveLength(1);
 });
 it('repeated stale arrivals never dequeue after rejection',async()=>{
  const p=await owner();tables.shared=WITH_CLAUDE;tables.fresh=NESTED;tables.liveStarts.set(6000,1090000);
  for(let i=0;i<5;i++){const result=await actualToolRoute(p.id,{...OWNER});expect(result.additionalContext,'no stale relay on arrival '+i).toBeUndefined();expect(ptyManager.getInboxItems(p.id)).toHaveLength(1)}
 });
 it('a failed live read cannot replace a verified session using a new census nominee',async()=>{
 const p=await owner(0);tables.shared=WITH_CLAUDE+'7000 4242 claude --resume unverified\n';tables.failLive=true;
 const replies:WakeReply[]=[];ptyManager.inboxPoll(p.id,{event:'SessionStart',source:'resume',sessionId:'unverified',claudePid:7000,transcriptPath:transcript},r=>replies.push(r));await settle();
 expect.soft((ptyManager as any).hookWake.session(p.id),'failed live read cannot rebind the verified conversation').toBe(OWNER.sessionId);expect.soft(replies).toEqual([{release:false}]);
 });
 it('fresh-table fallback still needs a live grant',async()=>{
 const p=spawn();ids.push(p.id);tables.shared=SHELL_ONLY;tables.nomination=WITH_CLAUDE;tables.fresh=NESTED;
 const replies:WakeReply[]=[];ptyManager.inboxPoll(p.id,{event:'SessionStart',source:'resume',transcriptPath:transcript,...OWNER},r=>replies.push(r));await settle();
 expect(replies).toEqual([{release:false}]);expect(tables.reads).toEqual(['shared','fresh','pids']);expect((ptyManager as any).hookOwnPids.get(p.id)?.has(6000)??false).toBe(false);
 });
})
