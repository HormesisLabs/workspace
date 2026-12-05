import {afterAll,expect,it} from 'vitest'
import {execFileSync} from 'child_process'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,realpathSync,rmSync,existsSync,openSync,closeSync,writeSync,fsyncSync,readdirSync} from 'fs'
import {tmpdir} from 'os'
import {join,basename} from 'path'
import {hermeticEnv} from '../../../shared/hermetic-env'
import {gitRun, type GitRun} from '../worker-trees/host'
import {runBranchGate,listKeptIntegrationTrees} from './branch'
import {newLane} from './machine'
const root=realpathSync(mkdtempSync(join(tmpdir(),'quill-s4-r2-')));let n=0
afterAll(()=>rmSync(root,{recursive:true,force:true}))
const g=(cwd:string,...args:string[])=>execFileSync('git',['-c','user.name=Q','-c','user.email=q@example.invalid',...args],{cwd,encoding:'utf8',env:hermeticEnv(process.env,{})}).trim()
function fixture(){const main=join(root,'repo'+n++);mkdirSync(main);g(main,'init','-q','-b','main');writeFileSync(join(main,'base.txt'),'base\n');g(main,'add','.');g(main,'commit','-qm','base');g(main,'checkout','-qb','worker');writeFileSync(join(main,'worker.txt'),'worker\n');g(main,'add','.');g(main,'commit','-qm','worker');const head=g(main,'rev-parse','HEAD');g(main,'checkout','-q','main');const r=newLane({id:'q/new'+n,title:'probe',project:null,release:null,owner:{paneId:'o',sessionId:'o',name:'o'},reviewer:{paneId:'r',sessionId:'r',name:'r'},integrator:null,base:main,baseSha:null,brief:'/b',gate:'probe'},1);r.artifacts={...r.artifacts,sha:head,branch:{name:'worker',head,main,baseBranch:'main'}};return {main,head,r,ud:join(root,'ud'+n)}}


it('preserves a tracked edit through a file descriptor opened before quarantine by an external writer',async()=>{
 const s=fixture();let fd=-1;let dir='';let qdir='';let wrote=false
 const git:GitRun=async(cwd,args,...rest)=>{
  // S4 r7 re-expression: r7 has no remove; its last step is S3's Trash move, whose first plain git read is in quarantine.
  if((args[0]==='worktree'&&args[1]==='remove')||(args[0]==='rev-parse'&&/\.removing-[0-9a-f]{12}$/.test(cwd)&&fd>=0)){
   qdir=args[0]==='rev-parse'?cwd:args[args.length-1];writeSync(fd,'ordinary external writer\n',0,'utf8');fsyncSync(fd);closeSync(fd);fd=-1
   expect(readFileSync(join(qdir,'base.txt'),'utf8')).toBe('ordinary external writer\n');wrote=true
  }
  return gitRun(cwd,args,...rest)
 }
 try {
  const out=await runBranchGate({r:s.r,base:s.ud,git,runGate:async cwd=>{dir=cwd;fd=openSync(join(cwd,'base.txt'),'r+');return {ok:true,output:'green',settled:true}}})
  expect(wrote).toBe(true);expect(qdir).not.toBe(dir)
  // A later write need not invalidate the earlier green gate under ruling 3. It must survive cleanup.
  expect(out.ok).toBe(true)
  const trash=join(s.ud,'lane-integration-trash');const copies=existsSync(trash)?readdirSync(trash).filter(n=>!n.endsWith('.git-admin')).map(n=>join(trash,n)):[]
  const found=[dir,qdir,...copies].find(p=>existsSync(join(p,'base.txt')))
  expect(found,'quarantine must not permanently delete an ordinary external tracked edit').toBeTruthy()
  expect(copies,'S4 r7 (Lena T.): the bytes are in the Trash copy').toContain(found)
  if(found)expect(readFileSync(join(found,'base.txt'),'utf8')).toBe('ordinary external writer\n')
 } finally {if(fd>=0)closeSync(fd)}
})
it('rollback keeps and lists the actual tree when an ordinary writer recreates the old directory',async()=>{
 const s=fixture();let original='';let quarantined='';let once=false
 const git:GitRun=async(cwd,args,...rest)=>{
  const out=await gitRun(cwd,args,...rest)
  if(out.ok&&args[0]==='worktree'&&args[1]==='move'&&!once){
   once=true;original=args[2];quarantined=args[3]
   mkdirSync(original);writeFileSync(join(original,'human.txt'),'new work at old path\n')
   writeFileSync(join(quarantined,'base.txt'),'edit requiring quarantine rollback\n')
  }
  return out
 }
 const out=await runBranchGate({r:s.r,base:s.ud,git,runGate:async()=>({ok:true,output:'green',settled:true})})
 expect(once).toBe(true);expect(out.summary).toMatch(/kept/)
 expect(readFileSync(join(original,'human.txt'),'utf8')).toBe('new work at old path\n')
 const nested=join(original,basename(quarantined))
 // S4 r7 re-expression (the agent's ruling 2): the old path exists again, so there is no rollback: the tree stays in quarantine.
 expect(existsSync(nested),'never moved back into a folder recreated at the old path').toBe(false)
 expect(readFileSync(join(quarantined,'base.txt'),'utf8')).toBe('edit requiring quarantine rollback\n')
 const listed=listKeptIntegrationTrees(s.ud)
 console.info('rollback observation',JSON.stringify({original,quarantined,nested,listed,summary:out.summary}))
 expect(listed.some(k=>existsSync(join(k.tree,'base.txt'))),'the listing must point to the retained integration tree, not its new parent folder').toBe(true)
})
