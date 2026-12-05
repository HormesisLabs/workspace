import { useSyncExternalStore } from 'react'
import { routeTraces, type TraceRequest } from './trace-routing'

/** Long enough that sweeping the pointer across a full map routes nothing. */
export const HOVER_INTENT_MS = 120

/** 580: which card the pointer has settled on. Its own small store, so a hover renders only `HoverWires`, never the map (281). */
export class HoverIntent {
  private id: string | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly listeners = new Set<() => void>()
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  get = () => this.id
  enter(id: string) { clearTimeout(this.timer); this.timer = setTimeout(() => this.set(id), HOVER_INTENT_MS) }
  leave(id: string) { clearTimeout(this.timer); if (this.id === id) this.set(undefined) }
  clear() { clearTimeout(this.timer); this.set(undefined) }
  private set(id: string | undefined) { if (id === this.id) return; this.id = id; for (const listener of this.listeners) listener() }
}

/** 580: the hovered card's wires that are not on the map at rest. Routed apart from the drawn wires, as a packet's route is: all
 *  drawn wires share lanes, so routing these with them would shift wires under the pointer. A preview: it takes no pointer
 *  events (clicking the card selects it and draws the same wires for real). */
export function HoverWires({ intent, requests, zoom, scope }: { intent: HoverIntent; requests: (id: string) => TraceRequest[]; zoom: number; scope: string }) {
  const id = useSyncExternalStore(intent.subscribe, intent.get, intent.get)
  const wanted = id ? requests(id) : []
  if (!wanted.length) return null
  const routes = routeTraces(wanted, zoom, `${scope}:hover`)
  return <g className="home-hover-wires" aria-hidden="true">{wanted.map(r => { const t = routes.get(r.key); return t?.d && !t.blocked && !t.pending ? <path key={r.key} className="home-hover-wire" data-hover-wire={r.key} vectorEffect="non-scaling-stroke" d={t.d} fill="none" /> : null })}</g>
}
