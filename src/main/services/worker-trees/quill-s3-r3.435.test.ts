import {afterAll,expect,it} from 'vitest'
import {execFileSync} from 'child_process'
import {createHash} from 'crypto'
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync,statSync,utimesSync} from 'fs'
import {tmpdir} from 'os'
import {join} from 'path'
import {hermeticEnv} from '../../../shared/hermetic-env'
import {gitRun,workerTree,type GitRun} from './host'
import {prepareTree} from './deps'
import {cleanUpTree,previewCleanUp,recordPathOf,sweepWorkerTrees} from './sweep'
const root=realpathSync(mkdtempSync(join(tmpdir(),'quill-s3-r3-')))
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
it('rejects a computed token when no preview was ever issued',async()=>{
 const f=await fixture();const rec=JSON.parse(readFileSync(recordPathOf(f.tree.tree),'utf8'))
 const forged=createHash('sha256').update(JSON.stringify([f.tree.tree,f.tree.branch,g(f.tree.tree,'rev-parse','HEAD'),[],rec.ownedDigest??null])).digest('hex')
 const out=await cleanUpTree({...f.input,tree:f.tree.tree,token:forged})
 expect(out.ok,'unissued token must not authorize deletion').toBe(false);expect(existsSync(f.tree.tree)).toBe(true)
})
it('does not replay a consumed token against a newly spawned tree generation',async()=>{
 const f=await fixture();const p=await f.preview();expect(p?.eligible).toBe(true)
 expect((await cleanUpTree({...f.input,tree:f.tree.tree,token:p!.token!})).ok).toBe(true)
 // S3 r5: Workspace keeps the branch now; the human deleting it (it is merged) lets a new spawn take the same path
 // and branch name, which is this probe's scenario.
 g(f.main,'branch','-d',f.tree.branch)
 const second=await f.spawn();expect(second.tree).toBe(f.tree.tree);expect(second.branch).toBe(f.tree.branch)
 const out=await cleanUpTree({...f.input,tree:second.tree,token:p!.token!})
 expect(out.ok,'old consumed token must not authorize the new generation').toBe(false);expect(existsSync(second.tree)).toBe(true)
})
// The next four are re-expressed: the confirm may go ahead, but nothing it did not preview is ever deleted. The
// changed or new work is asserted in the Trash, byte for byte.
const inTrash=(out:Awaited<ReturnType<typeof cleanUpTree>>)=>{if(!out.ok)throw Error(`expected the move: ${out.reason}`);return out.movedTo}
it('changed ignored content is never deleted: it is in the Trash, as written after the preview',async()=>{
 const f=await fixture();writeFileSync(join(f.tree.tree,'.env'),'OLD');const p=await f.preview();expect(p?.extra).toContain('.env')
 writeFileSync(join(f.tree.tree,'.env'),'UNIQUE_NEW_USER_CONTENT')
 const out=await cleanUpTree({...f.input,tree:f.tree.tree,token:p!.token!})
 expect(readFileSync(join(inTrash(out),'.env'),'utf8'),'content written after preview must not be lost').toBe('UNIQUE_NEW_USER_CONTENT')
})
it('a new ignored child in an already listed folder is never deleted: it is in the Trash',async()=>{
 const f=await fixture();mkdirSync(join(f.tree.tree,'private'));writeFileSync(join(f.tree.tree,'private/old'),'old');const p=await f.preview();expect(p?.extra).toContain('private')
 writeFileSync(join(f.tree.tree,'private/new-work'),'UNIQUE_NEW_USER_WORK')
 const out=await cleanUpTree({...f.input,tree:f.tree.tree,token:p!.token!})
 expect(readFileSync(join(inTrash(out),'private/new-work'),'utf8'),'new child was absent from the preview').toBe('UNIQUE_NEW_USER_WORK')
})
it('node_modules content changes that preserve size and mtime are never deleted: they are in the Trash',async()=>{
 const f=await fixture(true);const file=join(f.tree.tree,'node_modules/payload'),before=statSync(file)
 writeFileSync(file,'USEREDIT');utimesSync(file,before.atime,before.mtime)
 expect(statSync(file).mtimeMs).toBe(before.mtimeMs);expect(statSync(file).size).toBe(before.size)
 const p=await f.preview();expect(p?.token,'the stat manifest cannot see this edit, so the tree is offered').toBeTruthy()
 const out=await cleanUpTree({...f.input,tree:f.tree.tree,token:p!.token!})
 expect(readFileSync(join(inTrash(out),'node_modules/payload'),'utf8'),'metadata-preserving user edits must not be lost').toBe('USEREDIT')
})
it('ignored work arriving at the last check before the move is never deleted: it is in the Trash',async()=>{
 // S3 r4: there is no `worktree remove` any more; the last git call before the move is the confirm's ignored scan.
 const f=await fixture();const p=await f.preview();expect(p?.extra).toEqual([])
 let injected=false
 const git:GitRun=async(cwd,args,timeout)=>{const r=await gitRun(cwd,args,timeout);if(args[0]==='status'&&args.includes('--ignored=traditional')){writeFileSync(join(f.tree.tree,'.env'),'LATE_UNIQUE_WORK');injected=true}return r}
 const out=await cleanUpTree({...f.input,git,tree:f.tree.tree,token:p!.token!})
 expect(injected).toBe(true)
 expect(readFileSync(join(inTrash(out),'.env'),'utf8'),'unpreviewed late file must not be lost').toBe('LATE_UNIQUE_WORK')
})
it('sweep stays read-only and tampered tokens cannot confirm',async()=>{
 const f=await fixture();const calls:string[]=[];const git:GitRun=async(cwd,args,t)=>{calls.push(args.join(' '));return gitRun(cwd,args,t)}
 expect((await sweepWorkerTrees({...f.input,git})).rows[0].action).toBe('eligible')
 expect(calls.some(c=>c.startsWith('worktree remove')||c.startsWith('branch -d')||c.startsWith('worktree prune'))).toBe(false)
 const p=await f.preview();const out=await cleanUpTree({...f.input,tree:f.tree.tree,token:p!.token!.slice(0,-1)+'X'})
 expect(out.ok).toBe(false);expect(existsSync(f.tree.tree)).toBe(true)
})
