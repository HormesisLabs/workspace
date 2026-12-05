import { afterAll, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync, unlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { workerTree } from './host'
const root=realpathSync(mkdtempSync(join(tmpdir(),'hw-435-quill-s2-integration-')))
afterAll(()=>rmSync(root,{recursive:true,force:true}))
const git=(cwd:string,...args:string[])=>execFileSync('git',['-c','user.name=Quill','-c','user.email=review@example.invalid',...args],{cwd,env:hermeticEnv(process.env,{}),encoding:'utf8'}).trim()
function repo(name:string){const r=join(root,name);mkdirSync(r);git(r,'init','-qb','main');return r}
const start=(cwd:string,label:string)=>workerTree({cwd,base:join(root,'app'),projectId:label,label,unique:'u',kind:'codex',isolate:true,lead:false,sideRole:false,resume:false,spawnedByAgent:true,pressure:()=> 'ok'})
it('worker spawn must not write outside through a tracked destination symlink',async()=>{
 const main=repo('main'),outside=join(root,'outside');mkdirSync(outside);mkdirSync(join(main,'.hormesis'))
 writeFileSync(join(main,'.hormesis/worktree.json'),JSON.stringify({copy:['alias/payload']}))
 symlinkSync(outside,join(main,'alias'));git(main,'add','.');git(main,'commit','-qm','tracked link')
 // Main has a local directory in place of its tracked symlink. The new worktree restores the committed link.
 unlinkSync(join(main,'alias'));mkdirSync(join(main,'alias'));writeFileSync(join(main,'alias/payload'),'MAIN_LOCAL_DATA')
 const out=await start(main,'external');expect(out.isolation?.mode).toBe('tree')
 expect(existsSync(join(outside,'payload')),'S2 wrote MAIN_LOCAL_DATA outside its worker tree').toBe(false)
 expect(readFileSync(join(main,'alias/payload'),'utf8')).toBe('MAIN_LOCAL_DATA')
})
it('worker dependency record names an unlisted env and never runs setup',async()=>{
 const main=repo('clean');mkdirSync(join(main,'.hormesis'));const marker=join(root,'SETUP_EXECUTED')
 writeFileSync(join(main,'.hormesis/worktree.json'),JSON.stringify({setup:`touch ${marker}`}))
 writeFileSync(join(main,'.gitignore'),'.env\n');writeFileSync(join(main,'.env'),'SYNTHETIC_ENV=keep')
 git(main,'add','.');git(main,'commit','-qm','config');const out=await start(main,'plain')
 expect(out.isolation).toMatchObject({mode:'tree',deps:{lacks:['.env'],setup:`touch ${marker}`}})
 expect(existsSync(join(out.cwd,'.env'))).toBe(false);expect(existsSync(marker)).toBe(false)
})
