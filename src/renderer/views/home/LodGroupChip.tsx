/**
 * An expanded group at Far/Overview: its header morphs into a summary chip at the
 * header's top-left anchor (GUIDELINES §11.2, §11.4) — name plus state counts,
 * screen-constant, counts ticking to new values. The group's saved rect is untouched.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { STOP_OVERVIEW, ellipsize, tickCount, type LodStop } from '../../lib/home-lod'

export interface LodGroupChipProps {
  x: number
  y: number
  zoom: number
  stop: LodStop
  title: string
  working: number
  idle: number
  glyph: (work: 'working' | 'idle', x: number, y: number, r: number) => ReactNode
}

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** A count that ticks from its previous value (§11.5), one short rAF run, nothing while idle. */
export function useTickingCount(value: number): number {
  const [shown, setShown] = useState(value)
  const from = useRef(value)
  useEffect(() => {
    if (from.current === value) return
    const start = performance.now(), origin = from.current
    from.current = value
    if (reduced()) { setShown(value); return }
    let raf = 0
    const step = (t: number) => {
      const next = tickCount(origin, value, t - start)
      setShown(next)
      if (next !== value) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [value])
  return shown
}

export function LodGroupChip({ x, y, zoom, stop, title, working, idle, glyph }: LodGroupChipProps) {
  const w = useTickingCount(working), i = useTickingCount(idle)
  // Group names are never abbreviated (GUIDELINES §18 names): the full name, end-truncated if long, full on hover.
  const name = ellipsize(title, 22)
  const width = 22 + name.length * 7 + (w ? 30 : 0) + (i ? 30 : 0)
  return (
    <g className="home-lod-group-chip" data-lod-stop={stop} transform={`translate(${x} ${y}) scale(${1 / zoom})`} opacity={stop === STOP_OVERVIEW ? 0 : 1} aria-label={`${title}: ${working} working, ${idle} idle`} role="img">
      <rect x={0} y={0} width={width} height={26} rx={13} />
      <title>{title}</title>
      <text x={11} y={17}>{name}</text>
      <g transform={`translate(${16 + name.length * 7} 0)`}>
        {w > 0 && <>{glyph('working', 6, 13, 4)}<text className="home-lod-count" x={13} y={17}>{w}</text></>}
        {i > 0 && <g transform={`translate(${w ? 30 : 0} 0)`}>{glyph('idle', 6, 13, 4)}<text className="home-lod-count" x={13} y={17}>{i}</text></g>}
      </g>
    </g>
  )
}
