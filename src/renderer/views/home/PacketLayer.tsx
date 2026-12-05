import { useEffect, useRef, useState } from 'react'
import { DOT_PX, PACKET_HALO_PX, GLOW_MS, PACKET_MS, packetTtl, type PacketEvent } from './packets'
import { MAP_MOTION_DEFAULT, type MapMotion } from './map-motion'
import { DIRECTION_WORD, viewportEdgeMarker, type MarkerBox } from './viewport-marker'
import { ProviderMark, type Provider } from '../../components/shared/ProviderMark'
import './packets.css'

/**
 * The animation layer for handoff packets (cockpit addendum 1): an SVG group INSIDE the map, drawn in world units so it
 * follows the camera. 385: each packet is a few one-shot WAAPI animations (transform and opacity only) the browser runs by
 * itself — no rAF, no script per frame, nothing looping — and the Map motion setting decides how much of it is drawn.
 * A packet rides the trace between its two units (`traceOf`), which is ALWAYS a routed orthogonal polyline on the
 * cards' own ports — the map's if that trace is drawn, otherwise one the same router produces on demand.
 * The trace glows for 2 s after arrival; a stream shows its count; a parked packet waits at the recipient's port.
 * Reduced motion: no travel — a brief flash at the recipient's port.
 *
 * Founder, 21 Sep (`related-diagonal.png`): this layer used to fall back to `[centreOf(from), centreOf(to)]` — a raw
 * two-point DIAGONAL between two centres, entering nothing at a port and crossing whatever lay between. Because
 * `centreOf` resolves a folded member to its GROUP header, and a `pending` receipt becomes a `parked` packet whose TTL
 * is Infinity, that diagonal was both permanent and aimed at empty space inside a container: "weird line from Design
 * directly to Lead group". The fallback is gone. A packet with no route is not drawn as a straight line; if its target
 * is off the viewport it becomes an edge marker (`viewport-marker.ts`) instead, and if it is on screen with no route
 * available nothing is painted at all — the connection stays in the inspector, which is what §7 already does for a
 * wire it cannot route.
 */
export type Point = { x: number; y: number }
export interface PacketLayerProps {
  events: readonly PacketEvent[]
  /** The routed polyline between two units — the map's drawn trace, or one routed on demand by the same router. */
  traceOf: (from: string, to: string) => Point[] | undefined
  /** P1 W3 (358): the map did not route this pair because both its units are far from the camera (outside the routed
   *  area, `nextRouteView`). Nothing is drawn for it, neither a line nor an edge marker, as for a link wire there (580).
   *  Its run is kept: the render that brings it near routes it and the packet carries on from the time it had reached. */
  unrouted?: (from: string, to: string) => boolean
  /** 385: the PAINTED path of that route (rounded corners, bridges): what the lit trace and its glow draw. Without it
   *  the layer draws the polyline itself. The dot always rides the polyline (`traceOf`), which the path follows. */
  pathOf?: (from: string, to: string) => string | undefined
  /** A unit's drawn box, to decide whether it is on screen at all. */
  boxOf?: (id: string) => MarkerBox | undefined
  /** A unit's name, for the edge marker's label and its aria-label. */
  nameOf?: (id: string) => string | undefined
  /** A unit's provider when it is an agent (196): its mark rides with the edge marker's name. */
  providerOf?: (id: string) => Provider | null
  /** The visible world rectangle. Without it nothing is treated as off-screen. */
  viewport?: MarkerBox
  /** Camera zoom: the dot keeps its screen size. */
  zoom: number
  reducedMotion?: boolean
  /** 385: the Map motion setting. `off`: nothing travels or fades; a hand-off is its routed wire lit, still, for the
   *  packet's feedback time (a parked packet leaves its port glyph). */
  motion?: MapMotion
  /** r3 (the agent): the map's Workspace tab is not the visible one. A retained tab is kept mounted with `visibility:
   *  hidden`, which neither hides the document nor removes the svg's intersection, so the map says so itself. Paused is
   *  still: runs are cancelled, hand-offs seen meanwhile are never animated, and nothing replays on return. */
  paused?: boolean
  onDone?: (ids: string[]) => void
}
export { DOT_PX, PACKET_HALO_PX } from './packets'
/** pcb-routing r2: the port glyph a packet leaves at the recipient's edge once it stops travelling (12 screen px). */
export const PORT_GLYPH_PX = 12
/** pcb-routing r2 (founder, 170): a message packet is accent, never white. */
// The palette vars are bare RGB triplets (`212 165 116`): `color: var(--accent)` is invalid and fell back to the inherited
// near-white — the white bloom on 170. Always wrap them in rgb().
const COLOUR: Record<PacketEvent['kind'], string> = { message: 'rgb(var(--accent))', delivered: 'rgb(var(--accent))', passed: 'rgb(var(--ok))', failed: 'rgb(var(--err))', parked: 'rgb(var(--warn))' }

