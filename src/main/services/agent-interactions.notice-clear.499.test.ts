import { mkdtemp } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { expect, it, vi } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { InteractionStore } from './agent-interactions'
import { InteractionNoticePump } from './interaction-notices'
import { createHealthActions, type HealthActionDeps } from './workspace-health/actions'
import { WorkspaceHealthService } from './workspace-health/service'

async function fixture() {
  const path = join(trackTempDir(await mkdtemp(join(tmpdir(), 'hw499-clear-'))), 'history.json')
  const store = new InteractionStore(path)
  const item = await store.begin({kind:'message', text:'full saved text', source:{paneId:'sender',sessionId:'s',title:'Sender'},target:{paneId:'target',sessionId:'t',title:'Target'}})
  await store.finish(item.id,'failed','not sent')
  return {path,store,item}
}
it('human acknowledgement is durable even when the sender never received its notice', async () => {
  const {path,store,item}=await fixture()
  expect(await store.acknowledgeNotice(item.id)).toBe(true)
  await store.dispose()
  const restart=new InteractionStore(path)
  expect((await restart.stats()).unresolvedNotices).toBe(0)
  expect((await restart.get(item.id))?.text).toBe('full saved text')
  expect(await restart.acknowledgeNotice(item.id)).toBe(true)
  await restart.dispose()
})
it('retiring a gone sender clears delivered and undelivered notices but preserves an offline existing sender', async () => {
  const {store,item}=await fixture()
  const delivered=await store.begin({...item,source:{...item.source,paneId:'gone'}})
  await store.finish(delivered.id,'failed','not sent')
  await store.noticeDelivered(delivered.id,(await store.notices()).find(n=>n.interactionId===delivered.id)!.revision)
  const send=vi.fn(async()=>true)
  const pump=new InteractionNoticePump(store,{paneExists:p=>p==='sender',sessionForPane:()=>undefined,deliver:send,log:()=>{}})
  await pump.tick()
  expect((await store.notices()).map(n=>n.interactionId)).toEqual([item.id])
  expect(send).not.toHaveBeenCalled()
  await store.dispose()
})
it('Health requires human preview/confirm, clears only the previewed revisions, and leaves message text', async () => {
  const {store,item}=await fixture()
  const actions=createHealthActions({noticeReviewBatch:(uncertain:boolean)=>store.noticeReviewBatch(uncertain),acknowledgeNotices:refs=>store.acknowledgeNotices(refs)} as HealthActionDeps)
  const service=new WorkspaceHealthService({base:async()=>({snapshot:{now:Date.now(),bootAt:0,panes:[],runs:[],interactions:[],terminals:null,notifications:null,interactionStore:await store.stats()},errors:[]}),enrich:async()=>[]},actions,{publish:()=>{},toast:()=>{}})
  try {
    const report=await service.evaluate()
    const f=report.findings.find(f=>f.code==='interactions-expired-at-restart')!
    const action=f.actions.find(a=>a.kind==='acknowledge-interaction-notices')!
    expect(action).toBeDefined()
    expect((await service.act(f.id,action.id,{via:'mcp',apply:true})).ok).toBe(false)
    expect((await service.act(f.id,action.id,{via:'ui',apply:true})).ok).toBe(false)
    const preview=await service.act(f.id,action.id,{via:'ui'})
    expect(preview.applied).toBe(false)
    expect((await store.stats()).unresolvedNotices).toBe(1)
    // A fresh failure of the same interaction must survive a stale confirmation.
    await store.finish(item.id,'failed','new failure')
    const old=await service.act(f.id,action.id,{via:'ui',apply:true,...preview.applyWith})
    expect(old.ok).toBe(true)
    expect((await store.stats()).unresolvedNotices).toBe(1)
    const fresh=await service.act(f.id,action.id,{via:'ui'})
    expect((await service.act(f.id,action.id,{via:'ui',apply:true,...fresh.applyWith})).applied).toBe(true)
    expect((await store.stats()).unresolvedNotices).toBe(0)
    expect((await store.get(item.id))?.text).toBe('full saved text')
    await store.finish(item.id,'failed','another failure')
    expect((await store.stats()).unresolvedNotices).toBe(1)
  } finally { service.stop(); await store.dispose() }
})
