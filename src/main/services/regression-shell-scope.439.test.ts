import { describe, it, expect, vi, beforeEach } from 'vitest'
import { existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterAll} from 'vitest'
const reviewDir=mkdtempSync(join(tmpdir(),'hw439-exit-hold-'))
// Hani F.'s r3 shell-scope probe (s1 r3 review #1), adopted for s1 r4 unchanged in its own case. One case added for r4:
// the agent CLI's launch line is what carries the token file, and an MCP server started with exactly that (as the CLI's
// child) is attributed to the pane's project: the positive control for "only the CLI tree has it".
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
import {LAUNCH_SENTINEL} from '../../shared/launch-sentinel'
// r5: the MCP server under test is bundled from source here (scripts/build-mcp.mjs's options), never read from dist/,
// which nothing builds before the tests: a stale bundle there made the positive control fail and her case pass vacuously.
const MCP_BUNDLE=join(reviewDir,'mcp','server.js')
await (await import('esbuild')).build({absWorkingDir:process.cwd(),entryPoints:['mcp-server/server.ts'],outfile:MCP_BUNDLE,bundle:true,platform:'node',target:'node18',format:'esm',sourcemap:false,logLevel:'silent',banner:{js:"import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"}})
const {Client}=await import('@modelcontextprotocol/sdk/client/index.js')
const {StdioClientTransport}=await import('@modelcontextprotocol/sdk/client/stdio.js')
void [setSecretUsingPanes,setRedactionPending,markRedactionReady,readScrollback,flushAll]
it.skipIf(process.platform==='win32').each([false,true])('pre-CLI shell must not authorize MCP (inherits token path=%s)',async(inherit)=>{
 const live=ptyManager.create({cwd:'/',kind:'claude',autoCommand:'claude',deferAutoCommand:true});
 const shellEnv=environments.at(-1)!;
 expect(spawned.at(-1)!.writes.some(s=>s.includes('claude')),'no agent CLI has been launched yet').toBe(false);
 let observedProject: string|null|undefined;
 const server=createServer((req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/api/features'){res.end('{}');return;}
  const caller=secretsCallerOf(n=>{const h=req.headers[n];return typeof h==='string'?h:undefined},{leafForSession:s=>s===live?{tabId:'tab',paneId:'pane'}:null,projectForTab:()=> 'approved-project'});
  observedProject=caller.projectId;res.end(JSON.stringify({projectId:caller.projectId,secrets:[],requests:[]}));
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 writeFileSync(join(reviewDir,'api-key'),'synthetic-api-key');
 const client=new Client({name:'reviewer-shell-scope',version:'1'});
 // Ordinary MCP startup inherits the shell routing variables. No token value is read by this test.
 const transport=new StdioClientTransport({command:process.execPath,args:[MCP_BUNDLE],cwd:reviewDir,env:{HOME:reviewDir,PATH:'/usr/bin:/bin',HORMESIS_API_PORT:String((server.address() as {port:number}).port),HORMESIS_API_KEY_PATH:join(reviewDir,'api-key'),HORMESIS_PANE_ID:live,...(inherit && shellEnv.HORMESIS_PANE_TOKEN_FILE?{HORMESIS_PANE_TOKEN_FILE:shellEnv.HORMESIS_PANE_TOKEN_FILE}:{})},stderr:'pipe'});
 try{
  await client.connect(transport);await client.callTool({name:'workspace.secrets.list',arguments:{}});
  expect(observedProject,'the official MCP gets project authority from the pre-CLI shell environment').toBeNull();
 }finally{
  await client.close();await new Promise<void>(r=>server.close(()=>r()));ptyManager.kill(live);spawned.at(-1)!.finishExit();
 }
});
it.skipIf(process.platform==='win32')('added for r4: the agent CLI launch line carries the token file, and its MCP child is the pane',async()=>{
 const live=ptyManager.create({cwd:'/',kind:'claude',autoCommand:'claude',deferAutoCommand:true});
 const shellEnv=environments.at(-1)!;
 expect(Object.keys(shellEnv).filter(k=>k.startsWith('HORMESIS_PANE_TOKEN')),'the shell env holds no token capability').toEqual([]);
 expect(ptyManager.triggerDeferredAutoCommand(live)).toBe(true);
 const line=(ptyManager.getSession(live) as {launchLine?:string}|undefined)?.launchLine??'';
 const file=line.match(/ HORMESIS_PANE_TOKEN_FILE=(\S+) /)?.[1];
 expect(Boolean(file),'the launch line names the token file').toBe(true);
 // History hygiene: bash's ignorespace drops it by its leading space; the zsh shim's hook (shell-integration.ts
 // _hw_skip_launch) by the sentinel right after it (r5; hana-history.439 runs the real zsh on the real line).
 expect(line.startsWith(`\x15 ${LAUNCH_SENTINEL}`),'typed after a leading space and the launch sentinel').toBe(true);
 let observedProject: string|null|undefined;
 const server=createServer((req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/api/features'){res.end('{}');return;}
  const caller=secretsCallerOf(n=>{const h=req.headers[n];return typeof h==='string'?h:undefined},{leafForSession:s=>s===live?{tabId:'tab',paneId:'pane'}:null,projectForTab:()=> 'approved-project'});
  observedProject=caller.projectId;res.end(JSON.stringify({projectId:caller.projectId,secrets:[],requests:[]}));
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 writeFileSync(join(reviewDir,'api-key'),'synthetic-api-key');
 const client=new Client({name:'r4-cli-scope',version:'1'});
 const transport=new StdioClientTransport({command:process.execPath,args:[MCP_BUNDLE],cwd:reviewDir,env:{HOME:reviewDir,PATH:'/usr/bin:/bin',HORMESIS_API_PORT:String((server.address() as {port:number}).port),HORMESIS_API_KEY_PATH:join(reviewDir,'api-key'),HORMESIS_PANE_ID:live,HORMESIS_PANE_TOKEN_FILE:file!},stderr:'pipe'});
 try{
  await client.connect(transport);await client.callTool({name:'workspace.secrets.list',arguments:{}});
  expect(observedProject).toBe('approved-project');
 }finally{
  await client.close();await new Promise<void>(r=>server.close(()=>r()));ptyManager.kill(live);spawned.at(-1)!.finishExit();
 }
});
