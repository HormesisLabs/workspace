import {afterAll,expect,it} from 'vitest'
import {execFileSync} from 'child_process'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync,symlinkSync} from 'fs'
import {tmpdir} from 'os'
import {join} from 'path'
import {hermeticEnv} from '../../../shared/hermetic-env'
import {gitRun,workerTree} from './host'
import {sweepWorkerTrees,recordPathOf,MIN_AGE_MS,writeTreeRecord,previewCleanUp,cleanUpTree} from './sweep'
const root=realpathSync(mkdtempSync(join(tmpdir(),'hw-quill-s3-')))
afterAll(()=>rmSync(root,{recursive:true,force:true}))
let n=0
const T=1_000_000
const g=(cwd:string,...args:string[])=>execFileSync('git',['-c','user.name=Quill probe','-c','user.email=probe@example.invalid',...args],{cwd,encoding:'utf8',env:hermeticEnv(process.env,{})}).trim()
async function fixture(){
 const base=join(root,String(n++)),main=join(base,'main'),ud=join(base,'ud');mkdirSync(main,{recursive:true});g(main,'init','-q','-b','main');writeFileSync(join(main,'tracked'),'BASE');writeFileSync(join(main,'.gitignore'),'.env\nignored/\n');g(main,'add','.');g(main,'commit','-qm','base')
 const res=await workerTree({cwd:main,projectId:'p',label:'probe',unique:'case'+n,base:ud,pressure:()=> 'ok',now:()=>T,kind:'claude',isolate:true,lead:false,sideRole:false,resume:false,spawnedByAgent:true,prepare:async()=>({cloned:[],copied:[],lacks:[],lacksMore:0,setup:null,notes:[]})})
 if(res.isolation?.mode!=='tree')throw new Error('fixture did not create tree')
 return {base,ud,...res.isolation}
}
const sweep=(f:Awaited<ReturnType<typeof fixture>>,paneCwds=()=>[] as string[],git=gitRun)=>sweepWorkerTrees({base:f.ud,git,now:()=>T+MIN_AGE_MS+1,paneCwds})
// r3 (suggest-only, the agent): the sweep only classifies; the removal is the human's confirm (preview token, then cleanUpTree).
it('control: worker creation records ownership; clean old unused tree is eligible and goes on the human\'s confirm',async()=>{
 const f=await fixture();expect(existsSync(recordPathOf(f.tree)),'S3 record is required').toBe(true);const rows=(await sweep(f)).rows;expect(rows).toMatchObject([{action:'eligible'}]);expect(existsSync(f.tree)).toBe(true)
 const inp={base:f.ud,git:gitRun,now:()=>T+MIN_AGE_MS+1,paneCwds:()=>[] as string[]};const p=await previewCleanUp({...inp,tree:f.tree})
 // r4: it moves to a Trash (the test's own), never deleted.
 const trash=join(f.base,'Trash');mkdirSync(trash);const out=await cleanUpTree({...inp,tree:f.tree,token:p!.token!,trash})
 expect(out).toMatchObject({ok:true});expect(existsSync(f.tree)).toBe(false);if(out.ok)expect(readFileSync(join(out.movedTo,'tracked'),'utf8')).toBe('BASE')
})
it('ignored local work survives automatic cleanup',async()=>{
 const f=await fixture();writeFileSync(join(f.tree,'.env'),'SYNTHETIC_UNIQUE_USER_WORK');await sweep(f)
 expect(existsSync(join(f.tree,'.env')),'ignored user file was deleted').toBe(true)
})
it.each(['tracked','untracked'])('control: %s modifications survive',async(name)=>{
 const f=await fixture();writeFileSync(join(f.tree,name),'UNCOMMITTED_USER_WORK');expect((await sweep(f)).rows[0].action).toBe('keep');expect(readFileSync(join(f.tree,name),'utf8')).toBe('UNCOMMITTED_USER_WORK')
})
it('unknown-pane sentinel cannot authorize removal',async()=>{
 const f=await fixture();await sweep(f,()=>['/']);expect(existsSync(f.tree),'unknown panes sentinel ignored by used predicate').toBe(true)
})
it('pane cwd through a symlink protects the same tree',async()=>{
 const f=await fixture();const alias=join(f.base,'pane-alias');symlinkSync(f.tree,alias);await sweep(f,()=>[alias]);expect(existsSync(f.tree),'live pane alias did not protect its worktree').toBe(true)
})
it('pane registered while git state is read prevents removal',async()=>{
 const f=await fixture();let cwds:string[]=[];let registered=false
 const git:typeof gitRun=async(cwd,args,timeout)=>{const result=await gitRun(cwd,args,timeout);if(args[0]==='status'){cwds=[f.tree];registered=true}return result}
 await sweep(f,()=>cwds,git);expect(registered).toBe(true);expect(existsSync(f.tree),'sweep removed cwd of pane registered after initial snapshot').toBe(true)
})
it('a forged plausible sidecar cannot authorize deleting a user-created tree',async()=>{
 const f=await fixture();g(f.main,'worktree','remove',f.tree);g(f.main,'branch','-d',f.branch);rmSync(recordPathOf(f.tree));g(f.main,'worktree','add','-b','hw/user-owned',f.tree,'main')
 writeTreeRecord({tree:f.tree,main:f.main,branch:'hw/user-owned',baseBranch:'main',baseSha:g(f.main,'rev-parse','HEAD'),createdAt:T})
 await sweep(f);expect(existsSync(f.tree),'plausible forged record deleted user-owned checkout').toBe(true)
})
it('missing old tree record cannot delete a reused branch name',async()=>{
 const f=await fixture();g(f.main,'worktree','remove',f.tree);g(f.main,'branch','-d',f.branch);writeFileSync(join(f.main,'later'),'USER_CHANGE');g(f.main,'add','later');g(f.main,'commit','-qm','later');g(f.main,'branch',f.branch)
 await sweep(f);expect(g(f.main,'branch','--list',f.branch),'stale record deleted newly created user branch').toContain(f.branch)
})
it('corrupt age must not age a fresh tree into eligibility',async()=>{
 const f=await fixture();const p=recordPathOf(f.tree),rec=JSON.parse(readFileSync(p,'utf8'));delete rec.createdAt;writeFileSync(p,JSON.stringify(rec))
 await sweepWorkerTrees({base:f.ud,git:gitRun,now:()=>T+1,paneCwds:()=>[]});expect(existsSync(f.tree),'missing creation timestamp treated as epoch and deleted fresh tree').toBe(true)
})
it('control: missing record leaves tree untouched',async()=>{
 const f=await fixture();rmSync(recordPathOf(f.tree));const out=await sweep(f);expect(out.rows).toEqual([]);expect(out.unrecorded).toContain(f.tree);expect(existsSync(f.tree)).toBe(true)
})
it('control: moving base backwards keeps commits no longer merged',async()=>{
 const f=await fixture();const initial=g(f.main,'rev-parse','HEAD');writeFileSync(join(f.tree,'work'),'UNMERGED_WORK');g(f.tree,'add','work');g(f.tree,'commit','-qm','worker');g(f.main,'merge','--ff-only',f.branch);g(f.main,'reset','--hard',initial)
 expect((await sweep(f)).rows[0].action).toBe('keep');expect(readFileSync(join(f.tree,'work'),'utf8')).toBe('UNMERGED_WORK')
})
it('symlinked project folder cannot authorize deleting a worktree outside the managed root',async()=>{
 const f=await fixture();const outside=join(f.base,'outside');mkdirSync(outside);const victim=join(outside,'victim');g(f.main,'worktree','add','-b','hw/outside-user',victim,'main')
 const project=join(f.ud,'worker-trees','linked');symlinkSync(outside,project);const alias=join(project,'victim')
 writeTreeRecord({tree:alias,main:f.main,branch:'hw/outside-user',baseBranch:'main',baseSha:g(f.main,'rev-parse','HEAD'),createdAt:T})
 await sweep(f);expect(existsSync(victim),'lexically adjacent forged sidecar deleted external user worktree via project symlink').toBe(true)
})
