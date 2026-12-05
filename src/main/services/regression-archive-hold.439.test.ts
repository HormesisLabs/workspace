import { describe, it, expect, vi, beforeEach } from 'vitest'
import { existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterAll} from 'vitest'
const reviewDir=mkdtempSync(join(tmpdir(),'hw439-exit-hold-'))
// Hani F.'s r3 archive-hold probe (s1 r3 review #2), adopted for s1 r4. Adaptations (s1/r4/PROBES.diff): as the exit-hold
// probe, an agent (claude) pane with its launch deferred, and the token read from the session's file. Assertions unchanged.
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

void [secretsCallerOf,redactSecrets,existsSync]
const {setSecretUsingPanes,setRedactionPending,markRedactionReady}=await import('./secrets/redactor')
const {readScrollback,flushAll,dropScrollback}=await import('./scrollback-journal')
afterAll(()=>{dropScrollback('used-pane');resetPaneTokensForTest();resetRedactorForTest();rmSync(reviewDir,{recursive:true,force:true})})
it.each([false,true])('PTY archive release keeps token out of its retained journal (boot hold=%s)',async(held)=>{
 markRedactionReady();setSecretUsingPanes(['used-pane']);if(held)setRedactionPending(new Promise(()=>{}))
 const live=ptyManager.create({cwd:'/',kind:'claude',autoCommand:'claude',deferAutoCommand:true,journalKey:'used-pane'});
 const token=tokenOf(environments.at(-1)!,live);
 spawned.at(-1)!.emit(`diagnostic token=${token}\r\n`);
 ptyManager.release(live);
 spawned.at(-1)!.finishExit();
 expect(sent.some(x=>x.channel===IPC.TERMINAL_EXIT),'archive release must retain its pane and journal').toBe(false);
 expect(sessionForPaneToken(token)).toBeNull();expect(ptyManager.getSession(live)).toBeUndefined();
 markRedactionReady();await flushAll();
 expect.soft((await readScrollback('used-pane')).includes(token),'archive exit exposes token in boot-held replay').toBe(false);
 expect(readFileSync(join(reviewDir,'scrollback','used-pane.log'),'utf8').includes(token),'archive exit exposes token in boot-held disk journal').toBe(false);
});
