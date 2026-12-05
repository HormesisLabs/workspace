import {afterAll,expect,it} from 'vitest'
import {execFileSync} from 'child_process'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,realpathSync,rmSync} from 'fs'
import {tmpdir} from 'os'
import {join} from 'path'
import {hermeticEnv} from '../../../shared/hermetic-env'
import {gitRun} from '../worker-trees/host'
import {runBranchGate} from './branch'
import {newLane} from './machine'
const root=realpathSync(mkdtempSync(join(tmpdir(),'quill-s4-r2-')));let n=0
afterAll(()=>rmSync(root,{recursive:true,force:true}))
const g=(cwd:string,...args:string[])=>execFileSync('git',['-c','user.name=Q','-c','user.email=q@example.invalid',...args],{cwd,encoding:'utf8',env:hermeticEnv(process.env,{})}).trim()
function fixture(){const main=join(root,'repo'+n++);mkdirSync(main);g(main,'init','-q','-b','main');writeFileSync(join(main,'base.txt'),'base\n');g(main,'add','.');g(main,'commit','-qm','base');g(main,'checkout','-qb','worker');writeFileSync(join(main,'worker.txt'),'worker\n');g(main,'add','.');g(main,'commit','-qm','worker');const head=g(main,'rev-parse','HEAD');g(main,'checkout','-q','main');const r=newLane({id:'q/new'+n,title:'probe',project:null,release:null,owner:{paneId:'o',sessionId:'o',name:'o'},reviewer:{paneId:'r',sessionId:'r',name:'r'},integrator:null,base:main,baseSha:null,brief:'/b',gate:'probe'},1);r.artifacts={...r.artifacts,sha:head,branch:{name:'worker',head,main,baseBranch:'main'}};return {main,head,r,ud:join(root,'ud'+n)}}
for(const flag of ['--assume-unchanged','--skip-worktree'])it(`refuses tracked content hidden by ordinary git update-index ${flag}`,async()=>{
 const s=fixture();let sawChangedContent=false
 const out=await runBranchGate({r:s.r,base:s.ud,git:gitRun,runGate:async cwd=>{
  g(cwd,'update-index',flag,'base.txt');writeFileSync(join(cwd,'base.txt'),'ORDINARY LOCAL CONFIG EDIT\n')
  sawChangedContent=readFileSync(join(cwd,'base.txt'),'utf8')==='ORDINARY LOCAL CONFIG EDIT\n'
  expect(g(cwd,'diff','--quiet')).toBe('')
  g(cwd,'write-tree') // a normal Git command settles the cache-tree before the proof
  g(cwd,'diff','--quiet','--no-ext-diff','--no-textconv')
  return {ok:true,output:'green'}
 }})
 expect(sawChangedContent).toBe(true)
 expect(out.ok,'an unchanged index identity and quiet diff must not certify different tracked bytes').toBe(false)
})
