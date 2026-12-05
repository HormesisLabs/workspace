import { sizeSignature } from './home/geometry-document'
import { homeProjectRegions } from './home-default-layout'
import { GROUP_HUG_MIN_RIGHT, collapsedGroupBox, contentBox } from './home-traffic'
import { TREE_GAPS } from './home-tree-metrics'
import { headerLayoutKey, nodeLayoutKey, type HomeLayout } from './home-layout'
import type { HomeMapModel } from './home-map-model'
import { slotBox } from './home/group-slots'
/** How much larger than its content an arrangement's saved size may be before it is stale (2 × the tree's padding). */
const SIZE_SLACK=2*TREE_GAPS.padding
/** Legacy per-stop trial boxes remain available to isolated layout callers/tests.
 * The renderer uses persisted world rectangles at every stop. Zoom never derives
 * a replacement container arrangement (supersedes §11.3d's packed-stop rebuild). */
export interface StopContainerBoxes { groups: ReadonlyMap<string,{left:number;top:number;right:number;bottom:number}>; projects: ReadonlyMap<string,{left:number;top:number;right:number;bottom:number}> }
export interface HomeContainer { key:string; sizeKey:string; title:string; kind:'project'|'group'|'run'; projectKey:string; left:number; top:number; right:number; bottom:number; minWidth:number; minHeight:number }
/** Resizing changes the enclosing surface only. Child coordinates and membership are immutable. */
/** `slotOf` is the room a card takes in its group's hug: its class box (`contentBox`, what is drawn). The at-rest settle
 *  passes `restingSlot` (209 r2), so the saved arrangement it stacks is the one it always stacked and no card moves. */
