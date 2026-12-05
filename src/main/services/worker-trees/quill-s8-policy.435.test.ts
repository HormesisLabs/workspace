import { expect, it } from 'vitest'
import { isolationWanted, planTree } from './plan'
const worker = {kind:'claude',lead:false,sideRole:false,resume:false,spawnedByAgent:true}
it('a fresh agent worker defaults ON for both providers',()=>{
 for(const kind of ['claude','codex']) expect(isolationWanted({...worker,kind})).toEqual({want:true,byDefault:true})
})
it.each([{lead:true},{sideRole:true},{spawnedByAgent:false},{resume:true},{customCommand:true},{kind:'shell'},{project:'shared' as const},{isolate:false}])('excludes %j even with project isolation enabled', patch=>{
 expect(isolationWanted({...worker,project:'worktree',...patch}).want).toBe(false)
})
it('default isolation can still fall back in a git project',()=>{
 expect(planTree({repo:{main:'/main',plain:true,headSha:'a'.repeat(40),branch:'main',branches:new Set()},base:'/scratch',projectId:'p',label:'worker',pressure:'pause',unique:'x'})).toEqual({ok:false,reason:'disk-low'})
})
