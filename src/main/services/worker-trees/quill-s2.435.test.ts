import { afterAll, expect, it, vi } from 'vitest'
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync, lstatSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { prepareTree, cpClone, safeRelPath } from './deps'
import { depsBriefLine } from './plan'
const root=realpathSync(mkdtempSync(join(tmpdir(),'hw-435-quill-s2-probes-')))
afterAll(()=>rmSync(root,{recursive:true,force:true}))
let n=0
function fixture(copy:string[]=[],setup?:string) {
 const base=join(root,String(n++)),main=join(base,'main'),tree=join(base,'tree'),outside=join(base,'outside')
 for(const p of [main,tree,outside])mkdirSync(p,{recursive:true})
 mkdirSync(join(main,'.hormesis'));writeFileSync(join(main,'.hormesis/worktree.json'),JSON.stringify({copy,setup}))
 const git=vi.fn(async()=>({ok:true,out:'.env\nnode_modules/\n',err:''}))
 return {main,tree,outside,git,pressure:vi.fn(async()=> 'ok' as const)}
}
function modules(f:ReturnType<typeof fixture>,equal=true) {
 mkdirSync(join(f.main,'node_modules'));writeFileSync(join(f.main,'node_modules','payload'),'main dependency')
 writeFileSync(join(f.main,'package-lock.json'),'lock');writeFileSync(join(f.tree,'package-lock.json'),equal?'lock':'different')
}
it('an equal lockfile clones independent bytes after a fresh disk read; setup is stated only',async()=>{
 const marker=join(root,'SETUP_RAN'),f=fixture([],`touch ${marker}`);modules(f);writeFileSync(join(f.main,'.env'),'SYNTHETIC=secret')
 const events:string[]=[]
 const out=await prepareTree({...f,pressure:async()=>{events.push('disk');return 'ok' as const},clone:async(a,b)=>{events.push('clone');return cpClone(a,b)}})
 expect(events).toEqual(['disk','clone']);expect(out.cloned).toEqual(['node_modules']);expect(out.lacks).toContain('.env');expect(existsSync(join(f.tree,'.env'))).toBe(false)
 expect(existsSync(marker)).toBe(false);expect(depsBriefLine(out)).toContain(`touch ${marker}`)
 expect(lstatSync(join(f.tree,'node_modules')).isSymbolicLink()).toBe(false)
 writeFileSync(join(f.tree,'node_modules','payload'),'worker change');expect(readFileSync(join(f.main,'node_modules','payload'),'utf8')).toBe('main dependency')
})
it('unlisted .env is reported without copying and lexical escapes are rejected',async()=>{
 const f=fixture(['../outside/payload','/etc/passwd']);writeFileSync(join(f.main,'.env'),'SYNTHETIC=secret')
 const out=await prepareTree(f);expect(out.lacks).toContain('.env');expect(out.copied).toEqual([]);expect(existsSync(join(f.tree,'.env'))).toBe(false);expect(out.notes.length).toBe(1) // r3: one note, copy is not supported (was: one note per refused path)
 expect(safeRelPath('../outside/payload')).toBeNull();expect(safeRelPath('/etc/passwd')).toBeNull()
})
it('listed source parent symlink cannot pull an outside secret into the worker',async()=>{
 const f=fixture(['alias/secret']);writeFileSync(join(f.outside,'secret'),'SYNTHETIC_OUTSIDE_SECRET');symlinkSync(f.outside,join(f.main,'alias'))
 const out=await prepareTree(f)
 expect(existsSync(join(f.tree,'alias/secret')),'outside source was copied through symlink parent').toBe(false)
 expect(out.notes.join(' ')).toMatch(/refus|outside|symlink|unsafe/i)
})
it('listed destination parent symlink cannot write outside the worker tree',async()=>{
 const f=fixture(['alias/new-file']);mkdirSync(join(f.main,'alias'));writeFileSync(join(f.main,'alias/new-file'),'payload');symlinkSync(f.outside,join(f.tree,'alias'))
 const out=await prepareTree(f)
 expect(existsSync(join(f.outside,'new-file')),'copy wrote through the worker symlink into outside directory').toBe(false)
 expect(out.copied).not.toContain('alias/new-file')
})
it('copied directories cannot retain links that escape back to main',async()=>{
 const f=fixture(['config']);mkdirSync(join(f.main,'config'));writeFileSync(join(f.main,'private-secret'),'SYNTHETIC_SECRET');symlinkSync(join(f.main,'private-secret'),join(f.main,'config/link'))
 await prepareTree(f);const link=join(f.tree,'config/link')
 expect(!existsSync(link)||realpathSync(link).startsWith(f.tree+'/'),'copied directory retains a writable alias to main secret').toBe(true)
})
it('two unreadable lockfiles are not proof of byte equality',async()=>{
 const f=fixture();mkdirSync(join(f.main,'node_modules'));writeFileSync(join(f.main,'node_modules/payload'),'dep')
 // Both exist, but readFileSync reports EISDIR; sha() returns null for both.
 mkdirSync(join(f.main,'package-lock.json'));mkdirSync(join(f.tree,'package-lock.json'))
 const out=await prepareTree(f)
 expect(out.cloned,'null hashes must not authorize cloning').toEqual([]);expect(existsSync(join(f.tree,'node_modules'))).toBe(false)
})
it('copy list cannot bypass the node_modules lockfile mismatch rule',async()=>{
 const f=fixture(['node_modules']);modules(f,false);const out=await prepareTree(f)
 expect(existsSync(join(f.tree,'node_modules')),'node_modules was copied after automatic clone rejected unequal locks').toBe(false)
 expect(out.copied).not.toContain('node_modules')
})
it('copy list cannot bypass the pause prohibition for node_modules',async()=>{
 const f=fixture(['node_modules']);modules(f);const out=await prepareTree({...f,pressure:async()=> 'pause' as const})
 expect(existsSync(join(f.tree,'node_modules')),'node_modules was copied despite disk pause').toBe(false)
 expect(out.copied).not.toContain('node_modules')
})
it('ordinary mismatched locks and a later disk pause both prevent cloning',async()=>{
 const a=fixture();modules(a,false);const ca=vi.fn(cpClone);expect((await prepareTree({...a,clone:ca})).cloned).toEqual([]);expect(ca).not.toHaveBeenCalled()
 const b=fixture();modules(b);const cb=vi.fn(cpClone);expect((await prepareTree({...b,clone:cb,pressure:async()=> 'pause' as const})).cloned).toEqual([]);expect(cb).not.toHaveBeenCalled()
})
it('r3: an explicitly listed regular .env is NOT copied (the copy list is gone); it is named as lacking',async()=>{
 const f=fixture(['.env']);writeFileSync(join(f.main,'.env'),'SYNTHETIC=explicit');const out=await prepareTree(f)
 expect(existsSync(join(f.tree,'.env'))).toBe(false);expect(out.copied).toEqual([]);expect(out.lacks).toContain('.env')
})
