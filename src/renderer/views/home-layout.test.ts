import { expect, it } from 'vitest'
import { arrangeHome, emptyLayout, headerLayoutKey, MAX_LAYOUT_ITEMS, moveLayout, readLayout } from './home-layout'
import { homeContainers } from './home-containers'
import { homeMapModel } from './home-map-model'
import type { GraphRunView } from './graph-model'
const run = (id: string, parentRunId?: string): GraphRunView => ({ runId: id, graph: 'Same title', root: '/p', domainId: 'project', parentRunId, nodes: { worker: { state: 'working', paneId: 'p', sessionId: 'old-pty' } }, edges: { worker: [] }, verifies: {}, concurrency: 1, paused: false, startedAt: 1 } as unknown as GraphRunView)
it('bounds and sanitizes malformed, future, huge and hostile saved data', () => {
  for (const input of [null, '{', 'null', '{"version":2,"positions":{}}', 'x'.repeat(2_000_001)]) expect(readLayout(input)).toEqual(emptyLayout())
  const result = readLayout(JSON.stringify({ version: 1, positions: { '__proto__': { x: 1, y: 2 }, 'node:ok': { x: -3, y: 12, parents: ['header:ok', {}, 'bad'] }, 'node:bad': { x: 1e100, y: 0, parents: [] }, 'node:null': null }, viewport: { x: 1, y: 2, zoom: 999 } }))
  expect(result.positions['node:ok']).toEqual({ x: -3, y: 12, parents: ['header:ok'] }); expect(Object.keys(result.positions)).toEqual(['node:ok']); expect(result.viewport).toBeUndefined()
  const huge = Object.fromEntries(Array.from({ length: MAX_LAYOUT_ITEMS + 100 }, (_, i) => [`node:${i}`, { x: i, y: 1, parents: [] }]))
  expect(Object.keys(readLayout(JSON.stringify({ version: 1, positions: huge })).positions)).toHaveLength(MAX_LAYOUT_ITEMS)
})
// Removed: 'run drag carries nested cards and expanded stages' — runs are no longer map cards (Addendum 12); superseded by home-run-badges.test.ts.
it('moves hidden remembered children with their project and restores them after expansion', () => {
  const raw = homeMapModel([run('parent')], [], [], { expandedRuns: ['parent'], now: 10 })
  const saved = emptyLayout(); const before = arrangeHome(raw, saved)
  arrangeHome(homeMapModel([run('parent')], [], [], { now: 10 }), saved)
  const moved = moveLayout(saved, headerLayoutKey('project', 'project'), { x: 100, y: 200 })
  const restored = arrangeHome(raw, readLayout(JSON.stringify(moved)))
  restored.nodes.forEach((n, i) => { expect(n.x).toBe(before.nodes[i].x + 100); expect(n.y).toBe(before.nodes[i].y + 200) })
})
it('does not save session-only agents under a PTY identity', () => {
  const raw = homeMapModel([], [{ sessionId: 'transient-pty', title: 'Agent', state: 'working' }], [], {})
  const saved = emptyLayout(); arrangeHome(raw, saved)
  expect(Object.keys(readLayout(JSON.stringify(saved)).positions).some(k => k.includes('transient-pty'))).toBe(false)
})

it('round-trips bounded projection metadata and ignores malformed offsets',()=>{
 const positions={'node:ok':{x:10,y:20,parents:[],manual:false,detailHeight:32,projection:{x:0,y:-40,scope:'123:456',disclosure:'123',source:{x:10,y:20}}},'node:bad':{x:10,y:20,parents:[],detailHeight:33,projection:{x:1e100,y:0,scope:'bad',disclosure:'x'.repeat(33)}}}
 const read=readLayout(JSON.stringify({version:1,positions}));expect(read.positions['node:ok']).toEqual(positions['node:ok']);expect(read.positions['node:bad'].projection).toBeUndefined();expect(read.positions['node:bad'].detailHeight).toBeUndefined();expect(readLayout(JSON.stringify(read))).toEqual(read)
})

it('restores cached footprints and collapsed projection at a different dock width',()=>{
 const agents=[0,1,2].flatMap(project=>Array.from({length:project?3:12},(_,i)=>({paneId:`p${project}a${i}`,sessionId:`session-${project}-${i}`,title:`Worker ${i}`,projectId:`p${project}`,projectName:`Project ${project}`,group:'Workers',state:'working' as const})))
 const layout=emptyLayout(),options={collapsedGroups:['p0::Workers'],layoutWidth:1600}
 const model=arrangeHome(homeMapModel([],agents,[],options),layout),before=homeContainers(model,layout.sizes)
 const snapshot=JSON.stringify(layout),restored=readLayout(snapshot)
 const after=arrangeHome(homeMapModel([],agents,[],{...options,layoutWidth:700}),restored)
 expect(homeContainers(after,restored.sizes)).toEqual(before)
 expect(after.nodes.map(n=>[n.id,n.x,n.y,n.detailHeight])).toEqual(model.nodes.map(n=>[n.id,n.x,n.y,n.detailHeight]))
 expect(restored).toEqual(JSON.parse(snapshot))
})
