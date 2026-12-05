import { describe, it, expect, vi, beforeEach } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
// Hani F.'s r2 lifecycle probe, adopted for s1 r3, re-adapted for r4 (s1/r3 and s1/r4 PROBES.diff): r4 mints only for agent
// panes and names the token file only on the agent CLI's launch line, so the probe uses a claude pane (launch deferred) and
// reads the session's file (r3: the env named it; r2: the env held the token). Cases added: the spawn env holds no token
// capability; a plain shell gets none; a retired token stays masked for the rest of the process (r4).
// 278 r3: this file's fake Claude draws no screen. The Enter's composer evidence (claude-screen.ts) has its own tests
// (claude-screen.278, pty-manager-reassert.278); here it reads as present, so these tests keep testing their own gate.
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))

// founder.139: archived panes hold no terminal. pty-manager's part is the PTY
// budget guard (refuse a spawn the kernel cannot serve, with a clear error),
// releasing a PTY without an exit broadcast, and waking an archived pane when
// input is queued to its dead session id.

const sent: Array<{ channel: string; payload: unknown }> = []
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: vi.fn(() => [{ webContents: { send: (channel: string, payload: unknown) => sent.push({ channel, payload }) } }]) },
}))
const spawned: FakePty[] = []
const environments: Record<string,string>[]=[]
let spawnError: Error | null = null
vi.mock('node-pty', () => ({
  spawn: vi.fn((_cmd, _args, opts) => {
    environments.push(opts.env)
    if (spawnError) throw spawnError
    const p = new FakePty()
    spawned.push(p)
    return p
  }),
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve('') }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => false),
}))

class FakePty {
  static nextPid = 1000
  pid = FakePty.nextPid++
  killed = false
  writes: string[] = []
  private exitCb: ((e: { exitCode: number }) => void) | null = null
  onData() {}
  onExit(cb: (e: { exitCode: number }) => void) { this.exitCb = cb }
  finishExit() { this.exitCb?.({exitCode:0}) }
  write(d: string) { this.writes.push(d) }
  resize() {}
  kill() {
    this.killed = true
    // node-pty delivers exit asynchronously from its waitpid thread.
    /* delayed OS exit: delivered explicitly by finishExit below */
  }
}

import { ptyManager } from './pty-manager'
import { IPC } from '../../shared/ipc-channels'
import { OutOfTerminalsError } from './pty-budget'
import { HOOK_REASON } from './draft-inbox'

const liveIds = (): string[] => ptyManager.listSessions().map((s) => s.id)

beforeEach(async () => {
  for (const id of liveIds()) ptyManager.kill(id)
  // Let the killed PTYs' exits deliver before the next test starts listening.
  await new Promise((r) => setTimeout(r, 0))
  sent.length = 0
  spawned.length = 0
  spawnError = null
  ptyManager.setPtyMaxForTest(null)
  ptyManager.setPtyPressureListener(null)
  ptyManager.setArchivedWaker(null)
  ptyManager.setPtyHoldingSummary(null)
  ptyManager.setPtmxCounterForTest(() => 0)
})


import {sessionForPaneToken,resetPaneTokensForTest} from './pane-token'
void [describe,IPC,OutOfTerminalsError,HOOK_REASON] // her harness's shared imports (TS6133)
import {secretsCallerOf} from './secrets/caller'
import {redactSecrets,resetRedactorForTest} from './secrets/redactor'
// r4: only agent panes hold a token, and no PTY env names it; read from the file the session hands to its agent CLI.
const fileOf=(id:string)=>(ptyManager.getSession(id) as {paneTokenFile?:string}|undefined)?.paneTokenFile
const tokenOf=(env:Record<string,string>,id?:string)=>env.HORMESIS_PANE_TOKEN??readFileSync(env.HORMESIS_PANE_TOKEN_FILE??fileOf(id!)!,'utf8')
const agent=()=>ptyManager.create({cwd:'/',kind:'claude',autoCommand:'claude',deferAutoCommand:true})
it('logical PTY release retires its token before the asynchronous exit arrives',()=>{
 const live=agent();const token=tokenOf(environments.at(-1)!,live);
 expect(sessionForPaneToken(token)).toBe(live);
 ptyManager.release(live);
 expect(ptyManager.getSession(live)).toBeUndefined();
 const who=secretsCallerOf(n=>n==='x-hormesis-pane-token'?token:undefined,{leafForSession:s=>s===live?{tabId:'archived-tab',paneId:'retained-pane'}:null,projectForTab:()=> 'approved-project'});
 expect.soft(who.projectId,'archived leaf must not keep authority after its terminal release').toBeNull();
 spawned.at(-1)!.finishExit();expect(sessionForPaneToken(token)).toBeNull();
});
it('added for r3/r4: the real spawn env carries no token capability (value or file); the file exists and goes with the logical kill',()=>{
 const live=agent();const env=environments.at(-1)!;
 const file=fileOf(live)!;const token=readFileSync(file,'utf8');
 expect(sessionForPaneToken(token)).toBe(live);
 expect(Object.entries(env).filter(([k,v])=>k.startsWith('HORMESIS_PANE_TOKEN')||(typeof v==='string'&&(v.includes(token)||v.includes(file)))).map(([k])=>k),'variables carrying a token capability').toEqual([]);
 expect(existsSync(file)).toBe(true);
 ptyManager.kill(live);
 expect(existsSync(file),'the file goes with the logical kill').toBe(false);
 spawned.at(-1)!.finishExit();
});
it('added for r4: a plain shell pane gets no token at all; an inherited token file never reaches a pane',()=>{
 const before=process.env.HORMESIS_PANE_TOKEN_FILE;process.env.HORMESIS_PANE_TOKEN_FILE='/tmp/inherited-from-a-parent-pane'
 try{
  const live=ptyManager.create({cwd:'/',kind:'shell'});const env=environments.at(-1)!;
  expect(fileOf(live)).toBeUndefined();
  expect(Object.keys(env).filter(k=>k.startsWith('HORMESIS_PANE_TOKEN'))).toEqual([]);
  ptyManager.kill(live);spawned.at(-1)!.finishExit();
 }finally{if(before===undefined)delete process.env.HORMESIS_PANE_TOKEN_FILE;else process.env.HORMESIS_PANE_TOKEN_FILE=before}
});
it('added for r3/r4: a released token stays masked through its exit and after it, for the rest of the process',()=>{
 resetRedactorForTest();resetPaneTokensForTest();
 const live=agent();const token=tokenOf(environments.at(-1)!,live);
 expect(redactSecrets(`t=${token}`)).toBe('t=[secret:HORMESIS_PANE_TOKEN]');
 ptyManager.release(live);
 expect(sessionForPaneToken(token)).toBeNull();
 expect(redactSecrets(`t=${token}`),'released, exit still on its way: still masked').toBe('t=[secret:HORMESIS_PANE_TOKEN]');
 spawned.at(-1)!.finishExit();
 expect(redactSecrets(`t=${token}`),'exited: still masked (r4: until quit)').toBe('t=[secret:HORMESIS_PANE_TOKEN]');
});
