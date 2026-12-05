import { describe, it, expect, vi, beforeEach } from 'vitest'
import { existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterAll} from 'vitest'
const reviewDir=mkdtempSync(join(tmpdir(),'hw439-exit-hold-'))
// Hani F.'s r4 history probe (s1 r4 review, P2), adopted for s1 r5 with its case unchanged: the real generated launch line,
// default account and an account path with a space, through a real zsh with the shim's own history hook. Changed on adoption:
// it skips where there is no /bin/zsh (Windows), and three header comments copied from another probe were dropped.
// 278 r3: this file's fake Claude draws no screen. The Enter's composer evidence (claude-screen.ts) has its own tests
// (claude-screen.278, pty-manager-reassert.278); here it reads as present, so these tests keep testing their own gate.
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))

// founder.139: archived panes hold no terminal. pty-manager's part is the PTY
// budget guard (refuse a spawn the kernel cannot serve, with a clear error),
// releasing a PTY without an exit broadcast, and waking an archived pane when
// input is queued to its dead session id.

const sent: Array<{ channel: string; payload: unknown }> = []
vi.mock('electron', () => ({
  app:{getPath:()=>reviewDir},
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
  private dataCb: ((s:string)=>void)|null=null
  onData(cb:(s:string)=>void) {this.dataCb=cb}
  emit(s:string) {this.dataCb?.(s)}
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

const { ptyManager }=await import('./pty-manager')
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
// r4 adaptation: the token is no longer in the PTY env at all; it is read from the file the session hands to its agent CLI
// (r3: the env named the file; r2: the env held the token). Falls back to the env so the probe also runs on r3 (RED).
const tokenOf=(env:Record<string,string>,id?:string)=>env.HORMESIS_PANE_TOKEN??readFileSync(env.HORMESIS_PANE_TOKEN_FILE??(ptyManager.getSession(id!) as {paneTokenFile?:string}|undefined)!.paneTokenFile!,'utf8')

void [secretsCallerOf,redactSecrets,existsSync,sessionForPaneToken,tokenOf] // shared harness names (TS6133)
const {setSecretUsingPanes,setRedactionPending,markRedactionReady}=await import('./secrets/redactor')
const {readScrollback,flushAll,dropScrollback}=await import('./scrollback-journal')
afterAll(()=>{dropScrollback('used-pane');resetPaneTokensForTest();resetRedactorForTest();rmSync(reviewDir,{recursive:true,force:true})})

import {createServer} from 'node:http'
import {writeFileSync} from 'node:fs'
const {Client}=await import('@modelcontextprotocol/sdk/client/index.js')
const {StdioClientTransport}=await import('@modelcontextprotocol/sdk/client/stdio.js')
void [setSecretUsingPanes,setRedactionPending,markRedactionReady,readScrollback,flushAll,createServer,writeFileSync,Client,StdioClientTransport]

import {spawnSync} from 'node:child_process'
import {accountSpawnSettings} from './accounts/profiles'
// r5: the Windows skip sits on the enclosing describe (windows-test-exec.guard reads skips there, not on it.skipIf().each()).
describe.skipIf(process.platform==='win32'||!existsSync('/bin/zsh'))('real zsh history (439 s1 r5)',()=>{
it.each([false,true])('real zsh history excludes the generated launch (space in account path=%s)', (spaced)=>{
 const live=ptyManager.create({cwd:reviewDir,kind:'claude',autoCommand:'claude',deferAutoCommand:true});
 const session=ptyManager.getSession(live)!;
 const dir=join(reviewDir,spaced?'account with space':'account');
 session.accountCommandPrefix=accountSpawnSettings({id:'synthetic',label:'synthetic',provider:'claude',configDir:dir,createdAt:0},'darwin').commandPrefix;
 ptyManager.triggerDeferredAutoCommand(live);
 const line=session.launchLine!.replace(/^\x15/,'').replace(/\r$/,'');
 const source=readFileSync(join(process.cwd(),'src/main/services/shell-integration.ts'),'utf8');
 const hook=source.split('\n').find(s=>s.startsWith('_hw_skip_launch()'))!;
 const history=join(reviewDir,spaced?'spaced-history':'plain-history');
 const input=[`HISTFILE='${history}'; HISTSIZE=100; SAVEHIST=100; unsetopt HIST_IGNORE_SPACE`,hook,'zshaddhistory_functions+=(_hw_skip_launch)','claude() { :; }',line,'fc -W $HISTFILE','exit',''].join('\n');
 // detached: a new session with no controlling terminal. Run from a terminal (a Workspace shell pane), an interactive zsh
 // otherwise opens /dev/tty, ignores the piped input and waits on the keyboard; spawnSync's default SIGTERM is ignored by
 // an interactive zsh, so the vitest worker blocked for good (release330 attempt 1, 5 Nov 2026: 80 min). SIGKILL makes the
 // 10 s timeout final either way. (Node's spawnSync honours `detached`; @types/node leaves it out of SpawnSyncOptions.)
 const noTty={detached:true};
 const child=spawnSync('/bin/zsh',['-d','-f','-i'],{cwd:reviewDir,env:{HOME:reviewDir,ZDOTDIR:reviewDir,PATH:'/usr/bin:/bin',TERM:'dumb'},input,encoding:'utf8',timeout:10000,killSignal:'SIGKILL',...noTty});
 try {
  expect(child.status,'isolated shell exits successfully').toBe(0);
  expect(readFileSync(history,'utf8').includes('HORMESIS_PANE_TOKEN_FILE='),'credential path persisted in actual zsh history').toBe(false);
 } finally {ptyManager.kill(live);spawned.at(-1)!.finishExit();}
});
});
