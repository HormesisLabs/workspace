import {afterAll,expect,it} from 'vitest'
import {execFileSync} from 'child_process'
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync,utimesSync,readdirSync} from 'fs'
import {tmpdir} from 'os'
import {join} from 'path'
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
it('a staged object created after the pin snapshot still survives pruning',async()=>{
 const f=await fixture();const p=await f.preview();let blob=''
 const git:GitRun=async(cwd,args,t)=>{const result=await gitRun(cwd,args,t)
  if(args[0]==='reflog'&&args[1]==='show'){
   writeFileSync(join(f.tree.tree,'tracked'),'LATE_STAGED_RECOVERY_BYTES');g(f.tree.tree,'add','tracked');blob=g(f.tree.tree,'rev-parse',':tracked');writeFileSync(join(f.tree.tree,'tracked'),'WORKING_BYTES_DIFFER')
   g(f.main,'prune','--expire','now');expect(objectPresent(f.main,blob),'registered index protects the late blob').toBe(true)
  }return result
 }
 const moved=await cleanUpTree({...f.input,git,tree:f.tree.tree,token:p!.token!});expect(blob).not.toBe('')
 if(!moved.ok){expect(existsSync(f.tree.tree)).toBe(true);return}
 expect(readFileSync(join(moved.adminMovedTo,'index')).includes(Buffer.from(blob,'hex'))).toBe(true)
 g(f.main,'prune','--expire','now')
 expect(objectPresent(f.main,blob),'late staged bytes must remain reachable after moving their index').toBe(true)
})
it('a failed recovery ref refuses the move and retains registered state',async()=>{
 const f=await fixture();const p=await f.preview();let refused=false
 const git:GitRun=async(cwd,args,t)=>{if(args[0]==='update-ref'&&args.some(x=>x.startsWith('refs/hw-trash/'))){refused=true;return {ok:false,out:'',err:'injected pin failure'}}return gitRun(cwd,args,t)}
 const moved=await cleanUpTree({...f.input,git,tree:f.tree.tree,token:p!.token!});expect(refused).toBe(true);expect(moved.ok).toBe(false)
 if(!moved.ok)expect(moved.reason).toContain('could not be pinned')
 expect(existsSync(f.tree.tree)).toBe(true);expect(readdirSync(f.input.trash)).toEqual([]);expect(g(f.tree.tree,'status','--porcelain')).toBe('')
})
