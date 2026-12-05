import { afterAll, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, renameSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { gitRun, type GitRun } from '../worker-trees/host'
import { mergeLaneBranch, mergeInCheckout } from './branch'
import { newLane } from './machine'
import type { LaneRecord } from './schema'
const root = realpathSync(mkdtempSync(join(tmpdir(), 'quill-s5-r3-')))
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
// S5a r4 (the agent: no reverse CAS): a base checked out after the forward update-ref keeps the reviewed merge, and the
// result says so honestly. Re-expressed from "rolled back to the old tip": his safety assertion is unchanged (the
// newly checked out base must have no merge changes staged in it).
it('agent rollback leaves a newly checked out base index consistent with its HEAD',async()=>{
 const s=fixture();g(s.main,'checkout','-qb','human');let checked=false
 const git:GitRun=async(cwd,args,t)=>{const r=await gitRun(cwd,args,t);if(args[0]==='update-ref'&&!checked){checked=true;g(s.main,'checkout','-q','main')}return r}
 const out=await s.merge(git);expect(checked).toBe(true);expect(out.ok).toBe(true);expect(g(s.main,'rev-parse','main^2')).toBe(s.head)
 // 435 S5a r7 (ruling E): the note names no path; the checkout is in words.
 if(out.ok){expect(out.note).toContain('main was checked out during the merge: ');expect(out.note).not.toContain(s.main)}
 expect(g(s.main,'status','--porcelain'),'ref rollback must not leave merge changes staged in the human checkout').toBe('')
})
for(const staged of [false,true])// 435 S5a r7: the merge is built from objects now (commit-tree, no integration tree); the late edit lands while it is made.
it(`human rechecks unrelated ${staged?'staged':'unstaged'} edits after preparing its integration tree`,async()=>{
 const s=fixture();let edited=false
 const git:GitRun=async(cwd,args,t)=>{const r=await gitRun(cwd,args,t);if(args.includes('commit-tree')&&!edited){writeFileSync(join(s.main,'a'),'LATE_HUMAN_WORK');if(staged)g(s.main,'add','a');edited=true}return r}
 const out=await s.human(git);expect(edited).toBe(true);expect(readFileSync(join(s.main,'a'),'utf8')).toBe('LATE_HUMAN_WORK')
 expect(out.ok,'dirty checkout must be refused again after awaited integration work').toBe(false)
 expect(g(s.main,'rev-parse','main')).toBe(s.initial)
})
it('fast-forward refuses a late ignored path containing a newline without losing bytes',async()=>{
 const s=fixture();const name='private\nfile';g(s.main,'checkout','-q','worker');writeFileSync(join(s.main,name),'worker');g(s.main,'add','--',name);g(s.main,'commit','-qm','newline path');s.r.artifacts.branch!.head=g(s.main,'rev-parse','HEAD');g(s.main,'checkout','-q','main');writeFileSync(join(s.main,'.git/info/exclude'),'private*\n*file\n');let edited=false
 const git:GitRun=async(cwd,args,t)=>{if(cwd===s.main&&args.includes('--ff-only')){writeFileSync(join(s.main,name),'PRIVATE_BYTES');edited=true}return gitRun(cwd,args,t)}
 const out=await s.human(git);expect(edited).toBe(true);expect(out.ok).toBe(false);expect(readFileSync(join(s.main,name),'utf8')).toBe('PRIVATE_BYTES')
})
it('human integration cleanup must not prune another missing worktree index',async()=>{
 const s=fixture();const other=join(root,'missing-other-'+n++);g(s.main,'worktree','add','-qb','other-human',other)
 writeFileSync(join(other,'a'),'UNIQUE_STAGED_OTHER');g(other,'add','a');writeFileSync(join(other,'a'),'DIFFERENT_WORKING_BYTES')
 const index=g(other,'rev-parse','--git-path','index'),before=readFileSync(index);renameSync(other,other+'-parked')
 const out=await s.human();expect(out.ok).toBe(true)
 expect(existsSync(index),'integration cleanup must not erase unrelated worktree administrative data').toBe(true)
 expect(readFileSync(index)).toEqual(before)
})
