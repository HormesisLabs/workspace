import { neverReached, type AgentInteraction } from '../../shared/agent-interactions'
import type { HomeMapLink } from './home-map-model'
import { messageOpacity, endpointKey } from './home-overview-model'

const HOUR = 3_600_000
export function messageRateWidth(rate: number): number {
  return .8 + 3.2 * Math.min(1, Math.log1p(Math.max(0, Number.isNaN(rate) ? 0 : rate)) / Math.log1p(60))
}
/** Count each recorded receipt once; opposite directions are separate links. */
export function messageRate(links: HomeMapLink[], windowMs: number, now: number, history: AgentInteraction[] = []) {
  const all = windowMs === Number.MAX_SAFE_INTEGER
  const records = [...new Map(links.flatMap(l => l.traffic ?? [l]).filter(l => l.kind === 'message').flatMap(l => (l.connections ?? (l.connection ? [l.connection] : [])).flatMap(c => c.items)).filter(m => !neverReached(m.status) && Number.isFinite(m.at) && m.at <= now && (all || now - m.at <= windowMs)).map(m => [m.id, m])).values()]
  const oldest = all ? history.reduce((at, m) => !neverReached(m.status) && Number.isFinite(m.at) && m.at <= now ? Math.min(at, m.at) : at, now) : now
  const hours = Math.max(all ? 1 : 1 / 3600, (all ? now - oldest : windowMs) / HOUR)
  const count = records.length, perHour = count / hours
  const lastAt = records.reduce((at, m) => Math.max(at, m.at), 0)
  const age = Math.max(0, now - lastAt)
  const elapsed = age < 60_000 ? '<1 min' : age < HOUR ? `${Math.floor(age / 60_000)} min` : age < 24 * HOUR ? `${Math.floor(age / HOUR)}h` : `${Math.floor(age / (24 * HOUR))}d`
  const fmt = (n: number) => Number(n.toPrecision(3)).toString()
  return { count, perHour, hours, lastAt, width: messageRateWidth(perHour), opacity: count ? messageOpacity(lastAt, now) : .14,
    label: `${count} message${count === 1 ? '' : 's'} · ${fmt(perHour)}/h over ${fmt(hours)}h${all ? ' recorded history (minimum 1h)' : ''} · ${count ? `last ${elapsed} ago` : 'no messages in window'}` }
}

/** One unordered endpoint pair, preserving every directed planned/recorded member. */
export function relationshipFamilies(links: HomeMapLink[]): HomeMapLink[] {
  const pairs = new Map<string, HomeMapLink[]>()
  for (const l of links) { const key=JSON.stringify([l.from,l.to].sort()); pairs.set(key,[...(pairs.get(key)??[]),l]) }
  return [...pairs.entries()].map(([key,members])=>{
    const planned=members.filter(l=>l.kind!=='message'),traffic=members.filter(l=>l.kind==='message')
    const first=planned[0]??traffic[0],from=planned.length?first.from:[first.from,first.to].sort()[0],to=from===first.from?first.to:first.from
    const connections=traffic.flatMap(l=>l.connections??(l.connection?[l.connection]:[]))
    const records=[...new Map(connections.flatMap(c=>c.items).map(m=>[m.id,m])).values()]
    const ids=new Set(records.map(m=>m.id))
    const chain=records.some(m=>m.kind==='reply'&&m.replyTo&&ids.has(m.replyTo))
    return {...first,from,to,key:`relationship:${key}`,planned,traffic,connections,connection:connections[0],count:records.length,unresolved:traffic.reduce((n,l)=>n+(l.unresolved??0),0),emerging:!planned.length&&(records.length>=3||chain),waited:members.some(l=>l.waited)}
  })
}
export function relationshipKind(link: HomeMapLink): string {
  const label=(kind:string)=>({manages:'coordinates',dependency:'depends on',verification:'verifies',contains:'contains worker'}[kind]??kind)
  return link.planned?.length ? [...new Set(link.planned.map(l=>label(l.kind)))].join(' / ') : link.emerging?'emerging':'recorded message'
}
export function relationshipDirections(link: HomeMapLink) {
  const seen=new Set<string>();let forward=0,reverse=0
  for(const l of link.traffic??[])for(const c of l.connections??(l.connection?[l.connection]:[]))for(const m of c.items){if(seen.has(m.id))continue;seen.add(m.id);if(l.from===link.from)forward++;else reverse++}
  return {forward,reverse}
}
export function relationshipMessageDirection(link: HomeMapLink, record: AgentInteraction): 'out' | 'in' {
  const member=link.traffic?.find(l=>(l.connections??(l.connection?[l.connection]:[])).some(c=>c.items.some(m=>m.id===record.id)))
  if(member)return member.from===link.from?'out':'in'
  return link.connection && endpointKey(record.source)===endpointKey(link.connection.from)?'out':'in'
}
