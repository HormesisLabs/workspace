import {afterAll,expect,it,vi} from 'vitest'
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,rmSync,existsSync,renameSync} from 'fs'
import {tmpdir} from 'os'
import {join,dirname} from 'path'
import {prepareTree,cpClone} from './deps'
const root=realpathSync(mkdtempSync(join(tmpdir(),'hw-quill-s2-r4-')))
afterAll(()=>rmSync(root,{recursive:true,force:true}))
it('cleanup must not delete a foreign replacement at its former temp pathname',async()=>{
 const main=join(root,'main'),tree=join(root,'tree');mkdirSync(main);mkdirSync(tree);mkdirSync(join(main,'node_modules'));writeFileSync(join(main,'node_modules/payload'),'DEP');for(const p of [main,tree])writeFileSync(join(p,'package-lock.json'),'same')
 let foreign='';let didCopy=false
 await prepareTree({main,tree,pressure:()=> 'ok',git:vi.fn(async()=>({ok:true,out:'',err:''})),clone:async(a,b)=>{
  const copied=await cpClone(a,b);didCopy=copied.ok
  const temp=dirname(b);renameSync(temp,temp+'-parked');mkdirSync(temp);foreign=join(temp,'UNIQUE_USER_FILE');writeFileSync(foreign,'USER_WORK');return copied
 }})
 expect(didCopy,'real cp succeeded before replacement').toBe(true)
 expect(existsSync(foreign),'cleanup deleted user data in a replacement directory it did not create').toBe(true)
})
