// 439 s2 r2: adopted unchanged from Hani F.'s final review of s2 (s2/reviewer-evidence/hana-s2-review.test.ts; PM ruling: adopt both probe files).
import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SecretStore, ORG_PROJECT } from './store'
import { resetRedactorForTest } from './redactor'
let dir: string, store: SecretStore
const name = 'REVIEW_KEY', caller = { paneId: 'synthetic-pane', agent: 'Synthetic Lead' }
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'hana-s2-')); store = new SecretStore(dir, { available: () => true, encrypt: s => Buffer.from(s).toString('hex'), decrypt: s => Buffer.from(s, 'hex').toString() }) })
afterEach(() => { resetRedactorForTest(); rmSync(dir, {recursive:true, force:true}) })
async function seed(projectId = 'a') {
 const {request} = await store.request({ projectId, projectName: projectId, name, purpose:'synthetic test', scope:'project', destinations:['exec'], requesterPaneId:caller.paneId, requesterSessionId:'session', requestedBy:caller.agent })
 expect((await store.submit(request.id, 'synthetic-secret-never-real-123')).ok).toBe(true)
}
const share = (projectId='a', toProjects=['b']) => store.agentShare({projectId, name, toProjects, ...caller})
it('Founder only survives shared-to-project Undo', async () => {
 await seed(); const r = await share(); if (!r.ok) throw Error(r.error)
 await store.setFounderOnly(ORG_PROJECT,name,true)
 expect((await store.orgUndoShare(r.record.id)).ok).toBe(true)
 expect(await share()).toMatchObject({ok:false,status:403})
})
it('Founder only survives project rotation', async () => {
 await seed(); await store.setFounderOnly('a',name,true)
 const r = await store.rotate('a',name,{...caller,sessionId:'session',projectName:'a'}); if(!r.ok) throw Error(r.error)
 expect((await store.submit(r.request.id,'synthetic-rotated-value-456')).ok).toBe(true)
 expect(await share()).toMatchObject({ok:false,status:403})
})
it('Founder only survives human promotion', async () => {
 await seed(); await store.setFounderOnly('a',name,true)
 expect((await store.orgPromote('a',name,{projects:['b']})).ok).toBe(true)
 expect(await share('a',['c'])).toMatchObject({ok:false,status:403})
})
it('an authorized in-flight use is audited after Undo removes its grant', async () => {
 await seed(); const r=await share(); if(!r.ok) throw Error(r.error)
 const use=await store.checkUse('b',[name],'exec',caller); expect(use.ok).toBe(true)
 await store.orgUndoShare(r.record.id)
 await store.noteUse('b',[name],caller,'exec completed after Undo')
 const events=readFileSync(join(dir,'audit.jsonl'),'utf8').trim().split('\n').map(s=>JSON.parse(s))
 expect(events.filter(e=>e.event==='use' && e.projectId==='b'), 'completed authorized use must not disappear from audit').toHaveLength(1)
 expect((await store.checkUse('b',[name],'exec',caller)).ok).toBe(false)
})
it('an old Undo cannot demote a replacement key owned by another project', async () => {
 await seed(); const r=await share(); if(!r.ok) throw Error(r.error)
 await store.revoke(ORG_PROJECT,name,{paneId:null,agent:'human'})
 await seed('b'); expect((await share('b',['a'])).ok).toBe(true)
 await store.orgSetShare(name,{projects:['a']})
 await store.orgUndoShare(r.record.id)
 const snap=await store.orgSnapshot()
 expect(snap.keys[0]?.promotedFrom?.projectId).toBe('b')
})
