import {afterAll,expect,it} from 'vitest'
import {execFileSync} from 'child_process'
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync,utimesSync,renameSync,chmodSync,readdirSync} from 'fs'
import {tmpdir} from 'os'
import {join,dirname} from 'path'
import {hermeticEnv} from '../../../shared/hermetic-env'
import {gitRun,workerTree,type GitRun} from './host'
import {prepareTree} from './deps'
import {cleanUpTree,previewCleanUp} from './sweep'
const root=realpathSync(mkdtempSync(join(tmpdir(),'quill-s3-r5-')))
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
it('staged-only bytes remain recoverable after normal object pruning',async()=>{
 const f=await fixture();const p=await f.preview();let blob=''
 const git:GitRun=async(cwd,args,t)=>{const r=await gitRun(cwd,args,t);if(args[0]==='status'&&args.includes('--ignored=traditional')){
  writeFileSync(join(f.tree.tree,'tracked'),'UNIQUE_STAGED_NOT_IN_ANY_COMMIT');g(f.tree.tree,'add','tracked');blob=g(f.tree.tree,'rev-parse',':tracked');g(f.main,'prune','--expire','now');expect(objectPresent(f.main,blob),'control: registered index protects blob').toBe(true);writeFileSync(join(f.tree.tree,'tracked'),'WORKING_COPY')
 }return r}
 const out=await cleanUpTree({...f.input,git,tree:f.tree.tree,token:p!.token!});expect(out.ok).toBe(true);if(!out.ok)throw Error(out.reason)
 expect(objectPresent(f.main,blob)).toBe(true)
 expect(readFileSync(join(out.adminMovedTo,'index')).includes(Buffer.from(blob,'hex'))).toBe(true)
 // Synthetic repository only: accelerate expiry to expose the reachability problem without waiting weeks.
 g(f.main,'prune','--expire','now')
 expect(objectPresent(f.main,blob),'Trash index must not become a pointer to permanently pruned staged bytes').toBe(true)
})
it('detached recovery commits stay protected after their HEAD reflog moves to Trash',async()=>{
 const f=await fixture();const commit=g(f.tree.tree,'commit-tree',g(f.tree.tree,'write-tree'),'-m','PRIVATE_DETACHED_COMMIT')
 g(f.tree.tree,'checkout','-q','--detach',commit);g(f.tree.tree,'checkout','-q',f.tree.branch)
 g(f.main,'prune','--expire','now');expect(objectPresent(f.main,commit),'control: registered HEAD reflog protects commit').toBe(true)
 const p=await f.preview();const out=await cleanUpTree({...f.input,tree:f.tree.tree,token:p!.token!});expect(out.ok).toBe(true);if(!out.ok)throw Error(out.reason)
 expect(readFileSync(join(out.adminMovedTo,'logs/HEAD'),'utf8')).toContain(commit)
 expect(objectPresent(f.main,commit)).toBe(true);g(f.main,'prune','--expire','now')
 expect(objectPresent(f.main,commit),'a reflog outside Git discovery must not lose its recovery commit').toBe(true)
})
it('restoring both folders before pruning recovers the original Git state',async()=>{
 const f=await fixture();const admin=g(f.tree.tree,'rev-parse','--absolute-git-dir');const p=await f.preview()
 const out=await cleanUpTree({...f.input,tree:f.tree.tree,token:p!.token!});expect(out.ok).toBe(true);if(!out.ok)throw Error(out.reason)
 renameSync(out.adminMovedTo,admin);renameSync(out.movedTo,f.tree.tree)
 expect(g(f.tree.tree,'status','--porcelain')).toBe('');expect(g(f.tree.tree,'symbolic-ref','--short','HEAD')).toBe(f.tree.branch)
})
it('failure moving the admin folder restores the tree and spends the nonce',async()=>{
 const f=await fixture();const admin=g(f.tree.tree,'rev-parse','--absolute-git-dir');const p=await f.preview();let denied=false
 const git:GitRun=async(cwd,args,t)=>{const r=await gitRun(cwd,args,t);if(args[0]==='status'&&args.includes('--ignored=traditional')){chmodSync(dirname(admin),0o500);denied=true}return r}
 try{
  const out=await cleanUpTree({...f.input,git,tree:f.tree.tree,token:p!.token!});expect(denied).toBe(true);expect(out.ok).toBe(false)
  expect(existsSync(f.tree.tree)).toBe(true);expect(existsSync(admin)).toBe(true);expect(readdirSync(f.input.trash)).toEqual([])
  expect(g(f.tree.tree,'rev-parse','HEAD')).toBe(g(f.main,'rev-parse',f.tree.branch))
  expect((await cleanUpTree({...f.input,tree:f.tree.tree,token:p!.token!})).ok).toBe(false)
 }finally{chmodSync(dirname(admin),0o700)}
})
