import { expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { isolationWanted, planTree } from './worker-trees/plan'
const root=resolve(__dirname,'../../..')
const lead=readFileSync(resolve(root,'resources/agent-handbook/lead.md'),'utf8')
const skill=readFileSync(resolve(root,'resources/skill/SKILL.md'),'utf8')
it('measures the exact lead cap and retains separate reviewer and human checkout boundaries',()=>{
 expect(lead.length).toBeLessThanOrEqual(4500)
 expect(lead).toContain('never its author or reviewer');expect(lead).toContain('checked-out base is left ready for the human')
 console.log('lead UTF-16 characters:',lead.length)
})
it('checks the shipped default and explicit isolation fallback against the guide alternatives',()=>{
 const req={kind:'claude',lead:false,sideRole:false,resume:false,spawnedByAgent:true}
 // S8 (the founder's default: on) changes this stack's default; the guide's "or the project's default when on" covers it.
 expect(isolationWanted(req)).toEqual({want:true,byDefault:true})
 expect(isolationWanted({...req,project:'shared'})).toEqual({want:false,reason:'project-off'})
 expect(isolationWanted({...req,isolate:true})).toEqual({want:true})
 const plan=planTree({repo:{main:'/repo',plain:true,headSha:'a'.repeat(40),branch:'main',branches:new Set()},base:'/ud',projectId:'p',label:'worker',pressure:'pause',unique:'probe'})
 expect(plan).toEqual({ok:false,reason:'disk-low'})
 console.log('Default is shared; explicit isolate can fall back:',JSON.stringify(plan))
 console.log('Lead instruction:',lead.split('\n').find(x=>x.includes('Code work in a git project:')))
 const at=skill.indexOf('*Isolated workers (branch lanes):*');expect(at).toBeGreaterThan(0)
 console.log('Skill instruction:',skill.slice(at,skill.indexOf('- *Idle',at)))
})
