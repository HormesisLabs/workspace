import { useSyncExternalStore } from 'react'
import type { HomeContainer } from '../home-containers'
import type { Point } from '../home-layout'
import { spawnTargetLabel, type SpawnTargetResult } from './map-tools'

/** 200: where the Add agent pointer is, in world units. Its own store, so following the pointer redraws the ghost only —
 *  never the map (§30.12: 60 fps with 100+ agents). */
let pointer: Point | undefined
const listeners = new Set<() => void>()
export const addAgentPointer = {
  set(next: Point | undefined) { if (next === pointer || next && pointer && next.x === pointer.x && next.y === pointer.y) return; pointer = next; for (const l of listeners) l() },
  get: () => pointer,
  subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l) } },
}

/** A worker card's footprint (card-width.ts CARD_BASE_W.worker × contentBox's 2 × 44), centred where it will land. */
export const NEW_CARD = { width: 224, height: 88 }

/** Where a card added at a world point goes: the map's `joinTargetAt` (203's drop rule) read by `spawnTargetOf`. */
type Resolve = (at: Point) => SpawnTargetResult

/** The card that will appear, centred on `at`, in world units like every card (K12: zoom scales it uniformly), and the container it will join outlined. Refused: the not-allowed look
 *  and the reason instead of a destination. */
export function GhostCard({ at, containers, resolve, label, pinned }: { at: Point; containers: HomeContainer[]; resolve: Resolve; label?: string; pinned?: boolean }) {
  const hit = resolve(at)
  const into = hit.ok ? containers.find(c => c.key === `header:${JSON.stringify(['group', hit.target.groupKey])}`) ?? containers.find(c => c.kind === 'project' && c.projectKey === hit.target.projectKey) : undefined
  const text = label ?? (hit.ok ? `+ New agent · ${spawnTargetLabel(hit.target)}` : hit.reason)
  // The label is never cut: the ghost widens to it (≈7 world px per character at 13 px).
  const width = Math.max(NEW_CARD.width, text.length * 7 + 28)
  return <g className="map-add-ghost" data-refused={!hit.ok || undefined} data-pinned={pinned || undefined} pointerEvents="none" aria-hidden>
    {into && <rect className="map-add-target" data-container-key={into.key} x={into.left} y={into.top} width={into.right - into.left} height={into.bottom - into.top} rx={10} />}
    <rect className="map-add-card" x={at.x - width / 2} y={at.y - NEW_CARD.height / 2} width={width} height={NEW_CARD.height} rx={10} />
    <text className="map-add-label" x={at.x} y={at.y} textAnchor="middle" dominantBaseline="central">{text}</text>
    {pinned && <circle className="map-add-pin" cx={at.x} cy={at.y - NEW_CARD.height / 2} r={5} />}
  </g>
}

/** The live ghost under the pointer while the Add agent tool is on. */
export function AddAgentGhost(props: { containers: HomeContainer[]; resolve: Resolve }) {
  const at = useSyncExternalStore(addAgentPointer.subscribe, addAgentPointer.get)
  return at ? <GhostCard at={at} {...props} /> : null
}
