import {afterAll,expect,it} from 'vitest'
import {execFileSync} from 'child_process'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,realpathSync,rmSync,existsSync} from 'fs'
import {tmpdir} from 'os'
import {join} from 'path'
import {hermeticEnv} from '../../../shared/hermetic-env'
import {gitRun, type GitRun} from '../worker-trees/host'
import {runBranchGate} from './branch'
import {newLane} from './machine'
const root=realpathSync(mkdtempSync(join(tmpdir(),'quill-s4-r2-')));let n=0
afterAll(()=>rmSync(root,{recursive:true,force:true}))
const g=(cwd:string,...args:string[])=>execFileSync('git',['-c','user.name=Q','-c','user.email=q@example.invalid',...args],{cwd,encoding:'utf8',env:hermeticEnv(process.env,{})}).trim()
function fixture(){const main=join(root,'repo'+n++);mkdirSync(main);g(main,'init','-q','-b','main');writeFileSync(join(main,'base.txt'),'base\n');g(main,'add','.');g(main,'commit','-qm','base');g(main,'checkout','-qb','worker');writeFileSync(join(main,'worker.txt'),'worker\n');g(main,'add','.');g(main,'commit','-qm','worker');const head=g(main,'rev-parse','HEAD');g(main,'checkout','-q','main');const r=newLane({id:'q/new'+n,title:'probe',project:null,release:null,owner:{paneId:'o',sessionId:'o',name:'o'},reviewer:{paneId:'r',sessionId:'r',name:'r'},integrator:null,base:main,baseSha:null,brief:'/b',gate:'probe'},1);r.artifacts={...r.artifacts,sha:head,branch:{name:'worker',head,main,baseBranch:'main'}};return {main,head,r,ud:join(root,'ud'+n)}}

for(const proof of [3,4])it(`keeps a tracked-file write after status in proof ${proof}`,async()=>{
 const s=fixture();let statuses=0;let changed=false;let dir=''
 const git:GitRun=async(cwd,args,...rest)=>{const out=await gitRun(cwd,args,...rest)
  if(out.ok&&args.includes('status')&&++statuses===proof){const idx=g(cwd,'rev-parse','--git-path','index');const bytes=readFileSync(idx);writeFileSync(join(cwd,'base.txt'),'ordinary concurrent edit after status\n');expect(readFileSync(idx).equals(bytes)).toBe(true);changed=true}
  return out
 }
 const out=await runBranchGate({r:s.r,base:s.ud,git,runGate:async cwd=>{dir=cwd;return {ok:true,output:'green'}}})
 expect(changed).toBe(true)
 if(proof===3)expect.soft(out.ok,'the post-gate bracket must not certify changed tracked bytes').toBe(false)
 expect(existsSync(join(dir,'base.txt')),'the cleanup bracket must keep ordinary concurrent tracked work').toBe(true)
 if(existsSync(join(dir,'base.txt')))expect(readFileSync(join(dir,'base.txt'),'utf8')).toBe('ordinary concurrent edit after status\n')
})
it('still rejects a staged edit after the post-gate inner write-tree despite the new settle call',async()=>{
 const s=fixture();let gateDone=false;let postFlag=false;let changed=false;let dir=''
 const git:GitRun=async(cwd,args,...rest)=>{const out=await gitRun(cwd,args,...rest)
  if(gateDone&&args.includes('ls-files'))postFlag=true
  if(out.ok&&postFlag&&args.includes('write-tree')&&!changed){writeFileSync(join(cwd,'base.txt'),'post inner write-tree edit\n');g(cwd,'add','base.txt');changed=true}
  return out
 }
 const out=await runBranchGate({r:s.r,base:s.ud,git,runGate:async cwd=>{dir=cwd;gateDone=true;return {ok:true,output:'green'}}})
 expect(changed).toBe(true);expect(out.ok).toBe(false);expect(existsSync(join(dir,'base.txt'))).toBe(true)
})
