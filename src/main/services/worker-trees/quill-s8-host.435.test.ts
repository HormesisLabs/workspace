import { expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { workerTree, type WorkerTreeInput } from './host'
it('default worker uses a new branch while original edits survive; non-git stays shared', async()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'quill-s8-')))
 const git=(cwd:string,...args:string[])=>execFileSync('git',['-c','user.name=Probe','-c','user.email=probe@example.invalid',...args],{cwd,encoding:'utf8',env:hermeticEnv(process.env,{})}).trim()
 try {
 const repo=join(root,'repo');mkdirSync(repo);git(repo,'init','-q','-b','main');writeFileSync(join(repo,'a'),'committed');git(repo,'add','a');git(repo,'commit','-qm','base');writeFileSync(join(repo,'a'),'human edit')
 const head=git(repo,'rev-parse','HEAD'),status=git(repo,'diff')
 const pressure=vi.fn(()=> 'ok' as const)
 const input:WorkerTreeInput={cwd:repo,kind:'claude',lead:false,sideRole:false,resume:false,spawnedByAgent:true,base:join(root,'app'),projectId:'p',label:'Probe',unique:'q',pressure}
 const out=await workerTree(input);expect(out.isolation?.mode).toBe('tree');expect(out.cwd).not.toBe(repo)
 expect(git(repo,'branch','--show-current')).toBe('main');expect(git(repo,'rev-parse','HEAD')).toBe(head);expect(git(repo,'diff')).toBe(status)
 const plain=join(root,'plain');mkdirSync(plain)
 const non=await workerTree({...input,cwd:plain});expect(non).toMatchObject({cwd:plain,asked:false,isolation:null})
 const explicit=await workerTree({...input,cwd:plain,isolate:true});expect(explicit.isolation).toMatchObject({mode:'shared',reason:'not-a-repo'})
 pressure.mockClear();const off=await workerTree({...input,project:'shared'});expect(off.cwd).toBe(repo);expect(pressure).not.toHaveBeenCalled()
 } finally {rmSync(root,{recursive:true,force:true})}
})
