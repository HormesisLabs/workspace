/** 707 A r2: replay of the founder's recorded 25 Nov roster and layout (lane snapshot, outside the repo) with a new lead and a new
 *  Secretary, through reconcile -> arrange -> compress: no two Leadership cards at one spot, no overlap with a sibling box. Skipped
 *  where the snapshot is absent (CI, other machines). */
import { existsSync, readFileSync } from 'node:fs'
import { foldAsleep } from './fold-rule'
import { homeMapModel } from '../home-map-model'
import { compactProjects } from './group-slots'
const D='/Users/alexmorgan/Work/HormesisWorkspace/tmp/next191/707-home-visibility'
const HAVE = existsSync(D+'/snap/agents-active.json') && existsSync(D+'/snap/ls/hw.home.layout.v1.json')
const a = (HAVE ? JSON.parse(readFileSync(D+'/snap/agents-active.json','utf8')).agents : []) as any[]
const L = HAVE ? JSON.parse(readFileSync(D+'/snap/ls/hw.home.layout.v1.json','utf8')) : { version: 1, positions: {} }
const now = Math.max(...a.map(x=>x.lastActivityMs??0))+1000
const lastLead = new Map<string, any>()
for (const x of a) if (x.lead && !x.archived) { const p = lastLead.get(x.projectId); if (!p || (x.lastActivityMs ?? 0) > (p.lastActivityMs ?? 0)) lastLead.set(x.projectId, x) }
const map = (x: any) => { const asleep = !!x.archived || x.state === 'asleep'
  return { ...x, archived: undefined, projectName: x.project, asleep, archivedAt: x.archivedAt, archivedByHand: x.archiveReason === 'manual', retired: x.archiveReason === 'retire', asleepLead: asleep && !!x.lead, mainLead: lastLead.get(x.projectId) === x, archivedTier: !!x.archived && !x.lead && now - (x.archivedAt ?? now) > 7*86400e3, lastOutputAt: x.lastAgentOutputAt, spawnedBy: x.spawnedByPaneId, noAgent: false } as any }
const recent: Record<string, number> = {}; for (const x of a) if (x.lastHumanInputAt) recent[x.tabId] = x.lastHumanInputAt
const liveProjects = new Set(a.filter(x => !x.archived && x.state !== 'asleep').map(x => x.projectId ?? x.project))
const proj = (n:string)=>a.find(x=>x.project===n)
const mk=(project:string,name:string,o:any)=>({ sessionId:'s-'+name, tabId:'t-'+name, paneId:'p-'+name, kind:'claude', claudeSessionId:null, codexSessionId:null, cwd:'/x', title:name, displayName:name, role:o.role??'', lead:!!o.lead, leadVia:o.lead?'lead-group':null, state:o.state??'working', lastHumanInputAt:null, lastAgentOutputAt:now-1000, lastActivityMs:now-1000, lastActivityAt:now-1000, idleForMs:1000, isSelf:false, agentIdentity:{name,role:o.role??'',source:'automatic'}, projectId:proj(project).projectId, project, group:o.group??'Lead', liveness:'live', lastOutputAt:now-1000, projectName:project, spawnedBy: o.spawnedBy, asleep:false })

import {it,expect} from 'vitest'
import { readLayout,arrangeHome } from '../home-layout'
import {homeCompress} from '../home-compress'
import {homeContainers} from '../home-containers'
import {reconcileHomeMembership} from '../home-layout-engine'
import {slotLookup} from './group-slots'
it.skipIf(!HAVE).each(['HormesisWorkspace','Roboshop','LogRaven'])('replay saved %s layout with a new lead and Secretary',p=>{
 const layout=readLayout(JSON.stringify(L))
 const extras=[mk(p,'new-lead',{lead:true,role:'Lead'}),mk(p,'new-sec',{role:'Secretary'})]
 const r=foldAsleep([...a.map(map),...extras],{now,windowMs:2*3600e3,recent,open:new Set(),showGroup:()=>false,liveProjects})
 const raw=homeMapModel([],r.shown as any,[],{now,recent,slotOf:slotLookup(layout),compactOf:compactProjects(layout)})
 for(const n of raw.nodes) if(n.extraRow!==undefined||n.sharedCell!==undefined) n.cardSlotHeight=36
 const saved=reconcileHomeMembership(raw,layout)
 const out=homeCompress(arrangeHome(raw,saved),saved).model
 const bs=homeContainers(out,saved.sizes).filter(b=>b.kind==='group'&&b.projectKey===proj(p).projectId)
 const lead=bs.find(b=>b.key.includes('@leadership'))!
 const hits=bs.filter(b=>b!==lead && Math.min(b.right,lead.right)>Math.max(b.left,lead.left) && Math.min(b.bottom,lead.bottom)>Math.max(b.top,lead.top))
 const ns=out.nodes.filter(n=>n.leadership&&n.projectKey===proj(p).projectId)
 const collisions=ns.filter((n,i)=>ns.slice(0,i).some(o=>n.x===o.x&&n.y===o.y))
 expect(extras.every(e=>ns.some(n=>n.agent?.paneId===e.paneId))).toBe(true)
 expect(hits).toHaveLength(0)
 expect(collisions).toHaveLength(0)
})
