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
const tables = vi.hoisted(() => ({ failLive: false, shared: '', fresh: '', reads: [] as string[], starts: new Map<number, number>(), liveStarts: new Map<number, number>() }))
vi.mock('./pane-claude-process', async (orig) => {
  const real = await orig<typeof import('./pane-claude-process')>()
  return { ...real, readProcessTable: async (opts: { fresh?: boolean; pids?: readonly number[] } = {}) => {
    // r8: `pids` = the owner's identity read (one small `ps -p`, not the table).
    tables.reads.push(opts.pids ? 'pids' : opts.fresh ? 'fresh' : 'shared')
    if(tables.failLive && (opts.pids || opts.fresh))throw new Error('independent simulated ps failure')
    const t = real.parseProcessTable(opts.fresh || opts.pids ? tables.fresh : tables.shared) // a `ps -p` is a live read
    for (const [pid, startedAt] of (opts.fresh || opts.pids ? tables.liveStarts : tables.starts)) { const row = t.get(pid); if (row) t.set(pid, { ...row, startedAt }) }
    for (const row of t.values()) if (row.startedAt === undefined) t.set(row.pid, { ...row, startedAt: 1_000_000 }) // r14: a ps row always has a start time
    return t
  } }
})
const SHELL_ONLY = '4242 1 /bin/zsh -l\n'
const WITH_CLAUDE = SHELL_ONLY + '6000 4242 claude --resume conv-r1\n'


import {readFileSync} from 'node:fs'
import ts from 'typescript'

