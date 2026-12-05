import {afterAll,expect,it,vi} from 'vitest'
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,rmSync,existsSync,symlinkSync,renameSync,lstatSync} from 'fs'
import {tmpdir} from 'os'
import {join} from 'path'
import {prepareTree} from './deps'
const root=realpathSync(mkdtempSync(join(tmpdir(),'hw-quill-s2-r3-')))
afterAll(()=>rmSync(root,{recursive:true,force:true}))
let n=0
function fixture(){const b=join(root,String(n++)),main=join(b,'main'),tree=join(b,'tree'),outside=join(b,'outside');for(const p of [main,tree,outside])mkdirSync(p,{recursive:true});mkdirSync(join(main,'node_modules'));writeFileSync(join(main,'node_modules/payload'),'DEP');for(const p of [main,tree])writeFileSync(join(p,'package-lock.json'),'same');return{main,tree,outside,git:vi.fn(async()=>({ok:true,out:'',err:''}))}}
it('a source changed into a link during fresh disk read is never cloned as a writable alias',async()=>{
 const f=fixture();await prepareTree({...f,pressure:async()=>{renameSync(join(f.main,'node_modules'),join(f.main,'parked'));symlinkSync(join(f.main,'parked'),join(f.main,'node_modules'));return 'ok' as const}})
 const dest=join(f.tree,'node_modules');expect(existsSync(dest)&&lstatSync(dest).isSymbolicLink(),'worker node_modules became writable alias to main').toBe(false)
})
it('a destination created as a link during disk read cannot redirect clone outside',async()=>{
 const f=fixture();await prepareTree({...f,pressure:async()=>{symlinkSync(f.outside,join(f.tree,'node_modules'));return 'ok' as const}})
 expect(existsSync(join(f.outside,'node_modules/payload'))||existsSync(join(f.outside,'payload')),'clone wrote dependencies outside worker through raced destination').toBe(false)
})
it('lockfile changed during disk read cannot authorize stale dependency clone',async()=>{
 const f=fixture();await prepareTree({...f,pressure:async()=>{writeFileSync(join(f.tree,'package-lock.json'),'changed');return 'ok' as const}})
 expect(existsSync(join(f.tree,'node_modules')),'clone proceeded after locks ceased to be byte equal').toBe(false)
})
