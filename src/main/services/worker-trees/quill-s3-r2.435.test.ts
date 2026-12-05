import {afterAll,expect,it} from 'vitest'
import {execFileSync} from 'child_process'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'fs'
import {tmpdir} from 'os'
import {join} from 'path'
import {hermeticEnv} from '../../../shared/hermetic-env'
import {gitRun,workerTree} from './host'
import {sweepWorkerTrees,recordPathOf,MIN_AGE_MS} from './sweep'
const root=realpathSync(mkdtempSync(join(tmpdir(),'hw-quill-s3-')))
afterAll(()=>rmSync(root,{recursive:true,force:true}))
let n=0
const T=1_000_000
const g=(cwd:string,...args:string[])=>execFileSync('git',['-c','user.name=Quill probe','-c','user.email=probe@example.invalid',...args],{cwd,encoding:'utf8',env:hermeticEnv(process.env,{})}).trim()
async function fixture(deps=false){
 const base=join(root,String(n++)),main=join(base,'main'),ud=join(base,'ud');mkdirSync(main,{recursive:true});g(main,'init','-q','-b','main');writeFileSync(join(main,'tracked'),'BASE');writeFileSync(join(main,'.gitignore'),'.env\nignored/\nnode_modules/\n');if(deps){mkdirSync(join(main,'node_modules'));writeFileSync(join(main,'node_modules/payload'),'CLONED_DEP');writeFileSync(join(main,'package-lock.json'),'lock')}g(main,'add','.');g(main,'commit','-qm','base')
 const res=await workerTree({cwd:main,projectId:'p',label:'probe',unique:'case'+n,base:ud,pressure:()=> 'ok',now:()=>T,kind:'claude',isolate:true,lead:false,sideRole:false,resume:false,spawnedByAgent:true,prepare:deps?undefined:async()=>({cloned:[],copied:[],lacks:[],lacksMore:0,setup:null,notes:[]})})
 if(res.isolation?.mode!=='tree')throw new Error('fixture did not create tree')
 return {base,ud,...res.isolation}
}
const sweep=(f:Awaited<ReturnType<typeof fixture>>,paneCwds=()=>[] as string[],git=gitRun)=>sweepWorkerTrees({base:f.ud,git,now:()=>T+MIN_AGE_MS+1,paneCwds})
it('owned dependency folder cannot authorize deleting later unique user edits',async()=>{
 const f=await fixture(true);const rec=JSON.parse(readFileSync(recordPathOf(f.tree),'utf8'));expect(rec.owned).toContain('node_modules');expect(readFileSync(join(f.tree,'node_modules/payload'),'utf8')).toBe('CLONED_DEP')
 writeFileSync(join(f.tree,'node_modules/payload'),'UNIQUE_USER_PATCH');await sweep(f)
 expect(existsSync(join(f.tree,'node_modules/payload')),'owned directory label deleted later unique user patch').toBe(true)
})
it('authentic stale record cannot authorize a replacement tree and reused branch',async()=>{
 const f=await fixture();const sealed=readFileSync(recordPathOf(f.tree),'utf8');g(f.main,'worktree','remove',f.tree);g(f.main,'branch','-d',f.branch);g(f.main,'worktree','add','-b',f.branch,f.tree,'main');expect(readFileSync(recordPathOf(f.tree),'utf8')).toBe(sealed)
 await sweep(f);expect(existsSync(f.tree),'valid old HMAC authorized deleting a user replacement checkout').toBe(true)
})
it('ignored work arriving after final ignored scan must survive removal',async()=>{
 // r3 (suggest-only, the agent): the sweep never runs `worktree remove`, so the injection moves to the sweep's last call
 // (the ignored-file scan) and the probe also asserts that no removal command is issued at all. The human's path
 // (a file arriving after the preview refuses the confirm) is in sweep.435.test.ts.
 const f=await fixture();let injected=false;const removals:string[][]=[]
 const git:typeof gitRun=async(cwd,args,timeout)=>{if(args[0]==='worktree'&&args[1]==='remove')removals.push(args);const r=await gitRun(cwd,args,timeout);if(args[0]==='status'&&args.includes('--ignored=traditional')){writeFileSync(join(f.tree,'.env'),'LATE_SYNTHETIC_USER_WORK');injected=true}return r}
 await sweep(f,()=>[],git);expect(injected).toBe(true);expect(removals).toEqual([]);expect(existsSync(join(f.tree,'.env')),'late ignored work deleted despite final scan').toBe(true)
})
