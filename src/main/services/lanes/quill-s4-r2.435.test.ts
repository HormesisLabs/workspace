import {afterAll,expect,it} from 'vitest'
import {execFileSync} from 'child_process'
import {mkdtempSync,mkdirSync,writeFileSync,realpathSync,rmSync,existsSync} from 'fs'
import {tmpdir} from 'os'
import {join} from 'path'
import {hermeticEnv} from '../../../shared/hermetic-env'
import {gitRun,type GitRun} from '../worker-trees/host'
import {runBranchGate} from './branch'
import {newLane} from './machine'
const root=realpathSync(mkdtempSync(join(tmpdir(),'quill-s4-r2-')));let n=0
afterAll(()=>rmSync(root,{recursive:true,force:true}))
const g=(cwd:string,...args:string[])=>execFileSync('git',['-c','user.name=Q','-c','user.email=q@example.invalid',...args],{cwd,encoding:'utf8',env:hermeticEnv(process.env,{})}).trim()
function fixture(){const main=join(root,'repo'+n++);mkdirSync(main);g(main,'init','-q','-b','main');writeFileSync(join(main,'base.txt'),'base\n');g(main,'add','.');g(main,'commit','-qm','base');g(main,'checkout','-qb','worker');writeFileSync(join(main,'worker.txt'),'worker\n');g(main,'add','.');g(main,'commit','-qm','worker');const head=g(main,'rev-parse','HEAD');g(main,'checkout','-q','main');const r=newLane({id:'q/new'+n,title:'probe',project:null,release:null,owner:{paneId:'o',sessionId:'o',name:'o'},reviewer:{paneId:'r',sessionId:'r',name:'r'},integrator:null,base:main,baseSha:null,brief:'/b',gate:'probe'},1);r.artifacts={...r.artifacts,sha:head,branch:{name:'worker',head,main,baseBranch:'main'}};return {main,head,r,ud:join(root,'ud'+n)}}
it('does not certify a tracked edit staged between the final write-tree and diff checks',async()=>{
 const s=fixture();let writes=0;let changed=false
 const git:GitRun=async(cwd,args,...rest)=>{const out=await gitRun(cwd,args,...rest);if(out.ok&&args.includes('write-tree')&&++writes===3){writeFileSync(join(cwd,'base.txt'),'changed after index proof\n');g(cwd,'add','base.txt');changed=true}return out}
 const out=await runBranchGate({r:s.r,base:s.ud,git,runGate:async()=>({ok:true,output:'green'})})
 expect(changed).toBe(true)
 expect(out.ok,'the final index and working files no longer hold the expected merge').toBe(false)
})
it('cleans its unchanged scratch tree when a gate throws',async()=>{
 const s=fixture();let dir=''
 await expect(runBranchGate({r:s.r,base:s.ud,git:gitRun,runGate:async cwd=>{dir=cwd;throw Error('quill thrown gate')}})).rejects.toThrow('quill thrown gate')
 expect(dir).not.toBe('')
 expect(existsSync(dir),'an exception must not skip owned-tree cleanup').toBe(false)
 expect(g(s.main,'worktree','list','--porcelain')).not.toContain(dir)
})
it('does not claim successful cleanup when git refuses to remove the scratch tree',async()=>{
 const s=fixture();let dir=''
 const git:GitRun=async(cwd,args,...rest)=>{if((args[0]==='worktree'&&args[1]==='remove')||(args[0]==='update-ref'&&args.some(x=>x.startsWith('refs/hw-trash/'))))return {ok:false,out:'',err:'simulated busy worktree'};return gitRun(cwd,args,...rest)}
 const out=await runBranchGate({r:s.r,base:s.ud,git,runGate:async cwd=>{dir=cwd;return {ok:true,output:'green'}}})
 expect(existsSync(dir)).toBe(true)
 expect(out.summary,'a kept tree must be reported when removal failed').toMatch(/kept|could not remove|cleanup failed/i)
})

it('keeps filesystem paths out of generated diagnostic prose under ruling 4',async()=>{
 const s=fixture();let attempted=''
 const git:GitRun=async(cwd,args,...rest)=>{if(args[0]==='worktree'&&args[1]==='add'){attempted=args[3];return {ok:false,out:'',err:`fatal: cannot create '${attempted}'`}}return gitRun(cwd,args,...rest)}
 const out=await runBranchGate({r:s.r,base:s.ud,git,runGate:async()=>({ok:true,output:'green'})})
 expect(out.ok).toBe(false);expect(attempted).not.toBe('')
 expect(out.summary,'generated error prose must not expose the integration filesystem path').not.toContain(attempted)
})

it('refuses a newly created tree whose gitdir pointer was redirected to the human checkout',async()=>{
 const s=fixture();let touchedHuman=false
 const git:GitRun=async(cwd,args,...rest)=>{const out=await gitRun(cwd,args,...rest);if(out.ok&&args[0]==='worktree'&&args[1]==='add')writeFileSync(join(args[3],'.git'),`gitdir: ${join(s.main,'.git')}\n`);return out}
 const out=await runBranchGate({r:s.r,base:s.ud,git,runGate:async()=>{touchedHuman=existsSync(join(s.main,'.git','MERGE_HEAD'));return {ok:true,output:'green'}}})
 expect.soft(touchedHuman,'integration must not start a merge in the human checkout gitdir').toBe(false)
 expect(out.ok,'a foreign gitdir must not be accepted as Workspace own integration gitdir').toBe(false)
})
