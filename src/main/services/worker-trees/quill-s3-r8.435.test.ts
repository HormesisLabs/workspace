import {afterAll,expect,it} from 'vitest'
import {execFileSync} from 'child_process'
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync,utimesSync,readdirSync} from 'fs'
import {tmpdir} from 'os'
import {join} from 'path'
import {hermeticEnv} from '../../../shared/hermetic-env'
import {gitRun,workerTree,type GitRun} from './host'
import {prepareTree} from './deps'
import {cleanUpTree,previewCleanUp} from './sweep'
const root=realpathSync(mkdtempSync(join(tmpdir(),'quill-s3-r8-')))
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
// S3 r9: Quill Z.'s probes on r8, unchanged.
it('compares the pinned tree to A after a single B-to-A change, with a stable final read',async()=>{
 const f=await fixture();const p=await f.preview();let a='',b='',writes=0,logs=0
 const git:GitRun=async(cwd,args,t)=>{
  if(args[0]==='write-tree'&&++writes===1){writeFileSync(join(f.tree.tree,'tracked'),'PIN_B');g(f.tree.tree,'add','tracked');b=g(f.tree.tree,'rev-parse',':tracked')}
  const result=await gitRun(cwd,args,t)
  if(args[0]==='status'&&args.includes('--ignored=traditional')){writeFileSync(join(f.tree.tree,'tracked'),'MOVED_A');g(f.tree.tree,'add','tracked');a=g(f.tree.tree,'rev-parse',':tracked')}
  if(args[0]==='reflog'&&args[1]==='show'&&++logs===1){writeFileSync(join(f.tree.tree,'tracked'),'MOVED_A');g(f.tree.tree,'add','tracked');writeFileSync(join(f.tree.tree,'tracked'),'WORKING_C');g(f.tree.tree,'write-tree')}
  return result
 }
 const out=await cleanUpTree({...f.input,git,tree:f.tree.tree,token:p!.token!})
 expect(writes).toBe(2);expect(logs).toBe(2);expect(a).not.toBe(b)
 const refs=g(f.main,'for-each-ref','--format=%(refname)','refs/hw-trash').split('\n');const pin=refs.find(x=>x.endsWith('/index'))!
 expect(g(f.main,'rev-parse',pin+':tracked')).toBe(b)
 if(!out.ok){expect(out.reason).toContain('git state changed');expect(existsSync(f.tree.tree)).toBe(true);return}
 expect(readFileSync(join(out.adminMovedTo,'index')).includes(Buffer.from(a,'hex'))).toBe(true)
 g(f.main,'prune','--expire','now');expect(objectPresent(f.main,a),'a stable final A index must not move with only B pinned').toBe(true)
})
it.each(['HEAD','reflog'])('keeps the tree if the final %s read fails',async(which)=>{
 const f=await fixture();const p=await f.preview();let writes=0,hit=false
 const git:GitRun=async(cwd,args,t)=>{
  if(args[0]==='write-tree')writes++
  if(writes===2&&((which==='HEAD'&&args[0]==='rev-parse'&&args.includes('HEAD^{commit}'))||(which==='reflog'&&args[0]==='reflog'))){hit=true;return {ok:false,out:'',err:'injected final read failure'}}
  return gitRun(cwd,args,t)
 }
 const out=await cleanUpTree({...f.input,git,tree:f.tree.tree,token:p!.token!});expect(hit).toBe(true);expect(out.ok).toBe(false)
 expect(existsSync(f.tree.tree)).toBe(true);expect(readdirSync(f.input.trash)).toEqual([])
})
it('keeps a symbolic HEAD whose branch ref changes during the final read',async()=>{
 const f=await fixture();const p=await f.preview();const old=g(f.tree.tree,'rev-parse','HEAD')
 const next=g(f.main,'commit-tree',g(f.main,'rev-parse','HEAD^{tree}'),'-p',old,'-m','external branch update')
 const admin=g(f.tree.tree,'rev-parse','--absolute-git-dir');const headFile=readFileSync(join(admin,'HEAD')),headLog=readFileSync(join(admin,'logs/HEAD'))
 let writes=0,changed=false
 const git:GitRun=async(cwd,args,t)=>{
  if(args[0]==='write-tree')writes++
  const result=await gitRun(cwd,args,t)
  if(writes===2&&args[0]==='rev-parse'&&args.includes('HEAD^{commit}')){
   g(f.main,'update-ref','refs/heads/'+f.tree.branch,next,old);changed=true
   expect(g(f.tree.tree,'rev-parse','HEAD')).toBe(next)
   expect(readFileSync(join(admin,'HEAD'))).toEqual(headFile);expect(readFileSync(join(admin,'logs/HEAD'))).toEqual(headLog)
  }return result
 }
 const out=await cleanUpTree({...f.input,git,tree:f.tree.tree,token:p!.token!});expect(changed).toBe(true)
 expect(out.ok,'resolved HEAD differs from the pinned HEAD before the move').toBe(false)
 expect(existsSync(f.tree.tree)).toBe(true)
})