function stopRun(run: { anims: Animation[]; timer?: ReturnType<typeof setTimeout> }): void { for (const a of run.anims) a.cancel(); run.anims = []; if (run.timer !== undefined) clearTimeout(run.timer) }
/** The picture a parked packet rests in: its port glyph, its trace at .35, no dot. */
function showParked(el: Element): void {
  const port = el.querySelector<SVGGElement>('.home-packet-port'), trace = el.querySelector<SVGPathElement>('.home-packet-trace'), dot = el.querySelector<SVGGElement>('.home-packet-dot')
  const glow = el.querySelector<SVGPathElement>('.home-packet-glow')
  if (port) port.style.opacity = '1'; if (trace) trace.style.opacity = '.35'; if (glow) glow.style.opacity = '.35'; if (dot) dot.style.opacity = '0'
}
/** 385: the dot's run as WAAPI keyframes — one per route vertex, at its share of the length — so the browser moves it
 *  (transform only) and no script runs per frame. `px` because these are CSS transforms; in an SVG they are user units. */
export function routeKeyframes(pts: readonly Point[], zoom: number): Keyframe[] {
  const cum = [0]
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y))
  const total = cum[cum.length - 1] || 1
  return pts.map((p, i) => ({ offset: i === pts.length - 1 ? 1 : Math.min(1, cum[i] / total), transform: `translate(${p.x}px, ${p.y}px) scale(${1 / zoom})`, easing: 'linear' }))
}
/** Ease-in-out for the whole run (packets.ts `packetProgress` uses the quadratic one; this is its cubic-bezier twin). */
export const PACKET_EASING = 'cubic-bezier(.45, 0, .55, 1)'
/** `full` only: dots that follow the packet this many ms behind it, fainter each. */
export const TAIL_DELAYS_MS = [45, 90]
export const RIPPLE_MS = 500
/** Below this zoom (the map's Far) a packet is the bare dot on its lit wire: no halo, glow, tail or ripple to smear. */
export const PACKET_FAR_ZOOM = .35
interface PacketRun { startedAt: number; zoom: number; route: string; motion: MapMotion; still: boolean; reduced: boolean; anims: Animation[]; timer?: ReturnType<typeof setTimeout>; settled?: boolean }
/** 650: when a parked packet's arrival is over (its run, and the `full` tail that trails it), its picture is static. */
export const parkedSettleMs = (): number => PACKET_MS + Math.max(0, ...TAIL_DELAYS_MS)
const NO_IDS: ReadonlySet<string> = new Set()

