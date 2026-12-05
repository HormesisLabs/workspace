import { headerLayoutKey } from '../home-layout'
import type { HomeMapLink, HomeMapNode } from '../home-map-model'

/** Addendum 10 / GUIDELINES §8.6: how an object relates to the selection, read from the related object's point of view. */
export type RelationKind =
  | 'blocks' | 'blocked-by' | 'reviews' | 'reviewed-by' | 'sends-to' | 'receives-from' | 'messages'
  | 'depends-on' | 'needed-by' | 'coordinates' | 'coordinated-by'
export interface Relation { kind: RelationKind; sentence: string }
export interface WaitEdge { from: string; to: string }

/** Most urgent first; the related object shows the first one it has, and its tooltip lists them all. */
export const RELATION_URGENCY: readonly RelationKind[] = ['blocks', 'blocked-by', 'reviews', 'reviewed-by', 'sends-to', 'receives-from', 'messages', 'depends-on', 'needed-by', 'coordinates', 'coordinated-by']

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/**
 * Pure: the recorded relations between the selected node and every other node, from structural links (coordinates,
 * depends on, checks), message traffic (with per-direction counts) and recorded waits (ownership or delegation still open).
 * Only records produce a relation; nothing is inferred from titles, projects or proximity.
 */
export function selectionRelations(
  selectedId: string | undefined,
  nodes: readonly HomeMapNode[],
  links: readonly HomeMapLink[],
  waits: readonly WaitEdge[],
  directions: (link: HomeMapLink) => { forward: number; reverse: number },
): Map<string, Relation[]> {
  const out = new Map<string, Relation[]>()
  if (!selectedId) return out
  const byId = new Map(nodes.map(n => [n.id, n]))
  const sel = byId.get(selectedId)
  if (!sel) return out
  // A collapsed group stands in for its hidden members, so it reads as "someone in Backend", never as an agent called Backend.
  const name = (n: HomeMapNode) => n.kind === 'group' ? `someone in ${n.title}` : n.title
  const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)
  const push = (id: string, kind: RelationKind, sentence: string) => {
    if (id === selectedId || !byId.has(id)) return
    const list = out.get(id) ?? []
    if (!list.some(r => r.kind === kind)) list.push({ kind, sentence: cap(sentence) })
    out.set(id, list)
  }
  for (const l of links) {
    if (l.from !== selectedId && l.to !== selectedId) continue
    const outgoing = l.from === selectedId, otherId = outgoing ? l.to : l.from, other = byId.get(otherId)
    if (!other) continue
    for (const part of [l, ...(l.planned ?? [])]) {
      if (part.kind === 'manages') push(otherId, outgoing ? 'coordinated-by' : 'coordinates', outgoing ? `${name(other)} is led by ${name(sel)}` : `${name(sel)} is led by ${name(other)}`)
      else if (part.kind === 'verification') push(otherId, outgoing ? 'reviewed-by' : 'reviews', outgoing ? `${name(sel)} checks ${name(other)}` : `${name(other)} checks ${name(sel)}`)
      else if (part.kind === 'dependency') push(otherId, outgoing ? 'depends-on' : 'needed-by', outgoing ? `${name(other)} depends on ${name(sel)}` : `${name(sel)} depends on ${name(other)}`)
    }
    if (l.traffic?.length) {
      const d = directions(l)
      const fromSel = outgoing ? d.forward : d.reverse, toSel = outgoing ? d.reverse : d.forward
      if (toSel && fromSel) push(otherId, 'messages', `${name(other)} and ${name(sel)} exchanged ${plural(toSel + fromSel, 'message')}`)
      else if (toSel) push(otherId, 'sends-to', `${name(other)} sent ${plural(toSel, 'message')} to ${name(sel)}`)
      else if (fromSel) push(otherId, 'receives-from', `${name(sel)} sent ${plural(fromSel, 'message')} to ${name(other)}`)
    }
  }
  for (const w of waits) {
    if (w.from === selectedId && byId.has(w.to)) push(w.to, 'blocks', `${name(sel)} is waiting on ${name(byId.get(w.to)!)}`)
    else if (w.to === selectedId && byId.has(w.from)) push(w.from, 'blocked-by', `${name(byId.get(w.from)!)} is waiting on ${name(sel)}`)
  }
  for (const list of out.values()) list.sort((a, b) => RELATION_URGENCY.indexOf(a.kind) - RELATION_URGENCY.indexOf(b.kind))
  return out
}

/** The containers (group, project) that hold each related node, and how many related members each holds. */
export function relatedContainerCounts(related: ReadonlyMap<string, Relation[]>, nodes: readonly HomeMapNode[]): Map<string, number> {
  const counts = new Map<string, number>(), byId = new Map(nodes.map(n => [n.id, n]))
  const bump = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1)
  for (const id of related.keys()) {
    const n = byId.get(id)
    if (!n?.projectKey) continue
    if (n.kind === 'agent') bump(headerLayoutKey('group', `${n.projectKey}::${n.leadership ? '@leadership' : n.agent?.group?.trim() || 'Ungrouped'}`))
    else if (n.kind === 'group' && n.group) bump(headerLayoutKey('group', n.group.key))
    bump(headerLayoutKey('project', n.projectKey))
  }
  return counts
}

/** Container level radius (world units) for the one container primitive (GUIDELINES §3.1). Cards are 9. */
export const CONTAINER_RADIUS = { project: 14, group: 12, run: 10, card: 9 } as const
