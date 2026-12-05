import { afterAll, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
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
it('refuses a human base rewind while the merge commit is being built',async()=>{
 const s=fixture();writeFileSync(join(s.main,'a'),'NEW BASE CONTENT\n');g(s.main,'commit','-qam','base advanced');const tip=g(s.main,'rev-parse','HEAD');let reset=false
 const git:GitRun=async(cwd,args,t)=>{const out=await gitRun(cwd,args,t);if(out.ok&&args.includes('commit-tree')&&!reset){g(s.main,'reset','--hard',s.initial);reset=true}return out}
 const out=await s.human(git)
 expect(reset).toBe(true);expect(tip).not.toBe(s.initial)
 expect.soft(out.ok,'a clean rewind of the captured base is still a concurrent base change').toBe(false)
 expect(g(s.main,'rev-parse','HEAD'),'the human rewind must not be silently undone').toBe(s.initial)
})
it('agent CAS refuses an ordinary base advance while the merge is being built',async()=>{
 const s=fixture();g(s.main,'checkout','-qb','other');let moved=''
 const git:GitRun=async(cwd,args,t)=>{const out=await gitRun(cwd,args,t);if(out.ok&&args.includes('commit-tree')&&!moved){moved=g(s.main,'commit-tree',g(s.main,'rev-parse','main^{tree}'),'-p',s.initial,'-m','human advance');g(s.main,'update-ref','refs/heads/main',moved,s.initial)}return out}
 const out=await s.merge(git)
 expect(moved).not.toBe('');expect(out.ok).toBe(false);expect(g(s.main,'rev-parse','main')).toBe(moved)
})
