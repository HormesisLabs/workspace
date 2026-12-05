import { afterAll, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { gitRun, type GitRun } from '../worker-trees/host'
import { mergeLaneBranch, mergeInCheckout } from './branch'
import { newLane } from './machine'
import type { LaneRecord } from './schema'
const root = realpathSync(mkdtempSync(join(tmpdir(), 'quill-s5-r2-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: hermeticEnv(process.env, {}) }).trim()
let n = 0
function fixture() {
 const main=join(root,`repo-${n++}`); mkdirSync(main)
 g(main,'init','-q','-b','main');g(main,'config','user.name','Probe');g(main,'config','user.email','probe@example.invalid')
 for(const f of ['a','b','c']) writeFileSync(join(main,f),`${f} original\n`)
 g(main,'add','.');g(main,'commit','-qm','initial');const initial=g(main,'rev-parse','HEAD')
 g(main,'checkout','-qb','worker');writeFileSync(join(main,'b'),'worker content\n');g(main,'commit','-qam','candidate')
 const head=g(main,'rev-parse','HEAD');g(main,'checkout','-q','main')
 const r: LaneRecord={...newLane({id:`probe-${n}`,title:'Independent merge probe',project:'p',release:null,owner:{paneId:'author',sessionId:'a',name:'Author'},reviewer:{paneId:'reviewer',sessionId:'r',name:'Reviewer'},integrator:{paneId:'integrator',sessionId:'i',name:'Integrator'},lead:{paneId:'lead',sessionId:'l',name:'Lead'},base:main,baseSha:initial,brief:'/brief.md',gate:''},1),state:'passed',artifacts:{patch:null,sha:head,report:'/report.md',review:'/review.md',branch:{name:'worker',head,main,baseBranch:'main'}},gateResult:{ok:true,summary:'merged gate passed',at:1,durationMs:1}}
 const merge=(git:GitRun=gitRun)=>mergeLaneBranch({r,base:join(root,`ud-${n++}`),git})
 return {main,initial,head,r,merge,human: (git:GitRun=gitRun)=>mergeInCheckout({r,git})}
}
for(const filename of [' leading.txt','café.txt'])it(`human merge preserves ignored collision at ${JSON.stringify(filename)}`,async()=>{
 const s=fixture();g(s.main,'config','core.quotePath','true');writeFileSync(join(s.main,'.git/info/exclude'),filename+'\n')
 g(s.main,'checkout','-q','worker');writeFileSync(join(s.main,filename),'worker default');g(s.main,'add','-f','--',filename);g(s.main,'commit','-qm','add ignored path')
 s.r.artifacts.branch!.head=g(s.main,'rev-parse','HEAD');s.r.artifacts.sha=s.r.artifacts.branch!.head;g(s.main,'checkout','-q','main');writeFileSync(join(s.main,filename),'UNIQUE_USER_WORK')
 await s.human()
 expect(readFileSync(join(s.main,filename),'utf8'),'ignored user bytes must survive').toBe('UNIQUE_USER_WORK')
})
it('human merge preserves an ignored file arriving after the added-path check',async()=>{
 const s=fixture();writeFileSync(join(s.main,'.git/info/exclude'),'private.txt\n');g(s.main,'checkout','-q','worker');writeFileSync(join(s.main,'private.txt'),'worker default');g(s.main,'add','-f','private.txt');g(s.main,'commit','-qm','add default');s.r.artifacts.branch!.head=g(s.main,'rev-parse','HEAD');g(s.main,'checkout','-q','main')
 let injected=false;const git:GitRun=async(cwd,args,t)=>{if(args.includes('--no-autostash')&&cwd===s.main){injected=true;writeFileSync(join(s.main,'private.txt'),'LATE_USER_WORK')}return gitRun(cwd,args,t)}
 await s.human(git);expect(injected).toBe(true);expect(readFileSync(join(s.main,'private.txt'),'utf8'),'late ignored user bytes must survive').toBe('LATE_USER_WORK')
})
// S5a r3 (the agent's ruling): a branch switch at the instant of the human's own click cannot be made atomic with git.
// Re-expressed as "detected and reported": the merge is not claimed, the base is unchanged, and the error names the
// branch it landed on and the exact undo. Workspace does not undo it by itself.
it('human merge onto a branch switched after the last HEAD read is detected and reported, never claimed',async()=>{
 const s=fixture();let switched=false
 const git:GitRun=async(cwd,args,t)=>{if(args.includes('--no-autostash')&&cwd===s.main){switched=true;g(s.main,'checkout','-qb','human')}return gitRun(cwd,args,t)}
 const out=await s.human(git);expect(switched).toBe(true);expect(out.ok).toBe(false)
 expect(g(s.main,'rev-parse','main'),'the base must be unchanged').toBe(s.initial)
 if(!out.ok){expect(out.error).toContain('the merge landed on human, not on main');expect(out.error).toContain('reset --merge ORIG_HEAD')}
 expect(g(s.main,'rev-parse','human^2'),'not undone by Workspace: the human sees it and undoes it').toBe(s.head)
})
it('human merge must not abort a foreign operation started after preflight',async()=>{
 const s=fixture();g(s.main,'checkout','-qb','other');writeFileSync(join(s.main,'c'),'other side');g(s.main,'commit','-qam','other');g(s.main,'checkout','-q','main');writeFileSync(join(s.main,'c'),'main side');g(s.main,'commit','-qam','main side')
 let injected=false;const git:GitRun=async(cwd,args,t)=>{if(args.includes('--no-autostash')&&cwd===s.main){injected=true;try{g(s.main,'merge','other')}catch{/* real expected conflict */}writeFileSync(join(s.main,'c'),'UNIQUE_MANUAL_RESOLUTION');g(s.main,'add','c')}return gitRun(cwd,args,t)}
 const out=await s.human(git);expect(injected).toBe(true);expect(out.ok).toBe(false)
 expect(readFileSync(join(s.main,'c'),'utf8'),'a newly appearing MERGE_HEAD is not proof this call owns it').toBe('UNIQUE_MANUAL_RESOLUTION')
})
// S5a r4 (the agent's ruling on Quill's r3 F2: no reverse CAS, report honestly) supersedes this r2 probe's "refuse":
// git cannot make "nobody checks it out" and the ref move one step, and putting the ref back left the index holding
// the merge. Re-expressed as "never silent": the reviewed merge stays, and the result names the checkout and what it
// may need. (Here the checkout was made at the old tip, so its working tree is the one the note asks to refresh.)
it('agent CAS on a base checked out after its last holder read: the merge stays and is reported, never silently',async()=>{
 const s=fixture();g(s.main,'checkout','-qb','human');let checkedOut=false
 const git:GitRun=async(cwd,args,t)=>{if(args[0]==='update-ref'){checkedOut=true;g(s.main,'checkout','-q','main')}return gitRun(cwd,args,t)}
 const out=await s.merge(git);expect(checkedOut).toBe(true)
 expect(out.ok).toBe(true)
 expect(g(s.main,'rev-parse','main^2')).toBe(s.head)
 // 435 S5a r7 (ruling E): the note names no path.
 if(out.ok){expect(out.note,'a base taken mid-merge is never reported as a plain success').toContain('main was checked out during the merge: ');expect(out.note).not.toContain(s.main)}
 // S5a r5 (the agent): the note gives no command built from paths; it says what happened and where to look. The checkout
 // made at the old tip does show the difference git status is pointed at.
 expect(g(s.main,'status','--porcelain')).not.toBe('')
 if(out.ok){expect(out.note).toContain('Run git status in that checkout to see the difference.');expect(out.note).not.toMatch(/checkout HEAD --|git -C /)}
})
it('human path refuses unrelated dirty work and failed inspection without stashing',async()=>{
 const s=fixture();g(s.main,'config','merge.autostash','true');writeFileSync(join(s.main,'a'),'HUMAN_WORK')
 let output='';const git:GitRun=async(...a)=>{const r=await gitRun(...a);output+=r.out+r.err;return r}
 expect((await s.human(git)).ok).toBe(false);expect(readFileSync(join(s.main,'a'),'utf8')).toBe('HUMAN_WORK');expect(output).not.toContain('Created autostash')
 const fail:GitRun=async(cwd,args,t)=>args[0]==='worktree'&&args[1]==='list'?{ok:false,out:'',err:'synthetic read failure'}:gitRun(cwd,args,t)
 expect((await s.human(fail)).ok).toBe(false);expect(g(s.main,'rev-parse','main')).toBe(s.initial)
})
it('human path preserves a preexisting merge and its staged resolution',async()=>{
 const s=fixture();g(s.main,'checkout','-qb','other');writeFileSync(join(s.main,'c'),'other');g(s.main,'commit','-qam','other');g(s.main,'checkout','-q','main');writeFileSync(join(s.main,'c'),'main');g(s.main,'commit','-qam','main');try{g(s.main,'merge','other')}catch{/* conflict */}writeFileSync(join(s.main,'c'),'RESOLUTION');g(s.main,'add','c')
 const before=g(s.main,'rev-parse','MERGE_HEAD');expect((await s.human()).ok).toBe(false);expect(g(s.main,'rev-parse','MERGE_HEAD')).toBe(before);expect(readFileSync(join(s.main,'c'),'utf8')).toBe('RESOLUTION')
})
it('agent cannot merge the checked-out base; detached merge pins the reviewed parent',async()=>{
 const s=fixture();expect(await s.merge()).toMatchObject({ok:false,kind:'ready'});expect(g(s.main,'rev-parse','main')).toBe(s.initial)
 g(s.main,'checkout','-qb','human');const calls:string[][]=[];const git:GitRun=async(cwd,args,t)=>{calls.push(args);return gitRun(cwd,args,t)}
 expect((await s.merge(git)).ok).toBe(true);expect(g(s.main,'rev-parse','main^2')).toBe(s.head);expect(g(s.main,'rev-parse','HEAD')).toBe(s.initial);expect(calls.some(a=>a[0]==='push')).toBe(false)
})
