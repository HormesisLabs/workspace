import {afterAll,expect,it} from 'vitest'
import {execFileSync} from 'child_process'
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync,utimesSync,readdirSync} from 'fs'
import {tmpdir} from 'os'
import {join} from 'path'
import {hermeticEnv} from '../../../shared/hermetic-env'
import {gitRun,workerTree,type GitRun} from './host'
import {prepareTree} from './deps'
import {cleanUpTree,previewCleanUp} from './sweep'
const root=realpathSync(mkdtempSync(join(tmpdir(),'quill-s3-r7-')))
afterAll(()=>rmSync(root,{recursive:true,force:true}))
const g=(cwd:string,...args:string[])=>execFileSync('git',['-c','user.name=Probe','-c','user.email=probe@example.invalid',...args],{cwd,encoding:'utf8',env:hermeticEnv(process.env,{})}).trim()
let n=0
async function fixture(deps=false){
 const home=join(root,String(n++));mkdirSync(home);const main=join(home,'main'),base=join(home,'ud');mkdirSync(main)
 g(main,'init','-qb','main');writeFileSync(join(main,'tracked'),'base');writeFileSync(join(main,'.gitignore'),'.env\nprivate/\nnode_modules/\n');writeFileSync(join(main,'package-lock.json'),'same');g(main,'add','.');g(main,'commit','-qm','base')
 if(deps){mkdirSync(join(main,'node_modules'));writeFileSync(join(main,'node_modules/payload'),'ORIGINAL')}
 const spawn=async()=>{
  const out=await workerTree({cwd:main,projectId:'p',label:'probe',unique:'same-identity',base,pressure:()=> 'ok',now:()=>1,kind:'claude',isolate:true,lead:false,sideRole:false,resume:false,spawnedByAgent:true,prepare:async(i)=>{
   const r=await prepareTree(i)
   if(deps)utimesSync(join(i.tree,'node_modules/payload'),1000000,1000000)
   return r
  }})
  if(out.isolation?.mode!=='tree')throw Error('fixture did not create tree')
  return out.isolation
 }
 // S3 r4 (the agent: cleanup moves the tree to the Trash): each fixture has a Trash of its own; the probes that assumed a
 // deletion are re-expressed as "nothing is permanently deleted": the work is in the Trash, recoverable.
 const trash=join(home,'Trash');mkdirSync(trash)
 const tree=await spawn();const input={base,git:gitRun,now:()=>10000000,paneCwds:()=>[] as string[],trash}
 const preview=()=>previewCleanUp({...input,tree:tree.tree})
 return {main,base,tree,input,preview,spawn}
}

const objectPresent=(repo:string,sha:string)=>{try{g(repo,'cat-file','-e',sha);return true}catch{return false}}
// S3 r8 (the agent: compare against what was pinned, not before/after): r8 reads no `ls-files -s` snapshots any more, so
// his hook points are re-expressed on the reads r8 makes. Same A→B→A: A staged after the last status, B staged just
// before the pins' `write-tree` (so the pins capture B), A staged again at the pins' reflog read. His assertions are
// unchanged: either the tree is kept, or the moved A index stays recoverable.
it('pins the index version actually moved even when staging goes A to B to A',async()=>{
 const f=await fixture();const p=await f.preview();let a='',b='',reads=0
 const git:GitRun=async(cwd,args,t)=>{
  if(args[0]==='write-tree'&&++reads===1){
   writeFileSync(join(f.tree.tree,'tracked'),'UNIQUE_B_STAGED');g(f.tree.tree,'add','tracked');b=g(f.tree.tree,'rev-parse',':tracked')
  }
  const result=await gitRun(cwd,args,t)
  if(args[0]==='status'&&args.includes('--ignored=traditional')){
   writeFileSync(join(f.tree.tree,'tracked'),'UNIQUE_A_STAGED');g(f.tree.tree,'add','tracked');a=g(f.tree.tree,'rev-parse',':tracked');writeFileSync(join(f.tree.tree,'tracked'),'WORK_COPY')
  }
  if(args[0]==='reflog'&&args[1]==='show'){
   writeFileSync(join(f.tree.tree,'tracked'),'UNIQUE_A_STAGED');g(f.tree.tree,'add','tracked');writeFileSync(join(f.tree.tree,'tracked'),'WORK_COPY')
   g(f.main,'prune','--expire','now');expect(objectPresent(f.main,a),'registered A index protects its blob').toBe(true)
  }
  return result
 }
 const moved=await cleanUpTree({...f.input,git,tree:f.tree.tree,token:p!.token!});expect(b).not.toBe('');expect(a).not.toBe(b)
 if(!moved.ok){expect(existsSync(f.tree.tree)).toBe(true);return}
 expect(readFileSync(join(moved.adminMovedTo,'index')).includes(Buffer.from(a,'hex'))).toBe(true)
 const pin=moved.pinnedRefs!.find(x=>x.endsWith('/index'))!;expect(g(f.main,'rev-parse',pin+':tracked'),'recovery commit captured B, not A').toBe(b)
 g(f.main,'prune','--expire','now')
 expect(objectPresent(f.main,a),'the pinned B index must not leave the moved A index unrecoverable').toBe(true)
})
// r8: "after the pins" is the second (final) `write-tree`, and the last read is the second reflog read.
it.each(['index-after-last-read','index-after-final-write-tree','reflog-after-pins','head-after-pins','unreadable-staged-snapshot'])('keeps the tree for %s',async(mode)=>{
 const f=await fixture();const p=await f.preview();let reads=0,logs=0,changed=false
 const git:GitRun=async(cwd,args,t)=>{
  if(args[0]==='write-tree'&&mode==='unreadable-staged-snapshot'&&++reads===2){changed=true;return {ok:false,out:'',err:'injected read failure'}}
  const result=await gitRun(cwd,args,t)
  if(mode==='index-after-last-read'&&args[0]==='reflog'&&args[1]==='show'&&++logs===2){writeFileSync(join(f.tree.tree,'tracked'),'LAST_READ_RACE');g(f.tree.tree,'add','tracked');changed=true}
  if(mode!=='index-after-last-read'&&mode!=='unreadable-staged-snapshot'&&args[0]==='write-tree'&&++reads===2){
   if(mode==='index-after-final-write-tree'){writeFileSync(join(f.tree.tree,'tracked'),'LAST_READ_RACE');g(f.tree.tree,'add','tracked')}
   else if(mode==='head-after-pins'){g(f.main,'branch','other-head',f.tree.branch);g(f.tree.tree,'symbolic-ref','HEAD','refs/heads/other-head')}
   else {g(f.tree.tree,'reflog','delete','--rewrite','HEAD@{0}')}
   changed=true
  }return result
 }
 const out=await cleanUpTree({...f.input,git,tree:f.tree.tree,token:p!.token!});expect(changed).toBe(true);expect(out.ok).toBe(false)
 if(!out.ok)expect(out.reason).toMatch(/git state.*(changed|could not be read)/)
 expect(existsSync(f.tree.tree)).toBe(true);expect(readdirSync(f.input.trash)).toEqual([])
})
