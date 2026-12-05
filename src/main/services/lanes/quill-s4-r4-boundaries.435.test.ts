import {afterAll,expect,it} from 'vitest'
import {execFileSync} from 'child_process'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,realpathSync,rmSync,existsSync} from 'fs'
import {tmpdir} from 'os'
import {join} from 'path'
import {hermeticEnv} from '../../../shared/hermetic-env'
import {gitRun, type GitRun} from '../worker-trees/host'
import {runBranchGate,listKeptIntegrationTrees} from './branch'
import {newLane} from './machine'
const root=realpathSync(mkdtempSync(join(tmpdir(),'quill-s4-r2-')));let n=0
afterAll(()=>rmSync(root,{recursive:true,force:true}))
const g=(cwd:string,...args:string[])=>execFileSync('git',['-c','user.name=Q','-c','user.email=q@example.invalid',...args],{cwd,encoding:'utf8',env:hermeticEnv(process.env,{})}).trim()
function fixture(){const main=join(root,'repo'+n++);mkdirSync(main);g(main,'init','-q','-b','main');writeFileSync(join(main,'base.txt'),'base\n');g(main,'add','.');g(main,'commit','-qm','base');g(main,'checkout','-qb','worker');writeFileSync(join(main,'worker.txt'),'worker\n');g(main,'add','.');g(main,'commit','-qm','worker');const head=g(main,'rev-parse','HEAD');g(main,'checkout','-q','main');const r=newLane({id:'q/new'+n,title:'probe',project:null,release:null,owner:{paneId:'o',sessionId:'o',name:'o'},reviewer:{paneId:'r',sessionId:'r',name:'r'},integrator:null,base:main,baseSha:null,brief:'/b',gate:'probe'},1);r.artifacts={...r.artifacts,sha:head,branch:{name:'worker',head,main,baseBranch:'main'}};return {main,head,r,ud:join(root,'ud'+n)}}
for(const staged of [false,true])it(`keeps ordinary ${staged?'staged':'unstaged'} tracked edits when refusing the gate`,async()=>{
 const s=fixture();let dir=''
 const out=await runBranchGate({r:s.r,base:s.ud,git:gitRun,runGate:async cwd=>{dir=cwd;writeFileSync(join(cwd,'base.txt'),'ORDINARY CONCURRENT WORK\n');if(staged)g(cwd,'add','base.txt');return {ok:true,output:'green'}}})
 expect(out.ok).toBe(false)
 expect(existsSync(join(dir,'base.txt')),'a refused proof must keep ordinary tracked work, not force-remove it').toBe(true)
 expect(readFileSync(join(dir,'base.txt'),'utf8')).toBe('ORDINARY CONCURRENT WORK\n')
 expect(out.summary).toMatch(/kept/)
})

for (const nth of [5,6,7,8]) it(`refuses flags introduced after ls-files read ${nth} (proof ${nth<=6?3:4}) and preserves edits`, async()=>{
 const s=fixture();let count=0;let changed=false;let dir=''
 const git:GitRun=async(cwd,args,...rest)=>{
  const out=await gitRun(cwd,args,...rest)
  if(out.ok && args.includes('ls-files') && args.includes('-v') && ++count===nth){
   g(cwd,'update-index','--skip-worktree','base.txt')
   writeFileSync(join(cwd,'base.txt'),'concurrent local config edit\n')
   g(cwd,'write-tree');changed=true
  }
  return out
 }
 const out=await runBranchGate({r:s.r,base:s.ud,git,runGate:async cwd=>{dir=cwd;return {ok:true,output:'green'}}})
 expect(changed).toBe(true)
 if(nth<=6) expect.soft(out.ok,'post-gate proof must reject newly hidden tracked bytes').toBe(false)
 expect(existsSync(join(dir,'base.txt')),'final proof must not remove concurrent tracked work').toBe(true)
 if(existsSync(join(dir,'base.txt')))expect(readFileSync(join(dir,'base.txt'),'utf8')).toBe('concurrent local config edit\n')
})
it('lists a tree kept when main-side ownership cannot be proven',async()=>{
 const s=fixture();let dir=''
 const git:GitRun=async(cwd,args,...rest)=>{
  if(args[0]==='worktree'&&args[1]==='list')return {ok:false,out:'',err:'temporary read failure'}
  const out=await gitRun(cwd,args,...rest)
  if(args[0]==='worktree'&&args[1]==='add'&&out.ok)dir=args[3]
  return out
 }
 const out=await runBranchGate({r:s.r,base:s.ud,git,runGate:async()=>({ok:true,output:'green'})})
 expect(out.ok).toBe(false);expect(existsSync(dir)).toBe(true)
 expect(listKeptIntegrationTrees(s.ud),'unprovable retained tree must be discoverable').toEqual(expect.arrayContaining([expect.objectContaining({tree:dir})]))
})
