import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, existsSync } from 'fs'
import { join, resolve } from 'path'
import { tmpdir } from 'os'
import ts from 'typescript'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { workerTree, type WorkerTreeInput } from './host'
import { isolationBriefLine } from './plan'
import { diskPressureAt, type DiskDeps } from './disk'

/** 435 S1 r2: Quill Z.'s review probes (s1/reviewer-evidence/quill-review.test.ts), kept as tests. Unchanged except the
 *  live-wrapper probe's bindings, which follow r2's fresh disk read (`diskPressureAt` with a controlled free-space
 *  reading, and scratch-gc's kick) instead of the cached `diskPressure` the probe found wanting; its assertions are his. */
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
it('dirty index, working files and all pre-existing refs survive; malicious names stay inert',async()=>{
 const r=repo();writeFileSync(join(r,'tracked'),'staged\n');git(r,'add','tracked');writeFileSync(join(r,'tracked'),'unstaged\n');writeFileSync(join(r,'untracked'),'keep');git(r,'branch','keep')
 const index=readFileSync(join(r,'.git/index'));const refs=git(r,'show-ref');const head=readFileSync(join(r,'.git/HEAD'))
 const o=await workerTree(input(r,{projectId:'../../escape',label:'../../$(touch PWNED);`id`\nZoë --force',unique:'../;--x'}))
 expect(o.isolation?.mode).toBe('tree');expect(o.cwd).not.toContain('/escape/');expect(o.cwd).not.toContain('$');expect(existsSync(join(r,'PWNED'))).toBe(false)
 expect(readFileSync(join(r,'.git/index'))).toEqual(index);expect(readFileSync(join(r,'.git/HEAD'))).toEqual(head)
 for(const ref of refs.split('\n'))expect(git(r,'show-ref')).toContain(ref)
 expect(readFileSync(join(r,'tracked'),'utf8')).toBe('unstaged\n');expect(readFileSync(join(r,'untracked'),'utf8')).toBe('keep')
 expect(readFileSync(join(o.cwd,'tracked'),'utf8')).toBe('committed\n')
})
it('concurrent same names give one tree and one honest refusal without overwriting',async()=>{
 const r=repo(),i=input(r);const outcomes=await Promise.all([workerTree(i),workerTree(i)])
 expect(outcomes.filter(o=>o.isolation?.mode==='tree')).toHaveLength(1)
 const fallback=outcomes.find(o=>o.isolation?.mode==='shared')!;expect(isolationBriefLine(fallback.isolation!,fallback.asked)).toContain('shared:')
 expect(git(r,'branch','--show-current')).toBe('main')
})
it('pre-existing target files survive refusal',async()=>{
 const r=repo(),i=input(r);const target=join(i.base,'worker-trees/p/quill-z-abc123');mkdirSync(target,{recursive:true});writeFileSync(join(target,'keep'),'untouched')
 const o=await workerTree(i);expect(o.isolation).toMatchObject({mode:'shared',reason:'git-refused'});expect(readFileSync(join(target,'keep'),'utf8')).toBe('untouched');expect(git(r,'branch','--list','hw/*')).toBe('')
})
// S8 (the founder's pick: on by default): "default OFF" became "a project turned OFF". Its assertion is unchanged: a
// spawn that is not isolated never probes git or the disk.
it('pause adds no branch or folder; a project turned off never probes git or disk',async()=>{
 const r=repo(),i=input(r,{pressure:()=> 'pause'});const o=await workerTree(i);expect(o.isolation).toMatchObject({mode:'shared',reason:'disk-low'});expect(existsSync(i.base)).toBe(false);expect(git(r,'branch','--list','hw/*')).toBe('')
 const g=vi.fn(),pressure=vi.fn();expect(await workerTree(input(r,{isolate:undefined,project:'shared',git:g,pressure}))).toEqual({cwd:r,asked:false,isolation:null});expect(g).not.toHaveBeenCalled();expect(pressure).not.toHaveBeenCalled()
})
it('submodule-shaped gitdir falls back explicitly',async()=>{
 const r=repo(),sub=join(root,'sub'+serial++);mkdirSync(sub);writeFileSync(join(sub,'.git'),`gitdir: ${join(r,'.git/modules/sub')}\n`)
 const o=await workerTree(input(sub));expect(o.isolation).toMatchObject({mode:'shared',reason:'not-a-plain-repo'});expect(isolationBriefLine(o.isolation!,true)).toContain('shared:')
})
it('live spawn wrapper checks fresh low disk before adding a tree',async()=>{
 const disk=vi.fn(async()=>1);const kick=vi.fn(async()=> 'pause')
 const source=readFileSync(resolve('src/main/services/api-server.ts'),'utf8');const start=source.indexOf('async function workerTreeFor(');const end=source.indexOf('\nfunction resolveAgentPane',start)
 const js=ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
 const r=repo(),base=join(root,'lowdisk'+serial++)
 const fresh=(d:string,deps:DiskDeps)=>diskPressureAt(d,{...deps,freeBytes:disk})
 const fn=new Function('workerTree','SIDE_ROLE','randomUUID','electronApp','diskPressureAt','scratchGc','logger',js+'\nreturn workerTreeFor;')(workerTree,/reviewer/i,()=> 'abcdef123', {getPath:()=>base},fresh,()=>({pressureFrom:kick}),{info(){},warn(){}})
 const o=await fn({cwd:r,projectId:'p',kind:'codex',isolate:true,lead:false,spawnedByAgent:true,label:'Quill'})
 expect(o.isolation,'fresh low-disk spawn must refuse; cached startup pressure is not a disk-floor check').toMatchObject({mode:'shared',reason:'disk-low'})
 expect(disk).toHaveBeenCalled()
 expect(kick).toHaveBeenCalled()
 expect(git(r,'branch','--list','hw/*')).toBe('')
})
it('git environment must not redirect isolation into another repository',async()=>{
 const intended=repo(),other=repo();writeFileSync(join(other,'other'),'other repository');git(other,'add','.');git(other,'commit','-qm','other')
 vi.stubEnv('GIT_DIR',join(other,'.git'));vi.stubEnv('GIT_WORK_TREE',other)
 const o=await workerTree(input(intended));expect(o.isolation?.mode).toBe('tree')
 expect.soft(git(o.cwd,'rev-parse','HEAD'),'worker must use intended project HEAD').toBe(git(intended,'rev-parse','HEAD'))
 expect.soft(git(other,'branch','--list','hw/*'),'unrelated repository must gain no branch').toBe('')
})
