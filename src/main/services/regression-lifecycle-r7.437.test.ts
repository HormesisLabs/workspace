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
import { type WakeReply } from './hook-wake'

// 437 r6: the process tables the verdict reads. `shared` = the shared snapshot (what any caller sees within 1 s);
// `fresh` = a read started after the call. The pane's terminal is the fake pty (pid 4242), a shell; its Claude is 6000.
// r7: `starts` gives a pid its process start time (ms), as readProcessTable derives it from `ps` elapsed time.
const tables = vi.hoisted(() => ({ shared: '', fresh: '', reads: [] as string[], starts: new Map<number, number>(), wait: undefined as Promise<void> | undefined }))
vi.mock('./pane-claude-process', async (orig) => {
  const real = await orig<typeof import('./pane-claude-process')>()
  return { ...real, readProcessTable: async (opts: { fresh?: boolean } = {}) => {
    tables.reads.push(opts.fresh ? 'fresh' : 'shared')
    const t = real.parseProcessTable(opts.fresh ? tables.fresh : tables.shared)
    for (const [pid, startedAt] of tables.starts) { const row = t.get(pid); if (row) t.set(pid, { ...row, startedAt }) }
    if(tables.wait) await tables.wait
    return t
  } }
})
const SHELL_ONLY = '4242 1 /bin/zsh -l\n'
const WITH_CLAUDE = SHELL_ONLY + '6000 4242 claude --resume conv-r1\n'


import {readFileSync} from 'node:fs'
import ts from 'typescript'

