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
it.each(['odd$(printf EXPANDED)', 'deleted-path'])('the post-CAS repair command handles %s exactly',async(name)=>{
 const s=fixture()
 if(name==='deleted-path'){
  g(s.main,'checkout','-q','main');writeFileSync(join(s.main,name),'base');g(s.main,'add','--',name);g(s.main,'commit','-qm','base path')
  g(s.main,'checkout','-q','worker');g(s.main,'merge','--no-edit','main');g(s.main,'rm','--',name);g(s.main,'commit','-qm','remove path')
 }else{
  g(s.main,'checkout','-q','worker');writeFileSync(join(s.main,name),'candidate');g(s.main,'add','--',name);g(s.main,'commit','-qm','odd path')
 }
 s.r.artifacts.branch!.head=g(s.main,'rev-parse','HEAD');s.r.artifacts.sha=s.r.artifacts.branch!.head
 g(s.main,'checkout','-qb','human','main');let taken=false
 const git:GitRun=async(cwd,args,t)=>{if(args[0]==='update-ref'&&!taken){g(s.main,'checkout','-q','main');taken=true}return gitRun(cwd,args,t)}
 const out=await s.merge(git);expect(taken).toBe(true);expect(out.ok).toBe(true)
 if(!out.ok)throw Error('merge refused')
 // S5a r5 (the agent: drop the generated repair command; no shell text built from paths). Re-expressed: the note offers
 // no command at all, so no filename (a substitution, a deletion) can turn it into something that runs or fails; it
 // says what happened and to run git status in the checkout, and the checkout's state is the human's to decide on.
 const note=out.note!
 expect(note).toContain('Run git status in that checkout to see the difference.')
 expect(note,'no repair command is built from paths').not.toMatch(/checkout HEAD --|git -C |\$\(|`/)
 expect(note).not.toContain(name)
 // The difference git status is pointed at is there (the checkout was made at the old tip).
 expect(g(s.main,'status','--porcelain')).not.toBe('')
})
