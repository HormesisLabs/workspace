// 439 s2 r4: the last two cases of Hani F.'s final review of s2 r3, adopted unchanged with the file's own imports and helpers (s2/r3/reviewer-evidence/regression-final.439s2r3.test.ts; PM ruling: adopt them).
import { afterEach,beforeEach,expect,it,vi } from 'vitest'
import { mkdtempSync,readFileSync,writeFileSync,rmSync,promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SecretStore,ORG_PROJECT } from './store'
import { resetRedactorForTest } from './redactor'
let dir:string,store:SecretStore
const name='SYNTHETIC_KEY',value='synthetic-never-real-439-r2-value',caller={paneId:'synthetic-pane',agent:'Synthetic Lead'}
const cipher={available:()=>true,encrypt:(s:string)=>Buffer.from(s).toString('hex'),decrypt:(s:string)=>Buffer.from(s,'hex').toString()}
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),'hana-439r2-'));store=new SecretStore(dir,cipher)})
afterEach(()=>{vi.restoreAllMocks();resetRedactorForTest();rmSync(dir,{recursive:true,force:true})})
const disk=()=>JSON.parse(readFileSync(join(dir,'store.json'),'utf8'))
const events=()=>readFileSync(join(dir,'audit.jsonl'),'utf8').trim().split('\n').map(x=>JSON.parse(x))
async function seed(v=value){const {request}=await store.request({projectId:'a',projectName:'A',name,purpose:'Synthetic',scope:'project',destinations:['exec'],requesterPaneId:caller.paneId,requesterSessionId:'synthetic-session',requestedBy:caller.agent});expect((await store.submit(request.id,v)).ok).toBe(true)}
async function share(){const r=await store.agentShare({projectId:'a',name,toProjects:['b'],...caller});if(!r.ok)throw Error(r.error);return r.record}
async function use(p='a'){const r=await store.checkUse(p,[name],'exec',caller);if(!r.ok)throw Error(r.error);return r}
function legacy(){const f=disk();for(const s of f.secrets??[])delete s.inc;for(const s of f.orgSecrets??[])delete s.inc;for(const s of f.orgShares??[]){delete s.inc;if(s.promoted)delete s.promoted.inc}for(const g of f.orgGrants??[])delete g.id;writeFileSync(join(dir,'store.json'),JSON.stringify(f));store=new SecretStore(dir,cipher)}
it('denial after authorization is retryable and dedupes after success',async()=>{
 await seed();const u=await use();const spy=vi.spyOn(fs,'appendFile').mockRejectedValueOnce(Error('synthetic denial append failure'))
 await expect(store.deny('a',[name],caller,'synthetic execution failure',u.auth)).rejects.toThrow('denial append');spy.mockRestore()
 await store.deny('a',[name],caller,'synthetic execution failure',u.auth)
 await store.deny('a',[name],caller,'synthetic execution failure',u.auth)
 expect(events().filter(e=>e.event==='denied'&&e.detail==='synthetic execution failure')).toHaveLength(1)
})
it('retry of a partially failed multi-key denial must not duplicate the first settled capture',async()=>{
 await seed();const other='OTHER_KEY';const q=await store.request({projectId:'a',projectName:'A',name:other,purpose:'Synthetic',scope:'project',destinations:['exec'],requesterPaneId:caller.paneId,requesterSessionId:'s',requestedBy:caller.agent});await store.submit(q.request.id,'synthetic-other-value')
 const u=await store.checkUse('a',[name,other],'exec',caller);if(!u.ok)throw Error(u.error)
 const append=fs.appendFile.bind(fs);let count=0;const spy=vi.spyOn(fs,'appendFile').mockImplementation((...args:any[])=>{if(++count===2)return Promise.reject(Error('synthetic second denial append failure'));return (append as any)(...args)})
 await expect(store.deny('a',[name,other],caller,'exec failed to run',u.auth)).rejects.toThrow('second denial append');spy.mockRestore()
 await store.deny('a',[name,other],caller,'exec failed to run',u.auth)
 expect(events().filter(e=>e.event==='denied'&&e.detail==='exec failed to run').map(e=>e.name)).toEqual([name,other])
})
// The source file's helpers the two adopted cases do not use (kept so the cases stay byte-identical to the source).
void ORG_PROJECT; void share; void legacy