describe('Reviewer r9 independent handover privilege probes',()=>{
 const ids:string[]=[];let dir='',transcript=''
 beforeEach(()=>{vi.useFakeTimers();dir=trackTempDir(mkdtempSync(join(tmpdir(),'hw-437-r9-review-')));transcript=join(dir,'review.jsonl');writeFileSync(transcript,'{"type":"system","subtype":"turn_duration"}\n');tables.failLive=false;tables.reads.length=0;tables.starts.clear();tables.liveStarts.clear()})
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
 const exitMark=(p:Awaited<ReturnType<typeof owner>>)=>(p.pty.onData.mock.calls[0][0] as (s:string)=>void)('\x1b]133;D;0\x07')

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

 it('accepted bound-session filing does not grant inbox handover through the actual tool route',async()=>{
  const p=await owner();tables.shared=tables.fresh=NESTED;tables.starts.set(6000,1090000);tables.liveStarts.set(6000,1090000)
  const out=await actualToolRoute(p.id,{...OWNER})
  expect.soft(tables.reads).toEqual(['pids'])
  expect.soft(out.additionalContext,'state filing must not give a nested Claude the relay in the HTTP reply').toBeUndefined()
  expect.soft(ptyManager.getInboxItems(p.id),'the relay must remain for the real owner').toHaveLength(1)
 })
 it('a failed live identity cannot be overruled by a stale shared owner row',async()=>{
  const p=await owner(0)
  tables.shared=WITH_CLAUDE // cached census taken before replacement
  tables.fresh=NESTED;tables.liveStarts.set(6000,1090000)
  const replies:WakeReply[]=[]
  ptyManager.inboxPoll(p.id,{event:'SessionStart',source:'resume',sessionId:'different-nested-conversation',claudePid:6000,transcriptPath:transcript},r=>replies.push(r))
  await settle()
  expect.soft(replies,'the current pid-specific ancestry is nested even though the cached census still says own').toEqual([{release:false}])
  expect.soft((ptyManager as any).hookOwnPids.get(p.id)?.has(6000)??false,'stale shared evidence must not regrant ownership').toBe(false)
 })
 it('a settled arrival loses handover privilege if the lifecycle changes before take',async()=>{
  const p=await owner();const caller={...OWNER}
  expect(await ptyManager.hookIsForeign(p.id,'Stop',caller)).toBe(false)
  // /api/toast may await its lead ledger after the check and before takeInboxForHook.
  exitMark(p)
  const out=ptyManager.takeInboxForHook(p.id,'Stop',{caller})
  expect.soft(out,'a proof from the preceding lifecycle cannot authorize handover').toBeNull()
  expect.soft(ptyManager.getInboxItems(p.id)).toHaveLength(1)
 })

 it('actual tool route cannot hand over a message arriving after its empty-inbox check',async()=>{
  const p=await owner(0);tables.shared=tables.fresh=NESTED;tables.starts.set(6000,1090000);tables.liveStarts.set(6000,1090000)
  const out=await actualToolRoute(p.id,{...OWNER},()=>{
   expect(tables.reads).toEqual([])
   queueMicrotask(()=>queue(p.id)) // runs before the route's await continuation
  })
  expect.soft(out.additionalContext,'the empty no-read observation cannot authorize a subsequent nonempty take').toBeUndefined()
  expect.soft(ptyManager.getInboxItems(p.id)).toHaveLength(1)
 })
 it('the verified live owner receives a waiting message with exactly one pid-specific read',async()=>{
  const p=await owner();const caller={...OWNER}
  expect(await ptyManager.hookIsForeign(p.id,'PostToolUse',caller)).toBe(false)
  expect(ptyManager.takeInboxForHook(p.id,'PostToolUse',{caller})?.additionalContext).toContain('PRIVATE RELAY')
  expect(tables.reads).toEqual(['pids'])
 })
 it('an empty tool hook reads nothing and hands nothing over',async()=>{
  const p=await owner(0);const caller={...OWNER}
  expect(await ptyManager.hookIsForeign(p.id,'PostToolUse',caller)).toBe(false)
  expect(ptyManager.takeInboxForHook(p.id,'PostToolUse',{caller})).toBeNull();expect(tables.reads).toEqual([])
 })
 it('a second arrival cannot regain a rejected identity from the same stale census',async()=>{
  const p=await owner();tables.shared=WITH_CLAUDE;tables.fresh=NESTED;tables.liveStarts.set(6000,1090000)
  const first=await actualToolRoute(p.id,{...OWNER})
  expect(first.additionalContext).toBeUndefined();expect(tables.reads).toEqual(['pids'])
  const second=await actualToolRoute(p.id,{...OWNER})
  expect(tables.reads).toEqual(['pids','shared','pids'])
  expect.soft(second.additionalContext,'a second hook must not revive the disproved cached identity').toBeUndefined()
  expect.soft(ptyManager.getInboxItems(p.id),'relay remains for the live top-level Claude').toHaveLength(1)
 })
 it.each(['exit','rebind','valid'] as const)('forceWake checks the registered proof at release: %s',async(change)=>{
  const p=await owner(0);const replies:WakeReply[]=[]
  ptyManager.inboxPoll(p.id,{event:'SessionStart',source:'resume',transcriptPath:transcript,...OWNER},r=>replies.push(r));await settle()
  expect(replies).toEqual([])
  if(change==='exit')exitMark(p)
  if(change==='rebind'){
   tables.shared=tables.fresh=SHELL_ONLY+'7000 4242 claude --resume replacement\n'
   await ptyManager.hookIsForeign(p.id,'SessionStart',{sessionId:'replacement',claudePid:7000});await settle()
  }
  queue(p.id)
  const released=(ptyManager as any).hookWake.forceWake(p.id)
  expect(released).toBe(change==='valid')
  // 437 r16: with a message waiting, a valid release follows one live read of the caller's chain (not the same tick).
  if(change==='valid'){await settle();expect(replies[0]?.release).toBe(true);expect(replies[0]?.context).toContain('PRIVATE RELAY')}
  else{expect(replies).toEqual([{release:false}]);expect(ptyManager.getInboxItems(p.id)).toHaveLength(1)}
  expect(p.writes().join('')).not.toContain('PRIVATE RELAY')
 })
 it('documents the accepted no-PID session wake exception',async()=>{
  const p=await owner(0);const replies:WakeReply[]=[]
  ptyManager.inboxPoll(p.id,{event:'Notification',sessionId:OWNER.sessionId,transcriptPath:transcript},r=>replies.push(r));await settle()
  exitMark(p);queue(p.id)
  expect((ptyManager as any).hookWake.forceWake(p.id)).toBe(true)
  expect(replies[0]?.context).toContain('PRIVATE RELAY');expect(tables.reads).toEqual([])
 })
 it('a live read error refuses handover and a later real owner check can recover',async()=>{
  const p=await owner();tables.failLive=true
  const refused=await actualToolRoute(p.id,{...OWNER})
  expect(refused.additionalContext).toBeUndefined();expect(ptyManager.getInboxItems(p.id)).toHaveLength(1)
  expect(tables.reads).toEqual(['pids'])
  tables.failLive=false
  const recovered=await actualToolRoute(p.id,{...OWNER})
  expect(recovered.additionalContext).toContain('PRIVATE RELAY');expect(tables.reads).toEqual(['pids','pids'])
 })
})
