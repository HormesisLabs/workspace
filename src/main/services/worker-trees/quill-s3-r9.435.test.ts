import {afterAll,expect,it} from 'vitest'
import {execFileSync} from 'child_process'
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,existsSync,rmSync,utimesSync} from 'fs'
import {tmpdir} from 'os'
import {join} from 'path'
import {hermeticEnv} from '../../../shared/hermetic-env'
import {gitRun,workerTree,type GitRun} from './host'
import {prepareTree} from './deps'
import {cleanUpTree,previewCleanUp} from './sweep'
const root=realpathSync(mkdtempSync(join(tmpdir(),'quill-s3-r9-')))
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

it('keeps a symbolic branch changed A to B to A after the final HEAD read', async()=>{
 const f=await fixture(); const p=await f.preview(); const old=g(f.main,'rev-parse','HEAD')
 const next=g(f.main,'commit-tree',g(f.main,'rev-parse','HEAD^{tree}'),'-p',old,'-m','ABA')
 let writes=0, changed=false
 const git:GitRun=async(cwd,args,t)=>{
  if(args[0]==='write-tree') writes++
  const result=await gitRun(cwd,args,t)
  if(writes===2 && args[0]==='rev-parse' && args.includes('HEAD^{commit}')){
   g(f.main,'update-ref','refs/heads/'+f.tree.branch,next,old)
   g(f.main,'update-ref','refs/heads/'+f.tree.branch,old,next)
   changed=true
  }
  return result
 }
 const out=await cleanUpTree({...f.input,git,tree:f.tree.tree,token:p!.token!})
 expect(changed).toBe(true)
 expect(out.ok, 'branch referent identity must detect A to B to A despite equal resolved HEAD').toBe(false)
 expect(existsSync(f.tree.tree)).toBe(true)
})
