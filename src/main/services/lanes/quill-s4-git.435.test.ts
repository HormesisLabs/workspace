import {afterAll,expect,it} from 'vitest'
import {execFileSync,spawnSync} from 'child_process'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,realpathSync,rmSync,renameSync,symlinkSync,existsSync} from 'fs'
import {tmpdir} from 'os'
import {join} from 'path'
import {hermeticEnv} from '../../../shared/hermetic-env'
import {gitRun,type GitRun} from '../worker-trees/host'
import {runBranchGate} from './branch'
import {newLane} from './machine'
const root=realpathSync(mkdtempSync(join(tmpdir(),'quill-s4-')));let n=0
afterAll(()=>rmSync(root,{recursive:true,force:true}))
const g=(cwd:string,...args:string[])=>execFileSync('git',['-c','user.name=Quill','-c','user.email=quill@example.invalid',...args],{cwd,encoding:'utf8',env:hermeticEnv(process.env,{})}).trim()
function fixture(){
 const main=join(root,'repo'+n++);mkdirSync(main);g(main,'init','-q','-b','main');writeFileSync(join(main,'base.txt'),'base\n');g(main,'add','.');g(main,'commit','-qm','base');const base=g(main,'rev-parse','HEAD')
 g(main,'checkout','-qb','worker');writeFileSync(join(main,'worker.txt'),'pinned\n');g(main,'add','.');g(main,'commit','-qm','worker');const head=g(main,'rev-parse','HEAD');g(main,'checkout','-q','main')
 const r=newLane({id:'q/git'+n,title:'probe',project:null,release:null,owner:{paneId:'o',sessionId:'o',name:'o'},reviewer:{paneId:'r',sessionId:'r',name:'r'},integrator:null,base:main,baseSha:null,brief:'/brief',gate:'probe'},1)
 r.artifacts={...r.artifacts,sha:head,branch:{name:'worker',head,main,baseBranch:'main'}}
 return {main,head,base,r,ud:join(root,'ud'+n)}
}
it('pins the delivered commit even after the worker ref moves; tests current main in a detached tree',async()=>{
 const s=fixture();g(s.main,'checkout','-q','worker');writeFileSync(join(s.main,'worker.txt'),'later\n');g(s.main,'commit','-qam','later');g(s.main,'checkout','-q','main');writeFileSync(join(s.main,'base.txt'),'current\n');g(s.main,'commit','-qam','moved base');const tip=g(s.main,'rev-parse','HEAD');writeFileSync(join(s.main,'human.txt'),'unsaved')
 const out=await runBranchGate({r:s.r,base:s.ud,git:gitRun,runGate:async cwd=>{
 // 435 S4 r3 (the agent, ruling B): the gate runs on M, the merge built from objects: HEAD is M, whose parents are the
 // current tip and the pinned commit (it was the tip itself while the merge was left uncommitted in the tree).
 expect(cwd).not.toBe(s.main);expect(g(cwd,'rev-parse','HEAD^1')).toBe(tip);expect(g(cwd,'rev-parse','HEAD^2')).toBe(s.head);expect(readFileSync(join(cwd,'base.txt'),'utf8')).toBe('current\n');expect(readFileSync(join(cwd,'worker.txt'),'utf8')).toBe('pinned\n');return {ok:true,output:'tested exact merged tree'}
 }})
 expect(out.ok).toBe(true);expect(g(s.main,'rev-parse','HEAD')).toBe(tip);expect(readFileSync(join(s.main,'human.txt'),'utf8')).toBe('unsaved')
})
it('refuses a tracked dirty integration tree instead of certifying a different snapshot',async()=>{
 const s=fixture();let gateRan=false
 const git:GitRun=async(cwd,args,...rest)=>{const r=await gitRun(cwd,args,...rest);if(r.ok&&args[0]==='worktree'&&args[1]==='add')writeFileSync(join(args[3],'base.txt'),'unexpected external edit\n');return r}
 const out=await runBranchGate({r:s.r,base:s.ud,git,runGate:async cwd=>{gateRan=true;expect(readFileSync(join(cwd,'base.txt'),'utf8')).toBe('unexpected external edit\n');return {ok:true,output:'tests passed on unreviewed edits'}}})
 expect(out.ok,'a dirty checkout is not the merged snapshot being certified').toBe(false);expect(gateRan).toBe(false)
})
it('does not abort a human merge when the integration path is replaced by a symlink',async()=>{
 const s=fixture();g(s.main,'checkout','-qb','conflict');writeFileSync(join(s.main,'base.txt'),'theirs\n');g(s.main,'commit','-qam','theirs');g(s.main,'checkout','-q','main');writeFileSync(join(s.main,'base.txt'),'ours\n');g(s.main,'commit','-qam','ours')
 try{g(s.main,'merge','conflict')}catch{}
 const mergeHead=g(s.main,'rev-parse','MERGE_HEAD');writeFileSync(join(s.main,'base.txt'),'human conflict resolution\n')
 let link='';let saved=''
 try{
 await runBranchGate({r:s.r,base:s.ud,git:gitRun,runGate:async cwd=>{saved=cwd+'-saved';renameSync(cwd,saved);symlinkSync(s.main,cwd,'dir');link=cwd;return {ok:true,output:'done'}}})
 expect(readFileSync(join(s.main,'base.txt'),'utf8'),'cleanup must not abort the human merge through a replaced path').toBe('human conflict resolution\n')
 expect(g(s.main,'rev-parse','MERGE_HEAD')).toBe(mergeHead)
 }finally{if(link&&existsSync(link))rmSync(link,{force:true});if(saved&&existsSync(saved))rmSync(saved,{recursive:true,force:true})}
})

// 435 S4 r2 (the agent, ruling 4): no shell command with a path is generated anywhere, so this case is re-expressed: the
// summary names what to compare in words (branch, short sha, base branch), and those words address the exact commit.
it('names what to compare in words, with no shell command, for an ordinary repository path containing spaces',async()=>{
 const s=fixture();const main=s.main+' with spaces';renameSync(s.main,main)
 s.r.base=main;s.r.artifacts.branch!.main=main
 const out=await runBranchGate({r:s.r,base:s.ud,git:gitRun,runGate:async()=>({ok:true,output:''})})
 expect(out.ok).toBe(true)
 expect(out.summary,'no path and no shell command in the summary').not.toContain(main)
 expect(out.summary).not.toMatch(/git -C|Diff: /)
 const words=/compare branch (\S+) at ([0-9a-f]{12}) with (\S+)\./.exec(out.summary)
 expect(words?.slice(1)).toEqual(['worker',s.head.slice(0,12),'main'])
 const result=spawnSync('git',['-C',main,'diff',`${words![3]}...${words![2]}`],{encoding:'utf8',env:hermeticEnv(process.env,{})})
 expect(result.status,'the named commit is the exact pinned one: '+result.stderr).toBe(0)
 expect(result.stdout).toContain('pinned')
})
