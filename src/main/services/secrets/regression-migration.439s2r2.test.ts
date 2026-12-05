// 439 s2 r3: adopted unchanged from Hani F.'s re-review of s2 r2 (s2/r2/reviewer-evidence/regression-migration.439s2r2.test.ts; PM ruling: adopt it).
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
it('incarnation and Founder only persist through restart, rotation, promotion and demotion',async()=>{
 await seed();const inc=disk().secrets[0].inc;expect(inc).toEqual(expect.any(String));const s=await share();expect(s.inc).toBe(inc)
 await store.setFounderOnly(ORG_PROJECT,name,true);store=new SecretStore(dir,cipher);await store.ready();expect(disk().orgSecrets[0].inc).toBe(inc)
 const rot=await store.orgRotate(name,'Org');if(!rot.ok)throw Error(rot.error);await store.submit(rot.request.id,'synthetic-new-value-rotated')
 store=new SecretStore(dir,cipher);expect((await store.orgUndoShare(s.id)).ok).toBe(true);expect(disk().secrets[0]).toMatchObject({inc,founderOnly:true})
 expect((await store.agentShare({projectId:'a',name,toProjects:['c'],...caller})).ok).toBe(false)
})
it('migration must not treat two absent incarnations as proof for an old Undo',async()=>{
 await seed();const old=await share();await store.revoke(ORG_PROJECT,name,{paneId:null,agent:'human'})
 await seed('synthetic-replacement-value');await store.orgPromote('a',name,{projects:['a']})
 legacy() // exactly the fields available in an s2 (pre-r2) file
 const before=readFileSync(join(dir,'store.json'),'utf8')
 expect(await store.orgUndoShare(old.id),'legacy stale Undo must fail closed').toMatchObject({ok:false})
 expect(readFileSync(join(dir,'store.json'),'utf8')).toBe(before)
})
it('legacy keys acquire persistent identity before authorizing a use',async()=>{
 await seed();legacy();const u=await use();expect(u.auth[0].inc,'legacy authorization must name a key incarnation').toEqual(expect.any(String))
 store=new SecretStore(dir,cipher);const next=await use();expect(next.auth[0].inc).toBe(u.auth[0].inc)
})
it('1000 later authorizations cannot erase an already-running use audit',async()=>{
 await seed();await share();const first=await use('b')
 for(let i=0;i<1000;i++)await use('a')
 await store.noteUse('b',[name],caller,'first use completed',first.auth)
 expect(events().filter(e=>e.event==='use'&&e.projectId==='b'),'evicted capture must not be mistaken for completed use').toHaveLength(1)
})
it('a failed audit append does not consume the capture before a retry',async()=>{
 await seed();await share();const u=await use('b');const spy=vi.spyOn(fs,'appendFile').mockRejectedValueOnce(Object.assign(Error('synthetic disk failure'),{code:'EIO'}))
 await expect(store.noteUse('b',[name],caller,'use completed',u.auth)).rejects.toThrow('synthetic disk failure');spy.mockRestore()
 await store.noteUse('b',[name],caller,'use completed',u.auth)
 expect(events().filter(e=>e.event==='use'),'retry must append the use that failed to persist').toHaveLength(1)
})
it('captures have no value, completion dedupes, audit text is redacted and no capture accumulates on disk',async()=>{
 await seed();await share();const before=disk();const u=await use('b');expect(JSON.stringify(u.auth)).not.toContain(value)
 await store.noteUse('b',[name],{...caller,agent:value},`synthetic detail ${value}`,u.auth)
 const first=readFileSync(join(dir,'audit.jsonl'),'utf8');expect(first).not.toContain(value)
 for(let i=0;i<10;i++)await store.noteUse('b',[name],caller,'repeated',u.auth)
 expect(readFileSync(join(dir,'audit.jsonl'),'utf8')).toBe(first);expect(events().filter(e=>e.event==='use')).toHaveLength(1)
 expect(Object.keys(disk()).sort()).toEqual(Object.keys(before).sort());expect(JSON.stringify(disk())).not.toContain(u.auth[0].id)
})
