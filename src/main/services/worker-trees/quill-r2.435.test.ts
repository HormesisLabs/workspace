import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, existsSync } from 'fs'
import { join, resolve } from 'path'
import { tmpdir } from 'os'
import ts from 'typescript'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { workerTree, type WorkerTreeInput } from './host'
import { diskPressureAt, PRESSURE_PAUSE_BYTES } from './disk'
import { ScratchGcService } from '../scratch-gc/service'
import { createFirstBriefLedger, loadHandbook, handbookDir } from '../agent-handbook'
const root=realpathSync(mkdtempSync(join(tmpdir(),'hw-435-quill-probes-')))
afterAll(()=>rmSync(root,{recursive:true,force:true}))
afterEach(()=>vi.unstubAllEnvs())
let serial=0
const git=(cwd:string,...args:string[])=>{
 const env=hermeticEnv(process.env,{GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'})
 for(const k of Object.keys(env)) if(['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR'].includes(k)) delete env[k]
 return execFileSync('git',['-c','user.name=Reviewer','-c','user.email=review@example.invalid',...args],{cwd,env,encoding:'utf8'}).trim()
}
function repo(){const p=join(root,'repo'+serial++);mkdirSync(p);git(p,'init','-q','-b','main');writeFileSync(join(p,'tracked'),'committed\n');git(p,'add','.');git(p,'commit','-qm','initial');return p}
function input(cwd:string,extra:Partial<WorkerTreeInput>={}):WorkerTreeInput{return {cwd,base:join(root,'app'+serial++),projectId:'p',label:'Quill Z.',unique:'abc123',kind:'codex',lead:false,sideRole:false,resume:false,spawnedByAgent:true,isolate:true,pressure:()=> 'ok',...extra}}
function wrapper(disk: (destination:string,deps:any)=>Promise<any>,svc:any,base:string) {
 const source=readFileSync(resolve('src/main/services/api-server.ts'),'utf8'); const start=source.indexOf('async function workerTreeFor('); const end=source.indexOf('\nfunction resolveAgentPane',start)
 const js=ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
 return new Function('workerTree','SIDE_ROLE','randomUUID','electronApp','diskPressureAt','scratchGc','diskPressure','logger',js+'\nreturn workerTreeFor;')(workerTree,/reviewer/i,()=> 'abcdef123',{getPath:()=>base},disk,()=>svc,()=> 'ok',{info(){},warn(){}})
}
it('fresh pause result is awaited before directory creation or git add',async()=>{
 const r=repo(),i=input(r);let release!:(s:'pause')=>void;let observed!:string
 const pressure=vi.fn((d:string)=>{observed=d;return new Promise<'pause'>(resolve=>release=resolve)})
 const pending=workerTree({...i,pressure})
 for(let n=0;n<100&&!release;n++)await new Promise(resolve=>setTimeout(resolve,5))
 expect(pressure).toHaveBeenCalledOnce();expect(observed).toBe(join(i.base,'worker-trees','p'))
 expect(existsSync(i.base)).toBe(false);expect(git(r,'branch','--list','hw/*')).toBe('')
 release('pause');const result=await pending;expect(result.isolation).toMatchObject({mode:'shared',reason:'disk-low'});expect(existsSync(i.base)).toBe(false)
})
it('tree-volume GC pressure initiates a cleanup pass even when temp volume is healthy',async()=>{
 const r=repo(),base=join(root,'volume'+serial++),GB=1024**3
 // The destination and temp volume may differ. Exercise the real pressureTick, not a spy standing in for cleanup.
 const svc=new ScratchGcService({disk:async()=>({freeBytes:50*GB,totalBytes:100*GB}),now:()=>Date.now(),log:{warn(){}}} as any)
 const pass=vi.spyOn(svc,'pass').mockResolvedValue({pressure:'ok'} as any)
 const fn=wrapper((d,deps)=>diskPressureAt(d,{...deps,freeBytes:async()=>15*GB}),svc,base)
 const result=await fn({cwd:r,projectId:'p',kind:'codex',isolate:true,lead:false,spawnedByAgent:true,label:'Quill'})
 await new Promise(resolve=>setTimeout(resolve,0))
 expect(result.isolation?.mode).toBe('tree')
 expect(pass,'destination is at gc but pressureTick rechecks only TMP; no cleanup pass was initiated').toHaveBeenCalled()
})
it('disk boundaries and unreadable destination fail closed without a branch',async()=>{
 const r=repo();for(const free of [null,0,PRESSURE_PAUSE_BYTES-1]) {
  const i=input(r,{pressure:d=>diskPressureAt(d,{freeBytes:async()=>free})});const o=await workerTree(i)
  expect(o.isolation).toMatchObject({mode:'shared',reason:'disk-low'});expect(existsSync(i.base)).toBe(false)
 }
 expect(await diskPressureAt(root,{freeBytes:async()=>PRESSURE_PAUSE_BYTES})).toBe('gc');expect(git(r,'branch','--list','hw/*')).toBe('')
})
it('inherited alternate index stays byte-identical during isolation',async()=>{
 const intended=repo(),other=repo(),index=join(other,'.git/index');const before=readFileSync(index)
 vi.stubEnv('GIT_INDEX_FILE',index);vi.stubEnv('GIT_COMMON_DIR',join(other,'.git'));vi.stubEnv('GIT_NAMESPACE','unrelated')
 const o=await workerTree(input(intended));expect(o.isolation?.mode).toBe('tree');expect(readFileSync(index)).toEqual(before);expect(git(other,'branch','--list','hw/*')).toBe('')
})
it('untake restores its own note and re-arm replaces stale note',()=>{
 const ledger=createFirstBriefLedger(()=>loadHandbook(handbookDir(resolve('.'))))
 ledger.arm('retry','worker','shared: disk low');const taken=ledger.take('retry','go')!
 for(let n=0;n<250;n++){ledger.arm('other'+n,'worker','own '+n);ledger.take('other'+n,'go')}
 ledger.untake('retry',taken.prompt);expect(ledger.take('retry','retry')!.prompt).toContain('shared: disk low')
 ledger.arm('retry','worker','new note');ledger.untake('retry',taken.prompt);const last=ledger.take('retry','new')!.prompt;expect(last).toContain('new note');expect(last).not.toContain('shared: disk low')
})
it('fresh wrapper refuses a one-byte destination despite cached ok pressure',async()=>{
 const r=repo(),base=join(root,'onebyte'+serial++),kick=vi.fn(async()=> 'pause')
 const fn=wrapper((d,deps)=>diskPressureAt(d,{...deps,freeBytes:async()=>1}),{pressureTick:kick},base)
 const o=await fn({cwd:r,projectId:'p',kind:'codex',isolate:true,lead:false,spawnedByAgent:true,label:'Quill'})
 expect(o.isolation).toMatchObject({mode:'shared',reason:'disk-low'});expect(existsSync(base)).toBe(false);expect(git(r,'branch','--list','hw/*')).toBe('')
})
