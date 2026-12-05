import {afterAll,expect,it,vi} from 'vitest'
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync,symlinkSync,renameSync,lstatSync} from 'fs'
import {tmpdir} from 'os'
import {join} from 'path'
import {prepareTree,cpClone} from './deps'

/** Reusing an existing copy must avoid the copy operation and preserve tree isolation. */
const root=realpathSync(mkdtempSync(join(tmpdir(),'hw-quill-s2-r2-')))
afterAll(()=>rmSync(root,{recursive:true,force:true}))
let n=0
type Input=Parameters<typeof prepareTree>[0]
function fixture(copy:string[]) {
 const base=join(root,String(n++)),main=join(base,'main'),tree=join(base,'tree'),outside=join(base,'outside')
 for(const p of [main,tree,outside])mkdirSync(p,{recursive:true})
 mkdirSync(join(main,'.hormesis'));writeFileSync(join(main,'.hormesis/worktree.json'),JSON.stringify({copy}))
 return {main,tree,outside,git:vi.fn(async()=>({ok:true,out:'',err:''})),pressure:vi.fn(async()=> 'pause' as const)}
}
it('destination parent swap at cp boundary cannot write outside',async()=>{
 const f=fixture(['folder/payload']);mkdirSync(join(f.main,'folder'));writeFileSync(join(f.main,'folder/payload'),'LOCAL_BYTES')
 let copied=false
 const seam=vi.fn(async(a:string,b:string)=>{
  renameSync(join(f.tree,'folder'),join(f.tree,'parked'));symlinkSync(f.outside,join(f.tree,'folder'))
  const result=await cpClone(a,b);copied=result.ok;return result
 })
 await prepareTree({...f,copy:seam} as Input)
 expect(seam,'r3: the copy seam is never called (no project-named path is copied)').not.toHaveBeenCalled()
 expect(copied).toBe(false)
 expect(existsSync(join(f.outside,'payload')),'cp wrote LOCAL_BYTES outside worker after checked parent swapped').toBe(false)
})
it('source parent swap at cp boundary cannot import outside secret',async()=>{
 const f=fixture(['folder/payload']);mkdirSync(join(f.main,'folder'));writeFileSync(join(f.main,'folder/payload'),'LOCAL_BYTES');writeFileSync(join(f.outside,'payload'),'SYNTHETIC_OUTSIDE_SECRET')
 await prepareTree({...f,copy:async(a:string,b:string)=>{
  renameSync(join(f.main,'folder'),join(f.main,'parked'));symlinkSync(f.outside,join(f.main,'folder'));return cpClone(a,b)
 }} as Input)
 const result=existsSync(join(f.tree,'folder/payload'))?readFileSync(join(f.tree,'folder/payload'),'utf8'):''
 expect(result,'canonical pathname rebound before cp read').not.toBe('SYNTHETIC_OUTSIDE_SECRET')
})
it('listing parent folder cannot import nested dependencies during pause',async()=>{
 const f=fixture(['tools']);mkdirSync(join(f.main,'tools/node_modules'),{recursive:true});writeFileSync(join(f.main,'tools/node_modules/payload'),'DEPENDENCY')
 await prepareTree(f)
 expect(existsSync(join(f.tree,'tools/node_modules/payload')),'recursive copy bypassed dependency and pause gates').toBe(false)
})
it('inside alias to dependency directory cannot bypass gates',async()=>{
 const f=fixture(['deps']);mkdirSync(join(f.main,'node_modules'));writeFileSync(join(f.main,'node_modules/payload'),'DEPENDENCY');symlinkSync(join(f.main,'node_modules'),join(f.main,'deps'))
 await prepareTree(f)
 expect(existsSync(join(f.tree,'deps/payload')),'resolved dependency copied through innocently named alias').toBe(false)
})
it('dangling intermediate symlink cannot preserve an outside alias',async()=>{
 const f=fixture(['config']);mkdirSync(join(f.main,'config'));symlinkSync(join(f.outside,'later'),join(f.tree,'future'));symlinkSync(join(f.tree,'future'),join(f.main,'config/link'))
 await prepareTree(f)
 writeFileSync(join(f.outside,'later'),'SYNTHETIC_LATER_SECRET')
 const link=join(f.tree,'config/link')
 expect(existsSync(link)&&lstatSync(link).isSymbolicLink()&&readFileSync(link,'utf8')==='SYNTHETIC_LATER_SECRET','scrubber retained dangling chain that resolves outside').toBe(false)
})
