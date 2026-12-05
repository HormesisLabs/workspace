import {afterAll,afterEach,expect,it,vi} from 'vitest'
import {execFileSync} from 'child_process'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,realpathSync,rmSync,existsSync,openSync,closeSync,writeSync,fsyncSync,readdirSync} from 'fs'
import {tmpdir} from 'os'
import {join,basename,sep} from 'path'
import {hermeticEnv} from '../../../shared/hermetic-env'
import {gitRun, type GitRun} from '../worker-trees/host'
import {runBranchGate,listKeptIntegrationTrees} from './branch'
import {newLane} from './machine'
const root=realpathSync(mkdtempSync(join(tmpdir(),'quill-s4-r2-')));let n=0
afterAll(()=>rmSync(root,{recursive:true,force:true}))
const g=(cwd:string,...args:string[])=>execFileSync('git',['-c','user.name=Q','-c','user.email=q@example.invalid',...args],{cwd,encoding:'utf8',env:hermeticEnv(process.env,{})}).trim()
function fixture(){const main=join(root,'repo'+n++);mkdirSync(main);g(main,'init','-q','-b','main');writeFileSync(join(main,'base.txt'),'base\n');g(main,'add','.');g(main,'commit','-qm','base');g(main,'checkout','-qb','worker');writeFileSync(join(main,'worker.txt'),'worker\n');g(main,'add','.');g(main,'commit','-qm','worker');const head=g(main,'rev-parse','HEAD');g(main,'checkout','-q','main');const r=newLane({id:'q/new'+n,title:'probe',project:null,release:null,owner:{paneId:'o',sessionId:'o',name:'o'},reviewer:{paneId:'r',sessionId:'r',name:'r'},integrator:null,base:main,baseSha:null,brief:'/b',gate:'probe'},1);r.artifacts={...r.artifacts,sha:head,branch:{name:'worker',head,main,baseBranch:'main'}};return {main,head,r,ud:join(root,'ud'+n)}}


const fault=vi.hoisted(()=>({on:false,trash:'',at:'',from:''}))
vi.mock('fs',async original=>{
 const fs=await original<typeof import('fs')>()
 const patched={...fs,renameSync:(from:import('fs').PathLike,to:import('fs').PathLike)=>{
  if(fault.on&&String(to).endsWith('.git-admin'))throw Object.assign(new Error('admin move denied'),{code:'EACCES'})
  fs.renameSync(from,to)
  if(fault.on&&String(to).startsWith(fault.trash+sep)&&/\.removing-[a-f0-9]{12}$/.test(String(from))){
   fault.at=String(to);fault.from=String(from)
   // An ordinary writer recreates the old directory after the tree move. Rollback must not replace its work.
   fs.mkdirSync(from);fs.writeFileSync(join(String(from),'ordinary.txt'),'writer at the former path\n')
  }
 }}
 return {...patched,default:patched}
})
afterEach(()=>{fault.on=false})
it('lists the actual Trash location when admin move and rollback both fail',async()=>{
 const s=fixture();fault.trash=join(s.ud,'lane-integration-trash');fault.on=true
 const out=await runBranchGate({r:s.r,base:s.ud,git:gitRun,runGate:async()=>({ok:true,output:'green',settled:true})})
 expect(fault.at,JSON.stringify(out)).not.toBe('');expect(out.summary).toContain('trash-stranded')
 expect(readFileSync(join(fault.at,'base.txt'),'utf8')).toBe('base\n')
 expect(readFileSync(join(fault.from,'ordinary.txt'),'utf8')).toBe('writer at the former path\n')
 expect(listKeptIntegrationTrees(s.ud).some(x=>x.tree===fault.at),'the retained tree must be listed at its actual Trash path after partial move failure').toBe(true)
})
it('records the nested actual path if an ordinary writer wins after rollback ENOENT',async()=>{
 const s=fixture();let original='';let q='';let moves=0
 const git:GitRun=async(cwd,args,...rest)=>{
  if(args[0]==='worktree'&&args[1]==='move'){
   moves++
   if(moves===2){mkdirSync(original);writeFileSync(join(original,'human.txt'),'new directory\n')}
   const out=await gitRun(cwd,args,...rest)
   if(moves===1&&out.ok){original=args[2];q=args[3];writeFileSync(join(q,'base.txt'),'keep me\n')}
   return out
  }
  return gitRun(cwd,args,...rest)
 }
 const out=await runBranchGate({r:s.r,base:s.ud,git,runGate:async()=>({ok:true,output:'green',settled:true})})
 expect(moves).toBe(2);expect(out.summary).toContain('quarantined')
 const nested=join(original,basename(q));expect(readFileSync(join(nested,'base.txt'),'utf8')).toBe('keep me\n')
 expect(listKeptIntegrationTrees(s.ud).some(x=>x.tree===nested)).toBe(true)
 expect(readFileSync(join(original,'human.txt'),'utf8')).toBe('new directory\n')
})
it('an external fd remains writable in Trash after cleanup returns, with recovery refs and no destructive Git command',async()=>{
 const s=fixture();let fd=-1;const calls:string[][]=[]
 const git:GitRun=async(cwd,args,...rest)=>{calls.push(args);return gitRun(cwd,args,...rest)}
 try{
  const out=await runBranchGate({r:s.r,base:s.ud,git,runGate:async cwd=>{fd=openSync(join(cwd,'base.txt'),'r+');return {ok:true,output:'green',settled:true}}})
  expect(out.ok).toBe(true);writeSync(fd,'late external bytes\n',0,'utf8');fsyncSync(fd);closeSync(fd);fd=-1
  const trash=join(s.ud,'lane-integration-trash');expect(existsSync(trash),'cleanup must preserve a Trash copy for the external fd writer').toBe(true);const dirs=readdirSync(trash).filter(x=>!x.endsWith('.git-admin'))
  expect(dirs).toHaveLength(1);expect(readFileSync(join(trash,dirs[0],'base.txt'),'utf8')).toBe('late external bytes\n')
  expect(existsSync(join(trash,dirs[0]+'.git-admin'))).toBe(true)
  expect(g(s.main,'for-each-ref','--format=%(refname)','refs/hw-trash/')).toMatch(/\/head\n.*\/index/)
  expect(calls.some(a=>a[0]==='worktree'&&['remove','prune'].includes(a[1]))).toBe(false)
 }finally{if(fd>=0)closeSync(fd)}
})
