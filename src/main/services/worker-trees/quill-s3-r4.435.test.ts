import {afterAll,expect,it} from 'vitest'
import {execFileSync} from 'child_process'
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync,utimesSync,renameSync} from 'fs'
import {tmpdir} from 'os'
import {join,relative} from 'path'
import {hermeticEnv} from '../../../shared/hermetic-env'
import {gitRun,workerTree,type GitRun} from './host'
import {prepareTree} from './deps'
import {cleanUpTree,previewCleanUp} from './sweep'
const root=realpathSync(mkdtempSync(join(tmpdir(),'quill-s3-r4-')))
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

it('cleanup preserves another temporarily missing worktree index and per-worktree refs',async()=>{
 const f=await fixture();const other=join(f.main,'..','other'),parked=other+'-parked'
 g(f.main,'worktree','add','-qb','human',other)
 writeFileSync(join(other,'tracked'),'UNIQUE_STAGED_BYTES');g(other,'add','tracked')
 writeFileSync(join(other,'tracked'),'working bytes differ from index')
 // S3 r5: harness correction: `write-tree` itself adds a cache-tree extension to this index, so `before` is read
 // after it (it was read before it, and the bytes then differed for a reason that is not the cleanup's).
 const index=g(other,'rev-parse','--git-path','index')
 const commit=g(other,'commit-tree',g(other,'write-tree'),'-m','private recovery commit')
 const before=readFileSync(index)
 g(other,'update-ref','refs/worktree/private-recovery',commit)
 const ref=g(other,'rev-parse','--git-path','refs/worktree/private-recovery')
 renameSync(other,parked)
 const p=await f.preview();expect(p?.eligible).toBe(true)
 const out=await cleanUpTree({...f.input,tree:f.tree.tree,token:p!.token!});expect(out.ok).toBe(true)
 expect({index:existsSync(index),ref:existsSync(ref)},'prune must not erase another worktree staged index or private ref').toEqual({index:true,ref:true})
 expect(readFileSync(index)).toEqual(before);expect(readFileSync(ref,'utf8').trim()).toBe(commit)
})
it('moving the selected tree preserves its private recovery refs',async()=>{
 const f=await fixture();const tree=f.tree.tree
 g(f.main,'config','extensions.worktreeConfig','true');g(tree,'config','--worktree','custom.privateSetting','UNIQUE_UNRECORDED_SETTING')
 const config=g(tree,'rev-parse','--git-path','config.worktree')
 const commit=g(tree,'commit-tree',g(tree,'write-tree'),'-m','only private recovery ref')
 g(tree,'update-ref','refs/worktree/private-recovery',commit)
 const ref=g(tree,'rev-parse','--git-path','refs/worktree/private-recovery')
 const admin=g(tree,'rev-parse','--absolute-git-dir')
 const p=await f.preview();expect(p?.eligible).toBe(true)
 const out=await cleanUpTree({...f.input,tree,token:p!.token!});expect(out.ok).toBe(true)
 // S3 r5 (the agent): the tree's admin folder moves into the Trash beside it, so these files are no longer at their old
 // paths; re-expressed as "nothing is permanently deleted": each is in the moved admin folder, byte for byte.
 if(!out.ok)throw Error(out.reason)
 const moved=(p:string)=>join(out.adminMovedTo,relative(admin,p))
 expect({config:existsSync(moved(config)),ref:existsSync(moved(ref))},'per-worktree configuration and refs must not be permanently deleted').toEqual({config:true,ref:true})
 expect(readFileSync(moved(config),'utf8')).toContain('UNIQUE_UNRECORDED_SETTING')
 expect(readFileSync(moved(ref),'utf8').trim()).toBe(commit)
})
it('late staged content survives the move with its index',async()=>{
 const f=await fixture();const p=await f.preview();let index='',injected=false
 const git:GitRun=async(cwd,args,t)=>{const r=await gitRun(cwd,args,t);if(args[0]==='status'&&args.includes('--ignored=traditional')){
  writeFileSync(join(f.tree.tree,'tracked'),'UNIQUE_STAGED_ONLY');g(f.tree.tree,'add','tracked');writeFileSync(join(f.tree.tree,'tracked'),'WORKING_COPY');index=g(f.tree.tree,'rev-parse','--git-path','index');injected=true
 }return r}
 const admin=g(f.tree.tree,'rev-parse','--absolute-git-dir')
 const out=await cleanUpTree({...f.input,git,tree:f.tree.tree,token:p!.token!});expect(injected).toBe(true);expect(out.ok).toBe(true)
 // S3 r5: re-expressed: the index moved with the admin folder into the Trash, and still holds the staged version.
 if(!out.ok)throw Error(out.reason)
 const movedIndex=join(out.adminMovedTo,relative(admin,index))
 expect(existsSync(movedIndex),'staged-only work is outside the renamed folder and must remain recoverable').toBe(true)
 // The moved index still names the staged blob (the blob itself stays in the repository's object store).
 const blobFile=join(f.main,'..','staged-blob');writeFileSync(blobFile,'UNIQUE_STAGED_ONLY')
 const blob=Buffer.from(g(f.main,'hash-object',blobFile),'hex')
 expect(readFileSync(movedIndex).includes(blob),'the moved index must still hold the staged version').toBe(true)
})
// S3 r5 (the agent: no branch is deleted in 1.0.1): there is no `branch -d` left to race on. Re-expressed: the cleanup
// issues no branch command at all, and the branch, moved to its new unmerged tip at the last git call, is kept there.
it('branch deletion rechecks containment in recorded base rather than trusting upstream',async()=>{
 const f=await fixture();const p=await f.preview();let injected=false;let newCommit=''
 const calls:string[][]=[]
 const git:GitRun=async(cwd,args,t)=>{calls.push(args);const r=await gitRun(cwd,args,t);if(args[0]==='status'&&args.includes('--ignored=traditional')&&!injected){
  newCommit=g(f.main,'commit-tree',g(f.main,'write-tree'),'-p',g(f.main,'rev-parse','HEAD'),'-m','new worker commit')
  g(f.main,'update-ref','refs/heads/'+f.tree.branch,newCommit);g(f.main,'update-ref','refs/heads/other-upstream',newCommit)
  g(f.main,'config','branch.'+f.tree.branch+'.remote','.');g(f.main,'config','branch.'+f.tree.branch+'.merge','refs/heads/other-upstream');injected=true
 }return r}
 const out=await cleanUpTree({...f.input,git,tree:f.tree.tree,token:p!.token!});expect(injected).toBe(true)
 expect(calls.some(a=>a[0]==='branch'),'no branch command is ever issued').toBe(false)
 expect(out.ok?out.branchKept:f.tree.branch).toBe(f.tree.branch)
 expect(g(f.main,'rev-parse','refs/heads/'+f.tree.branch),'a branch not merged into the recorded base must be kept').toBe(newCommit)
})
it('nonce is consumed even on wrong-tree refusal and expiry refuses without moving',async()=>{
 const f=await fixture();const p=await f.preview();expect(p!.token).toMatch(/^[a-f0-9]{64}$/)
 expect((await cleanUpTree({...f.input,tree:f.tree.tree+'-wrong',token:p!.token!})).ok).toBe(false)
 expect((await cleanUpTree({...f.input,tree:f.tree.tree,token:p!.token!})).ok).toBe(false)
 const q=await f.preview();expect(q!.token).not.toBe(p!.token)
 expect((await cleanUpTree({...f.input,tree:f.tree.tree,token:q!.token!,now:()=>f.input.now()+120001})).ok).toBe(false)
 expect(existsSync(f.tree.tree)).toBe(true)
})
it('concurrent confirms sharing a nonce move at most once',async()=>{
 const f=await fixture();const p=await f.preview();const req={...f.input,tree:f.tree.tree,token:p!.token!}
 const results=await Promise.all([cleanUpTree(req),cleanUpTree(req)])
 expect(results.filter(x=>x.ok)).toHaveLength(1)
})
it('a symlink Trash is refused and preserves the tree',async()=>{
 const f=await fixture();const p=await f.preview();const {symlinkSync}=await import('fs');const alias=f.input.trash+'-link';symlinkSync(f.input.trash,alias)
 const out=await cleanUpTree({...f.input,tree:f.tree.tree,token:p!.token!,trash:alias});expect(out.ok).toBe(false);expect(existsSync(f.tree.tree)).toBe(true)
})

it('rename cannot overwrite a populated destination, and preserves both folders',()=>{
 const parent=join(root,'rename-collision');mkdirSync(parent);const source=join(parent,'source'),dest=join(parent,'dest');mkdirSync(source);mkdirSync(dest)
 writeFileSync(join(source,'source-work'),'SOURCE');writeFileSync(join(dest,'kept'),'EXISTING_TRASH_WORK')
 expect(()=>renameSync(source,dest)).toThrow()
 expect(readFileSync(join(source,'source-work'),'utf8')).toBe('SOURCE');expect(readFileSync(join(dest,'kept'),'utf8')).toBe('EXISTING_TRASH_WORK')
})
