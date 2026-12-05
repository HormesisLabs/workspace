import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ORG_PROJECT, SecretStore, type RequestInput, type SecretCipher } from './store'
import { redactSecrets, resetRedactorForTest } from './redactor'

/**
 * 439 slice 1: shared (org) keys in the 306 store. Made-up values only; the fake cipher's ciphertext never contains
 * the plaintext, so "not in the file" is a real check.
 */
const FAKE = 'fake-sk-ORG-0000-NOT-REAL'
const FAKE2 = 'fake-sk-ORG-1111-NOT-REAL'
const cipher = (available = true): SecretCipher => ({
  available: () => available,
  encrypt: (p) => Buffer.from([...p].reverse().join(''), 'utf8').toString('hex'),
  decrypt: (e) => [...Buffer.from(e, 'hex').toString('utf8')].reverse().join(''),
})
const input = (over: Partial<RequestInput> = {}): RequestInput => ({
  projectId: 'p1', projectName: 'Roboshop', name: 'ELEVENLABS_API_KEY', purpose: 'voiceovers', scope: 'project',
  destinations: ['exec'], requesterPaneId: 'pane-a', requesterSessionId: 'sess-a', requestedBy: 'Nora', ...over,
})
const nora = { paneId: 'pane-a', agent: 'Nora' }
const zoe = { paneId: 'pane-z', agent: 'Zoe' }

let dir: string
let now: number
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'hw439-store-')); now = Date.parse('2026-10-17T08:00:00Z') })
afterEach(() => { resetRedactorForTest(); rmSync(dir, { recursive: true, force: true }) })
const disk = () => readFileSync(join(dir, 'store.json'), 'utf8')
const audit = () => readFileSync(join(dir, 'audit.jsonl'), 'utf8')

/** A project key in p1 (the founder typed it in 306's dialog), then shared by the founder. */
async function shared(s: SecretStore, share: Parameters<SecretStore['orgPromote']>[2] = { projects: ['p2'] }) {
  const { request } = await s.request(input({ destinations: ['exec', 'env-file'], envFile: '.env.local' }))
  expect(await s.submit(request.id, FAKE)).toMatchObject({ ok: true })
  expect(await s.orgPromote('p1', 'ELEVENLABS_API_KEY', share)).toEqual({ ok: true })
}

/** BirdBite (p2) asks, the founder allows. */
async function allowP2(s: SecretStore, destinations: RequestInput['destinations'] = ['exec']) {
  const a = await s.askOrg(input({ projectId: 'p2', projectName: 'BirdBite', requesterPaneId: 'pane-z', requesterSessionId: 'sess-z', requestedBy: 'Zoe', destinations }))
  if (!a?.ok) throw new Error(`no ask: ${JSON.stringify(a)}`)
  expect(await s.orgAllow(a.request.id)).toMatchObject({ ok: true })
  return a.request
}


// s1 r2 adaptation (typecheck only): the shared fixture's helpers this probe does not call.
void [writeFileSync, nora, disk, audit, allowP2]
describe('independent lifecycle replay and propagation',()=>{
 it('expired card cannot allow; next use must raise a replacement without a timer sweep',async()=>{
  const s=new SecretStore(dir,cipher(),()=>now);await shared(s);
  const a=await s.askOrg(input({projectId:'p2'}));if(!a?.ok)throw Error('ask');
  now+=86400001;
  expect.soft(await s.checkUse('p2',['ELEVENLABS_API_KEY'],'exec',zoe)).toMatchObject({ok:false,ask:'ELEVENLABS_API_KEY'});
  expect(await s.orgAllow(a.request.id)).toMatchObject({ok:false});
  expect(await s.checkUse('p2',['ELEVENLABS_API_KEY'],'exec',zoe)).toMatchObject({ok:false});
 });
 it('all grants follow rotation and revoke; closed and unshared cards cannot be replayed after reload',async()=>{
  let s=new SecretStore(dir,cipher(),()=>now);await shared(s,'all');
  const a=await s.askOrg(input({projectId:'p2'}));const b=await s.askOrg(input({projectId:'p3'}));if(!a?.ok||!b?.ok)throw Error('asks');
  expect(await s.orgAllow(a.request.id)).toMatchObject({ok:true});expect(await s.orgAllow(b.request.id)).toMatchObject({ok:true});
  expect(await s.orgAllow(a.request.id)).toMatchObject({ok:false});
  const rot=await s.orgRotate('ELEVENLABS_API_KEY','Org');if(!rot.ok)throw Error('rotate');await s.submit(rot.request.id,FAKE2);
  s=new SecretStore(dir,cipher(),()=>now);await s.ready();
  for(const p of ['p1','p2','p3'])expect(await s.checkUse(p,['ELEVENLABS_API_KEY'],'exec',zoe)).toMatchObject({ok:true,values:{ELEVENLABS_API_KEY:FAKE2}});
  expect(redactSecrets(FAKE2)).not.toContain(FAKE2);
  await s.orgSetShare('ELEVENLABS_API_KEY',{projects:['p1']});await s.orgSetShare('ELEVENLABS_API_KEY','all');
  expect(await s.orgAllow(a.request.id)).toMatchObject({ok:false});
  expect(await s.checkUse('p2',['ELEVENLABS_API_KEY'],'exec',zoe)).toMatchObject({ok:false});
  await s.revoke(ORG_PROJECT,'ELEVENLABS_API_KEY',{paneId:null,agent:'human'});
  s=new SecretStore(dir,cipher(),()=>now);
  for(const p of ['p1','p2','p3'])expect(await s.checkUse(p,['ELEVENLABS_API_KEY'],'exec',zoe)).toMatchObject({ok:false});
  expect((await s.orgSnapshot()).keys).toEqual([]);
 });
});
