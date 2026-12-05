import {afterAll,expect,it} from 'vitest'
import {execFileSync} from 'child_process'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,realpathSync,rmSync,existsSync} from 'fs'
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
for(const staged of [false,true])it(`keeps ordinary ${staged?'staged':'unstaged'} tracked edits when refusing the gate`,async()=>{
 const s=fixture();let dir=''
 const out=await runBranchGate({r:s.r,base:s.ud,git:gitRun,runGate:async cwd=>{dir=cwd;writeFileSync(join(cwd,'base.txt'),'ORDINARY CONCURRENT WORK\n');if(staged)g(cwd,'add','base.txt');return {ok:true,output:'green'}}})
 expect(out.ok).toBe(false)
 expect(existsSync(join(dir,'base.txt')),'a refused proof must keep ordinary tracked work, not force-remove it').toBe(true)
 expect(readFileSync(join(dir,'base.txt'),'utf8')).toBe('ORDINARY CONCURRENT WORK\n')
 expect(out.summary).toMatch(/kept/)
})
it('keeps tracked work if the gate throws after an ordinary edit',async()=>{
 const s=fixture();let dir=''
 await expect(runBranchGate({r:s.r,base:s.ud,git:gitRun,runGate:async cwd=>{dir=cwd;writeFileSync(join(cwd,'base.txt'),'WORK BEFORE FAILURE\n');throw Error('gate failed')}})).rejects.toThrow('gate failed')
 expect(existsSync(join(dir,'base.txt')),'a thrown gate does not prove the tree is safe to remove').toBe(true)
 expect(readFileSync(join(dir,'base.txt'),'utf8')).toBe('WORK BEFORE FAILURE\n')
})
it('does not relay absolute paths from gate output into the result',async()=>{
 const s=fixture();let dir=''
 const out=await runBranchGate({r:s.r,base:s.ud,git:gitRun,runGate:async cwd=>{dir=cwd;return {ok:true,output:`tests passed in ${cwd}`}}})
 expect(out.ok).toBe(true)
 expect(out.summary,'ruling E covers the result, including its gate-output tail').not.toContain(dir)
})