describe('Reviewer r7 independent lifecycle and decision probes',()=>{
 const ids:string[]=[];let dir='',transcript=''
 // 437 r15: complete terminal evidence: the pane's terminal (4242) has a start time on every read, as a real ps row does.
 beforeEach(()=>{vi.useFakeTimers();dir=trackTempDir(mkdtempSync(join(tmpdir(),'hw-437-r7-review-')));transcript=join(dir,'review.jsonl');writeFileSync(transcript,'{"type":"system","subtype":"turn_duration"}\n');tables.reads.length=0;tables.starts.clear();tables.wait=undefined;tables.starts.set(4242,1000000)})
 afterEach(async()=>{ids.splice(0).forEach(id=>ptyManager.kill(id));await vi.advanceTimersByTimeAsync(INBOX.sweepMs);(ptyManager as any).draftInbox.dispose();vi.useRealTimers();rmSync(dir,{recursive:true,force:true})})
 const make=()=>{const p=spawn();ids.push(p.id);return p}
 const settle=async()=>{for(let n=0;n<8;n++)await vi.advanceTimersByTimeAsync(0)}
 function poll(id:string,sid:string,pid:number,source='startup'){const replies:WakeReply[]=[];ptyManager.inboxPoll(id,{event:'SessionStart',source,sessionId:sid,claudePid:pid,transcriptPath:transcript},r=>replies.push(r));return replies}
 const exitMark=(p:ReturnType<typeof make>)=>(p.pty.onData.mock.calls[0][0] as (s:string)=>void)('\x1b]133;D;0\x07')
 it.each(['exit-mark','later-census','no-observation'])('reused nested resume is refused after %s',async(reason)=>{
  const p=make();tables.shared=tables.fresh=WITH_CLAUDE;tables.starts.set(6000,1000000)
  poll(p.id,'original',6000);await settle()
  if(reason==='exit-mark')exitMark(p)
  tables.shared=tables.fresh=SHELL_ONLY+'7000 4242 claude --resume replacement\n6000 7000 claude --resume nested-conversation\n6200 7000 claude -p census-trigger\n'
  tables.starts.set(6000,1090000)
  if(reason==='later-census'){poll(p.id,'census-trigger',6200);await settle()}
  const reused=poll(p.id,'nested-conversation',6000,'resume');await settle()
  expect.soft(reused,'a nested --resume must not bind via the old sameProcess shortcut').toEqual([{release:false}])
  expect.soft(ptyManager.hookIsForeign(p.id,'Stop',{sessionId:'nested-conversation',claudePid:6000}),'nested Stop must remain foreign').toBe(true)
 })
 it('an in-flight pre-exit verdict cannot repopulate ownership after an exit mark',async()=>{
  const p=make();tables.shared=tables.fresh=WITH_CLAUDE;tables.starts.set(6000,1000000)
  let resolve!:()=>void;tables.wait=new Promise<void>(r=>{resolve=r})
  const old=poll(p.id,'original',6000);await settle()
  expect(tables.reads).toEqual(['shared'])
  exitMark(p);tables.wait=undefined;resolve();await settle()
  expect.soft((ptyManager as any).hookOwnPids.get(p.id)?.has(6000)??false,'the exit invalidates decisions already in flight').toBe(false)
  expect.soft(old,'the exited process must not register a wake poll from stale evidence').toEqual([{release:false}])
 })

 it('the real Stop API route makes only one decision across its awaited ledger read',async()=>{
  const p=make();tables.shared=tables.fresh=SHELL_ONLY
  const text=readFileSync('src/main/services/api-server.ts','utf8')
  const start=text.indexOf("app.post('/api/toast'");const end=text.indexOf('  // ── Projects',start)
  expect(start).toBeGreaterThan(0);expect(end).toBeGreaterThan(start)
  const script=ts.transpileModule(text.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
  let handle:any
  const ledger=vi.fn(async()=>{await settle();return []})
  const noop=()=>{}
  const bindings={
   app:{post:(_path:string,_auth:unknown,h:unknown)=>{handle=h}},requireAuth:noop,
   ptyManager:{hookIsForeign:ptyManager.hookIsForeign.bind(ptyManager),takeInboxForHook:ptyManager.takeInboxForHook.bind(ptyManager),humanKeyAt:()=>undefined,setAgentHookState:noop,getSession:ptyManager.getSession.bind(ptyManager)},
   hookCaller:(sid:string,pid:number)=>({sessionId:sid,claudePid:pid}),
   leadNamesOfSession:()=>['Lead'],ownerSpokeLast:()=>false,interactions:()=>({list:ledger}),callerSession:()=>p.id,
   finalMessageAsksQuestion:()=>false,isQuestionNotification:()=>false,isBlockingNotification:()=>false,
   notificationContext:()=>({}),graphStatus:()=>[],graphAgentStopped:noop,
   clearNativePermissionSlot:noop,settleCoordinatorPermission:noop,resolvePaneQuestion:noop,
   tabStore:{findLeafBySession:()=>({tabId:'test-tab'}),getTabDomainId:()=>undefined},resolveAgentPane:()=>({tabId:'test-tab'}),
   pushAttributedAgentToast:async()=>{},
  }
  new Function(...Object.keys(bindings),script)(...Object.values(bindings))
  const res={json:vi.fn().mockReturnThis(),status:vi.fn().mockReturnThis()}
  await handle({body:{title:'Claude finished',kind:'stop',paneId:p.id,agent:'claude',lastMessage:'DONE',claudeSessionId:'first-stop',claudePid:6000},header:()=>undefined},res)
  await settle()
  expect(res.status,'route must not hide a missing fixture dependency as HTTP 500').not.toHaveBeenCalled()
  expect(res.json).toHaveBeenCalledWith({ok:true});expect(ledger).toHaveBeenCalledTimes(1)
  expect(tables.reads,'one real arriving Stop must not launch a second decision after its ledger await').toEqual(['shared','fresh'])
 })
 it('a negative poll still pays exactly one decision and a subsequent poll rechecks',async()=>{
  const p=make();tables.shared=tables.fresh=SHELL_ONLY
  expect(poll(p.id,'missing',6000)).toEqual([]);await settle();expect(tables.reads).toEqual(['shared','fresh'])
  poll(p.id,'missing',6000);await settle();expect(tables.reads).toEqual(['shared','fresh','shared','fresh'])
 })
})
