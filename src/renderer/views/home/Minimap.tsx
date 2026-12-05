import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { subscribeFeed, type FeedItem } from './event-stream'
import { cameraAt, dotTone, MINI_H, MINI_W, miniFit, toMini, viewportRect, worldBounds, type Rect } from './minimap-model'
import type { WorkState } from '../home-overview-model'
import './minimap.css'

/**
 * The minimap (cockpit addendum 2 §4), bottom-right of the map: containers as outlines, every unit as a dot toned by its
 * work state, the viewport as a rectangle. Click or drag = pan there (same zoom). An event from the stream pulses at the
 * unit it landed on. Fixed 168 × 112, redrawn from props — no rAF of its own.
 */
export interface MiniUnit { id: string; x: number; y: number; work: WorkState; paneId?: string }
export function Minimap({ containers, units, view, cameraRef, paintRef, size, onPan, reducedMotion = false, covering = 0, coveringAt }: {
  containers: readonly (Rect & { kind: 'project' | 'group' | 'run' })[]
  units: readonly MiniUnit[]
  view: { x: number; y: number; zoom: number }
  cameraRef?: RefObject<{ x: number; y: number; zoom: number }>
  paintRef?: RefObject<((camera: { x: number; y: number; zoom: number }) => void) | undefined>
  size: { width: number; height: number }
  onPan: (camera: { x: number; y: number; zoom: number }) => void
  reducedMotion?: boolean
  /**
   * How many painted cards this box is sitting on top of (182). The minimap is the only map overlay that also
   * EATS THE POINTER, so a card beneath it is neither visible nor clickable — and before this it said nothing.
   * Framing no longer rests content here; a hand-pan still can, and when it does the box admits it.
   */
  covering?: number
  coveringAt?: (camera: { x: number; y: number; zoom: number }) => number
}) {
  const fit = useMemo(() => miniFit(worldBounds(containers, units)), [containers, units])
  const vp = viewportRect(fit, view, size)
  const viewport = useRef<SVGRectElement>(null)
  const root = useRef<SVGSVGElement>(null)
  const coveringText = useRef<SVGTextElement>(null)
  useLayoutEffect(() => {
    if (!paintRef) return
    paintRef.current = camera => {
      const r = viewportRect(fit, camera, size)
      for (const [key, value] of Object.entries(r)) viewport.current?.setAttribute(key, String(value))
      const count = coveringAt?.(camera) ?? covering
      root.current?.setAttribute('aria-label', `Minimap: ${units.length} units, click to pan${count > 0 ? `; covering ${count} card${count === 1 ? '' : 's'}` : ''}`)
      if (count > 0) root.current?.setAttribute('data-covering', String(count))
      else root.current?.removeAttribute('data-covering')
      if (coveringText.current) { coveringText.current.textContent = count > 0 ? `${count} under` : ''; coveringText.current.setAttribute('display', count > 0 ? 'inline' : 'none') }
    }
    return () => { paintRef.current = undefined }
  }, [fit, size, paintRef, coveringAt, covering, units.length])
  const [pulses, setPulses] = useState<Array<{ id: string; x: number; y: number; tone: FeedItem['tone']; at: number }>>([])
  useEffect(() => subscribeFeed(items => {
    const now = Date.now(); const fresh = items.filter(i => now - i.at < 3_000 && i.target?.paneId)
    if (!fresh.length) return
    setPulses(cur => { const have = new Set(cur.map(p => p.id)); const add = fresh.filter(i => !have.has(i.id)).flatMap(i => { const u = units.find(x => x.paneId === i.target!.paneId || x.id === i.target!.paneId); return u ? [{ id: i.id, ...toMini(fit, u), tone: i.tone, at: now }] : [] }); return add.length ? [...cur, ...add].slice(-12) : cur })
  }), [units, fit])
  useEffect(() => { if (!pulses.length) return; const t = window.setTimeout(() => setPulses(cur => cur.filter(p => Date.now() - p.at < 1400)), 1500); return () => window.clearTimeout(t) }, [pulses])
  const pan = (e: React.PointerEvent<SVGSVGElement>) => { const r = e.currentTarget.getBoundingClientRect(); onPan(cameraAt(fit, { x: e.clientX - r.left, y: e.clientY - r.top }, cameraRef?.current ?? view, size)) }
  return (
    <svg ref={root} className="home-minimap" width={MINI_W} height={MINI_H} viewBox={`0 0 ${MINI_W} ${MINI_H}`} role="img"
      aria-label={`Minimap: ${units.length} units, click to pan${covering > 0 ? `; covering ${covering} card${covering === 1 ? '' : 's'}` : ''}`}
      data-reduced={reducedMotion || undefined} data-covering={covering > 0 ? covering : undefined}
      onPointerDown={e => { if (e.button !== 0) return; e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); pan(e) }} onPointerMove={e => { if (e.buttons & 1) pan(e) }}>
      <rect className="home-minimap-bg" width={MINI_W} height={MINI_H} rx={6} />
      {containers.filter(c => c.kind === 'project').map((c, i) => { const a = toMini(fit, { x: c.left, y: c.top }), b = toMini(fit, { x: c.right, y: c.bottom }); return <rect key={i} className="home-minimap-box" x={a.x} y={a.y} width={Math.max(1, b.x - a.x)} height={Math.max(1, b.y - a.y)} rx={1.5} /> })}
      {units.map(u => { const m = toMini(fit, u); return <circle key={u.id} className="home-minimap-dot" data-tone={dotTone(u.work)} cx={m.x} cy={m.y} r={1.8} /> })}
      {pulses.map(p => <circle key={p.id} className="home-minimap-pulse" data-tone={p.tone} cx={p.x} cy={p.y} r={5} />)}
      <rect ref={viewport} className="home-minimap-view" x={vp.x} y={vp.y} width={vp.width} height={vp.height} />
      <text ref={coveringText} className="home-minimap-covering" x={4} y={MINI_H - 4} display={covering > 0 ? 'inline' : 'none'}>{covering > 0 ? `${covering} under` : ''}</text>
    </svg>
  )
}
