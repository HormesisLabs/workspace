import { afterAll, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { gitRun, type GitRun } from '../worker-trees/host'
import { mergeInCheckout, mergeLaneBranch } from './branch'
import { newLane, transition } from './machine'
import type { LaneRecord } from './schema'
const root = realpathSync(mkdtempSync(join(tmpdir(), 'quill-s5-probe-')))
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
 // S5a r2 (the agent): the merge in a checkout is the human's (mergeInCheckout); probes about it call this.
 const humanMerge=(git:GitRun=gitRun)=>mergeInCheckout({r,git})
 return {main,initial,head,r,merge,humanMerge}
}
it('refuses unrelated dirty checkout before changing main',async()=>{
 const s=fixture();writeFileSync(join(s.main,'a'),'UNIQUE_EDIT\n');const out=await s.merge()
 expect(out.ok,'dirty checkout must be refused').toBe(false)
 expect(g(s.main,'rev-parse','main')).toBe(s.initial)
})
// S5a r2 (the agent's ruling): a base checked out NOWHERE is merged by the agent path in Workspace's own tree with a
// compare-and-swap ref move; the human's checkout (on `human`) is never touched. Adapted from "refused".
it('a base checked out nowhere merges without touching the human checkout on a different branch',async()=>{
 const s=fixture();g(s.main,'checkout','-qb','human');const humanTip=g(s.main,'rev-parse','HEAD');const out=await s.merge()
 expect(out.ok).toBe(true)
 expect(g(s.main,'rev-parse','main^2')).toBe(s.head);expect(g(s.main,'rev-parse','HEAD')).toBe(humanTip);expect(g(s.main,'branch','--show-current')).toBe('human')
})
it('never invokes Git autostash for human edits',async()=>{
 const s=fixture();g(s.main,'config','merge.autostash','true');writeFileSync(join(s.main,'a'),'UNIQUE_EDIT\n')
 let output='';const git:GitRun=async(...args)=>{const r=await gitRun(...args);output+=r.out+r.err;return r}
 await s.merge(git)
 expect(readFileSync(join(s.main,'a'),'utf8')).toBe('UNIQUE_EDIT\n')
 expect(output,'merge.autostash must not stash human work').not.toContain('Created autostash')
})
it('never aborts an existing human merge or discards its staged resolution',async()=>{
 const s=fixture();g(s.main,'checkout','-qb','human-conflict');writeFileSync(join(s.main,'c'),'human branch\n');g(s.main,'commit','-qam','human side');g(s.main,'checkout','-q','main')
 writeFileSync(join(s.main,'c'),'main side\n');g(s.main,'commit','-qam','main side')
 try{g(s.main,'merge','human-conflict')}catch{/* expected real conflict */}
 writeFileSync(join(s.main,'c'),'UNIQUE_MANUAL_RESOLUTION\n');g(s.main,'add','c')
 const mergeHead=g(s.main,'rev-parse','MERGE_HEAD');const out=await s.merge();expect(out.ok).toBe(false)
 expect(readFileSync(join(s.main,'c'),'utf8'),'preexisting resolution must survive').toBe('UNIQUE_MANUAL_RESOLUTION\n')
 expect(g(s.main,'rev-parse','MERGE_HEAD')).toBe(mergeHead)
})
it('does not merge into a different branch switched in after status',async()=>{
 const s=fixture();let switched=false
 const git:GitRun=async(cwd,args,timeout)=>{const r=await gitRun(cwd,args,timeout);if(args[0]==='status'&&!switched){switched=true;g(s.main,'checkout','-qb','human')}return r}
 const out=await s.humanMerge(git);expect(switched).toBe(true)
 expect(g(s.main,'rev-parse','human'),'human branch must never receive the lane merge').toBe(s.initial)
 expect(out.ok).toBe(false)
})
it('fails closed if worktree list cannot be read',async()=>{
 const s=fixture();const git:GitRun=async(cwd,args,timeout)=>args[0]==='worktree'&&args[1]==='list'?{ok:false,out:'',err:'synthetic list failure'}:gitRun(cwd,args,timeout)
 const out=await s.merge(git)
 expect(out.ok,'unknown holder must not be treated as unchecked out').toBe(false)
 expect(g(s.main,'rev-parse','main')).toBe(s.initial)
})
it('a missing integrator does not authorize an unrelated pane',()=>{
 const s=fixture();s.r.integrator=null
 expect(transition(s.r,{type:'merge',by:'stranger',commit:'e'.repeat(40)},2)).toMatchObject({ok:false,code:'not-integrator'})
})
it('author and reviewer refused even if also integrator; visible pending and stale approvals refused',()=>{
 const s=fixture()
 for(const by of ['author','reviewer']){s.r.integrator={paneId:by,sessionId:'x',name:by};expect(transition(s.r,{type:'merge',by,commit:s.head},2)).toMatchObject({ok:false,code:by==='author'?'author-cannot-merge':'reviewer-cannot-merge'})}
 s.r.integrator=null;s.r.visible=true
 expect(transition(s.r,{type:'merge',by:'lead',commit:s.head},2)).toMatchObject({ok:false,code:'judge-pending'})
 s.r.judge={cardId:'card',title:'Visible probe',choice:'Approve',round:0,verdict:'approve',at:1,comment:null}
 expect(transition(s.r,{type:'merge',by:'lead',commit:s.head},2)).toMatchObject({ok:false,code:'judge-pending'})
})
it('late branch movement cannot substitute unreviewed content and no push is invoked',async()=>{
 const s=fixture();let moved=false;const commands:string[][]=[]
 const git:GitRun=async(cwd,args,timeout)=>{commands.push([...args]);const r=await gitRun(cwd,args,timeout);if(args[0]==='worktree'&&args[1]==='list'&&!moved){moved=true;g(s.main,'update-ref','refs/heads/worker',g(s.main,'commit-tree',`${s.head}^{tree}`,'-p',s.head,'-m','unreviewed later commit'))}return r}
 const out=await s.humanMerge(git);expect(out.ok).toBe(true)
 expect(g(s.main,'rev-parse','HEAD^2')).toBe(s.head);expect(commands.some(a=>a[0]==='push')).toBe(false)
})
it('a new real merge conflict preserves main and sends the lane back to the author',async()=>{
 const s=fixture();writeFileSync(join(s.main,'b'),'main conflict\n');g(s.main,'commit','-qam','conflicting main');const before=g(s.main,'rev-parse','HEAD')
 const out=await s.humanMerge();expect(out).toMatchObject({ok:false,kind:'conflict'})
 if(out.ok) throw new Error('expected actual conflict')
 expect(out.error).toContain('conflicts in b');expect(g(s.main,'rev-parse','HEAD')).toBe(before)
 expect(g(s.main,'status','--porcelain')).toBe('')
 const changed=transition(s.r,{type:'merge-conflict',summary:out.error},2)
 expect(changed).toMatchObject({ok:true,record:{state:'failed',round:s.r.round,required:[`rebase: ${out.error}`]},effects:[{kind:'brief-owner-rebase'}]})
})
it('current visible approval permits lead merge and pending review never does',()=>{
 const s=fixture();s.r.visible=true;s.r.judge={cardId:'card',title:'Visible probe',choice:'Approve',round:s.r.round,verdict:'approve',at:1,comment:null}
 expect(transition(s.r,{type:'merge',by:'lead',commit:s.head},2)).toMatchObject({ok:true})
 s.r.state='reviewing';s.r.gateResult=null
 expect(transition(s.r,{type:'merge',by:'lead',commit:s.head},2)).toMatchObject({ok:false,code:'illegal-transition'})
 expect(transition(s.r,{type:'review',by:'reviewer',verdict:'PASS',reviewPath:'/review.md'},2)).toMatchObject({ok:false,code:'gate-pending'})
})
it('never overwrites an ignored user file when the worker starts tracking that path',async()=>{
 const s=fixture();writeFileSync(join(s.main,'.git/info/exclude'),'private.txt\n')
 g(s.main,'checkout','-q','worker');writeFileSync(join(s.main,'private.txt'),'worker default\n');g(s.main,'add','-f','private.txt');g(s.main,'commit','-qm','track default')
 const head=g(s.main,'rev-parse','HEAD');s.r.artifacts.branch!.head=head;s.r.artifacts.sha=head;g(s.main,'checkout','-q','main')
 writeFileSync(join(s.main,'private.txt'),'UNIQUE_PRIVATE_WORK\n')
 const out=await s.merge()
 expect(readFileSync(join(s.main,'private.txt'),'utf8'),'ignored human work must survive').toBe('UNIQUE_PRIVATE_WORK\n')
 expect(out.ok).toBe(false)
})