export function homeContainers(model:HomeMapModel, sizes:HomeLayout['sizes'], _hug:(projectKey:string)=>boolean=()=>false, stopBoxes?:StopContainerBoxes, slotOf:(n:HomeMapModel['nodes'][number])=>{left:number;top:number;right:number;bottom:number}=contentBox):HomeContainer[] {
 // Stored world boxes win over content class, activity and LOD. Sizes only differ
 // during an explicit engine resize/minimum calculation, which derives a trial.
 if (!stopBoxes && model.containerGeometry?.sizes === sizeSignature(sizes)) {
  // 228: groups by header key once (the first, as `find` had it), not a scan per container (O(containers × groups) per render).
  const byKey = new Map<string, HomeMapModel['groups'][number]>()
  for (const g of model.groups) { const k = headerLayoutKey(g.kind,g.key); if (!byKey.has(k)) byKey.set(k, g) }
  return model.containerGeometry.containers.map(c => {
   const group = byKey.get(c.key)
   // Disclosure paints a header in the existing document slot; it never closes
   // the space around siblings. Expanded geometry remains stored for reopening.
   // 201: a collapsed group's header row keeps the width the human gave it (a pinned `:collapsed` size); else its default strip.
   const strip = sizes?.[`${c.key}:collapsed`]
   return { ...c, title: group?.title ?? c.title, ...(group?.kind === 'group' && group.collapsed ? { right: c.left + (strip?.pinned ? strip.width : Math.min(296, c.right-c.left)), bottom: c.top + 44, sizeKey: `${c.key}:collapsed` } : {}) }
  })
 }
 // 216b: a HELD group (`holdSize`, set by settle) is sized like a pinned one, unless the human already pinned it.
 const held=model.groups.filter(g=>g.kind==='group'&&!g.collapsed&&g.holdSize&&!sizes?.[`${headerLayoutKey('group',g.key)}:expanded`]?.pinned)
 if(held.length)sizes={...sizes,...Object.fromEntries(held.map(g=>[`${headerLayoutKey('group',g.key)}:expanded`,{...g.holdSize!,pinned:true}]))}
 const all:HomeContainer[]=[]
 /** `wide`: an arrangement's width is not a hint but the row's (a leads band spans its row, each lead owns a cell). */
 const add=(key:string,title:string,kind:HomeContainer['kind'],projectKey:string,box:{left:number;top:number;right:number;bottom:number},collapsed=false,header=false,wide=false,derived=false)=>{
  // A collapsed group is drawn as its header only: a size saved while it was expanded (or resized) is never drawn.
  // GAPS 23: a pinned size (the human sized it) always holds; an arrangement's size holds only while the content still
  // fits inside it with the tree's padding to spare — a card that left never leaves a void.
  // §11.3d + Q4=B: a DERIVED box (`stopBoxes`, at a packed stop) never takes the saved size. The saved size is the
  // record of a NEAR resize, and Q4=B made resizing a container a Near-only gesture — so applying it at a packed stop
  // stretches a box the stop's own flow already placed its neighbours against, and the box runs into the group below.
  // Measured, captured-140 at "Mid · groups at 55 %": workspace Backend drawn 199.22 tall against the 140 the flow
  // strode, Frontend 171.67 against 98.67 — 3 hit-rect overlaps (Backend x Design, Frontend x Ops, Frontend x Agent 57).
  const sizeKey=`${key}:${collapsed?'collapsed':'expanded'}`,minWidth=box.right-box.left,minHeight=box.bottom-box.top,stored=header||derived?undefined:sizes?.[sizeKey]
  const saved=stored&&(stored.pinned||((wide||stored.width<=minWidth+SIZE_SLACK)&&stored.height<=minHeight+SIZE_SLACK))?stored:undefined
  const next={key,sizeKey,title,kind,projectKey,...box,minWidth,minHeight,right:box.left+Math.max(minWidth,saved?.width??0),bottom:box.top+Math.max(minHeight,collapsed?0:saved?.height??0)};all.push(next)
 }
 // Indexed once: containers are measured on every render, so lookups must not scan every node per container.
 const byGroup=new Map<string,HomeMapModel['nodes']>(),push=(key:string,n:HomeMapModel['nodes'][number])=>{const list=byGroup.get(key);if(list)list.push(n);else byGroup.set(key,[n])}
 for(const n of model.nodes){if(n.kind==='group'&&n.group)push(`group|${n.group.key}`,n);else if(n.kind==='agent')push(`agent|${n.projectKey}|${n.projectKey}::${n.leadership?'@leadership':n.agent?.group?.trim()||'Ungrouped'}`,n)}
 for(const g of model.groups.filter(g=>g.kind==='group')){
  const members=[...(byGroup.get(`group|${g.key}`)??[]),...(byGroup.get(`agent|${g.projectKey}|${g.key}`)??[])]
  // GAPS 23: a group hugs its content — its cards' slots (a lead's the lead Mid-card slot the LOD draws it in, as the
  // tree sizes it) plus 6 px, never its layout column; the floor is its header (one card + padding). A saved size is a
  // pin (a resize / "Fit content to container"): `add` keeps it. A collapsed group is its header only.
  // A pinned box is the human's: it floors at the cards themselves (compression handles them), not the lead slots.
  const boxes=members.map(n=>slotOf(n)),x=g.x??0
  const perStop=stopBoxes?.groups.get(headerLayoutKey('group',g.key))
  // A collapsed group is a header strip: a packed stop RELOCATES it (its box is the same size, in the stop's flow) and
  // never resizes it. Without this it would keep its saved Near rect while its project moved out from under it.
  // 201: its width is the human's (a pinned `:collapsed` size, `add` keeps it); its height stays the header's.
  if(g.collapsed){add(headerLayoutKey('group',g.key),g.title,'group',g.projectKey??'',perStop??collapsedGroupBox(x,g.y,g.width??320),true,false,false,!!perStop);continue}
  if(perStop){add(headerLayoutKey('group',g.key),g.title,'group',g.projectKey??'',perStop,false,false,!!g.leadership,true);continue}
  // 331: a group with a slot is exactly its slot (its cards sit in its cells; a full slot's rest is in its chip): churn inside
  // it never changes its box. `wide` keeps a stored size from overriding it.
  if(g.slot){const b=slotBox(x,g.y,g.slot);add(headerLayoutKey('group',g.key),g.title,'group',g.projectKey??'',{left:Math.min(b.left,...boxes.map(r=>r.left-TREE_GAPS.cardPad)),top:Math.min(b.top,...boxes.map(r=>r.top-TREE_GAPS.cardPad)),right:Math.max(b.right,...boxes.map(r=>r.right+TREE_GAPS.cardPad)),bottom:Math.max(b.bottom,...boxes.map(r=>r.bottom+TREE_GAPS.cardPad))},false,true,false);continue}
  const left=Math.min(x+16,...boxes.map(b=>b.left-TREE_GAPS.cardPad))
  add(headerLayoutKey('group',g.key),g.title,'group',g.projectKey??'',{left,top:Math.min(g.y-8,...boxes.map(b=>b.top-TREE_GAPS.cardPad)),right:Math.max(left+Math.min((g.width??320)-24,GROUP_HUG_MIN_RIGHT-16),...boxes.map(b=>b.right+TREE_GAPS.cardPad)),bottom:Math.max(g.y+36,...boxes.map(b=>b.bottom+TREE_GAPS.cardPad))},false,false,!!g.leadership)
 }
 const runKey=new Map<string,string>(),regionOf=new Map(model.regions.map(r=>[r.key,r]))
 for(const n of model.nodes)if(n.kind==='run')runKey.set(nodeLayoutKey(n),n.parentCard??'')
 for(const n of model.nodes.filter(n=>n.kind==='run').sort((a,b)=>(b.depth??0)-(a.depth??0))){
  const region=regionOf.get(n.id),base=region??contentBox(n)
  const children=all.filter(c=>c.kind==='run'&&runKey.get(c.key)===n.id)
  const box={left:Math.min(base.left,...children.map(c=>c.left)),top:Math.min(base.top,...children.map(c=>c.top)),right:Math.max(base.right,...children.map(c=>c.right)),bottom:Math.max(base.bottom,...children.map(c=>c.bottom))}
  add(nodeLayoutKey(n),n.title,'run',n.projectKey??'',{left:box.left-4,top:box.top-4,right:box.right+4,bottom:box.bottom+4},!region)
 }
 // GAPS 23: every project hugs its children (its floor is the header strip); `hug` is kept for callers that ask.
 for(const p of homeProjectRegions(model,()=>true,slotOf)){
  const perStop=stopBoxes?.projects.get(p.key)
  if(perStop){add(headerLayoutKey('project',p.key),model.groups.find(g=>g.kind==='project'&&g.key===p.key)?.title??p.key,'project',p.key,perStop,false,false,false,true);continue}
  const children=all.filter(c=>c.projectKey===p.key),header=model.groups.find(g=>g.kind==='project'&&g.key===p.key)
  const box={left:Math.min(p.left,...children.map(c=>c.left-TREE_GAPS.padding)),top:Math.min(p.top,...children.map(c=>c.top-TREE_GAPS.padding)),right:Math.max(p.left+p.width,...children.map(c=>c.right+TREE_GAPS.padding)),bottom:Math.max(p.bottom,...children.map(c=>c.bottom+TREE_GAPS.padding))}
  // 313 r2: a project never shrinks below the box it was last drawn at (`floorSize`: its extent right of and below its header anchor, r3) unless the human sized it or arranged.
  const floor=header?.floorSize&&!sizes?.[`${headerLayoutKey('project',p.key)}:expanded`]?.pinned?header.floorSize:undefined
  // 458 (PM ruling, founder 22 Oct: HomeroomMarketing drawn 1,100 tall with its one card at the bottom, unshrinkable): the floor
  // never lifts a frame's TOP above its header. Its `above` kept the top where the frame once reached and hung the header there,
  // far above its content, for good (each capture re-saved the drawn box as the floor). Content hangs from the header.
  if(floor){box.right=Math.max(box.right,(header!.x??0)+floor.width);box.bottom=Math.max(box.bottom,header!.y+floor.height)
   // 368: its left edge too, in a project arranged under 368 (a project whose leftmost group emptied was drawn 12 px further right until the group returned).
   if(floor.before!==undefined)box.left=Math.min(box.left,(header!.x??0)-floor.before)}
  add(headerLayoutKey('project',p.key),header?.title??p.key,'project',p.key,box)
 }
 return all.sort((a,b)=>Number(b.kind==='project')-Number(a.kind==='project'))
}