export function PacketLayer({ events, traceOf, unrouted, pathOf, boxOf, nameOf, providerOf, viewport, zoom, reducedMotion = false, motion = MAP_MOTION_DEFAULT, paused = false, onDone }: PacketLayerProps) {
  const g = useRef<SVGGElement>(null)
  const [, force] = useState(0)
  const doneRef = useRef(onDone); doneRef.current = onDone
  const elOf = useRef(new Map<string, SVGGElement>())
  const runs = useRef(new Map<string, PacketRun>())
  // r2 (the agent, fix 2): the window being hidden, or the map leaving the screen (another view over it, scrolled away),
  // is watched for as long as the layer lives, not read once when a run starts.
  const [hidden, setHidden] = useState(() => typeof document !== 'undefined' && document.hidden)
  const [away, setAway] = useState(false)
  useEffect(() => {
    const on = () => setHidden(document.hidden)
    document.addEventListener('visibilitychange', on)
    return () => document.removeEventListener('visibilitychange', on)
  }, [])
  const drawn = events.length > 0
  useEffect(() => {
    const svg = g.current?.ownerSVGElement
    if (!drawn || !svg || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(entries => setAway(!entries[entries.length - 1].isIntersecting))
    io.observe(svg)
    return () => { io.disconnect(); setAway(false) }
  }, [drawn])
  // STILL = this packet is a static picture: its routed wire lit (or its port glyph when parked), nothing moving, until
  // its feedback time is over. Motion off, a hidden window and an off-screen map all mean still, and a packet that was
  // ever still stays still (`frozen`): coming back never replays a hand-off.
  const stillNow = motion === 'off' || hidden || away || paused
  const [frozen, setFrozen] = useState<ReadonlySet<string>>(NO_IDS)
  useEffect(() => {
    setFrozen(prev => {
      const next = new Set<string>()
      for (const e of events) if (stillNow || prev.has(e.id)) next.add(e.id)
      return next.size === prev.size && [...next].every(id => prev.has(id)) ? prev : next
    })
  }, [events, stillNow])
  // r2 (fix 5): the routes are resolved once per render; their geometry (not the arrays' identity) is an effect input,
  // so a wire that moves under a packet in flight re-aims the packet at the time it had reached.
  const routes = new Map<string, Point[] | undefined>()
  for (const e of events) routes.set(e.id, traceOf(e.from, e.to))
  const sigOf = (pts: Point[] | undefined) => pts ? pts.map(p => `${p.x},${p.y}`).join(' ') : ''
  const routeSig = events.map(e => sigOf(routes.get(e.id))).join('|')
  // 385: no rAF. Each packet is a handful of one-shot WAAPI animations (transform and opacity only) the browser runs by
  // itself, plus ONE timer that drops it when its run and glow are over. Nothing here loops, and when nothing happens
  // nothing is scheduled. A still packet has no animation at all, only that timer.
  // The run starts when this layer first sees the event, not at its timestamp: a busy main thread (a big map
  // re-rendering on the same update) must not eat the animation. The feed line keeps the true time.
  useEffect(() => {
    const live = new Set(events.map(e => e.id))
    for (const [id, run] of runs.current) if (!live.has(id)) { stopRun(run); runs.current.delete(id) }
    for (const e of events) {
      const el = elOf.current.get(e.id), pts = routes.get(e.id), route = sigOf(pts)
      let run = runs.current.get(e.id)
      const still = stillNow || frozen.has(e.id) || !!run?.still
      if (!run) {
        // From first sight, never from a timestamp ahead of this clock: that would hold the packet (and its timer) back.
        run = { startedAt: Date.now(), zoom, route, motion, still, reduced: reducedMotion, anims: [] }
        runs.current.set(e.id, run)
        const ttl = packetTtl(e)
        if (Number.isFinite(ttl)) run.timer = setTimeout(() => doneRef.current?.([e.id]), ttl)
        // 650 (release334, 18 Nov: 22 parked packets, 66 composited layers, 5 Mpx of lit wire redrawn every frame while
        // he typed): a parked packet stays until the ledger moves it, often minutes, and its finished runs held their end
        // values with `fill`, which kept every animated element a compositor layer. Once its arrival is over it trades
        // them for the same picture as plain styles (`showParked`) and keeps no animation at all.
        else if (e.kind === 'parked') run.timer = setTimeout(() => {
          const r = runs.current.get(e.id)
          if (!r) return
          r.timer = undefined; r.settled = true
          for (const a of r.anims) a.cancel()
          r.anims = []
          const parked = elOf.current.get(e.id)
          if (parked) showParked(parked)
        }, parkedSettleMs())
      } else if (run.zoom === zoom && run.route === route && run.motion === motion && run.still === still && run.reduced === reducedMotion) continue
      for (const a of run.anims) a.cancel()
      run.anims = []; run.zoom = zoom; run.route = route; run.motion = motion; run.still = still; run.reduced = reducedMotion
      // 650: a parked packet whose arrival is over is a still picture: re-aiming it (a zoom, a moved wire) replays nothing.
      const settled = e.kind === 'parked' && (!!run.settled || Date.now() - run.startedAt >= parkedSettleMs())
      if (!el || !pts || still || settled || reducedMotion || typeof el.animate !== 'function') { if (el && e.kind === 'parked') showParked(el); continue }
      const elapsed = Date.now() - run.startedAt
      const travel = PACKET_MS, runMs = travel * (e.kind === 'failed' ? 2 : 1)
      const play = (target: Element | null, frames: Keyframe[], options: KeyframeAnimationOptions) => {
        if (!target) return
        const a = target.animate(frames, { fill: 'both', ...options })
        a.currentTime = Math.min(elapsed, 1e9)
        run!.anims.push(a)
      }
      const path = routeKeyframes(pts, zoom), move = { duration: travel, easing: PACKET_EASING, ...(e.kind === 'failed' ? { iterations: 2, direction: 'alternate' as const } : {}) }
      const shown = (peak: number): Keyframe[] => [{ opacity: peak }, { opacity: peak, offset: .98 }, { opacity: 0 }]
      {
        play(el.querySelector('.home-packet-dot'), path, move)
        play(el.querySelector('.home-packet-dot'), shown(1), { duration: runMs })
        el.querySelectorAll('.home-packet-tail').forEach((tail, i) => {
          play(tail, path, { ...move, delay: TAIL_DELAYS_MS[i] ?? 0 })
          play(tail, shown(.5 / (i + 1)), { duration: runMs, delay: TAIL_DELAYS_MS[i] ?? 0 })
        })
        // In flight the trace is lit at .55; on arrival it glows 1 → 0 over GLOW_MS; a parked packet's stays at .35.
        const total = runMs + GLOW_MS, at = runMs / total
        const lit: Keyframe[] = e.kind === 'parked'
          ? [{ opacity: .55 }, { opacity: .55, offset: .98 }, { opacity: .35 }]
          : [{ opacity: .55, offset: 0 }, { opacity: .55, offset: at }, { opacity: 1, offset: at }, { opacity: 0, offset: 1 }]
        // The trace and its soft glow (a wide stroke under it, packets.css) light and fade together.
        for (const cls of ['.home-packet-trace', '.home-packet-glow']) play(el.querySelector(cls), lit, { duration: e.kind === 'parked' ? runMs : total })
        play(el.querySelector('.home-packet-ripple circle'), [{ opacity: 0, transform: 'scale(.4)' }, { opacity: .6, transform: 'scale(.4)', offset: .02 }, { opacity: 0, transform: 'scale(1.8)' }], { duration: RIPPLE_MS, delay: runMs, easing: 'ease-out' })
        // The bubble shows only while the packet is in flight; parked, it is the 12 px port glyph at the edge.
        play(el.querySelector('.home-packet-port'), [{ opacity: 0 }, { opacity: 0, offset: .98 }, { opacity: 1 }], { duration: runMs })
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `routes` is this render's map; `routeSig` is its geometry
  }, [events, zoom, motion, reducedMotion, stillNow, frozen, routeSig])
  useEffect(() => () => { for (const run of runs.current.values()) stopRun(run); runs.current.clear() }, [])
  useEffect(() => { force(x => x + 1) }, [events])
  if (!events.length) return null
  return (
    <g ref={g} className="home-packets" aria-hidden data-reduced={reducedMotion || undefined} data-motion={motion} data-far={zoom < PACKET_FAR_ZOOM || undefined}>
      {events.map(e => {
        const pts = routes.get(e.id), still = stillNow || frozen.has(e.id)
        if (!pts) {
          if (unrouted?.(e.from, e.to)) return null
          // No route. If the recipient is off the viewport, say so at the edge instead of drawing toward it.
          const box = boxOf?.(e.to), marker = box && viewport ? viewportEdgeMarker(box, viewport, zoom) : undefined
          if (!marker) return null
          const name = nameOf?.(e.to) ?? 'another unit'
          const provider = providerOf?.(e.to) ?? null
          const label = `${name} is off screen ${DIRECTION_WORD[marker.direction]}`
          return <g key={e.id} data-packet={e.id} data-kind={e.kind} data-edge-marker={marker.direction} style={{ color: COLOUR[e.kind] }}>
            <g className="home-packet-edge-marker" transform={`translate(${marker.at.x} ${marker.at.y}) scale(${1 / zoom})`} role="img" aria-label={label}>
              <g transform={`rotate(${marker.angle})`}><path className="home-packet-edge-arrow" d="M-5 -5 L5 0 L-5 5 Z" /></g>
              {/* 196: the recipient's provider mark, stacked over its centred name (same 10 px): a centred label has no "before". */}
              {provider && <g className="home-packet-edge-provider" transform="translate(-5 8)" style={{ fontSize: 10, color: 'rgb(var(--fg-muted))' }}><ProviderMark provider={provider} inSvg /></g>}
              <text className="home-packet-edge-name" x={0} y={provider ? 30 : 18}>{name}</text>
              <title>{label}</title>
            </g>
          </g>
        }
        const d = pathOf?.(e.from, e.to) || pts.map((p, i) => `${i ? 'L' : 'M'}${p.x} ${p.y}`).join(' ')
        const end = pts[pts.length - 1]
        return (
          <g key={e.id} data-packet={e.id} data-kind={e.kind} data-stream={e.count && e.count > 1 ? e.count : undefined} data-still={still || undefined} ref={el => { if (el) elOf.current.set(e.id, el); else elOf.current.delete(e.id) }} style={{ color: COLOUR[e.kind] }}>
            {/* Still (motion off, hidden, off screen): the routed wire stays lit for the packet's feedback time (packets.css); nothing moves. */}
            <path className="home-packet-glow" d={d} vectorEffect="non-scaling-stroke" />
            <path className="home-packet-trace" d={d} vectorEffect="non-scaling-stroke" />
            {still ? null : reducedMotion
              ? <g className="home-packet-flash" transform={`translate(${end.x} ${end.y}) scale(${1 / zoom})`}><circle r={DOT_PX * 2} /></g>
              : <>
                {motion === 'full' && TAIL_DELAYS_MS.map((ms, i) => <g key={ms} className="home-packet-tail" transform={`translate(${pts[0].x} ${pts[0].y}) scale(${1 / zoom})`} style={{ opacity: 0 }}><circle r={DOT_PX - 1 - i} /></g>)}
                <g className="home-packet-dot" transform={`translate(${pts[0].x} ${pts[0].y}) scale(${1 / zoom})`}>
                  <circle className="home-packet-halo" r={PACKET_HALO_PX} />
                  <circle r={DOT_PX} />
                  {e.count && e.count > 1 && <text className="home-packet-count" x={DOT_PX + 3} y={4}>{e.count}</text>}
                </g>
                {motion === 'full' && e.kind !== 'parked' && e.kind !== 'failed' && <g className="home-packet-ripple" transform={`translate(${end.x} ${end.y}) scale(${1 / zoom})`}><circle r={DOT_PX * 2} style={{ opacity: 0 }} /></g>}
              </>}
            {!reducedMotion && e.kind === 'parked' && <g className="home-packet-port" data-port-px={PORT_GLYPH_PX} transform={`translate(${end.x} ${end.y}) scale(${1 / zoom})`} style={{ opacity: 0 }}>
              <circle r={PORT_GLYPH_PX / 2 - .75} /><circle className="home-packet-port-core" r={2} />
            </g>}
          </g>
        )
      })}
    </g>
  )
}
